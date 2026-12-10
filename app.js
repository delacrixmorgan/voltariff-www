/* Voltariff – vanilla JS, no dependencies. */
(() => {
  'use strict';

  const API = 'https://price-graph.mijn.easyenergy.com/api/prices';
  const TZ = 'Europe/Amsterdam';
  const CACHE_KEY = 'voltariff:v2'; // v2: all-in price (v1 cached market price only)
  const MIN = 60e3;
  const $ = (id) => document.getElementById(id);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  /* ---------- Clock (supports ?now=ISO for testing) ---------- */
  const params = new URLSearchParams(location.search);
  const fixedNow = Date.parse(params.get('now') || '');
  const clockOffset = Number.isNaN(fixedNow) ? 0 : fixedNow - Date.now();
  const now = () => Date.now() + clockOffset;

  /* ---------- Europe/Amsterdam time helpers ---------- */
  const partsFmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, hourCycle: 'h23', weekday: 'short',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const longDayFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long' });
  const stampFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

  function parts(ms) {
    const o = {};
    for (const p of partsFmt.formatToParts(ms)) o[p.type] = p.value;
    return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second, wd: o.weekday };
  }
  const pad = (n) => String(n).padStart(2, '0');
  const hm = (p) => `${pad(p.h)}:${pad(p.mi)}`;
  const keyOf = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const dayKey = (ms) => { const p = parts(ms); return keyOf(p.y, p.m, p.d); };
  function shiftDay(key, n) {
    const [y, m, d] = key.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + n));
    return keyOf(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }
  function offsetAt(ms) {
    const p = parts(ms);
    return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
  }
  /** Amsterdam wall-clock time -> epoch ms (DST-safe). */
  function fromLocal(y, m, d, h = 0, mi = 0) {
    const wall = Date.UTC(y, m - 1, d, h, mi);
    let t = wall - offsetAt(wall);
    const o2 = offsetAt(t);
    if (wall - o2 !== t) t = wall - o2;
    return t;
  }
  const startOfDay = (key) => { const [y, m, d] = key.split('-').map(Number); return fromLocal(y, m, d); };

  const TS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;
  function parseStamp(s) {
    if (typeof s !== 'string') return NaN;
    if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) return Date.parse(s);
    const m = TS.exec(s);
    return m ? fromLocal(+m[1], +m[2], +m[3], +m[4], +m[5]) : NaN; // API sends Amsterdam local time
  }

  /* ---------- Data ---------- */
  /**
   * All API parsing lives here. Returns sorted [{start, end, price, market, tax, fee}] in €/kWh.
   * price = all-in variable price = market price + energy tax + supplier surcharge (all incl. VAT).
   * The API's invoicePrice is exactly that sum; it's used when present.
   */
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
  function normalise(json) {
    const list = Array.isArray(json) ? json : json && json.prices;
    if (!Array.isArray(list)) throw new Error('Unexpected response shape');
    const out = [];
    let prev = -Infinity;
    for (const it of list) {
      const market = num(it.priceIncVat), tax = num(it.energyTax), fee = num(it.purchasePrice);
      let price = num(it.invoicePrice);
      if (Number.isNaN(price)) price = market + tax + fee;
      if (Number.isNaN(price)) continue;
      let start = parseStamp(it.from);
      let end = parseStamp(it.until);
      if (Number.isNaN(start)) continue;
      if (start <= prev) start += 3600e3; // repeated hour when DST ends
      if (Number.isNaN(end) || end <= start) end = NaN;
      prev = start;
      out.push({ start, end, price, market, tax, fee });
    }
    out.sort((a, b) => a.start - b.start);
    const seen = new Set();
    const slots = out.filter((s) => !seen.has(s.start) && seen.add(s.start));
    // Infer interval from gaps for slots without a usable end.
    const gaps = slots.slice(1).map((s, i) => s.start - slots[i].start).sort((a, b) => a - b);
    const interval = gaps.length ? gaps[gaps.length >> 1] : 15 * MIN;
    slots.forEach((s, i) => {
      if (Number.isNaN(s.end)) s.end = slots[i + 1] && slots[i + 1].start - s.start <= interval ? slots[i + 1].start : s.start + interval;
    });
    return slots;
  }

  async function fetchPrices() {
    const today = dayKey(now());
    const url = `${API}?start=${today}&end=${shiftDay(today, 2)}&type=electricity&granularity=quarter`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return normalise(await res.json());
    } finally {
      clearTimeout(timer);
    }
  }

  function saveCache(slots, fetchedAt) {
    const pack = (s) => [s.start, s.end, s.price, s.market, s.tax, s.fee].map((v) => (Number.isNaN(v) ? null : v));
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ fetchedAt, slots: slots.map(pack) })); } catch (_) { /* private mode */ }
  }
  function readCache() {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (!c || !Array.isArray(c.slots)) return null;
      const n = (v) => (v == null ? NaN : v);
      return {
        fetchedAt: c.fetchedAt,
        slots: c.slots.map(([start, end, price, market, tax, fee]) => ({ start, end, price, market: n(market), tax: n(tax), fee: n(fee) })),
      };
    } catch (_) { return null; }
  }

  /* ---------- State ---------- */
  const state = {
    slots: [], fetchedAt: 0, stale: false, loading: false, error: false,
    todayKey: '', windowEnd: 0, q1: 0, q2: 0,
    nowIdx: -1, lowIdx: -1, sel: -1, lastAttempt: 0,
  };
  let cols = [];
  let tickTimer = 0;
  let fetchTimer = 0;

  const el = {
    status: $('status'), statusText: $('status-text'), stats: $('stats'),
    headTier: $('headline-tier'), nowWhen: $('now-when'), nowPrice: $('now-price'), nowSub: $('now-sub'), nowBtn: $('now-btn'),
    lowWhen: $('low-when'), lowPrice: $('low-price'), lowSub: $('low-sub'), lowBtn: $('low-btn'),
    error: $('error'), retry: $('retry'), scroller: $('scroller'), track: $('track'),
    cardDay: $('card-day'), cardTime: $('card-time'), cardPrice: $('card-price'), cardTier: $('card-tier'),
    tbody: $('table-body'), lgCheap: $('lg-cheap'), lgExp: $('lg-exp'),
    bdMarket: $('bd-market'), bdTax: $('bd-tax'), bdFee: $('bd-fee'), bdTotal: $('bd-total'), bdWhen: $('bd-when'),
  };
  /** One-decimal cents for the breakdown. The market line absorbs rounding so the parts add up to the total exactly. */
  const r1 = (v) => Math.round(v * 1000) / 10;
  const ct1 = (v) => (Number.isFinite(v) ? `${v.toFixed(1).replace('-', '−')} ct` : '–');
  function renderBreakdown(s) {
    const ok = s && Number.isFinite(s.tax) && Number.isFinite(s.fee);
    const total = s ? r1(s.price) : NaN, tax = ok ? r1(s.tax) : NaN, fee = ok ? r1(s.fee) : NaN;
    el.bdMarket.textContent = ct1(ok ? Math.round((total - tax - fee) * 10) / 10 : NaN);
    el.bdTax.textContent = ct1(tax);
    el.bdFee.textContent = ct1(fee);
    el.bdTotal.textContent = ct1(total);
    el.bdWhen.textContent = s ? `(now, ${s.range})` : '';
  }

  const cents = (v) => { const r = Math.round(v * 100); return r < 0 ? `−${-r}` : String(r); };
  const tierOf = (v) => (v <= state.q1 ? 'cheap' : v > state.q2 ? 'expensive' : 'average');
  function quantile(sorted, q) {
    const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  function relDay(key, short) {
    if (key === state.todayKey) return 'Today';
    if (key === shiftDay(state.todayKey, 1)) return 'Tomorrow';
    if (key === shiftDay(state.todayKey, -1)) return 'Yesterday';
    return short;
  }
  function until(ms) {
    const m = Math.max(0, Math.round((ms - now()) / MIN));
    if (m < 60) return `in ${m} min`;
    const h = Math.floor(m / 60), r = m % 60;
    return r ? `in ${h} h ${r} min` : `in ${h} h`;
  }
  const tomorrowMissing = () => !state.slots.length || state.slots[state.slots.length - 1].end < state.windowEnd;

  /* ---------- Build timeline ---------- */
  function apply(allSlots) {
    const t = now();
    state.todayKey = dayKey(t);
    const winStart = startOfDay(state.todayKey);
    state.windowEnd = startOfDay(shiftDay(state.todayKey, 2));
    const prevSelStart = state.slots[state.sel] ? state.slots[state.sel].start : null;
    const slots = allSlots.filter((s) => s.end > winStart && s.start < state.windowEnd);
    state.slots = slots;
    if (!slots.length) { cols = []; el.track.textContent = ''; el.tbody.textContent = ''; tick(); return; }

    const vals = slots.map((s) => s.price);
    const sorted = [...vals].sort((a, b) => a - b);
    state.q1 = quantile(sorted, 1 / 3);
    state.q2 = quantile(sorted, 2 / 3);
    const max = Math.max(...vals, 0), min = Math.min(...vals, 0);
    const range = max - min || 1;
    const base = (-min / range) * 100;
    el.track.style.setProperty('--base', base.toFixed(2));
    el.lgCheap.textContent = `(≤ ${cents(state.q1)} ct)`;
    el.lgExp.textContent = `(> ${cents(state.q2)} ct)`;

    const frag = document.createDocumentFragment();
    const rows = document.createDocumentFragment();
    let lastKey = '';
    cols = slots.map((s, i) => {
      const p = parts(s.start), pe = parts(s.end);
      const key = keyOf(p.y, p.m, p.d);
      s.tier = tierOf(s.price);
      s.day = relDay(key, p.wd);
      s.range = `${hm(p)} – ${hm(pe)}`;
      s.label = `${s.day}, ${longDayFmt.format(s.start)} ${hm(p)} to ${hm(pe)}, ${cents(s.price)} cents per kWh, ${s.tier}${s.price < 0 ? ', negative price' : ''}`;

      const col = document.createElement('div');
      col.className = 'col';
      const bar = document.createElement('button');
      bar.type = 'button';
      bar.className = 'bar';
      bar.tabIndex = -1;
      bar.dataset.i = i;
      bar.dataset.tier = s.tier;
      if (s.price < 0) bar.dataset.neg = '';
      bar.setAttribute('aria-label', s.label);
      const fill = document.createElement('span');
      fill.className = 'fill';
      const h = (Math.abs(s.price) / range) * 100;
      fill.style.height = `${h.toFixed(2)}%`;
      fill.style.bottom = `${(s.price >= 0 ? base : base - h).toFixed(2)}%`;
      bar.append(fill);
      col.append(bar);
      if (p.mi === 0) {
        const lbl = document.createElement('span');
        lbl.className = 'lbl';
        lbl.setAttribute('aria-hidden', 'true');
        lbl.textContent = pad(p.h);
        col.append(lbl);
      }
      if (key !== lastKey) {
        lastKey = key;
        col.classList.add('day-start');
        const d = document.createElement('span');
        d.className = 'day';
        d.setAttribute('aria-hidden', 'true');
        d.textContent = `${s.day} · ${p.wd}`;
        col.append(d);
      }
      frag.append(col);

      const tr = document.createElement('tr');
      for (const v of [s.day, s.range, cents(s.price), s.tier]) {
        const td = document.createElement('td');
        td.textContent = v;
        tr.append(td);
      }
      rows.append(tr);
      return col;
    });

    if (tomorrowMissing()) {
      const ph = document.createElement('div');
      ph.className = 'placeholder';
      ph.textContent = 'Tomorrow’s prices are usually published around 14:00.';
      frag.append(ph);
    }
    el.track.replaceChildren(frag);
    el.tbody.replaceChildren(rows);

    state.nowIdx = -1;
    state.lowIdx = -1;
    state.sel = -1;
    tick();
    let selIdx = prevSelStart != null ? slots.findIndex((s) => s.start === prevSelStart) : -1;
    const first = !el.track.dataset.ready;
    if (selIdx < 0) selIdx = state.nowIdx >= 0 ? state.nowIdx : 0;
    select(selIdx, { scroll: first ? 'start' : false });
    el.track.dataset.ready = '1';
  }

  /* ---------- Per-minute update: now / lowest / past ---------- */
  function tick() {
    const t = now();
    if (state.slots.length && dayKey(t) !== state.todayKey) { load(); return; }
    const slots = state.slots;
    const ni = slots.findIndex((s) => s.start <= t && t < s.end);
    let li = -1;
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].end > t && (li < 0 || slots[i].price < slots[li].price)) li = i;
    }

    cols.forEach((c, i) => c.classList.toggle('past', slots[i].end <= t));
    if (ni !== state.nowIdx) {
      if (cols[state.nowIdx]) { cols[state.nowIdx].classList.remove('now'); cols[state.nowIdx].firstChild.setAttribute('aria-label', slots[state.nowIdx].label); }
      if (cols[ni]) { cols[ni].classList.add('now'); cols[ni].firstChild.setAttribute('aria-label', `Now: ${slots[ni].label}`); }
      [...el.tbody.children].forEach((r, i) => r.classList.toggle('now-row', i === ni));
    }
    state.nowIdx = ni;
    state.lowIdx = li;

    const tp = parts(t);
    el.nowWhen.textContent = `${tp.wd} ${hm(tp)}`;
    if (ni >= 0) {
      const s = slots[ni];
      el.nowPrice.textContent = cents(s.price);
      el.nowSub.textContent = `${s.range} · ${s.tier}`;
      el.headTier.textContent = s.tier;
      el.headTier.dataset.tier = s.tier;
      el.nowBtn.disabled = false;
    } else {
      el.nowPrice.textContent = '––';
      el.nowSub.textContent = slots.length ? 'No price for this moment yet' : '\u00a0';
      el.headTier.textContent = '…';
      el.headTier.dataset.tier = '';
      el.nowBtn.disabled = true;
    }
    if (li >= 0) {
      const s = slots[li], p = parts(s.start);
      el.lowPrice.textContent = cents(s.price);
      el.lowWhen.textContent = li === ni ? `${p.wd} ${hm(p)} · that’s now` : `${p.wd} ${hm(p)} · ${until(s.start)}`;
      el.lowSub.textContent = `${s.range} · ${s.tier}`;
      el.lowBtn.disabled = false;
    } else {
      el.lowPrice.textContent = '––';
      el.lowWhen.textContent = '\u00a0';
      el.lowSub.textContent = '\u00a0';
      el.lowBtn.disabled = true;
    }
    el.stats.setAttribute('aria-busy', String(!slots.length));
    renderBreakdown(slots[ni]);
    updateStatus();
  }

  function scheduleTick() {
    clearTimeout(tickTimer);
    const t = now();
    const next = Math.ceil((t + 1) / MIN) * MIN;
    tickTimer = setTimeout(() => { tick(); scheduleTick(); }, next - t + 200);
  }

  /* ---------- Selection & keyboard ---------- */
  function select(i, { focus = false, scroll = 'nearest' } = {}) {
    const s = state.slots[i];
    if (!s) return;
    const prev = cols[state.sel];
    if (prev) { prev.firstChild.removeAttribute('aria-current'); prev.firstChild.tabIndex = -1; }
    state.sel = i;
    const bar = cols[i].firstChild;
    bar.setAttribute('aria-current', 'true');
    bar.tabIndex = 0;
    el.cardDay.textContent = s.day;
    el.cardTime.textContent = s.range;
    el.cardPrice.textContent = cents(s.price);
    el.cardTier.textContent = s.tier;
    el.cardTier.dataset.tier = s.tier;
    if (focus) bar.focus({ preventScroll: true });
    if (scroll) scrollToCol(i, scroll);
  }

  function scrollToCol(i, mode) {
    const sc = el.scroller, col = cols[i];
    if (!col) return;
    const left = col.offsetLeft, w = col.offsetWidth, view = sc.clientWidth;
    let target;
    if (mode === 'start') target = left - view * 0.25;
    else if (mode === 'center') target = left - view / 2 + w / 2;
    else {
      const margin = 48;
      if (left - margin < sc.scrollLeft) target = left - margin;
      else if (left + w + margin > sc.scrollLeft + view) target = left + w + margin - view;
      else return;
    }
    sc.scrollTo({ left: Math.max(0, target), behavior: reduceMotion.matches || mode === 'start' ? 'auto' : 'smooth' });
  }

  el.track.addEventListener('click', (e) => {
    const bar = e.target.closest('.bar');
    if (bar) select(+bar.dataset.i, { focus: true, scroll: false });
  });
  el.track.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const bar = e.target.closest('.bar');
    if (bar && +bar.dataset.i !== state.sel) select(+bar.dataset.i, { scroll: false });
  });
  el.track.addEventListener('keydown', (e) => {
    if (!e.target.closest('.bar')) return;
    const n = state.slots.length;
    let i = state.sel;
    switch (e.key) {
      case 'ArrowRight': i = Math.min(n - 1, i + 1); break;
      case 'ArrowLeft': i = Math.max(0, i - 1); break;
      case 'Home': i = 0; break;
      case 'End': i = n - 1; break;
      case 'PageDown': i = Math.min(n - 1, i + 4); break;
      case 'PageUp': i = Math.max(0, i - 4); break;
      default: return;
    }
    e.preventDefault();
    select(i, { focus: true });
  });
  function showOnTimeline(i) {
    if (i < 0) return;
    el.scroller.scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'center' });
    select(i, { focus: true, scroll: 'center' });
  }
  el.nowBtn.addEventListener('click', () => showOnTimeline(state.nowIdx));
  el.lowBtn.addEventListener('click', () => showOnTimeline(state.lowIdx));
  el.retry.addEventListener('click', () => load());

  /* ---------- Loading & refresh ---------- */
  function updateStatus() {
    let st, txt;
    if (state.loading && !state.slots.length) { st = 'loading'; txt = 'Loading prices…'; }
    else if (!state.slots.length) { st = 'stale'; txt = 'No data'; }
    else if (state.stale) {
      st = 'stale';
      txt = `Offline · ${dayKey(state.fetchedAt) === dayKey(now()) ? hm(parts(state.fetchedAt)) : stampFmt.format(state.fetchedAt)}`;
    }
    else { st = 'live'; txt = `Live · ${hm(parts(state.fetchedAt))}`; }
    el.status.title = state.slots.length ? `Prices last updated ${stampFmt.format(state.fetchedAt)}` : '';
    el.status.dataset.state = st;
    if (el.statusText.textContent !== txt) el.statusText.textContent = txt;
  }

  async function load() {
    if (state.loading) return;
    state.loading = true;
    state.lastAttempt = Date.now();
    updateStatus();
    try {
      const slots = await fetchPrices();
      if (!slots.length) throw new Error('Empty price list');
      state.fetchedAt = Date.now();
      state.stale = false;
      state.error = false;
      saveCache(slots, state.fetchedAt);
      apply(slots);
    } catch (err) {
      console.warn('Voltariff: price fetch failed', err);
      state.stale = true;
      state.error = true;
      if (!state.slots.length) {
        const c = readCache();
        if (c) { state.fetchedAt = c.fetchedAt; apply(c.slots); }
      }
    } finally {
      state.loading = false;
      el.error.hidden = !(state.error && !state.slots.length);
      if (!state.slots.length) el.track.replaceChildren();
      updateStatus();
      scheduleFetch();
    }
  }

  function scheduleFetch() {
    clearTimeout(fetchTimer);
    const h = parts(now()).h;
    const ms = state.error ? 2 * MIN : tomorrowMissing() && h >= 13 ? 10 * MIN : 30 * MIN;
    fetchTimer = setTimeout(() => (document.visibilityState === 'visible' ? load() : scheduleFetch()), ms);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    tick();
    if (Date.now() - state.lastAttempt > 10 * MIN) load();
  });

  /* ---------- Theme toggle ---------- */
  const THEME_KEY = 'voltariff:theme';
  const themeBtn = $('theme-btn');
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  function setTheme(t, save) {
    document.documentElement.dataset.theme = t;
    themeMeta.content = t === 'dark' ? '#0b0d12' : '#f4f4ef';
    themeBtn.setAttribute('aria-label', t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
    themeBtn.title = themeBtn.getAttribute('aria-label');
    if (save) try { localStorage.setItem(THEME_KEY, t); } catch (_) { /* private mode */ }
  }
  setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light', false);
  themeBtn.addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true));
  systemDark.addEventListener('change', (e) => {
    let saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (_) { /* ignore */ }
    if (!saved) setTheme(e.matches ? 'dark' : 'light', false);
  });

  /* ---------- Boot ---------- */
  const cached = readCache();
  if (cached) {
    state.fetchedAt = cached.fetchedAt;
    state.stale = true;
    apply(cached.slots);
  }
  load();
  scheduleTick();
})();
