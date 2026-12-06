import type * as maplibregl from 'maplibre-gl';
import ms from 'milsymbol';

/**
 * milsymbol style per theme. Light: black marks with a white outline (classic). Dark: the
 * echelon/modifier marks and text amplifiers in white with a black outline — black-on-white-halo
 * marks are hard to read on dark basemaps. Frame and fill colours are unchanged.
 */
export function symbolStyle(dark: boolean) {
  return dark
    ? { size: 22, outlineWidth: 3, outlineColor: '#000', modifierColor: '#fff', infoColor: '#fff' }
    : { size: 22, outlineWidth: 3, outlineColor: 'white' };
}
/** Fortification line types (data/forts/<type>.json, see pipeline/uacm/forts.py). */
export const FORT_TYPES = ['ditches', 'teeth', 'wire'] as const;
export type FortType = (typeof FORT_TYPES)[number];
const FORT_ATTRIBUTION = 'Fortifications by <a href="https://github.com/playframap/playframap.github.io" target="_blank" rel="noopener">Playfra</a>';

/** Toggleable layer ids exposed in the layer panel. */
/** Layer toggles; `checked` = default for a fresh visit (no `off=` in the URL). */
/** 3D view: terrain heights are multiplied by this (eastern Ukraine is too flat to read at 1×). */
export const TERRAIN_EXAGGERATION = 1.8;

/** Heatmap intensity is 1× (base values) at this many geolocations in the range; scaled by (ref/n)^HEAT_EXP. */
const HEAT_REF_COUNT = 1600;
const HEAT_EXP = 0.7;

export const TOGGLES = [
  { id: 'units-ru', label: 'Units RU', checked: true },
  { id: 'units-ua', label: 'Units UA', checked: true },
  { id: 'units-parked', label: 'Units: position unknown', checked: false },
  { id: 'unit-labels', label: 'Unit names', checked: false },
  { id: 'frontline-smooth', label: 'Smooth front-line corners', checked: false },
  { id: 'terrain', label: '3D terrain', checked: false },
  { id: 'terrain-true', label: '3D terrain at true scale', checked: false },
  { id: 'tracks', label: 'Unit tracks (range)', checked: false },
  { id: 'areas-ru', label: 'Areas RU', checked: false },
  { id: 'areas-ua', label: 'Areas UA', checked: false },
  { id: 'areas-other', label: 'Areas other', checked: false },
  { id: 'changes', label: 'Territory change (range)', checked: false },
  { id: 'frontline', label: 'Front line', checked: true },
  { id: 'ref-hillshade', label: 'Hillshade (relief)', checked: false },
  { id: 'ref-rivers', label: 'Rivers (UA)', checked: false },
  { id: 'ref-rail', label: 'Railways (UA)', checked: false },
  { id: 'ref-oblasts', label: 'Oblast borders (UA/RU)', checked: false },
  { id: 'fort-ditches', label: 'Anti-tank ditches', checked: false },
  { id: 'fort-teeth', label: "Dragon's teeth", checked: false },
  { id: 'fort-wire', label: 'Barbed wire', checked: false },
  { id: 'geos-ru', label: 'Geolocations RU', checked: true },
  { id: 'geos-ua', label: 'Geolocations UA', checked: true },
  { id: 'heat-ru', label: 'Heatmap RU (range)', checked: false },
  { id: 'heat-ua', label: 'Heatmap UA (range)', checked: false },
] as const;
export type ToggleId = (typeof TOGGLES)[number]['id'];

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const SOURCES = ['areas', 'frontlineStart', 'changes', 'tracks', 'geos', 'selgeo', 'selected', 'units', 'areasPrev'] as const;
type SourceId = (typeof SOURCES)[number];

const RU = '#c62828';
const UA = '#1565c0';

/**
 * Owns all overlay sources/layers. Survives basemap switches: data is cached
 * and re-applied on every `style.load`.
 */
export class OverlayLayers {
  private data: Record<SourceId, GeoJSON.FeatureCollection> = {
    areas: EMPTY, frontlineStart: EMPTY, changes: EMPTY, tracks: EMPTY, geos: EMPTY, selgeo: EMPTY, selected: EMPTY, units: EMPTY, areasPrev: EMPTY,
  };
  private dark = false;
  private ukraine: GeoJSON.Polygon | GeoJSON.MultiPolygon | null = null;
  private playing = false;
  private savedFade: number | undefined;
  private blendRaf = 0;
  private blendToken = 0;
  private pendingAreas: GeoJSON.FeatureCollection | null = null;
  private enabled = new Set<ToggleId>(TOGGLES.filter((t) => t.checked).map((t) => t.id));
  /** Fortification files are large: each is fetched only once its toggle is first switched on. */
  private fortLoaded = new Set<FortType>();
  /** URL of a fortification file (set from the manifest, carries a cache-busting version). */
  fortUrl: (t: FortType) => string = (t) => new URL(`./data/forts/${t}.json`, location.href).href;
  /** Satellite basemap: brighter red front line, high-contrast oblast borders (see setImagery). */
  private imagery = false;

