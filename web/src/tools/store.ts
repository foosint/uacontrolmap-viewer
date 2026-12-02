import { controlPointsFromCoords, curveCoords, freehandCoords, shapeRing, type CurveParams, type LngLat, type ShapeParams } from './geo';

export type DrawingKind = 'measure' | 'arrow' | 'shape' | 'text' | 'marker';

export type TextBg = 'none' | 'box';
export interface TextParams { text: string; size: number; bg: TextBg }
export interface MarkerParams { icon: string; size: number }

export interface Drawing {
  id: string;
  kind: DrawingKind;
  /** Derived geometry: polyline (measure/arrow), closed ring (shape) or [anchor] (text). */
  coords: LngLat[];
  color: string;
  width: number;
  /** Editable straight/curved arrow parameters (coords derive from these). */
  curve?: CurveParams;
  /** Editable circle/rectangle/square parameters (coords derive from these). */
  shape?: ShapeParams;
  /** Freehand arrow control points (geometry is the smoothed spline through them). */
  freehand?: { pts: LngLat[] };
  text?: TextParams;
  marker?: MarkerParams;
  /** Fill on/off for shapes (default on). */
  fill?: boolean;
  /** List name; for markers also the label drawn under the icon. */
  label?: string;
  hidden?: boolean;
}

export const STORAGE_KEY = 'uacm.drawings.v2';
const LEGACY_KEY = 'uacm.drawings.v1';
const MAX_UNDO = 50;
export const DEFAULT_ARROW_COLOR = '#d32f2f';
export const MEASURE_COLOR = '#e65100';
export const MEASURE_WIDTH = 3;
/** Text size (px) for each width option (S/M/L). */
export const TEXT_SIZES: Readonly<Record<number, number>> = { 3: 14, 5: 18, 8: 24 };
export const textSizeFor = (width: number): number => TEXT_SIZES[width] ?? Math.round(10 + width * 1.7);
/** Marker icon size (px) for each width option (S/M/L). */
export const markerSizeFor = (width: number): number => ({ 3: 22, 5: 32, 8: 44 } as Record<number, number>)[width] ?? Math.round(14 + width * 3.8);

const HEX = /^#[0-9a-f]{6}$/i;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
let seq = 0;
const newId = () => `d${Date.now().toString(36)}${(seq++).toString(36)}`;

type Patch = Partial<Pick<Drawing, 'coords' | 'color' | 'width' | 'curve' | 'shape' | 'freehand' | 'text' | 'marker' | 'fill' | 'label' | 'hidden'>>;

/** In-memory drawings (immutable items), persisted to localStorage as a GeoJSON FeatureCollection. */
export class DrawingStore {
  private items: Drawing[] = [];
  private listeners: Array<() => void> = [];
  private history: Drawing[][] = [];

  constructor() { this.load(); }

  all(): readonly Drawing[] { return this.items; }
  get(id: string): Drawing | undefined { return this.items.find((d) => d.id === id); }

  /** Subscribe to changes; returns an unsubscribe function. */
  onChange(fn: () => void): () => void {
    this.listeners.push(fn);
    return () => { this.listeners = this.listeners.filter((l) => l !== fn); };
  }

  /** Push an undo snapshot (items are immutable, so a shallow copy suffices). */
  checkpoint(): void {
    this.history.push(this.items.slice());
    if (this.history.length > MAX_UNDO) this.history.shift();
  }

  /** Drop the newest snapshot (a checkpoint that turned out to be unnecessary). */
  discardCheckpoint(): void { this.history.pop(); }

  undo(): boolean {
    const prev = this.history.pop();
    if (!prev) return false;
    this.items = prev;
    this.changed();
    return true;
  }

  /** Patch a drawing; new curve/shape params re-derive coords. Pass record=false during drags. */
  update(id: string, patch: Patch, record = true): void {
    const i = this.items.findIndex((d) => d.id === id);
    if (i < 0) return;
    const next: Drawing = { ...this.items[i], ...patch };
    if (patch.curve) next.coords = curveCoords(patch.curve);
    if (patch.shape) next.coords = shapeRing(patch.shape);
    if (patch.freehand) next.coords = freehandCoords(patch.freehand.pts);
    if (record) this.checkpoint();
    this.items = this.items.slice();
    this.items[i] = next;
    this.changed();
  }

