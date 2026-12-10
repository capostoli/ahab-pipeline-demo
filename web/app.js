// The page. It runs the simulation in the browser and plays one run as an animated walkthrough of the system map.
// Everything that comes from the run is put in the page with textContent, never as HTML.

import { runPipeline } from '../src/pipeline.js';
import { NODES, EDGES, JOBS, MODEL_CODE, STAGES, VIEWBOX } from './system-map.js';
import { buildWalkthrough, collapse, int } from './walkthrough.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const USERS_PER_DAY = 120;
const PRESET_SEEDS = [1841, 13];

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
    else if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else element.setAttribute(key, value === true ? '' : value);
  }
  return element;
}

const h = (tag, attrs = {}, ...children) => append(setAttributes(document.createElement(tag), attrs), children);
const s = (tag, attrs = {}, ...children) => append(setAttributes(document.createElementNS(SVG_NS, tag), attrs), children);
const $ = (id) => document.getElementById(id);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

const nodeById = new Map(NODES.map((node) => [node.id, node]));
const edgeById = new Map(EDGES.map((edge) => [edge.id, edge]));
const jobByBus = new Map(JOBS.map((job) => [job.bus, job]));

function status(kind, label) {
  const icon = { pass: '✓', hold: '‖', fail: '✕' }[kind];
  return h('span', { class: `status ${kind}` }, h('span', { 'aria-hidden': 'true' }, icon), label);
}

// ------------------------------------------------------------------------------------- state

const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const motionAllowed = () => !motionQuery.matches;
// "?speed=2" in the address plays two times as fast.
const SPEED = clamp(Number(new URLSearchParams(window.location.search).get('speed')) || 1, 0.25, 16);

const state = {
  run: null,
  script: buildWalkthrough(null),
  index: 0,
  playing: false,
  ended: false,
  /** 'travel': the token is on its way. 'rest': the beat is shown complete. */
  phase: 'rest',
  /** True while a token finishes its trip after a step, with the walkthrough paused. */
  oneShot: false,
  elapsed: 0,
  travelMs: 0,
  restMs: 0,
  pathLength: 0,
  pinned: null,
  frame: 0,
  lastTime: 0,
};

const currentBeat = () => state.script.beats[state.index];

// ------------------------------------------------------------------------------------- map

const chipBox = new Map();
const mapParts = { trail: null, holdBar: null, token: null, followers: [] };

