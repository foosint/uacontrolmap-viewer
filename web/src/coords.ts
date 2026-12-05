/**
 * Parse coordinates typed or pasted by a user. Accepted (latitude first unless marked with
 * N/S/E/W letters or unless the first value cannot be a latitude):
 *   48.5123, 37.9012        48.5123 37.9012        48,5123; 37,9012 (decimal commas)
 *   48.5123N 37.9012E       N48.5123 E37.9012      37.9012E, 48.5123N
 *   48°30'44.3"N 37°54'04.3"E      48 30 44.3 N 37 54 4.3 E      48°30.738' N 37°54.072' E
 *   Google / OSM links: …/@48.5123,37.9012,12z   …#map=12/48.5123/37.9012   ?mlat=…&mlon=…
 */
export interface LatLon { lat: number; lon: number }

const ok = (lat: number, lon: number): LatLon | null =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;

/** One coordinate component: degrees [minutes [seconds]] with an optional hemisphere letter. */
interface Part { value: number; hemi: string | null }

// hemisphere letters either all before (N48 E37) or all after (48N 37E) the numbers
const PRE_RE = /([NSEW])\s*(-?\d+(?:[.,]\d+)?)\s*(?:°|º|d|\s)?\s*(?:(\d+(?:[.,]\d+)?)\s*(?:'|′|’|m|\s)\s*(?:(\d+(?:[.,]\d+)?)\s*(?:"|″|''|s)?)?)?\s*()/iy;
const POST_RE = /()\s*(-?\d+(?:[.,]\d+)?)\s*(?:°|º|d|\s)?\s*(?:(\d+(?:[.,]\d+)?)\s*(?:'|′|’|m|\s)\s*(?:(\d+(?:[.,]\d+)?)\s*(?:"|″|''|s)?)?)?\s*([NSEW])?/iy;

function parseParts(s: string): Part[] | null {
  const parts: Part[] = [];
  const PART_RE = /^\s*[NSEW]/i.test(s) ? PRE_RE : POST_RE;
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /[\s,;/]/.test(s[i])) i++;
    if (i >= s.length) break;
    PART_RE.lastIndex = i;
    const m = PART_RE.exec(s);
    if (!m || m[0].trim() === '' || PART_RE.lastIndex === i) return null;
    const num = (x: string | undefined) => (x === undefined ? 0 : Number(x.replace(',', '.')));
    const deg = num(m[2]);
    const sign = deg < 0 || Object.is(deg, -0) ? -1 : 1;
    const value = sign * (Math.abs(deg) + num(m[3]) / 60 + num(m[4]) / 3600);
    if (m[3] !== undefined && num(m[3]) >= 60) return null;
    if (m[4] !== undefined && num(m[4]) >= 60) return null;
    const pre = m[1] ? m[1].toUpperCase() : null, post = m[5] ? m[5].toUpperCase() : null;
    if (pre && post) return null;
    parts.push({ value, hemi: pre ?? post });
    i = PART_RE.lastIndex;
    if (parts.length > 2) return null;
  }
  return parts.length === 2 ? parts : null;
}

export function parseCoords(input: string): LatLon | null {
  const s = input.trim();
  if (!s) return null;

  // links from common map sites
  let m = s.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/); // Google Maps
  if (m) return ok(Number(m[1]), Number(m[2]));
  m = s.match(/map=\d+(?:\.\d+)?\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/); // OSM / this viewer
  if (m) return ok(Number(m[1]), Number(m[2]));
  m = s.match(/mlat=(-?\d+(?:\.\d+)?).*?mlon=(-?\d+(?:\.\d+)?)/);
  if (m) return ok(Number(m[1]), Number(m[2]));

  // plain "a, b" with decimal points only: the comma is a separator
  const simple = s.match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (simple) {
    const a = Number(simple[1]), b = Number(simple[2]);
    return Math.abs(a) > 90 && Math.abs(b) <= 90 ? ok(b, a) : ok(a, b);
  }
  // decimal commas: "48,5123; 37,9012"
  const dc = s.match(/^(-?\d+,\d+)\s*[;\s]\s*(-?\d+,\d+)$/);
  if (dc) {
    const a = Number(dc[1].replace(',', '.')), b = Number(dc[2].replace(',', '.'));
    return Math.abs(a) > 90 && Math.abs(b) <= 90 ? ok(b, a) : ok(a, b);
  }

  const parts = parseParts(s);
  if (!parts) return null;
  let [p, q] = parts;
  const isLon = (h: string | null) => h === 'E' || h === 'W';
  const isLat = (h: string | null) => h === 'N' || h === 'S';
  if (isLon(p.hemi) || isLat(q.hemi)) [p, q] = [q, p]; // written lon-first
  if ((p.hemi && !isLat(p.hemi)) || (q.hemi && !isLon(q.hemi))) return null;
  const lat = p.hemi === 'S' ? -Math.abs(p.value) : p.value;
  const lon = q.hemi === 'W' ? -Math.abs(q.value) : q.value;
  if (!p.hemi && !q.hemi && Math.abs(lat) > 90 && Math.abs(lon) <= 90) return ok(lon, lat);
  return ok(lat, lon);
}

export const fmtCoords = (c: LatLon) => `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}`;
