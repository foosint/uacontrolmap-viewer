/**
 * Play-mode video export. Renders the play range OFFLINE, frame by frame (no real-time screen
 * recording): for every output frame the app is put at playhead t (host.setPlayhead), the map is
 * rendered at the target size, composited with the screenshot overlays, and encoded as H.264 with
 * WebCodecs, muxed into a fast-start MP4 by mediabunny (loaded lazily). Browsers without H.264
 * WebCodecs fall back to MediaRecorder (real-time paced; WebM or MP4 depending on the browser).
 */
import type * as maplibregl from 'maplibre-gl';
import {
  ShotError, ShotPreview, ShotRenderer, basemapAttribution, loadOptions, metresPerPixel, saveOptions, utcStamp, visibleView,
  type ShotHost, type ShotOptions,
} from './screenshot';
import type { TimeState } from './ui/timeControl';
import './screenshot.css';
import './record.css';

const REC_KEY = 'uacm.rec';
const DAY_MS = 86_400_000;
const toDay = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / DAY_MS);
const dayIso = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const floor8 = (n: number) => Math.max(8, Math.floor(n / 8) * 8);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface RecordHost extends ShotHost {
  /**
   * Prepare the app for offline frames: stop the live play loop and switch on the per-frame
   * animation path (units + front line). Returns a function that restores everything.
   */
  beginRecord(): Promise<() => Promise<void>>;
  /** Show the app at playhead `t` (fractional epoch day); resolve once that day's data is rendered. */
  setPlayhead(t: number): Promise<void>;
}

type Quality = 'low' | 'med' | 'high';
type VRes = '1' | '2' | '720' | '1080';
interface VideoOptions { fps: 24 | 30 | 60; res: VRes; quality: Quality; hold: number }
const VDEFAULTS: VideoOptions = { fps: 30, res: '2', quality: 'med', hold: 1 };
const BPP: Record<Quality, number> = { low: 0.06, med: 0.12, high: 0.2 };

function loadVideoOptions(): VideoOptions {
  const o = { ...VDEFAULTS };
  try {
    const v = JSON.parse(localStorage.getItem(REC_KEY) ?? 'null') as Partial<VideoOptions> | null;
    if (v) {
      if (v.fps === 24 || v.fps === 30 || v.fps === 60) o.fps = v.fps;
      if (v.res === '1' || v.res === '2' || v.res === '720' || v.res === '1080') o.res = v.res;
      if (v.quality === 'low' || v.quality === 'med' || v.quality === 'high') o.quality = v.quality;
      if (typeof v.hold === 'number' && v.hold >= 0 && v.hold <= 10) o.hold = v.hold;
    }
  } catch { /* storage unavailable or corrupt */ }
  return o;
}

const AVC_CANDIDATES = ['avc1.640028', 'avc1.64002a', 'avc1.640032', 'avc1.4d0028', 'avc1.4d0032', 'avc1.42e01f', 'avc1.42e028'];

