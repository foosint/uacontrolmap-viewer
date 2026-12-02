import * as maplibregl from 'maplibre-gl';
import { bearing, cumulative, formatDistance, type LngLat } from './geo';
import { iconById, markerImageData, MARKER_IMAGE_PX } from './icons';
import type { DrawingStore } from './store';

/** A transient, not-yet-committed drawing (measure in progress, arrow being dragged). */
export interface Draft {
  kind: 'measure' | 'arrow' | 'shape';
  coords: LngLat[];
  color: string;
  width: number;
  /** Optional live label (e.g. circle radius). */
  label?: { at: LngLat; text: string };
}

interface Label { at: LngLat; text: string; total: boolean; removeId?: string }

const SRC_LINES = 'uacm-lines';
const SRC_HEADS = 'uacm-heads';
const SRC_PTS = 'uacm-pts';
const SRC_FILL = 'uacm-fills';
const SRC_TEXT = 'uacm-texts';
const SRC_MARK = 'uacm-marks';
const LAYERS = ['uacm-fill', 'uacm-sel', 'uacm-casing', 'uacm-line', 'uacm-pts', 'uacm-heads', 'uacm-markers', 'uacm-textbox', 'uacm-text'] as const;
const TEXT_FONT = ['Noto Sans Bold'];
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

/** Renders the store (+ one draft) as map layers on top, and measurement labels as HTML markers. */
export class DrawingsView {
  private draft: Draft | null = null;
  private selectedId: string | null = null;
  private heads = new Set<string>();
  private markImgs = new Set<string>(); // `${icon}|${color}`
  private markers: Array<{ marker: maplibregl.Marker; el: HTMLElement }> = [];

  constructor(private map: maplibregl.Map, private store: DrawingStore) {
    store.onChange(() => this.render());
    map.on('style.load', () => {
      this.install();
      // The app re-adds its own overlays on style.load too; make sure we end up on top.
      queueMicrotask(() => this.raise());
      map.once('idle', () => this.raise());
    });
    if (map.isStyleLoaded()) this.install();
  }

  setSelected(id: string | null): void {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.render();
  }

  setDraft(d: Draft | null): void {
    this.draft = d;
    this.render();
  }

  /** Move all drawing layers to the top of the stack. */
  raise(): void {
    for (const id of LAYERS) if (this.map.getLayer(id)) this.map.moveLayer(id);
  }

