import * as maplibregl from 'maplibre-gl';
import {
  controlForMid, curveMid, destination, distToPolyline, haversine, mercMid, pointInRing, rectRing,
  shiftBy, squareCorner, type LngLat, type Pt,
} from './geo';
import { iconSvg, MARKER_ICONS } from './icons';
import { markerSizeFor, textSizeFor, type Drawing, type DrawingStore, type TextBg } from './store';
import type { ToolContext } from './types';
import type { DrawingsView } from './view';

export const COLORS: ReadonlyArray<{ name: string; value: string }> = [
  { name: 'Red', value: '#d32f2f' },
  { name: 'Blue', value: '#1565c0' },
  { name: 'Black', value: '#212121' },
  { name: 'Yellow', value: '#fbc02d' },
  { name: 'Green', value: '#2e7d32' },
];
export const WIDTHS: ReadonlyArray<{ name: string; value: number; short: string }> = [
  { name: 'Thin', value: 3, short: 'S' },
  { name: 'Medium', value: 5, short: 'M' },
  { name: 'Thick', value: 8, short: 'L' },
];

const HIT_PX = 6;
const DRAG_SLOP_PX = 3;
const DOUBLE_TAP_MS = 400;
const MOVE_OFFSET: [number, number] = [0, -30];

type HandleStyle = 'dot' | 'diamond' | 'move' | 'radius';
interface HandleSpec {
  key: string;
  at: LngLat;
  style: HandleStyle;
  /** Pixel offset of the handle from `at` (keeps the move handle clear of the others). */
  offset?: [number, number];
  /** `to`: dragged handle position; `from`: handle position at drag start; `start`: drawing at drag start. */
  drag(to: LngLat, from: LngLat, start: Drawing): void;
  dbl?(): void;
}
interface HandleEl { key: string; el: HTMLElement; marker: maplibregl.Marker }

const MOVE_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/></svg>';

const KIND_NAMES: Record<string, string> = { arrow: 'arrow', shape: 'shape', text: 'text', marker: 'marker', measure: 'measurement' };
export const isEditable = (d: Drawing): boolean => d.kind !== 'measure';

/** Shared selection + handle editing for arrows, shapes, text and markers. */
export class Editor {
  private sel: string | null = null;
  private subs: Array<() => void> = [];
  private specs: HandleSpec[] = [];
  private handles: HandleEl[] = [];
  private lastTap = { key: '', t: 0 };
  private lastClick = { id: '', t: 0 };
  private closeText: (() => void) | null = null;
  private abortText: (() => void) | null = null;

  constructor(private map: maplibregl.Map, private store: DrawingStore, private view: DrawingsView) {
    store.onChange(() => {
      const d = this.selected();
      if (this.sel && (!d || d.hidden)) this.select(null);
      else this.syncHandles();
    });
  }

  get selectedId(): string | null { return this.sel; }
  selected(): Drawing | undefined { return this.sel ? this.store.get(this.sel) : undefined; }
  onSelect(fn: () => void): void { this.subs.push(fn); }

  select(id: string | null): void {
    const d = id ? this.store.get(id) : undefined;
    const next = d && isEditable(d) && !d.hidden ? d.id : null;
    if (next === this.sel) return;
    this.sel = next;
    this.view.setSelected(next);
    this.syncHandles();
    for (const fn of this.subs) fn();
  }

  deleteSelected(): boolean {
    const id = this.sel;
    if (!id) return false;
    this.select(null);
    this.store.remove(id);
    return true;
  }

  /** Apply palette changes to the selection. */
  applyStyle(patch: { color?: string; width?: number; fill?: boolean; bg?: TextBg; icon?: string; label?: string }): void {
    const d = this.selected();
    if (!d) return;
    const p: Parameters<DrawingStore['update']>[1] = {};
    if (patch.color) p.color = patch.color;
    if (patch.width) {
      p.width = patch.width;
      if (d.text) p.text = { ...d.text, size: textSizeFor(patch.width) };
      if (d.marker) p.marker = { ...d.marker, size: markerSizeFor(patch.width) };
    }
    if (patch.fill !== undefined && d.kind === 'shape') p.fill = patch.fill;
    if (patch.bg && d.text) p.text = { ...(p.text ?? d.text), bg: patch.bg };
    if (patch.icon && d.marker) p.marker = { ...(p.marker ?? d.marker), icon: patch.icon };
    if (patch.label !== undefined && d.kind === 'marker') p.label = patch.label || undefined;
    this.store.update(d.id, p);
  }

