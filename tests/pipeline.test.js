import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createPipeline, runPipeline } from '../src/pipeline.js';
import { DAY, HOUR } from '../src/config.js';

// One full default run, shared by the tests that only read it.
const base = runPipeline();

test('the default run: every build check passes and the model is promoted', () => {
  const { build, train, test: tested } = base.results;
  assert.equal(build.ok, true);
  assert.deepEqual(
    build.checks.filter((check) => !check.passed),
    []
  );
  assert.equal(tested.decision, 'promoted');
  assert.equal(tested.modelId, train.modelId);
  assert.deepEqual(base.errors, {});
});

test('the default run: the splits follow install time and the holdout is not fitted', () => {
  const { build, train } = base.results;
  assert.equal(build.bySplit.train + build.bySplit.dev + build.bySplit.test, build.users);
  assert.ok(train.fitRows < build.bySplit.train, 'the holdout users of the train block are not in the fit');
  assert.ok(build.holdout > 0);
});

test('the default run: the ad network gets each user one time', () => {
  const { score, heal, verify, network } = base.results;
  const sentByRuns = score.runs.reduce((a, run) => a + run.sent, 0) + heal.runs.reduce((a, run) => a + run.sent, 0);
  assert.equal(network.duplicates, 0);
  assert.equal(network.conversions, sentByRuns);
  assert.equal(verify.sent, sentByRuns, 'every conversion has an upload ping');
  assert.ok(sentByRuns > 0);
});

test('the default run: both protections against a second send did work', () => {
  const runs = base.results.score.runs;
  assert.ok(runs[1].blockedByLedger > 0, 'the second run is inside the ping delay, so the ledger blocks');
  assert.equal(runs[1].alreadySent, 0);
  assert.ok(
    runs.slice(2).some((run) => run.alreadySent > 0),
    'later runs see the pings'
  );
});

test('the default run: what was told is close to the target share of what was earned', () => {
  const { test: tested, verify } = base.results;
  assert.ok(tested.card.toldEarned > 0.6 && tested.card.toldEarned <= 1.0);
  assert.ok(verify.toldEarned > 0.5 && verify.toldEarned < 1.3, `live told/earned ${verify.toldEarned}`);
  assert.ok(tested.card.logHeadRatio < tested.card.meanHeadRatio, 'the log head prices lower than the dollar head');
});

test('the default run: the model is not worse than the two simple rankings', () => {
  const card = base.results.test.card;
  assert.ok(card.captureModelPct >= card.captureActivityPct);
  assert.ok(card.captureModelPct >= card.captureEarlyRevenuePct - 1);
});

test('the default run: each stage recorded the projects that talked', () => {
  const has = (stage, from, to) => base.messages[stage].some((m) => m.from === from && m.to === to && m.count > 0);
  assert.ok(has('collect', 'mobile-app', 'event-tracker'));
  assert.ok(has('collect', 'event-tracker', 'event-stream'));
  assert.ok(has('build', 'warehouse', 'arms.build'));
  assert.ok(has('train', 'arms.train', 'artifact-store'));
  assert.ok(has('test', 'arms.test', 'artifact-store'));
  assert.ok(has('score', 'arms.upload', 'ledger'));
  assert.ok(has('score', 'forwarder', 'google'));
  assert.ok(has('score', 'arms.upload', 'event-tracker'));
  assert.ok(has('heal', 'arms.heal', 'arms.upload'));
  assert.ok(has('verify', 'arms.verify', 'warehouse'));
});

test('the same seed gives the same run, and a different seed gives a different one', () => {
  const small = { usersPerDay: 30 };
  const a = runPipeline({ ...small, seed: 5 });
  const b = runPipeline({ ...small, seed: 5 });
  const c = runPipeline({ ...small, seed: 6 });
  assert.equal(JSON.stringify(a.results), JSON.stringify(b.results));
  assert.notEqual(a.results.train.modelId, c.results.train.modelId);
});

