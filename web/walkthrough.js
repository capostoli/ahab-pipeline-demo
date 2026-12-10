// Turns one run of the simulation into the script of the walkthrough: scenes, and beats inside each scene.
// A beat is one message between two projects, with a caption that uses the numbers of the run.
// This file has no browser code, so the tests can read the script.

import { NODES, EDGES, JOBS, MODEL_CODE, STAGES, LOOP_EDGES } from './system-map.js';

// ------------------------------------------------------------------------------------- numbers

export const int = (n) => Math.round(n).toLocaleString('en-US');
export const usd = (n, digits = 2) =>
  Number.isFinite(n) ? `$${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}` : 'n/a';
export const pct = (n, digits = 1) => (Number.isFinite(n) ? `${n.toFixed(digits)}%` : 'n/a');
export const ratio = (n) => (Number.isFinite(n) ? n.toFixed(2) : 'n/a');
const sumOf = (items, key) => items.reduce((total, item) => total + (item[key] ?? 0), 0);
/** "1 ping", "57 pings". */
const some = (n, one, many) => `${int(n)} ${n === 1 ? one : many}`;
const list = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

// ------------------------------------------------------------------------------------- names

const nodeById = new Map(NODES.map((node) => [node.id, node]));
const edgeIds = new Set(EDGES.map((edge) => edge.id));
const jobByBus = new Map(JOBS.map((job) => [job.bus, job]));

export const isInside = (id) => id.startsWith('arms.') || id === MODEL_CODE.bus;
/** The simulation names each job. On the map, every job and the model code are inside the ARMS box. */
export const collapse = (id) => (isInside(id) ? 'arms' : id);

export function busName(id) {
  if (id === MODEL_CODE.bus) return 'ARMS: model code';
  const job = jobByBus.get(id);
  if (job) return `ARMS: ${job.label}`;
  return nodeById.get(id)?.title ?? id;
}

// ------------------------------------------------------------------------------------- captions

/**
 * One caption for each message of the simulation. The key is "stage|from>to|what".
 * Each function gets the message count `n` and the run, and returns a caption or { caption, facts }.
 */
