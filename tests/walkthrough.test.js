import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runPipeline } from '../src/pipeline.js';
import { NODES, EDGES, STAGES } from '../web/system-map.js';
import { buildWalkthrough, collapse } from '../web/walkthrough.js';

// The two example runs of the page.
const normal = runPipeline({ seed: 1841 });
const held = runPipeline({ seed: 13 });
const edgeIds = new Set(EDGES.map((edge) => edge.id));

for (const [name, run] of [
  ['normal run', normal],
  ['held run', held],
]) {
  const script = buildWalkthrough(run);
  const beatsOf = (sceneId) => script.beats.filter((beat) => beat.sceneId === sceneId);

  test(`walkthrough, ${name}: one scene for the overview and one for each stage, in order`, () => {
    assert.deepEqual(
      script.scenes.map((scene) => scene.id),
      STAGES.map((stage) => stage.id)
    );
    script.scenes.forEach((scene, index) => {
      assert.equal(script.beats[scene.first].scene, index);
      assert.equal(script.beats[scene.first].indexInScene, 0);
      assert.ok(scene.count >= 2, `${scene.id} has a card and one beat or more`);
    });
    assert.equal(script.beats.length, script.scenes.reduce((total, scene) => total + scene.count, 0));
  });

  test(`walkthrough, ${name}: every message of the simulation is one beat, in the order of the run`, () => {
    for (const [stageId, messages] of Object.entries(run.messages)) {
      const played = beatsOf(stageId).filter((beat) => beat.key);
      assert.deepEqual(
        played.map((beat) => beat.key),
        messages.map((message) => `${stageId}|${message.from}>${message.to}|${message.what}`)
      );
      for (const beat of played) assert.equal(beat.written, true, `no caption is written for ${beat.key}`);
    }
  });

  test(`walkthrough, ${name}: each beat that moves has a path on the map or stays inside the job host`, () => {
    for (const beat of script.beats) {
      if (beat.kind !== 'send' && beat.kind !== 'hold') {
        for (const id of beat.edges) assert.ok(edgeIds.has(id), `${id} is on the map`);
        continue;
      }
      if (beat.internal) assert.equal(collapse(beat.from), 'arms');
      else assert.ok(edgeIds.has(beat.edge), `${beat.from} to ${beat.to} has an edge on the map`);
      assert.ok(beat.route.includes('→'));
    }
  });

  test(`walkthrough, ${name}: each of the twelve systems gets its breakdown`, () => {
    assert.equal(NODES.length, 12);
    const shown = new Set(script.beats.map((beat) => beat.focus).filter(Boolean));
    assert.deepEqual(
      NODES.map((node) => node.id).filter((id) => !shown.has(id)),
      []
    );
    for (const beat of script.beats) {
      if (beat.focus) assert.ok(beat.nodes.includes(beat.focus), 'the breakdown is of a system that acts in the beat');
    }
  });

  test(`walkthrough, ${name}: the systems outside the simulated run have a beat of their own`, () => {
    const withFocus = (id) => script.beats.filter((beat) => beat.focus === id);
    assert.ok(withFocus('reports').some((beat) => beat.edge === 'warehouse>reports'));
    assert.ok(withFocus('ua-update').some((beat) => beat.edge === 'reports>ua-update'));
    const reader = script.beats.find((beat) => beat.edge === 'event-stream>arms');
    assert.equal(reader.kind, 'send');
    assert.equal(reader.focus, 'event-stream');
  });

  test(`walkthrough, ${name}: a message to or from the model code lights the job of its stage`, () => {
    const withModel = script.beats.filter((beat) => beat.from === 'ml' || beat.to === 'ml');
    assert.ok(withModel.length >= 4);
    for (const beat of withModel) assert.ok(beat.jobs.includes(`arms.${beat.sceneId}`), `${beat.key} lights arms.${beat.sceneId}`);
  });

  test(`walkthrough, ${name}: captions are short, end with a full stop and have no dash`, () => {
    for (const beat of script.beats) {
      assert.ok(beat.caption.length > 20, beat.caption);
      assert.ok(beat.caption.split(/\s+/).length <= 32, `too long: ${beat.caption}`);
      assert.ok(beat.caption.endsWith('.'), beat.caption);
      assert.doesNotMatch(beat.caption, /[\u2013\u2014]|undefined|NaN|n\/a/, beat.caption);
    }
  });
}

test('walkthrough, normal run: the captions carry the numbers of the run', () => {
  const script = buildWalkthrough(normal);
  const { collect, score, network } = normal.results;
  const text = script.beats.map((beat) => beat.caption).join('\n');
  const int = (n) => n.toLocaleString('en-US');
  assert.ok(text.includes(`${int(collect.events)} events`));
  const blocked = score.runs.reduce((total, run) => total + run.blockedByLedger, 0);
  assert.ok(blocked > 0);
  assert.ok(text.includes(`blocks ${int(blocked)} second attempts`));
  assert.ok(text.includes(`received ${int(network.conversions)} conversions`));
  const scorecard = script.beats.find((beat) => beat.key === 'test|ml>arms.test|scorecard');
  assert.deepEqual(
    scorecard.facts.map((fact) => fact.state),
    ['pass', 'pass', 'pass']
  );
  assert.ok(script.beats.some((beat) => beat.key === 'test|arms.test>artifact-store|promoted-model pointer'));
  assert.equal(script.beats.filter((beat) => beat.sceneId === 'score' && beat.kind === 'hold').length, 0);
});

test('walkthrough, held run: the test scene holds the model, scoring skips, and the heal still sends', () => {
  const script = buildWalkthrough(held);
  const beatsOf = (sceneId) => script.beats.filter((beat) => beat.sceneId === sceneId);

  const gate = beatsOf('test').at(-1);
  assert.equal(gate.kind, 'hold');
  assert.equal(gate.edge, 'arms>artifact-store');
  assert.match(gate.caption, /The gate holds the model/);
  assert.ok(gate.facts.some((fact) => fact.state === 'fail'));

  const scoring = beatsOf('score').slice(1);
  assert.ok(scoring.length > 0);
  assert.ok(scoring.every((beat) => beat.kind === 'hold'), 'no message goes out in the score scene');
  assert.match(scoring[0].caption, /live runs skip/);

  const healSends = beatsOf('heal').filter((beat) => beat.kind === 'send' && beat.edge === 'forwarder>google');
  assert.equal(healSends.length, 1);
  assert.ok(held.results.heal.runs.reduce((total, run) => total + run.sent, 0) > 0);

  assert.equal(beatsOf('verify').at(-1).kind, 'hold');
});

test('walkthrough: with no run, the script is the overview of the whole loop', () => {
  const script = buildWalkthrough(null);
  assert.equal(script.scenes.length, 1);
  assert.equal(script.beats.length, 1);
  assert.equal(script.beats[0].kind, 'loop');
  assert.ok(script.beats[0].edges.length >= 6);
});
