import * as maplibregl from 'maplibre-gl';
// The worker is a separate module MapLibre locates relative to its bundle; Vite
// doesn't emit it on its own, so hand MapLibre an explicit, hashed asset URL.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import '@fontsource/roboto/latin-400.css'; // self-hosted, no CDN
import '@fontsource/roboto/latin-500.css'; // self-hosted, no CDN
import '@fontsource/roboto/latin-700.css'; // self-hosted, no CDN
import '@fontsource/roboto/cyrillic-400.css'; // self-hosted, no CDN
import '@fontsource/roboto/cyrillic-500.css'; // self-hosted, no CDN
import '@fontsource/roboto/cyrillic-700.css'; // self-hosted, no CDN
import { createTimeControl, DEFAULT_SPEED, PLAY_SPEEDS, loadPlaySettings, type PlaySettings, type TimeControl, type TimeState } from './ui/timeControl';
import { UnitAnimator, type AnimParams } from './unitAnim';
import { densify, densifyLine } from './geodesic';
import { createLayerControl, type LayerControl } from './ui/layerControl';
import { createSearch } from './ui/search';
import { fmtCoords, parseCoords, type LatLon } from './coords';
import { createSidebar } from './ui/sidebar';
import { createModal } from './ui/modal';
import { BasemapControl, DEFAULT_BASEMAP, basemapById, transformLabels } from './basemaps';
import { DataStore, dayToIso, isoToDay, type GeoRow } from './data';
import { fmtDate, fmtRange } from './dates';
import { OverlayLayers, TOGGLES, type ToggleId } from './mapLayers';
import { applyTheme, currentTheme, initialTheme, isDarkTheme, nextTheme, syncThemeButton } from './theme';
import { findEmbeds, renderEmbedBlock } from './embeds';
import { createContextMenu } from './contextMenu';
import type { PlayRenderer } from './playRender';
import { FrontAnimator, frontLines, smoothGeometry, type NamedLine } from './frontline';
import { CompassControl } from './compass';
import { OptionsControl } from './optionsControl';
import { ToolsControl, isActive as toolsActive } from './tools';
import { ScreenshotControl } from './screenshot';
import { Recorder } from './record';

maplibregl.setWorkerUrl(maplibreWorkerUrl);

// theme first, before anything is created/painted
applyTheme(initialTheme());

/** Toggles that are off by default and only on when explicitly listed in the URL (`on=`). */
const OPT_IN = ['unit-labels', 'frontline-smooth', 'terrain', 'terrain-true', 'ref-hillshade', 'ref-rivers', 'ref-rail', 'ref-oblasts', 'fort-ditches', 'fort-teeth', 'fort-wire'];

// ---------- URL state -------------------------------------------------------
interface UrlState { time?: TimeState; view?: [number, number, number]; off?: string[]; bm?: string }

function readHash(): UrlState {
  const p = new URLSearchParams(location.hash.slice(1));
  const s: UrlState = {};
  const play = p.get('play')?.split(',');
  if (play?.length === 2 && play[0] && play[1] && play[0] <= play[1]) {
    // restoring from the URL always starts paused
    const spd = Number(p.get('spd'));
    s.time = {
      mode: 'play', from: play[0], to: play[1], date: p.get('d') || play[0], playing: false,
      speed: PLAY_SPEEDS.includes(spd) ? spd : DEFAULT_SPEED, loop: p.get('loop') === '1',
    };
  } else if (p.get('from') && p.get('to')) s.time = { mode: 'range', from: p.get('from')!, to: p.get('to')! };
  else if (p.get('d')) s.time = { mode: 'day', date: p.get('d')! };
  const v = p.get('map')?.split('/').map(Number);
  if (v?.length === 3 && v.every(Number.isFinite)) s.view = v as [number, number, number];
  if (p.has('off')) {
    s.off = p.get('off')!.split(',').filter(Boolean); // 'off=' (empty) = all layers on
    // opt-in toggles are listed in `on=` (older links predate them and must keep them off; `lbl=1` = legacy)
    const on = new Set((p.get('on') ?? '').split(',').filter(Boolean));
    if (p.get('lbl') === '1') on.add('unit-labels');
    for (const id of OPT_IN) if (!on.has(id) && !s.off.includes(id)) s.off.push(id);
  } else if (p.has('on')) {
    // hand-written link with only `on=`: default layers plus the listed opt-ins
    const on = new Set(p.get('on')!.split(',').filter(Boolean));
    s.off = TOGGLES.filter((t) => !t.checked && !on.has(t.id)).map((t) => t.id);
  }
  if (p.get('bm') && basemapById(p.get('bm')!).id === p.get('bm')) s.bm = p.get('bm')!; // unknown ids (e.g. a removed basemap) fall back to the theme default
  return s;
}

function writeHash(time: TimeState, map: maplibregl.Map, off: string[], bm: string) {
  const p = new URLSearchParams();
  if (time.mode === 'day') p.set('d', time.date);
  else if (time.mode === 'range') { p.set('from', time.from); p.set('to', time.to); }
  else {
    p.set('play', `${time.from},${time.to}`);
    p.set('d', time.date);
    if (time.speed !== DEFAULT_SPEED) p.set('spd', String(time.speed));
    if (time.loop) p.set('loop', '1');
  }
  const c = map.getCenter();
  p.set('map', `${map.getZoom().toFixed(2)}/${c.lat.toFixed(4)}/${c.lng.toFixed(4)}`);
  p.set('off', off.filter((id) => !OPT_IN.includes(id)).join(',')); // always written, so 'everything on' survives reloads
  // the true-scale switch only means something while 3D is on
  const on = OPT_IN.filter((id) => !off.includes(id) && !(id === 'terrain-true' && off.includes('terrain')));
  if (on.length) p.set('on', on.join(','));
  if (bm !== DEFAULT_BASEMAP) p.set('bm', bm);
  history.replaceState(null, '', '#' + p.toString().replaceAll('%2F', '/').replaceAll('%2C', ','));
}