const CAPTIONS = {
  // collect
  'collect|google>mobile-app|installs from campaigns': ({ n, r }) => {
    const campaigns = r.collect.byCampaign;
    const bidders = campaigns.filter((campaign) => campaign.bidsOnAhab).length;
    return `${some(campaigns.length, 'campaign brings', 'campaigns bring')} ${int(n)} installs in ${int(r.collect.days)} days. ${
      bidders === 1 ? 'One of them bids' : `${int(bidders)} of them bid`
    } on the Ahab value.`;
  },
  'collect|mobile-app>event-tracker|app events': ({ n }) =>
    `The apps post ${int(n)} events to the Event Tracker. Each action of a user is one event.`,
  'collect|event-tracker>warehouse|app events': ({ n }) => `The tracker checks each event and writes it to the warehouse: ${int(n)} rows.`,
  'collect|event-tracker>event-stream|stream records': ({ n }) =>
    `The tracker also sends a small copy to the event stream: ${some(n, 'record', 'records')}, with up to 100 events in one record.`,
  'collect|revenue-feeds>warehouse|revenue rows': ({ n, c }) =>
    `The revenue processors load ${int(n)} revenue rows from partner reports. A report arrives ${int(c.revenueReportLagHours)} hours late.`,

  // build
  'build|arms.build>artifact-store|dataset record (not ready)': () =>
    'The Build job first writes a dataset record that is marked not ready. A build that stops part way leaves training blocked.',
  'build|warehouse>arms.build|raw events': ({ n }) => `The Build job reads ${int(n)} raw events from the warehouse.`,
  'build|warehouse>arms.build|user and revenue rows': ({ n, c }) =>
    `It reads the user and revenue rows of ${int(n)} users from ${int(c.windowDays)} install days.`,
  'build|arms.build>warehouse|whale_* table rows': ({ n, c }) =>
    `It writes ${int(n)} rows of whale_* tables. No feature reads an event at or after hour ${int(c.featureWindowHours)}.`,
  'build|arms.build>artifact-store|dataset record (ready)': ({ r }) => {
    const passed = r.build.checks.filter((check) => check.passed).length;
    return `${int(passed)} of ${int(r.build.checks.length)} checks passed. The job marks the dataset ready, and training can start.`;
  },

  // train
  'train|arms.train>ml|start train step': () => 'The Train job starts the model code as a separate process.',
  'train|warehouse>ml|feature rows (read only)': ({ n, r }) =>
    `The model code reads ${int(n)} feature rows from the warehouse, read only. It fits on ${int(r.train.fitRows)} rows of the train block.`,
  'train|ml>arms.train|model bundle and metrics': ({ r }) =>
    `The model code returns a bundle and its metrics. On the dev block: Missed ${pct(r.train.dev.missedPct)}, told / earned ${ratio(r.train.dev.toldEarned)}.`,
  'train|arms.train>artifact-store|bundle, then latest-model pointer': () =>
    'The Train job stores the bundle first. Then it writes the latest-model pointer.',

  // test
  'test|artifact-store>arms.test|latest bundle': () => 'The Test job loads the latest bundle from the artifact store.',
  'test|arms.test>ml|start test step': () => 'The Test job starts the model code for the test step.',
  'test|warehouse>ml|test rows (read only)': ({ n }) => `The model code reads ${int(n)} rows: the test block and the permanent holdout.`,
  'test|ml>arms.test|scorecard': ({ r }) => ({
    caption: `The scorecard returns: ${r.test.gate.map((check) => `${check.name} ${gateValue(check)}`).join(', ')}.`,
    facts: gateFacts(r.test),
  }),
  'test|arms.test>artifact-store|promoted-model pointer': ({ r }) =>
    `All ${int(r.test.gate.length)} numbers are inside the limits. The Test job writes the promoted-model pointer, and live scoring can use this model.`,

  // score
  'score|artifact-store>arms.score|promoted bundle': ({ n }) =>
    `Each of the ${some(n, 'run', 'runs')} loads the promoted bundle first. A run never falls back to the latest model.`,
  'score|warehouse>arms.score|cohort events': ({ n }) => `The Score job reads ${int(n)} events of the live cohort from the warehouse.`,
  'score|arms.score>warehouse|whale_live_* table rows': ({ n }) =>
    `It writes ${int(n)} rows of whale_live_* tables with the same feature code as the training table.`,
  'score|arms.score>ml|start score step': () => 'The Score job starts the model code to score the cohort.',
  'score|ml>arms.score|scores and shortlist': ({ n, r }) =>
    `The model code returns ${int(n)} scores. It selects ${int(sumOf(doneRuns(r), 'shortlisted'))} of them and gives each one a price.`,
  'score|arms.score>arms.upload|shortlist': ({ n, r }) =>
    `The Score job gives the Upload job ${some(n, 'shortlist entry', 'shortlist entries')} from ${some(doneRuns(r).length, 'run', 'runs')}. One user can be on the shortlist of several runs.`,
  'score|warehouse>arms.upload|identity rows and upload pings': ({ r }) => {
    const runs = doneRuns(r);
    return {
      caption: `The uploader reads the app instance and the earlier upload pings of each user. The ping gate stops ${some(sumOf(runs, 'alreadySent'), 'entry', 'entries')} that were sent before.`,
      facts: gateCountFacts(runs, true),
    };
  },
  'score|arms.upload>ledger|user reservations': ({ n, r }) =>
    `The uploader takes a ledger reservation immediately before each upload. The ledger grants ${int(n)} and blocks ${some(sumOf(doneRuns(r), 'blockedByLedger'), 'second attempt', 'second attempts')}.`,
  'score|arms.upload>forwarder|conversion events': ({ n }) =>
    `The uploader sends ${some(n, 'conversion event', 'conversion events')} to the forwarder. The job host holds no ad network credential.`,
  'score|forwarder>google|conversion events': ({ n, r }) =>
    `The forwarder passes ${some(n, 'conversion', 'conversions')} to the ad network. The predicted values add up to ${usd(sumOf(doneRuns(r), 'valueSent'))}.`,
  'score|arms.upload>event-tracker|upload pings': ({ n }) =>
    `The uploader posts ${some(n, 'upload ping', 'upload pings')} to the Event Tracker, one for each delivered conversion.`,
  'score|event-tracker>warehouse|upload pings': ({ c }) =>
    `The tracker writes the pings to the warehouse. They are visible after ${int(c.pingLagHours)} hours and then stop a second send for the long term.`,

  // heal
  'heal|warehouse>arms.heal|users with realized revenue': ({ n, r }) =>
    `In ${some(r.heal.runs.length, 'run', 'runs')} the Heal job reads ${int(n)} users in the same age window, with the revenue that they already earned.`,
  'heal|arms.heal>arms.upload|earners above the minimum': ({ n, c }) =>
    `${some(n, 'of them earned', 'of them earned')} ${usd(c.healMinRevenue)} or more. The Heal job gives them to the uploader with the real amount.`,
  'heal|warehouse>arms.upload|identity rows and upload pings': ({ r }) => ({
    caption: `The uploader applies the same gates. The ping gate stops ${some(sumOf(r.heal.runs, 'alreadySent'), 'user', 'users')} who were sent before.`,
    facts: gateCountFacts(r.heal.runs, false),
  }),
  'heal|arms.upload>ledger|user reservations': ({ n, r }) => {
    const blocked = sumOf(r.heal.runs, 'blockedByLedger');
    const granted = n === 0 ? 'The ledger grants no reservation' : `The ledger grants ${some(n, 'reservation', 'reservations')}`;
    const stopped = blocked === 0 ? 'blocks no attempt' : `blocks ${some(blocked, 'attempt', 'attempts')}`;
    return `${granted} and ${stopped}. A user gets a prediction or a heal, never both.`;
  },
  'heal|arms.upload>forwarder|conversion events': ({ n }) =>
    `The uploader sends ${some(n, 'conversion event', 'conversion events')} with real revenue to the forwarder.`,
  'heal|forwarder>google|conversion events': ({ n, r }) =>
    `The forwarder passes ${some(n, 'healed conversion', 'healed conversions')} to the ad network. The real revenue adds up to ${usd(sumOf(r.heal.runs, 'valueSent'))}.`,
  'heal|arms.upload>event-tracker|upload pings': ({ n }) =>
    `The uploader posts ${some(n, 'upload ping', 'upload pings')} for the healed ${n === 1 ? 'conversion' : 'conversions'}.`,
  'heal|event-tracker>warehouse|upload pings': () =>
    'The tracker writes the pings to the warehouse. Later runs see them and do not send these users again.',

  // verify
  'verify|artifact-store>arms.verify|promoted bundle (frozen)': () => 'The Verify job loads the promoted bundle that priced the sends.',
  'verify|warehouse>arms.verify|matured revenue and upload pings': ({ n }) =>
    `It reads the real seven-day revenue and the upload pings of ${some(n, 'scored user', 'scored users')}.`,
  'verify|arms.verify>warehouse|verification rows': ({ n, r, c }) => ({
    caption: `It writes ${some(n, 'verification row', 'verification rows')}. The ad network was told ${usd(r.verify.told)} for ${usd(r.verify.earnedBySent)} earned: ${ratio(r.verify.toldEarned)} for each dollar.`,
    facts: [
      { label: 'Told / earned', value: ratio(r.verify.toldEarned), note: `target ${c.toldEarnedTarget.toFixed(2)}` },
      { label: 'Missed', value: pct(r.verify.missedPct) },
      { label: 'Over', value: pct(r.verify.overPct) },
    ],
  }),
};

