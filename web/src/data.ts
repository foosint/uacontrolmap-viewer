/**
 * Data access for the static files produced by the pipeline (see pipeline/uacm/build.py).
 * Day numbers = days since 1970-01-01 (UTC).
 */

export type Side = 'ru' | 'ua';
export type AreaSide = Side | 'other';

export interface Manifest {
  generated: string;
  first: number;
  last: number;
  days: number[];
  counts: Record<string, number>;
}

/** [from, to, name, sidc, customText?] */
export type Period = [number, number, string, string, string?];

export interface UnitInfo {
  k: string; // stable key
  s: Side;
  p: Period[];
  no?: string; // military unit number
  d?: string; // description (latest)
}

/** [line, lineOpacity, width, fill, fillOpacity] */
export type AreaStyle = [string | null, number, number, string | null, number];
/** [group, name, side, styleIndex, geometryHash] */
export type AreaRef = ['area' | 'frontline' | 'fortification', string, AreaSide, number, string];

interface AreaIndex {
  styles: AreaStyle[];
  sets: AreaRef[][];
  days: [number, number][];
}

/** [day, side 0=ru 1=ua, lon, lat, description] */
export type GeoRow = [number, 0 | 1, number, number, string];

/** Fortification subtype from the source placemark name (unnamed sets = general lines). */
export type FortType = 'trench' | 'tankditch' | 'dragonteeth' | 'other';
export function fortType(name: string): FortType {
  if (/trench/i.test(name)) return 'trench';
  if (/tank\s*-?\s*ditch/i.test(name)) return 'tankditch';
  if (/dragon\s*'?s?\s*teeth|dragonteeth/i.test(name)) return 'dragonteeth';
  return 'other';
}

export const DAY_MS = 86_400_000;
export const dayToIso = (d: number) => new Date(d * DAY_MS).toISOString().slice(0, 10);
export const isoToDay = (s: string) => Math.floor(Date.parse(s + 'T00:00:00Z') / DAY_MS);
const monthKey = (d: number) => dayToIso(d).slice(0, 7);

const BASE = './data/';

async function getJson<T>(path: string, version = ''): Promise<T> {
  const r = await fetch(BASE + path + (version ? `?v=${version}` : ''));
  if (!r.ok) throw new Error(`${r.status} ${path}`);
  return r.json() as Promise<T>;
}

export class DataStore {
  manifest!: Manifest;
  /** De jure Ukraine (incl. Crimea), the clip polygon for the reference layers; null if unavailable. */
  ukraine: GeoJSON.Polygon | GeoJSON.MultiPolygon | null = null;
  units: UnitInfo[] = [];
  /** flat segments [unit, lon, lat, from, to] * n */
  private seg: number[] = [];
  private stride = 5;
  private areaIndex!: AreaIndex;
  private geoIndex: Record<string, number> = {};
  private geoMonths = new Map<string, Promise<GeoRow[]>>();
  private geoms = new Map<string, Promise<GeoJSON.Geometry>>();
  private v = '';
  onUkraine?: (g: GeoJSON.Polygon | GeoJSON.MultiPolygon) => void;

  async init(): Promise<void> {
    this.manifest = await getJson<Manifest>('manifest.json', String(Date.now()));
    this.v = this.manifest.generated;
    const [reg, pos, areas, geos] = await Promise.all([
      getJson<{ units: UnitInfo[] }>('units/registry.json', this.v),
      getJson<{ stride: number; seg: number[] }>('units/positions.json', this.v),
      getJson<AreaIndex>('areas/index.json', this.v),
      getJson<Record<string, number>>('geos/index.json', this.v),
    ]);
    this.units = reg.units;
    // optional reference data (uacm static): a failure just leaves the reference layers empty
    getJson<GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>>('static/ukraine.json', this.v)
      .then((f) => { this.ukraine = f.geometry; this.onUkraine?.(f.geometry); })
      .catch((e) => console.warn('static/ukraine.json unavailable', e));
    this.seg = pos.seg;
    this.stride = pos.stride ?? 5;
    this.areaIndex = areas;
    this.geoIndex = geos;
  }

  /** Latest available day <= d (or the first day). */
  snapDay(d: number): number {
    const days = this.manifest.days;
    let lo = 0, hi = days.length - 1, best = days[0];
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (days[mid] <= d) { best = days[mid]; lo = mid + 1; } else hi = mid - 1;
    }
    return best;
  }

  /** Period (name/symbol) valid at day d: last period starting <= d. */
  period(u: UnitInfo, d: number): Period {
    let p = u.p[0];
    for (const q of u.p) { if (q[0] <= d) p = q; else break; }
    return p;
  }

  /**
   * Units visible in [a, b]: last position per unit, plus its track (all distinct
   * positions in the range, chronologically) when it moved.
   */
  unitsInRange(a: number, b: number) {
    const s = this.seg, n = this.stride;
    const last = new Map<number, { lon: number; lat: number; day: number; parked: boolean }>();
    const tracks = new Map<number, [number, number, number][]>(); // lon, lat, from
    for (let i = 0; i < s.length; i += n) {
      const from = s[i + 3], to = s[i + 4];
      if (from > b || to < a) continue;
      const u = s[i], lon = s[i + 1], lat = s[i + 2];
      const parked = n > 5 && s[i + 5] === 1;
      const seen = Math.min(to, b);
      const cur = last.get(u);
      if (!cur || seen > cur.day) last.set(u, { lon, lat, day: seen, parked });
      // parked = "position unknown" box in the sea: not a real stop on a track
      if (a !== b && !parked) {
        let t = tracks.get(u);
        if (!t) tracks.set(u, (t = []));
        t.push([lon, lat, from]);
      }
    }
    // order tracks chronologically and drop consecutive duplicates
    const lines = new Map<number, [number, number][]>();
    for (const [u, t] of tracks) {
      if (t.length < 2) continue;
      t.sort((x, y) => x[2] - y[2]);
      const pts: [number, number][] = [];
      for (const p of t) {
        const q = pts[pts.length - 1];
        if (!q || q[0] !== p[0] || q[1] !== p[1]) pts.push([p[0], p[1]]);
      }
      if (pts.length > 1) lines.set(u, pts);
    }
    return { last, lines };
  }

  /** Position segments [lon, lat, from, to, parked] per unit overlapping days [a, b], chronological. */
  unitTimelines(a: number, b: number): Map<number, [number, number, number, number, boolean][]> {
    const s = this.seg, n = this.stride;
    const out = new Map<number, [number, number, number, number, boolean][]>();
    for (let i = 0; i < s.length; i += n) {
      const from = s[i + 3], to = s[i + 4];
      if (from > b || to < a) continue;
      const u = s[i];
      let l = out.get(u);
      if (!l) out.set(u, (l = []));
      l.push([s[i + 1], s[i + 2], from, to, n > 5 && s[i + 5] === 1]);
    }
    for (const l of out.values()) l.sort((x, y) => x[2] - y[2]);
    return out;
  }

  /** All position segments of one unit: [lon, lat, from, to, parked]. */
  unitSegments(u: number): [number, number, number, number, boolean][] {
    const s = this.seg, n = this.stride;
    const out: [number, number, number, number, boolean][] = [];
    for (let i = 0; i < s.length; i += n) {
      if (s[i] === u) out.push([s[i + 1], s[i + 2], s[i + 3], s[i + 4], n > 5 && s[i + 5] === 1]);
    }
    return out;
  }

  private geometry(hash: string): Promise<GeoJSON.Geometry> {
    let p = this.geoms.get(hash);
    if (!p) {
      p = getJson<GeoJSON.Geometry>(`areas/g/${hash}.json`); // content-addressed: no version needed
      this.geoms.set(hash, p);
    }
    return p;
  }

  /** Index of the area set valid on day d; equal indices = identical areas. */
  areaSetAt(d: number): number {
    const days = this.areaIndex.days;
    let set = days[0]?.[1] ?? -1;
    for (const [day, s] of days) { if (day <= d) set = s; else break; }
    return set;
  }

  /** Warm the caches (area geometries, geolocation month) for day d; never rejects. */
  async prefetch(d: number): Promise<void> {
    try {
      await Promise.all([this.areasAt(d), this.month(monthKey(d))]);
    } catch { /* best effort */ }
  }

  /**
   * Latest day <= d whose area set contains fortification lines (the source map stopped carrying
   * them in mid-2025; fortifications don't vanish, so later days show the last mapped set).
   */
  lastFortDay(d: number): number | null {
    let best: number | null = null;
    for (const [day, s] of this.areaIndex.days) {
      if (day > d) break;
      if (this.areaIndex.sets[s].some((f) => f[0] === 'fortification')) best = day;
    }
    return best;
  }

  private async features(refs: AreaRef[], extra: Record<string, unknown> = {}): Promise<GeoJSON.Feature[]> {
    return Promise.all(refs.map(async ([group, name, side, si, hash]) => {
      const [line, lineOpacity, width, fill, fillOpacity] = this.areaIndex.styles[si];
      return {
        type: 'Feature' as const,
        geometry: await this.geometry(hash),
        properties: {
          group, name, side, fort: group === 'fortification' ? fortType(name) : '',
          line: line ?? fill ?? '#000000', lineOpacity, width: Math.max(1, width),
          fill: fill ?? line ?? '#000000', fillOpacity, ...extra,
        },
      };
    }));
  }

  /**
   * Fortifications are STATIC data (not time-sensitive): always the latest available set,
   * whatever day is shown. The source map stopped carrying them in mid-2025, so this is the last
   * day that has any. Cached after the first call.
   */
  private fortRefs: AreaRef[] | null = null;
  latestFortifications(): { day: number | null; refs: AreaRef[] } {
    if (!this.fortRefs) {
      const day = this.lastFortDay(Infinity);
      this.fortDay = day;
      this.fortRefs = day === null ? [] : this.areaIndex.sets[this.areaSetAt(day)].filter((f) => f[0] === 'fortification');
    }
    return { day: this.fortDay, refs: this.fortRefs };
  }
  private fortDay: number | null = null;

  /** Areas + front line of the available day <= d, plus the static (latest) fortifications. */
  async areasAt(d: number): Promise<GeoJSON.FeatureCollection> {
    const days = this.areaIndex.days;
    let set = days[0]?.[1];
    for (const [day, s] of days) { if (day <= d) set = s; else break; }
    const refs = (set === undefined ? [] : this.areaIndex.sets[set]).filter((f) => f[0] !== 'fortification');
    const feats = await this.features([...refs, ...this.latestFortifications().refs]);
    return { type: 'FeatureCollection', features: feats };
  }

  private month(m: string): Promise<GeoRow[]> {
    let p = this.geoMonths.get(m);
    if (!p) {
      p = this.geoIndex[m] ? getJson<GeoRow[]>(`geos/${m}.json`, this.v) : Promise.resolve([]);
      this.geoMonths.set(m, p);
    }
    return p;
  }

  async geosInRange(a: number, b: number): Promise<GeoRow[]> {
    const months = new Set<string>();
    for (let d = a; d <= b; d += 27) months.add(monthKey(d));
    months.add(monthKey(b));
    const chunks = await Promise.all([...months].map((m) => this.month(m)));
    return chunks.flat().filter((g) => g[0] >= a && g[0] <= b);
  }
}
