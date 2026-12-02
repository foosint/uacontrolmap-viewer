/**
 * Right-click menu on empty map spots. Items are produced per click so callers
 * can add context-dependent entries later.
 */
import type * as maplibregl from 'maplibre-gl';
import './contextMenu.css';

export interface MenuItem {
  label: string;
  hint?: string;
  action: () => void;
}

export interface ContextMenuOptions {
  /** Layers whose features count as "not empty" (right-click there shows no menu). */
  featureLayers: string[];
  /** Return false to suppress the menu (e.g. while a drawing tool is active). */
  enabled?: () => boolean;
  items: (e: maplibregl.MapMouseEvent) => MenuItem[];
  /** Menu for a feature under the cursor (first match in featureLayers); null/empty = no menu. */
  featureItems?: (f: maplibregl.MapGeoJSONFeature, e: maplibregl.MapMouseEvent) => MenuItem[] | null;
}

export function createContextMenu(map: maplibregl.Map, opts: ContextMenuOptions): void {
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  map.getContainer().appendChild(menu);

  const close = () => { menu.hidden = true; };

  map.on('contextmenu', (e) => {
    e.preventDefault();
    if (opts.enabled && !opts.enabled()) return close();
    const layers = opts.featureLayers.filter((id) => map.getLayer(id));
    const hits = layers.length ? map.queryRenderedFeatures(e.point, { layers }) : [];
    let items: MenuItem[];
    if (hits.length) {
      // priority = order of featureLayers (e.g. a unit beats a track dot drawn at the same spot)
      const best = layers.map((id) => hits.find((f) => f.layer.id === id)).find((f) => f !== undefined) ?? hits[0];
      const fi = opts.featureItems?.(best, e);
      if (!fi || !fi.length) return close();
      items = fi;
    } else items = opts.items(e);

    menu.replaceChildren();
    for (const item of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.textContent = item.label;
      if (item.hint) {
        const h = document.createElement('span');
        h.className = 'ctx-hint';
        h.textContent = item.hint;
        b.appendChild(h);
      }
      b.onclick = () => { close(); item.action(); };
      menu.appendChild(b);
    }
    // place at the cursor, flipped to stay inside the map
    menu.hidden = false;
    const { clientWidth: W, clientHeight: H } = map.getContainer();
    const x = Math.min(e.point.x, W - menu.offsetWidth - 4);
    const y = Math.min(e.point.y, H - menu.offsetHeight - 4);
    menu.style.left = `${Math.max(4, x)}px`;
    menu.style.top = `${Math.max(4, y)}px`;
    (menu.firstElementChild as HTMLElement | null)?.focus();
  });

  map.on('movestart', close);
  map.on('click', close);
  document.addEventListener('pointerdown', (ev) => { if (!menu.contains(ev.target as Node)) close(); });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !menu.hidden) close(); });
  // suppress the browser menu on the map canvas even where we show nothing
  map.getCanvas().addEventListener('contextmenu', (ev) => ev.preventDefault());
}