const doneRuns = (r) => r.score.runs.filter((run) => !run.skipped);
const gateValue = (check) => (check.unit === '%' ? pct(check.value) : ratio(check.value));
const gateFacts = (tested) =>
  tested.gate.map((check) => ({ label: check.name, value: gateValue(check), note: check.rule, state: check.passed ? 'pass' : 'fail' }));
/** What each gate of the uploader stopped, added over the runs. */
function gateCountFacts(runs, withFloor) {
  return [
    { label: 'No app instance', value: int(sumOf(runs, 'noIdentity')) },
    withFloor ? { label: 'Under the send floor', value: int(sumOf(runs, 'belowFloor')) } : null,
    { label: 'Ping gate', value: int(sumOf(runs, 'alreadySent')) },
  ].filter(Boolean);
}

// ------------------------------------------------------------------------------------- beats

function beat(kind, fields) {
  const from = fields.from ?? null;
  const to = fields.to ?? null;
  const ends = [from, to].filter(Boolean);
  const nodes = [...new Set(ends.map(collapse))];
  const jobs = [...new Set([...ends.filter(isInside), ...(fields.jobs ?? [])])];
  let edge = null;
  if (from && to && collapse(from) !== collapse(to)) {
    const id = `${collapse(from)}>${collapse(to)}`;
    if (edgeIds.has(id)) edge = id;
  }
  return {
    kind, // 'intro' | 'loop' | 'send' | 'hold'
    from,
    to,
    edge,
    internal: Boolean(from && to && collapse(from) === collapse(to)),
    nodes,
    jobs,
    edges: fields.edges ?? [],
    route: from && to ? `${busName(from)} → ${busName(to)}` : '',
    caption: fields.caption,
    facts: fields.facts ?? [],
    focus: fields.focus ?? null,
    count: fields.count ?? 1,
  };
}