function renderMap() {
  const svg = $('system-map');
  svg.setAttribute('viewBox', `${VIEWBOX.x} ${VIEWBOX.y} ${VIEWBOX.width} ${VIEWBOX.height}`);
  const marker = (id, cls) =>
    s(
      'marker',
      { id, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse' },
      s('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: cls })
    );
  svg.replaceChildren(s('defs', {}, marker('arrow', 'arrow-head'), marker('arrow-seen', 'arrow-head-seen'), marker('arrow-live', 'arrow-head-live')));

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
      { class: 'map-node', 'data-node': node.id, tabindex: '0', role: 'button', 'aria-pressed': 'false', 'aria-label': `${node.title}. ${node.tech}. Select to pause and read what it does.` },
      s('rect', { class: 'node-box', x, y, width: w, height: hgt, rx: 6 }),
      s('text', { class: 'node-title', x: x + 12, y: y + 23 }, node.title),
      s('text', { class: 'node-tech', x: x + 12, y: y + 41 }, node.tech)
    );
    if (node.id === 'arms') {
      const chipWidth = 70;
      const gap = (w - 32 - JOBS.length * chipWidth) / (JOBS.length - 1);
      JOBS.forEach((job, index) => {
        const box = { x: x + 16 + index * (chipWidth + gap), y: y + 52, w: chipWidth, h: 28 };
        chipBox.set(job.bus, box);
        group.append(
          s('rect', { class: 'chip', 'data-job': job.bus, x: box.x, y: box.y, width: box.w, height: box.h, rx: 14 }),
          s('text', { class: 'chip-label', 'data-job-label': job.bus, x: box.x + box.w / 2, y: box.y + 18.5 }, job.label)
        );
      });
      const box = { x: x + 16, y: y + 108, w: w - 32, h: 30 };
      chipBox.set(MODEL_CODE.bus, box);
      group.append(
        s('rect', { class: 'chip', 'data-job': MODEL_CODE.bus, x: box.x, y: box.y, width: box.w, height: box.h, rx: 6 }),
        s('text', { class: 'chip-label', 'data-job-label': MODEL_CODE.bus, x: box.x + box.w / 2, y: box.y + 19.5 }, MODEL_CODE.chip)
      );
    }
    group.addEventListener('click', () => selectSystem(node.id));
    group.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectSystem(node.id);
      }
    });
    nodes.append(group);
  }
  svg.append(nodes);

  // What moves: the trail that grows behind the token, the bar of a message that is held, and the token.
  mapParts.trail = s('path', { class: 'trail', d: '' });
  mapParts.holdBar = s('line', { class: 'hold-bar', x1: 0, y1: 0, x2: 0, y2: 0 });
  mapParts.followers = [s('circle', { class: 'token-follower', r: 4 }), s('circle', { class: 'token-follower', r: 3 })];
  mapParts.token = s('g', { class: 'token' }, s('circle', { class: 'token-halo', r: 12 }), s('circle', { class: 'token-dot', r: 6.5 }));
  svg.append(s('g', { class: 'motion-layer', 'aria-hidden': 'true' }, mapParts.trail, mapParts.holdBar, ...mapParts.followers, mapParts.token));
}

/** The path of a message that stays inside the ARMS box: job to model code, or job to job. */
function internalPath(from, to) {
  const a = chipBox.get(from);
  const b = chipBox.get(to);
  if (!a || !b) return null;
  if (from === MODEL_CODE.bus || to === MODEL_CODE.bus) {
    const job = from === MODEL_CODE.bus ? b : a;
    const model = from === MODEL_CODE.bus ? a : b;
    const x = job.x + job.w / 2;
    return from === MODEL_CODE.bus ? `M ${x} ${model.y} V ${job.y + job.h}` : `M ${x} ${job.y + job.h} V ${model.y}`;
  }
  // Job to job: a hop over the row of chips.
  const ax = a.x + a.w / 2;
  const bx = b.x + b.w / 2;
  return `M ${ax} ${a.y} Q ${(ax + bx) / 2} ${a.y - 36} ${bx} ${b.y}`;
}

function beatPath(beat) {
  if (beat.kind !== 'send' && beat.kind !== 'hold') return null;
  if (beat.edge) return edgeById.get(beat.edge).path;
  if (beat.internal) return internalPath(beat.from, beat.to);
  return null;
}

/** Set the classes of the map for the current beat. The token and the trail are set in setProgress. */
function updateMap() {
  const beat = currentBeat();
  const scene = state.script.scenes[beat.scene];
  const sceneBeats = state.script.beats.slice(scene.first, scene.first + scene.count);
  const wholeMap = beat.kind === 'loop' || beat.sceneId === 'overview';
  const moving = beat.kind === 'send' || beat.kind === 'hold';

  // Members take part in this scene. Seen means that an earlier beat of this scene used them.
  const memberEdges = new Set(sceneBeats.flatMap((item) => (item.edge ? [item.edge] : item.edges)));
  const memberNodes = new Set(sceneBeats.flatMap((item) => item.nodes));
  const earlier = sceneBeats.filter((item) => item.index < beat.index && (item.kind === 'send' || item.kind === 'hold'));
  const seenEdges = new Set(earlier.filter((item) => item.kind === 'send' && item.edge).map((item) => item.edge));
  const shown = state.pinned ?? (moving ? beat.focus : null);

  for (const element of document.querySelectorAll('.map-edge')) {
    const id = element.dataset.edge;
    const live = moving && beat.edge === id;
    element.classList.toggle('is-live', live);
    element.classList.toggle('is-seen', !live && seenEdges.has(id));
    element.classList.toggle('is-flow', beat.kind === 'loop' && beat.edges.includes(id));
    element.classList.toggle('is-dim', !wholeMap && !memberEdges.has(id));
  }
  for (const element of document.querySelectorAll('.map-node')) {
    const id = element.dataset.node;
    element.classList.toggle('is-active', moving && beat.nodes.includes(id));
    element.classList.toggle('is-dim', !wholeMap && !memberNodes.has(id) && id !== state.pinned);
    element.classList.toggle('is-shown', id === shown);
    element.classList.toggle('is-pinned', id === state.pinned);
    element.setAttribute('aria-pressed', String(id === state.pinned));
  }
  for (const attribute of ['data-job', 'data-job-label']) {
    for (const element of document.querySelectorAll(`[${attribute}]`)) {
      const on = moving && beat.jobs.includes(element.getAttribute(attribute));
      element.classList.toggle('is-on', on && beat.kind === 'send');
      element.classList.toggle('is-held', on && beat.kind === 'hold');
    }
  }
}

