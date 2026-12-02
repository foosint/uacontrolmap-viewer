import type * as maplibregl from 'maplibre-gl';
import { createArrowTool } from './arrows';
import { Editor } from './editor';
import { DrawingsList } from './list';
import { createMarkerTool } from './marker';
import { createSelectTool } from './select';
import { createCircleTool, createRectTool, createSquareTool } from './shapes';
import { createTextTool } from './text';
import { createMeasureTool } from './measure';
import { DEFAULT_ARROW_COLOR, DrawingStore } from './store';
import { registerTool, registeredTools, type MapTool, type ToolContext } from './types';
import { DrawingsView } from './view';

const WRENCH_ICON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">'
  + '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>';

let activeTool: MapTool | null = null;

/** True while a drawing tool owns map clicks (guard unit/geolocation click handlers with this). */
export function isActive(): boolean {
  return activeTool !== null;
}

const isTyping = (e: KeyboardEvent) => /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement | null)?.tagName ?? '');

/** Top-right map control: a wrench button opening a palette of drawing tools. */
export class ToolsControl implements maplibregl.IControl {
  private container = document.createElement('div');
  private button = document.createElement('button');
  private menu = document.createElement('div');
  private map!: maplibregl.Map;
  private store = new DrawingStore();
  private view!: DrawingsView;
  private ctx!: ToolContext;
  private editor!: Editor;
  private list!: DrawingsList;
  private status = '';
  private fileInput = document.createElement('input');

  constructor() {
    registerTool(createSelectTool());
    registerTool(createMeasureTool());
    registerTool(createArrowTool());
    registerTool(createCircleTool());
    registerTool(createRectTool());
    registerTool(createSquareTool());
    registerTool(createTextTool());
    registerTool(createMarkerTool());
  }

  /** Register an additional tool. */
  static register(tool: MapTool): void { registerTool(tool); }

  isActive(): boolean { return activeTool !== null; }

  /** Move the drawing layers back on top (call after the app (re)adds overlay layers). */
  raise(): void { this.view?.raise(); }

  /** Deactivate the current tool (no-op if none). */
  deactivate(): void {
    if (!activeTool) return;
    activeTool.deactivate();
    activeTool = null;
    this.map.getCanvas().style.cursor = '';
    this.render();
  }

  onAdd(map: maplibregl.Map): HTMLElement {
    this.map = map;
    this.view = new DrawingsView(map, this.store);
    const options = { color: DEFAULT_ARROW_COLOR, width: 5, fill: true, bg: 'none' as const, icon: 'pin', label: '' };
    this.editor = new Editor(map, this.store, this.view);
    this.ctx = { map, store: this.store, view: this.view, editor: this.editor, options };
    this.list = new DrawingsList(map, this.store, this.editor);

    const c = this.container;
    c.className = 'maplibregl-ctrl maplibregl-ctrl-group tl-ctrl';
    this.button.type = 'button';
    this.button.title = 'Tools';
    this.button.setAttribute('aria-label', 'Map tools');
    this.button.setAttribute('aria-haspopup', 'true');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.className = 'tl-btn';
    this.button.innerHTML = WRENCH_ICON;
    this.button.onclick = () => this.setOpen(this.menu.hidden !== false);

    this.menu.className = 'tl-menu';
    this.menu.hidden = true;

    this.fileInput.type = 'file';
    this.fileInput.accept = '.geojson,.json,application/geo+json,application/json';
    this.fileInput.hidden = true;
    this.fileInput.onchange = () => void this.importFile();

    c.append(this.button, this.menu, this.fileInput);
    this.render();
    document.addEventListener('mousedown', this.onDocDown);
    window.addEventListener('keydown', this.onKey, true);
    this.store.onChange(() => this.render());
    this.editor.onSelect(() => {
      // Selecting from the Drawings list (no tool active) switches to Select mode so the handles are usable.
      const sel = registeredTools().find((t) => t.id === 'select');
      if (this.editor.selectedId && !activeTool && sel) this.activate(sel);
      else this.render();
    });
    return c;
  }

  onRemove(): void {
    this.deactivate();
    this.editor.select(null);
    document.removeEventListener('mousedown', this.onDocDown);
    window.removeEventListener('keydown', this.onKey, true);
    this.container.remove();
  }

  private onDocDown = (e: MouseEvent) => {
    if (!activeTool && !this.container.contains(e.target as Node)) this.setOpen(false);
  };