  constructor(private map: maplibregl.Map) {
    map.on('style.load', () => this.install());
    // Render military symbols on demand, once per distinct SIDC. The resolver runs
    // before MapLibre gives up on an image, so there are no "missing image" warnings.
    map.setMissingStyleImageResolver((id) => {
      if (!(id.startsWith('sidc:') || id.startsWith('sidcd:')) || map.hasImage(id)) return;
      const dark = id.startsWith('sidcd:');
      const canvas = new ms.Symbol(id.slice(dark ? 6 : 5), symbolStyle(dark)).asCanvas(2);
      const img = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      map.addImage(id, img, { pixelRatio: 2 });
    });
    if (map.isStyleLoaded()) this.install();
  }

  set(source: SourceId, fc: GeoJSON.FeatureCollection) {
    this.data[source] = fc;
    (this.map.getSource(source) as maplibregl.GeoJSONSource | undefined)?.setData(fc);
  }

  /** Imagery basemaps (Esri satellite): make the front line stand out against the photo. */
  setImagery(on: boolean) {
    this.imagery = on;
    if (this.map.isStyleLoaded()) this.map.setGlobalStateProperty('imagery', on);
    this.applyRefTheme();
  }

  private loadForts() {
    for (const t of FORT_TYPES) {
      if (!this.enabled.has(`fort-${t}` as ToggleId) || this.fortLoaded.has(t)) continue;
      const src = this.map.getSource(`fort-${t}`) as maplibregl.GeoJSONSource | undefined;
      if (!src) continue;
      this.fortLoaded.add(t);
      src.setData(this.fortUrl(t));
    }
  }

  toggle(id: ToggleId, on: boolean) {
    if (on) this.enabled.add(id); else this.enabled.delete(id);
    if (id.startsWith('fort-')) this.loadForts();
    if (id === 'terrain' || id === 'terrain-true') this.applyTerrain();
    this.applyFilters();
  }

  /** Dark theme: light unit/track labels with a dark halo. Re-applied on every style load. */
  setTheme(dark: boolean) {
    this.dark = dark;
    this.applyTheme();
  }

  private applyTheme() {
    const m = this.map;
    if (!m.getLayer('units')) return;
    // dark: symbol variant with white echelon/modifier marks on a dark outline
    m.setLayoutProperty('units', 'icon-image', ['concat', this.dark ? 'sidcd:' : 'sidc:', ['get', 'sidc']]);
    m.setPaintProperty('sel-geo', 'circle-stroke-color', this.dark ? '#7fa8ff' : '#2455c3');
    m.setPaintProperty('units', 'text-color', this.dark ? '#e8e8e8' : '#222');
    m.setPaintProperty('units', 'text-halo-color', this.dark ? '#14161a' : '#fff');
    m.setPaintProperty('sel-labels', 'text-color', this.dark ? '#e0e0e0' : '#333');
    m.setPaintProperty('sel-labels', 'text-halo-color', this.dark ? '#14161a' : '#fff');
    this.applyRefTheme();
  }

  /** Hillshade colours + sky for the theme (safe to call before the layers exist). */
  private applyTerrainTheme() {
    const m = this.map;
    const d = this.dark;
    if (m.getLayer('ref-hillshade')) {
      m.setPaintProperty('ref-hillshade', 'hillshade-shadow-color', d ? '#000000' : '#473B24');
      m.setPaintProperty('ref-hillshade', 'hillshade-highlight-color', d ? '#bbbbbb' : '#ffffff');
      m.setPaintProperty('ref-hillshade', 'hillshade-exaggeration', d ? 0.4 : 0.5);
    }
    if (this.enabled.has('terrain') && m.getTerrain()) {
      // sky above the horizon only: no fog/haze over the terrain (fog-ground-blend 1 = starts at the horizon)
      m.setSky(d
        ? { 'sky-color': '#0b1a2e', 'horizon-color': '#24344a', 'fog-color': '#24344a', 'sky-horizon-blend': 0.5, 'horizon-fog-blend': 0, 'fog-ground-blend': 1, 'atmosphere-blend': 0 }
        : { 'sky-color': '#8fbde6', 'horizon-color': '#c9dcee', 'fog-color': '#c9dcee', 'sky-horizon-blend': 0.5, 'horizon-fog-blend': 0, 'fog-ground-blend': 1, 'atmosphere-blend': 0 });
    }
  }

