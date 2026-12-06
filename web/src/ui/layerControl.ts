export interface LayerItem {
  id: string;
  label: string;
  checked: boolean;
}

export interface LayerControlOptions {
  title?: string;
  layers: LayerItem[];
  onToggle: (id: string, checked: boolean) => void;
}

export interface LayerControl {
  readonly element: HTMLElement;
  setLayers(layers: LayerItem[]): void;
  /** Day mode dims the range-only rows (they stay usable). */
  setRangeMode(on: boolean): void;
  /** Small muted note after a group name (e.g. data currency); empty string removes it. */
  setGroupNote(groupId: string, text: string, title?: string): void;
  destroy(): void;
}

const STORE_KEY = 'uacm.layers.collapsed';

// colours mirror the map styles in mapLayers.ts
const RU = '#c62828';
const UA = '#1565c0';
const HOSTILE = '#ff8080'; // milsymbol hostile / friendly frame fills
const FRIEND = '#80e0ff';

export interface RowDef { id: string; label: string; sym: string; range?: boolean; experimental?: boolean; info?: string }
export interface GroupDef { id: string; name: string; collapsed?: boolean; rows: RowDef[] }

const line = (color: string, w: number, extra = '') =>
  `<line x1="1" y1="6" x2="17" y2="6" stroke="${color}" stroke-width="${w}" ${extra}/>`;
const sq = (fill: string, stroke: string, op = 0.55) =>
  `<rect x="3.5" y="1.5" width="11" height="9" rx="1" fill="${fill}" fill-opacity="${op}" stroke="${stroke}" stroke-width="1.2"/>`;
const unitRU = (op = 1) =>
  `<path d="M9 .8 16.2 6 9 11.2 1.8 6z" fill="${HOSTILE}" stroke="#000" stroke-width="1" opacity="${op}"/>`;
const unitUA = (op = 1) =>
  `<rect x="2.5" y="1.5" width="13" height="9" fill="${FRIEND}" stroke="#000" stroke-width="1" opacity="${op}"/>`;

/** Heatmap legend: same colour ramp for both sides (the side is chosen by the toggles). */
const HEAT_SYM = '<defs><linearGradient id="lg-heat"><stop offset="0" stop-color="#4169e1"/><stop offset="0.2" stop-color="#00c8be"/><stop offset="0.4" stop-color="#6ed73c"/><stop offset="0.55" stop-color="#f0e128"/><stop offset="0.7" stop-color="#ff9b14"/><stop offset="0.85" stop-color="#f03c1e"/><stop offset="1" stop-color="#af003c"/></linearGradient></defs><rect x="1" y="3" width="16" height="6" rx="1.5" fill="url(#lg-heat)"/>';
const HEAT_INFO = 'Range mode only: where the geolocations of the selected range cluster (blue = few, then green, yellow, red, dark red = most); the scale adapts to how many geolocations the range contains. Independent of the geolocation dots: tick Russian, Ukrainian or both (= all), with or without the dots shown. Fades when zoomed in so single dots stay readable.';

