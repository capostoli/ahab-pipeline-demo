// The page. It runs the simulation in the browser and draws the map, the stage panels and the results.
// Everything that comes from the run is put in the page with textContent, never as HTML.

import { runPipeline } from '../src/pipeline.js';
import { TIERS } from '../src/arms/sql/part1-users.js';
import { NODES, EDGES, JOBS, STAGES, VIEWBOX } from './system-map.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const state = { run: null, stage: 'overview', node: 'arms', elapsedMs: 0 };

// ------------------------------------------------------------------------------------- helpers

function append(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

function setAttributes(element, attrs) {
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') element.setAttribute('class', value);
    else if (key === 'style') element.style.cssText = value;
    else if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else element.setAttribute(key, value === true ? '' : value);
  }
  return element;
}

const h = (tag, attrs = {}, ...children) => append(setAttributes(document.createElement(tag), attrs), children);
const s = (tag, attrs = {}, ...children) => append(setAttributes(document.createElementNS(SVG_NS, tag), attrs), children);

const int = (n) => Math.round(n).toLocaleString('en-US');
const usd = (n, digits = 2) =>
  Number.isFinite(n) ? `$${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}` : 'n/a';
const pct = (n, digits = 1) => (Number.isFinite(n) ? `${n.toFixed(digits)}%` : 'n/a');
const ratio = (n) => (Number.isFinite(n) ? n.toFixed(2) : 'n/a');
const clock = (text) => text.slice(11, 16);
const sumOf = (items, key) => items.reduce((total, item) => total + (item[key] ?? 0), 0);

const nodeById = new Map(NODES.map((node) => [node.id, node]));
const collapse = (id) => (id.startsWith('arms.') || id === 'ml' ? 'arms' : id);
function busName(id) {
  if (id === 'ml') return 'ARMS: model code';
  const job = JOBS.find((item) => item.bus === id);
  if (job) return `ARMS: ${job.label}`;
  return nodeById.get(id)?.title ?? id;
}

function status(kind, label) {
  const icon = { pass: '✓', hold: '‖', fail: '✕' }[kind];
  return h('span', { class: `status ${kind}` }, h('span', { 'aria-hidden': 'true' }, icon), label);
}

function facts(items) {
  return h(
    'dl',
    { class: 'facts' },
    items.filter(Boolean).map(([label, value, small]) =>
      h('div', { class: 'fact' }, h('dt', {}, label), h('dd', {}, value, small ? [' ', h('small', {}, small)] : null))
    )
  );
}

function table(columns, rows, { caption } = {}) {
  return h(
    'div',
    { class: 'table-scroll', tabindex: '0', 'aria-label': caption ? `${caption}. Scroll sideways on a small screen.` : null },
    h(
      'table',
      { class: 'data' },
      caption ? h('caption', { style: 'position:absolute;left:-999em' }, caption) : null,
      h('thead', {}, h('tr', {}, columns.map((column) => h('th', { scope: 'col', class: column.num ? 'num' : null }, column.label)))),
      h(
        'tbody',
        {},
        rows.map((row) =>
          h(
            'tr',
            {},
            columns.map((column, index) => {
              const value = column.value(row);
              const cls = [column.num ? 'num' : null, column.emph ? 'emph' : null].filter(Boolean).join(' ') || null;
              return index === 0 ? h('th', { scope: 'row', class: cls }, value) : h('td', { class: cls }, value);
            })
          )
        )
      )
    )
  );
}

// ------------------------------------------------------------------------------------- charts

/**
 * Horizontal bars. Each row has a label and one or two bars that grow from one baseline.
 * rows: [{ label, small, bars: [{ value, text, series, tip, muted }] }]
 */