  private install(): void {
    const m = this.map;
    for (const s of [SRC_LINES, SRC_HEADS, SRC_PTS, SRC_FILL, SRC_TEXT, SRC_MARK]) {
      if (!m.getSource(s)) m.addSource(s, { type: 'geojson', data: EMPTY });
    }
    for (const c of this.heads) this.addHeadImage(c);
    this.addBoxImages();
    for (const k of this.markImgs) { const [i, c] = k.split('|'); this.addMarkerImage(i, c); }
    if (!m.getLayer('uacm-casing')) {
      m.addLayer({
        id: 'uacm-fill', type: 'fill', source: SRC_FILL,
        paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.2 },
      });
      m.addLayer({
        id: 'uacm-sel', type: 'line', source: SRC_LINES, filter: ['==', ['get', 'sel'], 1],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#2f80ff', 'line-opacity': 0.45, 'line-width': ['+', ['get', 'width'], 10] },
      });
      m.addLayer({
        id: 'uacm-casing', type: 'line', source: SRC_LINES,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-opacity': 0.75, 'line-width': ['+', ['get', 'width'], 3] },
      });
      m.addLayer({
        id: 'uacm-line', type: 'line', source: SRC_LINES,
        layout: { 'line-cap': 'butt', 'line-join': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'] },
      });
      m.addLayer({
        id: 'uacm-pts', type: 'circle', source: SRC_PTS,
        paint: { 'circle-radius': 4, 'circle-color': '#ffffff', 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': 2 },
      });
      m.addLayer({
        id: 'uacm-heads', type: 'symbol', source: SRC_HEADS,
        layout: {
          'icon-image': ['concat', 'uacm-head-', ['get', 'color']],
          'icon-rotate': ['get', 'bearing'],
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-size': ['/', ['get', 'width'], 5],
        },
      });
      m.addLayer({
        id: 'uacm-markers', type: 'symbol', source: SRC_MARK,
        layout: {
          'icon-image': ['get', 'img'],
          'icon-size': ['get', 'scale'],
          'icon-anchor': ['get', 'anchor'],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'text-field': ['get', 'label'],
          'text-font': TEXT_FONT,
          'text-size': 13,
          'text-anchor': 'top',
          'text-offset': ['get', 'toff'],
          'text-max-width': 100,
          'text-optional': true,
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: { 'text-color': ['get', 'color'], 'text-halo-color': ['get', 'halo'], 'text-halo-width': 2 },
      });
      m.addLayer({
        id: 'uacm-textbox', type: 'symbol', source: SRC_TEXT, filter: ['==', ['get', 'bg'], 'box'],
        layout: {
          'text-field': ['get', 'text'],
          'text-font': TEXT_FONT,
          'text-size': ['get', 'size'],
          'text-anchor': 'left',
          'text-justify': 'left',
          'text-max-width': 100,
          'text-allow-overlap': true,
          'text-ignore-placement': true,
          'icon-image': ['get', 'box'],
          'icon-text-fit': 'both',
          'icon-text-fit-padding': [3, 7, 3, 7],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
        paint: { 'text-color': ['get', 'color'] },
      });
      m.addLayer({
        id: 'uacm-text', type: 'symbol', source: SRC_TEXT, filter: ['!=', ['get', 'bg'], 'box'],
        layout: {
          'text-field': ['get', 'text'],
          'text-font': TEXT_FONT,
          'text-size': ['get', 'size'],
          'text-anchor': 'left',
          'text-justify': 'left',
          'text-max-width': 100,
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: { 'text-color': ['get', 'color'], 'text-halo-color': ['get', 'halo'], 'text-halo-width': 2 },
      });
    }
    this.render();
  }

  /** 9-slice rounded rectangles (light / dark) used behind boxed text. */
  private addBoxImages(): void {
    const mk = (id: string, fill: string, stroke: string) => {
      if (this.map.hasImage(id)) return;
      const cv = document.createElement('canvas');
      cv.width = cv.height = 24;
      const g = cv.getContext('2d')!;
      g.beginPath();
      g.roundRect(1, 1, 22, 22, 7);
      g.fillStyle = fill;
      g.fill();
      g.lineWidth = 1.5;
      g.strokeStyle = stroke;
      g.stroke();
      this.map.addImage(id, g.getImageData(0, 0, 24, 24), { pixelRatio: 2, stretchX: [[9, 15]], stretchY: [[9, 15]], content: [8, 8, 16, 16] });
    };
    mk('uacm-box-light', 'rgba(255,255,255,0.94)', 'rgba(0,0,0,0.35)');
    mk('uacm-box-dark', 'rgba(28,35,48,0.92)', 'rgba(255,255,255,0.55)');
  }

  private addMarkerImage(icon: string, color: string): void {
    const id = `uacm-mk-${icon}-${color}`;
    if (!this.map.hasImage(id)) this.map.addImage(id, markerImageData(icon, color), { pixelRatio: 2 });
  }

  /** Triangle pointing north, drawn once per colour via canvas. */
  private addHeadImage(color: string): void {
    const id = `uacm-head-${color}`;
    if (this.map.hasImage(id)) return;
    const s = 56;
    const cv = document.createElement('canvas');
    cv.width = cv.height = s;
    const g = cv.getContext('2d')!;
    g.beginPath();
    g.moveTo(s / 2, 4);
    g.lineTo(s - 6, s - 6);
    g.lineTo(6, s - 6);
    g.closePath();
    g.lineJoin = 'round';
    g.lineWidth = 5;
    g.strokeStyle = '#ffffff';
    g.stroke();
    g.fillStyle = color;
    g.fill();
    this.map.addImage(id, g.getImageData(0, 0, s, s), { pixelRatio: 2 });
  }

  /** Bearing of the final stretch, ignoring points closer than ~3 px to the tip. */
  private headBearing(coords: readonly LngLat[]): number {
    const end = coords[coords.length - 1];
    const pe = this.map.project(end);
    let from = coords[0];
    for (let i = coords.length - 2; i >= 0; i--) {
      const p = this.map.project(coords[i]);
      if (Math.hypot(p.x - pe.x, p.y - pe.y) >= 3) { from = coords[i]; break; }
    }
    return bearing(from, end);
  }

  private render(): void {
    const m = this.map;
    if (!m.getSource(SRC_LINES)) return;
    const lines: GeoJSON.Feature[] = [];
    const heads: GeoJSON.Feature[] = [];
    const pts: GeoJSON.Feature[] = [];
    const fills: GeoJSON.Feature[] = [];
    const texts: GeoJSON.Feature[] = [];
    const marks: GeoJSON.Feature[] = [];
    const labels: Label[] = [];

    const add = (kind: string, coords: LngLat[], color: string, width: number, removeId?: string, sel = false, fill = true) => {
      if (coords.length < 2) {
        if (kind === 'measure' && coords.length === 1) pts.push(pt(coords[0], color));
        return;
      }
      lines.push({ type: 'Feature', properties: { color, width, sel: sel ? 1 : 0 }, geometry: { type: 'LineString', coordinates: coords } });
      if (kind === 'shape') {
        if (fill) fills.push({ type: 'Feature', properties: { color }, geometry: { type: 'Polygon', coordinates: [coords] } });
      } else if (kind === 'arrow') {
        this.heads.add(color);
        this.addHeadImage(color);
        heads.push({
          type: 'Feature',
          properties: { color, width, bearing: this.headBearing(coords) },
          geometry: { type: 'Point', coordinates: coords[coords.length - 1] },
        });
      } else {
        for (const c of coords) pts.push(pt(c, color));
        labels.push(...measureLabels(coords, removeId));
      }
    };

    for (const d of this.store.all()) {
      if (d.hidden) continue;
      if (d.kind === 'text' && d.text) {
        texts.push({
          type: 'Feature',
          properties: {
            text: d.text.text, size: d.text.size, color: d.color, halo: haloFor(d.color),
            bg: d.text.bg, box: haloFor(d.color) === '#ffffff' ? 'uacm-box-light' : 'uacm-box-dark',
          },
          geometry: { type: 'Point', coordinates: d.coords[0] },
        });
      } else if (d.kind === 'marker' && d.marker) {
        this.markImgs.add(`${d.marker.icon}|${d.color}`);
        this.addMarkerImage(d.marker.icon, d.color);
        const def = iconById(d.marker.icon);
        const px = (MARKER_IMAGE_PX / 2);
        marks.push({
          type: 'Feature',
          properties: {
            img: `uacm-mk-${d.marker.icon}-${d.color}`, scale: d.marker.size / px, anchor: def.anchor,
            label: d.label ?? '', color: d.color, halo: haloFor(d.color),
            toff: [0, def.anchor === 'bottom' ? 0.25 : d.marker.size / 2 / 13 + 0.15],
          },
          geometry: { type: 'Point', coordinates: d.coords[0] },
        });
      } else {
        add(d.kind, d.coords, d.color, d.width, d.id, d.id === this.selectedId, d.fill !== false);
      }
    }
    if (this.draft) {
      add(this.draft.kind, this.draft.coords, this.draft.color, this.draft.width);
      if (this.draft.label) labels.push({ at: this.draft.label.at, text: this.draft.label.text, total: true });
    }

    const set = (id: string, f: GeoJSON.Feature[]) =>
      (m.getSource(id) as maplibregl.GeoJSONSource).setData({ type: 'FeatureCollection', features: f });
    set(SRC_LINES, lines);
    set(SRC_HEADS, heads);
    set(SRC_PTS, pts);
    set(SRC_FILL, fills);
    set(SRC_TEXT, texts);
    set(SRC_MARK, marks);
    this.syncLabels(labels);
  }

  private syncLabels(labels: Label[]): void {
    while (this.markers.length > labels.length) this.markers.pop()!.marker.remove();
    labels.forEach((l, i) => {
      let slot = this.markers[i];
      if (!slot) {
        const el = document.createElement('div');
        for (const ev of ['mousedown', 'pointerdown', 'touchstart', 'dblclick', 'click']) {
          el.addEventListener(ev, (e) => e.stopPropagation());
        }
        slot = { el, marker: new maplibregl.Marker({ element: el, anchor: 'top-left', offset: [8, 6] }).setLngLat(l.at).addTo(this.map) };
        this.markers.push(slot);
      }
      slot.marker.setLngLat(l.at);
      slot.el.className = l.total ? 'tl-label tl-label-total' : 'tl-label';
      slot.el.replaceChildren(document.createTextNode(l.text));
      if (l.removeId) {
        const id = l.removeId;
        const x = document.createElement('button');
        x.type = 'button';
        x.className = 'tl-label-x';
        x.title = 'Remove this measurement';
        x.textContent = '×';
        x.addEventListener('click', () => this.store.remove(id));
        slot.el.appendChild(x);
      }
    });
  }
}

const pt = (c: LngLat, color: string): GeoJSON.Feature =>
  ({ type: 'Feature', properties: { color }, geometry: { type: 'Point', coordinates: c } });

/** Cumulative label at each inner vertex, and a total label at the end. */
function measureLabels(coords: readonly LngLat[], removeId?: string): Label[] {
  const cum = cumulative(coords);
  const out: Label[] = [];
  for (let i = 1; i < coords.length - 1; i++) out.push({ at: coords[i], text: formatDistance(cum[i]), total: false });
  const last = coords.length - 1;
  out.push({ at: coords[last], text: `Total ${formatDistance(cum[last])}`, total: true, removeId });
  return out;
}

/** Contrasting halo for a #rrggbb text colour. */
function haloFor(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.6 ? '#1c2330' : '#ffffff';
}
