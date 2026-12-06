/**
 * Rendering for Play mode while playing:
 *  - units: a MapLibre custom WebGL layer (UnitsGLLayer) updated every animation frame
 *    (no GeoJSON worker round-trip → no stutter);
 *  - front line: a small dedicated GeoJSON source ('frontMorph') updated per frame with the
 *    morphed line(s) — only one or two lines, so re-tiling is cheap.
 * While playing, the MapLibre 'units' / 'frontline' layers are hidden; when paused they show
 * the exact state again (with clicks, labels, filters). Everything is drawn into the map's own
 * canvas and layer stack, so screenshots/recordings include it.
 *
 * (deck.gl was tried first, but its interleaved mode reads MapLibre internals that changed in
 * MapLibre 6 — `transform._nearZ` — and threw every frame.)
 */
import type * as maplibregl from 'maplibre-gl';
import { UnitsGLLayer, type GLUnit } from './unitsGL';
import type { AnimItem } from './unitAnim';

export interface FrontPath { path: Float64Array; color: string; alpha: number }

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

export class PlayRenderer {
  private gl: UnitsGLLayer;
  private active = false;
  private opts = { units: true, front: true };

  constructor(private map: maplibregl.Map, private onUnitClick: (uid: number) => void) {
    const dark = () => {
      const t = document.documentElement.dataset.theme;
      return t === 'dark';
    };
    this.gl = new UnitsGLLayer(dark);
    // re-install after basemap switches (setStyle removes custom layers and sources);
    // registered after OverlayLayers, so the app's layers already exist when this runs
    map.on('style.load', () => this.install());
    this.install();
    map.on('click', (e) => {
      if (!this.active || !this.opts.units) return;
      const uid = this.gl.pick(e.point);
      if (uid !== null) this.onUnitClick(uid);
    });
  }

  private install(): void {
    const m = this.map;
    if (!m.getLayer('units')) return; // app overlays not installed yet; style.load will call again
    if (!m.getSource('frontMorph')) m.addSource('frontMorph', { type: 'geojson', data: EMPTY });
    if (!m.getLayer('front-morph')) {
      m.addLayer({
        id: 'front-morph', type: 'line', source: 'frontMorph',
        layout: { 'line-join': 'round', 'line-cap': 'round', visibility: 'none' },
        paint: {
          // satellite basemaps: bright red (see OverlayLayers.setImagery)
          'line-color': ['case', ['boolean', ['global-state', 'imagery'], false], '#ff1f1f', ['get', 'color']],
          'line-opacity': ['get', 'alpha'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.5, 12, 4],
        },
      }, m.getLayer('tracks') ? 'tracks' : undefined);
    }
    if (!m.getLayer(this.gl.id)) m.addLayer(this.gl, m.getLayer('sel-line') ? 'sel-line' : undefined);
    this.applyVisibility();
  }

  private applyVisibility(): void {
    const m = this.map;
    const vis = (id: string, show: boolean) => { if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', show ? 'visible' : 'none'); };
    const u = this.active && this.opts.units;
    const f = this.active && this.opts.front;
    vis('units', !u);
    if (f) { vis('frontline', false); vis('frontline-prev', false); }
    vis('front-morph', f);
    if (!u) this.gl.setUnits([], 0);
    if (!f) (m.getSource('frontMorph') as maplibregl.GeoJSONSource | undefined)?.setData(EMPTY);
  }

  /** Enable/disable play rendering (the caller restores MapLibre front-line visibility on stop). */
  setActive(on: boolean, opts: { units: boolean; front: boolean }): void {
    this.active = on;
    this.opts = opts;
    this.applyVisibility();
  }

  setUnits(items: AnimItem[], n: number): void {
    if (this.active && this.opts.units) this.gl.setUnits(items as GLUnit[], n);
  }

  setFront(paths: FrontPath[]): void {
    if (!this.active || !this.opts.front) return;
    const features: GeoJSON.Feature[] = paths.map((p) => {
      const coords: number[][] = new Array(p.path.length / 2);
      for (let i = 0; i < coords.length; i++) coords[i] = [p.path[2 * i], p.path[2 * i + 1]];
      return { type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: { color: p.color, alpha: p.alpha } };
    });
    (this.map.getSource('frontMorph') as maplibregl.GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features });
  }

  /** Kept for API compatibility with the per-frame loop (the GL layer repaints on setUnits). */
  push(): void { /* no-op */ }
}
