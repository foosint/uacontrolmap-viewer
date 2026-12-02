import { fmtDate, fmtRange, parseDisplayDate } from '../dates';

export type TimeState =
  | { mode: 'day'; date: string }
  | { mode: 'range'; from: string; to: string }
  | { mode: 'play'; from: string; to: string; date: string; playing: boolean; speed: number; loop: boolean };

export const PLAY_SPEEDS = [1, 2, 4, 8, 16]; // days per second
export const DEFAULT_SPEED = 2;

export type SmoothSetting = 'auto' | 'off' | '1' | '3' | '7' | '14';
export interface PlaySettings {
  /** Animate unit movement (off = units jump per day). */
  animate: boolean;
  /** Smoothing window ("Smooth over N days"); auto ties it to the play speed. */
  smooth: SmoothSetting;
  /** Show all geolocations from the range start up to the playhead (age-faded). */
  accumulate: boolean;
  /** Crossfade the front line / areas between days. */
  blend: boolean;
}
const SETTINGS_KEY = 'uacm.play.settings';
export function loadPlaySettings(): PlaySettings {
  const d: PlaySettings = {
    animate: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    smooth: 'auto', accumulate: false, blend: true,
  };
  try {
    const v = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<PlaySettings> | null;
    if (v) {
      if (typeof v.animate === 'boolean') d.animate = v.animate;
      if (typeof v.smooth === 'string' && ['auto', 'off', '1', '3', '7', '14'].includes(v.smooth)) d.smooth = v.smooth;
      if (typeof v.accumulate === 'boolean') d.accumulate = v.accumulate;
      if (typeof v.blend === 'boolean') d.blend = v.blend;
    }
  } catch { /* storage unavailable */ }
  return d;
}

export interface TimeControlOptions {
  min: string;
  max: string;
  /** Available (data) days as epoch-day numbers, ascending. Playback steps over these only. */
  days?: number[];
  initial?: TimeState;
  /** Called while playing with the next few dates, so their data can be fetched ahead of time. */
  /** Warm the caches for one day; the promise settles (never rejects) once its data is in memory. */
  prefetch?: (date: string) => Promise<void>;
  /** Fired when the shown day / mode / range / speed changes. Never awaited: playback does not wait for renders. */
  onChange: (state: TimeState) => void | Promise<void>;
  /** Every animation frame while playing, with the fractional playhead day number. */
  onFrame?: (t: number, wrapped?: boolean) => void;
  onPlayingChange?: (playing: boolean) => void;
  onSettings?: (s: PlaySettings) => void;
  /** Play mode: the Record button was clicked (offline video export). The button is hidden when unset. */
  onRecord?: () => void;
}

export interface TimeControl {
  readonly element: HTMLElement;
  setBounds(min: string, max: string): void;
  getState(): TimeState;
  getSettings(): PlaySettings;
  /** Pause playback (no-op unless playing). */
  pause(): void;
  destroy(): void;
}

const DAY_MS = 86_400_000;
const THROTTLE_MS = 250;
const THUMB = 16; // px; keep in sync with .rs-in thumb size in styles.css
const PREFETCH_AHEAD = 3; // days, minimum look-ahead
const BUFFER_SEC = 3; // keep this much playback (screen seconds) loaded ahead of the playhead
const START_SEC = 2; // load this much before playback starts moving ...
const START_MAX_DAYS = 6; // ... but never wait for more than this many days (slow links at high speed)
const BG_CONCURRENCY = 2; // background loader for the rest of the play range
const DEFAULT_PLAY_SPAN = 90; // days

const toDay = (d: string) => Math.round(Date.parse(d + 'T00:00:00Z') / DAY_MS);
const dayIso = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