// ---------- helpers ----------------------------------------------------------
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** Escape, then turn bare http(s) URLs into links. Input is untrusted map text. */
const richText = (s: string) =>
  esc(s).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u.length > 48 ? u.slice(0, 45) + '…' : u}</a>`)
    .replace(/\n/g, '<br>');

// ---------- app --------------------------------------------------------------
const url = readHash();
let basemapId = url.bm ?? DEFAULT_BASEMAP; // standard OpenStreetMap in both themes
const map = new maplibregl.Map({
  container: 'map',
  style: basemapById(basemapId).style,
  transformStyle: transformLabels, // larger basemap place names (see basemaps.ts)
  center: url.view ? [url.view[2], url.view[1]] : [36.5, 48.3],
  zoom: url.view?.[0] ?? 6,
  maxPitch: 85, // deep tilt for the 3D terrain view (default 60)
  attributionControl: false,
});
/** Satellite basemaps: bright red front line, light oblast borders on a dark band. */
const isImagery = (id: string) => id === 'esri' || id === 'esri-labels';
const basemapCtrl = new BasemapControl(basemapId, (b) => { basemapId = b.id; layers.setImagery(isImagery(b.id)); persist(); });
map.addControl(basemapCtrl, 'top-right');
const tools = new ToolsControl(); // measure, arrows, … (top-right order: basemap, tools, zoom)
map.addControl(tools, 'top-right');
map.addControl(new ScreenshotControl({
  getTime: () => time,
  isOff: (id) => off.has(id),
  generated: () => store.manifest?.generated,
  basemapLabel: () => basemapById(basemapId).label,
  pause: () => timeCtl?.pause(),
}), 'top-right');

// Right-click on an empty map spot: reset view & friends
createContextMenu(map, {
  featureLayers: ['units', 'geos', 'sel-pts'],
  enabled: () => !tools.isActive(),
  // right-click on a unit symbol: track actions (moved here from the details panel)
  featureItems: (f) => {
    if (f.layer.id !== 'units') return null;
    const uid = f.properties.uid as number;
    const segs = store.unitSegments(uid).filter((x) => !x[4]);
    const name = String(f.properties.name ?? 'Unit');
    const tracked = showTrack && selectedUid === uid;
    const items: { label: string; hint?: string; action: () => void }[] = [
      { label: 'Details…', hint: name.length > 28 ? name.slice(0, 27) + '…' : name, action: () => selectUnit(uid) },
    ];
    if (segs.length > 1) {
      items.push(
        { label: tracked ? 'Hide track' : 'Show track', action: () => trackUnit(uid, !tracked) },
        { label: 'Zoom to track', action: () => { trackUnit(uid, true); zoomToTrack(uid); } },
      );
    }
    return items;
  },
  items: (e) => {
    const { lng, lat } = e.lngLat;
    const coords = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    const items: { label: string; hint?: string; action: () => void }[] = [];
    // a unit track is shown: offer to zoom to / hide it (only one unit track at a time)
    const tracked = showTrack && selectedUid !== null ? selectedUid : null;
    const rangeTracks = time.mode === 'range' && !off.has('tracks');
    if (tracked !== null) {
      const name = unitTitle(tracked);
      const short = name.length > 26 ? name.slice(0, 25) + '…' : name;
      items.push(
        { label: 'Zoom to track', hint: short, action: () => zoomToTrack(tracked) },
        { label: 'Hide track', hint: short, action: () => trackUnit(tracked, false) },
      );
    }
    if (rangeTracks && tracked !== null) {
      items.push({ label: 'Hide all tracks', hint: 'unit + movement tracks', action: () => { trackUnit(tracked, false); setToggle('tracks', false); layerCtl?.setLayers(TOGGLES.map((t) => ({ id: t.id, label: t.label, checked: !off.has(t.id) }))); } });
    }
    items.push(
      { label: 'Reset view', action: () => map.flyTo({ center: [36.5, 48.3], zoom: 6, bearing: 0, pitch: off.has('terrain') ? 0 : 55 }) },
      { label: 'Center map here', action: () => map.easeTo({ center: e.lngLat }) },
      { label: 'Copy coordinates', hint: coords, action: () => void navigator.clipboard?.writeText(coords) },
      {
        // pin at the clicked point, in a new tab
        label: 'Open in Google Maps', hint: '↗',
        action: () => void window.open(`https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`, '_blank', 'noopener'),
      },
      { label: compass.isShown() ? 'Hide compass' : 'Show compass', action: () => compass.toggle() },
    );
    return items;
  },
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), 'top-right');
const compass = new CompassControl(); // compass rose with degrees, docked top-left (toggle below the zoom buttons)
map.addControl(compass, 'top-right');

/** Jump to coordinates and mark the spot (pin stays until clicked or the next jump). */
let coordMarker: maplibregl.Marker | null = null;
function goToCoords(c: LatLon) {
  coordMarker?.remove();
  const el = document.createElement('div'); // not a <button>: the global button hover style would paint a box
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.className = 'coord-pin';
  el.title = `${fmtCoords(c)} (click to remove)`;
  el.setAttribute('aria-label', `Marked position ${fmtCoords(c)}, click to remove`);
  el.innerHTML = '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7z" fill="#d32f2f" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="9" r="2.6" fill="#fff"/></svg>';
  el.onclick = (e) => { e.stopPropagation(); coordMarker?.remove(); coordMarker = null; };
  el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); } };
  coordMarker = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([c.lon, c.lat]).addTo(map);
  map.flyTo({ center: [c.lon, c.lat], zoom: Math.max(map.getZoom(), 11) });
}

/** Turn a layer or display option on/off (layer panel + option buttons share this). */
function setToggle(id: string, checked: boolean) {
  if (checked) off.delete(id); else off.add(id);
  layers.toggle(id as ToggleId, checked);
  if (id === 'frontline-smooth') { lastAreaSet = -2; void requestRender(); }
  if (id === 'terrain') {
    if (checked) { if (map.getPitch() < 20) map.easeTo({ pitch: 55 }); }
    else map.easeTo({ pitch: 0 });
  }
  if (id === 'frontline' || id.startsWith('units-')) updatePlayRender(null);
  persist();
}
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: 'Data: Project Owl / UA Control Map · Boundaries: geoBoundaries (ODbL)' }), 'bottom-right');
// MapLibre opens compact attribution on start; collapse it once the style is up (a basemap
// switch leaves it alone, and the (i) button still toggles it)
const collapseAttribution = () =>
  map.getContainer().querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
map.once('load', collapseAttribution);

const layers = new OverlayLayers(map);
layers.setTheme(isDarkTheme());
layers.setImagery(isImagery(basemapId));
const store = new DataStore();
store.onUkraine = (g) => layers.setUkraine(g);
const off = new Set<string>(url.off ?? TOGGLES.filter((t) => !t.checked).map((t) => t.id));
// display options (not data layers) as toggle buttons, below the compass toggle
// (added after `off` exists: the control reads the initial state in onAdd)
map.addControl(new OptionsControl((id) => !off.has(id), (id, on) => setToggle(id, on)), 'top-right');

const bottom = document.createElement('div');
bottom.className = 'overlay bottom';
document.body.appendChild(bottom);
// the time bar is docked to the bottom edge; keep map corner controls (scale, credits) above it
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--tb-h', `${bottom.offsetHeight}px`);
}).observe(bottom);
const sidebar = createSidebar(() => clearSelection(), () => {
  const t = nextTheme(currentTheme()); // light <-> dark
  applyTheme(t, true);
  layers.setTheme(isDarkTheme(t));
  // keep the basemap in step, but only between the OSM light/dark pair
  if (['light', 'dark'].includes(basemapId) && basemapId !== t) basemapCtrl.select(t);
});
syncThemeButton();
const status = sidebar.statusEl;
status.textContent = 'Loading data…';

let time: TimeState = { mode: 'day', date: dayToIso(Math.floor(Date.now() / 864e5)) };
/** The day the sidebar/track refer to: the day itself, the playhead, or the end of a range. */
const shownIso = (t: TimeState) => (t.mode === 'range' ? t.to : t.date);
const persist = () => writeHash(time, map, [...off], basemapId);
map.on('moveend', persist);

// territory-change worker
const worker = new Worker(new URL('./diffWorker.ts', import.meta.url), { type: 'module' });
// surface worker load/runtime failures instead of silently painting nothing
worker.onerror = (ev) => console.error('territory diff worker failed:', ev.message || ev);
let diffSeq = 0;
worker.onmessage = (e: MessageEvent<{ id: number; fc?: GeoJSON.FeatureCollection; error?: string }>) => {
  if (e.data.id !== diffSeq) return;
  if (e.data.fc) layers.set('changes', e.data.fc);
  else console.warn('territory diff failed', e.data.error);
};

// ---------- selected unit track ----------------------------------------------
let selectedUid: number | null = null;
/** Selected geolocation (shown in Details like a unit; only one of the two is selected at a time). */
interface SelGeo { side: 'ru' | 'ua'; day: number; lon: number; lat: number; desc: string }
let selectedGeo: SelGeo | null = null;
let lastGeos: GeoRow[] = [];
const geoFromRow = (g: GeoRow): SelGeo => ({ side: g[1] === 0 ? 'ru' : 'ua', day: g[0], lon: g[2], lat: g[3], desc: String(g[4] ?? '') });
function updateSelectedGeo() {
  layers.set('selgeo', {
    type: 'FeatureCollection',
    features: selectedGeo ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: [selectedGeo.lon, selectedGeo.lat] }, properties: {} }] : [],
  });
}

/** Colours for successive name periods of a unit (track + popup swatches). */
export const PERIOD_COLORS = ['#ff9800', '#9c27b0', '#00897b', '#e91e63', '#3f51b5', '#795548'];

/**
 * Full position history of one unit across all its names (renames are linked by
 * the pipeline). Line legs are coloured by the name period they lead into; stops
 * where a new name begins are marked and labelled. Stops after the displayed day
 * are flagged `future` (dimmed).
 */
function updateSelectedTrack() {
  if (selectedUid === null || !showTrack) {
    layers.set('selected', { type: 'FeatureCollection', features: [] });
    return;
  }
  const u = store.units[selectedUid];
  const day = store.snapDay(isoToDay(shownIso(time)));
  const periodIdx = (d: number) => {
    let k = 0;
    u.p.forEach((p, i) => { if (p[0] <= d) k = i; });
    return k;
  };
  // merge consecutive segments at the same spot (split only by data gaps);
  // "parked" positions (unknown-location boxes in the sea) are not stops
  const stops: { lon: number; lat: number; from: number; to: number }[] = [];
  for (const [lon, lat, from, to, parked] of store.unitSegments(selectedUid)) {
    if (parked) continue;
    const prev = stops[stops.length - 1];
    if (prev && prev.lon === lon && prev.lat === lat) prev.to = to;
    else stops.push({ lon, lat, from, to });
  }
  let cur = -1; // index of the stop valid on the displayed day
  stops.forEach((s, i) => { if (s.from <= day) cur = i; });

  const feats: GeoJSON.Feature[] = [];
  const clip = (n: string) => (n.length > 38 ? n.slice(0, 37) + '…' : n);
  // line legs, coloured by the name period at the destination stop
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1], b = stops[i];
    feats.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: densify([a.lon, a.lat], [b.lon, b.lat]) }, // great-circle route
      properties: { future: i > cur, color: PERIOD_COLORS[periodIdx(b.from) % PERIOD_COLORS.length] },
    });
  }
  // stops; a rename can happen while the unit stays put, so check every period
  // that starts inside the stop's time span
  let prevName = '';
  stops.forEach((s, i) => {
    const renames = u.p.filter((p, k) => k > 0 && p[0] > s.from && p[0] <= s.to);
    const startName = u.p[periodIdx(s.from)][2];
    const lines = [s.from === s.to ? fmtDate(s.from) : fmtRange(s.from, s.to)];
    if (i === 0 || startName !== prevName) lines.push(i === 0 ? clip(startName) : `→ ${clip(startName)}`);
    for (const p of renames) lines.push(`→ ${clip(p[2])} (${fmtDate(p[0])})`);
    const renamed = (i > 0 && startName !== prevName) || renames.length > 0;
    prevName = renames.length ? renames[renames.length - 1][2] : startName;
    feats.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
      properties: {
        future: i > cur, current: i === cur, renamed,
        color: PERIOD_COLORS[periodIdx(s.to) % PERIOD_COLORS.length],
        label: lines.join('\n'),
      },
    });
  });
  layers.set('selected', { type: 'FeatureCollection', features: feats });
}

/** Fit the map to a unit's whole track, leaving room for the sidebar. */
function zoomToTrack(uid: number) {
  const all = store.unitSegments(uid);
  const real = all.filter((x) => !x[4]);
  const segs = real.length ? real : all;
  if (!segs.length) return;
  const b = new maplibregl.LngLatBounds([segs[0][0], segs[0][1]], [segs[0][0], segs[0][1]]);
  for (const s of segs) b.extend([s[0], s[1]]);
  map.fitBounds(b, { padding: { top: 80, bottom: 120, left: sidebar.isExpanded() ? sidebar.width() + 40 : 60, right: 80 }, maxZoom: 11, duration: 800 });
}

/** Track of the selected unit: off by default, toggled in the details panel (kept while browsing). */
let showTrack = false;

function setShowTrack(on: boolean) {
  showTrack = on;
  updateSelectedTrack();
}

/** Show (or hide) the track of a unit — from the unit's right-click menu. */
function trackUnit(uid: number, on: boolean) {
  selectedUid = uid;
  setShowTrack(on);
  if (!on && !unitModal.isOpen()) { selectedUid = null; updateSelectedTrack(); }
  if (unitModal.isOpen()) renderDetails();
}

/** Centre on the unit's position for the displayed day (or its latest known one). */
function flyToUnit(uid: number) {
  const day = isoToDay(shownIso(time));
  const segs = store.unitSegments(uid);
  const seg = [...segs].reverse().find((x) => x[2] <= day) ?? segs[segs.length - 1];
  if (seg) map.flyTo({ center: [seg[0], seg[1]], zoom: Math.max(map.getZoom(), 10) });
}

function selectUnit(uid: number, fly = false) {
  popup.remove();
  if (geoModal.isOpen()) geoModal.close();
  if (unitModal.isOpen() && selectedUid !== uid) resetUnitDetails();
  selectedUid = uid;
  renderDetails();
  updateSelectedTrack();
  if (fly) (showTrack ? zoomToTrack(uid) : flyToUnit(uid));
}

/** Geolocation details open in a modal dialog (units keep using the sidebar). */
const geoModal = createModal(() => { selectedGeo = null; updateSelectedGeo(); });
const geoTop = document.createElement('div');
const geoEmb = document.createElement('div');
geoEmb.className = 'pp-part';

function selectGeo(g: SelGeo) {
  popup.remove();
  selectedGeo = g;
  updateSelectedGeo();
  geoTop.innerHTML = geoDetailsHtml(g);
  const embeds = findEmbeds(g.desc);
  renderEmbedBlock(geoEmb, embeds);
  geoModal.body.replaceChildren(geoTop, geoEmb);
  if (embeds.some((e) => e.kind === 'x')) geoModal.body.append(blockerNote());
  geoModal.open(`${g.side === 'ru' ? 'RU' : 'UA'} position · ${fmtDate(g.day)}`);
}

/** Hint for X previews: browser tracking protection / ad blockers often block parts of them. */
function blockerNote(): HTMLElement {
  const n = document.createElement('div');
  n.className = 'pp-blocknote';
  n.innerHTML = '<b>X previews incomplete?</b> Your browser’s tracking protection or an ad blocker may block '
    + 'X/Twitter content (embedded posts, profile pictures, images). '
    + '<b>Firefox:</b> click the shield icon left of the address bar and turn off <i>Enhanced Tracking Protection</i> for this site. '
    + 'Other browsers / ad blockers: allow this site, or use <i>Open on X</i>.';
  return n;
}

geoModal.body.addEventListener('click', (e) => {
  const copyBtn = (e.target as Element).closest('.pp-copy');
  if (!copyBtn || !selectedGeo) return;
  const text = `${selectedGeo.lat.toFixed(5)}, ${selectedGeo.lon.toFixed(5)}`;
  navigator.clipboard.writeText(text).then(
    () => { copyBtn.textContent = 'Copied'; setTimeout(() => { copyBtn.textContent = 'Copy coordinates'; }, 1500); },
    () => { copyBtn.textContent = 'Copy failed'; },
  );
});

/** Clear the selected unit (dialog + track) and close a geolocation dialog. */
function clearSelection() {
  selectedUid = null;
  if (unitModal.isOpen()) unitModal.close();
  updateSelectedTrack();
  if (geoModal.isOpen()) geoModal.close();
}

/**
 * Unit details open in a modal dialog (like geolocations). Closing it keeps the unit's track if
 * the track is shown (toggled via the unit's right-click menu); otherwise the selection ends.
 */
const unitModal = createModal(() => {
  resetUnitDetails();
  if (!showTrack) { selectedUid = null; updateSelectedTrack(); }
});
const detTop = document.createElement('div');
const detEmb = document.createElement('div');
const detBot = document.createElement('div');
const detNote = document.createElement('div');
detEmb.className = 'pp-part'; detBot.className = 'pp-part';
let lastTop = '', lastBot = '', lastEmbKey = '';
/** Forget rendered parts (the dialog body is emptied on close / unit change). */
function resetUnitDetails() {
  lastTop = ''; lastBot = ''; lastEmbKey = '';
  detTop.replaceChildren(); detEmb.replaceChildren(); detBot.replaceChildren(); detNote.replaceChildren();
}

/** Parts: html above the previews, raw description (for embeds), html below. Re-render of a part is skipped when
 *  unchanged, so loaded previews survive e.g. stepping days (the preview block is rebuilt only if its links change). */
function renderDetails() {
  if (selectedUid === null) return;
  const parts = unitDetailsParts(selectedUid);
  const wasOpen = unitModal.isOpen();
  if (!wasOpen) {
    resetUnitDetails();
    unitModal.body.replaceChildren(detTop, detEmb, detBot, detNote);
  }
  if (parts.top !== lastTop) { detTop.innerHTML = parts.top; lastTop = parts.top; }
  const embeds = findEmbeds(parts.desc);
  const key = 'u' + selectedUid + '|' + embeds.map((e) => e.url).join(' ');
  if (key !== lastEmbKey) {
    renderEmbedBlock(detEmb, embeds);
    detNote.replaceChildren(...(embeds.some((e) => e.kind === 'x') ? [blockerNote()] : []));
    lastEmbKey = key;
  }
  if (parts.bottom !== lastBot) { detBot.innerHTML = parts.bottom; lastBot = parts.bottom; }
  const title = unitTitle(selectedUid);
  if (wasOpen) unitModal.setTitle(title); else unitModal.open(title);
}

/** Dialog title: the unit's name on the shown day. */
function unitTitle(uid: number): string {
  const u = store.units[uid];
  return store.period(u, isoToDay(shownIso(time)))[2];
}

/** Sidebar Stats: units and geolocations per side for the shown day / range (ignores layer toggles). */
function renderStats(label: string, unitFeats: GeoJSON.Feature[], geos: GeoRow[]) {
  const n = { ru: { units: 0, parked: 0, geos: 0 }, ua: { units: 0, parked: 0, geos: 0 } };
  for (const f of unitFeats) {
    const s = n[f.properties!.side as 'ru' | 'ua'];
    if (f.properties!.parked) s.parked++; else s.units++;
  }
  for (const g of geos) n[g[1] === 0 ? 'ru' : 'ua'].geos++;
  const fmt = (x: number) => x.toLocaleString('en-US');
  const rows: [string, number, number][] = [
    ['Units (known position)', n.ua.units, n.ru.units],
    ['Units (position unknown)', n.ua.parked, n.ru.parked],
    ['Units total', n.ua.units + n.ua.parked, n.ru.units + n.ru.parked],
    ['Geolocations', n.ua.geos, n.ru.geos],
  ];
  const body = sidebar.statsBody;
  body.replaceChildren();
  const cap = document.createElement('div');
  cap.className = 'stats-label';
  cap.textContent = time.mode === 'range' ? `Range ${label}` : `Day ${label}`;
  const table = document.createElement('table');
  table.className = 'stats-table';
  const head = table.createTHead().insertRow();
  for (const [t, cls] of [['', ''], ['UA', 'ht-side ht-ua'], ['RU', 'ht-side ht-ru']]) {
    const th = document.createElement('th');
    if (t) { const tag = document.createElement('span'); tag.className = cls; tag.textContent = t; th.appendChild(tag); }
    head.appendChild(th);
  }
  const tb = table.createTBody();
  for (const [name, ua, ru] of rows) {
    const tr = tb.insertRow();
    if (name === 'Units total') tr.className = 'stats-total';
    tr.insertCell().textContent = name;
    tr.insertCell().textContent = fmt(ua);
    tr.insertCell().textContent = fmt(ru);
  }
  const note = document.createElement('div');
  note.className = 'stats-note';
  note.textContent = time.mode === 'range'
    ? 'Units seen at least once in the range; all geolocations dated within it.'
    : 'Units on the map that day; geolocations dated that day.';
  body.append(cap, table, note);
}

let layerCtl: LayerControl | undefined;
let timeCtl: TimeControl | undefined;
const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
let lastAreaSet = -2; // area set currently in the 'areas' source (skip identical re-sets while playing)
let lastAreaDay = NaN;
let tracksShown = false;
let rangeLayersShown = false; // 'changes' + 'frontlineStart' non-empty

// ---------- Play mode: continuous unit motion ----------------------------------
const MAX_BLEND_SPEED = 8; // days/s; faster than this the front line just switches
let settings: PlaySettings = loadPlaySettings();
let playing = false;
const animator = new UnitAnimator(store);
/** True while units are driven per frame by the animator (instead of per-day render). */
const animOn = () => time.mode === 'play' && playing && settings.animate;

const MIN_GLIDE_SEC = 0.6; // every glide lasts at least this long on screen

function animParams(): AnimParams {
  const spd = time.mode === 'play' ? time.speed : 1;
  if (settings.smooth === 'off') return { win: Math.min(1, 0.3 * spd), byDistance: false };
  // Auto: the window follows the speed, so a move spans ~1 s of screen time
  const win = settings.smooth === 'auto' ? Math.max(1, Math.min(14, spd)) : Number(settings.smooth);
  return { win, byDistance: true, minGlide: Math.min(win, MIN_GLIDE_SEC * spd) };
}

// ---- GPU rendering while playing (units + morphing front line) ----
// deck.gl is only needed in Play mode: load it lazily on first use (keeps the initial bundle small)
let playRender: PlayRenderer | null = null;
let playRenderLoading = false;
function ensurePlayRender(): PlayRenderer | null {
  if (playRender || playRenderLoading) return playRender;
  playRenderLoading = true;
  void import('./playRender').then(({ PlayRenderer }) => {
    playRender = new PlayRenderer(map, (uid) => { timeCtl?.pause(); selectUnit(uid); });
    updatePlayRender(null);
  });
  return null;
}
/** Front line is morphed (instead of switched) while playing. */
const morphOn = () => time.mode === 'play' && playing && settings.blend && layers.isOn('frontline');
const smoothFront = () => layers.isOn('frontline-smooth');

const frontCache = new Map<string, NamedLine[] | 'loading'>();
function frontAt(day: number): NamedLine[] | null {
  const key = `${day}`;
  const v = frontCache.get(key);
  if (v === 'loading') return null;
  if (v) return v;
  frontCache.set(key, 'loading');
  void store.areasAt(day).then((fc) => {
    frontCache.set(key, frontLines(fc, false)); // raw: the morph diffs exact vertices
    if (frontCache.size > 120) frontCache.delete(frontCache.keys().next().value!); // keep memory bounded
  });
  return null;
}
let lastFrontPaths: ReturnType<FrontAnimator['frame']> = [];

const frontAnim = new FrontAnimator();
const FRONT_MIN_SEC = 0.8; // a front-line change takes at least this long on screen

/**
 * Front line for playhead t: the line of the current day is the target; FrontAnimator morphs
 * the shown line towards it with easing over >= FRONT_MIN_SEC of screen time (capped by the
 * same smoothing window as the units), retargeting smoothly when the next day arrives early.
 */
function morphFrame(t: number) {
  const days = store.manifest.days;
  const d1 = store.snapDay(Math.floor(t));
  const i = days.indexOf(d1);
  const next = i >= 0 && i + 1 < days.length ? days[i + 1] : d1;
  frontAt(next); // prefetch
  const B = frontAt(d1);
  if (B) {
    const spd = time.mode === 'play' ? time.speed : 1;
    const { win } = animParams();
    const dur = Math.min(Math.max(1, win), Math.max(1, FRONT_MIN_SEC * spd));
    frontAnim.setTarget(String(d1), B, t, dur, smoothFront());
  }
  lastFrontPaths = frontAnim.frame(t, smoothFront());
  playRender?.setFront(lastFrontPaths);
}

function updatePlayRender(t: number | null) {
  const on = time.mode === 'play' && playing && (settings.animate || morphOn());
  const pr = on ? ensurePlayRender() : playRender;
  // until deck.gl has loaded, the MapLibre layers keep rendering (units via the per-day render)
  pr?.setActive(on && pr !== null, { units: settings.animate, front: morphOn() });
  // while morphing, the per-day MapLibre front line must stay hidden — also across layer toggles
  // and basemap re-installs (otherwise a second, day-stepping line shows next to the morph)
  layers.setSuppressed(on && pr !== null && morphOn() ? ['frontline'] : []);
  if (on && t !== null) onFrame(t);
}

function ensureAnimator() {
  if (time.mode !== 'play') return;
  const f = isoToDay(time.from), t = isoToDay(time.to);
  if (!animator.covers(f, t)) animator.setRange(f, t);
  animator.configure(animParams());
}

function onFrame(t: number) {
  if (time.mode !== 'play' || !playing) return;
  if (animOn()) {
    ensureAnimator();
    const keep = (side: string, parked: boolean) =>
      layers.isOn(`units-${side}` as ToggleId) && (!parked || layers.isOn('units-parked'));
    const { items, n } = animator.frameItems(t, keep);
    if (playRender) playRender.setUnits(items, n);
    else layers.set('units', animator.frame(t)); // deck.gl still loading: CPU fallback
  }
  if (morphOn() && playRender) morphFrame(t);
  playRender?.push();
}

/** True when day b directly follows/precedes day a in the available days. */
function adjacentDays(a: number, b: number): boolean {
  const days = store.manifest.days;
  const ia = days.indexOf(a), ib = days.indexOf(b);
  return ia >= 0 && ib >= 0 && Math.abs(ia - ib) === 1;
}

/** Renders never overlap or queue: while one runs, further requests just mark "run again with the latest state". */
let rendering = false;
let dirty = false;
let renderDone: Promise<void> = Promise.resolve();
function requestRender(): Promise<void> {
  dirty = true;
  if (rendering) return renderDone;
  rendering = true;
  renderDone = (async () => {
    try {
      while (dirty) { dirty = false; await render(); }
    } finally { rendering = false; }
  })();
  return renderDone;
}

async function render() {
  const pt = time.mode === 'play' ? time : null;
  const isPlay = pt !== null;
  const a0 = isoToDay(time.mode === 'range' ? time.from : time.date);
  const b0 = isoToDay(time.mode === 'range' ? time.to : time.date);
  const b = store.snapDay(Math.max(a0, b0));
  const a = Math.min(store.snapDay(Math.min(a0, b0)), b);
  const range = time.mode === 'range' && a !== b;
  layerCtl?.setRangeMode(range);
  layers.setRangeActive(range);
  const accumulate = isPlay && settings.accumulate;
  const playFrom = isPlay ? store.snapDay(isoToDay(pt.from)) : a;
  const geoFrom = range ? a : accumulate ? Math.min(playFrom, b) : b;

  const areaSet = store.areaSetAt(b);
  const [areas, geos] = await Promise.all([
    areaSet === lastAreaSet ? null : store.areasAt(b),
    store.geosInRange(geoFrom, b),
  ]);
  if (areas) {
    const shown = smoothFront()
      ? { ...areas, features: areas.features.map((f) => f.properties?.group === 'frontline' ? { ...f, geometry: smoothGeometry(f.geometry) } : f) }
      : areas;
    // while playing, the front line is morphed on the GPU; otherwise optional MapLibre crossfade
    const blend = !morphOn() && pt !== null && settings.blend && pt.speed <= MAX_BLEND_SPEED && adjacentDays(lastAreaDay, b);
    layers.setAreas(shown, blend ? Math.min(600, 0.7 * (1000 / (pt?.speed ?? 1))) : 0);
    lastAreaSet = areaSet;
  }
  lastAreaDay = b;

  // units: last position in [a, b] + tracks
  const { last, lines } = store.unitsInRange(range ? a : b, b);
  const unitFeats: GeoJSON.Feature[] = [];
  for (const [u, pos] of last) {
    const info = store.units[u];
    const [, , name, sidc] = store.period(info, b);
    unitFeats.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [pos.lon, pos.lat] },
      properties: { uid: u, side: info.s, name, sidc, rank: -pos.day, parked: pos.parked, opacity: 1 },
    });
  }
  if (!animOn()) layers.set('units', { type: 'FeatureCollection', features: unitFeats }); // else the animator owns it
  if (lines.size || tracksShown) {
    layers.set('tracks', {
      type: 'FeatureCollection',
      features: [...lines].map(([u, pts]) => ({
        type: 'Feature', geometry: { type: 'LineString', coordinates: densifyLine(pts) },
        properties: { uid: u, side: store.units[u].s },
      })),
    });
    tracksShown = lines.size > 0;
  }

  const accGeo = range || accumulate;
  const span = Math.max(1, b - geoFrom);
  lastGeos = geos;
  { let ru = 0; for (const g of geos) if (g[1] === 0) ru++; layers.setHeatCounts(ru, geos.length - ru); }
  layers.set('geos', {
    type: 'FeatureCollection',
    features: geos.map((g: GeoRow, i) => ({
      type: 'Feature', id: i,
      geometry: { type: 'Point', coordinates: [g[2], g[3]] },
      properties: { side: g[1] === 0 ? 'ru' : 'ua', day: g[0], desc: g[4], alpha: accGeo ? 0.25 + 0.75 * ((g[0] - geoFrom) / span) : 0.9 },
    })),
  });

  // range only: front line at the start of the range (dashed) + territory change
  diffSeq++;
  if (range) {
    const startAreas = await store.areasAt(a);
    rangeLayersShown = true;
    layers.set('frontlineStart', {
      type: 'FeatureCollection',
      features: startAreas.features.filter((f) => f.properties!.group === 'frontline'),
    });
    const ruGeoms = async (d: number) =>
      (await store.areasAt(d)).features
        .filter((f) => f.properties!.group === 'area' && f.properties!.side === 'ru')
        .map((f) => f.geometry);
    const [from, to] = await Promise.all([ruGeoms(a), ruGeoms(b)]);
    worker.postMessage({ id: diffSeq, from, to });
  } else if (rangeLayersShown) {
    rangeLayersShown = false;
    layers.set('changes', EMPTY_FC);
    layers.set('frontlineStart', EMPTY_FC);
  }

  const dayGeos = accumulate ? geos.filter((g) => g[0] === b) : geos;
  const label = range ? fmtRange(a, b) : fmtDate(b);
  const snapped = !range && dayToIso(b) !== (time.mode === 'range' ? '' : time.date) ? ' (nearest available)' : '';
  const geoText = accumulate
    ? `${dayGeos.length} geolocations today · ${geos.length} accumulated since ${fmtDate(geoFrom)}`
    : `${dayGeos.length} geolocations`;
  status.textContent = `${label}${snapped} · ${unitFeats.length} units · ${geoText}`;
  renderStats(range ? `${fmtRange(a, b)} (${b - a + 1} days)` : fmtDate(b), unitFeats, dayGeos);
  updateSelectedTrack();
  if (selectedUid !== null && unitModal.isOpen()) renderDetails();
  persist();
}

// ---------- popups -----------------------------------------------------------
const popup = new maplibregl.Popup({ maxWidth: '340px', closeButton: true });
document.addEventListener('keydown', (e) => {
  // Escape closes an open basemap menu first; only a second Escape clears the selection
  if (tools.isActive()) return; // Esc belongs to the active drawing tool
  if (e.key === 'Escape' && selectedUid !== null && !(e.target instanceof HTMLInputElement)
    && !document.querySelector('.bm-btn[aria-expanded="true"]')) clearSelection();
});

function geoDetailsHtml(g: SelGeo): string {
  return `<div class="pp">
    <div class="pp-meta">${fmtDate(g.day)} · ${g.lat.toFixed(5)}, ${g.lon.toFixed(5)}</div>
    <div class="pp-actions"><button type="button" class="pp-btn pp-copy">Copy coordinates</button></div>
    <div class="pp-desc">${richText(g.desc)}</div>`;
}

function unitDetailsParts(uid: number): { top: string; desc: string; bottom: string } {
  const u = store.units[uid];
  const day = isoToDay(shownIso(time));
  const hist = u.p.length > 1
    ? `<div class="pp-sec">Name history <small>(track colours)</small></div><ul class="pp-hist">${u.p.map((p, i) =>
      `<li><span class="pp-sw" style="background:${PERIOD_COLORS[i % PERIOD_COLORS.length]}"></span><b>${esc(p[2])}</b><br><small>${fmtRange(p[0], p[1])}</small></li>`).join('')}</ul>`
    : '';
  const all = store.unitSegments(uid);
  const segs = all.filter((x) => !x[4]);
  const curSeg = [...all].reverse().find((x) => x[2] <= day);
  const lastReal = [...segs].reverse().find((x) => x[2] <= day);
  const parkedNote = curSeg?.[4]
    ? `<div class="pp-parked">Position unknown / possibly inactive since ${fmtDate(curSeg[2])}`
      + `${lastReal ? ` · last known position on ${fmtDate(lastReal[3])}` : ''}</div>`
    : '';
  const top = `<div class="pp">
    <div class="pp-meta">${u.s.toUpperCase()}${u.no ? ` · unit no. ${esc(u.no)}` : ''} · ${segs.length} position${segs.length === 1 ? '' : 's'} on record
    </div>
    ${segs.length > 1 ? '<div class="pp-hint">Right-click the unit on the map to show / zoom to its track.</div>' : ''}${parkedNote}
    ${u.d ? `<div class="pp-desc">${richText(u.d)}</div>` : ''}`;
  return { top, desc: u.d ?? '', bottom: hist };
}

map.on('click', 'units', (e) => {
  if (toolsActive()) return; // clicks belong to the active drawing tool
  const f = e.features?.[0];
  if (!f) return;
  timeCtl?.pause(); // clicking a unit stops playback
  selectUnit(f.properties.uid as number);
});
map.on('click', 'geos', (e) => {
  if (toolsActive()) return;
  const f = e.features?.[0];
  if (!f) return;
  if (map.queryRenderedFeatures(e.point, { layers: ['units'] }).length) return; // units win
  const row = typeof f.id === 'number' ? lastGeos[f.id] : undefined;
  if (row) selectGeo(geoFromRow(row));
  else {
    const [lon, lat] = (f.geometry as GeoJSON.Point).coordinates;
    selectGeo({ side: f.properties.side === 'ru' ? 'ru' : 'ua', day: f.properties.day as number, lon, lat, desc: String(f.properties.desc ?? '') });
  }
});
map.on('click', 'areas-fill', (e) => {
  if (toolsActive()) return;
  if (map.queryRenderedFeatures(e.point, { layers: ['units', 'geos'] }).length) return;
  const f = e.features?.[0];
  if (f) popup.setLngLat(e.lngLat).setHTML(`<div class="pp"><div class="pp-title">${esc(String(f.properties.name))}</div></div>`).addTo(map);
});
for (const l of ['units', 'geos']) {
  map.on('mouseenter', l, () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', l, () => (map.getCanvas().style.cursor = ''));
}

// Unit name tooltip on hover (name valid on the displayed day; set per feature in render()).
const hoverTip = new maplibregl.Popup({
  closeButton: false, closeOnClick: false, className: 'hover-tip', offset: 14, maxWidth: '280px',
});
let hoverKey: string | null = null;
map.on('mousemove', 'units', (e) => {
  if (toolsActive()) return;
  const f = e.features?.[0];
  if (!f) return;
  const uid = f.properties.uid as number;
  const at = (f.geometry as GeoJSON.Point).coordinates as [number, number];
  if (`u${uid}` !== hoverKey) {
    hoverKey = `u${uid}`;
    const parked = f.properties.parked === true || f.properties.parked === 'true';
    hoverTip.setHTML(`<b>${esc(String(f.properties.name))}</b> <span class="ht-side ht-${esc(String(f.properties.side))}">${esc(String(f.properties.side).toUpperCase())}</span>`
      + (parked ? '<div class="ht-note">position unknown</div>' : ''));
  }
  hoverTip.setLngLat(at).addTo(map);
});
map.on('mouseleave', 'units', () => {
  hoverKey = null;
  hoverTip.remove();
});
map.on('mousemove', 'geos', (e) => {
  if (toolsActive()) return;
  const f = e.features?.[0];
  if (!f) return;
  if (map.queryRenderedFeatures(e.point, { layers: ['units'] }).length) return; // unit tooltip wins
  const at = (f.geometry as GeoJSON.Point).coordinates as [number, number];
  const key = `g${String(f.id)}`;
  if (key !== hoverKey) {
    hoverKey = key;
    const side = String(f.properties.side) === 'ru' ? 'ru' : 'ua';
    const first = String(f.properties.desc ?? '').split(/\r?\n/)[0].trim();
    const clipped = first.length > 90 ? first.slice(0, 89) + '…' : first;
    hoverTip.setHTML(`<span class="ht-side ht-${side}" style="margin-left:0">${side.toUpperCase()}</span> <b>Position · ${fmtDate(f.properties.day as number)}</b>`
      + (clipped ? `<div class="ht-desc">${esc(clipped)}</div>` : ''));
  }
  hoverTip.setLngLat(at).addTo(map);
});
map.on('mouseleave', 'geos', () => {
  if (hoverKey?.startsWith('g')) { hoverKey = null; hoverTip.remove(); }
});

if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__uacmDebug = { map, layers, animator, store, time: () => time };
}

// ---------- boot -------------------------------------------------------------
(async () => {
  try {
    await store.init();
  } catch (err) {
    status.textContent = `Failed to load data: ${err}`;
    return;
  }
  const min = dayToIso(store.manifest.first);
  const max = dayToIso(store.manifest.last);
  time = url.time ?? { mode: 'day', date: max };

  createSearch(sidebar.searchEl, {
    placeholder: 'Search unit or coordinates…',
    items: store.units.map((u, i) => ({ id: String(i), label: `${u.p[u.p.length - 1][2]} (${u.s.toUpperCase()})` })),
    // typed / pasted coordinates (decimal, DMS, map links) -> "Go to" entry on top
    extra: (q) => {
      const c = parseCoords(q);
      return c ? [{ id: `coord:${c.lat},${c.lon}`, label: `📍 Go to ${fmtCoords(c)}` }] : [];
    },
    onSelect: (id) => {
      if (id.startsWith('coord:')) {
        const [lat, lon] = id.slice(6).split(',').map(Number);
        goToCoords({ lat, lon });
        return;
      }
      const uid = Number(id);
      selectUnit(uid, true);
    },
  });
  layerCtl = createLayerControl(sidebar.layersEl, {
    layers: TOGGLES.map((t) => ({ id: t.id, label: t.label, checked: !off.has(t.id) })),
    onToggle: (id, checked) => setToggle(id, checked),
  });
  // fortifications are static: show how current the source data is (last change in the source repo)
  const forts = store.manifest.forts;
  if (forts) {
    layers.fortUrl = (t) => new URL(`./data/forts/${t}.json?v=${forts.types[t]?.sha ?? ''}`, location.href).href;
    const fd = isoToDay(forts.updated.slice(0, 10));
    layerCtl.setGroupNote('forts', `updated ${fmtDate(fd)}`,
      `Static data by Playfra (github.com/playframap/playframap.github.io), shown for every date. Source last updated ${fmtDate(fd)}; checked twice a day.`);
  }
  for (const t of TOGGLES) layers.toggle(t.id, !off.has(t.id));
  // 3D restored from the URL: tilt so the relief is actually visible
  if (!off.has('terrain') && map.getPitch() < 20) map.jumpTo({ pitch: 55 });

  // ---- Play-mode video export (see record.ts): offline, frame-by-frame ----
  const recorder = new Recorder(map, {
    getTime: () => time,
    isOff: (id) => off.has(id),
    generated: () => store.manifest?.generated,
    basemapLabel: () => basemapById(basemapId).label,
    pause: () => timeCtl?.pause(),
    async beginRecord() {
      timeCtl?.pause();
      const saved = time;
      playing = true; // per-frame animation path (units + morphing front line), driven by setPlayhead
      layers.setPlaying(true);
      ensureAnimator();
      updatePlayRender(null);
      for (let n = 0; n < 200 && !playRender; n++) await new Promise((res) => setTimeout(res, 25)); // deck.gl loads lazily
      return async () => {
        playing = false;
        layers.setPlaying(false);
        time = saved;
        ensureAnimator();
        updatePlayRender(null);
        await requestRender();
      };
    },
    async setPlayhead(t) {
      if (time.mode !== 'play') return;
      const iso = dayToIso(store.snapDay(Math.floor(t + 1e-6)));
      if (iso !== time.date) { time = { ...time, date: iso }; await requestRender(); }
      ensureAnimator();
      if (morphOn()) { // wait until the front lines of the two days being morphed are loaded
        const days = store.manifest.days;
        const d1 = store.snapDay(Math.floor(t + 1e-6)), i = days.indexOf(d1);
        const d0 = i > 0 ? days[i - 1] : d1;
        for (let n = 0; n < 200 && !(frontAt(d0) && frontAt(d1)); n++) await new Promise((res) => setTimeout(res, 10));
      }
      onFrame(t);
    },
  });

  timeCtl = createTimeControl(bottom, {
    min, max, initial: time,
    days: store.manifest.days,
    prefetch: (d) => store.prefetch(isoToDay(d)),
    onChange: (s) => {
      const prev = time;
      time = s;
      if (s.mode === 'play') ensureAnimator(); // range / speed edits rebuild the motion model
      // play: only speed/loop/range edits (same playhead day) need no re-render
      if (s.mode === 'play' && prev.mode === 'play' && s.date === prev.date) { persist(); return; }
      return requestRender();
    },
    onFrame,
    onRecord: () => recorder.open(),
    onPlayingChange: (p) => {
      playing = p;
      layers.setPlaying(p);
      if (p) ensureAnimator();
      updatePlayRender(null);
      if (!p) void requestRender(); // paused: show the exact positions of the shown day
    },
    onSettings: (st) => {
      settings = st;
      if (playing) ensureAnimator();
      updatePlayRender(null);
      void requestRender();
    },
  });
  await requestRender();
})();
