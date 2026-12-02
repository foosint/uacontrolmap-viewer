/**
 * Top-right map control with on/off toggle buttons for display OPTIONS (things that change how
 * layers are drawn, not data layers): unit names on the map, smoothed front-line corners.
 * The layer panel only lists real data layers.
 */
import type * as maplibregl from 'maplibre-gl';
import { TERRAIN_EXAGGERATION } from './mapLayers';

export interface OptionDef {
  id: string; title: string; icon: string;
  /** Only shown while this other option is on (e.g. the true-scale switch of the 3D view). */
  dependsOn?: string;
}

export const DISPLAY_OPTIONS: OptionDef[] = [
  {
    id: 'unit-labels', title: 'Unit names on the map (zoom ≥ 9)',
    icon: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><text x="12" y="16.5" text-anchor="middle" font-size="13" font-weight="700" font-family="Roboto,system-ui,sans-serif" fill="currentColor">Aa</text></svg>',
  },
  {
    id: 'frontline-smooth', title: 'Smooth front-line corners (slightly)',
    icon: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 17 Q8 5 12 11 T21 7"/></svg>',
  },
  {
    id: 'terrain',
    title: `3D terrain: heights exaggerated ${TERRAIN_EXAGGERATION}×` +
      ` (a 100 m hill is drawn ${Math.round(100 * TERRAIN_EXAGGERATION)} m high) because eastern Ukraine is mostly flat and relief would hardly show at true scale.
` +
      'The 1:1 button below switches to true scale. Tilt: right-drag or Ctrl+drag. Elevation: SRTM via AWS Terrain Tiles.',
    icon: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><text x="12" y="16.5" text-anchor="middle" font-size="13" font-weight="700" font-family="Roboto,system-ui,sans-serif" fill="currentColor">3D</text></svg>',
  },
  {
    id: 'terrain-true', dependsOn: 'terrain',
    title: `True scale: show terrain heights 1:1 instead of exaggerated ${TERRAIN_EXAGGERATION}× (relief becomes much subtler)`,
    icon: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><text x="12" y="16" text-anchor="middle" font-size="11" font-weight="700" font-family="Roboto,system-ui,sans-serif" fill="currentColor">1:1</text></svg>',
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
    for (const o of DISPLAY_OPTIONS) if (o.dependsOn) this.buttons.get(o.id)!.hidden = !this.isOn(o.dependsOn);
    return this.container;
  }

  onRemove(): void { this.container.remove(); }

  /** Reflect the state of an option on its button. */
  set(id: string, on: boolean): void {
    this.buttons.get(id)?.setAttribute('aria-pressed', String(on));
    for (const o of DISPLAY_OPTIONS) {
      const b = o.dependsOn === id ? this.buttons.get(o.id) : undefined;
      if (b) b.hidden = !on; // may not exist yet while onAdd builds the buttons
    }
  }
}
