// Stand-in for the event stream (a managed, sharded stream in production).
// The tracker writes batched records. A reader keeps a checkpoint so that a later run can resume.
//
// Production status that this demo keeps: the reader exists, but live scoring from the stream
// was not switched on. The live job reads the warehouse. See arms/score-live-users.js.

export function createEventStream() {
  const records = [];

  return {
    putRecords(batch) {
      for (const record of batch) {
        records.push({ sequenceNumber: records.length + 1, ...record });
      }
      return batch.length;
    },

    /** Records after the given sequence number. The stream keeps no cursor for a reader. */
    getRecords(afterSequenceNumber = 0, limit = 1000) {
      return records.slice(afterSequenceNumber, afterSequenceNumber + limit);
    },

    recordCount: () => records.length,
  };
}

/**
 * A reader that stores its position in the ledger.
 * It writes the checkpoint after the handler finishes. A failure before that point
 * delivers the same records again on the next run (at-least-once delivery).
 */
export function createStreamReader({ stream, ledger, name }) {
  const key = `ahab:stream:checkpoint:${name}`;
  return {
    readNext(handler, limit = 1000) {
      const after = Number(ledger.get(key) ?? 0);
      const batch = stream.getRecords(after, limit);
      if (batch.length === 0) return 0;
      handler(batch);
      ledger.set(key, String(batch[batch.length - 1].sequenceNumber));
      return batch.length;
    },
  };
}
