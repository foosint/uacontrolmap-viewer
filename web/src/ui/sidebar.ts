const STORE_KEY = 'uacm.sidebar.collapsed';
const NARROW = '(max-width: 699px)';

export interface Sidebar {
  /** Containers for the sections, in display order. */
  readonly statusEl: HTMLElement;
  readonly searchEl: HTMLElement;
  readonly layersEl: HTMLElement;
  /** Body of the collapsible Stats section (closed by default, open state remembered). */
  readonly statsBody: HTMLElement;
  readonly detailsBody: HTMLElement;
  isExpanded(): boolean;
  /** Rendered width in px (0 when collapsed). */
  width(): number;
  /** Show the Details section (expanding the sidebar and scrolling it into view). */
  showDetails(): void;
  hideDetails(): void;
}

function readCollapsed(): boolean {
  if (window.matchMedia(NARROW).matches) return true;
  try { return localStorage.getItem(STORE_KEY) === '1'; } catch { return false; }
}

function section(cls: string, title?: string): HTMLElement {
  const s = document.createElement('section');
  s.className = `sb-section ${cls}`;
  if (title) {
    const h = document.createElement('h2');
    h.textContent = title;
    s.appendChild(h);
  }
  return s;
}

function iconButton(text: string, title: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'sb-icon-btn';
  b.textContent = text;
  b.title = title;
  b.setAttribute('aria-label', title);
  return b;
}

const SUN = '<svg class="ic-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON = '<svg class="ic-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

export function createSidebar(onCloseDetails: () => void, onToggleTheme: () => void): Sidebar {
  const aside = document.createElement('aside');
  aside.className = 'sidebar';

  const head = document.createElement('header');
  head.className = 'sb-head';
  const title = document.createElement('h1');
  title.textContent = 'UA Control Map';
  const collapseBtn = iconButton('«', 'Collapse sidebar');
  const themeBtn = iconButton('', 'Toggle dark mode');
  themeBtn.classList.add('theme-btn');
  themeBtn.innerHTML = SUN + MOON;
  themeBtn.onclick = onToggleTheme;
  const actions = document.createElement('div');
  actions.className = 'sb-head-actions';
  actions.append(themeBtn, collapseBtn);
  head.append(title, actions);

  const body = document.createElement('div');
  body.className = 'sb-body';

  const statusEl = section('sb-status');
  const searchEl = section('sb-search', 'Search');
  const layersEl = section('sb-layers');
  const statsEl = section('sb-stats');
  const statsDetails = document.createElement('details');
  const statsSummary = document.createElement('summary');
  statsSummary.textContent = 'Stats';
  const statsBody = document.createElement('div');
  statsBody.className = 'stats-body';
  statsDetails.append(statsSummary, statsBody);
  statsEl.appendChild(statsDetails);
  try { statsDetails.open = localStorage.getItem('uacm.stats.open') === '1'; } catch { /* storage unavailable */ }
  statsDetails.addEventListener('toggle', () => {
    try { localStorage.setItem('uacm.stats.open', statsDetails.open ? '1' : '0'); } catch { /* ignore */ }
  });
  const details = section('sb-details');
  details.hidden = true;
  const dHead = document.createElement('div');
  dHead.className = 'sb-details-head';
  const dTitle = document.createElement('h2');
  dTitle.textContent = 'Details';
  const closeBtn = iconButton('×', 'Clear selection');
  closeBtn.onclick = onCloseDetails;
  dHead.append(dTitle, closeBtn);
  const detailsBody = document.createElement('div');
  details.append(dHead, detailsBody);

  body.append(statusEl, statsEl, searchEl, layersEl, details);
  aside.append(head, body);

  const toggle = iconButton('☰', 'Show sidebar');
  toggle.classList.add('sb-toggle');
  document.body.append(aside, toggle);

  let collapsed = readCollapsed();
  const apply = () => {
    aside.hidden = collapsed;
    toggle.hidden = !collapsed;
    document.body.classList.toggle('sb-open', !collapsed);
  };
  const set = (c: boolean) => {
    collapsed = c;
    apply();
    try { localStorage.setItem(STORE_KEY, c ? '1' : '0'); } catch { /* storage unavailable */ }
  };
  collapseBtn.onclick = () => set(true);
  toggle.onclick = () => set(false);
  apply();

  return {
    statusEl, searchEl, layersEl, statsBody, detailsBody,
    isExpanded: () => !collapsed,
    width: () => (collapsed ? 0 : aside.offsetWidth),
    showDetails() {
      if (collapsed) set(false);
      details.hidden = false;
      details.scrollIntoView({ block: 'nearest' });
    },
    hideDetails() { details.hidden = true; },
  };
}
