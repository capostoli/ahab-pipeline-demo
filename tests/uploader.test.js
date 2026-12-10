import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DAY, HOUR, resolveConfig } from '../src/config.js';
import { createClock } from '../src/lib/clock.js';
import { createBus } from '../src/lib/bus.js';
import { createWarehouse } from '../src/warehouse/warehouse.js';
import { createLedger } from '../src/ledger/ledger.js';
import { createEventStream } from '../src/event-stream/stream.js';
import { createEventTracker } from '../src/event-tracker/tracker.js';
import { createAdNetwork } from '../src/ad-network/google.js';
import { createForwarder } from '../src/forwarder/lambda.js';
import { createUploader } from '../src/arms/conversions/uploader.js';

const uuidOf = (n) => n.toString(16).padStart(32, '0');

/** A small world: users 1..count installed at hour `installHour`, and the clock at hour `nowHour`. */
function world({ count = 5, installHour = 10, nowHour = 16, overrides = {} } = {}) {
  const config = resolveConfig(overrides);
  const clock = createClock(0);
  const bus = createBus();
  bus.beginStage('test');
  const warehouse = createWarehouse(clock);
  const ledger = createLedger(clock);
  const google = createAdNetwork({ clock, config });
  const forwarder = createForwarder({ google, bus });
  const tracker = createEventTracker({ warehouse, stream: createEventStream(), bus, config });
  const uploader = createUploader({ warehouse, ledger, forwarder, tracker, bus, clock, config });
  const users = [];
  for (let n = 1; n <= count; n += 1) {
    users.push({ uuid: uuidOf(n), appInstanceId: `inst-${n}`, campaignId: 'C-101', installTs: installHour * HOUR + n, availableAt: 0 });
    google.recordInstall(`inst-${n}`, 'C-101');
  }
  warehouse.insert('users', users);
  clock.set(nowHour * HOUR);
  const candidates = users.map((user, i) => ({ uuid: user.uuid, value: 1 + i }));
  return { config, clock, warehouse, ledger, google, forwarder, uploader, users, candidates };
}

test('a second run in the same hour sends nobody: the ledger blocks every user', () => {
  const w = world();
  const first = w.uploader.upload({ path: 'predicted', candidates: w.candidates, modelId: 'm' });
  assert.equal(first.sent, 5);
  assert.equal(first.valueSent, 15);

  // The pings are not visible yet, so only the ledger can know about the first run.
  assert.equal(w.warehouse.scan('events').length, 0);
  const second = w.uploader.upload({ path: 'predicted', candidates: w.candidates, modelId: 'm' });
  assert.equal(second.sent, 0);
  assert.equal(second.blockedByLedger, 5);
  assert.equal(second.alreadySent, 0);
  assert.equal(w.google.conversions().length, 5);
  assert.deepEqual(w.google.duplicates(), []);
});

test('after the pings arrive, the ping gate blocks the user before the ledger is asked', () => {
  const w = world();
  w.uploader.upload({ path: 'predicted', candidates: w.candidates, modelId: 'm' });
  w.clock.set(w.clock.now() + w.config.pingLagHours * HOUR);
  const later = w.uploader.upload({ path: 'predicted', candidates: w.candidates, modelId: 'm' });
  assert.equal(later.alreadySent, 5);
  assert.equal(later.blockedByLedger, 0);
  assert.equal(later.sent, 0);
});

test('a prediction under the send floor is dropped, not raised, and the user is not consumed', () => {
  const w = world();
  const low = [{ uuid: w.users[0].uuid, value: w.config.sendFloor - 0.01 }];
  const outcome = w.uploader.upload({ path: 'predicted', candidates: low, modelId: 'm' });
  assert.equal(outcome.belowFloor, 1);
  assert.equal(outcome.sent, 0);
  assert.equal(w.ledger.keys('gconv:').length, 0, 'no reservation was written');
  assert.equal(w.google.conversions().length, 0);

  // A later run with a better price can still send this user.
  const again = w.uploader.upload({ path: 'predicted', candidates: [{ uuid: w.users[0].uuid, value: 0.9 }], modelId: 'm2' });
  assert.equal(again.sent, 1);
  assert.equal(w.google.conversions()[0].value, 0.9);
});

test('a user gets a prediction or a heal, never both', () => {
  const w = world();
  w.uploader.upload({ path: 'predicted', candidates: w.candidates.slice(0, 2), modelId: 'm' });
  const heal = w.uploader.upload({ path: 'healed', candidates: w.candidates, modelId: 'realized' });
  assert.equal(heal.blockedByLedger, 2);
  assert.equal(heal.sent, 3);
  assert.equal(w.google.conversions().length, 5);
  assert.deepEqual(w.google.duplicates(), []);
});

test('the heal path has no send floor: realized revenue is sent as it is', () => {
  const w = world();
  const outcome = w.uploader.upload({ path: 'healed', candidates: [{ uuid: w.users[0].uuid, value: 0.01 }], modelId: 'realized' });
  assert.equal(outcome.belowFloor, 0);
  assert.equal(outcome.sent, 1);
});