/** Prepare the trail for the current beat and measure it. */
function preparePath() {
  const beat = currentBeat();
  const d = beatPath(beat);
  const { trail } = mapParts;
  trail.setAttribute('d', d ?? '');
  trail.classList.toggle('is-hold', beat.kind === 'hold');
  trail.classList.toggle('is-inside', Boolean(beat.internal));
  state.pathLength = d ? trail.getTotalLength() : 0;
}

/**
 * Draw the beat at a point of the trip. 0 is the start and 1 is the end.
 * A message that is held stops at the middle of its path.
 */
function setProgress(progress) {
  const beat = currentBeat();
  const { trail, holdBar, token, followers } = mapParts;
  const length = state.pathLength;
  if (!length) {
    trail.style.strokeDasharray = '';
    trail.classList.remove('is-drawn', 'has-head');
    holdBar.classList.remove('is-on');
    token.classList.remove('is-on');
    followers.forEach((follower) => follower.classList.remove('is-on'));
    return;
  }
  const held = beat.kind === 'hold';
  const at = length * (held ? 0.5 : 1) * progress;
  const done = progress >= 1;
  trail.classList.add('is-drawn');
  trail.style.strokeDasharray = `${at} ${length + 1}`;
  trail.classList.toggle('has-head', done && !held);

  const point = trail.getPointAtLength(at);
  const travelling = state.phase === 'travel' && !done;
  token.classList.toggle('is-on', travelling);
  token.setAttribute('transform', `translate(${point.x} ${point.y})`);
  followers.forEach((follower, index) => {
    const behind = at - 15 * (index + 1);
    const visible = travelling && beat.count >= 1000 && behind > 0;
    follower.classList.toggle('is-on', visible);
    if (visible) {
      const spot = trail.getPointAtLength(behind);
      follower.setAttribute('cx', spot.x);
      follower.setAttribute('cy', spot.y);
    }
  });

  holdBar.classList.toggle('is-on', held && done);
  if (held && done) {
    // A short bar across the path, at the point where the message stops.
    const before = trail.getPointAtLength(Math.max(0, at - 1));
    const along = Math.atan2(point.y - before.y, point.x - before.x);
    const dx = Math.cos(along + Math.PI / 2) * 9;
    const dy = Math.sin(along + Math.PI / 2) * 9;
    setAttributes(holdBar, { x1: point.x - dx, y1: point.y - dy, x2: point.x + dx, y2: point.y + dy });
  }
  if (travelling) followToken(point.x);
}

// On a small screen the map is wider than its box. The box then moves with the action.
function mapOverflow() {
  const box = $('map-scroll');
  return box.scrollWidth > box.clientWidth + 1 ? box : null;
}

function scrollTarget(box, xUser) {
  const scale = $('system-map').getBoundingClientRect().width / VIEWBOX.width;
  return clamp((xUser - VIEWBOX.x) * scale - box.clientWidth / 2, 0, box.scrollWidth - box.clientWidth);
}

