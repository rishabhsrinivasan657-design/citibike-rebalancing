// The 3D page: live towers for every Citi Bike station, and van plans from the server.
/* global deck */
import { mergeFeed, stationState, planArcs, clockText } from './logic.js';
import { C, VIEWS, makeMap, shade } from './map.js';

const $ = s => document.querySelector(s);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const GBFS = 'https://gbfs.lyft.com/gbfs/2.3/bkn/en/';
const REFRESH_MS = 30000, RING_MS = 2500, BIKE_M = 2.2;  // a tower rises 2.2 m per bike

let stations = new Map(), list = [], feedAt = null, feedErr = '';
let zones = [], plan = null, arcs = [], chosen = null, picked = null, rev = 0, minutes = 60;
let touched = false;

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
  try {
    const [info, stat] = await Promise.all(['station_information', 'station_status']
      .map(f => getJSON(GBFS + f + '.json', { cache: 'no-store' })));
    stations = mergeFeed(info.data.stations, stat.data.stations, stations, Date.now());
    list = [...stations.values()];
    feedAt = stat.last_updated * 1000;
    feedErr = '';
  } catch (e) {
    feedErr = e.message;
  }
  rev++;
  note();
  if (picked) { picked = stations.get(picked.id) || null; card(); }
}

function note() {
  if (feedErr && !list.length) $('#note').textContent = `Citi Bike's live feed isn't answering (${feedErr}). Retrying every 30 seconds.`;
  else if (feedErr) $('#note').textContent = `Live counts paused at ${clockText(feedAt)}: the feed isn't answering. Retrying every 30 seconds.`;
  else $('#note').textContent = `Every station's bikes and free docks, live from Citi Bike (updated ${clockText(feedAt)}). Rings mark bikes taken (blue) or returned (amber) since you opened the page.`;
  const n = { full: 0, empty: 0, ok: 0 };
  for (const s of list) n[stationState(s)]++;
  for (const k in n) $('#n-' + k).textContent = n[k].toLocaleString();
}

// --- map layers ---------------------------------------------------------------
function layers() {
  const z = map.getZoom(), now = Date.now(), under = { beforeId: 'buildings' };
  const r = Math.min(30, Math.max(1.5, 11 * 2 ** (15.6 - z)));
  const pulses = [];
  for (const s of list) if (s.changedAt && now - s.changedAt < RING_MS) pulses.push({ p: s.p, f: (now - s.changedAt) / RING_MS, up: s.delta > 0 });
  const zone = plan && zones.find(x => x.name === plan.zone);
  const pick = i => { picked = i.object; card(); };
  return [
    new deck.ScatterplotLayer({ id: 'zone', data: zone ? [zone] : [], getPosition: d => [d.lon, d.lat], getRadius: d => d.radius_m, stroked: true, filled: true, getFillColor: [...C.van, 10], getLineColor: [...C.van, 120], lineWidthUnits: 'pixels', getLineWidth: 1.5, parameters: { depthWriteEnabled: false }, ...under }),
    new deck.ScatterplotLayer({ id: 'pulses', data: pulses, getPosition: d => [...d.p, 3], getRadius: d => 14 + d.f * 46, stroked: true, filled: false, lineWidthUnits: 'pixels', getLineWidth: 2, getLineColor: d => [...(d.up ? C.full : C.empty), 230 * (1 - d.f)], parameters: { depthWriteEnabled: false }, ...under }),
    new deck.ColumnLayer({ id: 'bikes', data: list, getPosition: s => s.p, diskResolution: 16, radius: r, getElevation: s => s.bikes * BIKE_M, getFillColor: s => C[stationState(s)], transitions: calm ? {} : { getElevation: 600 }, updateTriggers: { getElevation: rev, getFillColor: rev }, pickable: true, onClick: pick, ...under }),
    new deck.ColumnLayer({ id: 'docks', data: list, getPosition: s => s.p, diskResolution: 16, radius: r * 1.14, getElevation: s => s.cap * BIKE_M, getFillColor: C.glass, material: false, parameters: { depthWriteEnabled: false }, updateTriggers: { getElevation: rev }, pickable: true, onClick: pick }),
    new deck.ArcLayer({ id: 'arcs', data: arcs, getSourcePosition: a => [...a.from, 4], getTargetPosition: a => [...a.to, 4], getSourceColor: a => [...C.van, chosen && chosen !== a ? 90 : 255], getTargetColor: a => [...C.ink, chosen && chosen !== a ? 70 : 230], getWidth: a => 2 + a.bikes / 2, widthUnits: 'pixels', getHeight: 0.5, updateTriggers: { getSourceColor: chosen, getTargetColor: chosen }, pickable: true, onClick: i => choose(i.object) }),
    new deck.TextLayer({ id: 'labels', data: arcs, getPosition: a => [(a.from[0] + a.to[0]) / 2, (a.from[1] + a.to[1]) / 2, 60], getText: a => a.label, characterSet: 'auto', getSize: 13, getColor: [6, 40, 26], background: true, getBackgroundColor: C.van, backgroundPadding: [4, 2], fontWeight: 700, billboard: true }),
  ];
}

