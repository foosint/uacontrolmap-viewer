/**
 * Top-right map control with on/off toggle buttons for display OPTIONS (things that change how
 * layers are drawn, not data layers): unit names on the map, smoothed front-line corners.
 * The layer panel only lists real data layers.
 */
import type * as maplibregl from 'maplibre-gl';

export interface OptionDef { id: string; title: string; icon: string }

export const DISPLAY_OPTIONS: OptionDef[] = [
  {
    id: 'unit-labels', title: 'Unit names on the map (zoom ≥ 9)',
    icon: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><text x="12" y="16.5" text-anchor="middle" font-size="13" font-weight="700" font-family="Roboto,system-ui,sans-serif" fill="currentColor">Aa</text></svg>',
  },
  {
    id: 'frontline-smooth', title: 'Smooth front-line corners (slightly)',
    icon: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 17 Q8 5 12 11 T21 7"/></svg>',
  },
];

export class OptionsControl implements maplibregl.IControl {
  private container = document.createElement('div');
  private buttons = new Map<string, HTMLButtonElement>();

  constructor(private isOn: (id: string) => boolean, private onToggle: (id: string, on: boolean) => void) {}

  onAdd(): HTMLElement {
    this.container.className = 'maplibregl-ctrl maplibregl-ctrl-group opt-ctrl';
    for (const o of DISPLAY_OPTIONS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = o.title;
      b.setAttribute('aria-label', o.title);
      b.innerHTML = o.icon;
      b.onclick = () => {
        const on = b.getAttribute('aria-pressed') !== 'true';
        this.set(o.id, on);
        this.onToggle(o.id, on);
      };
      this.buttons.set(o.id, b);
      this.container.appendChild(b);
      this.set(o.id, this.isOn(o.id));
    }
    return this.container;
  }

  onRemove(): void { this.container.remove(); }

  /** Reflect the state of an option on its button. */
  set(id: string, on: boolean): void {
    this.buttons.get(id)?.setAttribute('aria-pressed', String(on));
  }
}