  add(d: Omit<Drawing, 'id'>): Drawing {
    this.checkpoint();
    const item = { ...d, id: newId() };
    this.items = [...this.items, item];
    this.changed();
    return item;
  }

  remove(id: string): void {
    if (!this.items.some((d) => d.id === id)) return;
    this.checkpoint();
    this.items = this.items.filter((d) => d.id !== id);
    this.changed();
  }

  /** Removes the most recent drawing of a kind. */
  removeLast(kind: DrawingKind): boolean {
    for (let i = this.items.length - 1; i >= 0; i--) {
      if (this.items[i].kind === kind) {
        this.checkpoint();
        this.items = this.items.filter((_, j) => j !== i);
        this.changed();
        return true;
      }
    }
    return false;
  }

  /** Show or hide every drawing at once. */
  setHidden(hidden: boolean): void {
    if (!this.items.length) return;
    this.items = this.items.map((d) => ({ ...d, hidden: hidden || undefined }));
    this.changed();
  }

  clear(): void {
    if (!this.items.length) return;
    this.checkpoint();
    this.items = [];
    this.changed();
  }

  toGeoJSON(): GeoJSON.FeatureCollection {
    return {
      type: 'FeatureCollection',
      features: this.items.map((d): GeoJSON.Feature => {
        const common = { color: d.color, width: d.width, ...(d.label ? { label: d.label } : {}), ...(d.hidden ? { hidden: true } : {}) };
        if (d.kind === 'text' && d.text) {
          return {
            type: 'Feature',
            properties: { kind: 'text', text: d.text.text, size: d.text.size, bg: d.text.bg, ...common },
            geometry: { type: 'Point', coordinates: d.coords[0] },
          };
        }
        if (d.kind === 'marker' && d.marker) {
          return {
            type: 'Feature',
            properties: { kind: 'marker', icon: d.marker.icon, size: d.marker.size, ...common },
            geometry: { type: 'Point', coordinates: d.coords[0] },
          };
        }
        if (d.kind === 'shape' && d.shape) {
          const s = d.shape;
          const params = s.type === 'circle'
            ? { shape: 'circle', center: s.center, radiusM: s.radiusM }
            : { shape: s.type, p0: s.p0, p1: s.p1 };
          return { type: 'Feature', properties: { kind: 'shape', ...params, fill: d.fill !== false, ...common }, geometry: { type: 'Polygon', coordinates: [d.coords] } };
        }
        const props = d.curve
          ? { kind: d.kind, shape: 'curve', p0: d.curve.p0, p1: d.curve.p1, c: d.curve.c, ...common }
          : d.freehand
            ? { kind: d.kind, shape: 'freehand', pts: d.freehand.pts, ...common }
            : { kind: d.kind, ...common };
        return { type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: d.coords } };
      }),
    };
  }

  /** Appends supported features from a FeatureCollection/Feature; returns how many were added. */
  importGeoJSON(json: unknown): number {
    const feats: unknown[] = [];
    const j = json as { type?: string; features?: unknown[] } | null;
    if (j?.type === 'FeatureCollection' && Array.isArray(j.features)) feats.push(...j.features);
    else if (j?.type === 'Feature') feats.push(j);
    const added: Drawing[] = [];
    for (const f of feats) {
      const d = parseFeature(f);
      if (d) added.push({ ...d, id: newId() });
    }
    if (added.length) {
      this.checkpoint();
      this.items = [...this.items, ...added];
      this.changed();
    }
    return added.length;
  }

  private changed(): void {
    this.save();
    for (const fn of this.listeners.slice()) fn();
  }

  private save(): void {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.toGeoJSON())); } catch { /* storage unavailable */ }
  }

  private load(): void {
    try {
      let raw = localStorage.getItem(STORAGE_KEY);
      const legacy = raw === null;
      if (legacy) raw = localStorage.getItem(LEGACY_KEY); // v1: plain polylines -> freehand arrows
      if (!raw) return;
      const j = JSON.parse(raw) as { features?: unknown[] };
      for (const f of j.features ?? []) {
        const d = parseFeature(f);
        if (d) this.items.push({ ...d, id: newId() });
      }
      if (legacy && this.items.length) this.save();
    } catch { /* corrupt or unavailable: start empty */ }
  }
}