const SYMBOLS: Record<string, string> = {
  'units-ru': unitRU(),
  'units-ua': unitUA(),
  'units-parked': `<rect x="2.5" y="1.5" width="13" height="9" fill="#9aa0a6" fill-opacity=".45" stroke="#6b7280" stroke-width="1" stroke-dasharray="2 1.5" opacity=".7"/>`,
  'unit-labels': '<text x="9" y="9.6" text-anchor="middle" font-size="10" font-weight="600" font-family="system-ui,sans-serif" fill="currentColor">Aa</text>',
  tracks: `<line x1="1" y1="4" x2="17" y2="4" stroke="${RU}" stroke-width="1.5" stroke-dasharray="3 2"/>`
    + `<line x1="1" y1="8.5" x2="17" y2="8.5" stroke="${UA}" stroke-width="1.5" stroke-dasharray="3 2"/>`,
  'areas-ru': sq('#a52714', '#a52714'),
  'areas-ua': sq('#01579b', '#01579b'),
  'areas-other': sq('#ffd600', '#c7a500'),
  frontline: line('#d32f2f', 3, 'stroke-linecap="round"'),
  'frontline-smooth': '<path d="M1 9 Q5 2 9 6 T17 3" fill="none" stroke="#d32f2f" stroke-width="2" stroke-linecap="round"/>',
  changes: `<rect x="2" y="1.5" width="7" height="9" fill="#ff1744" fill-opacity=".7" stroke="#b71c1c" stroke-width="1"/>`
    + `<rect x="9" y="1.5" width="7" height="9" fill="#00b0ff" fill-opacity=".7" stroke="#01579b" stroke-width="1"/>`,
  'geos-ru': `<circle cx="9" cy="6" r="4.3" fill="${RU}" stroke="#fff" stroke-width="1.2"/>`,
  'geos-ua': `<circle cx="9" cy="6" r="4.3" fill="${UA}" stroke="#fff" stroke-width="1.2"/>`,
  'heat-ru': HEAT_SYM,
  'heat-ua': HEAT_SYM,
  'ref-hillshade': '<path d="M1 11 L6 3 L9 7 L12 4 L17 11 Z" fill="#9aa0a6"/><path d="M6 3 L9 7 L7 11 L1 11 Z" fill="#5f6368" fill-opacity=".6"/>',
  'ref-rivers': '<path d="M1 7 Q4 2 7 6 T13 6 T17 4" fill="none" stroke="#2b7bb9" stroke-width="1.8" stroke-linecap="round"/>',
  'ref-rail': line('#555', 2) + '<line x1="1" y1="6" x2="17" y2="6" stroke="#fff" stroke-width="1" stroke-dasharray="2 2"/>',
  'ref-oblasts': line('#6d4c8d', 1.4, 'stroke-dasharray="3 2"'),
  // fortifications: bright core on a dark casing (as drawn on the map)
  'fort-ditches': line('#2b1d00', 3, 'stroke-linecap="round"') + line('#ffc300', 1.5, 'stroke-linecap="round"'),
  'fort-teeth': line('#00323a', 3, 'stroke-linecap="round"') + line('#00fff8', 1.7, 'stroke-dasharray="0.1 3" stroke-linecap="round"'),
  'fort-wire': line('#1e1e1e', 2.4, 'stroke-linecap="round"') + line('#e6e6e6', 0.9, 'stroke-dasharray="3 1.8"'),
};

/** (?) explanations for rows that need one (zoom limits, modes, data caveats). */
const INFO: Record<string, string> = {
  "units-ru": "Unit positions from the source map. Below zoom 9 overlapping symbols are hidden: zoom in to see all units. Click a symbol for details, right-click for its track.",
  "units-ua": "Unit positions from the source map. Below zoom 9 overlapping symbols are hidden: zoom in to see all units. Click a symbol for details, right-click for its track.",
  "units-parked": "Units whose position is unknown. The source map parks them in boxes at sea; they are shown faded.",
  "heat-ru": HEAT_INFO,
  "heat-ua": HEAT_INFO,
  "tracks": "Range mode only: dashed movement paths of all units within the selected range. To see a single unit's track, right-click the unit instead.",
  "areas-other": "Other areas marked on the source map that are neither Russian-held nor Ukrainian gains.",
  "frontline": "Front line of the shown day. In Range mode a dashed red line shows the front line at the start of the range. The curve button (top right) smooths its corners.",
  "changes": "Range mode only: territory gained by Russia (red) or Ukraine (blue) between the start and the end of the range. Experimental: computed in your browser from the area polygons, may be imprecise.",
  "geos-ru": "Geolocated photos / videos. Day mode shows that day's; Range and Play show all within the range, older ones faded. Click a dot for details and source links.",
  "geos-ua": "Geolocated photos / videos. Day mode shows that day's; Range and Play show all within the range, older ones faded. Click a dot for details and source links.",
  "ref-hillshade": "Shaded relief from elevation data (SRTM via AWS Terrain Tiles): shows ridges, valleys and river banks. Combine with the 3D button (top right) for a tilted view.",
  "ref-rivers": "Drawn from zoom level 5 on; river names appear from zoom 9.",
  "ref-rail": "Only drawn from zoom level 6 on: zoom in to see it.",
  "ref-oblasts": "Oblast (region) borders; names are shown between zoom levels 5 and 9.",
  "fort-ditches": "Static data (the same for every date) by Playfra (github.com/playframap), checked for updates twice a day. Only drawn from zoom level 7 on: zoom in to see it. Loaded on first use (a few MB).",
  "fort-teeth": "Static data (the same for every date) by Playfra (github.com/playframap), checked for updates twice a day. Only drawn from zoom level 7 on: zoom in to see it. Loaded on first use (a few MB).",
  "fort-wire": "Static data (the same for every date) by Playfra (github.com/playframap), checked for updates twice a day. Only drawn from zoom level 7 on: zoom in to see it. Loaded on first use (a few MB)."
};

