/** Display-date helpers: UI shows DD.MM.YYYY; internal state, URLs, storage and file names stay ISO (YYYY-MM-DD). */
const DAY_MS = 86_400_000;
const p2 = (n: number) => String(n).padStart(2, '0');

function toIso(d: number): string {
  return new Date(d * DAY_MS).toISOString().slice(0, 10);
}

/** ISO 'YYYY-MM-DD' (or any string starting with it) or an epoch-day number -> 'DD.MM.YYYY'. */
export function fmtDate(v: string | number): string {
  const iso = typeof v === 'number' ? toIso(v) : v;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

/** ISO date / month ('YYYY-MM[-DD]') or epoch-day number -> 'MM.YYYY'. */
export function fmtMonth(v: string | number): string {
  const iso = typeof v === 'number' ? toIso(v) : v;
  const m = /^(\d{4})-(\d{2})/.exec(iso);
  return m ? `${m[2]}.${m[1]}` : iso;
}

/** Date -> 'DD.MM.YYYY HH:MM UTC'. */
export function fmtDateTimeUtc(d: Date): string {
  return `${p2(d.getUTCDate())}.${p2(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())} UTC`;
}

/** Range 'DD.MM.YYYY – DD.MM.YYYY'. */
export function fmtRange(a: string | number, b: string | number): string {
  return `${fmtDate(a)} – ${fmtDate(b)}`;
}

/** Parse 'DD.MM.YYYY', 'D.M.YYYY', 'DD/MM/YYYY' or ISO 'YYYY-MM-DD' -> ISO, or null when invalid. */
export function parseDisplayDate(s: string): string | null {
  s = s.trim();
  let y: number, mo: number, d: number;
  let m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s);
  if (m) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else return null;
  if (mo < 1 || mo > 12 || d < 1 || y < 1000) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${p2(mo)}-${p2(d)}`;
}
