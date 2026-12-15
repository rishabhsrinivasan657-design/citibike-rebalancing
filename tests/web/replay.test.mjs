// Replay timing logic, without a browser: node --test tests/web/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, vanAt, bikesAt, activeRides, prepare, replayClock, recentChanges } from '../../src/rebalancer/web/static/replay.js';

const path = [[0, 0], [1, 0], [1, 1]];
const ts = [0, 10, 20];

test('at interpolates along a timed path and clamps at both ends', () => {
  assert.deepEqual(at(path, ts, 5).p, [0.5, 0]);
  assert.deepEqual(at(path, ts, 15).p, [1, 0.5]);
  assert.deepEqual(at(path, ts, -3).p, [0, 0]);
  assert.deepEqual(at(path, ts, 99).p, [1, 1]);
});

test('at gives a heading: east is 0 degrees, north is 90', () => {
  assert.equal(at(path, ts, 5).a, 0);
  assert.equal(at(path, ts, 15).a, 90);
});

test('a parked van keeps the heading it arrived with', () => {
  const van = { path: [[0, 0], [0, 1], [0, 1]], ts: [0, 10, 30] };
  assert.equal(vanAt(van, 20).a, 90);
  assert.deepEqual(vanAt(van, 20).p, [0, 1]);
});

test('bikesAt starts from the recorded count and follows the log', () => {
  const s = { b0: 5, log: [[100, 4], [200, 3], [300, 9]] };
  assert.deepEqual([0, 99, 100, 250, 3600].map(t => bikesAt(s, t)[0]), [5, 5, 4, 3, 9]);
});

test('bikesAt is the same whether played forward or scrubbed in any order', () => {
  const s = { b0: 5, log: [[100, 4], [200, 3], [300, 9]] };
  const times = [0, 50, 100, 150, 200, 250, 300, 3600];
  const forward = times.map(t => bikesAt(s, t)[0]);
  const shuffled = [300, 0, 3600, 150, 100, 250, 50, 200];
  const byTime = Object.fromEntries(shuffled.map(t => [t, bikesAt(s, t)[0]]));
  assert.deepEqual(times.map(t => byTime[t]), forward);
});

test('activeRides includes rides on the road at that second, ends included', () => {
  const rides = [{ t0: 0, t1: 10 }, { t0: 10, t1: 20 }, { t0: 30, t1: 40 }];
  assert.equal(activeRides(rides, 10).length, 2);
  assert.equal(activeRides(rides, 25).length, 0);
});

const raw = {
  morning: '2026-11-17-0800', counts_at: '2026-11-17T08:00:00-05:00', label: 'recorded at Tue',
  stations: [{ id: 'a', n: 'A', p: [-73.98, 40.75], cap: 10, b0: 3, log: [[60, 2]] }],
  rides: [[[[-73.98, 40.75], [-73.97, 40.76]], [5, 50], 'out']],
  vans: [{ van: 1, path: [[-73.98, 40.75], [-73.97, 40.75]], ts: [0, 60], jobs: [[60, 0, 4]] }],
  plan: { moves: [] },
};

test('prepare is the same on every load (offsets are seeded)', () => {
  const a = prepare(structuredClone(raw)), b = prepare(structuredClone(raw));
  assert.deepEqual(a.rides[0].path, b.rides[0].path);
  assert.equal(a.rides[0].t0, 5);
  assert.equal(a.rides[0].t1, 50);
  assert.equal(a.rides[0].k, 'out');
  assert.equal(a.rides[0].path3[0][2], 2.5);
  assert.equal(a.stations[0].b, 3);
  assert.equal(a.end, 3600);
});

test('prepare moves each ride only a few metres off the centre line', () => {
  const r = prepare(structuredClone(raw)).rides[0];
  assert.ok(Math.abs(r.path[0][0] - -73.98) < 1e-4 && Math.abs(r.path[0][1] - 40.75) < 1e-4);
});

test('replayClock reads New York time from the recorded start', () => {
  assert.equal(replayClock('2026-11-17T08:00:00-05:00', 0), '8:00 AM');
  assert.equal(replayClock('2026-11-17T08:00:00-05:00', 14 * 60 + 59), '8:14 AM');
  assert.equal(replayClock('2026-11-17T08:00:00-05:00', 3600), '9:00 AM');
});

test('recentChanges marks rides in and out by one bike, vans by more', () => {
  const s = { b0: 5, log: [[100, 4], [110, 9], [120, 10]] };
  const out = recentChanges(s, 125, 30);
  assert.deepEqual(out.map(c => c.k), ['in', 'van', 'out']);
  assert.ok(out.every(c => c.f >= 0 && c.f < 1));
  assert.deepEqual(recentChanges(s, 500, 30), []);
});
