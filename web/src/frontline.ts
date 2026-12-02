/**
 * Front-line geometry helpers:
 *  - `smoothCorners`: gentle Chaikin corner cutting (small cut ratio, 2 passes) that only
 *    rounds sharp vertices — endpoints stay fixed and the line never moves by more than a
 *    fraction of the adjacent segment lengths, so the meaning of the line is preserved.
 *  - `FrontMorph`: continuous morph between the front lines of two days. Lines are matched by
 *    name, aligned in direction, resampled to the same number of points by arc length and
 *    interpolated point by point (cheap: a few thousand points per frame).
 */
export type Line = [number, number][];
export interface NamedLine { name: string; line: Line; color: string }

/** Chaikin corner cutting with cut ratio r (0.12 = very gentle); `passes` iterations. */
export function smoothCorners(line: Line, r = 0.12, passes = 2): Line {
  let pts = line;
  for (let k = 0; k < passes && pts.length > 2; k++) {
    const out: Line = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
      out.push([x0 + (x1 - x0) * r, y0 + (y1 - y0) * r], [x1 - (x1 - x0) * r, y1 - (y1 - y0) * r]);
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts;
}

/** Apply `smoothCorners` to every LineString/MultiLineString in a geometry (returns a copy). */
export function smoothGeometry(g: GeoJSON.Geometry): GeoJSON.Geometry {
  if (g.type === 'LineString') return { type: 'LineString', coordinates: smoothCorners(g.coordinates as Line) };
  if (g.type === 'MultiLineString') return { type: 'MultiLineString', coordinates: g.coordinates.map((l) => smoothCorners(l as Line)) };
  return g;
}

/** Local planar distance (lon scaled by cos(lat)) — fine for resampling along a line. */
function d(a: [number, number], b: [number, number]): number {
  const k = Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180);
  const dx = (b[0] - a[0]) * k, dy = b[1] - a[1];
  return Math.sqrt(dx * dx + dy * dy);
}

/** Resample a polyline to exactly n points evenly spaced by arc length. */
export function resample(line: Line, n: number): Float64Array {
  const out = new Float64Array(n * 2);
  if (line.length === 1) { for (let i = 0; i < n; i++) { out[2 * i] = line[0][0]; out[2 * i + 1] = line[0][1]; } return out; }
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + d(line[i - 1], line[i]));
  const total = cum[cum.length - 1] || 1;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const s = (total * i) / (n - 1);
    while (j < cum.length - 2 && cum[j + 1] < s) j++;
    const seg = cum[j + 1] - cum[j] || 1;
    const u = Math.min(1, Math.max(0, (s - cum[j]) / seg));
    out[2 * i] = line[j][0] + (line[j + 1][0] - line[j][0]) * u;
    out[2 * i + 1] = line[j][1] + (line[j + 1][1] - line[j][1]) * u;
  }
  return out;
}

/** Extract the front lines (group 'frontline') of an areas FeatureCollection as named single lines. */
export function frontLines(fc: GeoJSON.FeatureCollection, smooth: boolean): NamedLine[] {
  const out: NamedLine[] = [];
  for (const f of fc.features) {
    const p = f.properties ?? {};
    if (p.group !== 'frontline') continue;
    const g = f.geometry;
    const parts: Line[] = g.type === 'LineString' ? [g.coordinates as Line]
      : g.type === 'MultiLineString' ? (g.coordinates as Line[]) : [];
    parts.forEach((l, i) => {
      if (l.length < 2) return;
      out.push({ name: `${p.name ?? ''}#${i}`, line: smooth ? smoothCorners(l) : l, color: String(p.line ?? '#a52714') });
    });
  }
  return out;
}

/** Normalised arc-length position (0..1) of every vertex of a line. */
function arcParams(line: Line): number[] {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + d(line[i - 1], line[i]));
  const total = cum[cum.length - 1];
  return total > 0 ? cum.map((c) => c / total) : line.map((_, i) => (line.length > 1 ? i / (line.length - 1) : 0));
}

/** Points on a line at the given normalised arc-length positions (sorted ascending). */
function sampleAt(line: Line, ts: number[]): Float64Array {
  const out = new Float64Array(ts.length * 2);
  if (line.length === 1) { ts.forEach((_, i) => { out[2 * i] = line[0][0]; out[2 * i + 1] = line[0][1]; }); return out; }
  const cum = arcParams(line);
  let j = 0;
  ts.forEach((t, i) => {
    while (j < cum.length - 2 && cum[j + 1] < t) j++;
    const seg = cum[j + 1] - cum[j] || 1;
    const u = Math.min(1, Math.max(0, (t - cum[j]) / seg));
    out[2 * i] = line[j][0] + (line[j + 1][0] - line[j][0]) * u;
    out[2 * i + 1] = line[j][1] + (line[j + 1][1] - line[j][1]) * u;
  });
  return out;
}