  /** 3D terrain on/off from the `terrain` option. Re-applied on every style load (setStyle drops it). */
  private applyTerrain() {
    const m = this.map;
    if (!m.getStyle()) return;
    if (this.enabled.has('terrain')) {
      this.ensureDem();
      m.setTerrain({ source: 'dem', exaggeration: this.enabled.has('terrain-true') ? 1 : TERRAIN_EXAGGERATION });
      this.applyTerrainTheme();
    } else if (m.getTerrain()) {
      m.setTerrain(null);
      m.setSky({} as maplibregl.SkySpecification);
    }
  }

  /** DEM sources: 'dem' for 3D terrain, 'dem-hs' for hillshade (MapLibre renders better with separate sources). */
  private ensureDem() {
    for (const id of ['dem', 'dem-hs']) {
      if (this.map.getSource(id)) continue;
      this.map.addSource(id, {
        type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 15,
        attribution: 'Terrain: <a href="https://registry.opendata.aws/terrain-tiles/">Mapzen / AWS Terrain Tiles</a>',
      });
    }
  }

  /** Reference layers (rivers, railways, oblast borders): recolour for the theme. */
  private applyRefTheme() {
    const m = this.map;
    if (!m.getLayer('ref-rivers')) return;
    const d = this.dark;
    this.applyTerrainTheme();
    m.setPaintProperty('ref-rivers', 'line-color', d ? '#6fb7ff' : '#2b7bb9');
    m.setPaintProperty('ref-rivers-label', 'text-color', d ? '#8fc6ff' : '#1f5f94');
    m.setPaintProperty('ref-rivers-label', 'text-halo-color', d ? '#14161a' : '#fff');
    m.setPaintProperty('ref-rail', 'line-color', d ? '#b0b5bb' : '#4a4a4a');
    m.setPaintProperty('ref-rail-hatch', 'line-color', d ? '#14161a' : '#fff');
    // satellite: light dashes on a dark casing (the purple vanishes in the imagery), white labels
    const sat = this.imagery;
    m.setPaintProperty('ref-oblasts', 'line-color', sat ? '#f3e8ff' : d ? '#b39ddb' : '#6d4c8d');
    m.setPaintProperty('ref-oblasts', 'line-width', ['interpolate', ['linear'], ['zoom'], 3, sat ? 1.1 : 0.8, 10, sat ? 2.4 : 2]);
    m.setPaintProperty('ref-oblast-labels', 'text-color', sat ? '#ffffff' : d ? '#c4b5e0' : '#6d4c8d');
    m.setPaintProperty('ref-oblast-labels', 'text-halo-color', sat ? '#2a1840' : d ? '#14161a' : '#fff');
    m.setPaintProperty('ref-oblast-labels', 'text-opacity', sat ? 1 : 0.85);
  }

  /** De jure Ukraine polygon: clips rivers and railways to Ukraine. */
  setUkraine(g: GeoJSON.Polygon | GeoJSON.MultiPolygon) {
    this.ukraine = g;
    this.applyRefFilters();
  }

  private applyRefFilters() {
    const m = this.map;
    if (!this.ukraine || !m.getLayer('ref-rivers')) return;
    const within = ['within', this.ukraine] as maplibregl.ExpressionSpecification;
    m.setFilter('ref-rivers', ['all', ['in', ['get', 'class'], ['literal', ['river', 'canal']]], within]);
    m.setFilter('ref-rivers-label', ['all', ['in', ['get', 'class'], ['literal', ['river', 'canal']]], ['has', 'name'], within]);
    const rail: maplibregl.FilterSpecification = ['all', ['==', ['get', 'class'], 'rail'], ['!', ['has', 'service']], within];
    m.setFilter('ref-rail', rail);
    m.setFilter('ref-rail-hatch', rail);
  }

  /** Play mode: no collision (so symbols don't pop in/out), no fade, no labels. Restored on pause. */
  setPlaying(on: boolean) {
    this.playing = on;
    const m = this.map as unknown as { _fadeDuration?: number };
    if (on) { this.savedFade = m._fadeDuration ?? 300; m._fadeDuration = 0; } else if (this.savedFade !== undefined) m._fadeDuration = this.savedFade;
    this.applyPlayLayout();
  }

  private applyPlayLayout() {
    const m = this.map;
    if (!m.getLayer('units')) return;
    m.setLayoutProperty('units', 'icon-allow-overlap', this.playing ? true : ['step', ['zoom'], false, 9, true]);
    const labels = this.enabled.has('unit-labels') && !this.playing;
    m.setLayoutProperty('units', 'text-field', labels ? ['step', ['zoom'], '', 9, ['get', 'name']] : '');
  }

