import type * as maplibregl from 'maplibre-gl';
import type { Editor } from './editor';
import type { DrawingStore } from './store';
import type { DrawingsView } from './view';

/** Mutable drawing options shared between the palette and tools. */
export interface ToolOptions {
  color: string;
  /** Line width, or S/M/L size for text and markers. */
  width: number;
  /** Fill shapes (circle/rect/square). */
  fill: boolean;
  /** Text background. */
  bg: 'none' | 'box';
  /** Marker icon id. */
  icon: string;
  /** Label for new markers. */
  label: string;
}

export interface ToolContext {
  map: maplibregl.Map;
  store: DrawingStore;
  view: DrawingsView;
  editor: Editor;
  options: ToolOptions;
}

export interface MapTool {
  id: string;
  label: string;
  /** Inline SVG markup (24x24 viewBox, stroke="currentColor"). */
  icon: string;
  /** One-line usage hint shown in the palette while the tool is active. */
  hint: string;
  activate(ctx: ToolContext): void;
  deactivate(): void;
  /** Clear tool-owned transient/persistent state ("Clear all drawings"). */
  clear?(): void;
  /** Cancel an in-progress action. Return true if something was cancelled (Esc then keeps the tool active). */
  cancel?(): boolean;
  /** Undo the last committed action (Ctrl+Z / Undo button). Return false if nothing to undo. */
  undo?(): boolean;
  /** Extra palette controls shown while the tool is active. */
  options?(ctx: ToolContext, rerender: () => void): HTMLElement | null;
}

const registry: MapTool[] = [];

/** Register a tool (before or after the control is added to the map). */
export function registerTool(tool: MapTool): void {
  if (!registry.some((t) => t.id === tool.id)) registry.push(tool);
}

export function registeredTools(): readonly MapTool[] {
  return registry;
}
