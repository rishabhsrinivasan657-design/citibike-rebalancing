// Replay of a recorded morning: where each ride, van and station count is at a given second.
// Pure functions, tested with node --test (tests/web/replay.test.mjs). Seconds count from
// the recorded start (8:00am).

export const END = 3600;
const LAT_PER_LON = 1.32; // a degree of latitude is 1.32x longer than one of longitude here

const heading = (a, b) => Math.atan2((b[1] - a[1]) * LAT_PER_LON, b[0] - a[0]) * 180 / Math.PI;

// Position and heading (degrees, east = 0, north = 90) along a timed path.
export function at(path, ts, t) {
  let lo = 0, hi = ts.length - 1;
  if (t <= ts[0]) hi = 1;
  else if (t >= ts[hi]) lo = hi - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; ts[m] <= t ? lo = m : hi = m; }
  const a = path[lo], b = path[lo + 1] ?? a;
  const k = Math.min(1, Math.max(0, (t - ts[lo]) / ((ts[lo + 1] - ts[lo]) || 1)));
  return {
    p: [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k],
    a: heading(a, b),
    still: a[0] === b[0] && a[1] === b[1],
    lo,
  };
}

// A van: when parked, keep the heading it arrived with.
export function vanAt(v, t) {
  const r = at(v.path, v.ts, t);
  for (let i = r.lo; r.still && i > 0; i--) {
    const a = v.path[i - 1], b = v.path[i];
    if (a[0] !== b[0] || a[1] !== b[1]) { r.a = heading(a, b); break; }
  }
  return r;
}

// [bikes at second t, index of the last log entry at or before t (-1: none yet)].
export function bikesAt(s, t) {
  let lo = -1, hi = s.log.length;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; s.log[m][0] <= t ? lo = m : hi = m; }
  return lo < 0 ? [s.b0, -1] : [s.log[lo][1], lo];
}

export function activeRides(rides, t) {
  return rides.filter(r => r.t0 <= t && r.t1 >= t);
}

// Count changes in the last `life` seconds, newest first: k is 'in' / 'out' for one bike,
// 'van' for more; f is how far the ring has faded (0 new, 1 gone).
export function recentChanges(s, t, life) {
  const out = [];
  for (let j = bikesAt(s, t)[1]; j >= 0 && t - s.log[j][0] < life; j--) {
    const d = s.log[j][1] - (j ? s.log[j - 1][1] : s.b0);
    out.push({ p: s.p, f: (t - s.log[j][0]) / life, k: Math.abs(d) > 1 ? 'van' : d > 0 ? 'in' : 'out' });
  }
  return out;
}

// A small seeded random generator (mulberry32): the same offsets on every load.
function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// The replay file as the page uses it. Each ride is moved a few metres off the street's
// centre line, so strands on the same street sit side by side.
export function prepare(d) {
  const rnd = seeded(17);
  const rides = d.rides.map(([raw, ts, k]) => {
    const ox = (rnd() - 0.5) * 14e-5, oy = (rnd() - 0.5) * 11e-5;
    const path = raw.map(p => [p[0] + ox, p[1] + oy]);
    return { path, ts, k, t0: ts[0], t1: ts.at(-1), path3: path.map(p => [...p, 2.5]) };
  });
  const vans = d.vans.map(v => ({ ...v, path3: v.path.map(p => [...p, 3]) }));
  const stations = d.stations.map(s => ({ ...s, b: s.b0 }));
  return { ...d, rides, vans, stations, end: END };
}

// "8:14 AM": New York time, `t` seconds after the recorded start.
export function replayClock(countsAt, t) {
  const when = new Date(new Date(countsAt).getTime() + Math.floor(t / 60) * 60000);
  return when.toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
}