  /**
   * Replace the area set. With blendMs > 0 the previous set stays underneath and the new one fades
   * in over it (areas + front line), via a manual opacity multiplier per frame.
   */
  /**
   * Update areas + front line. With blendMs > 0 (Play "Blend front line") the front line
   * is crossfaded WITHOUT any dip: the old line stays at full opacity while the new one
   * fades in on top (overlay source 'areasPrev', started only once its data is loaded),
   * then the old one fades out underneath, then the main source is swapped invisibly.
   * Area fills switch directly (setData keeps old tiles until the new ones are ready).
   */
  setAreas(fc: GeoJSON.FeatureCollection, blendMs = 0) {
    const m = this.map;
    this.finishBlend();
    const prev = this.data.areas;
    const front = (x: GeoJSON.FeatureCollection) => x.features.filter((f) => f.properties?.group === 'frontline');
    const sameFront = JSON.stringify(front(prev).map((f) => f.geometry)) === JSON.stringify(front(fc).map((f) => f.geometry));
    if (blendMs <= 0 || !m.getLayer('frontline-prev') || prev === EMPTY || sameFront) {
      this.set('areas', fc);
      return;
    }
    const token = ++this.blendToken;
    this.pendingAreas = fc;
    m.setPaintProperty('frontline-prev', 'line-opacity', 0);
    this.set('areasPrev', { type: 'FeatureCollection', features: front(fc) });
    const half = blendMs / 2;
    const fade = (layer: string, from: number, to: number, ms: number) => new Promise<void>((res) => {
      const t0 = performance.now();
      const tick = (now: number) => {
        if (token !== this.blendToken) return res();
        // rAF timestamps can precede t0 (frame start) -> clamp, MapLibre rejects opacities outside [0,1]
        const k = Math.max(0, Math.min(1, (now - t0) / ms));
        if (m.getLayer(layer)) m.setPaintProperty(layer, 'line-opacity', from + (to - from) * k);
        if (k >= 1) return res();
        this.blendRaf = requestAnimationFrame(tick);
      };
      this.blendRaf = requestAnimationFrame(tick);
    });
    void (async () => {
      await this.whenLoaded('areasPrev');
      if (token !== this.blendToken) return;
      await fade('frontline-prev', 0, 1, half);   // new line in, old still at 1
      if (token !== this.blendToken) return;
      await fade('frontline', 1, 0, half);        // old line out under the new one
      if (token !== this.blendToken) return;
      this.set('areas', fc);                      // main now gets the new data (still hidden)
      await this.whenLoaded('areas');
      if (token !== this.blendToken) return;
      m.setPaintProperty('frontline', 'line-opacity', 1);
      this.set('areasPrev', EMPTY);
      this.pendingAreas = null;
    })();
  }

  /** Complete a running front-line blend immediately (new day arrived, mode change, …). */
  private finishBlend() {
    if (this.blendRaf) cancelAnimationFrame(this.blendRaf);
    this.blendRaf = 0;
    this.blendToken++;
    const m = this.map;
    if (this.pendingAreas) {
      this.set('areas', this.pendingAreas);
      this.pendingAreas = null;
    }
    if (m.getLayer('frontline')) m.setPaintProperty('frontline', 'line-opacity', 1);
    if (m.getLayer('frontline-prev')) m.setPaintProperty('frontline-prev', 'line-opacity', 0);
    if (this.data.areasPrev !== EMPTY) this.set('areasPrev', EMPTY);
  }

  /** Resolves when the next load of a GeoJSON source has finished (fallback after 800 ms). */
  private whenLoaded(id: string): Promise<void> {
    const m = this.map;
    return new Promise((res) => {
      const done = () => { m.off('sourcedata', onData); clearTimeout(timer); res(); };
      const onData = (e: maplibregl.MapSourceDataEvent) => {
        if (e.sourceId === id && e.isSourceLoaded && m.isSourceLoaded(id)) done();
      };
      const timer = setTimeout(done, 800);
      m.on('sourcedata', onData);
    });
  }

  /** Re-apply layer visibility/filters (e.g. after the Play GPU layers hid MapLibre layers). */
  reapplyVisibility() {
    this.applyFilters();
  }

  /** Layers currently drawn by Play mode instead (kept hidden by applyFilters). */
  private suppressed = new Set<string>();
  /** Range mode with a real span: range-only layers (the geolocation heatmap) may show. */
  private rangeActive = false;
  /** Geolocations per side in the current range: the heatmap scales its intensity to them. */
  private heatCounts = { ru: 0, ua: 0 };
  setHeatCounts(ru: number, ua: number) {
    if (ru === this.heatCounts.ru && ua === this.heatCounts.ua) return;
    this.heatCounts = { ru, ua };
    this.applyHeatIntensity();
  }