test('a model that the gate holds is never used: live scoring skips and nothing is sent by prediction', () => {
  const held = runPipeline({ gate: { maxOverPct: 1 } });
  assert.match(held.results.test.decision, /^held/);
  assert.equal(held.results.test.promoted, false);
  assert.ok(held.results.train.modelId, 'the model exists and latest-model points to it');
  for (const run of held.results.score.runs) assert.match(run.skipped, /Nothing is promoted/);
  assert.match(held.results.verify.skipped, /Nothing is promoted/);
});

test('seed 13 is the page example of a held model', () => {
  const held = runPipeline({ seed: 13 });
  assert.match(held.results.test.decision, /^held/);
  assert.equal(held.results.test.gate.find((check) => check.name === 'Over').passed, false);
});

test('a build with incomplete seven-day values fails its check and blocks training', () => {
  const pipeline = createPipeline({ usersPerDay: 30, maturityLagDays: 8 });
  pipeline.stages.collect();
  const build = pipeline.stages.build();
  assert.equal(build.ok, false);
  assert.equal(build.checks.find((check) => check.id === 'labels_mature').passed, false);
  assert.throws(() => pipeline.stages.train(), /Training is blocked/);
});

test('live scoring reads the promoted pointer only, never the latest pointer', () => {
  const pipeline = createPipeline({ usersPerDay: 30, seed: 5 });
  const { jobs, clock, artifacts } = pipeline.services;
  pipeline.stages.collect();
  pipeline.stages.build();
  pipeline.stages.train();
  assert.ok(artifacts.registry.readLatest(), 'a trained model exists');
  assert.equal(artifacts.registry.readPromoted(), null);
  clock.set(pipeline.config.buildDay * DAY + HOUR);
  assert.match(jobs.scoreLiveUsers().skipped, /Nothing is promoted/);
});

test('the test job refuses a model from another build', () => {
  const pipeline = createPipeline({ usersPerDay: 30, seed: 5 });
  pipeline.stages.collect();
  pipeline.stages.build();
  pipeline.stages.train();
  pipeline.services.clock.set(pipeline.services.clock.now() + 60);
  pipeline.services.jobs.buildTrainingData();
  assert.throws(() => pipeline.stages.test(), /different build/);
});

test('live scoring skips when the product norms are missing', () => {
  const pipeline = createPipeline({ usersPerDay: 30, seed: 5, gate: { maxOverPct: 100, maxMissedPct: 100, minToldEarned: 0, maxToldEarned: 100 } });
  const { jobs, clock, warehouse } = pipeline.services;
  pipeline.stages.collect();
  pipeline.stages.build();
  pipeline.stages.train();
  assert.equal(pipeline.stages.test().decision, 'promoted');
  warehouse.replace('whale_product_norms', []);
  clock.set(pipeline.config.buildDay * DAY + HOUR);
  assert.match(jobs.scoreLiveUsers().skipped, /whale_product_norms holds no rows/);
});

test('the live cohort holds only users whose feature window closed', () => {
  const pipeline = createPipeline({ usersPerDay: 30, seed: 5, gate: { maxOverPct: 100, maxMissedPct: 100, minToldEarned: 0, maxToldEarned: 100 } });
  const { jobs, clock, warehouse } = pipeline.services;
  pipeline.stages.collect();
  pipeline.stages.build();
  pipeline.stages.train();
  pipeline.stages.test();
  const now = pipeline.config.buildDay * DAY + 9 * HOUR;
  clock.set(now);
  jobs.scoreLiveUsers();
  const live = warehouse.scan('whale_live_features_4h');
  assert.ok(live.length > 0);
  for (const row of live) {
    const age = now - row.installTs;
    assert.ok(age > 5 * HOUR && age <= 24 * HOUR, `age ${age / HOUR} h`);
    assert.ok(row.max_offset_used < 4 * HOUR);
    assert.equal(row.label_d7_ltv, undefined, 'a live row has no label');
  }
});
