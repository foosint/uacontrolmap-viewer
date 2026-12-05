/**
 * Screenshot / export: a top-right map control that opens a small options dialog and renders the
 * current map view to a PNG (download or clipboard). The map is rendered at the target pixel ratio
 * (or a fixed 1920x1080 container), copied inside a `render` event, and composited onto a 2D canvas
 * together with the title, legend, time info, scale bar, north arrow, measurement labels and footer.
 */
import type * as maplibregl from 'maplibre-gl';
import { LEGEND_GROUPS } from './ui/layerControl';
import type { TimeState } from './ui/timeControl';
import { fmtDate, fmtDateTimeUtc, fmtRange } from './dates';
import { roseSvgMarkup } from './compass';
import './screenshot.css';

const STORE_KEY = 'uacm.shot';
const FIXED_W = 1920;
const FIXED_H = 1080;
const CAMERA_ICON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">'
  + '<path d="M4 8h3l1.6-2.5h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.2" r="3.6"/></svg>';

type Corner = 'bl' | 'br' | 'tl' | 'tr';
type Res = '1' | '2' | 'fixed';
export interface ShotOptions {
  title: string; subtitle: string;
  legend: boolean; time: boolean; annotations: boolean; scale: boolean; north: boolean; compass: boolean;
  res: Res; corner: Corner;
}
const DEFAULTS: ShotOptions = {
  title: '', subtitle: '', legend: true, time: true, annotations: true, scale: true, north: true, compass: false, res: '2', corner: 'bl',
};

export interface ShotHost {
  getTime(): TimeState;
  /** True when the layer toggle with this id is switched off in the layer panel. */
  isOff(id: string): boolean;
  /** Manifest generation stamp, if loaded. */
  generated(): string | undefined;
  basemapLabel(): string;
  /** Pause Play-mode playback (a running animation re-renders every frame, so the map never goes idle). */
  pause?(): void;
}

export function loadOptions(): ShotOptions {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const o = JSON.parse(raw) as Partial<ShotOptions>;
      const r: ShotOptions = { ...DEFAULTS };
      for (const k of ['title', 'subtitle'] as const) if (typeof o[k] === 'string') r[k] = o[k]!.slice(0, 200);
      for (const k of ['legend', 'time', 'annotations', 'scale', 'north', 'compass'] as const) if (typeof o[k] === 'boolean') r[k] = o[k]!;
      if (o.res === '1' || o.res === '2' || o.res === 'fixed') r.res = o.res;
      if (o.corner === 'bl' || o.corner === 'br' || o.corner === 'tl' || o.corner === 'tr') r.corner = o.corner;
      return r;
    }
  } catch { /* storage unavailable or corrupt */ }
  return { ...DEFAULTS };
}

export const saveOptions = (o: ShotOptions) => {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(o)); } catch { /* ignore */ }
};

export class ShotError extends Error {}

const pad2 = (n: number) => String(n).padStart(2, '0');
export const utcStamp = (d: Date) => `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}-${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`;
const dayDiff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

export function timeLines(t: TimeState): { head: string; fileTag: string } {
  if (t.mode === 'day') return { head: `Day ${fmtDate(t.date)}`, fileTag: t.date };
  if (t.mode === 'range') return { head: `Range ${fmtRange(t.from, t.to)} (${dayDiff(t.from, t.to) + 1} days)`, fileTag: `${t.from}_to_${t.to}` };
  return { head: `Play ${fmtDate(t.date)} (play range ${fmtRange(t.from, t.to)})`, fileTag: t.date };
}

