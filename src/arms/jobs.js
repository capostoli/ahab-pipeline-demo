// Stand-in for the job host: the service that runs the Ahab jobs on a schedule.
// Each job is one function. A job reads its inputs from the shared services, does one stage,
// and returns a summary. A job never retries by itself, and a failed stage stops the sequence.
//
//   buildTrainingData   PARTS 1 to 6: raw rows -> labelled feature table, then checks
//   trainModel          fit on train, tune on dev, upload the bundle, write `latest-model`
//   testModel           score the test block one time, apply the gate, write `promoted-model`
//   scoreLiveUsers      PART 7: build the live cohort, score with the promoted model, send
//   healConversions     send users by realized revenue, when the model did not send them
//   verify              after day 7: compare what was told with what was earned

import { DAY, HOUR, formatTime } from '../config.js';
import { contentId } from '../lib/hash.js';
import { buildTrainingUsers, buildLiveUsers } from './sql/part1-users.js';
import { buildEventSteps } from './sql/part2-events.js';
import { buildFeatures } from './sql/part4-features.js';
import { runChecks } from './sql/part6-checks.js';
import { CONTRACT_VERSION } from '../ml/contract.js';
import { train, withLabels } from '../ml/train.js';
import { scoreRows, shortlist, projectedValue } from '../ml/score.js';
import { scorecard, gateChecks } from '../ml/evaluate.js';
import { promotionGuard } from './promotion-guard.js';

const DATASET_KEY = 'pointers/training-dataset.json';

