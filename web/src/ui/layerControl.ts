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

export interface RowDef { id: string; label: string; sym: string; range?: boolean; experimental?: boolean }
export interface GroupDef { id: string; name: string; collapsed?: boolean; rows: RowDef[] }

const line = (color: string, w: number, extra = '') =>
  `<line x1="1" y1="6" x2="17" y2="6" stroke="${color}" stroke-width="${w}" ${extra}/>`;
const sq = (fill: string, stroke: string, op = 0.55) =>
  `<rect x="3.5" y="1.5" width="11" height="9" rx="1" fill="${fill}" fill-opacity="${op}" stroke="${stroke}" stroke-width="1.2"/>`;
const unitRU = (op = 1) =>
  `<path d="M9 .8 16.2 6 9 11.2 1.8 6z" fill="${HOSTILE}" stroke="#000" stroke-width="1" opacity="${op}"/>`;
const unitUA = (op = 1) =>
  `<rect x="2.5" y="1.5" width="13" height="9" fill="${FRIEND}" stroke="#000" stroke-width="1" opacity="${op}"/>`;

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
  'ref-rivers': '<path d="M1 7 Q4 2 7 6 T13 6 T17 4" fill="none" stroke="#2b7bb9" stroke-width="1.8" stroke-linecap="round"/>',
  'ref-rail': line('#555', 2) + '<line x1="1" y1="6" x2="17" y2="6" stroke="#fff" stroke-width="1" stroke-dasharray="2 2"/>',
  'ref-oblasts': line('#6d4c8d', 1.4, 'stroke-dasharray="3 2"'),
  'fort-trench': line('#e65100', 1.4),
  'fort-tankditch': line('#795548', 3),
  'fort-dragonteeth': line('#546e7a', 3, 'stroke-dasharray="1 2.4" stroke-linecap="round"'),
  'fort-other': line('#e65100', 1.6, 'stroke-dasharray="4 2"'),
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
    { id: 'areas-ru', label: 'Russian-held' },
    { id: 'areas-ua', label: 'Ukrainian gains' },
    { id: 'areas-other', label: 'Other areas' },
    { id: 'frontline', label: 'Front line' },
    { id: 'changes', label: 'Territory change', range: true, experimental: true },
  ] },
  { id: 'geos', name: 'Geolocations', rows: [
    { id: 'geos-ru', label: 'Russian' },
    { id: 'geos-ua', label: 'Ukrainian' },
  ] },
  { id: 'reference', name: 'Reference', rows: [
    { id: 'ref-rivers', label: 'Rivers (UA)' },
    { id: 'ref-rail', label: 'Railways (UA)' },
    { id: 'ref-oblasts', label: 'Oblast borders (UA/RU)' },
  ] },
  { id: 'forts', name: 'Fortifications', collapsed: true, rows: [
    { id: 'fort-trench', label: 'Trenches' },
    { id: 'fort-tankditch', label: 'Tank ditches' },
    { id: 'fort-dragonteeth', label: "Dragon's teeth" },
    { id: 'fort-other', label: 'General' },
  ] },
].map((g) => ({ ...g, rows: g.rows.map((r) => ({ ...r, sym: SYMBOLS[r.id] })) }));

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
          tag.title = 'Experimental: computed in the browser from the area polygons; may be imprecise';
          label.append(tag);
          label.title = tag.title;
        }
        if (r.range) {
          const tag = document.createElement('span');
          tag.className = 'lc-tag';
          tag.textContent = 'range';
          label.append(tag);
        }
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