function plainText(html: string): string {
  const d = document.createElement('div');
  d.innerHTML = html;
  return (d.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Plain-text attribution of the current basemap (the app's own "Data:" credit is stripped). */
export function basemapAttribution(map: maplibregl.Map, fallback: string): string {
  const inner = map.getContainer().querySelector('.maplibregl-ctrl-attrib-inner');
  let txt = inner ? plainText(inner.innerHTML) : '';
  txt = txt.replace(/Data: Project Owl \/ UA Control Map\s*\|?/g, '').replace(/^\s*\|\s*|\s*\|\s*$/g, '').trim();
  return txt || fallback;
}

/** Metres per CSS pixel at the map centre. */
/**
 * The part of the map the user actually sees: the container minus the strip under the (open,
 * full-height) sidebar. CSS px relative to the viewport, plus the map point at its centre.
 */
export function visibleView(map: maplibregl.Map): { left: number; top: number; w: number; h: number; center: maplibregl.LngLat } {
  const cr = map.getContainer().getBoundingClientRect();
  let x = 0;
  const sb = document.querySelector<HTMLElement>('.sidebar');
  if (sb && !sb.hidden) {
    const r = sb.getBoundingClientRect();
    if (r.width > 0 && r.top <= cr.top + 1 && r.bottom >= cr.bottom - 1) x = Math.max(0, Math.min(cr.width - 200, r.right - cr.left));
  }
  const w = Math.round(cr.width - x), h = Math.round(cr.height);
  return { left: cr.left + x, top: cr.top, w, h, center: map.unproject([x + w / 2, h / 2]) };
}

/**
 * Render the export composite from the map as it is on screen (no resize): the current frame,
 * cropped to the visible area (and to `aspect` for fixed export sizes), with the same overlays.
 */
export async function renderPreview(
  map: maplibregl.Map, r: ShotRenderer, o: ShotOptions, aspect: number | null, basemapLabel: string,
): Promise<HTMLCanvasElement> {
  const container = map.getContainer();
  // drawings off: hide them for this frame like the real export does
  const hidden: string[] = [];
  if (!o.annotations) {
    for (const l of map.getStyle().layers) {
      if (l.id.startsWith('uacm-') && (l.layout?.visibility ?? 'visible') !== 'none') {
        map.setLayoutProperty(l.id, 'visibility', 'none');
        hidden.push(l.id);
      }
    }
  }
  let frame: HTMLCanvasElement;
  try { frame = await r.grabFrame(); } finally {
    for (const id of hidden) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible');
    if (hidden.length) map.triggerRepaint();
  }
  const k = frame.width / container.clientWidth;
  const cr = container.getBoundingClientRect();
  const vis = visibleView(map);
  let x = vis.left - cr.left, y = vis.top - cr.top, w = vis.w, h = vis.h;
  if (aspect) {
    if (w / h > aspect) { const nw = h * aspect; x += (w - nw) / 2; w = nw; } else { const nh = w / aspect; y += (h - nh) / 2; h = nh; }
  }
  const crop = document.createElement('canvas');
  crop.width = Math.max(2, Math.round(w * k));
  crop.height = Math.max(2, Math.round(h * k));
  crop.getContext('2d')!.drawImage(frame, Math.round(x * k), Math.round(y * k), crop.width, crop.height, 0, 0, crop.width, crop.height);
  const labels = o.annotations ? r.collectLabels(k).map((l) => ({ ...l, x: l.x - x * k, y: l.y - y * k })) : [];
  return r.compose(crop, o, new Date(), {
    k, labels, scaleMpp: metresPerPixel(map) / k, bearing: map.getBearing(), attribution: basemapAttribution(map, basemapLabel),
  });
}

/** Live preview pane for the screenshot / video dialogs: re-renders when options or the map change. */
export class ShotPreview {
  readonly el = document.createElement('div');
  private canvas = document.createElement('canvas');
  private note = document.createElement('div');
  private timer = 0;
  private running = false;
  private again = false;
  private active = false;
  private quietUntil = 0; // ignore map events caused by the preview's own frame grab
  private last: HTMLCanvasElement | null = null; // full-resolution composite of the last render
  private big = document.createElement('div'); // magnified view while hovering the preview
  private bigCanvas = document.createElement('canvas');
  private hovering = false;
  private onMapChange = () => { if (performance.now() > this.quietUntil) this.schedule(350); };

  constructor(
    private map: maplibregl.Map, private r: ShotRenderer,
    private get: () => { o: ShotOptions; aspect: number | null; note?: string; basemapLabel: string },
  ) {
    this.el.className = 'sh-preview';
    this.el.title = 'Preview: hover to magnify; updates when the options or the map change (click to refresh)';
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', 'Preview of the export');
    this.note.className = 'sh-preview-note';
    this.el.append(this.canvas, this.note);
    this.el.onclick = () => this.schedule(0);
    this.big.className = 'sh-preview-big';
    this.big.hidden = true;
    this.big.setAttribute('aria-hidden', 'true');
    this.big.append(this.bigCanvas);
    document.body.append(this.big);
    this.canvas.addEventListener('mouseenter', () => { this.hovering = true; this.showBig(); });
    this.canvas.addEventListener('mouseleave', () => { this.hovering = false; this.big.hidden = true; });
  }

  /**
   * Magnified preview next to the dialog (left of it when there is room, else over the map), as
   * large as fits but never above the export's own on-screen size — so the legend is readable.
   */
  private showBig(): void {
    const src = this.last;
    if (!src || !this.hovering || !this.active) { this.big.hidden = true; return; }
    const dpr = window.devicePixelRatio || 1;
    const dlg = (this.el.closest('.sh-dialog') as HTMLElement | null)?.getBoundingClientRect();
    const gap = 12, margin = 10;
    const leftRoom = dlg ? dlg.left - gap - margin : 0;
    const useLeft = leftRoom >= 360;
    const maxW = useLeft ? leftRoom : innerWidth - 2 * margin;
    const maxH = innerHeight - 2 * margin;
    const natW = src.width / dpr, natH = src.height / dpr; // the composite's size in CSS px
    const sc = Math.min(1, maxW / natW, maxH / natH);
    const w = Math.round(natW * sc), h = Math.round(natH * sc);
    this.bigCanvas.width = Math.round(w * dpr);
    this.bigCanvas.height = Math.round(h * dpr);
    this.bigCanvas.style.width = `${w}px`;
    this.bigCanvas.style.height = `${h}px`;
    const ctx = this.bigCanvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, this.bigCanvas.width, this.bigCanvas.height);
    const top = Math.min(Math.max(margin, dlg ? dlg.top : margin), innerHeight - h - margin);
    this.big.style.top = `${Math.max(margin, top)}px`;
    if (useLeft && dlg) { this.big.style.left = ''; this.big.style.right = `${innerWidth - dlg.left + gap}px`; }
    else { this.big.style.right = ''; this.big.style.left = `${Math.round((innerWidth - w) / 2)}px`; }
    this.big.hidden = false;
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.map.on('moveend', this.onMapChange);
    this.map.on('styledata', this.onMapChange); // layer toggles
    this.map.on('sourcedata', this.onMapChange); // day / range changes, tiles arriving
    this.schedule(0);
  }

  stop(): void {
    this.active = false;
    this.big.hidden = true;
    clearTimeout(this.timer);
    this.map.off('moveend', this.onMapChange);
    this.map.off('styledata', this.onMapChange);
    this.map.off('sourcedata', this.onMapChange);
  }

  schedule(delay = 150): void {
    if (!this.active) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.render(), delay);
  }

  private async render(): Promise<void> {
    if (!this.active) return;
    if (this.running) { this.again = true; return; }
    this.running = true;
    this.quietUntil = Infinity; // our own layer hiding / repaint must not re-trigger a preview
    try {
      const { o, aspect, note, basemapLabel } = this.get();
      const out = await renderPreview(this.map, this.r, o, aspect, basemapLabel);
      if (!this.active) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round((this.el.clientWidth || 300) * dpr);
      const h = Math.round((w * out.height) / out.width);
      if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
      const ctx = this.canvas.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(out, 0, 0, w, h);
      this.last = out;
      if (this.hovering) this.showBig();
      this.note.textContent = note ?? '';
    } catch (e) {
      this.note.textContent = (e as { name?: string })?.name === 'SecurityError'
        ? 'No preview: this basemap does not allow exporting (no CORS).'
        : 'Preview not available.';
    } finally {
      this.running = false;
      this.quietUntil = performance.now() + 400;
      if (this.again) { this.again = false; this.schedule(0); }
    }
  }
}

export function metresPerPixel(map: maplibregl.Map): number {
  return (40075016.686 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
}

function niceDistance(maxMetres: number): number {
  const p = 10 ** Math.floor(Math.log10(maxMetres));
  for (const m of [5, 2, 1]) if (m * p <= maxMetres) return m * p;
  return p;
}

const fmtDist = (m: number) => (m >= 1000 ? `${m / 1000} km` : `${m} m`);

export interface Palette { bg: string; fg: string; muted: string; border: string; accent: string; noteBg: string; noteFg: string; radius: number; font: string }
export function readPalette(): Palette {
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  const v = (n: string, d: string) => cs.getPropertyValue(n).trim() || d;
  return {
    bg: v('--bg', '#fff'), fg: v('--fg', '#1c2330'), muted: v('--muted', '#667085'), border: v('--border', '#d0d5dd'),
    accent: v('--accent', '#2455c3'), noteBg: v('--note-bg', '#fff3e0'), noteFg: v('--note-fg', '#5d4037'),
    radius: parseFloat(v('--radius', '6')) || 6, font: cs.fontFamily || 'system-ui, sans-serif',
  };
}

function loadSvg(svg: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('legend symbol failed to rasterise'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const w of text.split(' ')) {
    const t = line ? `${line} ${w}` : w;
    if (line && ctx.measureText(t).width > maxW) { out.push(line); line = w; } else line = t;
  }
  if (line) out.push(line);
  return out;
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > maxW) s = s.slice(0, -1);
  return `${s}…`;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

interface BoxLine { kind: 'title' | 'text' | 'muted' | 'group' | 'row' | 'rule'; text?: string; img?: HTMLImageElement }

export class ScreenshotControl implements maplibregl.IControl {
  private map!: maplibregl.Map;
  private r!: ShotRenderer;
  private container = document.createElement('div');
  private button = document.createElement('button');
  private dialog = document.createElement('div');
  private opts = loadOptions();
  private busy = false;
  private statusEl = document.createElement('div');
  private actionBtns: HTMLButtonElement[] = [];
  private preview!: ShotPreview;

  constructor(private host: ShotHost) {}

  onAdd(map: maplibregl.Map): HTMLElement {
    this.map = map;
    this.r = new ShotRenderer(map, this.host);
    const c = this.container;
    c.className = 'maplibregl-ctrl maplibregl-ctrl-group sh-ctrl';
    this.button.type = 'button';
    this.button.className = 'sh-btn';
    this.button.title = 'Screenshot';
    this.button.setAttribute('aria-label', 'Screenshot / export');
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.innerHTML = CAMERA_ICON;
    this.button.onclick = () => (this.dialog.hidden ? this.open() : this.close());
    c.appendChild(this.button);
    this.buildDialog();
    document.body.appendChild(this.dialog);
    return c;
  }

  onRemove(): void {
    this.dialog.remove();
    this.container.remove();
  }

  // ---------- dialog ----------------------------------------------------------
  private buildDialog() {
    const d = this.dialog;
    d.className = 'sh-dialog';
    d.hidden = true;
    d.setAttribute('role', 'dialog');
    d.setAttribute('aria-modal', 'false');
    d.setAttribute('aria-labelledby', 'sh-title');
    const o = this.opts;

    const head = document.createElement('div');
    head.className = 'sh-head';
    const h = document.createElement('h2');
    h.id = 'sh-title';
    h.textContent = 'Screenshot';
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'sh-x';
    x.textContent = '×';
    x.title = 'Close';
    x.setAttribute('aria-label', 'Close screenshot dialog');
    x.onclick = () => this.close();
    head.append(h, x);
    d.appendChild(head);

    this.preview = new ShotPreview(this.map, this.r, () => ({
      o: this.opts,
      aspect: this.opts.res === 'fixed' ? FIXED_W / FIXED_H : null,
      note: this.opts.res === 'fixed' ? `Fixed ${FIXED_W}×${FIXED_H}: the export may show a somewhat wider area.` : '',
      basemapLabel: this.host.basemapLabel(),
    }));
    d.appendChild(this.preview.el);

    const text = (id: string, label: string, key: 'title' | 'subtitle', ph: string) => {
      const l = document.createElement('label');
      l.className = 'sh-field';
      const s = document.createElement('span');
      s.textContent = label;
      const i = document.createElement('input');
      i.type = 'text';
      i.id = id;
      i.maxLength = 200;
      i.placeholder = ph;
      i.value = o[key];
      i.oninput = () => { o[key] = i.value; saveOptions(o); this.preview.schedule(); };
      l.append(s, i);
      d.appendChild(l);
    };
    text('sh-in-title', 'Title (optional)', 'title', 'e.g. Front line, Q4');
    text('sh-in-sub', 'Subtitle / notes (optional)', 'subtitle', '');

    const checks = document.createElement('div');
    checks.className = 'sh-checks';
    const check = (key: 'legend' | 'time' | 'annotations' | 'scale' | 'north' | 'compass', label: string) => {
      const l = document.createElement('label');
      const i = document.createElement('input');
      i.type = 'checkbox';
      i.checked = o[key];
      i.onchange = () => { o[key] = i.checked; saveOptions(o); this.preview.schedule(0); };
      l.append(i, document.createTextNode(label));
      checks.appendChild(l);
    };
    check('legend', 'Legend');
    check('time', 'Time info');
    check('annotations', 'Drawings');
    check('scale', 'Scale bar');
    check('north', 'North arrow');
    check('compass', 'Compass rose');
    d.appendChild(checks);

    const row = document.createElement('div');
    row.className = 'sh-row';
    const select = <K extends 'res' | 'corner'>(key: K, label: string, items: [string, string][]) => {
      const l = document.createElement('label');
      const s = document.createElement('span');
      s.textContent = label;
      const sel = document.createElement('select');
      for (const [v, t] of items) {
        const op = document.createElement('option');
        op.value = v;
        op.textContent = t;
        sel.appendChild(op);
      }
      sel.value = o[key];
      sel.onchange = () => { (o as unknown as Record<string, string>)[key] = sel.value; saveOptions(o); this.preview.schedule(0); };
      l.append(s, sel);
      row.appendChild(l);
    };
    select('res', 'Resolution', [['1', '1× viewport'], ['2', '2× viewport'], ['fixed', `Fixed ${FIXED_W}×${FIXED_H}`]]);
    select('corner', 'Legend / time box', [['bl', 'Bottom left'], ['br', 'Bottom right'], ['tl', 'Top left'], ['tr', 'Top right']]);
    d.appendChild(row);

    const actions = document.createElement('div');
    actions.className = 'sh-actions';
    const dl = document.createElement('button');
    dl.type = 'button';
    dl.className = 'sh-primary';
    dl.textContent = 'Download PNG';
    dl.onclick = () => void this.run('download');
    const cp = document.createElement('button');
    cp.type = 'button';
    cp.textContent = 'Copy to clipboard';
    cp.onclick = () => void this.run('copy');
    this.actionBtns = [dl, cp];
    actions.append(dl, cp);
    d.appendChild(actions);

    this.statusEl.className = 'sh-status';
    this.statusEl.setAttribute('role', 'status');
    this.statusEl.setAttribute('aria-live', 'polite');
    d.appendChild(this.statusEl);

    d.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation(); // don't also clear the map selection
        this.close();
      } else if (e.key === 'Tab') {
        const f = [...d.querySelectorAll<HTMLElement>('button, input, select')].filter((el) => !(el as HTMLButtonElement).disabled && !el.hidden);
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
  }

  private onDocKey = (e: KeyboardEvent) => {
    // focus may have dropped to <body> (e.g. after the busy state disabled the buttons)
    if (e.key === 'Escape' && !this.dialog.hidden && !this.dialog.contains(document.activeElement)) this.close();
  };

  private open() {
    document.addEventListener('keydown', this.onDocKey);
    this.host.pause?.();
    this.dialog.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.setStatus('');
    this.preview.start();
    this.dialog.querySelector<HTMLElement>('#sh-in-title')?.focus();
  }

  private close() {
    document.removeEventListener('keydown', this.onDocKey);
    this.preview.stop();
    this.dialog.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
    this.button.focus();
  }

  private setStatus(msg: string, err = false) {
    this.statusEl.textContent = msg;
    this.statusEl.classList.toggle('sh-err', err);
  }

  private setBusy(on: boolean) {
    this.busy = on;
    this.dialog.setAttribute('aria-busy', String(on));
    for (const b of this.actionBtns) b.disabled = on;
    this.button.disabled = on;
  }

  private async run(action: 'download' | 'copy') {
    if (this.busy) return;
    if (action === 'copy' && !(navigator.clipboard && 'write' in navigator.clipboard && typeof ClipboardItem !== 'undefined')) {
      this.setStatus('Copying images is not supported in this browser (needs a secure context). Use Download PNG instead.', true);
      return;
    }
    this.setBusy(true);
    this.preview.stop();
    this.setStatus('Rendering…');
    this.host.pause?.();
    const opts = { ...this.opts };
    const when = new Date();
    try {
      const canvas = await this.capture(opts, when);
      const toBlob = () => new Promise<Blob>((resolve, reject) => {
        try {
          canvas.toBlob((b) => (b ? resolve(b) : reject(new ShotError('Could not encode the image.'))), 'image/png');
        } catch (e) { reject(e); }
      });
      if (action === 'download') {
        const blob = await toBlob();
        const a = document.createElement('a');
        const u = URL.createObjectURL(blob);
        a.href = u;
        a.download = `uacm_${timeLines(this.host.getTime()).fileTag}_${utcStamp(when)}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(u), 10000);
        this.setStatus(`Saved ${canvas.width}×${canvas.height} PNG.`);
      } else {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': toBlob() })]);
        this.setStatus(`Copied ${canvas.width}×${canvas.height} image to the clipboard.`);
      }
    } catch (e) {
      console.error('screenshot failed', e);
      const name = (e as { name?: string })?.name;
      if (name === 'SecurityError') {
        this.setStatus('The browser blocked the export: the current basemap’s tiles do not allow it (no CORS). Switch to another basemap and try again.', true);
      } else if (name === 'NotAllowedError') {
        this.setStatus('Clipboard access was denied. Use Download PNG instead.', true);
      } else {
        this.setStatus(e instanceof Error ? `Screenshot failed: ${e.message}` : 'Screenshot failed.', true);
      }
    } finally {
      this.setBusy(false);
      if (!this.dialog.hidden) this.preview.start();
    }
  }

  // ---------- capture ---------------------------------------------------------

  private async capture(o: ShotOptions, when: Date): Promise<HTMLCanvasElement> {
    const map = this.map;
    const container = map.getContainer();
    const savedCss = container.style.cssText;
    const savedCenter = map.getCenter();
    const vis = visibleView(map); // leave out what the sidebar covers
    const hiddenLayers: string[] = [];
    try {
      if (o.res === 'fixed') {
        container.style.cssText += `;position:fixed;left:0;top:0;right:auto;bottom:auto;width:${FIXED_W}px;height:${FIXED_H}px;visibility:hidden`;
        map.setPixelRatio(1);
      } else {
        // shrink the map onto exactly the visible area (same place on screen: no flicker)
        container.style.cssText += `;position:fixed;left:${vis.left}px;top:${vis.top}px;right:auto;bottom:auto;width:${vis.w}px;height:${vis.h}px`;
        map.setPixelRatio(Number(o.res));
      }
      map.resize();
      map.jumpTo({ center: vis.center });
      if (!o.annotations) {
        for (const l of map.getStyle().layers) {
          if (l.id.startsWith('uacm-') && (l.layout?.visibility ?? 'visible') !== 'none') {
            map.setLayoutProperty(l.id, 'visibility', 'none');
            hiddenLayers.push(l.id);
          }
        }
      }
      await this.r.waitIdle();
      const frame = await this.r.grabFrame();
      // everything below reads layout while the map is still at capture size
      const k = frame.width / container.clientWidth;
      const labels = o.annotations ? this.r.collectLabels(k) : [];
      const scaleMpp = metresPerPixel(map) / k;
      const bearing = map.getBearing();
      const attribution = basemapAttribution(map, this.host.basemapLabel());
      return await this.r.compose(frame, o, when, { k, labels, scaleMpp, bearing, attribution });
    } finally {
      container.style.cssText = savedCss;
      for (const id of hiddenLayers) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible');
      map.setPixelRatio(null as unknown as number); // back to devicePixelRatio
      map.resize();
      map.jumpTo({ center: savedCenter });
      map.triggerRepaint();
    }
  }
}

export type LegendRows = { group: string; items: { label: string; img: HTMLImageElement }[] }[];

/** Map capture + overlay compositing, shared by the screenshot control and the video recorder. */
export class ShotRenderer {
  constructor(private map: maplibregl.Map, private host: ShotHost) {}

  private roseImg: { key: string; img: Promise<HTMLImageElement> } | null = null;
  /** Rasterisable compass rose in the export palette (cached per colour pair). */
  rose(fg: string, bg: string): Promise<HTMLImageElement> {
    const key = fg + '|' + bg;
    if (this.roseImg?.key !== key) this.roseImg = { key, img: loadSvg(roseSvgMarkup(fg, bg)) };
    return this.roseImg.img;
  }

  waitIdle(timeout = 4000): Promise<void> {
    const map = this.map;
    return new Promise((resolve) => {
      const t = window.setTimeout(() => { map.off('idle', done); resolve(); }, timeout); // playback/animation may keep the map busy
      const done = () => { clearTimeout(t); resolve(); };
      map.once('idle', done);
      map.triggerRepaint();
    });
  }

  grabFrame(into?: HTMLCanvasElement): Promise<HTMLCanvasElement> {
    const map = this.map;
    return new Promise((resolve, reject) => {
      const t = window.setTimeout(() => reject(new ShotError('Timed out waiting for the map to render.')), 15000);
      map.once('render', () => {
        clearTimeout(t);
        try {
          // the drawing buffer is only guaranteed valid inside the render event
          const src = map.getCanvas();
          const c = into ?? document.createElement('canvas');
          if (c.width !== src.width || c.height !== src.height) { c.width = src.width; c.height = src.height; }
          c.getContext('2d')!.drawImage(src, 0, 0);
          resolve(c);
        } catch (e) { reject(e); }
      });
      map.triggerRepaint();
    });
  }

  /** Measurement labels are HTML markers: read their text, look and position from the DOM. */
  collectLabels(k: number) {
    const cont = this.map.getContainer();
    const cr = cont.getBoundingClientRect();
    const out: { x: number; y: number; h: number; text: string; font: string; color: string; bg: string; border: string; padX: number }[] = [];
    for (const el of cont.querySelectorAll<HTMLElement>('.tl-label')) {
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      const cs = getComputedStyle(el);
      const text = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('');
      out.push({
        x: (r.left - cr.left) * k, y: (r.top - cr.top) * k, h: r.height * k, text,
        font: `${cs.fontWeight} ${parseFloat(cs.fontSize) * k}px ${cs.fontFamily}`,
        color: cs.color, bg: cs.backgroundColor, border: cs.borderTopColor,
        padX: (parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth)) * k,
      });
    }
    return out;
  }

  /** Legend rows for the layers currently visible (symbols rasterised once; reusable across video frames). */
  async buildLegend(time: TimeState): Promise<LegendRows> {
    const range = time.mode === 'range' && time.from !== time.to;
    const fg = readPalette().fg;
    const rows: LegendRows = [];
    for (const g of LEGEND_GROUPS) {
      const items: { label: string; img: HTMLImageElement }[] = [];
      for (const r of g.rows) {
        if (this.host.isOff(r.id) || (r.range && !range)) continue;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 12" width="108" height="72" style="color:${fg}">${r.sym.replaceAll('currentColor', fg)}</svg>`;
        items.push({ label: r.label, img: await loadSvg(svg) });
      }
      if (items.length) rows.push({ group: g.name, items });
    }
    return rows;
  }

  // ---------- compositing -----------------------------------------------------
  async compose(
    frame: HTMLCanvasElement, o: ShotOptions, when: Date,
    info: { k: number; labels: ReturnType<ShotRenderer['collectLabels']>; scaleMpp: number; bearing: number; attribution: string },
    extra?: { time?: TimeState; target?: HTMLCanvasElement; legendRows?: LegendRows },
  ): Promise<HTMLCanvasElement> {
    const W = frame.width & ~1, H = frame.height & ~1; // even sizes (video encoders need them)
    const out = extra?.target ?? document.createElement('canvas');
    if (out.width !== W || out.height !== H) { out.width = W; out.height = H; }
    const ctx = out.getContext('2d')!;
    ctx.drawImage(frame, 0, 0);
    const pal = readPalette();
    const u = o.res === 'fixed' ? Math.max(1, W / 1500) : info.k; // UI scale for overlays
    const F = (px: number, weight = 400) => `${weight} ${px * u}px ${pal.font}`;
    const m = 12 * u;
    const time = extra?.time ?? this.host.getTime();

    // measurement labels (HTML markers on the live page)
    ctx.textBaseline = 'middle';
    for (const l of info.labels) {
      ctx.font = l.font;
      const w = ctx.measureText(l.text).width + l.padX * 2;
      ctx.fillStyle = l.bg;
      ctx.strokeStyle = l.border;
      ctx.lineWidth = Math.max(1, info.k);
      roundRect(ctx, l.x, l.y, w, l.h, 3 * info.k);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, l.x + l.padX, l.y + l.h / 2 + 0.5 * info.k);
    }

    const card = (x: number, y: number, w: number, h: number) => {
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.3)';
      ctx.shadowBlur = 5 * u;
      ctx.shadowOffsetY = 1 * u;
      ctx.fillStyle = pal.bg;
      ctx.globalAlpha = 0.94;
      roundRect(ctx, x, y, w, h, pal.radius * u);
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = u;
      roundRect(ctx, x, y, w, h, pal.radius * u);
      ctx.stroke();
    };

    // title strip (top, full width)
    let topH = 0;
    const hasTitle = o.title.trim() !== '', hasSub = o.subtitle.trim() !== '';
    if (hasTitle || hasSub) {
      const p = 9 * u;
      topH = p * 2 + (hasTitle ? 22 * u : 0) + (hasSub ? 16 * u : 0);
      ctx.save();
      ctx.globalAlpha = 0.93;
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, W, topH);
      ctx.restore();
      ctx.fillStyle = pal.border;
      ctx.fillRect(0, topH - u, W, u);
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'left';
      let y = p;
      if (hasTitle) {
        ctx.font = F(18, 700);
        ctx.fillStyle = pal.fg;
        y += 17 * u;
        ctx.fillText(ellipsize(ctx, o.title.trim(), W - 2 * m), m, y);
        y += 5 * u;
      }
      if (hasSub) {
        ctx.font = F(12.5);
        ctx.fillStyle = pal.muted;
        y += 12 * u;
        ctx.fillText(ellipsize(ctx, o.subtitle.trim(), W - 2 * m), m, y);
      }
    }

    // footer strip (bottom, always)
    ctx.font = F(10.5);
    const footText = `UA Control Map viewer · data: Project Owl / UA Control Map · basemap: ${info.attribution}`;
    const footLines = wrap(ctx, footText, W - 2 * m);
    const lh = 13.5 * u;
    const footH = 12 * u + footLines.length * lh;
    ctx.save();
    ctx.globalAlpha = 0.93;
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, H - footH, W, footH);
    ctx.restore();
    ctx.fillStyle = pal.border;
    ctx.fillRect(0, H - footH, W, u);
    ctx.fillStyle = pal.muted;
    ctx.textBaseline = 'alphabetic';
    footLines.forEach((ln, i) => ctx.fillText(ln, m, H - footH + 6 * u + (i + 1) * lh - 3.5 * u));

    // legend / time box
    const lines: BoxLine[] = [];
    if (o.time) {
      lines.push({ kind: 'title', text: timeLines(time).head });
      const gen = this.host.generated();
      if (gen) lines.push({ kind: 'muted', text: `Data as of ${fmtDate(gen)}` });
      lines.push({ kind: 'muted', text: `Captured ${fmtDateTimeUtc(when)}` });
    }
    if (o.legend) {
      const rows = extra?.legendRows ?? await this.buildLegend(time);
      if (rows.length) {
        if (lines.length) lines.push({ kind: 'rule' });
        lines.push({ kind: 'title', text: 'Legend' });
        for (const g of rows) {
          lines.push({ kind: 'group', text: g.group });
          for (const it of g.items) lines.push({ kind: 'row', text: it.label, img: it.img });
        }
      }
    }
    let boxRect: { x: number; y: number; w: number; h: number } | null = null;
    if (lines.length) {
      const pad = 9 * u, symW = 24 * u, rowH = 17 * u, gap = 7 * u;
      const widthOf = (l: BoxLine) => {
        ctx.font = l.kind === 'title' ? F(12.5, 700) : l.kind === 'group' ? F(11, 700) : l.kind === 'muted' ? F(11) : F(12);
        const tw = ctx.measureText(l.text ?? '').width;
        return l.kind === 'row' ? symW + gap + tw : tw;
      };
      const heightOf = (l: BoxLine) => (l.kind === 'rule' ? 8 * u : l.kind === 'group' ? 18 * u : l.kind === 'row' ? rowH : l.kind === 'title' ? 19 * u : 15 * u);
      const bw = Math.max(...lines.map(widthOf)) + pad * 2;
      const bh = lines.reduce((s, l) => s + heightOf(l), 0) + pad * 2 - 2 * u;
      const bx = o.corner.endsWith('l') ? m : W - m - bw;
      const by = o.corner.startsWith('t') ? topH + m : H - footH - m - bh;
      card(bx, by, bw, bh);
      boxRect = { x: bx, y: by, w: bw, h: bh };
      let y = by + pad - 2 * u;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (const l of lines) {
        const h = heightOf(l);
        const cy = y + h / 2;
        if (l.kind === 'rule') {
          ctx.fillStyle = pal.border;
          ctx.fillRect(bx + pad, cy, bw - 2 * pad, u);
        } else if (l.kind === 'row') {
          ctx.drawImage(l.img!, bx + pad, cy - 8 * u, 24 * u, 16 * u);
          ctx.font = F(12);
          ctx.fillStyle = pal.fg;
          ctx.fillText(l.text!, bx + pad + symW + gap, cy + 0.5 * u);
        } else {
          ctx.font = l.kind === 'title' ? F(12.5, 700) : l.kind === 'group' ? F(11, 700) : F(11);
          ctx.fillStyle = l.kind === 'title' ? pal.fg : l.kind === 'group' ? pal.accent : pal.muted;
          ctx.fillText(l.text!, bx + pad, cy + (l.kind === 'group' ? 3 * u : 0.5 * u));
        }
        y += h;
      }
    }

    // scale bar: bottom-left unless the box is there, else bottom-right
    if (o.scale) {
      const dist = niceDistance(150 * u * info.scaleMpp);
      const barW = dist / info.scaleMpp;
      ctx.font = F(11, 600);
      const label = fmtDist(dist);
      const lw = ctx.measureText(label).width;
      const w = Math.max(barW, lw) + 16 * u, h = 34 * u;
      const left = !(boxRect && o.corner === 'bl');
      const x = left ? m : W - m - w;
      const y = H - footH - m - h;
      card(x, y, w, h);
      ctx.fillStyle = pal.fg;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(label, x + 8 * u, y + 14 * u);
      const by = y + h - 9 * u, bx = x + 8 * u;
      ctx.strokeStyle = pal.fg;
      ctx.lineWidth = 2 * u;
      ctx.beginPath();
      ctx.moveTo(bx, by - 5 * u); ctx.lineTo(bx, by); ctx.lineTo(bx + barW, by); ctx.lineTo(bx + barW, by - 5 * u);
      ctx.stroke();
    }

    // north indicator: top-right unless the box is there, else top-left. The compass rose (which
    // shows north itself) replaces the small arrow when both are ticked.
    const onRight = !(boxRect && o.corner === 'tr');
    if (o.compass) {
      const D = 132 * u, R = D / 2;
      const cx = onRight ? W - m - R : m + R;
      const cy = topH + m + R;
      const img = await this.rose(pal.fg, pal.bg);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((-info.bearing * Math.PI) / 180);
      ctx.drawImage(img, -R, -R, D, D);
      ctx.restore();
    } else if (o.north) {
      const R = 25 * u;
      const cx = onRight ? W - m - R : m + R;
      const cy = topH + m + R;
      card(cx - R, cy - R, R * 2, R * 2);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((-info.bearing * Math.PI) / 180);
      // "N" + needle as one group centred in the card (y from -0.8R to +0.78R)
      const top = -R * 0.38, joint = R * 0.2, bottom = R * 0.78, half = R * 0.22;
      ctx.fillStyle = '#d32f2f';
      ctx.beginPath(); ctx.moveTo(0, top); ctx.lineTo(half, joint); ctx.lineTo(-half, joint); ctx.closePath(); ctx.fill();
      ctx.fillStyle = pal.muted;
      ctx.beginPath(); ctx.moveTo(0, bottom); ctx.lineTo(half, joint); ctx.lineTo(-half, joint); ctx.closePath(); ctx.fill();
      ctx.fillStyle = pal.fg;
      ctx.font = F(10, 700);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('N', 0, -R * 0.6);
      ctx.restore();
    }
    return out;
  }
}
