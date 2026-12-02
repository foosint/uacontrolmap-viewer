export type LngLat = [number, number];
export type Pt = [number, number];

const R = 6371008.8; // mean Earth radius, metres
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Great-circle (haversine) distance in metres. */
export function haversine(a: LngLat, b: LngLat): number {
  const dLat = rad(b[1] - a[1]);
  const dLng = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing a -> b, degrees clockwise from north, [0, 360). */
export function bearing(a: LngLat, b: LngLat): number {
  const p1 = rad(a[1]);
  const p2 = rad(b[1]);
  const dl = rad(b[0] - a[0]);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Cumulative distances (metres) at each vertex; first is 0. */
export function cumulative(coords: readonly LngLat[]): number[] {
  const out = [0];
  for (let i = 1; i < coords.length; i++) out.push(out[i - 1] + haversine(coords[i - 1], coords[i]));
  return out;
}

/** metres below 1 km; km with 1 decimal below 100 km; whole km otherwise. */
export function formatDistance(m: number): string {
  if (m < 1000) return `${Math.round(m)} m`;
  const km = m / 1000;
  return km < 100 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString('en')} km`;
}

function perpDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Douglas-Peucker polyline simplification (iterative; tolerance in the points' units). */
export function simplify(pts: readonly Pt[], tolerance: number): Pt[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let maxD = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = perpDist(pts[i], pts[s], pts[e]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (idx >= 0 && maxD > tolerance) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return pts.filter((_, i) => keep[i] === 1);
}

// ---- Web-Mercator helpers (unit square, y down) -------------------------------------------

export function toMerc(p: LngLat): Pt {
  const s = Math.sin(rad(Math.max(-85.05112878, Math.min(85.05112878, p[1]))));
  return [(p[0] + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
}

export function fromMerc(m: Pt): LngLat {
  const lat = deg(2 * Math.atan(Math.exp((0.5 - m[1]) * 2 * Math.PI)) - Math.PI / 2);
  return [m[0] * 360 - 180, lat];
}

export interface CurveParams { p0: LngLat; p1: LngLat; c: LngLat | null }

/** Quadratic Bezier p0 -> c -> p1 in Mercator space (straight 2-point line when c is null). */
export function curveCoords(cv: CurveParams, samples = 48): LngLat[] {
  if (!cv.c) return [cv.p0, cv.p1];
  const a = toMerc(cv.p0);
  const b = toMerc(cv.c);
  const e = toMerc(cv.p1);
  const out: LngLat[] = [cv.p0];
  for (let i = 1; i < samples; i++) {
    const t = i / samples;
    const u = 1 - t;
    out.push(fromMerc([
      u * u * a[0] + 2 * u * t * b[0] + t * t * e[0],
      u * u * a[1] + 2 * u * t * b[1] + t * t * e[1],
    ]));
  }
  out.push(cv.p1);
  return out;
}

/** Point of the curve at t = 0.5 (straight midpoint when c is null). */
export function curveMid(cv: CurveParams): LngLat {
  const a = toMerc(cv.p0);
  const e = toMerc(cv.p1);
  if (!cv.c) return fromMerc([(a[0] + e[0]) / 2, (a[1] + e[1]) / 2]);
  const b = toMerc(cv.c);
  return fromMerc([0.25 * a[0] + 0.5 * b[0] + 0.25 * e[0], 0.25 * a[1] + 0.5 * b[1] + 0.25 * e[1]]);
}

/** Control point so the curve passes through m at t = 0.5: c = 2m - (p0+p1)/2. */
export function controlForMid(p0: LngLat, p1: LngLat, m: LngLat): LngLat {
  const a = toMerc(p0);
  const e = toMerc(p1);
  const mm = toMerc(m);
  return fromMerc([2 * mm[0] - (a[0] + e[0]) / 2, 2 * mm[1] - (a[1] + e[1]) / 2]);
}

/** Centripetal Catmull-Rom spline through pts (keeps first/last exactly), `n` samples per span. */
export function catmullRom(pts: readonly Pt[], n = 8): Pt[] {
  if (pts.length < 3) return pts.slice();
  const first = pts[0];
  const last = pts[pts.length - 1];
  const ext: Pt[] = [
    [2 * first[0] - pts[1][0], 2 * first[1] - pts[1][1]],
    ...pts,
    [2 * last[0] - pts[pts.length - 2][0], 2 * last[1] - pts[pts.length - 2][1]],
  ];
  const knot = (t: number, a: Pt, b: Pt) => t + Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), 1e-6) ** 0.5;
  const lerp = (a: Pt, b: Pt, ta: number, tb: number, t: number): Pt => {
    const w = (t - ta) / (tb - ta);
    return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
  };
  const out: Pt[] = [first];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = ext[i], p1 = ext[i + 1], p2 = ext[i + 2], p3 = ext[i + 3];
    const t0 = 0;
    const t1 = knot(t0, p0, p1);
    const t2 = knot(t1, p1, p2);
    const t3 = knot(t2, p2, p3);
    for (let k = 1; k < n; k++) {
      const t = t1 + ((t2 - t1) * k) / n;
      const a1 = lerp(p0, p1, t0, t1, t);
      const a2 = lerp(p1, p2, t1, t2, t);
      const a3 = lerp(p2, p3, t2, t3, t);
      const b1 = lerp(a1, a2, t0, t2, t);
      const b2 = lerp(a2, a3, t1, t3, t);
      out.push(lerp(b1, b2, t1, t2, t));
    }
    out.push(p2);
  }
  return out;
}

const SPLINE_SCALE = 1e6;

/** Smooth curve (Catmull-Rom in Mercator space, 8 samples/span) through freehand control points. */
export function freehandCoords(pts: readonly LngLat[]): LngLat[] {
  if (pts.length < 3) return pts.slice();
  const m = pts.map((p) => { const q = toMerc(p); return [q[0] * SPLINE_SCALE, q[1] * SPLINE_SCALE] as Pt; });
  const out = catmullRom(m, 8).map((q) => fromMerc([q[0] / SPLINE_SCALE, q[1] / SPLINE_SCALE]));
  out[0] = pts[0];
  out[out.length - 1] = pts[pts.length - 1];
  return out;
}

/** Control points (Douglas-Peucker, at most `max`) summarising a polyline. */
export function controlPointsFromCoords(coords: readonly LngLat[], max = 20): LngLat[] {
  if (coords.length <= 2) return coords.slice();
  const m = coords.map((p) => { const q = toMerc(p); return [q[0] * SPLINE_SCALE, q[1] * SPLINE_SCALE] as Pt; });
  const xs = m.map((p) => p[0]);
  const ys = m.map((p) => p[1]);
  const diag = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  let tol = Math.max(diag * 0.004, 1e-3);
  let kept = simplify(m, tol);
  while (kept.length > max) { tol *= 1.5; kept = simplify(m, tol); }
  const ids = new Set(kept.map((p) => m.indexOf(p)));
  return coords.filter((_, i) => ids.has(i));
}

/** Distance from point p to polyline pts (same units). */
export function distToPolyline(p: Pt, pts: readonly Pt[]): number {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) best = Math.min(best, perpDist(p, pts[i - 1], pts[i]));
  return best;
}

/** Ray-casting point-in-polygon (ring may be closed or open). */
export function pointInRing(p: Pt, ring: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ---- Shapes -------------------------------------------------------------------------------

export type ShapeParams =
  | { type: 'circle'; center: LngLat; radiusM: number }
  | { type: 'rect' | 'square'; p0: LngLat; p1: LngLat };

/** Point at distance d (m) along bearing brg (deg) from a. */
export function destination(a: LngLat, brg: number, d: number): LngLat {
  const dr = d / R;
  const b = rad(brg);
  const p1 = rad(a[1]);
  const l1 = rad(a[0]);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(dr) + Math.cos(p1) * Math.sin(dr) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(dr) * Math.cos(p1), Math.cos(dr) - Math.sin(p1) * Math.sin(p2));
  return [((deg(l2) + 540) % 360) - 180, deg(p2)];
}

export function circleRing(center: LngLat, radiusM: number, n = 72): LngLat[] {
  const out: LngLat[] = [];
  for (let i = 0; i < n; i++) out.push(destination(center, (360 * i) / n, radiusM));
  out.push(out[0]);
  return out;
}

/** Axis-aligned (lng/lat == Mercator axes) rectangle ring, corners ordered NW, NE, SE, SW (+ closing point). */
export function rectRing(p0: LngLat, p1: LngLat): LngLat[] {
  const w = Math.min(p0[0], p1[0]), e = Math.max(p0[0], p1[0]);
  const s = Math.min(p0[1], p1[1]), n = Math.max(p0[1], p1[1]);
  return [[w, n], [e, n], [e, s], [w, s], [w, n]];
}

/** Square constraint: p1 moved so the sides from a are equal in Mercator space (equal metres). */
export function squareCorner(a: LngLat, q: LngLat): LngLat {
  const ma = toMerc(a);
  const mq = toMerc(q);
  const dx = mq[0] - ma[0];
  const dy = mq[1] - ma[1];
  const s = Math.max(Math.abs(dx), Math.abs(dy));
  return fromMerc([ma[0] + (dx < 0 ? -s : s), ma[1] + (dy < 0 ? -s : s)]);
}

export function shapeRing(s: ShapeParams): LngLat[] {
  return s.type === 'circle' ? circleRing(s.center, s.radiusM) : rectRing(s.p0, s.p1);
}

/** Midpoint in Mercator space. */
export function mercMid(a: LngLat, b: LngLat): LngLat {
  const ma = toMerc(a);
  const mb = toMerc(b);
  return fromMerc([(ma[0] + mb[0]) / 2, (ma[1] + mb[1]) / 2]);
}

/** Translate a by the Mercator-space offset (to - from). */
export function shiftBy(a: LngLat, from: LngLat, to: LngLat): LngLat {
  const ma = toMerc(a), mf = toMerc(from), mt = toMerc(to);
  return fromMerc([ma[0] + mt[0] - mf[0], ma[1] + mt[1] - mf[1]]);
}

export function boundsOf(coords: readonly LngLat[]): [LngLat, LngLat] {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of coords) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  return [[w, s], [e, n]];
}