const send = (from, to, caption, extra = {}) => beat('send', { from, to, caption, ...extra });
/** A message that does not go out: the gate holds the model, or a job skips. */
const hold = (from, to, caption, extra = {}) => beat('hold', { from, to, caption, ...extra });

function messageBeat(stageId, message, run) {
  const key = `${stageId}|${message.from}>${message.to}|${message.what}`;
  const write = CAPTIONS[key];
  const fallback = `${busName(message.from)} sends ${message.what} to ${busName(message.to)}: ${int(message.count)}.`;
  const written = write ? write({ n: message.count, r: run.results, c: run.config, run }) : fallback;
  const fields = typeof written === 'string' ? { caption: written } : written;
  // The model code has no box on the map. The job of the stage starts it, so that job lights up.
  const owner = `arms.${stageId}`;
  const usesModel = message.from === MODEL_CODE.bus || message.to === MODEL_CODE.bus;
  const jobs = usesModel && jobByBus.has(owner) ? [owner] : [];
  return { ...send(message.from, message.to, fields.caption, { facts: fields.facts, count: message.count, jobs }), key, written: Boolean(write) };
}

function decisionFact(tested) {
  if (!tested) return { label: 'Model', value: 'not tested', state: 'fail' };
  return tested.promoted ? { label: 'Model', value: 'promoted', state: 'pass' } : { label: 'Model', value: 'held', state: 'hold' };
}

