export type Theme = 'light' | 'dark';

const STORE_KEY = 'uacm.theme';
const THEMES: readonly Theme[] = ['light', 'dark'];

/** Stored choice, else the OS preference. */
export function initialTheme(): Theme {
  try {
    const v = localStorage.getItem(STORE_KEY);
    if (v === 'light' || v === 'dark') return v;
    if (v === 'osint') return 'dark'; // migrate the removed third theme
  } catch { /* storage unavailable */ }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function currentTheme(): Theme {
  const t = document.documentElement.dataset.theme;
  return t === 'dark' ? 'dark' : 'light';
}

/** Dark treatment for map label text, embeds, etc. */
export const isDarkTheme = (t: Theme = currentTheme()) => t === 'dark';

/** light <-> dark */
export const nextTheme = (t: Theme = currentTheme()): Theme => THEMES[(THEMES.indexOf(t) + 1) % THEMES.length];

/** Theme button label (the sun/moon icon is chosen by CSS from data-theme). */
export function syncThemeButton(): void {
  const b = document.querySelector<HTMLElement>('.theme-btn');
  if (!b) return;
  const label = 'Toggle dark mode';
  b.title = label;
  b.setAttribute('aria-label', label);
}

export function applyTheme(t: Theme, persist = false): void {
  document.documentElement.dataset.theme = t;
  syncThemeButton();
  if (persist) {
    try { localStorage.setItem(STORE_KEY, t); } catch { /* storage unavailable */ }
  }
}
