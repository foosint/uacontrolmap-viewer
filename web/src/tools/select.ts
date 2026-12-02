import type { Pt } from './geo';
import { buildStyleOptions } from './editor';
import type { MapTool, ToolContext } from './types';

const SELECT_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M5 3l14 8-6 1.6L10.5 19z"/></svg>';
const CLICK_SLOP_PX = 5;

/** Select / edit: click any drawing to select it and show its handles; the map still pans. */
export function createSelectTool(): MapTool {
  let off: (() => void) | null = null;
  let ctx: ToolContext | null = null;

  return {
    id: 'select',
    label: 'Select / edit',
    icon: SELECT_ICON,
    hint: 'Click a drawing to select it, then drag its handles: round = points / corners / radius, diamond = bend (double-click straightens), cross = move. Double-click text or a marker to edit it · Del removes · Ctrl+Z undoes · Esc deselects/exits',
    activate(c: ToolContext) {
      ctx = c;
      const surface = c.map.getCanvasContainer();
      const canvas = c.map.getCanvas();
      const hadDblZoom = c.map.doubleClickZoom.isEnabled();
      c.map.doubleClickZoom.disable();
      let down: Pt | null = null;
      const local = (e: PointerEvent): Pt => {
        const r = surface.getBoundingClientRect();
        return [e.clientX - r.left, e.clientY - r.top];
      };
      const onDown = (e: PointerEvent) => {
        down = e.isPrimary && e.button === 0 && e.target === canvas ? local(e) : null;
      };
      const onUp = (e: PointerEvent) => {
        if (!down || !e.isPrimary) return;
        const p = local(e);
        const moved = Math.hypot(p[0] - down[0], p[1] - down[1]) > CLICK_SLOP_PX;
        down = null;
        if (!moved && e.type === 'pointerup') c.editor.clickSelect(p);
      };
      surface.addEventListener('pointerdown', onDown);
      surface.addEventListener('pointerup', onUp);
      surface.addEventListener('pointercancel', onUp);
      off = () => {
        surface.removeEventListener('pointerdown', onDown);
        surface.removeEventListener('pointerup', onUp);
        surface.removeEventListener('pointercancel', onUp);
        if (hadDblZoom) c.map.doubleClickZoom.enable();
      };
    },
    deactivate() { off?.(); off = null; ctx = null; },
    undo() { return ctx?.store.undo() ?? false; },
    options: (c, rerender) => buildStyleOptions(c, rerender, null),
  };
}