  // ---- click selection ------------------------------------------------------------------

  /** Click at p: select the drawing under it (double-click on text/marker edits it) or deselect. Returns true if consumed. */
  clickSelect(p: Pt): boolean {
    const hit = this.hitTest(p);
    if (hit) {
      const now = performance.now();
      const d = this.store.get(hit);
      if ((d?.kind === 'text' || d?.kind === 'marker') && this.lastClick.id === hit && now - this.lastClick.t < 450) {
        this.lastClick = { id: '', t: 0 };
        this.select(hit);
        this.editText(hit);
        return true;
      }
      this.lastClick = { id: hit, t: now };
      this.select(hit);
      return true;
    }
    if (this.sel) { this.select(null); return true; }
    return false;
  }

  // ---- hit testing ----------------------------------------------------------------------

  hitTest(p: Pt): string | null {
    const all = this.store.all();
    const proj = (c: LngLat): Pt => { const q = this.map.project(c); return [q.x, q.y]; };
    const inBox = (x0: number, y0: number, x1: number, y1: number) => p[0] >= x0 - 4 && p[0] <= x1 + 4 && p[1] >= y0 - 4 && p[1] <= y1 + 4;
    for (let i = all.length - 1; i >= 0; i--) {
      const d = all[i];
      if (d.hidden || !isEditable(d)) continue;
      if (d.kind === 'text' && d.text) {
        const a = proj(d.coords[0]);
        const lines = d.text.text.split('\n');
        const w = Math.max(...lines.map((l) => l.length)) * d.text.size * 0.6;
        const h = lines.length * d.text.size * 1.25;
        if (inBox(a[0], a[1] - h / 2, a[0] + w, a[1] + h / 2)) return d.id;
      } else if (d.kind === 'marker' && d.marker) {
        const a = proj(d.coords[0]);
        const s = d.marker.size;
        const bottom = d.marker.icon === 'pin' || d.marker.icon === 'flag';
        const top = bottom ? a[1] - s : a[1] - s / 2;
        const end = (bottom ? a[1] : a[1] + s / 2) + (d.label ? 18 : 0);
        const w = Math.max(s, d.label ? d.label.length * 7.5 : 0);
        if (inBox(a[0] - w / 2, top, a[0] + w / 2, end)) return d.id;
      } else if (d.kind !== 'marker' && d.kind !== 'text' && distToPolyline(p, d.coords.map(proj)) <= HIT_PX + d.width / 2) {
        return d.id;
      }
    }
    for (let i = all.length - 1; i >= 0; i--) {
      const d = all[i];
      if (!d.hidden && d.kind === 'shape' && pointInRing(p, d.coords.map(proj))) return d.id;
    }
    return null;
  }

  // ---- handles --------------------------------------------------------------------------

