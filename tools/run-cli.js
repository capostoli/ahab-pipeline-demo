// Run the whole pipeline in the terminal and print the main numbers.
// Usage: node tools/run-cli.js [seed] [usersPerDay]

import { runPipeline } from '../src/pipeline.js';

const overrides = {};
if (process.argv[2] !== undefined) overrides.seed = Number(process.argv[2]);
if (process.argv[3] !== undefined) overrides.usersPerDay = Number(process.argv[3]);
const started = Date.now();
const { config, results, errors } = runPipeline(overrides);
const ms = Date.now() - started;
const { seed, usersPerDay } = config;

const fmt = (value, digits = 2) => (Number.isFinite(value) ? value.toFixed(digits) : String(value));
const { collect, build, train, test, score, heal, verify, network } = results;

console.log(`seed ${seed}, ${usersPerDay} users a day, ${ms} ms`);
console.log(
  `collect  ${collect.users} users, ${collect.events} events, ${collect.revenueRows} revenue rows, ${collect.streamRecords} stream records`
);
if (build) {
  console.log(
    `build    ok=${build.ok}  users=${build.users}  splits=${JSON.stringify(build.bySplit)}  holdout=${build.holdout}  steps=${build.steps}`
  );
  for (const check of build.checks) console.log(`         ${check.passed ? 'PASS' : 'FAIL'}  ${check.name}: ${check.detail}`);
  console.log(`         tiers ${JSON.stringify(build.tierCounts)}`);
}
if (train) {
  console.log(
    `train    model=${train.modelId}  fit=${train.fitRows}  dev=${train.devRows}  worthFloor=${fmt(train.worthFloorInFitPct, 1)}%  l2=${train.l2}`
  );
  console.log(
    `         cut=${fmt(train.thresholds.cut, 4)}  priceScale=${fmt(train.thresholds.priceScale, 4)}  dev: missed=${fmt(train.dev.missedPct, 1)}%  over=${fmt(train.dev.overPct, 1)}%  told/earned=${fmt(train.dev.toldEarned, 3)}`
  );
}
if (test) {
  const c = test.card;
  console.log(
    `test     selected=${c.selected}/${c.users} (${fmt(c.selectedSharePct, 1)}%)  missed=${fmt(c.missedPct, 1)}%  over=${fmt(c.overPct, 1)}%  told/earned=${fmt(c.toldEarned, 3)}`
  );
  console.log(`         mean head ratio=${fmt(c.meanHeadRatio, 3)}  log head ratio=${fmt(c.logHeadRatio, 3)}`);
  console.log(
    `         capture: model=${fmt(c.captureModelPct, 1)}%  early revenue=${fmt(c.captureEarlyRevenuePct, 1)}%  activity=${fmt(c.captureActivityPct, 1)}%`
  );
  console.log(`         gate: ${test.gate.map((g) => `${g.name} ${g.passed ? 'PASS' : 'FAIL'}`).join(', ')}  ->  ${test.decision}`);
  const h = test.holdoutCard;
  console.log(
    `         holdout: users=${h.users}  missed=${fmt(h.missedPct, 1)}%  over=${fmt(h.overPct, 1)}%  told/earned=${fmt(h.toldEarned, 3)}`
  );
}
for (const [id, message] of Object.entries(errors)) console.log(`ERROR    ${id}: ${message}`);
for (const run of score.runs) {
  if (run.skipped) console.log(`score    ${run.atText}  SKIPPED: ${run.skipped}`);
  else {
    console.log(
      `score    ${run.atText}  cohort=${run.cohort}  shortlist=${run.shortlisted}  noId=${run.noIdentity}  belowFloor=${run.belowFloor}  pingGate=${run.alreadySent}  ledger=${run.blockedByLedger}  sent=${run.sent}  $${fmt(run.valueSent)}`
    );
  }
}
for (const run of heal.runs) {
  console.log(
    `heal     ${run.atText}  read=${run.usersRead}  cleared=${run.clearedMinimum}  pingGate=${run.alreadySent}  ledger=${run.blockedByLedger}  sent=${run.sent}  $${fmt(run.valueSent)}`
  );
}
if (verify && !verify.skipped) {
  console.log(
    `verify   ${verify.atText}  users=${verify.users}  worthFloor=${verify.worthFloor}  sent=${verify.sent} (${verify.sentByPrediction} predicted, ${verify.sentByHeal} healed)`
  );
  console.log(
    `         told=$${fmt(verify.told)}  earned by sent=$${fmt(verify.earnedBySent)}  told/earned=${fmt(verify.toldEarned, 3)}  missed=${fmt(verify.missedPct, 1)}%  over=${fmt(verify.overPct, 1)}%`
  );
  for (const row of verify.byCampaign) {
    console.log(`         ${row.campaignId}  users=${row.users}  sent=${row.sent}  told=$${fmt(row.told)}  earned=$${fmt(row.earnedBySent)}`);
  }
  console.log(`network  conversions=${network.conversions}  duplicates=${network.duplicates}`);
} else if (verify) {
  console.log(`verify   SKIPPED: ${verify.skipped}`);
}
