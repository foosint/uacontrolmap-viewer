/**
 * Continuous unit motion for Play mode. Per unit, the position segments of the play range are turned
 * into "runs" (stretches linked by short, non-parked moves). A move observed on day T glides along the
 * great circle; moves that fall inside the smoothing window are chained into ONE motion through the
 * intermediate positions (one ease-in-out "bezier" profile over the whole chain: slow start, fast
 * middle, slow end). Glides last at least `minGlide` days (= a minimum in SCREEN time, set by the
 * caller from the play speed) so tiny hops don't look like jumps. The displayed
 * position never lags the real one by more than the window. Jumps (>150 km, parked boxes, data gaps)
 * and appear/disappear are cross-fades. Everything is a pure function of the playhead time t.
 */
import type { DataStore } from './data';
import { angle, slerpVec, toVec, type LonLat, type Vec3 } from './geodesic';

const MAX_MOVE_KM = 150;
const KM_PER_DAY = 10; // glide speed: ~1 day-equivalent per 10 km ...
const MIN_GLIDE = 0.25; // ... but never shorter than this many days

interface Move { T: number; va: Vec3; vb: Vec3; omega: number; km: number }
interface Chain { cs: number; ce: number; moves: Move[]; cum: number[]; total: number }
interface Run {
  start: number; end: number; parked: boolean; startFade: boolean;
  p0: LonLat; pEnd: LonLat; moves: Move[]; chains: Chain[];
}
interface Unit {
  uid: number; runs: Run[]; slots: GeoJSON.Feature[]; dynamic: boolean;
}