export function createJobs({ warehouse, artifacts, uploader, bus, clock, config }) {
  const { store, registry } = artifacts;
  const runId = (job) => `${formatTime(clock.now()).slice(0, 16).replace(/[- :]/g, '')}-${contentId(`${config.seed}:${job}:${clock.now()}`).slice(0, 6)}`;

  // ---------------------------------------------------------------------------------------------
  function buildTrainingData() {
    const buildId = runId('build');
    const window = {
      installStartDay: config.installStartDay,
      trainDevCutoffDay: config.trainDevCutoffDay,
      devTestCutoffDay: config.devTestCutoffDay,
      installEndDay: config.installEndDay,
    };
    // The record is written BEFORE the tables change, marked not ready.
    // A build that fails or stops part way leaves training blocked.
    store.put(DATASET_KEY, { buildId, contract: CONTRACT_VERSION, window, ready: false });
    bus.send('arms.build', 'artifact-store', 'dataset record (not ready)');

    const part1 = buildTrainingUsers({ warehouse, config });
    const part23 = buildEventSteps({ warehouse, config, prefix: 'whale' });
    bus.send('warehouse', 'arms.build', 'raw events', part23.eventsRead);
    bus.send('warehouse', 'arms.build', 'user and revenue rows', part1.users);
    const part4 = buildFeatures({ warehouse, config, prefix: 'whale', computeNorm: true });
    bus.send('arms.build', 'warehouse', 'whale_* table rows', part1.users + part23.steps + part4.rows);

    const checks = runChecks({ warehouse, config, now: clock.now() });
    const failed = checks.filter((check) => !check.passed);
    if (failed.length === 0) {
      store.put(DATASET_KEY, { buildId, contract: CONTRACT_VERSION, window, ready: true });
      bus.send('arms.build', 'artifact-store', 'dataset record (ready)');
    }

    const users = warehouse.scan('whale_users');
    const tierCounts = {};
    for (const user of users) tierCounts[user.label_tier] = (tierCounts[user.label_tier] ?? 0) + 1;
    const bySplit = {};
    for (const user of users) bySplit[user.split] = (bySplit[user.split] ?? 0) + 1;

    return {
      buildId,
      ok: failed.length === 0,
      window,
      users: part1.users,
      bySplit,
      holdout: users.filter((user) => user.holdout).length,
      eventsRead: part23.eventsRead,
      steps: part23.steps,
      featureRows: part4.rows,
      ladder: part1.ladder,
      tierCounts,
      checks,
    };
  }

  // ---------------------------------------------------------------------------------------------
  function trainModel() {
    const dataset = store.get(DATASET_KEY);
    if (!dataset || !dataset.ready) {
      throw new Error('Training is blocked. The training dataset is not marked ready. Run a full build first.');
    }
    const id = runId('train');
    bus.send('arms.train', 'ml', 'start train step');
    const rows = warehouse.scan('whale_features_4h');
    bus.send('warehouse', 'ml', 'feature rows (read only)', rows.length);
    const result = train({ rows, config, runId: id, datasetId: dataset.buildId });
    bus.send('ml', 'arms.train', 'model bundle and metrics');

    const prefix = `runs/${id}/models`;
    store.put(`${prefix}/models.json`, result.models);
    store.put(`${prefix}/thresholds.json`, result.thresholds);
    store.put(`${prefix}/training-dataset.json`, dataset);
    // The pointer is written after the bundle is in the store, never before.
    registry.writeLatest(prefix);
    bus.send('arms.train', 'artifact-store', 'bundle, then latest-model pointer', 2);

    return { runId: id, prefix, modelId: result.models.model_id, thresholds: result.thresholds, ...result.metrics };
  }

  // ---------------------------------------------------------------------------------------------
  function testModel() {
    const latest = registry.readLatest();
    if (!latest) throw new Error('Nothing to test. No model was trained.');
    const bundle = registry.loadBundle(latest);
    bus.send('artifact-store', 'arms.test', 'latest bundle');
    const dataset = store.get(DATASET_KEY);
    if (bundle.dataset !== dataset.buildId) {
      throw new Error('The model comes from a different build than the current tables. The test is refused.');
    }

    bus.send('arms.test', 'ml', 'start test step');
    const all = warehouse.scan('whale_features_4h');
    const testRows = all.filter((row) => row.split === 'test' && !row.holdout);
    const holdoutRows = all.filter((row) => row.holdout);
    bus.send('warehouse', 'ml', 'test rows (read only)', testRows.length + holdoutRows.length);
    const card = scorecard(withLabels(scoreRows(bundle, testRows), testRows), bundle.thresholds, config);
    const holdoutCard = scorecard(withLabels(scoreRows(bundle, holdoutRows), holdoutRows), bundle.thresholds, config);
    bus.send('ml', 'arms.test', 'scorecard');

    const gate = gateChecks(card, config.gate);
    const gatePassed = gate.every((check) => check.passed);
    const promoted = registry.readPromoted();
    const guard = promotionGuard(promoted ? registry.loadBundle(promoted) : null, bundle, config);

    let decision;
    if (!gatePassed) decision = 'held: the gate did not pass';
    else if (!guard.allowed) decision = `held: ${guard.reason}`;
    else {
      registry.writePromoted(latest.prefix);
      bus.send('arms.test', 'artifact-store', 'promoted-model pointer');
      decision = 'promoted';
    }
    store.put(`${latest.prefix}/scorecard.json`, { card, holdoutCard, gate, decision });

    return { modelId: bundle.model_id, card, holdoutCard, gate, gatePassed, guard, decision, promoted: decision === 'promoted' };
  }

  // ---------------------------------------------------------------------------------------------
  function scoreLiveUsers() {
    const now = clock.now();
    const base = { at: now, atText: formatTime(now) };

    // Checked before any warehouse work, so a skip costs nothing.
    const pointer = registry.readPromoted();
    if (!pointer) return { ...base, skipped: 'Nothing is promoted. Scoring never uses a model that did not pass the gate.' };
    const bundle = registry.loadBundle(pointer);
    bus.send('artifact-store', 'arms.score', 'promoted bundle');

    const prefix = 'whale_live';
    const cohort = buildLiveUsers({ warehouse, config, now, prefix });
    const events = buildEventSteps({ warehouse, config, prefix });
    bus.send('warehouse', 'arms.score', 'cohort events', events.eventsRead);
    try {
      buildFeatures({ warehouse, config, prefix, computeNorm: false });
    } catch (error) {
      if (error.code === 'NORMS_MISSING') return { ...base, skipped: `${error.message} The run is skipped.` };
      throw error;
    }
    bus.send('arms.score', 'warehouse', 'whale_live_* table rows', cohort.users + events.steps + cohort.users);

    const rows = warehouse.scan(`${prefix}_features_4h`);
    bus.send('arms.score', 'ml', 'start score step');
    const scores = scoreRows(bundle, rows);
    const selected = shortlist(scores, bundle.thresholds);
    bus.send('ml', 'arms.score', 'scores and shortlist', scores.length);

    // Keep every score, so that verification can later compare them with real value.
    warehouse.insert(
      'ahab_live_scores',
      scores.map((score) => ({ ...score, projected: projectedValue(score, bundle.thresholds), scoredAt: now, modelId: bundle.model_id }))
    );

    bus.send('arms.score', 'arms.upload', 'shortlist', selected.length);
    const outcome = uploader.upload({
      path: 'predicted',
      candidates: selected.map((s) => ({ uuid: s.uuid, value: s.projected })),
      modelId: bundle.model_id,
    });

    return { ...base, cohort: cohort.users, scored: scores.length, shortlisted: selected.length, modelId: bundle.model_id, ...outcome };
  }

  // ---------------------------------------------------------------------------------------------
  function healConversions() {
    const now = clock.now();
    // The same age window as live scoring. The lower bound makes sure that the model looked first.
    const fromTs = now - config.liveWindowOpenHours * HOUR;
    const toTs = now - config.liveWindowCloseHours * HOUR;
    const users = warehouse.scan('users', (u) => u.installTs >= fromTs && u.installTs < toTs);
    const candidates = [];
    for (const user of users) {
      const earned = warehouse.lookup('revenue_summary', 'uuid', user.uuid).reduce((total, row) => total + row.amount, 0);
      if (earned >= config.healMinRevenue) candidates.push({ uuid: user.uuid, value: Math.round(earned * 1e6) / 1e6 });
    }
    bus.send('warehouse', 'arms.heal', 'users with realized revenue', users.length);
    bus.send('arms.heal', 'arms.upload', 'earners above the minimum', candidates.length);
    const outcome = uploader.upload({ path: 'healed', candidates, modelId: 'realized' });
    return { at: now, atText: formatTime(now), usersRead: users.length, clearedMinimum: candidates.length, ...outcome };
  }

  // ---------------------------------------------------------------------------------------------
  function verify() {
    const now = clock.now();
    const pointer = registry.readPromoted();
    if (!pointer) return { skipped: 'Nothing is promoted, so nothing was scored or sent.' };
    const bundle = registry.loadBundle(pointer);
    bus.send('artifact-store', 'arms.verify', 'promoted bundle (frozen)');

    // The newest score of each user that live scoring saw.
    const latest = new Map();
    for (const score of warehouse.scan('ahab_live_scores')) latest.set(score.uuid, score);
    const pings = new Map();
    for (const ping of warehouse.scan('events', (e) => e.event === `${config.eventName}_upload`)) pings.set(ping.uuid, ping);
    const users = new Map(warehouse.scan('users').map((u) => [u.uuid, u]));

    const results = [];
    for (const [uuid, score] of latest) {
      const user = users.get(uuid);
      if (user.installTs + 8 * DAY + config.revenueReportLagHours * HOUR > now) continue;
      const actual = warehouse
        .lookup('revenue_summary', 'uuid', uuid)
        .reduce((total, row) => (row.ts < user.installTs + 8 * DAY ? total + row.amount : total), 0);
      const ping = pings.get(uuid);
      results.push({
        uuid,
        campaignId: user.campaignId,
        modelId: score.modelId,
        p_select: score.p_select,
        predicted_d7: score.projected,
        actual_d7: Math.round(actual * 1e6) / 1e6,
        sent: Boolean(ping),
        sent_by: ping ? ping.conversionSource : null,
        told: ping ? ping.conversionValue : 0,
      });
    }
    bus.send('warehouse', 'arms.verify', 'matured revenue and upload pings', results.length);
    warehouse.replace('ahab_verification_results', results);
    bus.send('arms.verify', 'warehouse', 'verification rows', results.length);

    const floor = config.valueFloor;
    const worth = results.filter((r) => r.actual_d7 >= floor);
    const sent = results.filter((r) => r.sent);
    const predicted = sent.filter((r) => r.sent_by === 'predicted');
    const healed = sent.filter((r) => r.sent_by === 'healed');
    const total = (rows, key) => rows.reduce((a, r) => a + r[key], 0);
    const byCampaign = [...new Set(results.map((r) => r.campaignId))].sort().map((campaignId) => {
      const mine = sent.filter((r) => r.campaignId === campaignId);
      const all = results.filter((r) => r.campaignId === campaignId);
      return {
        campaignId,
        users: all.length,
        sent: mine.length,
        told: total(mine, 'told'),
        earnedBySent: total(mine, 'actual_d7'),
        earnedByAll: total(all, 'actual_d7'),
      };
    });

    return {
      at: now,
      atText: formatTime(now),
      modelId: bundle.model_id,
      users: results.length,
      worthFloor: worth.length,
      sent: sent.length,
      sentByPrediction: predicted.length,
      sentByHeal: healed.length,
      told: total(sent, 'told'),
      earnedBySent: total(sent, 'actual_d7'),
      earnedByAll: total(results, 'actual_d7'),
      toldEarned: total(sent, 'told') / total(sent, 'actual_d7'),
      toldEarnedPredicted: total(predicted, 'told') / total(predicted, 'actual_d7'),
      missedPct: (100 * worth.filter((r) => !r.sent).length) / Math.max(worth.length, 1),
      overPct: (100 * sent.filter((r) => r.actual_d7 < floor).length) / Math.max(sent.length, 1),
      byCampaign,
      sample: [...sent].sort((a, b) => b.told - a.told).slice(0, 8),
    };
  }

  return { buildTrainingData, trainModel, testModel, scoreLiveUsers, healConversions, verify };
}
