// The 3D page: live towers for every Citi Bike station, van plans from the server, and
// replays of the recorded mornings (recorded counts, the planner's vans, simulated riders).
/* global deck */
import { mergeFeed, stationState, planArcs, clockText } from './logic.js';
import { C, VIEWS, makeMap, shade } from './map.js';
import { at, vanAt, bikesAt, activeRides, recentChanges, prepare, replayClock } from './replay.js';
import { BIKE, VAN } from './models.js';

const $ = s => document.querySelector(s);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const GBFS = 'https://gbfs.lyft.com/gbfs/2.3/bkn/en/';
const REFRESH_MS = 30000, RING_MS = 2500, BIKE_M = 2.2;  // a tower rises 2.2 m per bike
const RIDE_COLOR = { in: C.full, out: C.empty, within: C.within };

let stations = new Map(), list = [], feedAt = null, feedErr = '';
let zones = [], plan = null, arcs = [], chosen = null, picked = null, rev = 0, minutes = 60;
let touched = false, view = 'midtown';

// replay state: R is the prepared morning, T the second since 8:00
let mode = 'live', R = null, T = 600, speed = 20, playing = !calm, follow = null, livePlan = null;
const replays = new Map();

const { map, overlay } = makeMap('map');

// --- live counts --------------------------------------------------------------
async function getJSON(url, opts) {
  const r = await fetch(url, opts);
  let body = null;
  try { body = await r.json(); } catch { /* not JSON */ }
  if (!r.ok) throw Error((body && body.detail) || `${r.status} ${r.statusText}`);
  return body;
}

async function pull() {
  if (mode !== 'live') return;
  try {
    const [info, stat] = await Promise.all(['station_information', 'station_status']
      .map(f => getJSON(GBFS + f + '.json', { cache: 'no-store' })));
    stations = mergeFeed(info.data.stations, stat.data.stations, stations, Date.now());
    feedAt = stat.last_updated * 1000;
    feedErr = '';
  } catch (e) {
    feedErr = e.message;
  }
  if (mode !== 'live') return;  // switched to replay while the feed was loading
  list = [...stations.values()];
  rev++;
  note();
  if (picked) { picked = stations.get(picked.id) || null; card(); }
}

function note() {
  if (mode === 'replay') {
    $('#note').textContent = `${shortLabel(R.label)}. Bike counts as recorded at 8:00am. Vans drive the planner's moves along real streets (Lyft doesn't publish where its vans really were).`;
    return;
  }
  if (feedErr && !list.length) $('#note').textContent = `Citi Bike's live feed isn't answering (${feedErr}). Retrying every 30 seconds.`;
  else if (feedErr) $('#note').textContent = `Live counts paused at ${clockText(feedAt)}: the feed isn't answering. Retrying every 30 seconds.`;
  else if (feedAt) $('#note').textContent = `Every station's bikes and free docks, live from Citi Bike (updated ${clockText(feedAt)}). Rings mark bikes taken (blue) or returned (amber) since you opened the page.`;
  else $('#note').textContent = 'Loading live counts…';
  counts();
}

function counts() {
  const n = { full: 0, empty: 0, ok: 0 };
  for (const s of list) n[stationState(s)]++;
  for (const k in n) $('#n-' + k).textContent = n[k].toLocaleString();
}