  private specsFor(d: Drawing): HandleSpec[] {
    const id = d.id;
    const upd = (patch: Parameters<DrawingStore['update']>[1]) => this.store.update(id, patch, false);
    const mid = d.coords[Math.floor(d.coords.length / 2)];

    if (d.kind === 'arrow' && d.curve) {
      const cv = d.curve;
      return [
        { key: 'p0', at: cv.p0, style: 'dot', drag: (to, _f, s) => upd({ curve: { ...s.curve!, p0: to } }) },
        { key: 'p1', at: cv.p1, style: 'dot', drag: (to, _f, s) => upd({ curve: { ...s.curve!, p1: to } }) },
        {
          key: 'c', at: curveMid(cv), style: 'diamond',
          drag: (to, _f, s) => upd({ curve: { ...s.curve!, c: controlForMid(s.curve!.p0, s.curve!.p1, to) } }),
          dbl: () => { const cur = this.store.get(id); if (cur?.curve?.c) this.store.update(id, { curve: { ...cur.curve, c: null } }); },
        },
        {
          key: 'mv', at: curveMid(cv), style: 'move', offset: MOVE_OFFSET,
          drag: (to, from, s) => {
            const c = s.curve!;
            upd({ curve: { p0: shiftBy(c.p0, from, to), p1: shiftBy(c.p1, from, to), c: c.c ? shiftBy(c.c, from, to) : null } });
          },
        },
      ];
    }
    if (d.kind === 'arrow' && d.freehand) {
      const pts = d.freehand.pts;
      const out: HandleSpec[] = pts.map((pt, i) => ({
        key: `f${i}`, at: pt, style: 'dot' as const,
        drag: (to: LngLat, _f: LngLat, s: Drawing) => {
          const np = s.freehand!.pts.slice();
          np[i] = to;
          upd({ freehand: { pts: np } });
        },
        dbl: () => {
          const cur = this.store.get(id);
          if (cur?.freehand && cur.freehand.pts.length > 2) {
            const np = cur.freehand.pts.filter((_, k) => k !== i);
            this.store.update(id, np.length === 2 ? { freehand: undefined, curve: { p0: np[0], p1: np[1], c: null }, coords: np } : { freehand: { pts: np } });
          }
        },
      }));
      out.push({
        key: 'mv', at: mid, style: 'move', offset: MOVE_OFFSET,
        drag: (to, from, s) => upd({ freehand: { pts: s.freehand!.pts.map((q) => shiftBy(q, from, to)) } }),
      });
      return out;
    }
    const sh = d.shape;
    if (d.kind === 'shape' && sh?.type === 'circle') {
      return [
        { key: 'move', at: sh.center, style: 'move', drag: (to, _f, s) => upd({ shape: { type: 'circle', center: to, radiusM: (s.shape as typeof sh).radiusM } }) },
        {
          key: 'radius', at: destination(sh.center, 90, sh.radiusM), style: 'radius',
          drag: (to, _f, s) => {
            const c = (s.shape as typeof sh).center;
            upd({ shape: { type: 'circle', center: c, radiusM: Math.max(1, haversine(c, to)) } });
          },
        },
      ];
    }
    if (d.kind === 'shape' && sh && sh.type !== 'circle') {
      const ring = rectRing(sh.p0, sh.p1);
      const out: HandleSpec[] = [0, 1, 2, 3].map((i) => ({
        key: `k${i}`, at: ring[i], style: 'dot' as const,
        drag: (to: LngLat, _f: LngLat, s: Drawing) => {
          const st = s.shape as typeof sh;
          const opp = rectRing(st.p0, st.p1)[(i + 2) % 4];
          upd({ shape: { type: st.type, p0: opp, p1: st.type === 'square' ? squareCorner(opp, to) : to } });
        },
      }));
      out.push({
        key: 'move', at: mercMid(sh.p0, sh.p1), style: 'move',
        drag: (to, from, s) => {
          const st = s.shape as typeof sh;
          upd({ shape: { type: st.type, p0: shiftBy(st.p0, from, to), p1: shiftBy(st.p1, from, to) } });
        },
      });
      return out;
    }
    if (d.kind === 'text' || d.kind === 'marker') {
      return [{
        key: 'move', at: d.coords[0], style: 'move',
        offset: d.kind === 'text' ? [-20, 0] : d.marker && (d.marker.icon === 'pin' || d.marker.icon === 'flag') ? [d.marker.size / 2 + 16, -d.marker.size / 2] : [d.marker!.size / 2 + 16, 0],
        drag: (to) => upd({ coords: [to] }),
        dbl: () => this.editText(id),
      }];
    }
    return [];
  }

  private syncHandles(): void {
    const d = this.selected();
    this.specs = d ? this.specsFor(d) : [];
    const keys = this.specs.map((s) => s.key).join();
    if (keys !== this.handles.map((h) => h.key).join()) {
      for (const h of this.handles) h.marker.remove();
      this.handles = this.specs.map((s) => this.makeHandle(s));
    }
    this.specs.forEach((s, i) => {
      this.handles[i].marker.setLngLat(s.at);
      this.handles[i].marker.setOffset(s.offset ?? [0, 0]);
    });
  }

