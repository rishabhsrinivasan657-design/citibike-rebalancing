// The page's logic, with no DOM or map, so it can be tested on its own (tests/web/).

export const FULL_AT = 0.9;   // share of docks taken: "almost full"
export const EMPTY_AT = 0.1;  // share of docks holding a bike: "almost empty"
const HISTORY = 240;          // points kept per station: two hours at one every 30 s

// Combine Citi Bike's station_information and station_status into one station per id.
// `previous` is the last result: it carries history forward and lets us spot changes.
// An empty feed (a failed refresh) returns `previous` unchanged, so the towers stay up.
export function mergeFeed(info, status, previous, nowMs) {
  if (!info.length || !status.length) return previous;
  const byId = new Map(status.map(s => [s.station_id, s]));
  const out = new Map();
  for (const i of info) {
    const q = byId.get(i.station_id);
    if (!q || !q.is_installed) continue;
    const bikes = q.num_bikes_available, docks = q.num_docks_available;
    const old = previous.get(i.station_id);
    const changed = old !== undefined && old.bikes !== bikes;
    out.set(i.station_id, {
      id: i.station_id,
      name: i.name,
      p: [i.lon, i.lat],
      bikes,
      docks,
      cap: Math.max(i.capacity || 0, bikes + docks, 1),
      delta: changed ? bikes - old.bikes : old ? old.delta : 0,
      changedAt: changed ? nowMs : old ? old.changedAt : null,
      hist: [...(old ? old.hist : []), [nowMs, bikes]].slice(-HISTORY),
    });
  }
  return out;
}

export function stationState(s) {
  const f = s.bikes / Math.max(s.cap, 1);
  return f >= FULL_AT ? 'full' : f <= EMPTY_AT ? 'empty' : 'ok';
}

// The plan's moves as arcs, in the order the vans load them, labelled van·trip.
export function planArcs(plan) {
  if (!plan) return [];
  return [...plan.moves]
    .sort((a, b) => a.loaded_by.localeCompare(b.loaded_by) || a.van - b.van)
    .map(m => ({ from: m.from, to: m.to, bikes: m.bikes, van: m.van, label: `${m.van}·${m.trip}`, move: m }));
}

export function clockText(when) {
  return new Date(when).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
}