async function pickAvc(width: number, height: number, bitrate: number, fps: number): Promise<string | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const codec of AVC_CANDIDATES) {
    try {
      const r = await VideoEncoder.isConfigSupported({ codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' } } as VideoEncoderConfig);
      if (r.supported) return codec;
    } catch { /* try next */ }
  }
  return null;
}

interface Sink {
  /** Add the current content of the composite canvas as frame i. */
  add(i: number): Promise<void>;
  finish(): Promise<{ blob: Blob; ext: string; note?: string }>;
  cancel(): Promise<void>;
}

async function mp4Sink(canvas: HTMLCanvasElement, codec: string, bitrate: number, fps: number): Promise<Sink> {
  const mb = await import('mediabunny');
  const target = new mb.BufferTarget();
  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  const source = new mb.CanvasSource(canvas, { codec: 'avc', bitrate, keyFrameInterval: 2, fullCodecString: codec, latencyMode: 'quality' } as ConstructorParameters<typeof mb.CanvasSource>[1]);
  output.addVideoTrack(source, { frameRate: fps });
  await output.start();
  return {
    add: (i) => source.add(i / fps, 1 / fps),
    async finish() {
      source.close();
      await output.finalize();
      return { blob: new Blob([target.buffer!], { type: 'video/mp4' }), ext: 'mp4' };
    },
    cancel: () => output.cancel(),
  };
}

function recorderSink(canvas: HTMLCanvasElement, bitrate: number, fps: number): Sink | null {
  if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) return null;
  const types = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const mime = types.find((t) => MediaRecorder.isTypeSupported(t));
  if (!mime) return null;
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as MediaStreamTrack & { requestFrame?: () => void };
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bitrate });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.start(1000);
  let last = performance.now();
  const stopped = () => new Promise<void>((res) => { rec.onstop = () => res(); });
  const isMp4 = mime.startsWith('video/mp4');
  return {
    async add() {
      track.requestFrame?.();
      // MediaRecorder stamps frames with wall-clock time: pace the output to the target fps
      const wait = 1000 / fps - (performance.now() - last);
      if (wait > 0) await sleep(wait);
      last = performance.now();
    },
    async finish() {
      const done = stopped();
      rec.stop();
      await done;
      return {
        blob: new Blob(chunks, { type: mime.split(';')[0] }), ext: isMp4 ? 'mp4' : 'webm',
        note: isMp4 ? 'Recorded with MediaRecorder (real-time paced); may not play everywhere.' : 'This browser cannot encode MP4; saved as WebM, which may not play in the Windows/macOS/iOS default players.',
      };
    },
    async cancel() { try { rec.stop(); } catch { /* already stopped */ } },
  };
}

export class Recorder {
  private dialog = document.createElement('div');
  private blocker = document.createElement('div');
  private shot: ShotOptions = loadOptions();
  private vid: VideoOptions = loadVideoOptions();
  private form = document.createElement('div');
  private preview!: ShotPreview;
  private progress = document.createElement('div');
  private bar = document.createElement('div');
  private barFill = document.createElement('div');
  private progText = document.createElement('div');
  private statusEl = document.createElement('div');
  private startBtn = document.createElement('button');
  private cancelBtn = document.createElement('button');
  private renderer: ShotRenderer;
  private cancelled = false;
  private busy = false;

  constructor(private map: maplibregl.Map, private host: RecordHost) {
    this.renderer = new ShotRenderer(map, host);
    this.build();
    document.body.appendChild(this.dialog);
  }

  open(): void {
    if (this.busy) return;
    const t = this.host.getTime();
    this.host.pause?.();
    if (t.mode !== 'play') return;
    this.dialog.hidden = false;
    this.setStatus('');
    this.updateEstimate();
    this.preview.start();
    this.dialog.querySelector<HTMLElement>('#rec-in-title')?.focus();
  }

  private close(): void {
    if (this.busy) return;
    this.preview.stop();
    this.dialog.hidden = true;
  }

