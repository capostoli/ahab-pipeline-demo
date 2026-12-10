// The conversion uploader. Every send path goes through it: select -> gate -> list -> reserve -> upload -> ping.
//
// The rule it protects: ONE USER, ONE SEND. The ad network adds every conversion it receives,
// so a second send for one user counts that user's value two times. Two mechanisms prevent it:
//
//   the ledger       a reservation for each user, taken with one atomic command immediately before the
//                    upload. It works from the first millisecond, including between two overlapping runs.
//   the upload ping  an event written to the warehouse after the ad network accepts the conversion.
//                    It arrives hours later, but it stays, so it protects for the long term.
//
// A user who fails a gate is not consumed: nothing is written, so a later run can offer the user again.

import { DAY, HOUR } from '../../config.js';
import { isUuid } from '../../lib/hash.js';

const YEAR = 365 * DAY;

export function createUploader({ warehouse, ledger, forwarder, tracker, bus, clock, config }) {
  let attempts = 0;
  const reservationKey = (uuid) => `gconv:user:v1:${config.eventName}:${config.productId}:${uuid}`;

  /**
   * @param path        'predicted' (value is a model output) or 'healed' (value is realized revenue)
   * @param candidates  [{ uuid, value }]
   * @param modelId     recorded on the ping only. It is never sent to the ad network.
   */
  function upload({ path, candidates, modelId }) {
    const now = clock.now();
    const eventName = config.eventName;
    const outcome = {
      candidates: candidates.length,
      noIdentity: 0,
      tooOld: 0,
      belowFloor: 0,
      alreadySent: 0,
      blockedByLedger: 0,
      inDoubtHeld: 0,
      sent: 0,
      valueSent: 0,
      inDoubt: 0,
      refused: 0,
      listing: [],
    };

    const pinged = new Set(warehouse.scan('events', (e) => e.event === `${eventName}_upload`).map((e) => e.uuid));
    bus.send('warehouse', 'arms.upload', 'identity rows and upload pings', candidates.length);

    const plan = [];
    for (const candidate of candidates) {
      // The uuid crosses from model output into a query. It is refused, not escaped, when it is not valid.
      if (!isUuid(candidate.uuid)) throw new Error(`Candidate id ${JSON.stringify(candidate.uuid)} is not a valid uuid.`);
      const user = warehouse.lookup('users', 'uuid', candidate.uuid)[0];

      // Gate 1. Identity: the ad network knows the app instance, not the uuid.
      if (!user || !user.appInstanceId) {
        outcome.noIdentity += 1;
        continue;
      }
      // Gate 2. Age: no path sends a user who installed more than installWindowDays ago,
      // and the ad network refuses an event timestamp older than googleFreshnessHours.
      const installHour = Math.floor(user.installTs / HOUR) * HOUR;
      if (now - user.installTs > config.installWindowDays * DAY || now - installHour > config.googleFreshnessHours * HOUR) {
        outcome.tooOld += 1;
        continue;
      }
      // Gate 3. Send floor: a prediction under the floor is dropped. It is not raised to the floor.
      if (path === 'predicted' && candidate.value < config.sendFloor) {
        outcome.belowFloor += 1;
        continue;
      }
      // Gate 4. Sent before: the durable record in the warehouse.
      if (pinged.has(candidate.uuid)) {
        outcome.alreadySent += 1;
        continue;
      }
      // The event is stamped with the install hour. The stamp is stable (a later run computes the
      // same one) and recent (well inside the ad network's freshness limit).
      plan.push({ uuid: candidate.uuid, appInstanceId: user.appInstanceId, value: candidate.value, eventTimestamp: installHour });
    }

    // The largest values first, so that a listing or a limit shows the strongest signal.
    plan.sort((a, b) => b.value - a.value);
    outcome.listing = plan.slice(0, 5).map((item) => ({ uuid: item.uuid, value: item.value }));

    for (let start = 0; start < plan.length; start += config.uploadBatchSize) {
      const reserved = [];
      for (const item of plan.slice(start, start + config.uploadBatchSize)) {
        attempts += 1;
        const key = reservationKey(item.uuid);
        const token = `p:${attempts}`;
        // Gate 5. The reservation. Only one attempt can hold a user.
        if (!ledger.setNx(key, token, YEAR)) {
          outcome.blockedByLedger += 1;
          if (String(ledger.get(key)).startsWith('p:')) outcome.inDoubtHeld += 1;
          continue;
        }
        reserved.push({ ...item, key, token });
      }
      bus.send('arms.upload', 'ledger', 'user reservations', reserved.length);
      if (reserved.length === 0) continue;

      let reply;
      try {
        bus.send('arms.upload', 'forwarder', 'conversion events', reserved.length);
        reply = forwarder.invoke({
          targetUrl: 'ad-network://ingest-events',
          method: 'POST',
          body: {
            destination: config.productId,
            validateOnly: false,
            events: reserved.map((item) => ({
              eventName,
              appInstanceId: item.appInstanceId,
              eventTimestamp: item.eventTimestamp,
              value: item.value,
              currency: 'USD',
            })),
          },
        });
      } catch (error) {
        if (error.name !== 'LambdaTimeoutError') throw error;
        // The result is not known. The reservations stay, so no later run can send these users again.
        // There is no automatic retry: a retry of a delivered upload would count the users two times.
        outcome.inDoubt += reserved.length;
        continue;
      }

      if (reply.statusCode >= 200 && reply.statusCode < 300) {
        for (const item of reserved) {
          ledger.setIfEq(item.key, item.token, `s:${item.value}`, YEAR);
          tracker.ping({ uuid: item.uuid, ts: now, eventName, value: item.value, source: path, modelId });
          outcome.sent += 1;
          outcome.valueSent += item.value;
        }
        bus.send('arms.upload', 'event-tracker', 'upload pings', reserved.length);
        bus.send('event-tracker', 'warehouse', 'upload pings', reserved.length);
      } else if (reply.statusCode >= 400 && reply.statusCode < 500) {
        // A definite "not ingested". The users are released and can be offered again.
        for (const item of reserved) ledger.delIfEq(item.key, item.token);
        outcome.refused += reserved.length;
        outcome.refusedReason = reply.forwarded_response?.error ?? `status ${reply.statusCode}`;
      } else {
        outcome.inDoubt += reserved.length;
      }
    }

    outcome.valueSent = Math.round(outcome.valueSent * 1e6) / 1e6;
    return outcome;
  }

  return { upload, reservationKey };
}
