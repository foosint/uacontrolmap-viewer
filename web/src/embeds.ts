// On-demand previews of linked social-media posts. Nothing third-party is
// requested until the user clicks "Load preview" (or opted in via the
// "Always load previews" checkbox). Link text comes from untrusted map
// descriptions: it is only ever used after strict regex validation, and all
// embed URLs/attributes are built from the validated parts via DOM APIs.
//
// Theme note: embeds use the theme that is active when they are loaded.
// Already-loaded X/Telegram embeds are NOT re-themed when the theme is toggled;
// previews loaded afterwards pick up the new theme.
import { currentTheme } from './theme';
import { fmtDate } from './dates';

export type Embed =
  | { kind: 'x'; id: string; url: string }
  | { kind: 'tg'; post: string; url: string }
  | { kind: 'bsky'; actor: string; rkey: string; url: string }
  | { kind: 'yt'; id: string; url: string };

const AUTO_KEY = 'uacm.embeds.auto';
const AUTO_MAX = 3;
const TIMEOUT_MS = 8000;

const X_RE = /^https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com)\/(?:i\/web|([A-Za-z0-9_]{1,15}))\/status\/(\d{1,25})(?:[/?#]|$)/i;
const TG_RE = /^https?:\/\/(?:www\.)?t\.me\/(?:s\/)?([A-Za-z0-9_]{4,64})\/(\d{1,12})(?:[/?#]|$)/i;
const BSKY_RE = /^https?:\/\/(?:www\.)?bsky\.app\/profile\/([A-Za-z0-9._:%-]{1,253})\/post\/([A-Za-z0-9]{1,32})(?:[/?#]|$)/i;
const YT_WATCH_RE = /^https?:\/\/(?:www\.|m\.)?youtube\.com\/watch\?(?:[^#\s]*&)?v=([A-Za-z0-9_-]{11})(?:[&#]|$)/i;
const YT_PATH_RE = /^https?:\/\/(?:(?:www\.|m\.)?youtube\.com\/shorts|youtu\.be)\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/i;
const DID_RE = /^did:[a-z]+:[A-Za-z0-9._:%-]+$/;
const HANDLE_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]{0,62}$/;

function classify(u: string): Embed | null {
  let m = X_RE.exec(u);
  if (m) {
    const id = m[2];
    return { kind: 'x', id, url: m[1] ? `https://x.com/${m[1]}/status/${id}` : `https://x.com/i/web/status/${id}` };
  }
  m = TG_RE.exec(u);
  if (m && m[1].toLowerCase() !== 'c') {
    return { kind: 'tg', post: `${m[1]}/${m[2]}`, url: `https://t.me/${m[1]}/${m[2]}` };
  }
  m = BSKY_RE.exec(u);
  if (m) {
    const actor = m[1];
    if (!(DID_RE.test(actor) || HANDLE_RE.test(actor))) return null;
    return { kind: 'bsky', actor, rkey: m[2], url: `https://bsky.app/profile/${actor}/post/${m[2]}` };
  }
  m = YT_WATCH_RE.exec(u) ?? YT_PATH_RE.exec(u);
  if (m) return { kind: 'yt', id: m[1], url: `https://www.youtube.com/watch?v=${m[1]}` };
  return null;
}

/** Extract embeddable post links from raw (untrusted) description text; deduplicated, in order. */
export function findEmbeds(text: string): Embed[] {
  const out: Embed[] = [];
  const seen = new Set<string>();
  for (const raw of text.match(/https?:\/\/[^\s<>"' ]+/gi) ?? []) {
    const u = raw.replace(/[.,;:!?)\]}>*_]+$/, '');
    const e = classify(u);
    if (!e || seen.has(e.url)) continue;
    seen.add(e.url);
    out.push(e);
  }
  return out;
}

// ---------- script loading --------------------------------------------------
const scriptCache = new Map<string, Promise<void>>();
function loadScript(src: string): Promise<void> {
  let p = scriptCache.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.async = true;
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('script failed'));
      document.head.appendChild(s);
    });
    p.catch(() => scriptCache.delete(src)); // allow a retry later
    scriptCache.set(src, p);
  }
  return p;
}

interface Twttr { widgets?: { createTweet(id: string, el: HTMLElement, o: Record<string, unknown>): Promise<HTMLElement | undefined> } }
declare global { interface Window { twttr?: Twttr; bluesky?: { scan?: (root?: ParentNode) => void } } }

// ---------- loaders: each fills `el`; resolves true when something rendered ---
const dark = () => currentTheme() !== 'light';

/** Official X embed (widgets.js). Often blocked by tracking protection / ad blockers. */
async function loadXOfficial(e: Extract<Embed, { kind: 'x' }>, el: HTMLElement): Promise<boolean> {
  await loadScript('https://platform.twitter.com/widgets.js');
  const w = window.twttr?.widgets;
  if (!w) return false;
  const node = await w.createTweet(e.id, el, { theme: dark() ? 'dark' : 'light', dnt: true, conversation: 'none', width: 300 });
  return !!node;
}

/** Resolve within `ms` or give up (false) — the inner promise keeps running but is ignored. */
function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = window.setTimeout(() => resolve(fallback), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
  });
}