// --- station card -------------------------------------------------------------
function card() {
  const el = $('#station'), s = picked;
  el.hidden = !s;
  if (!s) return;
  const t0 = s.hist[0][0], span = Math.max(60e3, Date.now() - t0);
  const xy = [...s.hist, [Date.now(), s.bikes]].map(([t, b]) => ((t - t0) / span * 200).toFixed(1) + ',' + (50 - b / s.cap * 50).toFixed(1)).join(' ');
  const inPlan = plan && plan.stations.find(x => x.id === s.id);
  el.innerHTML = '<button id="close" aria-label="Close">×</button><h2></h2><p class="now"></p><p class="plan" hidden></p><svg viewBox="0 0 200 50" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0H200M0 50H200" stroke="var(--line)" vector-effect="non-scaling-stroke"/><polyline fill="none" stroke="var(--ink)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg><p>Bikes since you opened the page. Top line: every dock full.</p>';
  el.querySelector('h2').textContent = s.name;
  el.querySelector('.now').textContent = `${plural(s.bikes, 'bike')}, ${plural(s.docks, 'free dock')}`;
  if (inPlan) { const p = el.querySelector('.plan'); p.hidden = false; p.textContent = `Plan: ${inPlan.status}. Expected ${Math.round(inPlan.expected_out)} out, ${Math.round(inPlan.expected_in)} in.`; }
  el.querySelector('polyline').setAttribute('points', xy);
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
    plan = await getJSON('api/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    arcs = planArcs(plan); chosen = null;
    showPlan();
  } catch (err) {
    showError(err.message);
  } finally {
    $('#plan').disabled = false; $('#plan').textContent = 'Plan';
  }
}

function showPlan() {
  const s = plan.score;
  $('#result').hidden = false;
  $('#when').textContent = `${plan.zone[0].toUpperCase() + plan.zone.slice(1)}, next ${minutes} minutes from ${clockText(plan.planned_for)}` +
    (plan.counts_at ? `, on counts from ${clockText(plan.counts_at)}` : '') + `. Expected riders: ${plan.demand_source}.`;
  $('#s-before').textContent = Math.round(s.riders_affected_no_moves);
  $('#s-after').textContent = Math.round(s.riders_affected_with_plan);
  $('#s-bikes').textContent = s.bikes_moved;
  $('#s-trips').textContent = s.trips;
  $('#n-moves').textContent = arcs.length;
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
    fly({ center: [(a.from[0] + a.to[0]) / 2, (a.from[1] + a.to[1]) / 2], zoom: 15.6, pitch: 60 });
    a.button.scrollIntoView({ block: 'nearest' });
  }
}

// --- views and loop -----------------------------------------------------------
function fly(to) { touched = true; map.flyTo({ ...to, duration: calm ? 0 : 1800 }); }
function setView(v) {
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', b.dataset.view === v);
  map.flyTo({ ...VIEWS[v], duration: calm ? 0 : 2200 });
  touched = false;
}

let last = 0, clockShown = '';
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  const c = clockText(new Date());
  if (c !== clockShown) { clockShown = c; $('#clock').textContent = c; }
  if (!touched && !calm && !map.isMoving()) map.setBearing(map.getBearing() + dt * 0.9);
  shade(map);
  overlay.setProps({ layers: layers() });
  requestAnimationFrame(frame);
}

$('#plan-form').onsubmit = makePlan;
$('#vans').oninput = e => { $('#vans-out').textContent = e.target.value; };
for (const b of document.querySelectorAll('[data-min]')) b.onclick = () => {
  minutes = +b.dataset.min;
  for (const x of document.querySelectorAll('[data-min]')) x.setAttribute('aria-pressed', x === b);
};
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => setView(b.dataset.view);
for (const ev of ['dragstart', 'wheel', 'pitchstart', 'rotatestart']) map.on(ev, e => { if (e.originalEvent) touched = true; });
if (matchMedia('(max-width: 760px)').matches) $('#planner').open = false;

map.once('load', () => {
  map.addControl(overlay);
  last = performance.now();
  requestAnimationFrame(frame);
  $('#msg').style.opacity = 0;
  setTimeout(() => { $('#msg').hidden = true; }, calm ? 0 : 800);
});
loadZones();
pull();
setInterval(pull, REFRESH_MS);
