import type { Pt } from './geo';
import type { ToolContext } from './types';

const CLICK_SLOP_PX = 5;

export interface GestureHandler {
  /** Mid multi-click action (e.g. first point of a two-click arrow): clicks skip selection. */
  busy?(): boolean;
  /** A click that selected nothing. */
  click?(p: Pt): void;
  /** Live press-drag (called once the pointer moved beyond click slop). */
  drag?(path: Pt[], shift: boolean): void;
  dragEnd?(path: Pt[], shift: boolean): void;
  /** Pointer move without a button held. */
  hover?(p: Pt): void;
}

/**
 * Unified pointer handling for the drawing tools: press-drag draws, a click selects an existing
 * drawing (or deselects), otherwise it is passed on to the tool. Returns a detach function.
 */
export function attachGestures(ctx: ToolContext, h: GestureHandler, onCancel: () => void): () => void {
  const surface = ctx.map.getCanvasContainer();
  const canvas = ctx.map.getCanvas();
  const saved = surface.style.touchAction;
  surface.style.touchAction = 'none';
  const hadPan = ctx.map.dragPan.isEnabled();
  const hadDblZoom = ctx.map.doubleClickZoom.isEnabled();
  ctx.map.dragPan.disable();
  ctx.map.doubleClickZoom.disable();
  let path: Pt[] = [];
  let dragging = false;

  const local = (e: PointerEvent): Pt => {
    const r = surface.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const extent = () => Math.max(...path.map((q) => Math.hypot(q[0] - path[0][0], q[1] - path[0][1])));

  const onDown = (e: PointerEvent) => {
    if (!e.isPrimary || e.button !== 0 || e.target !== canvas) return;
    path = [local(e)];
    dragging = true;
    try { surface.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  };
  const onMove = (e: PointerEvent) => {
    const p = local(e);
    if (dragging) {
      const last = path[path.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 2) return;
      path.push(p);
      if (extent() > CLICK_SLOP_PX) h.drag?.(path, e.shiftKey);
    } else if (e.target === canvas) {
      h.hover?.(p);
    }
  };
  const onUp = (e: PointerEvent) => {
    if (!dragging || !e.isPrimary) return;
    dragging = false;
    const end = local(e);
    const last = path[path.length - 1];
    if (Math.hypot(end[0] - last[0], end[1] - last[1]) >= 1) path.push(end);
    const finished = path;
    path = [];
    if (e.type === 'pointercancel') { onCancel(); return; }
    if (Math.max(...finished.map((q) => Math.hypot(q[0] - finished[0][0], q[1] - finished[0][1]))) <= CLICK_SLOP_PX) {
      if (!h.busy?.()) {
        if (ctx.editor.clickSelect(end)) return; // selected / edited / deselected: this click is consumed
      }
      h.click?.(end);
    } else {
      ctx.editor.select(null);
      h.dragEnd?.(finished, e.shiftKey);
    }
  };

  surface.addEventListener('pointerdown', onDown);
  surface.addEventListener('pointermove', onMove);
  surface.addEventListener('pointerup', onUp);
  surface.addEventListener('pointercancel', onUp);
  return () => {
    surface.removeEventListener('pointerdown', onDown);
    surface.removeEventListener('pointermove', onMove);
    surface.removeEventListener('pointerup', onUp);
    surface.removeEventListener('pointercancel', onUp);
    surface.style.touchAction = saved;
    if (hadPan) ctx.map.dragPan.enable();
    if (hadDblZoom) ctx.map.doubleClickZoom.enable();
    dragging = false;
    path = [];
  };
}
