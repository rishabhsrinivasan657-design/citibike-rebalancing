// The dark 3D base map: OpenFreeMap vector tiles, extruded buildings, a night sky.
/* global maplibregl, deck */

export const C = {
  full: [255, 176, 64], empty: [79, 184, 255], ok: [178, 194, 232], van: [88, 240, 160], within: [196, 160, 255],
  glass: [170, 195, 240, 38], ink: [234, 240, 250],
};

const L = {
  bg: '#101b30', water: '#060d1a', park: '#14302f', road: '#2b3c5e', main: '#3a4f78', label: '#8fa2c4',
  b: ['#1e2c49', '#2e4370', '#4e6ba6'], near: { b: ['#3d5788', '#5675ad', '#86a3d8'], road: '#4a5f8a', main: '#5d74a3' },
  light: ['#cfe0ff', 0.45], sky: ['#0a1222', '#2a3b60'],
};
const heightColor = c => ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 10], 0, c[0], 80, c[1], 300, c[2]];
// up close the walls and streets lift, so the street isn't a black canyon
const near = (far, close) => ['interpolate', ['linear'], ['zoom'], 17.5, far, 19.5, close];
const width = (a, b) => ['interpolate', ['exponential', 1.6], ['zoom'], 13, a, 18, b];

const style = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: { osm: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': L.bg } },
    { id: 'park', type: 'fill', source: 'osm', 'source-layer': 'park', paint: { 'fill-color': L.park } },
    { id: 'grass', type: 'fill', source: 'osm', 'source-layer': 'landcover', filter: ['in', 'class', 'grass', 'wood'], paint: { 'fill-color': L.park } },
    { id: 'water', type: 'fill', source: 'osm', 'source-layer': 'water', paint: { 'fill-color': L.water } },
    { id: 'road', type: 'line', source: 'osm', 'source-layer': 'transportation', filter: ['in', 'class', 'minor', 'service', 'tertiary'], layout: { 'line-cap': 'round' }, paint: { 'line-color': near(L.road, L.near.road), 'line-width': width(1, 20) } },
    { id: 'main', type: 'line', source: 'osm', 'source-layer': 'transportation', filter: ['in', 'class', 'primary', 'secondary', 'trunk', 'motorway'], layout: { 'line-cap': 'round' }, paint: { 'line-color': near(L.main, L.near.main), 'line-width': width(2, 34) } },
    { id: 'names', type: 'symbol', source: 'osm', 'source-layer': 'transportation_name', minzoom: 14.6, filter: ['!=', 'class', 'ferry'], layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11 }, paint: { 'text-color': L.label, 'text-halo-color': L.bg, 'text-halo-width': 1.2 } },
    { id: 'buildings', type: 'fill-extrusion', source: 'osm', 'source-layer': 'building', filter: ['!=', ['get', 'hide_3d'], true], paint: {
      'fill-extrusion-color': near(heightColor(L.b), heightColor(L.near.b)),
      'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 10],
      'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
      'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 17.5, 0.82, 19.5, 0.55] } },
  ],
};

export const VIEWS = {
  nyc: { center: [-73.965, 40.735], zoom: 12.1, pitch: 50, bearing: 29 },
  midtown: { center: [-73.9825, 40.7545], zoom: 14.7, pitch: 62, bearing: 29 },
  street: { center: [-73.98405, 40.75455], zoom: 17.9, pitch: 73, bearing: 29 },
};

export function makeMap(container) {
  const map = new maplibregl.Map({
    container, style, ...VIEWS.midtown, maxPitch: 80, antialias: true,
    attributionControl: { compact: false, customAttribution: 'Bike counts: Citi Bike · Replay streets: NYC Open Data' },
  });
  map.on('error', e => console.warn('map', e.error && e.error.message));
  map.on('load', () => {
    map.setLight({ anchor: 'map', position: [1.3, 125, 55], color: L.light[0], intensity: L.light[1] });
    map.setSky({ 'sky-color': L.sky[0], 'horizon-color': L.sky[1], 'fog-color': L.sky[1], 'sky-horizon-blend': 0.7, 'horizon-fog-blend': 0.5, 'fog-ground-blend': 0.6 });
  });
  const overlay = new deck.MapboxOverlay({ interleaved: true, layers: [] });
  return { map, overlay };
}

// MapLibre's light intensity is contrast: up close, flatten it so nearby walls aren't black.
let shaded = null;
export function shade(map) {
  const close = map.getZoom() > 18.5;
  if (close === shaded) return;
  shaded = close;
  map.setLight({ anchor: 'map', position: [1.3, 125, 55], color: L.light[0], intensity: close ? 0.12 : L.light[1] });
  map.setPaintProperty('buildings', 'fill-extrusion-vertical-gradient', !close);
}
