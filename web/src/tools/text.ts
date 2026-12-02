import { attachGestures } from './gesture';
import { buildStyleOptions } from './editor';
import type { LngLat } from './geo';
import { textSizeFor } from './store';
import type { MapTool, ToolContext } from './types';

const TEXT_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">'
  + '<path d="M5 6V4h14v2M12 4v16M9 20h6"/></svg>';

/** Click to place a text label (rendered through a MapLibre symbol layer, never as HTML). */
export function createTextTool(): MapTool {
  let ctx: ToolContext | null = null;
  let detach: (() => void) | null = null;

  return {
    id: 'text',
    label: 'Add text',
    icon: TEXT_ICON,
    hint: 'Click to place text · Enter adds, Shift+Enter = new line, Esc cancels · click text to select: drag the cross handle to move, double-click to edit; Box/None background in the palette · Del removes · Esc deselects/exits',
    activate(c: ToolContext) {
      ctx = c;
      detach = attachGestures(c, {
        click(p) {
          const l = c.map.unproject(p);
          const at: LngLat = [l.lng, l.lat];
          const { color, width } = c.options;
          const size = textSizeFor(width);
          c.editor.promptText({
            at, text: '', color, size,
            onDone: (t) => { if (t) c.store.add({ kind: 'text', coords: [at], color, width, text: { text: t, size, bg: c.options.bg } }); },
          });
        },
      }, () => undefined);
    },
    deactivate() {
      detach?.();
      detach = null;
      ctx?.editor.cancelPrompt();
      ctx = null;
    },
    clear() { ctx?.editor.cancelPrompt(); },
    undo() { return ctx?.store.undo() ?? false; },
    options: (c, rerender) => buildStyleOptions(c, rerender, 'text'),
  };
}