  /**
   * Adaptive heatmap strength: more geolocations in the range -> lower intensity, so a week and a
   * year both spread over the colour ramp instead of a long range saturating into one hot band.
   */
  private applyHeatIntensity() {
    const m = this.map;
    if (!m.getLayer('geos-heat')) return;
    const n = (this.enabled.has('heat-ru') ? this.heatCounts.ru : 0) + (this.enabled.has('heat-ua') ? this.heatCounts.ua : 0);
    const s = Math.min(3, Math.max(0.08, (HEAT_REF_COUNT / Math.max(1, n)) ** HEAT_EXP));
    m.setPaintProperty('geos-heat', 'heatmap-intensity', ['interpolate', ['linear'], ['zoom'], 4, 0.16 * s, 9, 0.32 * s, 13, 0.64 * s]);
  }

  setRangeActive(on: boolean) {
    if (on === this.rangeActive) return;
    this.rangeActive = on;
    this.applyFilters();
  }
  setSuppressed(ids: string[]) {
    this.suppressed = new Set(ids);
    this.applyFilters();
  }

  isOn(id: ToggleId) {
    return this.enabled.has(id);
  }

  private sides(prefix: 'units' | 'geos' | 'areas' | 'heat'): string[] {
    const s = ['ru', 'ua', 'other'].filter((x) => this.enabled.has(`${prefix}-${x}` as ToggleId));
    return s.length ? s : ['__none__'];
  }

  private applyFilters() {
    const m = this.map;
    if (!m.getLayer('units')) return;
    const inSides = (p: 'units' | 'geos' | 'areas' | 'heat') =>
      ['in', ['get', 'side'], ['literal', this.sides(p)]] as maplibregl.ExpressionSpecification;
    const vis = (on: boolean) => (on ? 'visible' : 'none');

    m.setFilter('areas-fill', ['all', ['==', ['get', 'group'], 'area'], ['==', ['geometry-type'], 'Polygon'], inSides('areas')]);
    m.setFilter('areas-line', ['all', ['==', ['get', 'group'], 'area'], inSides('areas')]);
    m.setLayoutProperty('frontline', 'visibility', vis(this.enabled.has('frontline') && !this.suppressed.has('frontline')));
    m.setLayoutProperty('frontline-start', 'visibility', vis(this.enabled.has('frontline')));
    const refVis: [ToggleId, string[]][] = [['ref-hillshade', ['ref-hillshade']], ['ref-rivers', ['ref-rivers', 'ref-rivers-label']], ['ref-rail', ['ref-rail', 'ref-rail-hatch']], ['ref-oblasts', ['ref-oblasts-casing', 'ref-oblasts', 'ref-oblast-labels']]];
    for (const [t, ids] of refVis) for (const id of ids) if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', vis(this.enabled.has(t)));
    for (const f of FORT_TYPES) {
      const on = vis(this.enabled.has(`fort-${f}` as ToggleId));
      for (const id of [`fort-${f}-casing`, `fort-${f}`]) m.setLayoutProperty(id, 'visibility', on);
    }
    m.setLayoutProperty('changes-fill', 'visibility', vis(this.enabled.has('changes')));
    m.setFilter('geos', inSides('geos'));
    if (m.getLayer('geos-heat')) {
      // own RU / UA switches, independent of whether the geolocation dots are shown
      m.setFilter('geos-heat', inSides('heat'));
      this.applyHeatIntensity();
      m.setLayoutProperty('geos-heat', 'visibility', vis((this.enabled.has('heat-ru') || this.enabled.has('heat-ua')) && this.rangeActive));
    }
    m.setFilter('tracks', inSides('units'));
    m.setLayoutProperty('tracks', 'visibility', vis(this.enabled.has('tracks')));
    const unitsFilter: maplibregl.FilterSpecification = this.enabled.has('units-parked')
      ? inSides('units')
      : ['all', inSides('units'), ['!', ['get', 'parked']]];
    m.setFilter('units', unitsFilter);
    const sideF = ['all', ['==', ['get', 'group'], 'area'], inSides('areas')] as maplibregl.FilterSpecification;
    m.setFilter('areas-fill-prev', ['all', ['==', ['get', 'group'], 'area'], ['==', ['geometry-type'], 'Polygon'], inSides('areas')]);
    m.setFilter('areas-line-prev', sideF);
    m.setLayoutProperty('frontline-prev', 'visibility', vis(this.enabled.has('frontline') && !this.suppressed.has('frontline')));
    this.applyPlayLayout();
  }

