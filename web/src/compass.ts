/**
 * Full compass rose with degree marks, docked in the top-left corner of the map
 * (right of the sidebar / its toggle). It rotates with the map bearing so N always
 * points to true north; clicking it resets the map to north-up. Toggled by a map
 * control; the on/off state persists in localStorage.
 */
import type * as maplibregl from 'maplibre-gl';
import './compass.css';

const KEY = 'uacm.compass.on';
const SIZE = 168; // px
const NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

function buildRose(): SVGSVGElement {
  const r = SIZE / 2;
  const svg = svgEl('svg', { width: SIZE, height: SIZE, viewBox: `${-r} ${-r} ${SIZE} ${SIZE}`, class: 'compass-rose' });
  svg.appendChild(svgEl('circle', { r: r - 1.5, class: 'cr-ring cr-face' }));
  svg.appendChild(svgEl('circle', { r: r - 34, class: 'cr-ring cr-inner' }));
  for (let d = 0; d < 360; d += 5) {
    const major = d % 10 === 0;
    const len = d % 30 === 0 ? 10 : major ? 7 : 4;
    const a = (d * Math.PI) / 180;
    const sx = Math.sin(a), sy = -Math.cos(a);
    svg.appendChild(svgEl('line', {
      x1: sx * (r - 2), y1: sy * (r - 2), x2: sx * (r - 2 - len), y2: sy * (r - 2 - len),
      class: major ? 'cr-tick cr-major' : 'cr-tick',
    }));
    if (d % 30 === 0) {
      const card = ({ 0: 'N', 90: 'E', 180: 'S', 270: 'W' } as Record<number, string>)[d];
      const lr = r - 22;
      const t = svgEl('text', {
        x: sx * lr, y: sy * lr, 'text-anchor': 'middle', 'dominant-baseline': 'central',
        transform: `rotate(${d} ${sx * lr} ${sy * lr})`,
        class: card ? (card === 'N' ? 'cr-label cr-card cr-north' : 'cr-label cr-card') : 'cr-label',
      });
      t.textContent = card ?? String(d);
      svg.appendChild(t);
    }
  }
  const ir = r - 34;
  svg.appendChild(svgEl('line', { x1: -ir, y1: 0, x2: ir, y2: 0, class: 'cr-cross' }));
  svg.appendChild(svgEl('line', { x1: 0, y1: -ir, x2: 0, y2: ir, class: 'cr-cross' }));
  svg.appendChild(svgEl('path', { d: `M0 ${-(ir - 2)} L5 -8 L-5 -8 Z`, class: 'cr-needle' }));
  svg.appendChild(svgEl('circle', { r: 2.5, class: 'cr-center' }));
  return svg;
}

export class CompassControl implements maplibregl.IControl {
  private map?: maplibregl.Map;
  private container = document.createElement('div');
  private button = document.createElement('button');
  private hud = document.createElement('div');
  private rose = buildRose();
  private readout = document.createElement('div');
  private shown = false;
  private onRotate = () => this.update();

  constructor() {
    this.hud.className = 'compass-hud';
    this.hud.title = 'Click to reset north';
    this.hud.setAttribute('role', 'button');
    this.hud.setAttribute('aria-label', 'Compass — click to reset the map to north-up');
    this.readout.className = 'compass-readout';
    this.hud.append(this.rose, this.readout);
    this.hud.onclick = () => this.map?.easeTo({ bearing: 0, pitch: 0 });
  }

  onAdd(map: maplibregl.Map): HTMLElement {
    this.map = map;
    this.container.className = 'maplibregl-ctrl maplibregl-ctrl-group compass-ctrl';
    this.button.type = 'button';
    this.button.title = 'Compass with degrees';
    this.button.setAttribute('aria-label', 'Toggle compass');
    this.button.setAttribute('aria-pressed', 'false');
    this.button.innerHTML =
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">'
      + '<circle cx="12" cy="12" r="9"/><path d="M12 5.5l2.2 6.5L12 18.5 9.8 12z" fill="currentColor" stroke="none"/></svg>';
    this.button.onclick = () => this.toggle();
    this.container.appendChild(this.button);
    map.on('rotate', this.onRotate);
    if (localStorage.getItem(KEY) === '1') this.show();
    return this.container;
  }

  onRemove(): void {
    this.hide();
    this.map?.off('rotate', this.onRotate);
    this.container.remove();
    this.map = undefined;
  }

  toggle(): void {
    if (this.shown) this.hide();
    else this.show();
  }

  show(): void {
    if (!this.map) return;
    this.map.getContainer().appendChild(this.hud);
    this.shown = true;
    this.button.setAttribute('aria-pressed', 'true');
    localStorage.setItem(KEY, '1');
    this.update();
  }

  hide(): void {
    this.hud.remove();
    this.shown = false;
    this.button.setAttribute('aria-pressed', 'false');
    localStorage.setItem(KEY, '0');
  }

  isShown(): boolean {
    return this.shown;
  }

  private update(): void {
    if (!this.map || !this.shown) return;
    const b = this.map.getBearing();
    this.rose.style.transform = `rotate(${-b}deg)`;
    const deg = Math.round(((b % 360) + 360) % 360);
    this.readout.textContent = `${deg}°`;
    this.readout.hidden = deg === 0;
  }
}
