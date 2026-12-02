import { freehandCoords, simplify, type LngLat, type Pt } from './geo';
import { attachGestures } from './gesture';
import { buildStyleOptions } from './editor';
import type { MapTool, ToolContext } from './types';

export { COLORS, WIDTHS } from './editor';

const ARROW_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">'
  + '<path d="M4 19c4-1 6-6 9-9"/><path d="m11 5 8-1-1 8z" fill="currentColor"/></svg>';

/** Freehand smoothing: Douglas-Peucker (px); the curve is a centripetal Catmull-Rom spline through the control points (see geo.freehandCoords). */
const SIMPLIFY_PX = 4;
const MIN_DRAG_PX = 10;

/** 5-point moving average (ends kept) to knock down hand tremor before simplification. */
function denoise(path: readonly Pt[]): Pt[] {
  if (path.length < 5) return path.slice();
  return path.map((p, i) => {
    if (i === 0 || i === path.length - 1) return p;
    const lo = Math.max(0, i - 2);
    const hi = Math.min(path.length - 1, i + 2);
    let x = 0, y = 0;
    for (let k = lo; k <= hi; k++) { x += path[k][0]; y += path[k][1]; }
    return [x / (hi - lo + 1), y / (hi - lo + 1)] as Pt;
  });
}

const MAX_CONTROL_POINTS = 20;

/** Control points of a freehand stroke: denoised, Douglas-Peucker simplified (re-simplified to <= 20 points). */
export function strokeControlPoints(path: readonly Pt[]): Pt[] {
  const clean = denoise(path);
  let tol = SIMPLIFY_PX;
  let pts = simplify(clean, tol);
  while (pts.length > MAX_CONTROL_POINTS) { tol *= 1.4; pts = simplify(clean, tol); }
  return pts;
}

/** Freehand arrows (press-drag, auto-smoothed) or editable straight/curved arrows (click, click). */
export function createArrowTool(): MapTool {
  let ctx: ToolContext | null = null;
  let detach: (() => void) | null = null;
  let pending: LngLat | null = null; // first point of a two-click arrow

  const toLngLat = (p: Pt): LngLat => {
    const l = ctx!.map.unproject(p);
    return [l.lng, l.lat];
  };
  const showDraft = (coords: LngLat[]) => {
    ctx!.view.setDraft(coords.length >= 2
      ? { kind: 'arrow', coords, color: ctx!.options.color, width: ctx!.options.width }
      : null);
  };
  const reset = () => {
    pending = null;
    ctx?.view.setDraft(null);
  };

  return {
    id: 'arrow',
    label: 'Draw arrow',
    icon: ARROW_ICON,
    hint: 'Drag to paint a smoothed arrow · click twice for a straight one · click an arrow to edit it: drag the round handles (double-click a freehand point removes it), the diamond bends (double-click = straighten), the cross handle moves it · Del removes · Ctrl+Z undoes · Esc deselects/exits',
    activate(c) {
      ctx = c;
      detach = attachGestures(c, {
        busy: () => pending !== null,
        drag(path) { showDraft(freehandCoords(strokeControlPoints(path).map(toLngLat))); },
        dragEnd(path) {
          pending = null;
          const start = path[0];
          const extent = Math.max(...path.map((q) => Math.hypot(q[0] - start[0], q[1] - start[1])));
          ctx!.view.setDraft(null);
          if (extent < MIN_DRAG_PX) return;
          const pts = strokeControlPoints(path).map(toLngLat);
          const { color, width } = ctx!.options;
          if (pts.length < 3) {
            const [p0, p1] = [pts[0], pts[pts.length - 1]];
            ctx!.store.add({ kind: 'arrow', coords: [p0, p1], color, width, curve: { p0, p1, c: null } });
          } else {
            ctx!.store.add({ kind: 'arrow', coords: freehandCoords(pts), color, width, freehand: { pts } });
          }
        },
        click(p) {
          const here = toLngLat(p);
          if (pending) {
            const a = pending;
            pending = null;
            ctx!.view.setDraft(null);
            ctx!.store.add({
              kind: 'arrow', coords: [a, here], color: ctx!.options.color, width: ctx!.options.width,
              curve: { p0: a, p1: here, c: null },
            });
          } else {
            pending = here;
          }
        },
        hover(p) { if (pending) showDraft([pending, toLngLat(p)]); },
      }, reset);
    },
    deactivate() {
      detach?.();
      detach = null;
      reset();
      ctx = null;
    },
    clear: reset,
    cancel() {
      if (!pending) return false;
      reset();
      return true;
    },
    undo() {
      if (pending) { reset(); return true; }
      return ctx?.store.undo() ?? false;
    },
    options: (c, rerender) => buildStyleOptions(c, rerender, 'arrow'),
  };
}