interface FxTweet {
  url: string; text: string; created_timestamp?: number;
  author?: { name?: string; screen_name?: string; avatar_url?: string };
  media?: { photos?: { url: string }[]; videos?: { thumbnail_url?: string; url?: string }[] };
}

const el2 = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

/** Text with clickable http(s) links — built from DOM nodes (never innerHTML of untrusted text). */
function linkified(text: string): DocumentFragment {
  const f = document.createDocumentFragment();
  const re = /https?:\/\/[^\s]+/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    f.append(text.slice(last, m.index));
    const a = el2('a', undefined, m[0].length > 40 ? m[0].slice(0, 38) + '…' : m[0]);
    a.href = m[0]; a.target = '_blank'; a.rel = 'noopener noreferrer';
    f.append(a);
    last = (m.index ?? 0) + m[0].length;
  }
  f.append(text.slice(last));
  return f;
}

/**
 * Fallback X preview: our own card rendered from the FxTwitter API (api.fxtwitter.com, CORS-enabled,
 * not on tracker lists). Only requested after the user asked for a preview.
 */
async function loadXCard(e: Extract<Embed, { kind: 'x' }>, el: HTMLElement): Promise<boolean> {
  const r = await fetch(`https://api.fxtwitter.com/status/${e.id}`, { referrerPolicy: 'no-referrer' });
  if (!r.ok) return false;
  const j = await r.json() as { code?: number; tweet?: FxTweet };
  const t = j.tweet;
  if (!t || typeof t.text !== 'string') return false;
  const card = el2('div', 'emb-xcard');
  const head = el2('div', 'xc-head');
  // avatar with a letter fallback: tracker/ad blockers often block pbs.twimg.com profile images
  const initial = el2('span', 'xc-avatar xc-initial', (t.author?.name || t.author?.screen_name || '?').trim().charAt(0).toUpperCase());
  if (t.author?.avatar_url && /^https:\/\/pbs\.twimg\.com\//.test(t.author.avatar_url)) {
    const img = el2('img', 'xc-avatar');
    img.alt = ''; img.referrerPolicy = 'no-referrer';
    img.onerror = () => img.replaceWith(initial);
    img.src = t.author.avatar_url;
    head.append(img);
  } else head.append(initial);
  const who = el2('div', 'xc-who');
  who.append(el2('b', undefined, t.author?.name ?? ''), el2('span', 'xc-handle', t.author?.screen_name ? `@${t.author.screen_name}` : ''));
  head.append(who);
  if (t.created_timestamp) head.append(el2('span', 'xc-date', fmtDate(Math.floor(t.created_timestamp / 86400))));
  const body = el2('div', 'xc-text');
  body.append(linkified(t.text));
  card.append(head, body);
  const imgs = [
    ...(t.media?.photos ?? []).map((ph) => ph.url),
    ...(t.media?.videos ?? []).map((v) => v.thumbnail_url).filter((u): u is string => !!u),
  ].filter((u) => /^https:\/\/(pbs|video)\.twimg\.com\//.test(u)).slice(0, 4);
  if (imgs.length) {
    const g = el2('div', `xc-media n${imgs.length}`);
    for (const u of imgs) {
      const a = el2('a');
      a.href = t.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      const img = el2('img');
      img.src = u.replace(/\?name=orig$/, '?name=small'); img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
      a.append(img);
      g.append(a);
    }
    let failed = 0;
    g.querySelectorAll('img').forEach((im) => {
      im.onerror = () => {
        im.parentElement?.remove();
        if (++failed === imgs.length) {
          const note = el2('div', 'xc-note', '');
          const a = el2('a', undefined, 'open on X');
          a.href = t.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
          note.append(`🖼 ${imgs.length} image${imgs.length > 1 ? 's' : ''} blocked by the browser — `, a);
          g.replaceWith(note);
        }
      };
    });
    card.append(g);
    if (t.media?.videos?.length) card.append(el2('div', 'xc-note', '▶ contains video — open on X to play'));
  }
  const foot = el2('div', 'xc-foot');
  const open = el2('a', undefined, 'Open on X');
  open.href = e.url; open.target = '_blank'; open.rel = 'noopener noreferrer';
  foot.append(el2('span', undefined, 'via FxTwitter · '), open);
  card.append(foot);
  el.replaceChildren(card);
  return true;
}

/**
 * X preview: try the official embed first (short timeout — it is frequently blocked by browser
 * tracking protection / ad blockers, which made every X preview fail); fall back to a card from the
 * FxTwitter API.
 */
const X_BLOCKED_KEY = 'uacm.embeds.xOfficialBlocked';
async function loadX(e: Extract<Embed, { kind: 'x' }>, el: HTMLElement): Promise<boolean> {
  // once the official widget failed in this session (blocked), go straight to the card
  let blocked = false;
  try { blocked = sessionStorage.getItem(X_BLOCKED_KEY) === '1'; } catch { /* storage unavailable */ }
  if (!blocked) {
    const official = await within(loadXOfficial(e, el).catch(() => false), 3500, false);
    if (official && el.querySelector('iframe')) return true;
    if (!window.twttr?.widgets) { try { sessionStorage.setItem(X_BLOCKED_KEY, '1'); } catch { /* ignore */ } }
  }
  el.replaceChildren();
  return loadXCard(e, el);
}

/** Resolves true as soon as a widget iframe shows up inside `el`, false if `el` is detached. */
function waitForIframe(el: HTMLElement): Promise<boolean> {
  return new Promise((resolve) => {
    const t = window.setInterval(() => {
      if (!el.isConnected) { clearInterval(t); resolve(false); }
      else if (el.querySelector('iframe')) { clearInterval(t); resolve(true); }
    }, 200);
  });
}

function loadTg(e: Extract<Embed, { kind: 'tg' }>, el: HTMLElement): Promise<boolean> {
  const s = document.createElement('script');
  s.async = true;
  s.src = 'https://telegram.org/js/telegram-widget.js?22';
  s.setAttribute('data-telegram-post', e.post);
  s.setAttribute('data-width', '100%');
  if (dark()) s.setAttribute('data-dark', '1');
  el.appendChild(s);
  return waitForIframe(el);
}

async function loadBsky(e: Extract<Embed, { kind: 'bsky' }>, el: HTMLElement): Promise<boolean> {
  let did = e.actor;
  if (!did.startsWith('did:')) {
    const r = await fetch(`https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(did)}`);
    if (!r.ok) return false;
    const j = (await r.json()) as { did?: unknown };
    if (typeof j.did !== 'string' || !DID_RE.test(j.did)) return false;
    did = j.did;
  }
  const bq = document.createElement('blockquote');
  bq.className = 'bluesky-embed';
  bq.setAttribute('data-bluesky-uri', `at://${did}/app.bsky.feed.post/${e.rkey}`);
  if (dark()) bq.setAttribute('data-bluesky-color-mode', 'dark');
  el.appendChild(bq);
  const already = scriptCache.has('https://embed.bsky.app/static/embed.js');
  await loadScript('https://embed.bsky.app/static/embed.js');
  if (already) window.bluesky?.scan?.();
  return waitForIframe(el); // the script swaps the blockquote for an iframe
}

function loadYt(e: Extract<Embed, { kind: 'yt' }>, el: HTMLElement): Promise<boolean> {
  const f = document.createElement('iframe');
  f.className = 'emb-yt';
  f.setAttribute('src', `https://www.youtube-nocookie.com/embed/${e.id}`);
  f.setAttribute('allow', 'encrypted-media; picture-in-picture');
  f.setAttribute('allowfullscreen', '');
  f.setAttribute('loading', 'lazy');
  f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  f.setAttribute('title', 'YouTube video');
  el.appendChild(f);
  return Promise.resolve(true);
}

const LABELS: Record<Embed['kind'], string> = { x: 'X', tg: 'Telegram', bsky: 'Bluesky', yt: 'YouTube' };

function autoOn(): boolean {
  try { return localStorage.getItem(AUTO_KEY) === '1'; } catch { return false; }
}

function failure(body: HTMLElement, e: Embed) {
  body.replaceChildren();
  const p = document.createElement('div');
  p.className = 'emb-fail';
  p.append('Preview unavailable (deleted, private or blocked) ');
  const a = document.createElement('a');
  a.href = e.url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = e.url.replace(/^https:\/\//, '');
  p.appendChild(a);
  body.appendChild(p);
}

/** Turn the row's action button into "Load preview" (idle) or "Close" (loading/loaded/failed). */
function setAction(e: Embed, row: HTMLElement, loaded: boolean) {
  const btn = row.querySelector<HTMLButtonElement>('.emb-load')!;
  btn.textContent = loaded ? 'Close' : 'Load preview';
  btn.title = loaded ? 'Close the preview (removes the embedded content)' : 'Load the post from its platform';
  btn.onclick = () => (loaded ? unload(e, row) : load(e, row));
}

/** Remove a loaded/failed preview (incl. third-party iframes) and return to the "Load preview" state. */
function unload(e: Embed, row: HTMLElement) {
  row.querySelector<HTMLElement>('.emb-body')!.replaceChildren();
  delete row.dataset.state;
  row.dataset.closed = '1'; // don't auto-load it again while this item stays open
  setAction(e, row, false);
}

function load(e: Embed, row: HTMLElement) {
  if (row.dataset.state) return;
  row.dataset.state = 'loading';
  setAction(e, row, true);
  const body = row.querySelector<HTMLElement>('.emb-body')!;
  body.replaceChildren();
  const status = document.createElement('div');
  status.className = 'emb-status';
  status.textContent = 'Loading…';
  const holder = document.createElement('div');
  holder.className = 'emb-holder';
  body.append(status, holder);

  let done = false;
  const finish = (ok: boolean) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (ok) { status.remove(); row.dataset.state = 'loaded'; }
    else { holder.remove(); failure(body, e); row.dataset.state = 'failed'; }
  };
  const timer = window.setTimeout(() => finish(false), TIMEOUT_MS);
  let p: Promise<boolean>;
  try {
    p = e.kind === 'x' ? loadX(e, holder) : e.kind === 'tg' ? loadTg(e, holder)
      : e.kind === 'bsky' ? loadBsky(e, holder) : loadYt(e, holder);
  } catch { p = Promise.resolve(false); }
  p.then(finish, () => finish(false));
}

/** Render the "Source previews" section into `container` (replacing its content). */
export function renderEmbedBlock(container: HTMLElement, embeds: Embed[]): void {
  container.replaceChildren();
  if (!embeds.length) return;
  const sec = document.createElement('div');
  sec.className = 'emb';
  const title = document.createElement('div');
  title.className = 'pp-sec';
  title.textContent = 'Source previews';
  sec.appendChild(title);

  const rows: { e: Embed; row: HTMLElement }[] = [];
  for (const e of embeds) {
    const row = document.createElement('div');
    row.className = 'emb-row';
    const head = document.createElement('div');
    head.className = 'emb-head';
    const lab = document.createElement('b');
    lab.className = 'emb-label';
    lab.textContent = LABELS[e.kind];
    const a = document.createElement('a');
    a.className = 'emb-link';
    a.href = e.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    const shown = e.url.replace(/^https:\/\/(www\.)?/, '');
    a.textContent = shown.length > 34 ? shown.slice(0, 33) + '…' : shown;
    a.title = e.url;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pp-btn emb-load';
    head.append(lab, a, btn);
    const body = document.createElement('div');
    body.className = 'emb-body';
    row.append(head, body);
    setAction(e, row, false);
    sec.appendChild(row);
    rows.push({ e, row });
  }

  const autoLoad = () => {
    rows.filter((r) => !r.row.dataset.state && !r.row.dataset.closed).slice(0, AUTO_MAX).forEach((r) => load(r.e, r.row));
  };

  const lab = document.createElement('label');
  lab.className = 'emb-auto';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = autoOn();
  cb.addEventListener('change', () => {
    try { localStorage.setItem(AUTO_KEY, cb.checked ? '1' : '0'); } catch { /* storage unavailable */ }
    if (cb.checked) autoLoad();
  });
  lab.append(cb, ' Always load previews');
  const note = document.createElement('div');
  note.className = 'emb-note';
  note.textContent = 'Previews load content from X/Telegram/Bluesky/YouTube.';
  sec.append(lab, note);
  container.appendChild(sec);
  if (cb.checked) autoLoad();
}