  private onKey = (e: KeyboardEvent) => {
    if (isTyping(e)) return;
    if (e.key === 'Escape') {
      if (activeTool) {
        if (!activeTool.cancel?.() && !this.editor.selectedId) this.deactivate();
        else this.editor.select(null);
        e.stopPropagation();
        e.preventDefault();
      } else if (this.editor.selectedId) {
        this.editor.select(null);
      } else if (!this.menu.hidden) {
        this.setOpen(false);
      }
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.editor.selectedId && !e.ctrlKey && !e.metaKey) {
      if (this.editor.deleteSelected()) {
        e.preventDefault();
        e.stopPropagation();
      }
    } else if (activeTool?.undo && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      e.stopPropagation();
      activeTool.undo();
    }
  };

  private setOpen(open: boolean): void {
    if (!open) this.resetAll();
    this.menu.hidden = !open;
    this.button.setAttribute('aria-expanded', String(open));
  }

  /** Closing the palette fully resets: tool off, selection/handles gone, drafts and text input discarded. */
  private resetAll(): void {
    this.editor?.cancelPrompt();
    this.deactivate();
    this.editor?.select(null);
  }

  private activate(tool: MapTool): void {
    if (activeTool === tool) { this.deactivate(); return; }
    this.deactivate();
    activeTool = tool;
    tool.activate(this.ctx);
    this.map.getCanvas().style.cursor = 'crosshair';
    this.render();
  }

  private render(): void {
    this.button.classList.toggle('is-active', activeTool !== null);
    const m = this.menu;
    m.replaceChildren();

    const grid = document.createElement('div');
    grid.className = 'tl-tools';
    m.appendChild(grid);
    for (const t of registeredTools()) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tl-tool';
      b.dataset.tool = t.id;
      b.setAttribute('aria-pressed', String(activeTool === t));
      b.innerHTML = t.icon;
      b.appendChild(document.createTextNode(t.label));
      b.onclick = () => this.activate(t);
      grid.appendChild(b);
    }

    if (activeTool) {
      const hint = document.createElement('div');
      hint.className = 'tl-hint';
      hint.textContent = activeTool.hint;
      m.appendChild(hint);
      const opts = activeTool.options?.(this.ctx, () => this.render());
      if (opts) m.appendChild(opts);
    }

    m.appendChild(this.list.el);

    const row = document.createElement('div');
    row.className = 'tl-actions';
    if (activeTool?.undo) {
      row.appendChild(this.action('Undo', 'Undo last (Ctrl+Z)', () => { activeTool?.undo?.(); }, 'undo'));
    }
    row.appendChild(this.action('Export GeoJSON', 'Download drawings as .geojson', () => this.exportFile(), 'export'));
    row.appendChild(this.action('Import GeoJSON', 'Add drawings from a .geojson file', () => this.fileInput.click(), 'import'));
    row.appendChild(this.action('Clear all drawings', 'Remove every drawing', () => this.clearAll(), 'clear'));
    m.appendChild(row);

    if (this.status) {
      const s = document.createElement('div');
      s.className = 'tl-status';
      s.textContent = this.status;
      m.appendChild(s);
    }
  }

  private action(label: string, title: string, fn: () => void, id: string): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tl-action';
    b.dataset.action = id;
    b.textContent = label;
    b.title = title;
    b.onclick = fn;
    return b;
  }

  private clearAll(): void {
    if (!this.store.all().length && !activeTool) return;
    if (!confirm('Clear all drawings?')) return;
    for (const t of registeredTools()) t.clear?.();
    this.editor.select(null);
    this.store.clear();
    this.status = '';
    this.render();
  }

  private exportFile(): void {
    const blob = new Blob([JSON.stringify(this.store.toGeoJSON(), null, 2)], { type: 'application/geo+json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `uacm-drawings-${new Date().toISOString().slice(0, 10)}.geojson`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  private async importFile(): Promise<void> {
    const file = this.fileInput.files?.[0];
    this.fileInput.value = '';
    if (!file) return;
    try {
      const n = this.store.importGeoJSON(JSON.parse(await file.text()));
      this.status = n ? `Imported ${n} drawing${n === 1 ? '' : 's'}.` : 'No supported features found.';
    } catch {
      this.status = 'Not a valid GeoJSON file.';
    }
    this.render();
  }
}