/** The numbers of a stage, for the card that opens each scene. */
function sceneFacts(stageId, run) {
  const r = run.results;
  const c = run.config;
  const done = doneRuns(r);
  switch (stageId) {
    case 'overview':
      return [
        { label: 'Installs', value: int(r.collect.users), note: `in ${int(r.collect.days)} days` },
        { label: 'Events', value: int(r.collect.events) },
        decisionFact(r.test),
        { label: 'Conversions sent', value: int(r.network.conversions) },
        { label: 'Duplicates', value: int(r.network.duplicates) },
        r.verify.skipped ? null : { label: 'Told / earned', value: ratio(r.verify.toldEarned), note: `target ${c.toldEarnedTarget.toFixed(2)}` },
      ];
    case 'collect':
      return [
        { label: 'Days of installs', value: int(r.collect.days) },
        { label: 'Installs', value: int(r.collect.users) },
        { label: 'App events', value: int(r.collect.events) },
        { label: 'Revenue rows', value: int(r.collect.revenueRows) },
        { label: 'Stream records', value: int(r.collect.streamRecords) },
      ];
    case 'build': {
      const passed = r.build.checks.filter((check) => check.passed).length;
      return [
        { label: 'Users in the window', value: int(r.build.users), note: `${int(c.windowDays)} install days` },
        { label: 'Train / dev / test', value: `${int(r.build.bySplit.train ?? 0)} / ${int(r.build.bySplit.dev ?? 0)} / ${int(r.build.bySplit.test ?? 0)}` },
        { label: 'Permanent holdout', value: int(r.build.holdout), note: 'never fitted' },
        { label: 'Checks passed', value: `${int(passed)} of ${int(r.build.checks.length)}` },
        { label: 'Table', value: r.build.ok ? 'ready' : 'not ready', state: r.build.ok ? 'pass' : 'fail' },
      ];
    }
    case 'train':
      if (!r.train) return [];
      return [
        { label: 'Model', value: r.train.modelId.slice(0, 8), mono: true },
        { label: 'Rows fitted', value: int(r.train.fitRows) },
        { label: 'Dev rows', value: int(r.train.devRows) },
        { label: 'Probability cut', value: r.train.thresholds.cut.toFixed(3) },
        { label: 'Price scale', value: r.train.thresholds.priceScale.toFixed(3) },
      ];
    case 'test':
      if (!r.test) return [];
      return [
        { label: 'Decision', value: r.test.promoted ? 'promoted' : 'held', state: r.test.promoted ? 'pass' : 'hold' },
        { label: 'Selected', value: pct(r.test.card.selectedSharePct), note: `${int(r.test.card.selected)} of ${int(r.test.card.users)} test users` },
        ...gateFacts(r.test),
      ];
    case 'score':
      if (done.length === 0) return [{ label: 'Live runs', value: `${int(r.score.runs.length)} skipped`, state: 'hold' }];
      return [
        { label: 'Live runs', value: int(done.length) },
        { label: 'Sent', value: int(sumOf(done, 'sent')) },
        { label: 'Value told', value: usd(sumOf(done, 'valueSent')) },
        { label: 'Blocked by the ledger', value: int(sumOf(done, 'blockedByLedger')) },
        { label: 'Blocked by the ping gate', value: int(sumOf(done, 'alreadySent')) },
      ];
    case 'heal':
      return [
        { label: 'Heal runs', value: int(r.heal.runs.length) },
        { label: 'Sent', value: int(sumOf(r.heal.runs, 'sent')) },
        { label: 'Value told', value: usd(sumOf(r.heal.runs, 'valueSent')) },
        { label: 'Minimum revenue', value: usd(c.healMinRevenue) },
      ];
    case 'verify':
      if (r.verify.skipped) return [{ label: 'Verification', value: 'skipped', state: 'hold' }];
      return [
        { label: 'Users scored', value: int(r.verify.users) },
        { label: 'Sent', value: int(r.verify.sent), note: `${int(r.verify.sentByPrediction)} predicted, ${int(r.verify.sentByHeal)} healed` },
        { label: 'Told', value: usd(r.verify.told) },
        { label: 'Earned by sent users', value: usd(r.verify.earnedBySent) },
        { label: 'Told / earned', value: ratio(r.verify.toldEarned), note: `target ${c.toldEarnedTarget.toFixed(2)}` },
      ];
    default:
      return [];
  }
}

