import type * as maplibregl from 'maplibre-gl';
import { boundsOf } from './geo';
import { isEditable, type Editor } from './editor';
import type { Drawing, DrawingStore } from './store';

const svg = (inner: string) =>
  `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${inner}</svg>`;
const EYE = svg('<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>');
const EYE_OFF = svg('<path d="M3 3l18 18"/><path d="M10.6 6.1A9.8 9.8 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 4M6.5 6.9A17 17 0 0 0 2 12s4 7 10 7c1.6 0 3-.4 4.3-1"/>');
const ZOOM = svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>');
const TRASH = svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>');
const CARET = svg('<path d="m9 6 6 6-6 6"/>');

const TYPE_GLYPH: Record<string, string> = { arrow: '➚', circle: '◯', rect: '▭', square: '□', measure: '↔', text: 'T', marker: '⚑' };
const TYPE_NAME: Record<string, string> = { arrow: 'Arrow', circle: 'Circle', rect: 'Rectangle', square: 'Square', measure: 'Measure', text: 'Text', marker: 'Marker' };

const typeOf = (d: Drawing): string => (d.kind === 'shape' ? d.shape?.type ?? 'rect' : d.kind);

interface Row {
  el: HTMLElement;
  glyph: HTMLElement;
  name: HTMLElement;
  eye: HTMLButtonElement;
  renaming: boolean;
}

/** Collapsible "Drawings" section listing every drawing (visibility, rename, zoom, delete, select). */
export class DrawingsList {
  readonly el = document.createElement('section');
  private head = document.createElement('div');
  private toggle = document.createElement('button');
  private allEye = document.createElement('button');
  private body = document.createElement('div');
  private empty = document.createElement('div');
  private rows = new Map<string, Row>();
  private open = true;

  constructor(private map: maplibregl.Map, private store: DrawingStore, private editor: Editor) {
    this.el.className = 'tl-list';
    this.head.className = 'tl-list-head';
    this.toggle.type = 'button';
    this.toggle.className = 'tl-list-toggle';
    this.toggle.setAttribute('aria-expanded', 'true');
    this.toggle.onclick = () => { this.open = !this.open; this.refresh(); };
    this.allEye.type = 'button';
    this.allEye.className = 'tl-icon-btn';
    this.allEye.onclick = () => {
      const anyVisible = this.store.all().some((d) => !d.hidden);
      this.store.setHidden(anyVisible);
    };
    this.head.append(this.toggle, this.allEye);
    this.body.className = 'tl-list-body';
    this.empty.className = 'tl-list-empty';
    this.empty.textContent = 'No drawings yet.';
    this.el.append(this.head, this.body);
    store.onChange(() => this.refresh());
    editor.onSelect(() => this.refresh());
    this.refresh();
  }

  private makeRow(d: Drawing): Row {
    const el = document.createElement('div');
    el.className = 'tl-row-item';
    el.dataset.id = d.id;
    const glyph = document.createElement('span');
    glyph.className = 'tl-row-glyph';
    const name = document.createElement('span');
    name.className = 'tl-row-name';
    const btn = (cls: string, html: string, title: string, fn: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `tl-icon-btn ${cls}`;
      b.innerHTML = html; // static icon markup only
      b.title = title;
      b.onclick = (e) => { e.stopPropagation(); fn(); };
      return b;
    };
    const id = d.id;
    const eye = btn('tl-row-eye', EYE, 'Show / hide', () => {
      const cur = this.store.get(id);
      if (cur) this.store.update(id, { hidden: !cur.hidden }, false);
    });
    const zoom = btn('tl-row-zoom', ZOOM, 'Zoom to', () => { const cur = this.store.get(id); if (cur) this.zoomTo(cur); });
    const del = btn('tl-row-del', TRASH, 'Delete', () => {
      if (this.editor.selectedId === id) this.editor.select(null);
      this.store.remove(id);
    });
    const row: Row = { el, glyph, name, eye, renaming: false };
    name.title = 'Click to select · double-click to rename';
    el.addEventListener('click', () => {
      const cur = this.store.get(id);
      if (!cur) return;
      if (isEditable(cur)) { if (!cur.hidden) this.editor.select(id); } else this.zoomTo(cur);
    });
    name.addEventListener('dblclick', (e) => { e.stopPropagation(); this.rename(row, id); });
    el.append(glyph, name, eye, zoom, del);
    return row;
  }

  private rename(row: Row, id: string): void {
    const d = this.store.get(id);
    if (!d || row.renaming) return;
    row.renaming = true;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'tl-row-input';
    input.value = this.labelOf(d, this.store.all().indexOf(d));
    input.maxLength = 200;
    row.name.replaceChildren(input);
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      row.renaming = false;
      const v = input.value.trim();
      const cur = this.store.get(id);
      if (commit && cur && v !== this.labelOf(cur, this.store.all().indexOf(cur))) {
        this.store.update(id, { label: v || undefined });
      }
      this.refresh();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('blur', () => finish(true));
    input.focus();
    input.select();
  }

  labelOf(d: Drawing, index: number): string {
    if (d.label) return d.label;
    if (d.kind === 'text' && d.text) return d.text.text.split('\n')[0];
    return `${TYPE_NAME[typeOf(d)] ?? 'Drawing'} ${index + 1}`;
  }

  private zoomTo(d: Drawing): void {
    if (d.coords.length === 1) {
      this.map.easeTo({ center: d.coords[0], zoom: Math.max(this.map.getZoom(), 12) });
      return;
    }
    const [sw, ne] = boundsOf(d.coords);
    this.map.fitBounds([sw, ne], { padding: 80, maxZoom: 16, duration: 400 });
  }

  refresh(): void {
    const items = this.store.all();
    this.toggle.innerHTML = `${CARET}<span>Drawings (${items.length})</span>`;
    this.toggle.setAttribute('aria-expanded', String(this.open));
    this.el.classList.toggle('is-collapsed', !this.open);
    const anyVisible = items.some((d) => !d.hidden);
    this.allEye.innerHTML = anyVisible ? EYE : EYE_OFF;
    this.allEye.title = anyVisible ? 'Hide all' : 'Show all';
    this.allEye.hidden = items.length === 0;
    this.body.hidden = !this.open;

    const seen = new Set<string>();
    const order: HTMLElement[] = [];
    items.forEach((d, i) => {
      seen.add(d.id);
      let r = this.rows.get(d.id);
      if (!r) { r = this.makeRow(d); this.rows.set(d.id, r); }
      r.glyph.textContent = TYPE_GLYPH[typeOf(d)] ?? '•';
      r.glyph.style.color = d.color;
      const lbl = this.labelOf(d, i);
      if (!r.renaming && r.name.textContent !== lbl) r.name.textContent = lbl;
      r.eye.innerHTML = d.hidden ? EYE_OFF : EYE;
      r.el.classList.toggle('is-hidden', !!d.hidden);
      r.el.classList.toggle('is-selected', d.id === this.editor.selectedId);
      order.push(r.el);
    });
    for (const [id, r] of this.rows) if (!seen.has(id)) { r.el.remove(); this.rows.delete(id); }
    const want = order.length ? order : [this.empty];
    const cur = Array.from(this.body.children);
    if (cur.length !== want.length || cur.some((c, i) => c !== want[i])) this.body.replaceChildren(...want);
  }
}