function barChart({ title, note, rows, max, legend, reference }) {
  const top = max ?? Math.max(...rows.flatMap((row) => row.bars.map((bar) => bar.value)), 0.0001);
  const width = (value) => `${Math.max(0, Math.min(100, (100 * value) / top)) * 0.78}%`;
  return h(
    'figure',
    { class: 'viz', style: 'margin:0' },
    h('figcaption', { class: 'chart-title' }, title),
    legend
      ? h(
          'div',
          { class: 'legend' },
          legend.map((item) => h('span', {}, h('i', { class: 'swatch', style: `background: var(--series-${item.series})` }), item.label))
        )
      : null,
    h(
      'div',
      { class: 'bars' },
      rows.map((row) => [
        h('div', { class: 'bar-label' }, row.label, row.small ? h('small', {}, row.small) : null),
        h(
          'div',
          { class: 'bar-group' },
          row.bars.map((bar) =>
            h(
              'div',
              {
                class: 'bar-line',
                tabindex: '0',
                'data-tip-value': bar.text,
                'data-tip-label': bar.tip ?? row.label,
                'aria-label': `${bar.tip ?? row.label}: ${bar.text}`,
              },
              h('span', { class: `bar series-${bar.series ?? 1}${bar.muted ? ' is-muted' : ''}`, style: `width:${width(bar.value)}` }),
              h('span', { class: 'bar-value' }, bar.text),
              reference ? h('span', { class: 'bar-ref', style: `left:${width(reference.value)}`, title: reference.label }) : null
            )
          )
        ),
      ])
    ),
    note ? h('p', { class: 'chart-note' }, note) : null
  );
}

