import type * as maplibregl from 'maplibre-gl';

export const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

type StyleInput = string | maplibregl.StyleSpecification;

export interface Basemap {
  id: string;
  label: string;
  style: StyleInput;
}

function raster(
  id: string, tiles: string[], maxzoom: number, attribution: string,
): maplibregl.StyleSpecification {
  return {
    version: 8,
    glyphs: GLYPHS, // needed for unit labels on raster basemaps
    sources: { [id]: { type: 'raster', tiles, tileSize: 256, maxzoom, attribution } },
    layers: [{ id, type: 'raster', source: id }],
  };
}

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';

/** Esri imagery with the Boundaries & Places label tiles on top (both raster, keyless). */
function hybrid(): maplibregl.StyleSpecification {
  const st = raster('esri', [`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`], 19,
    'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community');
  st.sources['esri-labels'] = {
    type: 'raster', tiles: [`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`],
    tileSize: 256, maxzoom: 19, attribution: 'Labels &copy; Esri',
  };
  st.layers.push({ id: 'esri-labels', type: 'raster', source: 'esri-labels' });
  return st;
}

const subdomains = (tpl: string) => ['a', 'b', 'c'].map((s) => tpl.replace('{s}', s));

export const BASEMAPS: readonly Basemap[] = [
  {
    // the standard OpenStreetMap ("Carto") raster tiles — default basemap.
    // Usage policy: https://operations.osmfoundation.org/policies/tiles/ (attribution required,
    // no heavy/bulk use; browsers send the page as Referer, which the policy asks for)
    id: 'osm', label: 'OpenStreetMap',
    style: raster('osm', ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], 19,
      '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'),
  },
  { id: 'light', label: 'OSM Light', style: 'https://tiles.openfreemap.org/styles/positron' },
  { id: 'dark', label: 'OSM Dark', style: 'https://tiles.openfreemap.org/styles/dark' },
  { id: 'color', label: 'OSM Color', style: 'https://tiles.openfreemap.org/styles/liberty' },
  {
    id: 'esri', label: 'Esri Satellite',
    style: raster('esri', ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], 19,
      'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community'),
  },
  {
    // satellite + Esri's transparent reference overlay (place names, borders): "hybrid"
    id: 'esri-labels', label: 'Esri Satellite + names',
    style: hybrid(),
  },
  {
    id: 'topo', label: 'OpenTopoMap',
    style: raster('topo', subdomains('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png'), 17,
      'Map data: © OpenStreetMap contributors, SRTM | Map style: © OpenTopoMap (CC-BY-SA)'),
  },
  {
    id: 'cyclosm', label: 'CyclOSM',
    style: raster('cyclosm', subdomains('https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png'), 20,
      '© CyclOSM | Map data © OpenStreetMap contributors'),
  },
];

export const DEFAULT_BASEMAP = 'osm';

// ---- map label size ------------------------------------------------------------------------
// Vector basemaps: every symbol layer's text-size is multiplied. Raster basemaps have their text
// baked into the tiles: those with labels are shown magnified (tileSize > 256 = lower tile zoom).

export const LABEL_SCALES: [number, string][] = [[1, 'Normal'], [1.3, 'Large'], [1.6, 'Extra large']];
const LABEL_KEY = 'uacm.labelScale';
/** Raster sources whose tiles carry place names (satellite imagery itself is never magnified). */
const LABELLED_RASTERS = new Set(['osm', 'topo', 'cyclosm', 'esri-labels']);

let labelScale = (() => {
  const v = Number(localStorage.getItem(LABEL_KEY));
  return LABEL_SCALES.some(([f]) => f === v) ? v : 1.3; // default: large (the source maps' labels are tiny)
})();
export const getLabelScale = () => labelScale;
export function setLabelScale(f: number) {
  labelScale = f;
  try { localStorage.setItem(LABEL_KEY, String(f)); } catch { /* private mode */ }
}

type Json = unknown;
const r2 = (x: number) => Math.round(x * 100) / 100;
/** Multiply a text-size value: number, legacy {stops}, or interpolate / step expression (zoom must stay top-level). */
function scaleSize(v: Json, f: number): Json {
  if (typeof v === 'number') return r2(v * f);
  if (Array.isArray(v)) {
    const op = v[0];
    if (op === 'interpolate' || op === 'interpolate-hcl' || op === 'interpolate-lab') {
      return [op, v[1], v[2], ...v.slice(3).map((x, i) => (i % 2 === 1 ? scaleSize(x, f) : x))];
    }
    if (op === 'step') return ['step', v[1], scaleSize(v[2], f), ...v.slice(3).map((x, i) => (i % 2 === 1 ? scaleSize(x, f) : x))];
    if (op === 'literal') return v;
    return ['*', v, f];
  }
  if (v && typeof v === 'object' && Array.isArray((v as { stops?: unknown }).stops)) {
    const o = v as { stops: [Json, Json][] };
    return { ...o, stops: o.stops.map(([z, x]) => [z, scaleSize(x, f)]) };
  }
  return v;
}

