// Stand-in for the Event Tracker, the ingestion API that the apps post events to.
// It does three things:
//   1. It writes each app event to the warehouse.
//   2. It forwards a small copy of each event to the event stream, in batches.
//   3. It accepts an upload ping from the job host after a conversion is delivered.

import { isUuid } from '../lib/hash.js';

const EVENTS_PER_RECORD = 100;
const KNOWN_SOURCES = new Set(['app', 'push', 'search', 'ads']);

export function createEventTracker({ warehouse, stream, bus, config }) {
  let buffer = [];
  let rejected = 0;

  const flush = () => {
    if (buffer.length === 0) return;
    const records = [];
    for (let i = 0; i < buffer.length; i += EVENTS_PER_RECORD) {
      const chunk = buffer.slice(i, i + EVENTS_PER_RECORD);
      records.push({ partitionKey: chunk[0].uuid, data: { api_instance_id: 'tracker-1', events: chunk } });
    }
    stream.putRecords(records);
    bus.send('event-tracker', 'event-stream', 'stream records', records.length);
    buffer = [];
  };

  return {
    /** Events posted by the apps. Bad events are refused, not repaired. */
    post(events, installDayOf) {
      const accepted = [];
      for (const event of events) {
        if (!isUuid(event.uuid) || !KNOWN_SOURCES.has(event.source) || !Number.isFinite(event.ts)) {
          rejected += 1;
          continue;
        }
        accepted.push({ ...event, availableAt: event.ts + config.eventIngestLagSeconds });
        buffer.push({ uuid: event.uuid, install_day: installDayOf(event.uuid), event: event.event });
      }
      warehouse.insert('events', accepted);
      bus.send('event-tracker', 'warehouse', 'app events', accepted.length);
      flush();
      return { accepted: accepted.length, rejected };
    },

    /**
     * A ping from the job host: "this conversion was delivered".
     * The ping is the durable record of a send. It lands in the events table like any event,
     * but only after pingLagHours. Until then, only the ledger knows about the send.
     */
    ping({ uuid, ts, eventName, value, source, modelId }) {
      warehouse.insert('events', [
        {
          uuid,
          ts,
          source: 'app',
          event: `${eventName}_upload`,
          value: 0,
          seq: Number.MAX_SAFE_INTEGER,
          conversionValue: value,
          conversionSource: source,
          modelId,
          availableAt: ts + config.pingLagHours * 3600,
        },
      ]);
    },

    rejectedCount: () => rejected,
  };
}
