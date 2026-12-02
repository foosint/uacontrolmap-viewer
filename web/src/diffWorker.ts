/// <reference lib="webworker" />
/**
 * Territory change between two days: RU-held area at `to` minus at `from`
 * (= RU gains) and vice versa (= UA gains). Runs off the main thread.
 *
 * Uses Clipper (integer coordinates, 1e-6° ≈ 0.1 m) instead of polygon-clipping:
 * polygon-clipping threw "Unable to find segment … in SweepLine tree" on ~30% of
 * date pairs with the large axis polygons (stress-tested on 61 random ranges);
 * Clipper had 0 failures and is as fast (~60 ms average).
 */
import ClipperLib from 'clipper-lib';

type Req = { id: number; from: GeoJSON.Geometry[]; to: GeoJSON.Geometry[] };
type Pt = { X: number; Y: number };
type Path = Pt[];

const SCALE = 1e6;

/** Polygon rings → Clipper paths with outer rings CCW (+) and holes CW (−), so that
 *  the non-zero fill rule unions overlapping polygons while keeping their holes. */
function toPaths(geoms: GeoJSON.Geometry[]): Path[] {
  const out: Path[] = [];
  const addPolygon = (rings: GeoJSON.Position[][]) => {
    rings.forEach((ring, i) => {
      const path: Path = ring.map(([x, y]) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) }));
      if (path.length < 3) return;
      const ccw = ClipperLib.Clipper.Orientation(path);
      if ((i === 0) !== ccw) path.reverse();
      out.push(path);
    });
  };
  for (const g of geoms) {
    if (g.type === 'Polygon') addPolygon(g.coordinates);
    else if (g.type === 'MultiPolygon') g.coordinates.forEach(addPolygon);
  }
  return out;
}

function difference(subject: Path[], clip: Path[]): ClipperLib.PolyTree {
  const c = new ClipperLib.Clipper();
  c.AddPaths(subject, ClipperLib.PolyType.ptSubject, true);
  c.AddPaths(clip, ClipperLib.PolyType.ptClip, true);
  const tree = new ClipperLib.PolyTree();
  c.Execute(ClipperLib.ClipType.ctDifference, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return tree;
}

const ring = (p: Path): GeoJSON.Position[] => {
  const r = p.map((q) => [q.X / SCALE, q.Y / SCALE]);
  if (r.length) r.push(r[0]);
  return r;
};

/** PolyTree → MultiPolygon coordinates (outer contours with their direct hole children;
 *  islands inside holes become new polygons). Slivers below ~10 m² are dropped. */
function toMulti(tree: ClipperLib.PolyTree): GeoJSON.Position[][][] {
  const polys: GeoJSON.Position[][][] = [];
  const MIN_AREA = 10 * (SCALE / 111_000) ** 2; // ≈ 10 m² in scaled degree units (rough)
  const walk = (node: ClipperLib.PolyNode) => {
    for (const outer of node.Childs()) {
      const contour = outer.Contour();
      if (Math.abs(ClipperLib.Clipper.Area(contour)) >= MIN_AREA) {
        const rings = [ring(contour)];
        for (const hole of outer.Childs()) {
          rings.push(ring(hole.Contour()));
          walk(hole); // islands inside this hole
        }
        polys.push(rings);
      }
    }
  };
  walk(tree);
  return polys;
}

self.onmessage = (e: MessageEvent<Req>) => {
  const { id, from, to } = e.data;
  try {
    const a = toPaths(from);
    const b = toPaths(to);
    const fc: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { kind: 'ru-gain' }, geometry: { type: 'MultiPolygon', coordinates: toMulti(difference(b, a)) } },
        { type: 'Feature', properties: { kind: 'ua-gain' }, geometry: { type: 'MultiPolygon', coordinates: toMulti(difference(a, b)) } },
      ],
    };
    self.postMessage({ id, fc });
  } catch (err) {
    self.postMessage({ id, error: String(err) });
  }
};