/** Groups + rows (with legend symbol SVG snippets), shared with the screenshot legend. */
export const LEGEND_GROUPS: GroupDef[] = [
  { id: 'units', name: 'Units', rows: [
    { id: 'units-ru', label: 'Russian' },
    { id: 'units-ua', label: 'Ukrainian' },
    { id: 'units-parked', label: 'Position unknown' },
    { id: 'tracks', label: 'Movement tracks', range: true },
  ] },
  { id: 'territory', name: 'Territory', rows: [
    { id: 'frontline', label: 'Front line' },
    { id: 'areas-ru', label: 'Russian-held' },
    { id: 'areas-ua', label: 'Ukrainian gains' },
    { id: 'areas-other', label: 'Other areas' },
    { id: 'changes', label: 'Territory change', range: true, experimental: true },
  ] },
  { id: 'geos', name: 'Geolocations', rows: [
    { id: 'geos-ru', label: 'Russian' },
    { id: 'geos-ua', label: 'Ukrainian' },
  ] },
  { id: 'heat', name: 'Geolocation heatmap', rows: [
    { id: 'heat-ru', label: 'Russian', range: true },
    { id: 'heat-ua', label: 'Ukrainian', range: true },
  ] },
  { id: 'reference', name: 'Reference', rows: [
    { id: 'ref-hillshade', label: 'Hillshade (relief)' },
    { id: 'ref-rivers', label: 'Rivers (UA)' },
    { id: 'ref-rail', label: 'Railways (UA)' },
    { id: 'ref-oblasts', label: 'Oblast borders (UA/RU)' },
  ] },
  { id: 'forts', name: 'Fortifications by Playfra', collapsed: true, rows: [
    { id: 'fort-ditches', label: 'Anti-tank ditches' },
    { id: 'fort-teeth', label: "Dragon's teeth" },
    { id: 'fort-wire', label: 'Barbed wire' },
  ] },
].map((g) => ({ ...g, rows: g.rows.map((r) => ({ ...r, sym: SYMBOLS[r.id], info: INFO[r.id] })) }));

// ---- (?) info hovers: one shared floating tooltip (fixed position, so the scrolling panel can't clip it) ----
let tip: HTMLDivElement | null = null;
function showTip(anchor: HTMLElement, text: string): void {
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'lc-tip';
    tip.setAttribute('role', 'tooltip');
    tip.id = 'lc-tip';
    document.body.append(tip);
  }
  tip.textContent = text;
  tip.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = tip.offsetWidth, h = tip.offsetHeight;
  // prefer the right of the icon; flip left / clamp to the viewport
  let x = r.right + 8;
  if (x + w > innerWidth - 8) x = Math.max(8, r.left - w - 8);
  const y = Math.min(Math.max(8, r.top + r.height / 2 - h / 2), innerHeight - h - 8);
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
  anchor.setAttribute('aria-describedby', tip.id);
}
function hideTip(anchor?: HTMLElement): void {
  if (tip) tip.hidden = true;
  anchor?.removeAttribute('aria-describedby');
}

function infoButton(label: string, text: string): HTMLElement {
  const b = document.createElement('span');
  b.className = 'lc-info';
  b.tabIndex = 0;
  b.setAttribute('role', 'button');
  b.setAttribute('aria-label', `About ${label}`);
  b.textContent = '?';
  b.addEventListener('mouseenter', () => showTip(b, text));
  b.addEventListener('mouseleave', () => hideTip(b));
  b.addEventListener('focus', () => showTip(b, text));
  b.addEventListener('blur', () => hideTip(b));
  // inside the row <label>: a click must not toggle the layer (touch: tap shows the text)
  b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); showTip(b, text); });
  b.addEventListener('keydown', (e) => { if (e.key === 'Escape') { hideTip(b); b.blur(); } });
  return b;
}

function loadCollapsed(): Set<string> {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const a: unknown = JSON.parse(raw);
      if (Array.isArray(a)) return new Set(a.filter((x): x is string => typeof x === 'string'));
    }
  } catch { /* storage unavailable or corrupt */ }
  return new Set(LEGEND_GROUPS.filter((g) => g.collapsed).map((g) => g.id));
}

function saveCollapsed(s: Set<string>): void {
  try { localStorage.setItem(STORE_KEY, JSON.stringify([...s])); } catch { /* ignore */ }
}

