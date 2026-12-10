// PART 2 and PART 3. Merge the event sources into one ordered timeline for each user,
// then number the steps and group them into sessions.
//
// The order key must be unique. If two rows can tie, the warehouse can resolve the tie one way
// when it numbers the steps and another way when it looks up the neighbour. Then every
// "what came next" value is wrong, and nothing reports an error.
// The key here is (time, source rank, ingestion sequence). The step number is computed one time,
// and every gap and session comes from that one ordering.

import { DAY } from '../../config.js';
import { SOURCE_RANK } from '../../mobile-app/population.js';

export const orderKey = (event) => [event.ts, SOURCE_RANK[event.source], event.seq];

export function compareEvents(a, b) {
  return a.ts - b.ts || SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || a.seq - b.seq;
}

/** Order one user's events and add step, gap and session. Pure function. */
export function toSteps(events, installTs, sessionGapSeconds) {
  const ordered = [...events].sort(compareEvents);
  let session = 0;
  return ordered.map((event, index) => {
    const gap = index === 0 ? null : event.ts - ordered[index - 1].ts;
    if (index === 0 || gap > sessionGapSeconds) session += 1;
    return {
      uuid: event.uuid,
      step: index + 1,
      ts: event.ts,
      offset: event.ts - installTs,
      source: event.source,
      event: event.event,
      value: event.value,
      seq: event.seq,
      gap,
      session,
    };
  });
}

/**
 * Read the first day of events of each user in `${prefix}_users` and write `${prefix}_event_steps`.
 * Upload pings are delivery records, not user behaviour, so they are left out.
 */
export function buildEventSteps({ warehouse, config, prefix }) {
  const users = warehouse.scan(`${prefix}_users`);
  const steps = [];
  let eventsRead = 0;
  for (const user of users) {
    const events = warehouse
      .lookup('events', 'uuid', user.uuid)
      .filter((e) => !e.event.endsWith('_upload') && e.ts >= user.installTs && e.ts < user.installTs + DAY);
    eventsRead += events.length;
    for (const step of toSteps(events, user.installTs, config.sessionGapMinutes * 60)) steps.push(step);
  }
  warehouse.replace(`${prefix}_event_steps`, steps);
  return { eventsRead, steps: steps.length };
}
