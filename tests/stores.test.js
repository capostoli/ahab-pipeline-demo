import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../src/lib/rng.js';
import { createClock } from '../src/lib/clock.js';
import { createWarehouse } from '../src/warehouse/warehouse.js';
import { createLedger } from '../src/ledger/ledger.js';
import { createEventStream, createStreamReader } from '../src/event-stream/stream.js';
import { createArtifactStore } from '../src/artifact-store/store.js';
import { resolveConfig } from '../src/config.js';

test('the same seed gives the same random numbers', () => {
  const a = createRng(7);
  const b = createRng(7);
  const c = createRng(8);
  const first = [a.next(), a.normal(), a.poisson(3), a.hex(8)];
  assert.deepEqual(first, [b.next(), b.normal(), b.poisson(3), b.hex(8)]);
  assert.notDeepEqual(first, [c.next(), c.normal(), c.poisson(3), c.hex(8)]);
});

test('the warehouse does not return a row before the row is available', () => {
  const clock = createClock(0);
  const warehouse = createWarehouse(clock);
  warehouse.insert('events', [
    { uuid: 'a', availableAt: 10 },
    { uuid: 'a', availableAt: 50 },
  ]);
  assert.equal(warehouse.scan('events').length, 0);
  clock.set(10);
  assert.equal(warehouse.scan('events').length, 1);
  assert.equal(warehouse.lookup('events', 'uuid', 'a').length, 1);
  clock.set(50);
  assert.equal(warehouse.lookup('events', 'uuid', 'a').length, 2);
});

test('the clock cannot go back', () => {
  const clock = createClock(100);
  assert.throws(() => clock.set(99), /cannot go back/);
});

test('replace drops the old rows and the old index', () => {
  const warehouse = createWarehouse(createClock(0));
  warehouse.insert('whale_live_users', [{ uuid: 'old' }]);
  assert.equal(warehouse.lookup('whale_live_users', 'uuid', 'old').length, 1);
  warehouse.replace('whale_live_users', [{ uuid: 'new' }]);
  assert.equal(warehouse.lookup('whale_live_users', 'uuid', 'old').length, 0);
  assert.equal(warehouse.lookup('whale_live_users', 'uuid', 'new').length, 1);
});

test('a ledger reservation can be taken one time only', () => {
  const ledger = createLedger(createClock(0));
  assert.equal(ledger.setNx('user:1', 'p:1'), true);
  assert.equal(ledger.setNx('user:1', 'p:2'), false);
  assert.equal(ledger.get('user:1'), 'p:1');
});

test('settle and release act only on the attempt that holds the reservation', () => {
  const ledger = createLedger(createClock(0));
  ledger.setNx('user:1', 'p:1');
  assert.equal(ledger.setIfEq('user:1', 'p:2', 's:0.50'), false, 'another attempt cannot settle it');
  assert.equal(ledger.delIfEq('user:1', 'p:2'), false, 'another attempt cannot release it');
  assert.equal(ledger.setIfEq('user:1', 'p:1', 's:0.50'), true);
  assert.equal(ledger.get('user:1'), 's:0.50');
  assert.equal(ledger.delIfEq('user:1', 'p:1'), false, 'a settled key is not released by its old token');
});

test('a ledger key with a time limit expires', () => {
  const clock = createClock(0);
  const ledger = createLedger(clock);
  ledger.setNx('k', 'v', 60);
  clock.set(59);
  assert.equal(ledger.get('k'), 'v');
  clock.set(60);
  assert.equal(ledger.get('k'), null);
  assert.equal(ledger.setNx('k', 'again', 60), true);
});

test('the stream reader resumes from its checkpoint, and repeats a batch after a failure', () => {
  const ledger = createLedger(createClock(0));
  const stream = createEventStream();
  stream.putRecords([{ data: 1 }, { data: 2 }, { data: 3 }]);
  const reader = createStreamReader({ stream, ledger, name: 'demo' });

  const seen = [];
  assert.equal(reader.readNext((batch) => seen.push(...batch.map((r) => r.data)), 2), 2);
  // The handler fails. The checkpoint does not move, so the same record is delivered again.
  assert.throws(() =>
    reader.readNext(() => {
      throw new Error('crash');
    })
  );
  assert.equal(reader.readNext((batch) => seen.push(...batch.map((r) => r.data))), 1);
  assert.deepEqual(seen, [1, 2, 3]);
  assert.equal(reader.readNext(() => assert.fail('nothing is left to read')), 0);
});

test('a pointer to a missing bundle is an error, and an absent pointer is not', () => {
  const { store, registry } = createArtifactStore();
  assert.equal(registry.readPromoted(), null);
  assert.equal(registry.loadBundle(registry.readPromoted()), null);
  registry.writePromoted('runs/x/models');
  assert.throws(() => registry.loadBundle(registry.readPromoted()), /no model bundle is there/);
  store.put('runs/x/models/models.json', { model_id: 'm' });
  assert.throws(() => registry.loadBundle(registry.readPromoted()), /no recorded operating point/);
});

test('the configuration refuses values that cannot work', () => {
  assert.throws(() => resolveConfig({ sendFloor: 250 }), /usually an amount in cents/);
  assert.throws(() => resolveConfig({ liveWindowCloseHours: 2 }), /feature window must be closed/);
  assert.throws(() => resolveConfig({ maturityLagDays: 7 }), /maturityLagDays/);
  assert.equal(resolveConfig({ gate: { maxOverPct: 10 } }).gate.maxMissedPct, 20, 'a partial gate keeps the other limits');
});