function addDays(date: string, n: number): string {
  return dayIso(toDay(date) + n);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Composite date field: DD.MM.YYYY text input + calendar button opening a hidden native picker. Value/min/max stay ISO. */
interface DateField {
  readonly el: HTMLElement;
  value: string;
  min: string;
  max: string;
  onchange: (() => void) | null;
  setLabel(s: string): void;
}

function dateInput(): DateField {
  const wrap = el('span', 'df');
  const txt = el('input', 'df-txt');
  txt.type = 'text';
  txt.inputMode = 'numeric';
  txt.placeholder = 'DD.MM.YYYY';
  txt.maxLength = 10;
  txt.autocomplete = 'off';
  txt.spellcheck = false;
  const btn = el('button', 'df-cal');
  btn.type = 'button';
  btn.title = 'Pick a date';
  btn.tabIndex = -1;
  btn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 16H5V10h14v10zm0-12H5V6h14v2z"/></svg>';
  const pick = el('input', 'df-native');
  pick.type = 'date';
  pick.tabIndex = -1;
  pick.setAttribute('aria-hidden', 'true');
  wrap.append(txt, btn, pick);

  let iso = '';
  let lo = '';
  let hi = '';
  const f: DateField = {
    el: wrap,
    get value() { return iso; },
    set value(v: string) { iso = v; txt.value = fmtDate(v); txt.classList.remove('invalid'); pick.value = v; },
    get min() { return lo; },
    set min(v: string) { lo = v; pick.min = v; },
    get max() { return hi; },
    set max(v: string) { hi = v; pick.max = v; },
    onchange: null,
    setLabel(s: string) { txt.setAttribute('aria-label', s); btn.setAttribute('aria-label', `${s}: open calendar`); },
  };
  const bad = (on: boolean) => { txt.classList.toggle('invalid', on); txt.setAttribute('aria-invalid', String(on)); };
  /** Validate the text; on success store (clamped to min/max) and fire onchange. Returns false when invalid. */
  const commitText = (): boolean => {
    const p = parseDisplayDate(txt.value);
    if (!p) { bad(true); return false; }
    bad(false);
    const c = lo && p < lo ? lo : hi && p > hi ? hi : p;
    f.value = c;
    f.onchange?.();
    return true;
  };
  txt.onchange = () => { if (txt.value.trim() !== fmtDate(iso)) commitText(); };
  txt.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (!commitText()) return; txt.select(); }
    else if (e.key === 'Escape') { f.value = iso; }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const cur = parseDisplayDate(txt.value) ?? iso;
      if (!cur) return;
      const n = new Date(Date.parse(cur + 'T00:00:00Z') + (e.key === 'ArrowUp' ? 1 : -1) * DAY_MS).toISOString().slice(0, 10);
      if ((lo && n < lo) || (hi && n > hi)) return;
      f.value = n;
      f.onchange?.();
    }
  };
  txt.onblur = () => { if (txt.classList.contains('invalid') || txt.value.trim() !== fmtDate(iso)) { if (!commitText()) f.value = iso; } };
  btn.onclick = () => {
    pick.value = iso;
    try { pick.showPicker(); } catch { pick.focus(); pick.click(); }
  };
  pick.onchange = () => {
    if (!pick.value) return;
    f.value = pick.value;
    f.onchange?.();
  };
  return f;
}