export function createLayerControl(parent: HTMLElement, opts: LayerControlOptions): LayerControl {
  const notes = new Map<string, { text: string; title?: string }>();
  const root = document.createElement('div');
  root.className = 'panel layer-control';
  const title = document.createElement('div');
  title.className = 'panel-title';
  title.textContent = opts.title ?? 'Layers';
  const list = document.createElement('div');
  list.className = 'lc-list';
  root.append(title, list);
  parent.appendChild(root);

  const collapsed = loadCollapsed();
  const boxes = new Map<string, HTMLInputElement>();
  const refreshers: (() => void)[] = [];

  function build(checked: Map<string, boolean>): void {
    list.replaceChildren();
    boxes.clear();
    refreshers.length = 0;
    for (const g of LEGEND_GROUPS) {
      const group = document.createElement('div');
      group.className = 'lc-group';
      const body = document.createElement('div');
      body.className = 'lc-items';
      body.id = `lc-body-${g.id}`;

      const head = document.createElement('div');
      head.className = 'lc-head';
      const chev = document.createElement('button');
      chev.type = 'button';
      chev.className = 'lc-chev';
      chev.setAttribute('aria-controls', body.id);
      chev.setAttribute('aria-label', `${g.name} group`);
      chev.innerHTML = '<svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path d="M3 1.5 7 5 3 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      const gLabel = document.createElement('label');
      gLabel.className = 'lc-gname';
      const gBox = document.createElement('input');
      gBox.type = 'checkbox';
      const name = document.createElement('span');
      name.className = 'lc-gtext';
      name.textContent = g.name;
      const note = document.createElement('span');
      note.className = 'lc-gnote';
      note.dataset.groupNote = g.id;
      const n = notes.get(g.id);
      note.textContent = n?.text ?? '';
      if (n?.title) note.title = n.title;
      name.appendChild(note);
      const count = document.createElement('span');
      count.className = 'lc-count';
      gLabel.append(gBox, name, count);
      head.append(chev, gLabel);

      const apply = () => {
        const c = collapsed.has(g.id);
        group.classList.toggle('collapsed', c);
        chev.setAttribute('aria-expanded', String(!c));
        body.hidden = c;
      };
      chev.onclick = () => {
        if (collapsed.has(g.id)) collapsed.delete(g.id); else collapsed.add(g.id);
        apply();
        saveCollapsed(collapsed);
      };

      const childBoxes: HTMLInputElement[] = [];
      const refresh = () => {
        const n = childBoxes.filter((b) => b.checked).length;
        gBox.checked = n === childBoxes.length;
        gBox.indeterminate = n > 0 && n < childBoxes.length;
        count.textContent = `${n}/${childBoxes.length}`;
      };
      refreshers.push(refresh);

      for (const r of g.rows) {
        const label = document.createElement('label');
        label.className = 'lc-row';
        if (r.range) label.classList.add('lc-range');
        label.dataset.layer = r.id;
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = checked.get(r.id) ?? true;
        cb.onchange = () => { opts.onToggle(r.id, cb.checked); refresh(); };
        boxes.set(r.id, cb);
        childBoxes.push(cb);
        const sym = document.createElement('span');
        sym.className = 'lc-sym';
        sym.innerHTML = `<svg viewBox="0 0 18 12" width="18" height="12" aria-hidden="true">${r.sym}</svg>`;
        const text = document.createElement('span');
        text.className = 'lc-label';
        text.textContent = r.label;
        label.append(cb, sym, text);
        if (r.experimental) {
          const tag = document.createElement('span');
          tag.className = 'lc-tag lc-exp';
          tag.textContent = 'exp.';
          label.append(tag);
        }
        if (r.range) {
          const tag = document.createElement('span');
          tag.className = 'lc-tag';
          tag.textContent = 'range';
          label.append(tag);
        }
        if (r.info) label.append(infoButton(r.label, r.info));
        body.appendChild(label);
      }

      gBox.onchange = () => {
        const on = gBox.checked;
        for (const b of childBoxes) {
          if (b.checked === on) continue;
          b.checked = on;
          b.dispatchEvent(new Event('change'));
        }
        refresh();
      };

      refresh();
      apply();
      group.append(head, body);
      list.appendChild(group);
    }
  }

  function setLayers(layers: LayerItem[]): void {
    build(new Map(layers.map((l) => [l.id, l.checked])));
  }

  function setRangeMode(on: boolean): void {
    root.classList.toggle('lc-day', !on);
  }

  function setGroupNote(groupId: string, text: string, title?: string): void {
    notes.set(groupId, { text, title });
    const el = root.querySelector<HTMLElement>(`[data-group-note="${groupId}"]`);
    if (el) { el.textContent = text; el.title = title ?? ''; }
  }

  setLayers(opts.layers);
  setRangeMode(true);
  return { element: root, setLayers, setRangeMode, setGroupNote, destroy: () => root.remove() };
}
