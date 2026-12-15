// The 3D page's logic, without a browser: node --test tests/web/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeFeed, stationState, planArcs, clockText } from '../../src/rebalancer/web/static/logic.js';

const info = (id, extra = {}) => ({ station_id: id, name: 'S ' + id, lat: 40.75, lon: -73.98, capacity: 20, ...extra });
const status = (id, bikes, extra = {}) => ({ station_id: id, num_bikes_available: bikes, num_docks_available: 20 - bikes, is_installed: 1, ...extra });

test('merge sets delta only on change', () => {
  const first = mergeFeed([info('a'), info('b')], [status('a', 5), status('b', 9)], new Map(), 1000);
  assert.equal(first.get('a').delta, 0);
  assert.equal(first.get('a').changedAt, null);
  const next = mergeFeed([info('a'), info('b')], [status('a', 3), status('b', 9)], first, 2000);
  assert.equal(next.get('a').delta, -2);
  assert.equal(next.get('a').changedAt, 2000);
  assert.equal(next.get('b').changedAt, null);
  assert.deepEqual(next.get('a').hist, [[1000, 5], [2000, 3]]);
  assert.deepEqual(next.get('a').p, [-73.98, 40.75]);
});

test('merge keeps the last change when a refresh brings none', () => {
  const a = mergeFeed([info('a')], [status('a', 5)], new Map(), 1000);
  const b = mergeFeed([info('a')], [status('a', 7)], a, 2000);
  const c = mergeFeed([info('a')], [status('a', 7)], b, 3000);
  assert.equal(c.get('a').changedAt, 2000);
  assert.equal(c.get('a').delta, 2);
});

test('merge skips uninstalled stations and stations with no status', () => {
  const m = mergeFeed([info('a'), info('b'), info('c')], [status('a', 5), status('b', 5, { is_installed: 0 })], new Map(), 1);
  assert.deepEqual([...m.keys()], ['a']);
});

test('merge keeps stations when a refresh fails', () => {
  const a = mergeFeed([info('a')], [status('a', 5)], new Map(), 1000);
  assert.equal(mergeFeed([], [], a, 2000), a);
});

test('history keeps the last 240 points', () => {
  let m = new Map();
  for (let i = 0; i < 300; i++) m = mergeFeed([info('a')], [status('a', i % 20)], m, i);
  assert.equal(m.get('a').hist.length, 240);
  assert.deepEqual(m.get('a').hist.at(-1), [299, 299 % 20]);
});

test('state never divides by zero', () => {
  const m = mergeFeed([info('z', { capacity: 0 })], [status('z', 0, { num_docks_available: 0 })], new Map(), 1);
  const s = m.get('z');
  assert.equal(s.cap, 1);
  assert.equal(stationState(s), 'empty');
});

test('state thresholds: 90% full, 10% empty', () => {
  assert.equal(stationState({ bikes: 18, cap: 20 }), 'full');
  assert.equal(stationState({ bikes: 17, cap: 20 }), 'ok');
  assert.equal(stationState({ bikes: 2, cap: 20 }), 'empty');
  assert.equal(stationState({ bikes: 3, cap: 20 }), 'ok');
});

test('capacity is at least bikes plus free docks', () => {
  const m = mergeFeed([info('a', { capacity: 10 })], [status('a', 12, { num_docks_available: 3 })], new Map(), 1);
  assert.equal(m.get('a').cap, 15);
});

const move = (van, trip, loaded, from = [-73.98, 40.75], to = [-73.99, 40.76], bikes = 4) =>
  ({ van, trip, from, to, bikes, loaded_by: loaded, from_id: 'x', to_id: 'y', from_name: 'X', to_name: 'Y' });

test("arcs come from the plan's coordinates", () => {
  const [a] = planArcs({ moves: [move(1, 1, '14:39', [-74, 40.7], [-73.9, 40.8], 6)] });
  assert.deepEqual([a.from, a.to, a.bikes, a.van], [[-74, 40.7], [-73.9, 40.8], 6, 1]);
});

test('move labels are van and trip in time order', () => {
  const arcs = planArcs({ moves: [move(2, 1, '14:50'), move(1, 2, '15:12'), move(1, 1, '14:39')] });
  assert.deepEqual(arcs.map(a => a.label), ['1·1', '2·1', '1·2']);
});

test('no plan, no arcs', () => {
  assert.deepEqual(planArcs(null), []);
});

test('clock text is New York time', () => {
  assert.equal(clockText('2026-12-15T19:28:59+00:00'), '2:28 PM');
  assert.equal(clockText(new Date('2026-07-01T12:05:00Z')), '8:05 AM');
});
