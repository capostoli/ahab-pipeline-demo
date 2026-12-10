// Run the pipeline for many seeds and print the numbers that the promotion gate reads.
// The demo gate limits in src/config.js were chosen from this table.
// Usage: node tools/sweep.js [firstSeed] [count] [usersPerDay]

import { runPipeline } from '../src/pipeline.js';

const first = Number(process.argv[2] ?? 1);
const count = Number(process.argv[3] ?? 10);
const usersPerDay = Number(process.argv[4] ?? 100);
const f = (value, digits = 1) => (Number.isFinite(value) ? value.toFixed(digits) : '  n/a').padStart(6);

console.log('  seed  worth%   sel%  missed   over  told/e   mean    log  capM   capR   capA  heal  sent  v.t/e  v.miss v.over  dup   ms  decision');
for (let seed = first; seed < first + count; seed += 1) {
  const started = Date.now();
  const { results, errors } = runPipeline({ seed, usersPerDay });
  const ms = Date.now() - started;
  const { train, test, heal, verify, network } = results;
  if (!test) {
    console.log(`${String(seed).padStart(6)}  no test: ${JSON.stringify(errors)}`);
    continue;
  }
  const c = test.card;
  const healed = heal.runs.reduce((a, r) => a + r.sent, 0);
  const v = verify.skipped ? {} : verify;
  console.log(
    [
      String(seed).padStart(6),
      f(train.worthFloorInFitPct),
      f(c.selectedSharePct),
      f(c.missedPct),
      f(c.overPct),
      f(c.toldEarned, 3),
      f(c.meanHeadRatio, 3),
      f(c.logHeadRatio, 3),
      f(c.captureModelPct),
      f(c.captureEarlyRevenuePct),
      f(c.captureActivityPct),
      String(healed).padStart(5),
      String(v.sent ?? 0).padStart(5),
      f(v.toldEarned, 3),
      f(v.missedPct),
      f(v.overPct),
      String(network?.duplicates ?? 0).padStart(4),
      String(ms).padStart(5),
      ' ' + test.decision,
    ].join(' ')
  );
}