// --- map layers ---------------------------------------------------------------
function layers() {
  const z = map.getZoom(), now = Date.now(), under = { beforeId: 'buildings' }, replay = mode === 'replay';
  const r = Math.min(30, Math.max(1.5, 11 * 2 ** (15.6 - z)));
  const size = Math.min(11, Math.max(2.4, 2.2 * 2 ** (16.6 - z)));
  const pick = i => { picked = i.object; card(); };
  let pulses = [], riders = [], vans = [];
  if (replay) {
    const life = 1.1 * speed;  // rings last about a second on screen at any speed
    for (const s of list) pulses.push(...recentChanges(s, T, life));
    riders = activeRides(R.rides, T).map(d => ({ ...at(d.path, d.ts, T), k: d.k }));
    vans = R.vans.map(v => vanAt(v, T));
  } else {
    for (const s of list) if (s.changedAt && now - s.changedAt < RING_MS) pulses.push({ p: s.p, f: (now - s.changedAt) / RING_MS, k: s.delta > 0 ? 'in' : 'out' });
  }
  const ring = { in: C.full, out: C.empty, van: C.van };
  const zone = !replay && plan && zones.find(x => x.name === plan.zone);
  const faint = replay && !chosen;
  const trails = (id, data, color, width, len, extra = {}) => new deck.TripsLayer({ id, data, getPath: d => d.path3, getTimestamps: d => d.ts, getColor: color, opacity: 0.9, widthUnits: 'pixels', getWidth: width, capRounded: true, jointRounded: true, trailLength: len, currentTime: T, parameters: { depthWriteEnabled: false }, ...extra, ...under });
  return [
    new deck.ScatterplotLayer({ id: 'zone', data: zone ? [zone] : [], getPosition: d => [d.lon, d.lat], getRadius: d => d.radius_m, stroked: true, filled: true, getFillColor: [...C.van, 10], getLineColor: [...C.van, 120], lineWidthUnits: 'pixels', getLineWidth: 1.5, parameters: { depthWriteEnabled: false }, ...under }),
    trails('strands', replay ? R.rides : [], d => RIDE_COLOR[d.k], 2.2, 170),
    trails('van-trail', replay ? R.vans : [], C.van, 7, 420),
    new deck.ScatterplotLayer({ id: 'pulses', data: pulses, getPosition: d => [...d.p, 3], getRadius: d => 14 + d.f * (d.k === 'van' ? 110 : 46), stroked: true, filled: false, lineWidthUnits: 'pixels', getLineWidth: d => d.k === 'van' ? 4 : 2, getLineColor: d => [...ring[d.k], 230 * (1 - d.f)], parameters: { depthWriteEnabled: false }, ...under }),
    new deck.ColumnLayer({ id: 'bikes', data: list, getPosition: s => s.p, diskResolution: 16, radius: r, getElevation: s => s.bikes * BIKE_M, getFillColor: s => C[stationState(s)], transitions: calm || replay ? {} : { getElevation: 600 }, updateTriggers: { getElevation: rev, getFillColor: rev }, pickable: true, onClick: pick, ...under }),
    new deck.SimpleMeshLayer({ id: 'riders', data: riders, mesh: BIKE, getPosition: d => [...d.p, 0.2], getOrientation: d => [0, d.a, 0], getColor: d => RIDE_COLOR[d.k], sizeScale: size, ...under }),
    new deck.SimpleMeshLayer({ id: 'vans', data: vans, mesh: VAN, getPosition: d => [...d.p, 0.2], getOrientation: d => [0, d.a, 0], getColor: C.van, sizeScale: Math.min(9, Math.max(1.5, size * 0.7)), ...under }),
    new deck.ColumnLayer({ id: 'docks', data: list, getPosition: s => s.p, diskResolution: 16, radius: r * 1.14, getElevation: s => s.cap * BIKE_M, getFillColor: C.glass, material: false, parameters: { depthWriteEnabled: false }, updateTriggers: { getElevation: rev }, pickable: true, onClick: pick }),
    new deck.ArcLayer({ id: 'arcs', data: arcs, getSourcePosition: a => [...a.from, 4], getTargetPosition: a => [...a.to, 4], getSourceColor: a => [...C.van, faint ? 70 : chosen && chosen !== a ? 90 : 255], getTargetColor: a => [...C.ink, faint ? 50 : chosen && chosen !== a ? 70 : 230], getWidth: a => 2 + a.bikes / 2, widthUnits: 'pixels', getHeight: 0.5, updateTriggers: { getSourceColor: [chosen, mode], getTargetColor: [chosen, mode] }, pickable: true, onClick: i => choose(i.object) }),
    new deck.TextLayer({ id: 'labels', data: replay ? arcs.filter(a => a === chosen) : arcs, getPosition: a => [(a.from[0] + a.to[0]) / 2, (a.from[1] + a.to[1]) / 2, 60], getText: a => a.label, characterSet: 'auto', getSize: 13, getColor: [6, 40, 26], background: true, getBackgroundColor: C.van, backgroundPadding: [4, 2], fontWeight: 700, billboard: true }),
  ];
}