  private install() {
    const m = this.map;
    for (const id of SOURCES) {
      if (!m.getSource(id)) m.addSource(id, { type: 'geojson', data: this.data[id] });
    }
    if (m.getLayer('units')) return;

    // Reference layers (own OpenFreeMap source, independent of the basemap) sit above the basemap
    // and below all territory/unit layers.
    if (!m.getSource('ofm')) m.addSource('ofm', { type: 'vector', url: 'https://tiles.openfreemap.org/planet' });
    if (!m.getSource('refOblasts')) m.addSource('refOblasts', { type: 'geojson', data: new URL('./data/static/oblast_lines.json', location.href).href });
    if (!m.getSource('refOblastLabels')) m.addSource('refOblastLabels', { type: 'geojson', data: new URL('./data/static/oblast_labels.json', location.href).href });
    const none = { visibility: 'none' } as const;
    this.ensureDem();
    m.addLayer({
      id: 'ref-hillshade', type: 'hillshade', source: 'dem-hs', layout: none,
      paint: { 'hillshade-shadow-color': '#473B24', 'hillshade-highlight-color': '#ffffff', 'hillshade-exaggeration': 0.5 },
    });
    m.addLayer({
      id: 'ref-rivers', type: 'line', source: 'ofm', 'source-layer': 'waterway', minzoom: 5, layout: { ...none, 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#2b7bb9', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.6, 8, 1.2, 12, 2.5], 'line-opacity': 0.9 },
    });
    m.addLayer({
      id: 'ref-rivers-label', type: 'symbol', source: 'ofm', 'source-layer': 'waterway', minzoom: 9,
      layout: { ...none, 'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']], 'text-font': ['Noto Sans Italic'], 'text-size': 11, 'text-letter-spacing': 0.08 },
      paint: { 'text-color': '#1f5f94', 'text-halo-color': '#fff', 'text-halo-width': 1.3 },
    });
    m.addLayer({
      id: 'ref-rail', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 6, layout: { ...none, 'line-join': 'round' },
      paint: { 'line-color': '#4a4a4a', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1, 10, 1.8, 14, 3] },
    });
    m.addLayer({
      id: 'ref-rail-hatch', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 6, layout: { ...none, 'line-join': 'round' },
      paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.5, 10, 0.9, 14, 1.6], 'line-dasharray': [3, 3] },
    });
    // satellite only (global state 'imagery'): dark band under the dashed border
    m.addLayer({
      id: 'ref-oblasts-casing', type: 'line', source: 'refOblasts', layout: { ...none, 'line-join': 'round' },
      filter: ['boolean', ['global-state', 'imagery'], false],
      paint: { 'line-color': '#2a1840', 'line-opacity': 0.75, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 2.6, 10, 4.8] },
    });
    m.addLayer({
      id: 'ref-oblasts', type: 'line', source: 'refOblasts', layout: { ...none, 'line-join': 'round' },
      paint: { 'line-color': '#6d4c8d', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.8, 10, 2], 'line-dasharray': [3, 2] },
    });

    // previous day's areas/front line, kept underneath while the new ones fade in (Play blend)
    m.addLayer({
      id: 'areas-fill-prev', type: 'fill', source: 'areasPrev', layout: { visibility: 'none' },
      paint: { 'fill-color': ['get', 'fill'], 'fill-opacity': ['min', ['get', 'fillOpacity'], 0.45] },
    });
    m.addLayer({
      id: 'areas-line-prev', type: 'line', source: 'areasPrev', layout: { visibility: 'none' },
      paint: { 'line-color': ['get', 'line'], 'line-width': ['get', 'width'], 'line-opacity': ['get', 'lineOpacity'] },
    });
    m.addLayer({
      id: 'areas-fill', type: 'fill', source: 'areas',
      paint: { 'fill-color': ['get', 'fill'], 'fill-opacity': ['min', ['get', 'fillOpacity'], 0.45] },
    });
    m.addLayer({
      id: 'areas-line', type: 'line', source: 'areas',
      paint: { 'line-color': ['get', 'line'], 'line-width': ['get', 'width'], 'line-opacity': ['get', 'lineOpacity'] },
    });
    // fortifications (static, own lazily loaded sources): a bright core on a dark casing, so
    // they read on light, dark and satellite basemaps alike. Colours follow the source map.
    const w = (z7: number, z13: number, z16: number): maplibregl.ExpressionSpecification =>
      ['interpolate', ['linear'], ['zoom'], 7, z7, 13, z13, 16, z16];
    const fortStyle: Record<FortType, { core: maplibregl.LineLayerSpecification['paint']; casing: maplibregl.LineLayerSpecification['paint'] }> = {
      ditches: {
        casing: { 'line-color': '#2b1d00', 'line-width': w(1.6, 3, 5), 'line-opacity': 0.8 },
        core: { 'line-color': '#ffc300', 'line-width': w(0.7, 1.6, 3) },
      },
      // dragon's teeth: cyan dots on a dark band
      teeth: {
        casing: { 'line-color': '#00323a', 'line-width': w(1.5, 2.8, 4.5), 'line-opacity': 0.8 },
        core: { 'line-color': '#00fff8', 'line-width': w(0.8, 1.8, 3), 'line-dasharray': [0.1, 1.8] },
      },
      // barbed wire: light dashes on a dark line
      wire: {
        casing: { 'line-color': '#1e1e1e', 'line-width': w(1.2, 2.2, 3.6), 'line-opacity': 0.8 },
        core: { 'line-color': '#e6e6e6', 'line-width': w(0.5, 1, 1.6), 'line-dasharray': [2.5, 1.5] },
      },
    };
    for (const f of FORT_TYPES) {
      const src = `fort-${f}`;
      // data is only fetched once the toggle is on (loadForts); a style switch re-installs it
      if (!m.getSource(src)) {
        m.addSource(src, { type: 'geojson', data: this.fortLoaded.has(f) ? this.fortUrl(f) : EMPTY, attribution: FORT_ATTRIBUTION, tolerance: 0.5 });
      }
      m.addLayer({ id: `${src}-casing`, type: 'line', source: src, minzoom: 7, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: fortStyle[f].casing });
      m.addLayer({ id: src, type: 'line', source: src, minzoom: 7, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: fortStyle[f].core });
    }
    this.loadForts(); // toggles switched on before the style was ready
    m.addLayer({
      id: 'changes-fill', type: 'fill', source: 'changes',
      paint: {
        'fill-color': ['match', ['get', 'kind'], 'ru-gain', '#ff1744', '#00b0ff'],
        'fill-opacity': 0.55,
        'fill-outline-color': ['match', ['get', 'kind'], 'ru-gain', '#b71c1c', '#01579b'],
      },
    });
    // range mode: front line at the start of the range (thin dashed red, under the current one)
    m.addLayer({
      id: 'frontline-start', type: 'line', source: 'frontlineStart',
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: {
        'line-color': '#b71c1c',
        'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.6, 12, 3],
        'line-dasharray': [3, 2],
        'line-opacity': 1,
      },
    });
    m.addLayer({
      id: 'frontline-prev', type: 'line', source: 'areasPrev',
      filter: ['==', ['get', 'group'], 'frontline'],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ['get', 'line'], 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.5, 12, 4] },
    });
    // satellite basemaps: bright red front line (global state 'imagery', see setImagery)
    m.setGlobalStateProperty('imagery', this.imagery);
    m.addLayer({
      id: 'frontline', type: 'line', source: 'areas',
      filter: ['==', ['get', 'group'], 'frontline'],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': ['case', ['boolean', ['global-state', 'imagery'], false], '#ff1f1f', ['get', 'line']],
        'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.5, 12, 4],
      },
    });
    if (m.getLayer('frontline-prev')) m.moveLayer('frontline-prev'); // re-placed below 'tracks' right after
    m.addLayer({
      id: 'tracks', type: 'line', source: 'tracks',
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': ['match', ['get', 'side'], 'ru', RU, UA],
        'line-width': 1.5, 'line-dasharray': [2, 1.5], 'line-opacity': 0.8,
      },
    });
    // range mode: density of all geolocations in the range (below the dots)
    m.addLayer({
      id: 'geos-heat', type: 'heatmap', source: 'geos', layout: { visibility: 'none' },
      paint: {
        'heatmap-weight': 1,
        'heatmap-radius': ['interpolate', ['exponential', 1.6], ['zoom'], 4, 6, 7, 12, 10, 22, 13, 40],
        // heatmap-intensity is set by applyHeatIntensity() from the number of geolocations in the range
        // long multi-hue ramp (blue → green → yellow → red → dark red) so density levels stay distinguishable
        'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'],
          0, 'rgba(0,0,0,0)', 0.02, 'rgba(65,105,225,0.35)', 0.08, 'rgba(0,160,255,0.6)', 0.18, 'rgb(0,200,190)',
          0.3, 'rgb(110,215,60)', 0.45, 'rgb(240,225,40)', 0.6, 'rgb(255,155,20)', 0.75, 'rgb(240,60,30)',
          0.9, 'rgb(175,0,60)', 1, 'rgb(110,0,70)'],
        // fade when zoomed in so the individual dots stay readable
        'heatmap-opacity': ['interpolate', ['linear'], ['zoom'], 8, 0.8, 13, 0.45],
      },
    });
    m.addLayer({
      id: 'geos', type: 'circle', source: 'geos',
      paint: {
        'circle-color': ['match', ['get', 'side'], 'ru', RU, UA],
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 2, 10, 4, 14, 7],
        'circle-opacity': ['get', 'alpha'],
        'circle-stroke-color': '#fff', 'circle-stroke-width': 0.5,
        'circle-stroke-opacity': ['get', 'alpha'],
      },
    });
    // ring around the selected geolocation (above the dots, below unit symbols)
    m.addLayer({
      id: 'sel-geo', type: 'circle', source: 'selgeo',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 8, 10, 11, 14, 15],
        'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#2455c3', 'circle-stroke-width': 3,
      },
    });
    // track of the clicked unit: line through all positions, dots + dates per stop;
    // positions after the displayed day are dimmed ("future": true)
    m.addLayer({
      id: 'sel-line', type: 'line', source: 'selected',
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': ['get', 'color'], 'line-width': 3,
        'line-opacity': ['case', ['get', 'future'], 0.35, 0.95],
      },
    });
    m.addLayer({
      id: 'sel-pts', type: 'circle', source: 'selected',
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        // current stop: big, filled, white ring; rename stop: filled, black ring; others: hollow
        'circle-radius': ['case', ['get', 'current'], 9, ['get', 'renamed'], 6, 4.5],
        'circle-color': ['case', ['any', ['get', 'current'], ['get', 'renamed']], ['get', 'color'], '#fff'],
        'circle-stroke-color': ['case', ['get', 'current'], '#fff', ['get', 'renamed'], '#000', ['get', 'color']],
        'circle-stroke-width': ['case', ['get', 'current'], 3, ['get', 'renamed'], 2.5, 2],
        'circle-opacity': ['case', ['get', 'future'], 0.4, 1],
        'circle-stroke-opacity': ['case', ['get', 'future'], 0.4, 1],
      },
    });
    m.addLayer({
      id: 'sel-labels', type: 'symbol', source: 'selected', minzoom: 6,
      filter: ['all', ['==', ['geometry-type'], 'Point'],
        ['any', ['get', 'renamed'], ['get', 'current'], ['>=', ['zoom'], 8]]],
      layout: {
        'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 10, 'text-max-width': 14,
        // rename stops always labelled (from z6), plain stops from z8
        'symbol-sort-key': ['case', ['get', 'renamed'], 0, 1],
        // only one unit's track is shown at a time: never hide its labels
        'text-allow-overlap': true,
        'text-offset': [0, -1.2], 'text-anchor': 'bottom', 'text-optional': true,
      },
      paint: {
        'text-color': '#333', 'text-halo-color': '#fff', 'text-halo-width': 1.4,
        'text-opacity': ['case', ['get', 'future'], 0.5, 1],
      },
    });
    m.addLayer({
      id: 'units', type: 'symbol', source: 'units',
      layout: {
        'icon-image': ['concat', 'sidc:', ['get', 'sidc']],
        'icon-size': ['interpolate', ['linear'], ['zoom'], 5, 0.35, 7, 0.5, 9, 0.8, 13, 1.1],
        'icon-allow-overlap': ['step', ['zoom'], false, 9, true],
        'icon-padding': 0,
        'text-field': '', // set by applyPlayLayout (labels are a toggle, hidden while playing)
        'text-font': ['Noto Sans Regular'], // served by the OpenFreeMap glyph endpoint
        'text-size': 11, 'text-offset': [0, 1.4], 'text-anchor': 'top', 'text-optional': true,
        'symbol-sort-key': ['get', 'rank'],
      },
      paint: {
        'text-color': '#222', 'text-halo-color': '#fff', 'text-halo-width': 1.2,
        // units parked in the "position unknown" sea boxes are faded
        // 'opacity' (0..1) is animated in Play mode (fade in/out of appearing/disappearing units)
        'icon-opacity': ['*', ['coalesce', ['get', 'opacity'], 1], ['case', ['get', 'parked'], 0.45, 1]],
        'text-opacity': ['*', ['coalesce', ['get', 'opacity'], 1], ['case', ['get', 'parked'], 0.5, 1]],
      },
    });
    // oblast names above the territory fills, below tracks/units
    m.addLayer({
      id: 'ref-oblast-labels', type: 'symbol', source: 'refOblastLabels', minzoom: 5, maxzoom: 9, layout: {
        visibility: 'none', 'text-field': ['upcase', ['get', 'name']], 'text-font': ['Noto Sans Regular'], 'text-size': 10,
        'text-letter-spacing': 0.12, 'text-max-width': 8,
      },
      paint: { 'text-color': '#6d4c8d', 'text-halo-color': '#fff', 'text-halo-width': 1.4, 'text-opacity': 0.85 },
    }, 'tracks');
    // the selected track draws above all unit symbols
    // selected track: line + stop dots BELOW the unit symbols (so the unit stays clickable / right-clickable),
    // only the date labels on top so they stay readable
    for (const id of ['sel-line', 'sel-pts']) m.moveLayer(id, 'units');
    m.moveLayer('sel-labels');
    this.applyFilters();
    this.applyRefFilters();
    this.applyTheme();
    this.applyTerrain();
  }
}