function followToken(xUser) {
  const box = mapOverflow();
  if (!box) return;
  box.scrollLeft += (scrollTarget(box, xUser) - box.scrollLeft) * 0.14;
}

function centreOnBeat() {
  const box = mapOverflow();
  if (!box) return;
  const beat = currentBeat();
  let x = null;
  if (state.pathLength) x = mapParts.trail.getPointAtLength(state.pathLength / 2).x;
  else if (beat.kind === 'intro' && beat.nodes.length > 0) {
    const centres = beat.nodes.map((id) => nodeById.get(id).box[0] + nodeById.get(id).box[2] / 2);
    x = centres.reduce((a, b) => a + b, 0) / centres.length;
  }
  if (x === null) return;
  box.scrollTo({ left: scrollTarget(box, x), behavior: motionAllowed() ? 'smooth' : 'auto' });
}

/** A short flash on the system and the job that receive the message. */
function flashReceiver() {
  const beat = currentBeat();
  if (!motionAllowed() || beat.kind !== 'send') return;
  const targets = [document.querySelector(`.map-node[data-node="${collapse(beat.to)}"] .node-box`), document.querySelector(`.chip[data-job="${beat.to}"]`)];
  for (const element of targets) {
    if (!element) continue;
    element.classList.remove('is-hit');
    element.getBoundingClientRect(); // Start the animation again when the same box is hit two times in a row.
    element.classList.add('is-hit');
  }
}

// ------------------------------------------------------------------------------------- caption

/** Put a caption in an element, with each number in bold. */
function writeCaption(element, text) {
  const parts = text.split(/(\$?\d[\d,]*(?:\.\d+)?%?)/);
  element.replaceChildren(...parts.filter((part) => part !== '').map((part, index) => (index % 2 === 1 ? h('b', {}, part) : part)));
}

function factPill(fact) {
  return h(
    'li',
    { class: `pill${fact.state ? ` ${fact.state}` : ''}` },
    h('span', { class: 'pill-label' }, fact.label),
    fact.state ? status(fact.state, fact.value) : h('b', {}, fact.value),
    fact.note ? h('span', { class: 'pill-note' }, fact.note) : null
  );
}

function renderCaption() {
  const beat = currentBeat();
  const scene = state.script.scenes[beat.scene];
  $('scene-title').textContent = scene.title;
  $('scene-when').textContent = scene.when;
  $('beat-count').textContent = state.run ? `Beat ${beat.indexInScene + 1} of ${scene.count}` : '';
  $('caption-route').textContent = beat.route || (beat.kind === 'loop' ? 'The whole loop' : `Stage ${scene.tab}`);
  $('caption-route').classList.toggle('is-hold', beat.kind === 'hold');
  writeCaption($('caption-text'), beat.caption);
  $('caption-facts').replaceChildren(...beat.facts.map(factPill));
}

// ------------------------------------------------------------------------------------- scenes rail

function renderScenes() {
  $('scenes').replaceChildren(
    ...STAGES.map((stage, index) =>
      h(
        'button',
        { type: 'button', class: 'scene', 'data-scene': String(index), disabled: true, onclick: () => jumpToScene(index) },
        h('span', { class: 'scene-label' }, stage.tab),
        h('span', { class: 'scene-bar', 'aria-hidden': 'true' }, h('span', { class: 'scene-fill' }))
      )
    )
  );
}