export function createTimeControl(parent: HTMLElement, opts: TimeControlOptions): TimeControl {
  let min = opts.min;
  let max = opts.max;
  let state: TimeState = opts.initial ?? { mode: 'day', date: max };

  const root = el('div', 'panel time-control');

  const modeGroup = el('div', 'seg');
  const dayBtn = el('button', undefined, 'Day');
  const rangeBtn = el('button', undefined, 'Range');
  const playModeBtn = el('button', undefined, 'Play');
  dayBtn.type = rangeBtn.type = playModeBtn.type = 'button';
  modeGroup.append(dayBtn, rangeBtn, playModeBtn);

  const dayBox = el('div', 'tc-group');
  const prev = el('button', undefined, '◀');
  const next = el('button', undefined, '▶');
  const first = el('button', undefined, '⏮');
  const prevWeek = el('button', undefined, '−7d');
  const nextWeek = el('button', undefined, '+7d');
  const last = el('button', undefined, '⏭');
  for (const b of [first, prevWeek, prev, next, nextWeek, last]) b.type = 'button';
  first.title = 'Oldest day';
  prevWeek.title = 'Previous week';
  prev.title = 'Previous day';
  next.title = 'Next day';
  nextWeek.title = 'Next week';
  last.title = 'Current (latest) day';
  const dayInput = dateInput();
  dayInput.setLabel('Day');
  dayBox.append(first, prevWeek, prev, dayInput.el, next, nextWeek, last);

  const rangeBox = el('div', 'tc-group');
  const fromInput = dateInput();
  const toInput = dateInput();
  // from/to date fields: shared by Range and Play (re-parented next to the slider in render())
  const datesBox = el('span', 'tc-dates');
  datesBox.append(fromInput.el, el('span', 'sep', '–'), toInput.el);
  fromInput.setLabel('Range start date');
  toInput.setLabel('Range end date');
  rangeBox.append(datesBox);

  // play controls (the slider is shared with the range mode and moved in here)
  const playBox = el('div', 'tc-group tc-play');
  const pToStart = el('button', undefined, '⏮');
  const pBack = el('button', undefined, '−1d');
  const pPlay = el('button', 'tc-playbtn', '▶');
  const pFwd = el('button', undefined, '+1d');
  const pSpeed = el('select', 'tc-speed');
  const pLoop = el('button', 'tc-loop', '↻');
  const pDate = el('span', 'tc-date');
  const pRec = el('button', 'tc-rec', '⏺');
  pRec.type = 'button';
  pRec.title = 'Record the play range as an MP4 video';
  pRec.setAttribute('aria-label', 'Record video');
  pRec.hidden = !opts.onRecord;
  pRec.onclick = () => opts.onRecord?.();
  const gearWrap = el('span', 'tc-gearwrap');
  const pGear = el('button', 'tc-gear', '⚙');
  pGear.type = 'button';
  pGear.title = 'Play settings';
  pGear.setAttribute('aria-label', 'Play settings');
  pGear.setAttribute('aria-haspopup', 'true');
  pGear.setAttribute('aria-expanded', 'false');
  const pop = el('div', 'tc-pop');
  pop.hidden = true;
  gearWrap.append(pGear, pop);
  let settings = loadPlaySettings();
  for (const b of [pToStart, pBack, pPlay, pFwd, pLoop]) b.type = 'button';
  pToStart.title = 'Back to range start';
  pBack.title = 'Previous day (←)';
  pFwd.title = 'Next day (→)';
  pSpeed.title = 'Speed (days per second)';
  pSpeed.setAttribute('aria-label', 'Playback speed');
  pLoop.title = 'Loop';
  pPlay.setAttribute('aria-label', 'Play');
  pLoop.setAttribute('aria-label', 'Loop');
  pDate.setAttribute('aria-live', 'off');
  for (const s of PLAY_SPEEDS) {
    const o = el('option', undefined, `${s} d/s`);
    o.value = String(s);
    pSpeed.appendChild(o);
  }
  // quick toggle (also in the ⚙ popover): accumulate geolocations while playing
  const pAcc = el('button', 'tc-acc');
  pAcc.type = 'button';
  pAcc.title = 'Accumulate geolocations (all from the range start up to the playhead)';
  pAcc.setAttribute('aria-label', 'Accumulate geolocations');
  pAcc.innerHTML = '<svg viewBox="0 0 20 14" width="20" height="14" aria-hidden="true">'
    + '<circle cx="4" cy="9" r="2.4" fill="currentColor" opacity=".45"/><circle cx="9" cy="5" r="2.4" fill="currentColor" opacity=".7"/>'
    + '<circle cx="14" cy="8" r="2.4" fill="currentColor"/><path d="M17 2v5M14.5 4.5h5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  const syncAcc = () => pAcc.setAttribute('aria-pressed', String(settings.accumulate));
  pAcc.onclick = () => change({ accumulate: !settings.accumulate });
  syncAcc();
  playBox.append(pToStart, pPlay, pBack, pFwd, pSpeed, pLoop, pAcc, gearWrap, pRec, pDate);

  // --- dual-handle range slider (two overlaid range inputs + draggable band) ---
  const rs = el('div', 'rs');
  const rsTrack = el('div', 'rs-track');
  const rsRail = el('div', 'rs-rail');
  const rsBand = el('div', 'rs-band');
  const rsFrom = el('input', 'rs-in');
  const rsTo = el('input', 'rs-in');
  rsFrom.type = rsTo.type = 'range';
  rsFrom.step = rsTo.step = '1';
  rsFrom.setAttribute('aria-label', 'Range start');
  rsTo.setAttribute('aria-label', 'Range end');
  // playhead (play mode only): a line across the track plus a grip below it; both drag to scrub
  const rsHead = el('div', 'rs-head');
  const rsGrip = el('div', 'rs-grip');
  rsGrip.title = 'Drag to scrub';
  rsHead.hidden = rsGrip.hidden = true;
  rsTrack.append(rsRail, rsBand, rsHead, rsFrom, rsTo, rsGrip);
  const rsTicks = el('div', 'rs-ticks');
  const rsLabel = el('div', 'rs-label');
  rs.append(rsTrack, rsTicks, rsLabel);
  const sliderBox = el('div', 'tc-slider');
  sliderBox.append(rs);

  rangeBox.prepend(sliderBox);
  root.append(modeGroup, dayBox, rangeBox, playBox);
  parent.appendChild(root);

  const clamp = (d: string) => (d < min ? min : d > max ? max : d);

  // ---- available-day helpers ----
  /** Index of the last available day <= n, or -1. */
  function idxLE(n: number): number {
    const days = opts.days;
    if (!days?.length) return -1;
    let lo = 0, hi = days.length - 1, best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (days[mid] <= n) { best = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return best;
  }
  /** Nearest available day at or before `date` (or the first available day). */
  function snap(date: string): string {
    const days = opts.days;
    date = clamp(date);
    if (!days?.length) return date;
    return dayIso(days[Math.max(0, idxLE(toDay(date)))]);
  }
  /** Next (dir=1) / previous (dir=-1) available day, or null. */
  function stepDate(date: string, dir: 1 | -1): string | null {
    const days = opts.days;
    if (!days?.length) {
      const d = addDays(date, dir);
      return d < min || d > max ? null : d;
    }
    const n = toDay(date);
    const i = idxLE(n);
    const j = dir > 0 ? i + 1 : days[i] === n ? i - 1 : i;
    return j >= 0 && j < days.length ? dayIso(days[j]) : null;
  }

  // ---- emission ----
  let lastKey = JSON.stringify(state);
  let lastEmit = 0;
  let pending: number | undefined;

  function clearPending(): void {
    if (pending !== undefined) window.clearTimeout(pending);
    pending = undefined;
  }
  /** Emit now (cancels a throttled emit). */
  function emit(): Promise<void> {
    clearPending();
    lastKey = JSON.stringify(state);
    lastEmit = Date.now();
    return Promise.resolve(opts.onChange(state)).catch((e) => console.warn(e));
  }
  /** Throttled emit while dragging; immediate when final. */
  function schedule(final: boolean): void {
    if (final) clearPending();
    if (JSON.stringify(state) === lastKey) return;
    const fire = () => {
      pending = undefined;
      if (JSON.stringify(state) !== lastKey) void emit();
    };
    const wait = THROTTLE_MS - (Date.now() - lastEmit);
    if (final || wait <= 0) fire();
    else if (pending === undefined) pending = window.setTimeout(fire, wait);
  }

  // ---- playback engine: a continuous playhead time (fractional days) advanced by rAF ----
  let tNow = state.mode === 'play' ? toDay(state.date) : 0;
  let raf = 0;
  let lastTs = 0;

  /** Latest available day number <= n. */
  const snapNum = (n: number) => {
    const days = opts.days;
    return days?.length ? days[Math.max(0, idxLE(n))] : n;
  };

  function stopRaf(): void {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }
  /** Stop playback without touching the playhead. */
  function halt(): void {
    stopRaf();
    if (state.mode === 'play' && state.playing) {
      state = { ...state, playing: false };
      opts.onPlayingChange?.(false);
    }
  }

  function setPlaying(on: boolean): void {
    if (state.mode !== 'play') return;
    stopRaf();
    const was = state.playing;
    if (was !== on) state = { ...state, playing: on };
    if (!on) { tNow = toDay(state.date); setBuffering(false); gateUntil = -Infinity; bgGen++; } // paused: sit exactly on the shown day
    renderPlayUi();
    if (was !== on) opts.onPlayingChange?.(on);
    if (on) { tNow = toDay(state.date); lastTs = performance.now(); raf = requestAnimationFrame(tick); }
  }
  const pause = () => { if (state.mode === 'play' && state.playing) setPlaying(false); };

  // ---- data buffering: playback waits (like video) instead of running ahead of the data ----
  const loaded = new Set<string>(); // days whose data is in memory
  const requested = new Map<string, Promise<void>>();
  let buffering = false;
  let gateUntil = -Infinity; // start buffer: days up to this playhead time must be loaded
  let bgGen = 0;
  let bgPending = false;

  function request(d: string): Promise<void> {
    let pr = requested.get(d);
    if (!pr) {
      pr = (opts.prefetch ? opts.prefetch(d) : Promise.resolve()).then(() => { loaded.add(d); }, () => { loaded.add(d); });
      requested.set(d, pr);
    }
    return pr;
  }

  /** Request the days after `date` covering BUFFER_SEC of playback at the current speed. */
  function prefetchAfter(date: string): void {
    if (!opts.prefetch || state.mode !== 'play') return;
    const ahead = Math.max(PREFETCH_AHEAD, Math.ceil(state.speed * BUFFER_SEC));
    const end = toDay(date) + ahead;
    let d: string | null = date;
    request(date);
    while ((d = stepDate(d, 1)) && d <= state.to && toDay(d) <= end) request(d);
  }

  /** Low-priority loader for the rest of the play range (a few requests at a time). */
  function startBackground(): void {
    if (!opts.prefetch || state.mode !== 'play') return;
    const gen = ++bgGen;
    let d: string | null = state.date;
    const next = async (): Promise<void> => {
      while (gen === bgGen && state.mode === 'play' && state.playing && d && d <= state.to) {
        const cur: string = d;
        d = stepDate(cur, 1);
        await request(cur);
      }
    };
    for (let i = 0; i < BG_CONCURRENCY; i++) void next();
  }

  /** True when every available day in [floor(a), floor(b)] (within the range) is loaded. */
  function readyThrough(a: number, b: number): boolean {
    if (!opts.prefetch) return true;
    const hi = Math.floor(b);
    let d: string | null = dayIso(snapNum(Math.floor(a)));
    for (; d && toDay(d) <= hi; d = stepDate(d, 1)) if (!loaded.has(d)) { request(d); return false; }
    return true;
  }

  function setBuffering(on: boolean): void {
    if (on === buffering) return;
    buffering = on;
    pPlay.classList.toggle('is-buffering', on);
    pPlay.setAttribute('aria-busy', String(on));
    pPlay.title = on ? 'Loading data…' : state.mode === 'play' && state.playing ? 'Pause (Space)' : 'Play (Space)';
  }

  function tick(now: number): void {
    raf = 0;
    if (state.mode !== 'play' || !state.playing) return;
    const dt = Math.min(0.1, (now - lastTs) / 1000);
    lastTs = now;
    const lo = toDay(state.from), hi = toDay(state.to);
    // hold the clock until the days the playhead is about to enter are loaded
    const want = Math.min(hi, tNow + dt * state.speed);
    if (!readyThrough(tNow, Math.max(want, Math.min(hi, gateUntil)))) {
      setBuffering(true);
      opts.onFrame?.(tNow, false);
      raf = requestAnimationFrame(tick);
      return;
    }
    setBuffering(false);
    gateUntil = -Infinity;
    if (bgPending) { bgPending = false; startBackground(); }
    tNow += dt * state.speed;
    let ended = false;
    let wrapped = false;
    if (tNow >= hi) {
      if (state.loop && lo < hi) { tNow = lo + ((tNow - lo) % (hi - lo)); wrapped = true; }
      else { tNow = hi; ended = true; }
    }
    const iso = dayIso(snapNum(Math.floor(tNow)));
    if (iso !== state.date) {
      state = { ...state, date: iso };
      render();
      prefetchAfter(iso);
      void emit(); // fire and forget: the unit motion never waits for the day's data
    }
    opts.onFrame?.(tNow, wrapped);
    if (ended) setPlaying(false);
    else raf = requestAnimationFrame(tick);
  }

  function startPlaying(): void {
    if (state.mode !== 'play') return;
    if (!state.loop && state.date >= state.to) {
      state = { ...state, date: snap(state.from) };
      render();
      void emit();
    }
    prefetchAfter(state.date);
    gateUntil = toDay(state.date) + Math.min(START_MAX_DAYS, state.speed * START_SEC); // short start buffer
    bgPending = true; // background loader starts once the start buffer is in
    setPlaying(true);
  }

  /** Move the playhead (pauses playback). */
  function seek(date: string, final = true): void {
    if (state.mode !== 'play') return;
    let d = snap(date);
    if (d < state.from) d = snap(state.from);
    if (d > state.to) d = snap(state.to);
    const was = state.playing;
    stopRaf();
    tNow = toDay(d);
    state = { ...state, date: d, playing: false };
    render();
    if (was) opts.onPlayingChange?.(false);
    schedule(final);
  }
  function stepPlay(dir: 1 | -1): void {
    if (state.mode !== 'play') return;
    const d = stepDate(state.date, dir);
    if (d && d >= state.from && d <= state.to) {
      seek(d);
      prefetchAfter(d);
    } else {
      halt();
      render();
    }
  }

  const pct = (v: number, n: number) => (n > 0 ? v / n : 0);
  const posCss = (f: number) => `calc(${THUMB / 2}px + ${f} * (100% - ${THUMB}px))`;
  let ticksKey = '';

  function renderSlider(): void {
    if (state.mode === 'day') return;
    const d0 = toDay(min);
    const n = toDay(max) - d0;
    const a = toDay(state.from) - d0;
    const b = toDay(state.to) - d0;
    for (const i of [rsFrom, rsTo]) {
      i.min = '0';
      i.max = String(n);
    }
    rsFrom.value = String(a);
    rsTo.value = String(b);
    rsFrom.setAttribute('aria-valuetext', fmtDate(state.from));
    rsTo.setAttribute('aria-valuetext', fmtDate(state.to));
    rsBand.style.left = posCss(pct(a, n));
    rsBand.style.width = `calc(${pct(b - a, n)} * (100% - ${THUMB}px))`;
    // z-order: when both handles sit at the far right, the start handle must stay reachable
    rsFrom.style.zIndex = a >= n ? '4' : '3';
    rsLabel.textContent = fmtRange(state.from, state.to);
    const isPlay = state.mode === 'play';
    rsHead.hidden = rsGrip.hidden = !isPlay;
    if (state.mode === 'play') {
      const left = posCss(pct(toDay(state.date) - d0, n));
      rsHead.style.left = rsGrip.style.left = left;
    }
    if (ticksKey === `${min}|${max}`) return;
    ticksKey = `${min}|${max}`;
    rsTicks.replaceChildren();
    const y0 = Number(min.slice(0, 4));
    const y1 = Number(max.slice(0, 4));
    for (let y = y0; y <= y1; y++) {
      const jan = y === y0 ? 0 : toDay(`${y}-01-01`) - d0;
      if (jan < 0 || jan > n) continue;
      // the first year starts mid-year; drop its label when the next year is right behind it
      if (y === y0 && y1 > y0 && toDay(`${y + 1}-01-01`) - d0 < n * 0.08) continue;
      const t = el('span', 'rs-tick', String(y));
      t.style.left = posCss(pct(jan, n));
      if (y === y0) t.classList.add('first');
      rsTicks.appendChild(t);
    }
  }

  /** Apply a range from the slider/inputs; emit throttled while dragging, immediately when final. */
  function commit(from: string, to: string, final: boolean): void {
    if (state.mode === 'day') return;
    from = clamp(from);
    to = clamp(to);
    if (from > to) [from, to] = [to, from];
    if (state.mode === 'range') state = { mode: 'range', from, to };
    else {
      const date = state.date < from ? snap(from) : state.date > to ? snap(to) : state.date;
      if (date !== state.date) tNow = toDay(date);
      state = { ...state, from, to, date };
      tNow = Math.max(toDay(from), Math.min(toDay(to), tNow));
    }
    render();
    schedule(final);
  }

  const dayAt = (v: number) => addDays(min, v);
  const sliderCommit = (which: 'from' | 'to', v: number, final: boolean) => {
    if (state.mode === 'day') return;
    const a = toDay(state.from) - toDay(min);
    const b = toDay(state.to) - toDay(min);
    if (which === 'from') commit(dayAt(Math.min(v, b)), state.to, final);
    else commit(state.from, dayAt(Math.max(v, a)), final);
  };
  const setDragging = (on: boolean) => rs.classList.toggle('dragging', on);
  for (const [inp, which] of [[rsFrom, 'from'], [rsTo, 'to']] as const) {
    inp.oninput = () => { setDragging(true); sliderCommit(which, Number(inp.value), false); };
    inp.onchange = () => { setDragging(false); sliderCommit(which, Number(inp.value), true); };
    inp.onkeydown = (e) => {
      if (e.key !== 'PageUp' && e.key !== 'PageDown') return;
      e.preventDefault();
      sliderCommit(which, Number(inp.value) + (e.key === 'PageUp' ? 7 : -7), true);
    };
  }

  // drag the band between the handles to move the whole range
  rsBand.onpointerdown = (e) => {
    if (state.mode === 'day') return;
    e.preventDefault();
    rsBand.setPointerCapture(e.pointerId);
    const d0 = toDay(min);
    const n = toDay(max) - d0;
    const a0 = toDay(state.from) - d0;
    const len = toDay(state.to) - toDay(state.from);
    const x0 = e.clientX;
    const perDay = n > 0 ? (rsTrack.clientWidth - THUMB) / n : 1;
    setDragging(true);
    const move = (ev: PointerEvent) => {
      const a = Math.max(0, Math.min(n - len, a0 + Math.round((ev.clientX - x0) / perDay)));
      commit(dayAt(a), dayAt(a + len), false);
    };
    const up = (ev: PointerEvent) => {
      rsBand.removeEventListener('pointermove', move);
      rsBand.removeEventListener('pointerup', up);
      rsBand.removeEventListener('pointercancel', up);
      setDragging(false);
      move(ev);
      if (state.mode !== 'day') commit(state.from, state.to, true);
    };
    rsBand.addEventListener('pointermove', move);
    rsBand.addEventListener('pointerup', up);
    rsBand.addEventListener('pointercancel', up);
  };

  // drag the playhead to scrub (clamped to the play range; the track itself is not clickable)
  const dragHead = (e: PointerEvent) => {
    if (state.mode !== 'play') return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const d0 = toDay(min);
    const n = toDay(max) - d0;
    const at = (clientX: number) => {
      const r = rsTrack.getBoundingClientRect();
      const f = (clientX - r.left - THUMB / 2) / Math.max(1, r.width - THUMB);
      return dayAt(Math.round(Math.max(0, Math.min(1, f)) * n));
    };
    setDragging(true);
    const move = (ev: PointerEvent) => seek(at(ev.clientX), false);
    const up = (ev: PointerEvent) => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
      setDragging(false);
      seek(at(ev.clientX), true);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  };
  rsGrip.onpointerdown = dragHead;
  rsHead.onpointerdown = dragHead;

  function renderPlayUi(): void {
    if (state.mode !== 'play') return;
    pPlay.textContent = state.playing ? '⏸' : '▶';
    pPlay.title = buffering ? 'Loading data…' : state.playing ? 'Pause (Space)' : 'Play (Space)';
    pPlay.setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
    pPlay.classList.toggle('active', state.playing);
    pLoop.classList.toggle('active', state.loop);
    pLoop.setAttribute('aria-pressed', String(state.loop));
    pSpeed.value = String(state.speed);
    pDate.textContent = fmtDate(state.date);
    pBack.disabled = state.date <= state.from;
    pFwd.disabled = state.date >= state.to;
    pToStart.disabled = state.date <= state.from;
  }

  function render(): void {
    const m = state.mode;
    root.classList.toggle('range-mode', m !== 'day');
    root.classList.toggle('play-mode', m === 'play');
    dayBtn.classList.toggle('active', m === 'day');
    rangeBtn.classList.toggle('active', m === 'range');
    playModeBtn.classList.toggle('active', m === 'play');
    dayBox.hidden = m !== 'day';
    rangeBox.hidden = m !== 'range';
    playBox.hidden = m !== 'play';
    const home = m === 'play' ? playBox : rangeBox;
    if (m !== 'day' && sliderBox.parentElement !== home) home.prepend(sliderBox);
    if (m !== 'day' && datesBox.parentElement !== home) sliderBox.after(datesBox);
    for (const i of [dayInput, fromInput, toInput]) {
      i.min = min;
      i.max = max;
    }
    if (state.mode === 'day') {
      dayInput.value = state.date;
      first.disabled = prevWeek.disabled = prev.disabled = state.date <= min;
      last.disabled = nextWeek.disabled = next.disabled = state.date >= max;
    } else {
      fromInput.value = state.from;
      toInput.value = state.to;
      renderSlider();
      renderPlayUi();
    }
  }

  function setDay(date: string): void {
    if (!date) return;
    state = { mode: 'day', date: clamp(date) };
    render();
    void emit();
  }

  function setRange(from: string, to: string): void {
    if (!from || !to) return;
    commit(from, to, true);
  }

  function switchMode(mode: TimeState['mode']): void {
    if (state.mode === mode) return;
    halt();
    const cur = snap(state.mode === 'day' ? state.date : state.mode === 'range' ? state.to : state.date);
    if (mode === 'day') state = { mode: 'day', date: cur };
    else if (mode === 'range') {
      const to = state.mode === 'play' ? state.to : cur;
      state = { mode: 'range', from: state.mode === 'play' ? state.from : clamp(addDays(to, -29)), to };
    } else {
      const from = state.mode === 'range' ? state.from : snap(addDays(cur, -DEFAULT_PLAY_SPAN));
      const to = state.mode === 'range' ? state.to : cur;
      state = { mode: 'play', from, to, date: snap(from), playing: false, speed: DEFAULT_SPEED, loop: false };
      tNow = toDay(state.date);
    }
    render();
    void emit();
  }

  const step = (n: number) => {
    if (state.mode === 'day') setDay(addDays(state.date, n));
  };

  dayBtn.onclick = () => switchMode('day');
  rangeBtn.onclick = () => switchMode('range');
  playModeBtn.onclick = () => switchMode('play');
  const bindStep = (b: HTMLButtonElement, n: number) => {
    b.onclick = () => step(n);
  };
  bindStep(prevWeek, -7);
  bindStep(prev, -1);
  bindStep(next, 1);
  bindStep(nextWeek, 7);
  first.onclick = () => setDay(min);
  last.onclick = () => setDay(max);
  dayInput.onchange = () => setDay(dayInput.value);
  fromInput.onchange = () => setRange(fromInput.value, toInput.value);
  toInput.onchange = () => setRange(fromInput.value, toInput.value);

  pPlay.onclick = () => (state.mode === 'play' && state.playing ? setPlaying(false) : startPlaying());
  pToStart.onclick = () => state.mode === 'play' && seek(state.from);
  pBack.onclick = () => stepPlay(-1);
  pFwd.onclick = () => stepPlay(1);
  pSpeed.onchange = () => {
    if (state.mode !== 'play') return;
    state = { ...state, speed: Number(pSpeed.value) || DEFAULT_SPEED };
    renderPlayUi();
    void emit();
  };
  pLoop.onclick = () => {
    if (state.mode !== 'play') return;
    state = { ...state, loop: !state.loop };
    renderPlayUi();
    void emit();
  };

  // ---- play settings popover ----
  const SMOOTH_OPTS: [SmoothSetting, string][] = [['auto', 'Auto'], ['off', 'Off'], ['1', '1 day'], ['3', '3 days'], ['7', '7 days'], ['14', '14 days']];
  function buildPop(): void {
    pop.replaceChildren();
    const row = (label: string, control: HTMLElement, hint?: string) => {
      const l = el('label', 'tc-pop-row');
      l.append(control, el('span', undefined, label));
      if (hint) l.title = hint;
      pop.appendChild(l);
      return l;
    };
    const check = (key: 'animate' | 'accumulate' | 'blend') => {
      const c = el('input');
      c.type = 'checkbox';
      c.checked = settings[key];
      c.onchange = () => change({ [key]: c.checked });
      return c;
    };
    row('Animate units', check('animate'), 'Off: units jump per day, no motion');
    const sel = el('select');
    for (const [v, t] of SMOOTH_OPTS) {
      const o = el('option', undefined, t);
      o.value = v;
      sel.appendChild(o);
    }
    sel.value = settings.smooth;
    sel.disabled = !settings.animate;
    sel.onchange = () => change({ smooth: sel.value as SmoothSetting });
    const sm = el('label', 'tc-pop-row tc-pop-sel');
    sm.append(el('span', undefined, 'Smooth over'), sel);
    sm.title = 'Auto: window follows the play speed';
    pop.appendChild(sm);
    row('Accumulate geolocations', check('accumulate'), 'All geolocations from the range start up to the playhead, fading with age');
    row('Animate front line', check('blend'), 'Morph the front line smoothly between days while playing');
  }
  function change(patch: Partial<PlaySettings>): void {
    settings = { ...settings, ...patch };
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* ignore */ }
    buildPop();
    syncAcc();
    opts.onSettings?.(settings);
  }
  function closePop(): void {
    pop.hidden = true;
    pGear.setAttribute('aria-expanded', 'false');
  }
  pGear.onclick = () => {
    if (pop.hidden) { buildPop(); pop.hidden = false; pGear.setAttribute('aria-expanded', 'true'); } else closePop();
  };
  const onDocDown = (e: Event) => { if (!pop.hidden && !gearWrap.contains(e.target as Node)) closePop(); };
  const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !pop.hidden) { closePop(); pGear.focus(); } };
  document.addEventListener('pointerdown', onDocDown, true);
  document.addEventListener('keydown', onEsc);

  // Space = play/pause, ←/→ = step while paused. Captured so the map's own key handling
  // (arrow panning) doesn't also fire; ignored while typing or on a focused control.
  const onKey = (e: KeyboardEvent) => {
    if (state.mode !== 'play' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(t.tagName))) return;
    if (e.key === ' ') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (state.playing) setPlaying(false); else startPlaying();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !state.playing) {
      e.preventDefault();
      e.stopImmediatePropagation();
      stepPlay(e.key === 'ArrowLeft' ? -1 : 1);
    }
  };
  document.addEventListener('keydown', onKey, true);

  render();
  lastKey = JSON.stringify(state);

  return {
    element: root,
    setBounds(newMin, newMax) {
      min = newMin;
      max = newMax;
      ticksKey = '';
      if (state.mode === 'day') state = { mode: 'day', date: clamp(state.date) };
      else if (state.mode === 'range') state = { mode: 'range', from: clamp(state.from), to: clamp(state.to) };
      else state = { ...state, from: clamp(state.from), to: clamp(state.to), date: snap(state.date) };
      render();
    },
    getState: () => state,
    getSettings: () => settings,
    pause,
    destroy() {
      stopRaf();
      clearPending();
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDocDown, true);
      document.removeEventListener('keydown', onEsc);
      root.remove();
    },
  };
}