/** MapLibre transformStyle: applied to every basemap style as it loads (initial and on switch). */
export const transformLabels: maplibregl.TransformStyleFunction = (_prev, next) => {
  const f = labelScale;
  if (f === 1) return next;
  const sources = { ...next.sources };
  for (const [id, src] of Object.entries(sources)) {
    if (src.type === 'raster' && LABELLED_RASTERS.has(id)) sources[id] = { ...src, tileSize: Math.round((src.tileSize ?? 256) * f) };
  }
  const layers = next.layers.map((l) => {
    if (l.type !== 'symbol' || !l.layout || !('text-field' in l.layout)) return l;
    const size = (l.layout as Record<string, Json>)['text-size'] ?? 16; // MapLibre default
    return { ...l, layout: { ...l.layout, 'text-size': scaleSize(size, f) } } as typeof l;
  });
  return { ...next, sources, layers };
};

export const basemapById = (id: string | undefined): Basemap =>
  BASEMAPS.find((b) => b.id === id) ?? BASEMAPS[0];

const LAYERS_ICON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">'
  + '<path d="M12 3 3 8l9 5 9-5z"/><path d="m3 12 9 5 9-5"/><path d="m3 16 9 5 9-5"/></svg>';

/** Top-right map control: a layers button that opens a radio menu of basemaps. */
export class BasemapControl implements maplibregl.IControl {
  private container = document.createElement('div');
  private menu = document.createElement('div');
  private button = document.createElement('button');
  private onDocDown = (e: MouseEvent) => { if (!this.container.contains(e.target as Node)) this.close(); };
  private onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') this.close(); };

  constructor(private current: string, private onChange: (b: Basemap) => void) {}

  onAdd(map: maplibregl.Map): HTMLElement {
    const c = this.container;
    c.className = 'maplibregl-ctrl maplibregl-ctrl-group bm-ctrl';
    this.button.type = 'button';
    this.button.title = 'Basemap';
    this.button.setAttribute('aria-label', 'Choose basemap');
    this.button.setAttribute('aria-haspopup', 'true');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.className = 'bm-btn';
    this.button.innerHTML = LAYERS_ICON;
    this.button.onclick = () => (this.menu.hidden ? this.open() : this.close());

    this.menu.className = 'bm-menu';
    this.menu.hidden = true;
    this.menu.setAttribute('role', 'radiogroup');
    for (const b of BASEMAPS) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'basemap';
      input.value = b.id;
      input.checked = b.id === this.current;
      input.onchange = () => {
        this.current = b.id;
        map.setStyle(b.style, { diff: false, transformStyle: transformLabels }); // full reload => 'style.load' re-installs overlays
        this.onChange(b);
        this.close();
      };
      label.append(input, document.createTextNode(' ' + b.label));
      this.menu.appendChild(label);
    }
    // label size for all basemaps (re-applies the current style through transformLabels)
    const size = document.createElement('label');
    size.className = 'bm-size';
    const sel = document.createElement('select');
    for (const [f, t] of LABEL_SCALES) {
      const op = document.createElement('option');
      op.value = String(f);
      op.textContent = t;
      sel.appendChild(op);
    }
    sel.value = String(getLabelScale());
    sel.onchange = () => {
      setLabelScale(Number(sel.value));
      map.setStyle(basemapById(this.current).style, { diff: false, transformStyle: transformLabels });
    };
    size.title = 'Size of place names on the basemap. Raster maps (OpenStreetMap, OpenTopoMap, CyclOSM, Esri names) are magnified, which also enlarges roads and symbols.';
    size.append(document.createTextNode('Label size'), sel);
    this.menu.appendChild(size);
    c.append(this.button, this.menu);
    document.addEventListener('mousedown', this.onDocDown);
    document.addEventListener('keydown', this.onKey);
    return c;
  }

  onRemove(): void {
    document.removeEventListener('mousedown', this.onDocDown);
    document.removeEventListener('keydown', this.onKey);
    this.container.remove();
  }

  /** Programmatically switch basemap (same path as picking it in the menu). */
  select(id: string): void {
    const b = BASEMAPS.find((x) => x.id === id);
    if (!b || b.id === this.current) return;
    const input = this.menu.querySelector<HTMLInputElement>(`input[value="${b.id}"]`);
    if (!input) return;
    input.checked = true;
    input.onchange?.(new Event('change'));
  }

  private open() {
    this.menu.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
  }

  private close() {
    this.menu.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
  }
}