export interface AnimParams {
  /** Smoothing window in days (max lag). */
  win: number;
  /** Minimum glide duration in days (caller: ~0.6 s of screen time × speed, ≤ win). */
  minGlide?: number;
  /** false = "Off": fixed short glide (win days) at the day boundary instead of distance-based. */
  byDistance: boolean;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Ease-in-out (cubic-bezier-like): zero velocity at both ends, fastest in the middle. */
function ease(u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

/** One rendered unit for the GPU layer (objects are reused between frames). */
export interface AnimItem {
  uid: number; lon: number; lat: number; sidc: string; side: string; parked: boolean; op: number; rank: number;
}

export class UnitAnimator {
  private units: Unit[] = [];
  private statics: GeoJSON.Feature[] = [];
  private from = 0;
  private to = -1;
  private key = '';
  private day = NaN;
  private tmp: LonLat = [0, 0];
  private fade = 1;

  constructor(private store: DataStore) {}

  covers(from: number, to: number): boolean {
    return this.from === from && this.to === to;
  }

  private feature(u: number, day: number): GeoJSON.Feature {
    const info = this.store.units[u];
    const [, , name, sidc] = this.store.period(info, day);
    return {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [0, 0] },
      properties: { uid: u, side: info.s, name, sidc, rank: 0, parked: false, opacity: 1 },
    };
  }

  /** Precompute the runs of every unit that has a position inside [from, to] (once per range). */
  setRange(from: number, to: number): void {
    this.from = from;
    this.to = to;
    this.key = '';
    this.units = [];
    this.day = NaN;
    for (const [uid, segs] of this.store.unitTimelines(from, to)) {
      const runs: Run[] = [];
      let run: Run | null = null;
      for (let i = 0; i < segs.length; i++) {
        const [lon, lat, sf, st, parked] = segs[i];
        const prev = i > 0 ? segs[i - 1] : null;
        const contiguous = prev !== null && sf <= prev[3] + 1;
        if (run && contiguous && !parked && !prev![4]) {
          const a: LonLat = [prev![0], prev![1]], b: LonLat = [lon, lat];
          const va = toVec(a[0], a[1]), vb = toVec(b[0], b[1]);
          const omega = angle(va, vb);
          const km = omega * 6371.0088;
          if (km > MAX_MOVE_KM) { run = null; } // long jump: cross-fade to a new run
          else {
            if (km > 0.01) run.moves.push({ T: sf, va, vb, omega, km });
            run.end = st + 1;
            run.pEnd = b;
            continue;
          }
        }
        // new run (appearance, gap, parked box, or long jump)
        run = {
          start: sf, end: st + 1, parked, startFade: sf > from, p0: [lon, lat], pEnd: [lon, lat], moves: [], chains: [],
        };
        runs.push(run);
      }
      const dynamic = runs.length > 1 || runs[0].moves.length > 0 || runs[0].startFade || runs[0].end < to + 1;
      const slots = [this.feature(uid, from), this.feature(uid, from)];
      this.units.push({ uid, runs, slots, dynamic });
    }
    this.statics = [];
    for (const u of this.units) {
      if (u.dynamic) continue;
      const r = u.runs[0];
      const f = u.slots[0];
      (f.geometry as GeoJSON.Point).coordinates = [r.p0[0], r.p0[1]];
      f.properties!.parked = r.parked;
      f.properties!.rank = -r.start;
      this.statics.push(f);
    }
  }

  /** (Re)build the glide chains for a smoothing window. */
  configure(p: AnimParams): void {
    const minG = Math.min(p.win, Math.max(MIN_GLIDE, p.minGlide ?? MIN_GLIDE));
    const key = `${p.win.toFixed(3)}|${p.byDistance}|${minG.toFixed(3)}`;
    if (key === this.key) return;
    this.key = key;
    this.fade = Math.min(1, p.win);
    for (const u of this.units) {
      if (!u.dynamic) continue;
      for (const r of u.runs) {
        r.chains = [];
        let cur: Chain | null = null;
        let cursor = -Infinity;
        for (const m of r.moves) {
          let g = p.byDistance ? Math.min(p.win, Math.max(minG, m.km / KM_PER_DAY)) : p.win;
          const s = Math.max(m.T, cursor);
          g = Math.max(0.02, Math.min(g, m.T + p.win - s)); // never later than T + window
          if (cur && s <= cursor + 1e-9) {
            cur.moves.push(m);
            cur.total += m.km;
            cur.cum.push(cur.total);
            cur.ce = s + g;
          } else {
            cur = { cs: s, ce: s + g, moves: [m], cum: [m.km], total: m.km };
            r.chains.push(cur);
          }
          cursor = s + g;
        }
      }
    }
    this.day = NaN; // refresh nothing else; chains only affect positions
  }

  /** Position of a run at time t into `out`. */
  private place(r: Run, t: number, out: LonLat): void {
    const ch = r.chains;
    let last: Chain | null = null;
    for (let i = 0; i < ch.length; i++) {
      const c = ch[i];
      if (t >= c.ce) { last = c; continue; }
      if (t >= c.cs) {
        const s = ease((t - c.cs) / (c.ce - c.cs)) * c.total;
        let k = 0;
        while (k < c.cum.length - 1 && s > c.cum[k]) k++;
        const m = c.moves[k];
        const base = k > 0 ? c.cum[k - 1] : 0;
        slerpVec(m.va, m.vb, m.omega, m.km > 0 ? (s - base) / m.km : 1, out);
        return;
      }
      break;
    }
    if (last) {
      const m = last.moves[last.moves.length - 1];
      slerpVec(m.vb, m.vb, 0, 0, out);
    } else { out[0] = r.p0[0]; out[1] = r.p0[1]; }
  }

  private refreshProps(day: number): void {
    for (const u of this.units) {
      const [, , name, sidc] = this.store.period(this.store.units[u.uid], day);
      for (const f of u.slots) {
        const p = f.properties!;
        if (p.name !== name) p.name = name;
        if (p.sidc !== sidc) p.sidc = sidc;
      }
    }
  }

  private items: AnimItem[] = [];

  /**
   * Flat render items for time t (for the deck.gl layer): reused objects, written into `this.items`;
   * returns the number of valid entries. Units filtered out by `keep` are skipped.
   */
  frameItems(t: number, keep: (side: string, parked: boolean) => boolean): { items: AnimItem[]; n: number } {
    const fc = this.frame(t);
    const items = this.items;
    let n = 0;
    for (const f of fc.features) {
      const p = f.properties!;
      if (!keep(p.side as string, p.parked as boolean)) continue;
      const c = (f.geometry as GeoJSON.Point).coordinates;
      let it = items[n];
      if (!it) items[n] = it = { uid: 0, lon: 0, lat: 0, sidc: '', side: '', parked: false, op: 1, rank: 0 };
      it.uid = p.uid as number; it.lon = c[0]; it.lat = c[1]; it.sidc = p.sidc as string;
      it.side = p.side as string; it.parked = p.parked as boolean; it.op = (p.opacity as number) ?? 1; it.rank = p.rank as number;
      n++;
    }
    return { items, n };
  }

  /** The FeatureCollection for playhead time t (fractional day number). Feature objects are reused. */
  frame(t: number): GeoJSON.FeatureCollection {
    const day = this.store.snapDay(Math.floor(t));
    if (day !== this.day) { this.day = day; this.refreshProps(day); }
    const feats: GeoJSON.Feature[] = this.statics.slice();
    const tmp = this.tmp;
    const F = this.fade;
    for (const u of this.units) {
      if (!u.dynamic) continue;
      for (let ri = 0; ri < u.runs.length; ri++) {
        const r = u.runs[ri];
        if (t < r.start) break;
        let op = 1;
        if (r.startFade) op = clamp01((t - r.start) / F);
        if (t >= r.end) op = Math.min(op, 1 - clamp01((t - r.end) / F));
        if (op <= 0.004) continue;
        this.place(r, t, tmp);
        const f = u.slots[ri & 1];
        const c = (f.geometry as GeoJSON.Point).coordinates;
        c[0] = tmp[0];
        c[1] = tmp[1];
        const p = f.properties!;
        p.opacity = op;
        p.parked = r.parked;
        p.rank = -r.start;
        feats.push(f);
      }
    }
    return { type: 'FeatureCollection', features: feats };
  }
}
