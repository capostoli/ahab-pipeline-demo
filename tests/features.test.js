import { test } from 'node:test';
import assert from 'node:assert/strict';

import { toSteps } from '../src/arms/sql/part2-events.js';
import { rawFeatures } from '../src/arms/sql/part4-features.js';
import { TIERS } from '../src/arms/sql/part1-users.js';

const HOUR = 3600;
const WALL = 4 * HOUR;
const event = (ts, source, name, value = 0, seq = ts) => ({ uuid: 'u', ts, source, event: name, value, seq });

test('events in the same second are ordered the same way on every run', () => {
  const impression = event(100, 'ads', 'ad_impression', 0.01, 5);
  const click = event(100, 'ads', 'ad_click', 0.05, 6);
  const search = event(100, 'search', 'search', 0, 9);
  const open = event(100, 'app', 'app_open', 0, 7);
  const expected = ['app_open', 'search', 'ad_impression', 'ad_click'];

  const forwards = toSteps([impression, click, search, open], 0, 1800).map((s) => s.event);
  const backwards = toSteps([open, search, click, impression], 0, 1800).map((s) => s.event);
  assert.deepEqual(forwards, expected);
  assert.deepEqual(backwards, expected);
});

test('a gap of more than 30 minutes starts a new session', () => {
  const steps = toSteps([event(0, 'app', 'app_open'), event(1800, 'app', 'app_open'), event(3601, 'app', 'app_open')], 0, 1800);
  assert.deepEqual(
    steps.map((s) => s.session),
    [1, 1, 2]
  );
  assert.deepEqual(
    steps.map((s) => s.gap),
    [null, 1800, 1801]
  );
});

test('a feature reads the last second before the wall and nothing at the wall', () => {
  const user = { installTs: 1000 };
  const steps = toSteps(
    [
      event(1000 + 60, 'app', 'app_open'),
      event(1000 + WALL - 1, 'search', 'search', 0.2),
      event(1000 + WALL, 'search', 'search', 5),
      event(1000 + WALL + 600, 'ads', 'ad_impression', 9),
    ],
    user.installTs,
    1800
  );
  const { values, maxOffsetUsed, eventsInWindow } = rawFeatures(user, steps, WALL);
  assert.equal(values.searches, 1);
  assert.equal(values.ad_impressions, 0);
  assert.equal(values.early_revenue, 0.2, 'the money after the wall is not an input');
  assert.equal(eventsInWindow, 2);
  assert.equal(maxOffsetUsed, WALL - 1);
});

test('a user with no events gets a complete, neutral feature row', () => {
  const { values, maxOffsetUsed } = rawFeatures({ installTs: 0 }, [], WALL);
  assert.equal(values.opens, 0);
  assert.equal(values.sessions, 0);
  assert.equal(values.minutes_to_first_search, 240);
  assert.equal(values.came_back, 0);
  assert.equal(maxOffsetUsed, -1);
});

test('the session features come from the window only', () => {
  const steps = toSteps(
    [
      event(10, 'app', 'app_open'),
      event(130, 'app', 'set_default'),
      event(2 * HOUR, 'push', 'push_open'),
      event(2 * HOUR + 2, 'app', 'app_open'),
      event(2 * HOUR + 62, 'search', 'search'),
      event(5 * HOUR, 'app', 'app_open'),
    ],
    0,
    1800
  );
  const { values } = rawFeatures({ installTs: 0 }, steps, WALL);
  assert.equal(values.sessions, 2, 'the third session starts after the wall');
  assert.equal(values.came_back, 1);
  assert.equal(values.set_default, 1);
  assert.equal(values.opens, 2);
  assert.equal(values.active_minutes, (120 + 62) / 60);
  assert.equal(values.minutes_to_first_search, (2 * HOUR + 62) / 60);
});

test('the tier ladder covers every percentile one time', () => {
  const bounds = TIERS.map((tier) => tier.upToPercentile);
  assert.deepEqual(bounds, [...bounds].sort((a, b) => a - b));
  assert.equal(bounds[bounds.length - 1], 100);
  assert.equal(new Set(TIERS.map((tier) => tier.id)).size, TIERS.length);
});