/** The beats of each scene, without the card that opens it. */
const SCENE_BEATS = {
  overview(run) {
    const r = run.results;
    const c = run.config;
    const tested = r.test;
    const decision = !tested ? 'the nightly sequence stopped before the test' : tested.promoted ? 'the gate promoted the model' : 'the gate held the model';
    const predicted = sumOf(doneRuns(r), 'sent');
    const healed = sumOf(r.heal.runs, 'sent');
    const every = (c.scoreRunHoursUtc[1] ?? 24) - c.scoreRunHoursUtc[0];
    let sendBeat;
    if (predicted > 0) {
      sendBeat = send('arms', 'forwarder', `Every ${int(every)} hours the job host scores the new users. In this run it sent a value for ${some(predicted + healed, 'user', 'users')} through the forwarder.`);
    } else if (healed > 0) {
      sendBeat = send('arms', 'forwarder', `No model is promoted, so no prediction is sent. The Heal job still sent ${some(healed, 'user', 'users')} by real revenue.`);
    } else {
      sendBeat = hold('arms', 'forwarder', 'No conversion was sent in this run.');
    }
    return [
      send('google', 'mobile-app', `The campaigns of the ad network bring ${int(r.collect.users)} installs in ${int(r.collect.days)} days.`),
      send('mobile-app', 'event-tracker', `The apps post ${int(r.collect.events)} events to the Event Tracker.`),
      send('event-tracker', 'warehouse', 'The tracker writes the events to the warehouse. The revenue of each user arrives there hours later.'),
      send('warehouse', 'arms', `Each night the job host builds a training table from the warehouse, then trains and tests a model. In this run ${decision}.`),
      sendBeat,
      send('forwarder', 'google', `The ad network received ${some(r.network.conversions, 'conversion', 'conversions')} and ${some(r.network.duplicates, 'duplicate', 'duplicates')}. It uses the values to bid for the next installs.`),
    ];
  },

  collect(run) {
    const beats = [];
    for (const message of run.messages.collect) {
      beats.push(messageBeat('collect', message, run));
      if (message.to === 'event-stream') {
        beats.push(
          send('event-stream', 'arms', 'The job host has a reader for this stream. The reader keeps a checkpoint for each shard and resumes from it.', {
            focus: 'event-stream',
          })
        );
      }
    }
    return beats;
  },

  build(run) {
    const r = run.results;
    const beats = run.messages.build.map((message) => messageBeat('build', message, run));
    if (!r.build.ok) {
      const failed = r.build.checks.filter((check) => !check.passed).length;
      beats.push(
        hold('arms.build', 'artifact-store', `${some(failed, 'check', 'checks')} of ${int(r.build.checks.length)} failed. The dataset stays not ready, and training cannot start.`)
      );
    }
    return beats;
  },

  train(run) {
    if (!run.results.train) return [hold('arms.build', 'arms.train', `Training did not run. ${run.errors.train ?? ''}`.trim())];
    return run.messages.train.map((message) => messageBeat('train', message, run));
  },

  test(run) {
    const tested = run.results.test;
    if (!tested) return [hold('arms.train', 'arms.test', `The test did not run. ${run.errors.test ?? ''}`.trim())];
    const beats = run.messages.test.map((message) => messageBeat('test', message, run));
    if (!tested.promoted) {
      const failed = tested.gate.filter((check) => !check.passed).map((check) => check.name);
      const reason =
        failed.length > 0
          ? `${list(failed)} ${failed.length === 1 ? 'is' : 'are'} outside the limit. The gate holds the model.`
          : 'The gate passed, but the promotion guard holds the model.';
      beats.push(hold('arms.test', 'artifact-store', `${reason} The Test job does not write the promoted-model pointer.`, { facts: gateFacts(tested) }));
    }
    return beats;
  },

  score(run) {
    const r = run.results;
    const runs = r.score.runs;
    if (doneRuns(r).length === 0) {
      if (r.test?.promoted) return [hold('artifact-store', 'arms.score', `All ${some(runs.length, 'live run', 'live runs')} skipped. ${runs[0]?.skipped ?? ''}`.trim())];
      return [
        hold('artifact-store', 'arms.score', `No promoted-model pointer exists. All ${some(runs.length, 'live run skips', 'live runs skip')} before any warehouse work.`),
        hold('arms.upload', 'forwarder', 'No prediction goes to the ad network. In production, the model from an earlier night continues to price the sends.'),
      ];
    }
    return run.messages.score.map((message) => messageBeat('score', message, run));
  },

  heal(run) {
    return run.messages.heal.map((message) => messageBeat('heal', message, run));
  },

  verify(run) {
    if (run.results.verify.skipped) {
      return [hold('artifact-store', 'arms.verify', 'The Verify job finds no promoted-model pointer. No user was scored with a model, so it has nothing to compare.')];
    }
    return run.messages.verify.map((message) => messageBeat('verify', message, run));
  },

  report(run) {
    const credited = run.results.network.report.filter((row) => row.conversions > 0);
    return [
      send('warehouse', 'reports', 'The reports web app reads the warehouse tables. The user acquisition team reads cohort value and return on ad spend there.', { focus: 'reports' }),
      send('reports', 'ua-update', 'The weekly UA update takes numbers from the dashboard pages. It has one card for each campaign that bids on an Ahab value.', { focus: 'ua-update' }),
      send('google', 'ua-update', `The update also reads the campaign reports of the ad network. In this run the ad network credited ${some(run.results.network.conversions, 'conversion', 'conversions')} to ${some(credited.length, 'campaign', 'campaigns')}.`),
      beat('loop', { edges: LOOP_EDGES, caption: 'A person reviews the update and sends it. The campaigns bid with the values that they were told, and the loop starts again.' }),
    ];
  },
};