test('a timeout after delivery leaves the users reserved, so no later run sends them again', () => {
  const w = world();
  w.forwarder.injectFault('timeout-after-delivery');
  const first = w.uploader.upload({ path: 'predicted', candidates: w.candidates, modelId: 'm' });
  assert.equal(first.inDoubt, 5);
  assert.equal(first.sent, 0);
  assert.equal(w.google.conversions().length, 5, 'the ad network did receive them');
  assert.ok(w.ledger.keys('gconv:').every((key) => w.ledger.get(key).startsWith('p:')));

  const second = w.uploader.upload({ path: 'predicted', candidates: w.candidates, modelId: 'm' });
  assert.equal(second.blockedByLedger, 5);
  assert.equal(second.inDoubtHeld, 5);
  assert.equal(w.google.conversions().length, 5);
  assert.deepEqual(w.google.duplicates(), []);
});

test('a timeout before delivery also leaves the users reserved: the sender cannot tell the two cases apart', () => {
  const w = world();
  w.forwarder.injectFault('timeout-before-delivery');
  const first = w.uploader.upload({ path: 'predicted', candidates: w.candidates, modelId: 'm' });
  assert.equal(first.inDoubt, 5);
  assert.equal(w.google.conversions().length, 0);
  const second = w.uploader.upload({ path: 'predicted', candidates: w.candidates, modelId: 'm' });
  assert.equal(second.sent, 0);
  assert.equal(second.inDoubtHeld, 5);
});

test('a refusal from the ad network releases the users', () => {
  const w = world({ count: 2 });
  // The ad network does not know this app instance, so it refuses the request.
  w.warehouse.insert('users', [{ uuid: uuidOf(99), appInstanceId: 'inst-unknown', campaignId: 'C-101', installTs: 10 * HOUR, availableAt: 0 }]);
  const refused = w.uploader.upload({
    path: 'predicted',
    candidates: [...w.candidates, { uuid: uuidOf(99), value: 2 }],
    modelId: 'm',
  });
  assert.equal(refused.refused, 3);
  assert.match(refused.refusedReason, /Unknown app instance/);
  assert.equal(w.ledger.keys('gconv:').length, 0, 'every reservation was released');
  assert.equal(w.google.conversions().length, 0);

  const retry = w.uploader.upload({ path: 'predicted', candidates: w.candidates, modelId: 'm' });
  assert.equal(retry.sent, 2);
});

test('a user without an app instance is not sent', () => {
  const w = world({ count: 1 });
  w.warehouse.insert('users', [{ uuid: uuidOf(50), appInstanceId: null, campaignId: 'C-101', installTs: 10 * HOUR, availableAt: 0 }]);
  const outcome = w.uploader.upload({ path: 'predicted', candidates: [{ uuid: uuidOf(50), value: 3 }], modelId: 'm' });
  assert.equal(outcome.noIdentity, 1);
  assert.equal(outcome.sent, 0);
});

test('an event older than the freshness limit is stopped before it reaches the ad network', () => {
  const w = world({ installHour: 10, nowHour: 10 + 73 });
  const outcome = w.uploader.upload({ path: 'predicted', candidates: w.candidates, modelId: 'm' });
  assert.equal(outcome.tooOld, 5);
  assert.equal(outcome.sent, 0);
  assert.equal(w.google.conversions().length, 0);
});

test('the event is stamped with the install hour, which does not change between runs', () => {
  const w = world({ count: 1, installHour: 10 });
  w.uploader.upload({ path: 'predicted', candidates: w.candidates, modelId: 'm' });
  const [conversion] = w.google.conversions();
  assert.equal(conversion.eventTimestamp, 10 * HOUR);
  assert.ok(w.clock.now() - conversion.eventTimestamp < w.config.googleFreshnessHours * HOUR);
});

test('the largest values are sent first and listed first', () => {
  const w = world();
  const outcome = w.uploader.upload({ path: 'predicted', candidates: w.candidates, modelId: 'm' });
  assert.deepEqual(
    outcome.listing.map((item) => item.value),
    [5, 4, 3, 2, 1]
  );
});

test('a candidate id that is not a uuid is refused, not escaped', () => {
  const w = world();
  assert.throws(
    () => w.uploader.upload({ path: 'predicted', candidates: [{ uuid: "x' OR 1=1 --", value: 1 }], modelId: 'm' }),
    /not a valid uuid/
  );
});

test('the ad network refuses a stale event and a value of zero', () => {
  const config = resolveConfig();
  const clock = createClock(10 * DAY);
  const google = createAdNetwork({ clock, config });
  google.recordInstall('inst-1', 'C-101');
  const base = { eventName: 'e', appInstanceId: 'inst-1', value: 1, eventTimestamp: 10 * DAY - HOUR };
  assert.equal(google.ingest({ destination: 'd', events: [base] }).statusCode, 200);
  assert.equal(google.ingest({ destination: 'd', events: [{ ...base, eventTimestamp: 10 * DAY - 73 * HOUR }] }).statusCode, 400);
  assert.equal(google.ingest({ destination: 'd', events: [{ ...base, value: 0 }] }).statusCode, 400);
  assert.equal(google.ingest({ destination: 'd', validateOnly: true, events: [base] }).ingested, 0);
  assert.equal(google.conversions().length, 1);
});