// --- station card -------------------------------------------------------------
function card() {
  const el = $('#station'), s = picked;
  el.hidden = !s;
  if (!s) return;
  let pts, span, caption;
  if (mode === 'replay') {
    pts = [[0, s.b0]];
    for (const [t, b] of s.log) { if (t > T) break; pts.push([t, pts.at(-1)[1]], [t, b]); }
    pts.push([T, s.bikes]);
    span = R.end;
    caption = 'Bikes since 8:00 (simulated rides on recorded starting counts). Top line: every dock full.';
  } else {
    const t0 = s.hist[0][0];
    span = Math.max(60e3, Date.now() - t0);
    pts = [...s.hist, [Date.now(), s.bikes]].map(([t, b]) => [t - t0, b]);
    caption = 'Bikes since you opened the page. Top line: every dock full.';
  }
  const xy = pts.map(([t, b]) => (t / span * 200).toFixed(1) + ',' + (50 - b / s.cap * 50).toFixed(1)).join(' ');
  const inPlan = plan && plan.stations.find(x => x.id === s.id);
  el.innerHTML = '<button id="close" aria-label="Close">×</button><h2></h2><p class="now"></p><p class="plan" hidden></p><svg viewBox="0 0 200 50" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0H200M0 50H200" stroke="var(--line)" vector-effect="non-scaling-stroke"/><polyline fill="none" stroke="var(--ink)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg><p class="cap"></p>';
  el.querySelector('h2').textContent = s.name;
  el.querySelector('.now').textContent = `${plural(s.bikes, 'bike')}, ${plural(s.cap - s.bikes, 'free dock')}`;
  if (inPlan) { const p = el.querySelector('.plan'); p.hidden = false; p.textContent = `Plan: ${inPlan.status}. Expected ${Math.round(inPlan.expected_out)} out, ${Math.round(inPlan.expected_in)} in.`; }
  el.querySelector('polyline').setAttribute('points', xy);
  el.querySelector('.cap').textContent = caption;
  $('#close').onclick = () => { picked = null; card(); };
}