/** The first frame of the page. It needs no run. */
function overviewCard() {
  const stage = STAGES[0];
  return beat('loop', { edges: LOOP_EDGES, caption: stage.lead });
}

function sceneCard(beats, lead) {
  const edges = [...new Set(beats.flatMap((item) => (item.edge ? [item.edge] : item.edges)))];
  const card = beat('intro', { edges, caption: lead });
  card.nodes = [...new Set(beats.flatMap((item) => item.nodes))];
  return card;
}

/**
 * Give each beat the system whose breakdown the page shows.
 * Of the two systems in a beat, take the one that was shown fewer times before. A tie goes to the receiver.
 */
function assignFocus(beats) {
  const shown = new Map(NODES.map((node) => [node.id, 0]));
  for (const item of beats) {
    if (item.nodes.length === 0 || item.kind === 'intro' || item.kind === 'loop') continue;
    if (!item.focus) {
      const sender = collapse(item.from);
      const receiver = collapse(item.to);
      item.focus = shown.get(sender) < shown.get(receiver) ? sender : receiver;
    }
    shown.set(item.focus, shown.get(item.focus) + 1);
  }
}

/**
 * The script of the walkthrough.
 * With no run, it has one scene with one beat: the overview of the whole loop.
 * @returns {{ scenes: object[], beats: object[] }}
 */
export function buildWalkthrough(run) {
  const scenes = [];
  const all = [];
  const stages = run ? STAGES : STAGES.slice(0, 1);
  stages.forEach((stage, sceneIndex) => {
    const content = run ? SCENE_BEATS[stage.id](run) : [];
    const card = stage.id === 'overview' ? overviewCard() : sceneCard(content, stage.lead);
    const beats = [card, ...content];
    const scene = {
      id: stage.id,
      tab: stage.tab,
      title: stage.title,
      when: stage.when,
      text: stage.text,
      facts: run ? sceneFacts(stage.id, run).filter(Boolean) : [],
      first: all.length,
      count: beats.length,
    };
    beats.forEach((item, indexInScene) => {
      item.scene = sceneIndex;
      item.sceneId = stage.id;
      item.indexInScene = indexInScene;
      item.index = all.length;
      all.push(item);
    });
    scenes.push(scene);
  });
  assignFocus(all);
  return { scenes, beats: all };
}
