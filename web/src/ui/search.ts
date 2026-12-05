export interface SearchItem {
  id: string;
  label: string;
}

export interface SearchOptions {
  items: SearchItem[];
  placeholder?: string;
  maxResults?: number;
  onSelect: (id: string) => void;
  /** Extra items computed from the raw query, shown first (e.g. "Go to coordinates"). */
  extra?: (query: string) => SearchItem[];
}

export interface Search {
  readonly element: HTMLElement;
  setItems(items: SearchItem[]): void;
  destroy(): void;
}

export function createSearch(parent: HTMLElement, opts: SearchOptions): Search {
  let items = opts.items;
  const max = opts.maxResults ?? 8;
  let active = -1;
  let shown: SearchItem[] = [];

  const root = document.createElement('div');
  root.className = 'panel search';
  const input = document.createElement('input');
  input.type = 'search';
  input.placeholder = opts.placeholder ?? 'Search...';
  input.autocomplete = 'off';
  const list = document.createElement('ul');
  list.hidden = true;
  root.append(input, list);
  parent.appendChild(root);

  function close(): void {
    list.hidden = true;
    active = -1;
  }

  function highlight(): void {
    [...list.children].forEach((c, i) => c.classList.toggle('active', i === active));
  }

  function choose(item: SearchItem): void {
    input.value = item.label;
    close();
    opts.onSelect(item.id);
  }

  function update(): void {
    const q = input.value.trim().toLowerCase();
    list.replaceChildren();
    active = -1;
    if (!q) return close();
    const pre = opts.extra?.(input.value.trim()) ?? [];
    shown = [...pre, ...items.filter((i) => i.label.toLowerCase().includes(q))].slice(0, max);
    for (const item of shown) {
      const li = document.createElement('li');
      li.textContent = item.label;
      if (item.id.startsWith('coord:')) li.className = 'search-coord';
      li.onmousedown = (e) => {
        e.preventDefault();
        choose(item);
      };
      list.appendChild(li);
    }
    list.hidden = shown.length === 0;
  }

  input.oninput = update;
  input.onfocus = update;
  input.onblur = close;
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!shown.length) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      highlight();
    } else if (e.key === 'Enter') {
      const item = shown[active >= 0 ? active : 0];
      if (item && !list.hidden) choose(item);
    } else if (e.key === 'Escape') {
      close();
    }
  };

  return {
    element: root,
    setItems(next) {
      items = next;
      update();
    },
    destroy: () => root.remove(),
  };
}