function installTooltip() {
  const tip = document.getElementById('tooltip');
  const show = (target, x, y) => {
    tip.replaceChildren(h('strong', {}, target.dataset.tipValue), target.dataset.tipLabel);
    tip.hidden = false;
    const box = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(x + 12, window.innerWidth - box.width - 8))}px`;
    tip.style.top = `${Math.max(8, y - box.height - 10)}px`;
  };
  const targetOf = (event) => (event.target instanceof Element ? event.target.closest('[data-tip-value]') : null);
  document.addEventListener('pointermove', (event) => {
    const target = targetOf(event);
    if (target) show(target, event.clientX, event.clientY);
    else tip.hidden = true;
  });
  document.addEventListener('focusin', (event) => {
    const target = targetOf(event);
    if (!target) return;
    const box = target.getBoundingClientRect();
    show(target, box.left + 40, box.top);
  });
  document.addEventListener('focusout', () => {
    tip.hidden = true;
  });
}

// ------------------------------------------------------------------------------------- map

function renderMap() {
  const svg = document.getElementById('system-map');
  svg.setAttribute('viewBox', `0 0 ${VIEWBOX.width} ${VIEWBOX.height}`);
  const marker = (id, cls) =>
    s(
      'marker',
      { id, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse' },
      s('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: cls })
    );
  svg.replaceChildren(s('defs', {}, marker('arrow', 'arrow-head'), marker('arrow-active', 'arrow-head-active')));

  const edges = s('g', {});
  for (const edge of EDGES) {
    edges.append(
      s(
        'g',
        { class: `map-edge${edge.kind === 'planned' ? ' is-planned' : ''}`, 'data-edge': edge.id },
        s('path', { d: edge.path }),
        edge.label ? s('text', { x: edge.labelAt[0], y: edge.labelAt[1], 'text-anchor': edge.anchor }, edge.label) : null
      )
    );
  }
  svg.append(edges);

  const nodes = s('g', {});
  for (const node of NODES) {
    const [x, y, w, hgt] = node.box;
    const group = s(
      'g',
      { class: 'map-node', 'data-node': node.id, tabindex: '0', role: 'button', 'aria-label': `${node.title}. ${node.tech}. Select to read what it does.` },
      s('rect', { class: 'node-box', x, y, width: w, height: hgt, rx: 6 }),
      s('text', { class: 'node-title', x: x + 12, y: y + 23 }, node.title),
      s('text', { class: 'node-tech', x: x + 12, y: y + 41 }, node.tech)
    );
    if (node.id === 'arms') {
      const chipWidth = 74;
      const gap = (w - 32 - JOBS.length * chipWidth) / (JOBS.length - 1);
      JOBS.forEach((job, index) => {
        const cx = x + 16 + index * (chipWidth + gap);
        group.append(
          s('rect', { class: 'chip', 'data-job': job.bus, x: cx, y: y + 56, width: chipWidth, height: 30, rx: 15 }),
          s('text', { class: 'chip-label', 'data-job-label': job.bus, x: cx + chipWidth / 2, y: y + 75 }, job.label)
        );
      });
      group.append(
        s('rect', { class: 'chip', 'data-job': 'ml', x: x + 16, y: y + 100, width: w - 32, height: 34, rx: 6 }),
        s('text', { class: 'chip-label', 'data-job-label': 'ml', x: x + w / 2, y: y + 121 }, 'Model code: a Python package that each job starts as a separate process')
      );
    }
    const select = () => {
      state.node = node.id;
      renderNodePanel();
      updateMap();
    };
    group.addEventListener('click', select);
    group.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        select();
      }
    });
    nodes.append(group);
  }
  svg.append(nodes);
}

/** Which edges, projects and jobs talk in a stage of the current run. */
function activity(stageId) {
  const stage = STAGES.find((item) => item.id === stageId);
  const edges = new Set(stage.edges ?? []);
  const jobs = new Set();
  for (const message of state.run?.messages[stageId] ?? []) {
    for (const end of [message.from, message.to]) {
      if (end.startsWith('arms.') || end === 'ml') jobs.add(end);
    }
    const from = collapse(message.from);
    const to = collapse(message.to);
    if (from !== to) edges.add(`${from}>${to}`);
  }
  const nodes = new Set(jobs.size > 0 ? ['arms'] : []);
  for (const id of edges) for (const end of id.split('>')) nodes.add(end);
  return { edges, nodes, jobs };
}

function updateMap() {
  const overview = state.stage === 'overview';
  const active = overview ? null : activity(state.stage);
  for (const element of document.querySelectorAll('.map-edge')) {
    const on = !overview && active.edges.has(element.dataset.edge);
    element.classList.toggle('is-active', on);
    element.classList.toggle('is-dim', !overview && !on);
  }
  for (const element of document.querySelectorAll('.map-node')) {
    const on = !overview && active.nodes.has(element.dataset.node);
    element.classList.toggle('is-active', on);
    element.classList.toggle('is-dim', !overview && !on);
    element.classList.toggle('is-selected', element.dataset.node === state.node);
    element.setAttribute('aria-pressed', String(element.dataset.node === state.node));
  }
  for (const element of document.querySelectorAll('[data-job]')) {
    element.classList.toggle('is-on', !overview && active.jobs.has(element.dataset.job));
  }
  for (const element of document.querySelectorAll('[data-job-label]')) {
    element.classList.toggle('is-on', !overview && active.jobs.has(element.dataset.jobLabel));
  }
}

// ------------------------------------------------------------------------------------- tabs

function renderTabs() {
  const tabs = document.getElementById('stage-tabs');
  tabs.replaceChildren(
    ...STAGES.map((stage) =>
      h(
        'button',
        {
          class: 'tab',
          type: 'button',
          role: 'tab',
          id: `tab-${stage.id}`,
          'aria-selected': String(stage.id === state.stage),
          'aria-controls': 'stage-panel',
          tabindex: stage.id === state.stage ? '0' : '-1',
          onclick: () => selectStage(stage.id),
        },
        stage.tab
      )
    )
  );
  tabs.onkeydown = (event) => {
    const index = STAGES.findIndex((stage) => stage.id === state.stage);
    const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1 : null;
    if (next === null) return;
    event.preventDefault();
    selectStage(STAGES[(next + STAGES.length) % STAGES.length].id);
    document.getElementById(`tab-${state.stage}`).focus();
  };
}

function selectStage(id) {
  state.stage = id;
  for (const tab of document.querySelectorAll('.tab')) {
    const on = tab.id === `tab-${id}`;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  renderStagePanel();
  updateMap();
}

// ------------------------------------------------------------------------------------- stage panel

function heldCallout(run) {
  const tested = run.results.test;
  if (!tested || tested.promoted) return null;
  const failed = tested.gate.filter((check) => !check.passed).map((check) => check.name);
  return h(
    'p',
    { class: 'callout' },
    h('strong', {}, 'The gate held this model. '),
    `${failed.join(' and ')} ${failed.length === 1 ? 'is' : 'are'} outside the limit. Nothing is promoted, so every live run skipped and no prediction was sent. `,
    'In production the model that was promoted on an earlier night continues to price the sends.'
  );
}

function decisionStatus(tested) {
  if (!tested) return status('fail', 'not tested');
  return tested.promoted ? status('pass', 'promoted') : status('hold', 'held');
}

const stageBody = {
  overview(run) {
    const { collect, test: tested, score, heal, verify, network } = run.results;
    const sent = sumOf(score.runs, 'sent') + sumOf(heal.runs, 'sent');
    return [
      facts([
        ['Installs simulated', int(collect.users), `in ${collect.days} days`],
        ['Events', int(collect.events)],
        ['Model', decisionStatus(tested)],
        ['Conversions sent', int(sent)],
        ['Duplicates at the ad network', int(network.duplicates)],
        verify.skipped ? null : ['Told for each dollar earned', ratio(verify.toldEarned), `target ${run.config.toldEarnedTarget.toFixed(2)}`],
      ]),
      heldCallout(run),
    ];
  },

  collect(run) {
    const { collect } = run.results;
    return [
      facts([
        ['Days of installs', int(collect.days)],
        ['Installs', int(collect.users)],
        ['App events', int(collect.events)],
        ['Revenue rows', int(collect.revenueRows)],
        ['Stream records', int(collect.streamRecords), '100 events each'],
      ]),
      h('h4', {}, 'Campaigns that drove the installs'),
      table(
        [
          { label: 'Campaign', value: (row) => row.id },
          { label: 'Kind', value: (row) => row.name },
          { label: 'Installs', num: true, value: (row) => int(row.users) },
          { label: 'Bids on the Ahab value', value: (row) => (row.bidsOnAhab ? 'Yes' : 'No') },
        ],
        collect.byCampaign,
        { caption: 'Campaigns' }
      ),
    ];
  },

  build(run) {
    const { build } = run.results;
    const passed = build.checks.filter((check) => check.passed).length;
    const dollars = (value) => (Number.isFinite(value) ? usd(value, value < 0.1 ? 3 : 2) : '');
    const tierRows = [
      { label: 'no revenue', bars: [{ value: build.tierCounts.none ?? 0, text: int(build.tierCounts.none ?? 0), muted: true, tip: 'Users with no revenue' }] },
      ...TIERS.map((tier, index) => {
        const count = build.tierCounts[tier.id] ?? 0;
        const upTo = build.ladder[index].upToDollars;
        const from = index === 0 ? 0 : build.ladder[index - 1].upToDollars;
        return {
          label: tier.id.slice(2),
          small: Number.isFinite(upTo) ? `up to ${dollars(upTo)}` : `over ${dollars(from)}`,
          bars: [{ value: count, text: int(count), tip: `${tier.id.slice(2)}: paying users up to percentile ${tier.upToPercentile}` }],
        };
      }),
    ];
    return [
      facts([
        ['Users in the window', int(build.users), `${run.config.windowDays} install days`],
        ['Train / dev / test', `${int(build.bySplit.train)} / ${int(build.bySplit.dev)} / ${int(build.bySplit.test)}`],
        ['Permanent holdout', int(build.holdout), 'never fitted'],
        ['Events read', int(build.eventsRead)],
        ['Table', build.ok ? status('pass', 'ready') : status('fail', 'not ready')],
      ]),
      h('h4', {}, `Checks after the build: ${passed} of ${build.checks.length} passed`),
      h(
        'ul',
        { class: 'checks' },
        build.checks.map((check) =>
          h('li', {}, check.passed ? status('pass', 'pass') : status('fail', 'fail'), h('span', {}, check.name), h('span', { class: 'check-detail' }, check.detail))
        )
      ),
      barChart({
        title: 'Users on each step of the revenue ladder (seven-day value)',
        rows: tierRows,
        note: 'The ladder is cut on the paying users of the train block and then frozen. A tier is a rank, not a dollar amount, so it means the same thing for a small product and a large one.',
      }),
    ];
  },

  train(run) {
    const { train } = run.results;
    if (!train) return [h('p', { class: 'callout' }, run.errors.train ?? 'Training did not run.')];
    return [
      facts([
        ['Model', h('span', { class: 'mono' }, train.modelId.slice(0, 8))],
        ['Rows fitted', int(train.fitRows)],
        ['Dev rows', int(train.devRows)],
        ['Users worth the floor', pct(train.worthFloorInFitPct), `at ${usd(run.config.valueFloor)} or more`],
        ['Probability cut', train.thresholds.cut.toFixed(3)],
        ['Price scale', train.thresholds.priceScale.toFixed(3)],
      ]),
      h('h4', {}, 'The operating point on the dev block'),
      facts([
        ['Missed', pct(train.dev.missedPct), `target ${run.config.missTargetPct}% or less`],
        ['Over', pct(train.dev.overPct)],
        ['Told / earned', ratio(train.dev.toldEarned), `target ${run.config.toldEarnedTarget.toFixed(2)}`],
      ]),
      h(
        'p',
        {},
        'The price scale is below 1 on purpose. A bidder that is told too much bids too much, so the pipeline tells the ad network a little less than it expects the users to earn.'
      ),
    ];
  },

  test(run) {
    const tested = run.results.test;
    if (!tested) return [h('p', { class: 'callout' }, run.errors.test ?? 'The test did not run.')];
    const card = tested.card;
    const value = (check) => (check.unit === '%' ? pct(check.value) : ratio(check.value));
    return [
      facts([
        ['Decision', decisionStatus(tested)],
        ['Selected', pct(card.selectedSharePct), `${int(card.selected)} of ${int(card.users)} test users`],
        ['Worth the floor', int(card.worthFloor)],
      ]),
      h('h4', {}, 'The promotion gate, read on the test block'),
      table(
        [
          { label: 'Check', value: (check) => check.name },
          { label: 'Value', num: true, emph: true, value },
          { label: 'Limit', value: (check) => check.rule },
          { label: 'Result', value: (check) => (check.passed ? status('pass', 'pass') : status('fail', 'fail')) },
        ],
        tested.gate,
        { caption: 'Promotion gate' }
      ),
      heldCallout(run),
      h(
        'p',
        {},
        'Missed: users who reached the value floor and were not selected. Over: selected users who did not reach the floor. Told / earned: dollars told to the ad network for each dollar that the selected users earned.'
      ),
      h('h4', {}, 'The same model on the permanent holdout'),
      facts([
        ['Users', int(tested.holdoutCard.users)],
        ['Missed', pct(tested.holdoutCard.missedPct)],
        ['Over', pct(tested.holdoutCard.overPct)],
        ['Told / earned', ratio(tested.holdoutCard.toldEarned)],
      ]),
    ];
  },

  score(run) {
    const runs = run.results.score.runs;
    if (runs.every((item) => item.skipped)) {
      return [heldCallout(run) ?? h('p', { class: 'callout' }, runs[0].skipped), h('p', {}, `All ${runs.length} live runs skipped before they did any warehouse work.`)];
    }
    const done = runs.filter((item) => !item.skipped);
    return [
      facts([
        ['Live runs', int(done.length)],
        ['Sent', int(sumOf(done, 'sent'))],
        ['Value told', usd(sumOf(done, 'valueSent'))],
        ['Blocked by the ledger', int(sumOf(done, 'blockedByLedger'))],
        ['Blocked by the ping gate', int(sumOf(done, 'alreadySent'))],
      ]),
      table(
        [
          { label: 'Run (UTC)', value: (row) => clock(row.atText) },
          { label: 'Cohort', num: true, value: (row) => int(row.cohort) },
          { label: 'Shortlist', num: true, value: (row) => int(row.shortlisted) },
          { label: 'No app instance', num: true, value: (row) => int(row.noIdentity) },
          { label: 'Under the floor', num: true, value: (row) => int(row.belowFloor) },
          { label: 'Ping gate', num: true, value: (row) => int(row.alreadySent) },
          { label: 'Ledger', num: true, value: (row) => int(row.blockedByLedger) },
          { label: 'Sent', num: true, emph: true, value: (row) => int(row.sent) },
          { label: 'Value told', num: true, value: (row) => usd(row.valueSent) },
        ],
        done,
        { caption: 'Live runs of one day' }
      ),
      h(
        'p',
        {},
        `Read the second run. Its cohort overlaps the first run, and the upload pings of the first run are not in the warehouse yet (they take ${run.config.pingLagHours} hours). Only the ledger stops a second send. From the third run on, the ping gate does most of the work.`
      ),
    ];
  },

  heal(run) {
    const runs = run.results.heal.runs;
    return [
      facts([
        ['Heal runs', int(runs.length)],
        ['Sent', int(sumOf(runs, 'sent'))],
        ['Value told', usd(sumOf(runs, 'valueSent'))],
        ['Minimum realized revenue', usd(run.config.healMinRevenue)],
      ]),
      table(
        [
          { label: 'Run (UTC)', value: (row) => clock(row.atText) },
          { label: 'Users read', num: true, value: (row) => int(row.usersRead) },
          { label: 'Above the minimum', num: true, value: (row) => int(row.clearedMinimum) },
          { label: 'Ping gate', num: true, value: (row) => int(row.alreadySent) },
          { label: 'Ledger', num: true, value: (row) => int(row.blockedByLedger) },
          { label: 'Sent', num: true, emph: true, value: (row) => int(row.sent) },
          { label: 'Value told', num: true, value: (row) => usd(row.valueSent) },
        ],
        runs,
        { caption: 'Heal runs of one day' }
      ),
      h(
        'p',
        {},
        'Most users above the minimum were already sent by the model, so the two gates block them. The users that the heal does send are mostly users who opened the app after the four-hour window closed. The model saw nothing for them.'
      ),
    ];
  },

  verify(run) {
    const { verify } = run.results;
    if (verify.skipped) return [heldCallout(run) ?? h('p', { class: 'callout' }, verify.skipped)];
    return [
      facts([
        ['Users scored on the live day', int(verify.users)],
        ['Worth the floor', int(verify.worthFloor)],
        ['Sent', int(verify.sent), `${int(verify.sentByPrediction)} predicted, ${int(verify.sentByHeal)} healed`],
        ['Told', usd(verify.told)],
        ['Earned by the sent users', usd(verify.earnedBySent)],
        ['Told / earned', ratio(verify.toldEarned), `target ${run.config.toldEarnedTarget.toFixed(2)}`],
        ['Missed', pct(verify.missedPct)],
        ['Over', pct(verify.overPct)],
      ]),
      h(
        'p',
        {},
        'Missed is higher here than on the test block. The live number also counts users with no app instance, users whose price was under the send floor, and users who opened the app late.'
      ),
    ];
  },

  report() {
    return [h('p', {}, h('a', { href: '#results' }, 'Go to the results of this run.'))];
  },
};

function renderStagePanel() {
  const panel = document.getElementById('stage-panel');
  const stage = STAGES.find((item) => item.id === state.stage);
  panel.setAttribute('aria-labelledby', `tab-${stage.id}`);
  const run = state.run;
  const messages = run?.messages[stage.id] ?? [];
  const children = [
    h('div', { class: 'panel-head' }, h('p', { class: 'when' }, stage.when), h('h3', {}, stage.title)),
    ...stage.text.map((paragraph) => h('p', {}, paragraph)),
    ...(run ? stageBody[stage.id](run) : [h('p', {}, 'The simulation is running.')]),
    messages.length > 0
      ? h(
          'details',
          {},
          h('summary', {}, `Messages between projects in this stage (${messages.length})`),
          h(
            'ul',
            { class: 'messages' },
            messages.map((message) =>
              h(
                'li',
                {},
                h('span', {}, h('span', { class: 'route' }, `${busName(message.from)} → ${busName(message.to)}`), `: ${message.what}`),
                h('span', { class: 'count' }, message.count > 1 ? int(message.count) : '')
              )
            )
          )
        )
      : null,
  ];
  panel.replaceChildren(...children.filter(Boolean));
}

// ------------------------------------------------------------------------------------- node panel

function renderNodePanel() {
  const node = nodeById.get(state.node);
  const list = (items) => h('ul', {}, items.map((item) => h('li', {}, item)));
  document.getElementById('node-panel').replaceChildren(
    h('div', { class: 'panel-head' }, h('p', { class: 'when' }, node.techLong ?? node.tech), h('h3', {}, node.title)),
    h('p', {}, node.role),
    h(
      'div',
      { class: 'node-meta' },
      h('div', {}, h('h4', {}, 'Takes in'), list(node.reads)),
      h('div', {}, h('h4', {}, 'Gives out'), list(node.writes)),
      h('div', {}, h('h4', {}, 'In this demo'), h('p', {}, node.demo.startsWith('src/') ? h('code', {}, node.demo) : node.demo, '. ', node.demoNote))
    )
  );
}

// ------------------------------------------------------------------------------------- results

function renderResults() {
  const run = state.run;
  const { verify, test: tested, network, heal } = run.results;
  const body = document.getElementById('results-body');
  const children = [];

  if (verify.skipped) {
    children.push(
      heldCallout(run) ?? h('p', { class: 'callout' }, verify.skipped),
      h('p', { class: 'section-intro' }, `The heal still ran. It sent ${int(sumOf(heal.runs, 'sent'))} users by realized revenue. The charts below read the test block.`)
    );
  } else {
    children.push(
      facts([
        ['Conversions sent', int(verify.sent)],
        ['Dollars told', usd(verify.told)],
        ['Dollars earned by those users', usd(verify.earnedBySent)],
        ['Told for each dollar earned', ratio(verify.toldEarned), `target ${run.config.toldEarnedTarget.toFixed(2)}`],
        ['Duplicates at the ad network', int(network.duplicates)],
      ])
    );
  }

  const panels = [];
  if (!verify.skipped) {
    const names = new Map(run.results.collect.byCampaign.map((campaign) => [campaign.id, campaign]));
    panels.push(
      h(
        'div',
        { class: 'panel wide' },
        barChart({
          title: 'Dollars told to the ad network and dollars earned, by campaign (users sent on the live day)',
          legend: [
            { series: 2, label: 'Told to the ad network' },
            { series: 1, label: 'Earned in seven days by the same users' },
          ],
          rows: verify.byCampaign.map((row) => ({
            label: `${row.campaignId} ${names.get(row.campaignId)?.name ?? ''}`,
            small: `${int(row.sent)} of ${int(row.users)} users sent`,
            bars: [
              { value: row.told, text: usd(row.told), series: 2, tip: `${row.campaignId}: told` },
              { value: row.earnedBySent, text: usd(row.earnedBySent), series: 1, tip: `${row.campaignId}: earned` },
            ],
          })),
          note: 'The ad network credits each conversion to the campaign that drove the install. A campaign with a return target bids on these values.',
        }),
        h(
          'details',
          {},
          h('summary', {}, 'Table view'),
          table(
            [
              { label: 'Campaign', value: (row) => row.campaignId },
              { label: 'Users scored', num: true, value: (row) => int(row.users) },
              { label: 'Sent', num: true, value: (row) => int(row.sent) },
              { label: 'Told', num: true, value: (row) => usd(row.told) },
              { label: 'Earned by sent users', num: true, value: (row) => usd(row.earnedBySent) },
              { label: 'Earned by all users', num: true, value: (row) => usd(row.earnedByAll) },
            ],
            verify.byCampaign,
            { caption: 'Told and earned by campaign' }
          )
        )
      )
    );
  }

  if (tested) {
    const card = tested.card;
    panels.push(
      h(
        'div',
        { class: 'panel' },
        barChart({
          title: 'Predicted dollars for each real dollar, by price head (selected test users, before the price scale)',
          max: Math.max(1.3, card.meanHeadRatio, card.logHeadRatio),
          reference: { value: 1, label: 'Real revenue' },
          rows: [
            { label: 'Dollar head', small: 'fitted on dollars', bars: [{ value: card.meanHeadRatio, text: ratio(card.meanHeadRatio) }] },
            { label: 'Log head', small: 'fitted on log dollars', bars: [{ value: card.logHeadRatio, text: ratio(card.logHeadRatio), muted: true }] },
          ],
          note: 'The vertical line is 1.00, a price equal to real revenue. The log head is kept in the bundle only for this comparison.',
        })
      ),
      h(
        'div',
        { class: 'panel' },
        barChart({
          title: `Share of test-block revenue held by the top ${int(card.selected)} users of each ranking`,
          max: 100,
          rows: [
            { label: 'Model', bars: [{ value: card.captureModelPct, text: pct(card.captureModelPct) }] },
            { label: 'Revenue already seen', small: 'in the first four hours', bars: [{ value: card.captureEarlyRevenuePct, text: pct(card.captureEarlyRevenuePct), muted: true }] },
            { label: 'Activity', small: 'events in the first four hours', bars: [{ value: card.captureActivityPct, text: pct(card.captureActivityPct), muted: true }] },
          ],
          note: 'Sorting users by the money already seen is the honest bar. A model that cannot beat it does not pay for its features.',
        })
      )
    );
  }
  children.push(h('div', { class: 'results-grid' }, panels));
  body.replaceChildren(...children.filter(Boolean));
}

// ------------------------------------------------------------------------------------- rules

function renderEvidence() {
  const run = state.run;
  const { build, train, test: tested, score, heal, network } = run.results;
  const done = score.runs.filter((item) => !item.skipped);
  const check = (id) => build.checks.find((item) => item.id === id)?.detail ?? '';
  const text = {
    wall: `${check('wall_has_something_to_stop')} ${check('leakage_wall')}`,
    split: `${check('split_order')} ${int(build.holdout)} users are a permanent holdout.`,
    pointers: train
      ? `latest-model names ${train.modelId.slice(0, 8)}. promoted-model ${tested?.promoted ? 'names the same bundle' : 'is absent, so scoring did not run'}.`
      : 'No model was trained, so both pointers are absent.',
    gate: tested
      ? `${tested.gate.map((item) => `${item.name} ${item.unit === '%' ? pct(item.value) : ratio(item.value)} (${item.rule})`).join('. ')}. The model was ${tested.promoted ? 'promoted' : 'held'}.`
      : 'The test did not run.',
    floor:
      done.length > 0
        ? `${int(sumOf(done, 'belowFloor'))} predictions were under the send floor of ${usd(run.config.sendFloor)}. The uploader dropped them and wrote nothing for those users.`
        : 'No live run sent a prediction.',
    once: `The ledger blocked ${int(sumOf(done, 'blockedByLedger') + sumOf(heal.runs, 'blockedByLedger'))} attempts and the ping gate blocked ${int(sumOf(done, 'alreadySent') + sumOf(heal.runs, 'alreadySent'))}. The ad network received ${int(network.conversions)} conversions and ${int(network.duplicates)} duplicates.`,
    stamp:
      network.conversions > 0
        ? `The event timestamps were ${network.newestEventHours.toFixed(0)} to ${network.oldestEventHours.toFixed(0)} hours old when the ad network received them. The limit is ${run.config.googleFreshnessHours}.`
        : 'No conversion was sent.',
    dollars: tested
      ? `On the selected test users the dollar head predicted ${ratio(tested.card.meanHeadRatio)} dollars for each real dollar. The log head predicted ${ratio(tested.card.logHeadRatio)}.`
      : 'The test did not run.',
  };
  for (const element of document.querySelectorAll('[data-evidence]')) {
    element.textContent = text[element.dataset.evidence] ?? '';
  }
}

// ------------------------------------------------------------------------------------- projects

function renderProjects() {
  const body = document.querySelector('#projects-table tbody');
  body.replaceChildren(
    ...NODES.map((node) =>
      h(
        'tr',
        {},
        h('th', { scope: 'row' }, node.title),
        h('td', {}, node.techLong ?? node.tech),
        h('td', {}, node.role),
        h('td', {}, node.demo.startsWith('src/') ? h('code', {}, node.demo) : node.demo)
      )
    )
  );
}

// ------------------------------------------------------------------------------------- run

function renderRun() {
  const run = state.run;
  const { collect, test: tested, network } = run.results;
  const decision = !tested ? 'the nightly sequence stopped' : tested.promoted ? 'model promoted' : 'model held by the gate';
  document.getElementById('run-status').textContent =
    `Seed ${run.config.seed}: ${int(collect.users)} installs, ${int(collect.events)} events, ${decision}, ` +
    `${int(network.conversions)} conversions, ${int(network.duplicates)} duplicates. Simulated in ${Math.round(state.elapsedMs)} ms.`;
  renderStagePanel();
  updateMap();
  renderResults();
  renderEvidence();
}

function startRun(seed, usersPerDay) {
  const button = document.getElementById('run-button');
  const statusLine = document.getElementById('run-status');
  button.disabled = true;
  statusLine.textContent = 'The simulation is running.';
  // Let the browser paint the message before the work starts.
  setTimeout(() => {
    try {
      const started = performance.now();
      state.run = runPipeline({ seed, usersPerDay });
      state.elapsedMs = performance.now() - started;
      renderRun();
    } catch (error) {
      statusLine.textContent = `The run failed: ${error.message} Change the seed and run again.`;
    } finally {
      button.disabled = false;
    }
  }, 30);
}

function installControls() {
  const form = document.getElementById('run-form');
  const seedInput = document.getElementById('seed');
  const usersInput = document.getElementById('users-per-day');
  const readSeed = () => {
    const value = Math.trunc(Number(seedInput.value));
    return Number.isFinite(value) && value >= 0 ? value : 1841;
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    seedInput.value = String(readSeed());
    startRun(readSeed(), Number(usersInput.value));
  });
  for (const preset of form.querySelectorAll('[data-seed]')) {
    preset.addEventListener('click', () => {
      const seed = preset.dataset.seed === 'random' ? Math.floor(Math.random() * 100000) : Number(preset.dataset.seed);
      seedInput.value = String(seed);
      if (preset.dataset.seed !== 'random') usersInput.value = '120';
      startRun(seed, Number(usersInput.value));
    });
  }
}

renderMap();
renderTabs();
renderStagePanel();
renderNodePanel();
renderProjects();
installControls();
installTooltip();
updateMap();
startRun(1841, 120);