function updateScenes() {
  const beat = currentBeat();
  for (const button of document.querySelectorAll('.scene')) {
    const index = Number(button.dataset.scene);
    const scene = state.script.scenes[index];
    button.disabled = !scene;
    const current = index === beat.scene;
    const fill = !scene || index > beat.scene ? 0 : index < beat.scene ? 1 : (beat.indexInScene + 1) / scene.count;
    button.querySelector('.scene-fill').style.width = `${Math.round(fill * 100)}%`;
    if (current) {
      button.setAttribute('aria-current', 'step');
      // When the row of scenes is wider than its box, keep the current scene in view.
      const rail = $('scenes');
      if (rail.scrollWidth > rail.clientWidth + 1) {
        rail.scrollTo({ left: button.offsetLeft - (rail.clientWidth - button.offsetWidth) / 2, behavior: motionAllowed() ? 'smooth' : 'auto' });
      }
    } else button.removeAttribute('aria-current');
  }
  const total = state.script.beats.length;
  $('walkthrough').dataset.beat = String(state.index);
  $('walkthrough').dataset.beats = String(total);
}

// ------------------------------------------------------------------------------------- breakdown

function bulletList(items) {
  return h('ul', {}, items.map((item) => h('li', {}, item)));
}

function systemCard(node, { eyebrow, beat }) {
  const insideNow = beat && node.id === 'arms' ? beat.jobs : [];
  const jobNotes = insideNow.map((bus) => {
    const part = bus === MODEL_CODE.bus ? MODEL_CODE : jobByBus.get(bus);
    return h('p', { class: 'job-note' }, h('b', {}, bus === MODEL_CODE.bus ? 'Model code. ' : `${part.label} job. `), part.does);
  });
  const other = beat ? beat.nodes.find((id) => id !== node.id) : null;
  return [
    h('p', { class: 'eyebrow' }, eyebrow),
    h('h3', {}, node.title),
    h('p', { class: 'tech' }, node.techLong ?? node.tech),
    h('p', {}, node.role),
    jobNotes.length > 0 ? h('div', { class: 'job-notes' }, h('h4', {}, 'In this beat'), jobNotes) : null,
    h('h4', {}, 'Takes in'),
    bulletList(node.reads),
    h('h4', {}, 'Gives out'),
    bulletList(node.writes),
    h('h4', {}, 'In this demo'),
    h('p', { class: 'small' }, node.demo.startsWith('src/') ? h('code', {}, node.demo) : node.demo, '. ', node.demoNote),
    other
      ? h(
          'p',
          { class: 'small other-system' },
          'The other system in this beat: ',
          h('button', { type: 'button', class: 'link-button', onclick: () => selectSystem(other) }, nodeById.get(other).title)
        )
      : null,
  ];
}

function sceneCard(scene, index) {
  const facts = scene.facts.map((fact) =>
    h(
      'div',
      { class: 'fact' },
      h('dt', {}, fact.label),
      h('dd', {}, fact.state ? status(fact.state, fact.value) : h('span', { class: fact.mono ? 'mono' : null }, fact.value), fact.note ? h('small', {}, fact.note) : null)
    )
  );
  return [
    h('p', { class: 'eyebrow' }, index === 0 ? scene.when : `Stage ${index} of ${STAGES.length - 1} · ${scene.when}`),
    h('h3', {}, scene.title),
    scene.text.map((paragraph) => h('p', {}, paragraph)),
    facts.length > 0 ? [h('h4', {}, 'In this run'), h('dl', { class: 'facts' }, facts)] : null,
  ];
}

function renderBreakdown() {
  const beat = currentBeat();
  const panel = $('breakdown');
  let children;
  let kind;
  if (state.pinned) {
    kind = 'pinned';
    children = [
      ...systemCard(nodeById.get(state.pinned), { eyebrow: 'Selected system · the walkthrough is paused', beat: null }),
      h('button', { type: 'button', class: 'button resume', onclick: () => play() }, 'Continue the walkthrough'),
    ];
  } else if (beat.focus) {
    kind = 'system';
    const role = beat.internal ? 'works in this beat' : beat.kind === 'hold' ? 'in this beat' : collapse(beat.to) === beat.focus ? 'receives in this beat' : 'sends in this beat';
    children = systemCard(nodeById.get(beat.focus), { eyebrow: `System breakdown · ${role}`, beat });
  } else {
    kind = 'scene';
    children = sceneCard(state.script.scenes[beat.scene], beat.scene);
  }
  const key = `${kind}:${state.pinned ?? beat.focus ?? beat.scene}:${state.run?.config.seed ?? ''}:${kind === 'system' ? beat.index : ''}`;
  if (panel.dataset.key === key) return;
  panel.dataset.key = key;
  panel.dataset.kind = kind;
  panel.dataset.system = state.pinned ?? beat.focus ?? '';
  panel.replaceChildren(...children.flat(Infinity).filter(Boolean));
  panel.scrollTop = 0;
}

