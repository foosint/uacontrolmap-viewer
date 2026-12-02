import { attachGestures } from './gesture';
import { buildStyleOptions } from './editor';
import { markerSizeFor } from './store';
import type { MapTool, ToolContext } from './types';

const MARKER_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M12 2.2C8.4 2.2 5.8 4.9 5.8 8.6c0 5 6.2 13.2 6.2 13.2s6.2-8.2 6.2-13.2c0-3.7-2.6-6.4-6.2-6.4z"/><circle cx="12" cy="8.6" r="2.4"/></svg>';

/** Click to drop a pin; icon, colour, size and an optional label come from the palette. */
export function createMarkerTool(): MapTool {
  let detach: (() => void) | null = null;
  let ctx: ToolContext | null = null;
  return {
    id: 'marker',
    label: 'Add marker',
    icon: MARKER_ICON,
    hint: 'Click to place a marker (icon, colour, size, label in the palette) · click a marker to select: cross handle moves it, double-click edits the label · Del removes · Ctrl+Z undoes · Esc deselects/exits',
    activate(c: ToolContext) {
      ctx = c;
      detach = attachGestures(c, {
        click(p) {
          const l = c.map.unproject(p);
          const { color, width, icon, label } = c.options;
          c.store.add({
            kind: 'marker', coords: [[l.lng, l.lat]], color, width, marker: { icon, size: markerSizeFor(width) },
            ...(label.trim() ? { label: label.trim() } : {}),
          });
        },
      }, () => undefined);
    },
    deactivate() { detach?.(); detach = null; ctx = null; },
    undo() { return ctx?.store.undo() ?? false; },
    options: (c, rerender) => buildStyleOptions(c, rerender, 'marker'),
  };
}