function ll(v: unknown): LngLat | null {
  return Array.isArray(v) && isNum(v[0]) && isNum(v[1]) && Math.abs(v[1]) <= 90 ? [v[0], v[1]] : null;
}

function parseFeature(f: unknown): Omit<Drawing, 'id'> | null {
  const feat = f as { geometry?: { type?: string; coordinates?: unknown }; properties?: Record<string, unknown> | null };
  const g = feat?.geometry;
  if (!g) return null;
  const p = feat.properties ?? {};
  const kind: DrawingKind = p.kind === 'measure' ? 'measure' : p.kind === 'shape' ? 'shape' : p.kind === 'text' ? 'text' : p.kind === 'marker' ? 'marker' : 'arrow';
  const color = typeof p.color === 'string' && HEX.test(p.color) ? p.color.toLowerCase()
    : kind === 'measure' ? MEASURE_COLOR : DEFAULT_ARROW_COLOR;
  const width = isNum(p.width) ? Math.max(1, Math.min(20, p.width)) : kind === 'measure' ? MEASURE_WIDTH : 5;
  const meta = {
    ...(typeof p.label === 'string' && p.label ? { label: p.label.slice(0, 200) } : {}),
    ...(p.hidden === true ? { hidden: true } : {}),
  };

  if (kind === 'text') {
    const at = g.type === 'Point' ? ll(g.coordinates) : null;
    if (!at || typeof p.text !== 'string' || !p.text.trim()) return null;
    const size = isNum(p.size) ? Math.max(8, Math.min(64, p.size)) : textSizeFor(width);
    const bg: TextBg = p.bg === 'box' ? 'box' : 'none';
    return { kind, coords: [at], color, width, text: { text: p.text.slice(0, 500), size, bg }, ...meta };
  }
  if (kind === 'marker') {
    const at = g.type === 'Point' ? ll(g.coordinates) : null;
    if (!at) return null;
    const icon = typeof p.icon === 'string' && /^[a-z]{2,12}$/.test(p.icon) ? p.icon : 'pin';
    const size = isNum(p.size) ? Math.max(12, Math.min(80, p.size)) : markerSizeFor(width);
    return { kind, coords: [at], color, width, marker: { icon, size }, ...meta };
  }
  if (kind === 'shape') {
    let shape: ShapeParams | null = null;
    if (p.shape === 'circle') {
      const center = ll(p.center);
      if (center && isNum(p.radiusM) && p.radiusM > 0) shape = { type: 'circle', center, radiusM: p.radiusM };
    } else if (p.shape === 'rect' || p.shape === 'square') {
      const p0 = ll(p.p0);
      const p1 = ll(p.p1);
      if (p0 && p1) shape = { type: p.shape, p0, p1 };
    }
    return shape ? { kind, coords: shapeRing(shape), color, width, shape, fill: p.fill !== false, ...meta } : null;
  }

  if (g.type !== 'LineString' || !Array.isArray(g.coordinates)) return null;
  if (kind === 'arrow' && p.shape === 'curve') {
    const p0 = ll(p.p0);
    const p1 = ll(p.p1);
    const c = p.c == null ? null : ll(p.c);
    if (p0 && p1 && (p.c == null || c)) {
      const curve: CurveParams = { p0, p1, c };
      return { kind, coords: curveCoords(curve), color, width, curve, ...meta };
    }
  }
  if (kind === 'arrow' && p.shape === 'freehand' && Array.isArray(p.pts)) {
    const pts = p.pts.map(ll).filter((v): v is LngLat => v !== null);
    if (pts.length >= 3) {
      const cp = pts.length > 20 ? controlPointsFromCoords(pts) : pts;
      return { kind, coords: freehandCoords(cp), color, width, freehand: { pts: cp }, ...meta };
    }
  }
  const coords: LngLat[] = [];
  for (const c of g.coordinates) {
    const v = ll(c);
    if (v) coords.push(v);
  }
  if (coords.length < 2) return null;
  if (kind === 'arrow') {
    // Plain polylines become editable: 2 points -> straight arrow, more -> freehand control points.
    if (coords.length === 2) {
      return { kind, coords, color, width, curve: { p0: coords[0], p1: coords[1], c: null }, ...meta };
    }
    return { kind, coords, color, width, freehand: { pts: controlPointsFromCoords(coords) }, ...meta };
  }
  return { kind, coords, color, width, ...meta };
}
