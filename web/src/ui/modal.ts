/**
 * Minimal accessible modal dialog (MUI Dialog look via CSS variables): backdrop, title, close
 * button, scrollable body. Closes on ×, Escape and backdrop click; traps Tab focus while open and
 * restores focus afterwards.
 */
export interface Modal {
  readonly body: HTMLElement;
  open(title: string): void;
  /** Update the title of an open dialog (no focus change). */
  setTitle(title: string): void;
  close(): void;
  isOpen(): boolean;
}

export function createModal(onClose: () => void): Modal {
  const backdrop = document.createElement('div');
  backdrop.className = 'mdl-backdrop';
  backdrop.hidden = true;
  const dlg = document.createElement('div');
  dlg.className = 'mdl';
  dlg.setAttribute('role', 'dialog');
  dlg.setAttribute('aria-modal', 'true');
  const head = document.createElement('div');
  head.className = 'mdl-head';
  const title = document.createElement('h2');
  title.className = 'mdl-title';
  title.id = 'mdl-title';
  dlg.setAttribute('aria-labelledby', title.id);
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'mdl-close';
  x.setAttribute('aria-label', 'Close');
  x.textContent = '×';
  head.append(title, x);
  const body = document.createElement('div');
  body.className = 'mdl-body';
  dlg.append(head, body);
  backdrop.append(dlg);
  document.body.append(backdrop);

  let lastFocus: Element | null = null;
  const close = () => {
    if (backdrop.hidden) return;
    backdrop.hidden = true;
    body.replaceChildren(); // also removes third-party embeds
    (lastFocus as HTMLElement | null)?.focus?.();
    onClose();
  };
  x.onclick = close;
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', (e) => {
    if (backdrop.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); return; }
    if (e.key === 'Tab') { // keep focus inside the dialog
      const f = [...dlg.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
        .filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }, true);

  return {
    body,
    open(t: string) {
      title.textContent = t;
      if (backdrop.hidden) lastFocus = document.activeElement;
      backdrop.hidden = false;
      x.focus();
    },
    setTitle(t: string) { title.textContent = t; },
    close,
    isOpen: () => !backdrop.hidden,
  };
}