  private local(e: PointerEvent): Pt {
    const r = this.map.getCanvas().getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private makeHandle(spec: HandleSpec): HandleEl {
    const el = document.createElement('div');
    el.className = `tl-handle tl-handle-${spec.style}`;
    el.dataset.handle = spec.key;
    const dot = document.createElement('span');
    if (spec.style === 'move') dot.innerHTML = MOVE_SVG; // static icon markup
    el.appendChild(dot);
    for (const ev of ['mousedown', 'touchstart', 'click', 'dblclick', 'contextmenu']) el.addEventListener(ev, (e) => e.stopPropagation());

    let drag: { id: number; off: Pt; from: LngLat; start: Drawing; origin: Pt; moved: boolean } | null = null;
    el.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const cur = this.specs.find((s) => s.key === spec.key);
      const start = this.selected();
      if (!cur || !start) return;
      e.stopPropagation();
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      const p = this.local(e);
      const c = this.map.project(cur.at);
      const off = cur.offset ?? [0, 0];
      // Offset so the handle's anchor point (not the pixel-shifted icon) tracks the pointer delta.
      drag = { id: e.pointerId, off: [c.x + off[0] - p[0], c.y + off[1] - p[1]], from: cur.at, start, origin: p, moved: false };
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const p = this.local(e);
      if (!drag.moved) {
        if (Math.hypot(p[0] - drag.origin[0], p[1] - drag.origin[1]) < DRAG_SLOP_PX) return;
        drag.moved = true;
        this.store.checkpoint(); // one undo step per drag
      }
      const cur = this.specs.find((s) => s.key === spec.key);
      const off = cur?.offset ?? [0, 0];
      // handle icon position = pointer + off; the anchored point = icon position - pixel offset
      const l = this.map.unproject([p[0] + drag.off[0] - off[0], p[1] + drag.off[1] - off[1]]);
      cur?.drag([l.lng, l.lat], drag.from, drag.start);
    });
    const end = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      const d = drag;
      drag = null;
      try { el.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      if (d.moved || e.type === 'pointercancel') return;
      const now = performance.now();
      if (this.lastTap.key === spec.key && now - this.lastTap.t < DOUBLE_TAP_MS) {
        this.lastTap = { key: '', t: 0 };
        this.specs.find((s) => s.key === spec.key)?.dbl?.();
      } else {
        this.lastTap = { key: spec.key, t: now };
      }
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);

    const marker = new maplibregl.Marker({ element: el, anchor: 'center', offset: spec.offset ?? [0, 0] }).setLngLat(spec.at).addTo(this.map);
    return { key: spec.key, el, marker };
  }

  // ---- inline text input ----------------------------------------------------------------

  /** Open an inline textarea at `at`. onDone(text) on commit, onDone(null) on cancel (or empty unless allowEmpty). */
  promptText(o: { at: LngLat; text: string; color: string; size: number; allowEmpty?: boolean; onDone: (text: string | null) => void }): void {
    this.closeText?.();
    const wrap = document.createElement('div');
    wrap.className = 'tl-textbox';
    const ta = document.createElement('textarea');
    ta.value = o.text;
    ta.rows = Math.max(1, o.text.split('\n').length);
    ta.spellcheck = false;
    ta.placeholder = 'Text…';
    ta.style.fontSize = `${o.size}px`;
    ta.style.color = o.color;
    wrap.appendChild(ta);
    for (const ev of ['mousedown', 'pointerdown', 'touchstart', 'click', 'dblclick', 'wheel', 'keyup', 'keypress']) {
      wrap.addEventListener(ev, (e) => e.stopPropagation());
    }
    const marker = new maplibregl.Marker({ element: wrap, anchor: 'left' }).setLngLat(o.at).addTo(this.map);
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      this.closeText = null;
      this.abortText = null;
      const v = ta.value.replace(/\s+$/, '');
      marker.remove();
      o.onDone(commit && (v.trim() || o.allowEmpty) ? v : null);
    };
    this.closeText = () => finish(true);
    this.abortText = () => finish(false);
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    ta.addEventListener('input', () => { ta.rows = Math.max(1, ta.value.split('\n').length); });
    setTimeout(() => {
      if (done) return;
      ta.focus();
      ta.select();
      // Clicking a palette control (e.g. closing the palette) abandons the draft instead of committing it.
      ta.addEventListener('blur', (e) => finish(!(e.relatedTarget as Element | null)?.closest?.('.tl-ctrl')));
    }, 0);
  }

  isPrompting(): boolean { return this.closeText !== null; }
  /** Discard an open text input without committing. */
  cancelPrompt(): void { this.abortText?.(); }

  /** Edit the text (text drawings) or label (markers) of a drawing in place. */
  editText(id: string): void {
    const d = this.store.get(id);
    if (!d) return;
    if (d.text) {
      this.promptText({
        at: d.coords[0], text: d.text.text, color: d.color, size: d.text.size,
        onDone: (t) => { if (t !== null && t !== d.text!.text) this.store.update(id, { text: { ...d.text!, text: t } }); },
      });
    } else if (d.kind === 'marker') {
      this.promptText({
        at: d.coords[0], text: d.label ?? '', color: d.color, size: 14, allowEmpty: true,
        onDone: (t) => { if (t !== null && t !== (d.label ?? '')) this.store.update(id, { label: t || undefined }); },
      });
    }
  }
}

