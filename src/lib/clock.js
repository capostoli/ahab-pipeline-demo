// The simulated clock. Every store that holds data reads the time from here.
// A row that becomes available in the future is not visible, so no job can read ahead of its own time.

export function createClock(startSeconds = 0) {
  let now = startSeconds;
  return {
    now: () => now,
    set(seconds) {
      if (seconds < now) throw new Error(`The clock cannot go back from ${now} to ${seconds}.`);
      now = seconds;
    },
  };
}