// ------------------------------------------------------------------------------------- player

const words = (text) => text.split(/\s+/).length;
const travelTime = (length) => clamp(520 + length * 1.5, 700, 2600);
const restTime = (beat) => clamp(900 + words(beat.caption) * 190, 2400, 6500) + (beat.facts.length > 0 ? 900 : 0);

function renderControls() {
  const ready = Boolean(state.run);
  const label = state.playing ? 'Pause' : state.ended ? 'Replay' : 'Play';
  $('play-label').textContent = label;
  $('btn-play').setAttribute('aria-label', state.playing ? 'Pause the walkthrough' : state.ended ? 'Play the walkthrough again' : 'Play the walkthrough');
  $('btn-play').disabled = !ready;
  $('btn-restart').disabled = !ready;
  $('btn-prev').disabled = !ready || state.index === 0;
  $('btn-next').disabled = !ready || state.index === state.script.beats.length - 1;
  $('walkthrough').dataset.state = !ready ? 'loading' : state.playing ? 'playing' : state.ended ? 'ended' : 'paused';
}

/** Show one beat. With `animate`, the token travels. Without it, the beat is drawn complete. */
function showBeat(index, { animate }) {
  state.index = clamp(index, 0, state.script.beats.length - 1);
  state.ended = false;
  state.elapsed = 0;
  const beat = currentBeat();
  preparePath();
  const travels = animate && motionAllowed() && state.pathLength > 0;
  state.phase = travels ? 'travel' : 'rest';
  state.oneShot = travels && !state.playing;
  state.travelMs = travelTime(state.pathLength);
  state.restMs = restTime(beat);
  updateMap();
  setProgress(travels ? 0 : 1);
  renderCaption();
  renderBreakdown();
  updateScenes();
  renderControls();
  centreOnBeat();
  schedule();
}

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function needsFrames() {
  if (state.phase === 'travel') return state.playing || state.oneShot;
  return state.playing;
}

function schedule() {
  if (state.frame || !needsFrames()) return;
  state.lastTime = performance.now();
  state.frame = requestAnimationFrame(tick);
}

function tick(now) {
  state.frame = 0;
  // A tab in the background gets no frames. The limit stops a jump over several beats when the tab comes back.
  const passed = Math.min(now - state.lastTime, 1000) * SPEED;
  state.lastTime = now;
  if (!needsFrames()) return;
  state.elapsed += passed;

  if (state.phase === 'travel') {
    const progress = clamp(state.elapsed / state.travelMs, 0, 1);
    if (progress >= 1) {
      state.phase = 'rest';
      state.oneShot = false;
      state.elapsed = 0;
      setProgress(1);
      flashReceiver();
    } else {
      setProgress(easeInOut(progress));
    }
  } else if (state.elapsed >= state.restMs) {
    if (state.index >= state.script.beats.length - 1) {
      state.playing = false;
      state.ended = true;
      renderControls();
      return;
    }
    showBeat(state.index + 1, { animate: true });
    return;
  }
  schedule();
}

function unpin() {
  if (!state.pinned) return;
  state.pinned = null;
  updateMap();
  renderBreakdown();
}

function play() {
  if (!state.run) return;
  state.pinned = null;
  if (state.ended) {
    state.playing = true;
    showBeat(0, { animate: true });
    return;
  }
  state.playing = true;
  updateMap();
  renderBreakdown();
  renderControls();
  schedule();
}

function pause() {
  state.playing = false;
  renderControls();
}

