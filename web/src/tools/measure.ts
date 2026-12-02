import type * as maplibregl from 'maplibre-gl';
import type { LngLat } from './geo';
import { MEASURE_COLOR, MEASURE_WIDTH } from './store';
import type { MapTool, ToolContext } from './types';

const RULER_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">'
  + '<path d="M3 17 17 3l4 4L7 21z"/><path d="m7 13 2 2M10 10l2 2M13 7l2 2"/></svg>';

const asLngLat = (p: maplibregl.LngLat): LngLat => [p.lng, p.lat];
const isTyping = (e: KeyboardEvent) => /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement | null)?.tagName ?? '');

/** Polyline distance measurement with cumulative labels. */
export function createMeasureTool(): MapTool {
  let ctx: ToolContext | null = null;
  let coords: LngLat[] = [];
  let cursor: LngLat | null = null;
  let hadDblZoom = true;

  const draw = () => {
    if (!ctx) return;
    const pts = coords.length ? (cursor ? [...coords, cursor] : coords) : [];
    ctx.view.setDraft(pts.length ? { kind: 'measure', coords: pts, color: MEASURE_COLOR, width: MEASURE_WIDTH } : null);
  };
  const reset = () => { coords = []; cursor = null; draw(); };
  const finish = () => {
    if (!ctx) return;
    const done = coords;
    coords = [];
    cursor = null;
    ctx.view.setDraft(null);
    if (done.length >= 2) ctx.store.add({ kind: 'measure', coords: done, color: MEASURE_COLOR, width: MEASURE_WIDTH });
  };

  const onClick = (e: maplibregl.MapMouseEvent) => {
    coords.push(asLngLat(e.lngLat));
    cursor = asLngLat(e.lngLat);
    draw();
  };
  const onMove = (e: maplibregl.MapMouseEvent) => {
    if (!coords.length) return;
    cursor = asLngLat(e.lngLat);
    draw();
  };
  const onDblClick = (e: maplibregl.MapMouseEvent) => {
    e.preventDefault();
    // The two clicks of a double-click each added a vertex; drop the duplicate.
    if (coords.length >= 2 && ctx) {
      const a = ctx.map.project(coords[coords.length - 1]);
      const b = ctx.map.project(coords[coords.length - 2]);
      if (Math.hypot(a.x - b.x, a.y - b.y) < 6) coords.pop();
    }
    finish();
  };
  const onKey = (e: KeyboardEvent) => {
    if (isTyping(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      finish();
    } else if (e.key === 'Backspace' && coords.length) {
      e.preventDefault();
      coords.pop();
      draw();
    }
  };

  return {
    id: 'measure',
    label: 'Measure distance',
    icon: RULER_ICON,
    hint: 'Click to add points · double-click or Enter to finish · Backspace undoes a point · Esc cancels · × on a total removes it',
    activate(c) {
      ctx = c;
      hadDblZoom = c.map.doubleClickZoom.isEnabled();
      c.map.doubleClickZoom.disable();
      c.map.on('click', onClick);
      c.map.on('mousemove', onMove);
      c.map.on('dblclick', onDblClick);
      window.addEventListener('keydown', onKey, true);
    },
    deactivate() {
      if (!ctx) return;
      ctx.map.off('click', onClick);
      ctx.map.off('mousemove', onMove);
      ctx.map.off('dblclick', onDblClick);
      window.removeEventListener('keydown', onKey, true);
      if (hadDblZoom) ctx.map.doubleClickZoom.enable();
      reset();
      ctx = null;
    },
    clear: reset,
    cancel() {
      if (!coords.length) return false;
      reset();
      return true;
    },
    undo() {
      if (coords.length) { coords.pop(); draw(); return true; }
      return ctx?.store.removeLast('measure') ?? false;
    },
  };
}