  // ---------- dialog ----------------------------------------------------------
  private build(): void {
    const d = this.dialog;
    d.className = 'sh-dialog rec-dialog';
    d.id = 'rec-dialog';
    d.hidden = true;
    d.setAttribute('role', 'dialog');
    d.setAttribute('aria-modal', 'false');
    d.setAttribute('aria-labelledby', 'rec-title');
    d.style.right = '10px';
    d.style.top = 'auto';
    d.style.bottom = '90px';
    const head = document.createElement('div');
    head.className = 'sh-head';
    const h = document.createElement('h2');
    h.id = 'rec-title';
    h.textContent = 'Record video (MP4)';
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'sh-x';
    x.textContent = '×';
    x.title = 'Close';
    x.setAttribute('aria-label', 'Close record dialog');
    x.onclick = () => this.close();
    head.append(h, x);
    d.appendChild(head);

    const f = this.form;
    const o = this.shot, v = this.vid;
    // the video is composed like a fixed-size export (overlay scale from the frame width)
    this.preview = new ShotPreview(this.map, this.renderer, () => ({
      o: { ...this.shot, res: 'fixed' },
      aspect: v.res === '720' || v.res === '1080' ? 16 / 9 : null,
      note: v.res === '720' || v.res === '1080' ? 'Fixed video size: the recording may show a somewhat wider area.' : 'Shows the current day; the recording runs over the play range.',
      basemapLabel: this.host.basemapLabel(),
    }));
    f.appendChild(this.preview.el);
    const text = (id: string, label: string, key: 'title' | 'subtitle') => {
      const l = document.createElement('label');
      l.className = 'sh-field';
      const s = document.createElement('span');
      s.textContent = label;
      const i = document.createElement('input');
      i.type = 'text';
      i.id = id;
      i.maxLength = 200;
      i.value = o[key];
      i.oninput = () => { o[key] = i.value; saveOptions(o); this.preview.schedule(); };
      l.append(s, i);
      f.appendChild(l);
    };
    text('rec-in-title', 'Title (optional)', 'title');
    text('rec-in-sub', 'Subtitle / notes (optional)', 'subtitle');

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
    f.appendChild(checks);

    const row = document.createElement('div');
    row.className = 'sh-row';
    const select = (label: string, items: [string, string][], get: () => string, set: (s: string) => void) => {
      const l = document.createElement('label');
      const s = document.createElement('span');
      s.textContent = label;
      const sel = document.createElement('select');
      for (const [val, t] of items) {
        const op = document.createElement('option');
        op.value = val;
        op.textContent = t;
        sel.appendChild(op);
      }
      sel.value = get();
      sel.onchange = () => { set(sel.value); saveOptions(o); this.saveVideo(); this.updateEstimate(); this.preview.schedule(0); };
      l.append(s, sel);
      row.appendChild(l);
    };
    select('Frame rate', [['24', '24 fps'], ['30', '30 fps'], ['60', '60 fps']], () => String(v.fps), (s) => { v.fps = Number(s) as VideoOptions['fps']; });
    select('Resolution', [['1', '1× viewport'], ['2', '2× (max 1920 wide)'], ['720', 'Fixed 1280×720'], ['1080', 'Fixed 1920×1080']], () => v.res, (s) => { v.res = s as VRes; });
    select('Quality', [['low', 'Small file'], ['med', 'Balanced'], ['high', 'High']], () => v.quality, (s) => { v.quality = s as Quality; });
    select('Legend / time box', [['bl', 'Bottom left'], ['br', 'Bottom right'], ['tl', 'Top left'], ['tr', 'Top right']], () => o.corner, (s) => { o.corner = s as ShotOptions['corner']; });
    select('Hold last frame', [['0', 'None'], ['1', '1 s'], ['2', '2 s'], ['3', '3 s'], ['5', '5 s']], () => String(v.hold), (s) => { v.hold = Number(s); });
    f.appendChild(row);

    this.statusEl.className = 'sh-status';
    this.statusEl.setAttribute('role', 'status');
    this.statusEl.setAttribute('aria-live', 'polite');

    const actions = document.createElement('div');
    actions.className = 'sh-actions';
    this.startBtn.type = 'button';
    this.startBtn.className = 'sh-primary';
    this.startBtn.textContent = '⏺ Start recording';
    this.startBtn.onclick = () => void this.start();
    actions.appendChild(this.startBtn);
    f.append(actions);
    d.append(f);

    this.bar.className = 'rec-bar';
    this.bar.appendChild(this.barFill);
    this.barFill.className = 'rec-bar-fill';
    this.bar.setAttribute('role', 'progressbar');
    this.bar.setAttribute('aria-valuemin', '0');
    this.bar.setAttribute('aria-valuemax', '100');
    this.progText.className = 'rec-prog-text';
    this.cancelBtn.type = 'button';
    this.cancelBtn.textContent = 'Cancel';
    this.cancelBtn.onclick = () => { this.cancelled = true; this.progText.textContent = 'Cancelling…'; };
    this.progress.className = 'rec-progress';
    this.progress.hidden = true;
    this.progress.append(this.bar, this.progText, this.cancelBtn);
    d.append(this.progress, this.statusEl);

    this.blocker.className = 'rec-block';
    this.blocker.hidden = true;
    this.blocker.title = 'Recording…';
    document.body.appendChild(this.blocker);

    d.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (this.busy) { this.cancelled = true; } else this.close();
      } else if (e.key === 'Tab') {
        const els = [...d.querySelectorAll<HTMLElement>('button, input, select')].filter((el) => !(el as HTMLButtonElement).disabled && !el.closest('[hidden]'));
        if (!els.length) return;
        const first = els[0], last = els[els.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
  }

  private saveVideo() {
    try { localStorage.setItem(REC_KEY, JSON.stringify(this.vid)); } catch { /* ignore */ }
  }

  private setStatus(msg: string, err = false) {
    this.statusEl.textContent = msg;
    this.statusEl.classList.toggle('sh-err', err);
  }

  private plan(): { from: number; to: number; speed: number; nMain: number; nHold: number; seconds: number } | null {
    const t = this.host.getTime();
    if (t.mode !== 'play') return null;
    const from = toDay(t.from), to = toDay(t.to);
    const speed = Math.max(0.1, t.speed);
    const fps = this.vid.fps;
    const nMain = Math.max(2, Math.ceil(((to - from) / speed) * fps) + 1);
    const nHold = Math.round(this.vid.hold * fps);
    return { from, to, speed, nMain, nHold, seconds: (nMain + nHold) / fps };
  }

  private updateEstimate() {
    const p = this.plan();
    if (!p) return;
    const css = this.targetCss();
    const px = css.w * css.r * css.h * css.r;
    const mb = (px * this.vid.fps * BPP[this.vid.quality] * p.seconds) / 8 / 1e6;
    this.setStatus(`${p.nMain + p.nHold} frames, ${p.seconds.toFixed(1)} s video, ~${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB.`);
  }

  /** CSS size + pixel ratio the map is rendered at (all pixel sizes end up even). */
  private targetCss(): { w: number; h: number; r: number } {
    const v = visibleView(this.map); // viewport sizes: only the part not covered by the sidebar
    const cw = v.w || window.innerWidth, ch = v.h || window.innerHeight;
    switch (this.vid.res) {
      case '720': return { w: 1280, h: 720, r: 1 };
      case '1080': return { w: 1920, h: 1080, r: 1 };
      case '1': return { w: floor8(cw), h: floor8(ch), r: 1 };
      default: {
        const w = floor8(cw);
        return { w, h: floor8(ch), r: Math.min(2, 1920 / w) };
      }
    }
  }

  // ---------- recording -------------------------------------------------------
  private async start(): Promise<void> {
    if (this.busy) return;
    const plan = this.plan();
    if (!plan) { this.setStatus('Switch to Play mode first.', true); return; }
    const vid = { ...this.vid };
    const o: ShotOptions = { ...this.shot, res: 'fixed' };
    const total = plan.nMain + plan.nHold;
    const css = this.targetCss();
    const estMB = (css.w * css.r * css.h * css.r * vid.fps * BPP[vid.quality] * plan.seconds) / 8 / 1e6;
    if (estMB > 500 && !window.confirm(`The video will be roughly ${Math.round(estMB)} MB and is held in memory while encoding. Continue?`)) return;

    this.busy = true;
    this.preview.stop();
    this.cancelled = false;
    this.form.hidden = true;
    this.progress.hidden = false;
    this.blocker.hidden = false;
    this.dialog.setAttribute('aria-busy', 'true');
    this.cancelBtn.focus();
    this.setStatus('Preparing…');

    const map = this.map;
    const container = map.getContainer();
    const savedCss = container.style.cssText;
    const savedCenter = map.getCenter();
    const visCenter = visibleView(map).center; // centre of what the user sees (sidebar excluded)
    const hiddenLayers: string[] = [];
    let restoreHost: (() => Promise<void>) | null = null;
    let sink: Sink | null = null;
    const when = new Date();
    try {
      restoreHost = await this.host.beginRecord();
      container.style.cssText += `;position:fixed;left:0;top:0;right:auto;bottom:auto;width:${css.w}px;height:${css.h}px;visibility:hidden`;
      map.setPixelRatio(css.r);
      map.resize();
      map.jumpTo({ center: visCenter });
      if (!o.annotations) {
        for (const l of map.getStyle().layers) {
          if (l.id.startsWith('uacm-') && (l.layout?.visibility ?? 'visible') !== 'none') {
            map.setLayoutProperty(l.id, 'visibility', 'none');
            hiddenLayers.push(l.id);
          }
        }
      }
      await this.host.setPlayhead(plan.from);
      await this.renderer.waitIdle(8000);
      const frameCanvas = await this.renderer.grabFrame();
      const W = frameCanvas.width & ~1, H = frameCanvas.height & ~1;
      const out = document.createElement('canvas');
      out.width = W;
      out.height = H;
      const bitrate = Math.round(W * H * vid.fps * BPP[vid.quality]);
      const codec = await pickAvc(W, H, bitrate, vid.fps);
      let note = '';
      if (codec) sink = await mp4Sink(out, codec, bitrate, vid.fps);
      else {
        sink = recorderSink(out, bitrate, vid.fps);
        if (!sink) throw new ShotError('This browser cannot encode video (no WebCodecs H.264 and no MediaRecorder).');
        note = 'H.264 encoding is not available here; using MediaRecorder (real-time paced).';
      }

      const k = frameCanvas.width / container.clientWidth;
      const scaleMpp = metresPerPixel(map) / k;
      const attribution = basemapAttribution(map, this.host.basemapLabel());
      const baseTime = this.host.getTime() as Extract<TimeState, { mode: 'play' }>;
      const legendRows = o.legend ? await this.renderer.buildLegend(baseTime) : undefined;
      const t0 = performance.now();
      for (let i = 0; i < total; i++) {
        if (this.cancelled) throw new ShotError('Cancelled.');
        if (i < plan.nMain) {
          const t = Math.min(plan.to, plan.from + (i * plan.speed) / vid.fps);
          await this.host.setPlayhead(t);
          await this.renderer.waitIdle(3000);
          const frame = await this.renderer.grabFrame(frameCanvas);
          const labels = o.annotations ? this.renderer.collectLabels(k) : [];
          const time: TimeState = { ...baseTime, date: dayIso(Math.floor(t + 1e-6)), playing: false };
          await this.renderer.compose(frame, o, when, { k, labels, scaleMpp, bearing: map.getBearing(), attribution }, { time, target: out, legendRows });
        } // hold frames re-use the last composite
        await sink.add(i);
        const done = i + 1, el = (performance.now() - t0) / 1000;
        this.barFill.style.width = `${(done / total) * 100}%`;
        this.bar.setAttribute('aria-valuenow', String(Math.round((done / total) * 100)));
        const eta = Math.max(0, (el / done) * (total - done));
        this.progText.textContent = `Frame ${done}/${total} · ETA ${Math.floor(eta / 60)}:${String(Math.round(eta % 60)).padStart(2, '0')}`;
      }
      this.progText.textContent = 'Encoding…';
      const res = await sink.finish();
      sink = null;
      this.download(res.blob, res.ext, plan, when);
      this.setStatus(`Saved ${W}×${H} ${res.ext.toUpperCase()}, ${total} frames, ${(res.blob.size / 1e6).toFixed(1)} MB.${res.note ? ` ${res.note}` : note ? ` ${note}` : ''}`);
    } catch (e) {
      if (sink) { try { await sink.cancel(); } catch { /* ignore */ } }
      console.error('recording failed', e);
      this.setStatus(e instanceof ShotError ? e.message : e instanceof Error ? `Recording failed: ${e.message}` : 'Recording failed.', !(e instanceof ShotError && e.message === 'Cancelled.'));
    } finally {
      container.style.cssText = savedCss;
      for (const id of hiddenLayers) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible');
      map.setPixelRatio(null as unknown as number);
      map.resize();
      map.jumpTo({ center: savedCenter });
      try { await restoreHost?.(); } catch (e) { console.error('restore failed', e); }
      map.triggerRepaint();
      this.blocker.hidden = true;
      this.progress.hidden = true;
      this.form.hidden = false;
      this.barFill.style.width = '0';
      this.dialog.setAttribute('aria-busy', 'false');
      this.busy = false;
      if (!this.dialog.hidden) this.preview.start();
      this.startBtn.focus();
    }
  }

  private download(blob: Blob, ext: string, plan: { from: number; to: number }, _when: Date): void {
    const a = document.createElement('a');
    const u = URL.createObjectURL(blob);
    a.href = u;
    a.download = `uacm_play_${dayIso(plan.from)}_${dayIso(plan.to)}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 15000);
    void utcStamp;
  }
}
