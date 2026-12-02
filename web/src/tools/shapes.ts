import { attachGestures } from './gesture';
import { buildStyleOptions } from './editor';
import { circleRing, formatDistance, haversine, rectRing, squareCorner, type LngLat, type Pt, type ShapeParams } from './geo';
import type { MapTool, ToolContext } from './types';

const svg = (inner: string) =>
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">'
  + `${inner}</svg>`;
const CIRCLE_ICON = svg('<circle cx="12" cy="12" r="8" fill="currentColor" fill-opacity="0.2"/>');
const RECT_ICON = svg('<rect x="3" y="6" width="18" height="12" rx="1" fill="currentColor" fill-opacity="0.2"/>');
const SQUARE_ICON = svg('<rect x="5" y="5" width="14" height="14" rx="1" fill="currentColor" fill-opacity="0.2"/>');

const MIN_PX = 6;

type Type = 'circle' | 'rect' | 'square';

function createShapeTool(type: Type, label: string, icon: string, hint: string): MapTool {
  let ctx: ToolContext | null = null;
  let detach: (() => void) | null = null;

  const ll = (p: Pt): LngLat => {
    const l = ctx!.map.unproject(p);
    return [l.lng, l.lat];
  };
  /** Shape for a press at path[0] dragged to the last point (Shift turns a rectangle into a square). */
  const build = (path: Pt[], shift: boolean): { q: LngLat; shape: ShapeParams } => {
    const a = ll(path[0]);
    const q = ll(path[path.length - 1]);
    if (type === 'circle') return { q, shape: { type: 'circle', center: a, radiusM: Math.max(1, haversine(a, q)) } };
    const sq = type === 'square' || shift;
    return { q, shape: { type: sq ? 'square' : 'rect', p0: a, p1: sq ? squareCorner(a, q) : q } };
  };
  const ring = (s: ShapeParams) => (s.type === 'circle' ? circleRing(s.center, s.radiusM) : rectRing(s.p0, s.p1));

  return {
    id: type,
    label,
    icon,
    hint,
    activate(c) {
      ctx = c;
      detach = attachGestures(c, {
        drag(path, shift) {
          const { q, shape } = build(path, shift);
          ctx!.view.setDraft({
            kind: 'shape', coords: ring(shape), color: c.options.color, width: c.options.width,
            label: shape.type === 'circle' ? { at: q, text: formatDistance(shape.radiusM) } : undefined,
          });
        },
        dragEnd(path, shift) {
          ctx!.view.setDraft(null);
          const { shape } = build(path, shift);
          const a = ctx!.map.project(ll(path[0]));
          const b = ctx!.map.project(shape.type === 'circle' ? ll(path[path.length - 1]) : shape.p1);
          const dx = Math.abs(a.x - b.x);
          const dy = Math.abs(a.y - b.y);
          if (shape.type === 'circle' ? Math.hypot(dx, dy) < MIN_PX : dx < MIN_PX || dy < MIN_PX) return;
          ctx!.store.add({ kind: 'shape', coords: ring(shape), color: c.options.color, width: c.options.width, shape, fill: c.options.fill });
        },
      }, () => ctx?.view.setDraft(null));
    },
    deactivate() {
      detach?.();
      detach = null;
      ctx?.view.setDraft(null);
      ctx = null;
    },
    clear() { ctx?.view.setDraft(null); },
    undo() { return ctx?.store.undo() ?? false; },
    options: (c, rerender) => buildStyleOptions(c, rerender, 'shape'),
  };
}

const EDIT = 'click a shape to edit (drag corner/radius handles, the cross handle moves it; Fill toggle in the palette) · Del removes · Ctrl+Z undoes · Esc deselects/exits';
export const createCircleTool = (): MapTool =>
  createShapeTool('circle', 'Draw circle', CIRCLE_ICON, `Press at the centre and drag to set the radius · ${EDIT}`);
export const createRectTool = (): MapTool =>
  createShapeTool('rect', 'Draw rectangle', RECT_ICON, `Drag corner to corner (Shift = square) · ${EDIT}`);
export const createSquareTool = (): MapTool =>
  createShapeTool('square', 'Draw square', SQUARE_ICON, `Drag corner to corner (equal sides) · ${EDIT}`);

export type { ToolContext };
