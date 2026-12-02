/** Great-circle helpers (spherical earth). Points are [lon, lat] in degrees. */
export type LonLat = [number, number];
export type Vec3 = [number, number, number];

const R_KM = 6371.0088;
const RAD = Math.PI / 180;

export function toVec(lon: number, lat: number): Vec3 {
  const lo = lon * RAD, la = lat * RAD, c = Math.cos(la);
  return [c * Math.cos(lo), c * Math.sin(lo), Math.sin(la)];
}

export function fromVec(v: Vec3): LonLat {
  return [Math.atan2(v[1], v[0]) / RAD, Math.atan2(v[2], Math.hypot(v[0], v[1])) / RAD];
}

/** Central angle (radians) between two unit vectors. */
export function angle(a: Vec3, b: Vec3): number {
  const cx = a[1] * b[2] - a[2] * b[1], cy = a[2] * b[0] - a[0] * b[2], cz = a[0] * b[1] - a[1] * b[0];
  return Math.atan2(Math.hypot(cx, cy, cz), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
}

export function distKm(a: LonLat, b: LonLat): number {
  return angle(toVec(a[0], a[1]), toVec(b[0], b[1])) * R_KM;
}

/** Point at fraction f (0..1) along the great circle a -> b, from precomputed unit vectors + angle. */
export function slerpVec(a: Vec3, b: Vec3, omega: number, f: number, out: LonLat): LonLat {
  if (omega < 1e-9) { out[0] = fromVec(a)[0]; out[1] = fromVec(a)[1]; return out; }
  const s = Math.sin(omega);
  const ka = Math.sin((1 - f) * omega) / s, kb = Math.sin(f * omega) / s;
  const p = fromVec([ka * a[0] + kb * b[0], ka * a[1] + kb * b[1], ka * a[2] + kb * b[2]]);
  out[0] = p[0];
  out[1] = p[1];
  return out;
}

export function slerp(a: LonLat, b: LonLat, f: number): LonLat {
  const va = toVec(a[0], a[1]), vb = toVec(b[0], b[1]);
  return slerpVec(va, vb, angle(va, vb), f, [0, 0]);
}

export function midpoint(a: LonLat, b: LonLat): LonLat {
  return slerp(a, b, 0.5);
}

/**
 * Segment a -> b with intermediate great-circle points (about one per `stepKm`, at most `cap`)
 * when it is longer than `minKm`; otherwise just [a, b]. Includes both endpoints.
 */
export function densify(a: LonLat, b: LonLat, minKm = 20, stepKm = 10, cap = 64): LonLat[] {
  const va = toVec(a[0], a[1]), vb = toVec(b[0], b[1]);
  const omega = angle(va, vb);
  const km = omega * R_KM;
  if (km <= minKm) return [a, b];
  const n = Math.min(cap, Math.ceil(km / stepKm));
  const out: LonLat[] = [a];
  for (let i = 1; i < n; i++) out.push(slerpVec(va, vb, omega, i / n, [0, 0]));
  out.push(b);
  return out;
}

/** Densify every long segment of a polyline. */
export function densifyLine(pts: LonLat[], minKm = 20, stepKm = 10, cap = 64): LonLat[] {
  if (pts.length < 2) return pts;
  const out: LonLat[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const seg = densify(pts[i - 1], pts[i], minKm, stepKm, cap);
    for (let k = 1; k < seg.length; k++) out.push(seg[k]);
  }
  return out;
}