export type OptionKind = 'arrow' | 'shape' | 'text' | 'marker';

/** Palette options relevant to the selected drawing, or (nothing selected) to the active tool's new drawings. */
export function buildStyleOptions(ctx: ToolContext, rerender: () => void, toolKind: OptionKind | null): HTMLElement | null {
  const ed = ctx.editor;
  const sel = ed.selected();
  const kind = (sel?.kind === 'measure' ? null : sel?.kind) ?? toolKind;
  if (!kind) return null;
  const o = ctx.options;
  const curColor = sel?.color ?? o.color;
  const curWidth = sel?.width ?? o.width;
  const sizeMode = kind === 'text' || kind === 'marker';
  const wrap = document.createElement('div');
  wrap.className = 'tl-opts';
  const row = (cls = 'tl-row') => { const r = document.createElement('div'); r.className = cls; wrap.appendChild(r); return r; };
  const btn = (parent: HTMLElement, cls: string, title: string, pressed: boolean, fn: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.title = title;
    b.setAttribute('aria-pressed', String(pressed));
    b.onclick = fn;
    parent.appendChild(b);
    return b;
  };

  const colors = row();
  for (const col of COLORS) {
    const b = btn(colors, 'tl-swatch', col.name, curColor === col.value, () => { o.color = col.value; ed.applyStyle({ color: col.value }); rerender(); });
    b.style.background = col.value;
  }
  const widths = row();
  for (const w of WIDTHS) {
    const b = btn(widths, 'tl-width', sizeMode ? `Size ${w.short}` : `${w.name} (${w.value}px)`, curWidth === w.value,
      () => { o.width = w.value; ed.applyStyle({ width: w.value }); rerender(); });
    if (sizeMode) {
      b.textContent = w.short;
    } else {
      const bar = document.createElement('span');
      bar.style.height = `${w.value}px`;
      b.appendChild(bar);
    }
  }
  if (kind === 'shape') {
    const fill = sel ? sel.fill !== false : o.fill;
    const b = btn(row(), 'tl-toggle', 'Fill the shape', fill, () => { o.fill = !fill; ed.applyStyle({ fill: !fill }); rerender(); });
    b.dataset.opt = 'fill';
    b.textContent = fill ? 'Fill: on' : 'Fill: off';
  }
  if (kind === 'text') {
    const bg = sel?.text?.bg ?? o.bg;
    const r = row();
    for (const [v, label] of [['none', 'None (halo)'], ['box', 'Box']] as const) {
      const b = btn(r, 'tl-toggle', `Text background: ${label}`, bg === v, () => { o.bg = v; ed.applyStyle({ bg: v }); rerender(); });
      b.dataset.opt = `bg-${v}`;
      b.textContent = label;
    }
  }
  if (kind === 'marker') {
    const icon = sel?.marker?.icon ?? o.icon;
    const r = row('tl-row tl-icons');
    for (const def of MARKER_ICONS) {
      const b = btn(r, 'tl-icon', def.name, icon === def.id, () => { o.icon = def.id; ed.applyStyle({ icon: def.id }); rerender(); });
      b.dataset.icon = def.id;
      b.innerHTML = iconSvg(def); // static markup built from the built-in icon table
    }
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'tl-label-input';
    input.placeholder = 'Label (optional)';
    input.maxLength = 60;
    input.value = sel ? sel.label ?? '' : o.label;
    input.addEventListener('input', () => { if (!sel) o.label = input.value; });
    input.addEventListener('change', () => { o.label = input.value; ed.applyStyle({ label: input.value }); });
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') input.blur(); });
    wrap.appendChild(input);
  }
  if (sel) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'tl-action tl-delete';
    del.dataset.action = 'delete-selected';
    del.textContent = `Delete ${KIND_NAMES[sel.kind] ?? 'drawing'}`;
    del.title = 'Delete the selected drawing (Del)';
    del.onclick = () => ed.deleteSelected();
    wrap.appendChild(del);
  }
  return wrap;
}