/** Exact-vertex key (coordinates are rounded to 1e-5 in the pipeline). */
const key = (q: [number, number]) => `${Math.round(q[0] * 1e5)},${Math.round(q[1] * 1e5)}`;

/**
 * Anchor pairs (i in a, j in b) of identical vertices, in order on both lines (patience diff:
 * vertices unique in both lines, then the longest increasing subsequence of their positions).
 */
function anchors(a: Line, b: Line): [number, number][] {
  const ca = new Map<string, number>(), cb = new Map<string, number>(), pb = new Map<string, number>();
  a.forEach((q) => { const k = key(q); ca.set(k, (ca.get(k) ?? 0) + 1); });
  b.forEach((q, j) => { const k = key(q); cb.set(k, (cb.get(k) ?? 0) + 1); pb.set(k, j); });
  const pairs: [number, number][] = [];
  a.forEach((q, i) => { const k = key(q); if (ca.get(k) === 1 && cb.get(k) === 1) pairs.push([i, pb.get(k)!]); });
  // LIS on j (pairs are sorted by i)
  const tails: number[] = [], prev = new Int32Array(pairs.length).fill(-1);
  for (let x = 0; x < pairs.length; x++) {
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pairs[tails[mid]][1] < pairs[x][1]) lo = mid + 1; else hi = mid; }
    if (lo > 0) prev[x] = tails[lo - 1];
    tails[lo] = x;
  }
  const out: [number, number][] = [];
  for (let x = tails.length ? tails[tails.length - 1] : -1; x >= 0; x = prev[x]) out.push(pairs[x]);
  return out.reverse();
}

/** A morph piece: fixed (identical on both days) or changed (interpolated between resampled runs). */
type Piece = { fixed: Line } | { a: Float64Array; b: Float64Array; n: number };

/**
 * Split the morph of line a → b into pieces so that unchanged stretches stay perfectly still and
 * only edited sections move (their ends pinned to unchanged anchor vertices). A naive whole-line
 * arc-length resampling would make one local edit shift every point after it → the whole front
 * line appears to wiggle.
 */
function pieces(a: Line, b: Line): Piece[] {
  const anc = anchors(a, b);
  const out: Piece[] = [];
  const changed = (ra: Line, rb: Line) => {
    if (ra.length < 1 && rb.length < 1) return;
    const A = ra.length ? ra : [rb[0]], B = rb.length ? rb : [ra[ra.length - 1]];
    // sample both runs at the union of their own vertex positions (normalised arc length):
    // p=0 reproduces A exactly and p=1 reproduces B exactly → no snap at day boundaries
    let ts = [...new Set([...arcParams(A), ...arcParams(B)].map((t) => Math.round(t * 1e9) / 1e9))].sort((x, y) => x - y);
    // retargeting from an in-flight shape keeps adding vertices: cap the run density
    if (ts.length > 800) ts = Array.from({ length: 800 }, (_, k) => k / 799);
    out.push({ a: sampleAt(A, ts), b: sampleAt(B, ts), n: ts.length });
  };
  const same = (ra: Line, rb: Line) => ra.length === rb.length && ra.every((q, k) => key(q) === key(rb[k]));
  let pi = 0, pj = 0;
  for (const [i, j] of [...anc, [a.length - 1, b.length - 1] as [number, number]]) {
    const ra = a.slice(pi, i + 1), rb = b.slice(pj, j + 1);
    if (same(ra, rb)) out.push({ fixed: ra });
    else changed(ra, rb);
    pi = i; pj = j;
  }
  return out;
}

interface Pair { name: string; pieces: Piece[]; color: string; fadeIn: boolean; fadeOut: boolean }
export interface MorphLine extends NamedLine { alpha: number }

/** Morph between the front lines of day A and day B; `at(p)` gives the paths for progress p∈[0,1]. */
export class FrontMorph {
  private pairs: Pair[] = [];

  /** A/B: raw (unsmoothed) lines; `smooth` rounds corners of the morphed output. */
  constructor(A: NamedLine[], B: NamedLine[], private smooth = false) {
    const byName = new Map(B.map((l) => [l.name, l]));
    const used = new Set<string>();
    for (const la of A) {
      const lb = byName.get(la.name);
      if (!lb) { this.pairs.push({ name: la.name, pieces: [{ fixed: la.line }], color: la.color, fadeIn: false, fadeOut: true }); continue; }
      used.add(lb.name);
      let bl = lb.line;
      const a0 = la.line[0], a1 = la.line[la.line.length - 1], b0 = bl[0], b1 = bl[bl.length - 1];
      if (d(a0, b1) + d(a1, b0) < d(a0, b0) + d(a1, b1)) bl = [...bl].reverse();
      this.pairs.push({ name: lb.name, pieces: pieces(la.line, bl), color: lb.color, fadeIn: false, fadeOut: false });
    }
    for (const lb of B) if (!used.has(lb.name)) this.pairs.push({ name: lb.name, pieces: [{ fixed: lb.line }], color: lb.color, fadeIn: true, fadeOut: false });
  }

