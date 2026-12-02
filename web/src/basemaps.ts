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
        map.setStyle(b.style, { diff: false }); // full reload => 'style.load' re-installs overlays
        this.onChange(b);
        this.close();
      };
      label.append(input, document.createTextNode(' ' + b.label));
      this.menu.appendChild(label);
    }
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