// --- planning -----------------------------------------------------------------
async function loadZones() {
  try {
    zones = await getJSON('api/zones');
    $('#zone').innerHTML = '';
    for (const z of zones) $('#zone').add(new Option(z.name, z.name, false, z.name === 'midtown'));
  } catch (e) {
    showError(`The planner isn't reachable right now (${e.message}).`);
    $('#plan').disabled = true;
  }
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
function showError(text) { const el = $('#plan-err'); el.hidden = !text; el.textContent = text || ''; }

async function makePlan(e) {
  e.preventDefault();
  const body = { zone: $('#zone').value, vans: +$('#vans').value, minutes, use_model: $('#model').checked };
  const z = zones.find(x => x.name === body.zone);
  if (z) fly({ center: [z.lon, z.lat], zoom: 14.4, pitch: 58 });
  $('#plan').disabled = true; $('#plan').textContent = 'Planning…'; showError('');
  try {
    const made = await getJSON('api/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    livePlan = { plan: made, minutes };
    if (mode === 'live') { plan = made; arcs = planArcs(plan); chosen = null; showPlan(minutes); }
  } catch (err) {
    showError(err.message);
  } finally {
    $('#plan').disabled = false; $('#plan').textContent = 'Plan';
  }
}

function showPlan(horizon) {
  $('#result').hidden = !plan;
  $('#n-moves').textContent = arcs.length || '';
  if (!plan) return;
  const s = plan.score;
  $('#when').textContent = mode === 'replay'
    ? `Planned at 8:00am on the recorded counts, for the hour ahead. Expected riders: ${plan.demand_source.split('; ').slice(1).join('; ').replace(/^expected riders /, '').replace(/the Step \d+ model/, 'the prediction model') || 'as recorded'}.`
    : `${plan.zone[0].toUpperCase() + plan.zone.slice(1)}, next ${horizon} minutes from ${clockText(plan.planned_for)}` +
      (plan.counts_at ? `, on counts from ${clockText(plan.counts_at)}` : '') + `. Expected riders: ${plan.demand_source}.`;
  $('#s-before').textContent = Math.round(s.riders_affected_no_moves);
  $('#s-after').textContent = Math.round(s.riders_affected_with_plan);
  $('#s-bikes').textContent = s.bikes_moved;
  $('#s-trips').textContent = s.trips;
  const ol = $('#moves'); ol.innerHTML = '';
  if (!arcs.length) ol.innerHTML = '<li class="fine">No moves needed: no station is expected to run out in this window.</li>';
  for (const a of arcs) {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('aria-pressed', 'false');
    b.innerHTML = '<span class="tag"></span><span class="what"></span><span class="t"></span>';
    b.querySelector('.tag').textContent = a.label;
    b.querySelector('.what').textContent = `${plural(a.bikes, 'bike')}: ${a.move.from_name} → ${a.move.to_name}`;
    b.querySelector('.t').textContent = `${a.move.loaded_by}–${a.move.delivered_by}`;
    b.onclick = () => choose(chosen === a ? null : a);
    a.button = b;
    const li = document.createElement('li'); li.append(b); ol.append(li);
  }
}

function choose(a) {
  chosen = a;
  for (const x of arcs) x.button.setAttribute('aria-pressed', x === a);
  if (a) {
    if (view === 'bike' || view === 'van') setView('midtown', false);
    fly({ center: [(a.from[0] + a.to[0]) / 2, (a.from[1] + a.to[1]) / 2], zoom: 15.6, pitch: 60 });
    a.button.scrollIntoView({ block: 'nearest' });
  }
}

// --- replay -------------------------------------------------------------------
async function loadReplays() {
  try {
    const found = await getJSON('api/replay');
    if (!found.length) return;
    for (const m of found) $('#morning').add(new Option(shortLabel(m.label), m.morning));
    $('#morning').selectedIndex = found.length - 1;  // the latest morning
    $('#modes').hidden = false;
  } catch { /* no replays: Live now only */ }
}

// "recorded at Tue Nov 17, 08:00 New York time" -> "Tue Nov 17"
const shortLabel = label => (label.match(/at (\w+ \w+ \d+)/) || [, label])[1];

function modeError(text) { const el = $('#mode-err'); el.hidden = !text; el.textContent = text || ''; }

async function setMode(next) {
  modeError('');
  if (next === 'replay') {
    const name = $('#morning').value;
    let d = replays.get(name);
    if (!d) {
      $('#note').textContent = 'Loading the replay…';
      try { d = prepare(await getJSON('api/replay/' + encodeURIComponent(name))); }
      catch { modeError("The replay couldn't be loaded. Showing live counts."); note(); return; }
      replays.set(name, d);
    }
    R = d;
    list = R.stations.map(s => ({ ...s, name: s.n, bikes: s.b0 }));
    plan = R.plan; arcs = planArcs(plan); chosen = null;
    T = Math.min(T, R.end); follow = null;
  } else {
    if (view === 'bike' || view === 'van') setView('midtown');
    list = [...stations.values()];
    plan = livePlan && livePlan.plan; arcs = planArcs(plan); chosen = null;
  }
  mode = next;
  picked = null; card();
  document.body.classList.toggle('replay', mode === 'replay');
  for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', b.dataset.mode === mode);
  $('#title').textContent = mode === 'replay' ? 'Midtown, 8 to 9am' : 'Citi Bike, right now';
  showPlan(mode === 'replay' ? 60 : livePlan ? livePlan.minutes : minutes);
  rev++;
  note();
  if (mode === 'replay') { setPlaying(!calm); setView('midtown'); }
  else pull();
}

function setPlaying(on) { playing = on; $('#play').textContent = on ? 'Pause' : 'Play'; }
function setSpeed(x) {
  speed = x;
  for (const b of document.querySelectorAll('[data-x]')) b.setAttribute('aria-pressed', +b.dataset.x === x);
}

// Ride along / Follow van: keep the camera behind the rider or van.
function chase(dt) {
  if (mode !== 'replay' || (view !== 'bike' && view !== 'van')) return;
  if (view === 'bike' && (!follow || follow.t1 < T || follow.t0 > T)) {
    follow = R.rides.filter(r => r.k === 'within' && r.t0 <= T && r.t1 > T).sort((a, b) => b.t1 - a.t1)[0];
    if (!follow) return;
  }
  if (view === 'van') follow = follow || R.vans[0];
  const q = view === 'van' ? vanAt(follow, T) : at(follow.path, follow.ts, T), want = 90 - q.a, b = map.getBearing();
  const turn = ((want - b + 540) % 360) - 180, ease = 1 - Math.exp(-dt * 2.2), c = map.getCenter();
  const jump = Math.hypot(c.lng - q.p[0], c.lat - q.p[1]) > 0.004;
  const e2 = jump || (view === 'bike' && map.getZoom() < 18) ? 1 : 1 - Math.exp(-dt * 6);
  const zoom = view === 'van' ? 19.3 : 20.6, pitch = view === 'van' ? 66 : 73;
  map.jumpTo({ center: [c.lng + (q.p[0] - c.lng) * e2, c.lat + (q.p[1] - c.lat) * e2], bearing: b + turn * ease, zoom: map.getZoom() + (zoom - map.getZoom()) * ease, pitch: map.getPitch() + (pitch - map.getPitch()) * ease });
}

function tickReplay(dt) {
  if (playing) { T += dt * speed; if (T >= R.end) { T = 0; if (view !== 'van') follow = null; } }
  if (document.activeElement !== $('#scrub') || playing) $('#scrub').value = Math.round(T);
  let changed = false;
  for (const s of list) { const b = bikesAt(s, T)[0]; if (b !== s.bikes) { s.bikes = b; changed = true; } }
  if (changed) rev++;
}

let hudAt = 0;
function hud(now) {
  if (now - hudAt < 200) return;
  hudAt = now;
  if (mode === 'replay') {
    const n = { in: 0, out: 0, within: 0 };
    for (const r of activeRides(R.rides, T)) n[r.k]++;
    for (const k in n) $('#n-' + k).textContent = n[k];
    $('#n-vans').textContent = R.vans.length;
    counts();
    if (picked) card();
  }
  // for the browser smoke test (tests/smoke/page_smoke.py): what is drawn right now
  const d = document.body.dataset;
  d.towers = list.length;
  d.arcs = arcs.length;
  d.riders = mode === 'replay' ? activeRides(R.rides, T).length : 0;
}

// --- views and loop -----------------------------------------------------------
function fly(to) { touched = true; map.flyTo({ ...to, duration: calm ? 0 : 1800 }); }
function setView(v, move = true) {
  view = v; follow = null;
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', b.dataset.view === v);
  if (v === 'bike' || v === 'van') setSpeed(4);
  else if (move) { map.flyTo({ ...VIEWS[v], duration: calm ? 0 : 2200 }); if (mode === 'replay') setSpeed(v === 'street' ? 4 : 20); }
  touched = false;
}

let last = 0, clockShown = '';
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (mode === 'replay') tickReplay(dt);
  const c = mode === 'replay' ? replayClock(R.counts_at, T) : clockText(new Date());
  if (c !== clockShown) { clockShown = c; $('#clock').textContent = c; }
  if (!touched && !calm && VIEWS[view] && !map.isMoving()) map.setBearing(map.getBearing() + dt * 0.9);
  shade(map);
  chase(dt);
  hud(now);
  overlay.setProps({ layers: layers() });
  document.body.dataset.ready = '1';
  requestAnimationFrame(frame);
}

$('#plan-form').onsubmit = makePlan;
$('#vans').oninput = e => { $('#vans-out').textContent = e.target.value; };
for (const b of document.querySelectorAll('[data-min]')) b.onclick = () => {
  minutes = +b.dataset.min;
  for (const x of document.querySelectorAll('[data-min]')) x.setAttribute('aria-pressed', x === b);
};
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => setView(b.dataset.view);
for (const b of document.querySelectorAll('[data-mode]')) b.onclick = () => { if (b.dataset.mode !== mode) setMode(b.dataset.mode); };
for (const b of document.querySelectorAll('[data-x]')) b.onclick = () => setSpeed(+b.dataset.x);
$('#morning').onchange = () => { if (mode === 'replay') setMode('replay'); };
$('#play').onclick = () => setPlaying(!playing);
$('#scrub').oninput = e => { T = +e.target.value; };
addEventListener('keydown', e => {
  if (mode === 'replay' && e.code === 'Space' && e.target === document.body) { e.preventDefault(); setPlaying(!playing); }
});
for (const ev of ['dragstart', 'wheel', 'pitchstart', 'rotatestart']) map.on(ev, e => {
  if (!e.originalEvent) return;
  touched = true;
  if (view === 'bike' || view === 'van') { view = ''; follow = null; for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', false); }
});
if (matchMedia('(max-width: 760px)').matches) $('#planner').open = false;

map.once('load', () => {
  map.addControl(overlay);
  last = performance.now();
  requestAnimationFrame(frame);
  $('#msg').style.opacity = 0;
  setTimeout(() => { $('#msg').hidden = true; }, calm ? 0 : 800);
});
loadZones();
loadReplays();
pull();
setInterval(pull, REFRESH_MS);