function togglePlay() {
  if (state.playing) pause();
  else play();
}

function step(delta) {
  if (!state.run) return;
  const next = state.index + delta;
  if (next < 0 || next > state.script.beats.length - 1) return;
  state.pinned = null;
  showBeat(next, { animate: true });
}

function jumpToScene(sceneIndex) {
  const scene = state.script.scenes[sceneIndex];
  if (!scene) return;
  state.pinned = null;
  showBeat(scene.first, { animate: true });
}

function restart() {
  if (!state.run) return;
  state.pinned = null;
  state.playing = motionAllowed();
  showBeat(0, { animate: true });
}

/** A reader selects a system on the map: pause, and show its breakdown until the walkthrough continues. */
function selectSystem(id) {
  if (state.pinned === id) {
    unpin();
    return;
  }
  state.playing = false;
  state.pinned = id;
  updateMap();
  renderBreakdown();
  renderControls();
}

function installControls() {
  $('btn-play').addEventListener('click', togglePlay);
  $('btn-prev').addEventListener('click', () => step(-1));
  $('btn-next').addEventListener('click', () => step(1));
  $('btn-restart').addEventListener('click', restart);

  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, select, textarea')) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      step(event.key === 'ArrowRight' ? 1 : -1);
    } else if (event.key === ' ') {
      // A control that has the focus keeps the space key, as each button does.
      if (target?.closest('button, a, [role="button"]')) return;
      event.preventDefault();
      togglePlay();
    } else if (event.key === 'Escape') {
      unpin();
    }
  });

  // A reader who asks for less motion gets no moving token and no automatic start.
  motionQuery.addEventListener('change', () => {
    if (motionQuery.matches) state.playing = false;
    showBeat(state.index, { animate: false });
  });
}

// ------------------------------------------------------------------------------------- run

function renderRunStatus() {
  const { test: tested, network } = state.run.results;
  const decision = !tested ? 'the nightly sequence stopped' : tested.promoted ? 'model promoted' : 'model held by the gate';
  $('run-status').textContent = `Seed ${state.run.config.seed}: ${decision}, ${int(network.conversions)} conversions, ${int(network.duplicates)} duplicates.`;
}

function markPreset(seed) {
  for (const button of document.querySelectorAll('.segmented [data-seed]')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.seed) === seed));
  }
}

function startRun(seed) {
  const button = $('run-button');
  const statusLine = $('run-status');
  button.disabled = true;
  statusLine.textContent = 'The simulation is running.';
  markPreset(seed);
  // Let the browser paint the message before the work starts.
  setTimeout(() => {
    try {
      const first = !state.run;
      const run = runPipeline({ seed, usersPerDay: USERS_PER_DAY });
      const script = buildWalkthrough(run);
      // A new run starts at the same scene, so that a reader can compare two runs.
      const sceneIndex = first ? 0 : currentBeat().scene;
      state.run = run;
      state.script = script;
      state.pinned = null;
      state.playing = motionAllowed();
      $('breakdown').dataset.key = '';
      renderRunStatus();
      showBeat(script.scenes[sceneIndex].first, { animate: !first });
    } catch (error) {
      statusLine.textContent = `The run failed: ${error.message} Change the seed and run again.`;
    } finally {
      button.disabled = false;
    }
  }, 30);
}

function installRunForm() {
  const form = $('run-form');
  const seedInput = $('seed');
  const readSeed = () => {
    const value = Math.trunc(Number(seedInput.value));
    return Number.isFinite(value) && value >= 0 ? value : PRESET_SEEDS[0];
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    seedInput.value = String(readSeed());
    startRun(readSeed());
  });
  for (const preset of form.querySelectorAll('[data-seed]')) {
    preset.addEventListener('click', () => {
      seedInput.value = preset.dataset.seed;
      startRun(Number(preset.dataset.seed));
    });
  }
}

renderMap();
renderScenes();
installControls();
installRunForm();
showBeat(0, { animate: false });
startRun(PRESET_SEEDS[0]);