  /** Raw (unsmoothed) interpolated lines with names - usable as the start of a new morph. */
  lines(p: number): MorphLine[] {
    return this.pairs.map(({ name, pieces: ps, color, fadeIn, fadeOut }) => {
      const pts: [number, number][] = [];
      const push = (x: number, y: number) => {
        const l = pts[pts.length - 1];
        if (!l || l[0] !== x || l[1] !== y) pts.push([x, y]);
      };
      for (const pc of ps) {
        if ('fixed' in pc) { for (const q of pc.fixed) push(q[0], q[1]); continue; }
        for (let i = 0; i < pc.n; i++) push(pc.a[2 * i] + (pc.b[2 * i] - pc.a[2 * i]) * p, pc.a[2 * i + 1] + (pc.b[2 * i + 1] - pc.a[2 * i + 1]) * p);
      }
      return { name, line: pts, color, alpha: fadeIn ? p : fadeOut ? 1 - p : 1 };
    });
  }

  /** Paths for progress p (0 = day A, 1 = day B), corners smoothed if enabled. */
  at(p: number): { path: Float64Array; color: string; alpha: number }[] {
    return toPaths(this.lines(p), this.smooth);
  }
}

function toPaths(lines: MorphLine[], smooth: boolean): { path: Float64Array; color: string; alpha: number }[] {
  return lines.map(({ line, color, alpha }) => {
    const l = smooth ? smoothCorners(line) : line;
    const path = new Float64Array(l.length * 2);
    l.forEach((q, i) => { path[2 * i] = q[0]; path[2 * i + 1] = q[1]; });
    return { path, color, alpha };
  });
}

const easeInOut = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
const easeOut = (u: number) => 1 - Math.pow(1 - u, 3);

/**
 * Time-driven front-line animation for Play mode. Each new day's line becomes the *target*;
 * the shown line morphs from whatever is currently displayed to it over `dur` days with an
 * ease-in-out curve (ease-out when retargeting mid-flight, so motion never stops or jumps).
 * Unchanged stretches stay still (FrontMorph diffs exact vertices). Scrubbing or going
 * backwards snaps to the target.
 */
export class FrontAnimator {
  private shown: MorphLine[] | null = null;
  private morph: FrontMorph | null = null;
  private start = 0;
  private dur = 1;
  private ease = easeInOut;
  private targetKey = '';
  private target: NamedLine[] = [];
  private lastT = NaN;

  /** Set the line the animation should reach (call every frame; cheap when unchanged). */
  setTarget(key: string, lines: NamedLine[], t: number, durDays: number, smooth: boolean): void {
    const jumped = !Number.isFinite(this.lastT) || t < this.lastT - 1e-6 || t - this.lastT > Math.max(2, durDays);
    this.lastT = t;
    if (jumped || !this.shown) { // first frame, scrub or backwards step: snap
      this.shown = lines.map((l) => ({ ...l, alpha: 1 }));
      this.morph = null;
      this.targetKey = key;
      this.target = lines;
      return;
    }
    if (key === this.targetKey) return;
    this.target = lines;
    const moving = this.morph !== null;
    const from = this.shown.filter((l) => l.alpha > 0.02);
    this.morph = new FrontMorph(from, lines, smooth);
    this.start = t;
    this.dur = Math.max(0.05, durDays);
    this.ease = moving ? easeOut : easeInOut;
    this.targetKey = key;
  }

  /** Paths to draw at time t. */
  frame(t: number, smooth: boolean): { path: Float64Array; color: string; alpha: number }[] {
    if (!this.shown) return [];
    if (this.morph) {
      const u = Math.max(0, Math.min(1, (t - this.start) / this.dur));
      this.shown = this.morph.lines(this.ease(u));
      // finished: continue from the target's exact vertices (no accumulated interpolation points)
      if (u >= 1) { this.morph = null; this.shown = this.target.map((l) => ({ ...l, alpha: 1 })); }
    }
    return toPaths(this.shown, smooth);
  }

  reset(): void { this.shown = null; this.morph = null; this.targetKey = ''; this.lastT = NaN; }
}
