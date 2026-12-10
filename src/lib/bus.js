// Records each message that one project sends to another project.
// The webpage uses this record to show which projects talk in each stage.

export function createBus() {
  const stages = [];
  let current = null;

  return {
    beginStage(id) {
      current = { id, messages: new Map() };
      stages.push(current);
    },

    /** Record that `from` sent `count` items of `what` to `to`. */
    send(from, to, what, count = 1) {
      if (!current) throw new Error('Call beginStage before send.');
      const key = `${from}>${to}>${what}`;
      const existing = current.messages.get(key);
      if (existing) existing.count += count;
      else current.messages.set(key, { from, to, what, count });
    },

    /** All messages of a stage. A stage can begin more than one time; its messages are added together. */
    messagesFor(id) {
      const merged = new Map();
      for (const stage of stages) {
        if (stage.id !== id) continue;
        for (const [key, message] of stage.messages) {
          const existing = merged.get(key);
          if (existing) existing.count += message.count;
          else merged.set(key, { ...message });
        }
      }
      return [...merged.values()];
    },
  };
}
