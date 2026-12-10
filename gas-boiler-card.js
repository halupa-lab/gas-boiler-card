/**
 * gas-boiler-card — what a gas boiler is doing now (heating vs DHW) and its key temperatures.
 *
 * Vanilla Web Component: no build step, no dependencies, read-only (no controls, no service calls).
 * Made for a Bosch Condens 5700i W read through EMS-ESP, but every entity comes from the card YAML.
 */
const CARD_VERSION = '0.8.4';
const CARD_TAG = 'gas-boiler-card';
const GRAPH_TAG = 'gas-boiler-graph-card'; // the same graph as a card of its own
const LOG_TAG = 'gas-boiler-log-card';     // list of the last modes and when they started

// Short names for the big line. Codes: Bosch service manual as used by the gas-boiler-packages
// status sensor (200 heating, 201 DHW tank, 203 standby, 204 pause). Other codes show the status text.
const MODES = {
  200: { text: 'Опалення', cls: 'heat', icon: 'mdi:radiator' },
  201: { text: 'Бойлер ГВП', cls: 'dhw', icon: 'mdi:water-boiler' },
  203: { text: 'Очікування', cls: 'idle', icon: 'mdi:sleep' },
  204: { text: 'Пауза', cls: 'pause', icon: 'mdi:pause-circle-outline' },
};

const NA = '—';

// Graph lines. axis 't' = °C on the left, 'p' = % on the right (0..100). Keys are card config keys.
// gap: minutes between two reports that are still joined by a straight line (none = steps).
const SERIES = [
  { key: 'flow', label: 'Подача', color: '#ff7043', axis: 't', unit: '°C', gap: 15 },
  { key: 'flow_setpoint', label: 'Задана подача', color: '#ff7043', axis: 't', unit: '°C', dash: true },
  { key: 'heatblock', label: 'Теплообмінник', color: '#ab47bc', axis: 't', unit: '°C', gap: 15 },
  { key: 'dhw_temp', label: 'Бак ГВП', color: '#4aa8ff', axis: 't', unit: '°C', gap: 15 },
  { key: 'burner_power', label: 'Пальник', color: '#e53935', axis: 'p', unit: '%', gap: 3 },
  { key: 'pump_modulation', label: 'Насос', color: '#26a69a', axis: 'p', unit: '%', gap: 3 },
];

// Status band under the graph, by service code; anything else is "other".
const BAND = [
  { code: 200, label: 'Опалення', color: '#ff7043' },
  { code: 201, label: 'ГВП', color: '#4aa8ff' },
  { code: 204, label: 'Пауза', color: '#f5b400' },
  // 202: «Програма оптимізації» in the gas-boiler-packages status sensor; frequent between heating
  // runs, so it gets its own colour instead of hiding in "other".
  { code: 202, label: 'Оптимізація', color: '#8f6bff' },
  { code: 203, label: 'Очікування', color: '#9e9e9e' },
  { code: null, label: 'Інше', color: '#ec407a' },
];
const bandOf = (code) => BAND.find((b) => b.code === code) || BAND[BAND.length - 1];

// Range buttons, hours back from now. History is always loaded for the longest one.
const RANGES = [1, 3, 6, 12, 24];
const HISTORY_HOURS = 24;
const MODE_SHORT_MAX = 14; // longer status texts get the smaller two-line style («Очікування» = 10)
// Main card ‹ period › with День / Міс. / Рік (as ev-charger-card). Today = the live states; any other
// day, month or year comes from the daily rows of HA long-term statistics (see _loadRange).
const PERIODS = { day: 'День', month: 'Міс.', year: 'Рік' };
const MONTHS = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень', 'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];
const STAT_KEYS = ['heating_time_today', 'dhw_time_today', 'pause_time_today', 'heating_count_today', 'dhw_count_today', 'pause_count_today'];
// Gas (gas-boiler-packages): running totals in m³, estimates from the burner, not a gas meter («≈»).
// Every period, today too, is their change over it in the statistics.
const GAS_KEYS = ['gas_heating', 'gas_dhw', 'gas_total'];
const STAT_FRESH_MS = 5 * 60 * 1000; // a period that includes now is read again after this
const HISTORY_REFETCH_MS = 30 * 60 * 1000; // full reload: trims the window and fixes missed updates
const LIVE_REDRAW_MS = 30 * 1000;          // set hass comes several times a second in a busy house

// Chart geometry in CSS pixels: the viewBox width follows the real chart width (ResizeObserver),
// so text and lines keep their size on a phone instead of shrinking with the card.
// Below the plot: the status band, then the time labels.
const CH = { h: 220, l: 30, r: 34, t: 8, b: 38 };

// Large view only: under the cursor a dot on each visible line where it is drawn and the value beside it
// (as the TECH graph cards). marks: [{ sm, raw, y: value -> px, col, fmt? }]. Labels keep at least 17 px
// apart and sit left of the cursor on the right half.
function marksSvg(marks, sel, x, w, bottom, big) {
  const pts = [];
  for (const m of marks) {
    const s = valueAt(m.sm, sel);
    const raw = valueAt(m.raw, sel);
    if (s == null || raw == null) continue;
    pts.push({ y: m.y(s), col: m.col, txt: m.fmt ? m.fmt(raw) : `${fmtNum(raw)}°` });
  }
  const left = x > w / 2;
  const gap = big ? 17 : 14;
  const order = pts.sort((a, b) => a.y - b.y);
  let prev = -Infinity;
  for (const p of order) {
    p.ty = Math.max(p.y + 4, prev + gap);
    prev = p.ty;
  }
  const over = prev - bottom;
  if (over > 0) for (const p of order) p.ty -= over;
  return order
    .map((p) => `<circle cx="${x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.5" fill="${p.col}"/>` +
      `<text x="${(left ? x - 8 : x + 8).toFixed(1)}" y="${p.ty.toFixed(1)}" text-anchor="${left ? 'end' : 'start'}" fill="${p.col}">${p.txt}</text>`)
    .join('');
}

// Chart height: the base one on the dashboard; in the large view the height openBig measured (_bigH).
// Same as the TECH cards.
const chartH = (card, base) => {
  if (!card._big) return base;
  card._bigBase = base;
  return card._bigH || base;
};

// Large view (⛶ on the graph card): the same card type opened over the dashboard, same approach as
// tech-eu-i-3-card. It keeps the range, the period on screen (already loaded history is handed over)
// and the hidden lines; closed with ✕, Esc or a click on the backdrop. Read-only like the card.
function openBig(card) {
  if (card._bigCard) return;
  const ov = document.createElement('div');
  // The padding keeps clear of the notch / Dynamic Island and the home bar (safe-area insets).
  ov.style.cssText = 'position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;box-sizing:border-box;' +
    'padding:max(2vh, env(safe-area-inset-top)) max(2vw, env(safe-area-inset-right)) max(2vh, env(safe-area-inset-bottom)) max(2vw, env(safe-area-inset-left));';
  const big = document.createElement(card.localName);
  big._big = true;
  big.style.cssText = 'display:block;width:min(1600px,100%);height:auto;max-height:100%;overflow:auto;border-radius:var(--ha-card-border-radius,12px);';
  big.setConfig(card._config);
  const draw = big._drawGraph;
  big._drawGraph = function () {
    draw.call(this);
    const chart = this.shadowRoot && this.shadowRoot.querySelector('svg.chart');
    if (!chart || !chart.getBoundingClientRect().height) return;
    const hc = this.shadowRoot.querySelector('ha-card');
    hc.style.height = 'auto'; // on the dashboard the card fills its grid cell; here it is as tall as its content
    // The chart gets the height the window has left. On a short screen (a phone on its side) the chart and the
    // values above it fill the window and the controls below are reached by scrolling.
    const cr = chart.getBoundingClientRect();
    const hr = hc.getBoundingClientRect();
    const cs = getComputedStyle(ov);
    const avail = ov.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const base = this._bigBase || 200;
    let h = avail - (hr.height - cr.height);
    if (h < base) h = Math.max(140, avail - (cr.top - hr.top) - 40);
    // A phone held upright: no taller than 0.8 of the width (owner: a chart stretched in height looks bad).
    else h = Math.max(base, Math.min(h, cr.width * 0.8));
    h = Math.round(h);
    if (Math.abs(h - (this._bigH || 0)) > 3) {
      this._bigH = h;
      requestAnimationFrame(() => this._drawGraph());
    }
  };
  const onResize = () => big._drawGraph();
  // iOS can fire the window resize before the new height is known (rotation); watch the overlay itself too.
  const ro = window.ResizeObserver ? new ResizeObserver(() => requestAnimationFrame(onResize)) : null;
  // After setConfig (it resets them): what the small card shows now.
  big._hours = card._hours;
  big._end = card._end;
  big._off = new Set(card._off);
  big._hist = card._hist;
  big._histAt = card._histAt;
  big._past = card._past;
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  const close = () => {
    ov.remove();
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    if (ro) ro.disconnect();
    card._bigCard = null;
    card._off = new Set(big._off);
    card._drawGraph();
  };
  big._bigClose = close;
  ov.addEventListener('click', (e) => {
    if (e.target === ov) close();
  });
  document.addEventListener('keydown', onKey);
  window.addEventListener('resize', onResize);
  ov.appendChild(big);
  document.body.appendChild(ov);
  if (ro) ro.observe(ov);
  card._bigCard = big;
  if (card._hass) big.hass = card._hass;
}
const BAND_H = 10;

// For text from HA states that goes into innerHTML.
const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);

const parseNum = (s) => {
  const v = parseFloat(s);
  return Number.isFinite(v) ? v : null;
};

const pad2 = (n) => String(n).padStart(2, '0');
const hhmm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

// Index of the last point at or before t (-1 if none). Points are sorted by time.
const idxAt = (pts, t) => {
  let lo = 0;
  let hi = pts.length - 1;
  if (hi < 0 || pts[0][0] > t) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pts[mid][0] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
};
const valueAt = (pts, t) => {
  const i = idxAt(pts || [], t);
  return i < 0 ? null : pts[i][1];
};

// Line path in viewBox units. Points that land on one pixel are averaged (no 37/38 % flicker).
// Two points closer than gapMs are joined by a straight line (a temperature changes smoothly);
// after a longer silence the value holds, then steps (a sensor reports only on change).
// gapMs 0 = steps only, last value per pixel (setpoints). null breaks the line.
const linePath = (pts, x, y, x0, x1, gapMs) => {
  const buckets = [];
  let cur = null;
  for (const [t, v] of pts) {
    const px = Math.round(Math.max(x0, Math.min(x1, x(t))));
    if (cur && cur.px === px && (v == null) === cur.gapBreak) {
      if (v != null) { cur.sum += v; cur.n++; cur.last = v; }
      cur.t2 = t;
      continue;
    }
    cur = { px, t1: t, t2: t, gapBreak: v == null, sum: v ?? 0, n: v == null ? 0 : 1, last: v };
    buckets.push(cur);
  }
  let d = '';
  let prev = null;
  for (const b of buckets) {
    if (b.gapBreak) {
      if (prev) d += `H${b.px}`;
      prev = null;
      continue;
    }
    const ny = y(gapMs ? b.sum / b.n : b.last).toFixed(1);
    if (!prev) d += `M${b.px} ${ny}`;
    else if (b.t1 - prev.t2 <= gapMs) d += `L${b.px} ${ny}`;
    else d += `H${b.px}V${ny}`;
    prev = b;
  }
  if (prev && prev.px < x1) d += `H${x1}`;
  return d;
};

// EMS-ESP units as HA shows them; anything else is shown as given.
const UNIT_UK = { 'l/h': 'л/год', 'l/min': 'л/хв', 'L/h': 'л/год', 'L/min': 'л/хв' };

// Always the same number of decimals: EMS-ESP sends 65 next to 67.1, and "65" beside "67.1"
// looks uneven. Temperatures and pressure: 1 decimal; flow and %: whole numbers.
const fmtNum = (v, digits = 1) => (v == null ? NA : v.toFixed(digits));
const fmtUnit = (v, unit, digits) => (v == null ? NA : `${fmtNum(v, digits)} ${unit}`);

// history_stats gives hours as a decimal (2.68); minutes are easier to read at a glance.
const fmtHours = (h) => {
  if (h == null) return NA;
  const total = Math.round(h * 60);
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  if (hh >= 100) return `${Math.round(h)} год`; // a month or a year: minutes do not matter
  return hh ? `${hh} год ${mm} хв` : `${mm} хв`;
};

const STYLES = `
  /* container-type: the two blocks stack by the CARD width (phone, narrow section), not the screen. */
  /* Fill the grid cell: in a sections view the main card and the graph card in one row get the same height. */
  :host { display: block; height: 100%; }
  ha-card { display: block; height: 100%; box-sizing: border-box; padding: 16px; container-type: inline-size; color: var(--primary-text-color); }
  .title { font-size: 1.15rem; font-weight: 600; margin-bottom: 12px; }
  .title:empty { display: none; }
  /* Title row; the graph card has the time right after the title («Зараз», the cursor's HH:MM, or a past
     period's end) and ⛶ at the right edge, as the TECH graph cards. */
  .top { display: flex; align-items: baseline; gap: 10px; margin-bottom: 12px; }
  .top .title { margin-bottom: 0; }
  .top:not(:has(.ptime)):has(.title:empty) { display: none; }
  .ptime { color: var(--primary-color); font-weight: 600; font-size: 0.9rem; font-variant-numeric: tabular-nums; }
  .expand { align-self: center; display: flex; padding: 4px; margin: -4px -6px -4px auto; border: none; border-radius: 50%; background: none; color: var(--secondary-text-color); cursor: pointer; --mdc-icon-size: 20px; }
  /* Large view (as the TECH cards): title row, readout and the controls under the chart in a centred
     600 px column, the chart full width; ✕ in the window's corner. Not «.big»: that is the block temperature. */
  ha-card.bigview { position: relative; }
  .bigview .top, .bigview .pinfo, .bigview .pband, .bigview .graph-bottom { max-width: 600px; margin-left: auto; margin-right: auto; zoom: 1.2; }
  /* Larger text in the large view (owner: «шрифт дуже малий»); zoom scales the box too, so the column shows 720 px. */
  .bigview svg.chart text { font-size: 13px; }
  /* Phone or a short window: no zoom, so the chart keeps the room. */
  @media (max-height: 600px), (max-width: 600px) { .bigview .top, .bigview .pinfo, .bigview .pband, .bigview .graph-bottom { zoom: 1; } }
  .bigview svg.chart .mk text { font-size: 15px; font-weight: 600; paint-order: stroke; stroke: var(--card-background-color, #1c1c1c); stroke-width: 3px; stroke-linejoin: round; }
  .bigview svg.chart .mk circle { stroke: var(--card-background-color, #1c1c1c); stroke-width: 1.5; }
  .bigview .expand { position: absolute; top: 12px; right: 12px; margin: 0; }
  .expand:hover { color: var(--primary-text-color); background: var(--secondary-background-color, rgba(127,127,127,0.15)); }
  [data-entity] { cursor: pointer; border-radius: 8px; }
  [data-entity]:focus { outline: none; }
  [data-entity]:focus-visible { box-shadow: 0 0 0 2px var(--primary-color); }
  .muted { color: var(--secondary-text-color); }
  .num { font-variant-numeric: tabular-nums; }

  .nolink {
    display: none; align-items: center; gap: 8px; margin-bottom: 12px; padding: 8px 12px; border-radius: 8px;
    background: rgba(219, 68, 55, 0.15); color: var(--error-color, #db4437); font-weight: 600;
  }
  ha-card.offline .nolink { display: flex; }
  /* Values stay visible but faded: they are the last ones received, not live. */
  ha-card.offline .body { opacity: 0.45; }

  /* Mode colours. Heating warm, DHW blue (like the tank), pause amber, the rest neutral. */
  .mode { --c: var(--secondary-text-color); display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
  .mode.heat { --c: #ff7043; }
  .mode.dhw { --c: #4aa8ff; }
  .mode.pause { --c: #f5b400; }
  .mode-icon {
    flex: none; width: 48px; height: 48px; border-radius: 50%; display: flex; align-items: center; justify-content: center;
    background: color-mix(in srgb, var(--c) 18%, transparent); color: var(--c); --mdc-icon-size: 30px;
  }
  .mode-text { flex: 1; min-width: 0; }
  /* One line each: a long or missing status text never changes the card height
     (a long text ends with «…»; the full text is in the status sensor's dialog and the log card). */
  .mode-main, .mode-sub { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mode-main { font-size: 1.5rem; font-weight: 700; line-height: 1.2; color: var(--c); }
  .mode-sub { font-size: 0.85rem; line-height: 1.3; }
  /* A long status text (other codes, e.g. «Захист насоса від блокування»): smaller, up to two lines.
     Two lines of it are lower than the 48 px icon, so the row height does not change. */
  .mode-main.long { font-size: 1.1rem; line-height: 1.2; white-space: normal;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
  /* No sub-line: the big line sits centred next to the icon (the 48 px icon keeps the row height). */
  .mode-sub:empty { display: none; }
  .flame { flex: none; display: flex; flex-direction: column; align-items: center; padding: 4px 6px; --mdc-icon-size: 28px; }
  .flame ha-icon { color: var(--disabled-text-color, #888); }
  .flame.on ha-icon { color: #ff5722; }
  .flame .pct { font-weight: 700; font-size: 1rem; }

  .blocks { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 12px; }
  /* Side by side down to a ~330 px wide card (e.g. a phone or a narrow column); stacked below. */
  @container (max-width: 300px) { .blocks { grid-template-columns: 1fr; } }
  .block { border: 1px solid var(--divider-color, #ddd); border-radius: 12px; padding: 10px 12px; }
  .block.active { border-color: var(--c); box-shadow: inset 0 0 0 1px var(--c); }
  .block.heat { --c: #ff7043; }
  .block.dhw { --c: #4aa8ff; }
  .block-head { display: flex; align-items: center; gap: 6px; font-size: 0.85rem; font-weight: 600; color: var(--c); --mdc-icon-size: 18px; }
  .big { font-size: 1.8rem; font-weight: 700; line-height: 1.2; margin: 4px 0 2px; padding: 0 2px; display: inline-block; }
  .big.idle { color: var(--secondary-text-color); }
  /* Fixed lines (reserved even when empty), so the blocks keep their height in every mode. */
  .line { font-size: 0.85rem; line-height: 1.3; min-height: calc(1.3em + 2px); padding: 1px 2px; display: inline-block;
    max-width: 100%; box-sizing: border-box; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .line[hidden] { display: none; }
  .lines { display: flex; flex-direction: column; align-items: flex-start; }

  /* Two equal columns, label left and value right on one line; a label too long for a narrow chip ends
     with «…» (owner 2026-12-10: the value moved to a second line looked broken). One column ≤300 px. */
  .chips { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-bottom: 12px; }
  @container (max-width: 300px) { .chips { grid-template-columns: 1fr; } }
  .chip { display: flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 8px; min-width: 0;
    background: var(--secondary-background-color, rgba(127, 127, 127, 0.12)); font-size: 0.85rem; --mdc-icon-size: 16px; }
  .chip .lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chip b { font-weight: 600; white-space: nowrap; }
  .chip[hidden] { display: none; }

  /* Three tiles like the chips, each marked with its mode colour (same colours as the graph band). */
  /* ‹ 📅 period › and День / Міс. / Рік in one row (as ev-charger-card), two rows on a narrow card. */
  .pnav { display: flex; align-items: center; justify-content: space-between; flex-wrap: nowrap; gap: 6px; margin-top: 12px; padding-top: 8px; border-top: 1px solid var(--divider-color, #ddd); }
  .gas-grid { margin-top: 6px; }
  .gas-grid[hidden] { display: none; }
  .stat.gas { --c: var(--primary-text-color); }
  /* Same sizes as deye-flow-card «Сонце і гроші»: always one row, the date gives way («…»). */
  .pnav .nav { display: flex; align-items: center; gap: 0; min-width: 0; flex: 1 1 auto; width: auto; }
  .pnav .nav button { padding: 4px 2px; gap: 4px; flex: none; --mdc-icon-size: 20px; }
  .pnav .nav button:hover:not(:disabled) { background: var(--secondary-background-color, rgba(127, 127, 127, 0.15)); }
  .pnav .nav button:disabled { opacity: 0.3; }
  .pnav .nav .nav-label { flex: 1 1 auto; min-width: 0; justify-content: center; font-weight: 600; font-size: 0.9rem; white-space: nowrap; overflow: hidden; --mdc-icon-size: 17px; }
  .pnav .nav-label span { overflow: hidden; text-overflow: ellipsis; }
  .seg { display: flex; gap: 3px; flex: none; }
  .seg button { background: none; border: 1px solid var(--divider-color, #ddd); color: var(--secondary-text-color); font: inherit; font-size: 0.75rem;
    border-radius: 7px; padding: 3px 7px; cursor: pointer; white-space: nowrap; }
  .seg button.on { background: var(--primary-color); border-color: var(--primary-color); color: var(--text-primary-color, #fff); }
  .today.loading .today-grid { opacity: 0.4; }
  .today-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
  @container (max-width: 280px) { .today-grid { grid-template-columns: 1fr; } }
  .stat { --c: var(--secondary-text-color); min-width: 0; padding: 8px 10px; border-radius: 8px;
    background: var(--secondary-background-color, rgba(127, 127, 127, 0.12)); }
  .stat.heat { --c: #ff7043; }
  .stat.dhw { --c: #4aa8ff; }
  .stat.pause { --c: #f5b400; }
  .stat .k { display: flex; align-items: center; gap: 6px; font-size: 0.8rem; color: var(--secondary-text-color); }
  .stat .k span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } /* one line: «Газ опал…» on a narrow card */
  .stat .k::before { content: ''; flex: none; width: 8px; height: 8px; border-radius: 2px; background: var(--c); }
  .stat .v { font-weight: 700; font-size: 1.05rem; margin-top: 2px; white-space: nowrap; }
  /* «15 год 29 хв» stays on one line in a narrow tile, so a long day does not change the card height. */
  @container (max-width: 440px) { .stat { padding: 8px; } .stat .v { font-size: 0.9rem; } }
  @container (max-width: 360px) { .stat .v { font-size: 0.8rem; } }
  @container (max-width: 320px) { .stat { padding: 8px 6px; } .stat .v { font-size: 0.75rem; } }

  .pinfo { display: grid; grid-template-columns: 1fr 1fr; gap: 3px 16px; font-size: 0.85rem; color: var(--secondary-text-color); margin-bottom: 6px; }
  @container (max-width: 300px) { .pinfo { grid-template-columns: 1fr; } }
  /* Status at the cursor (or now) right under the chart, next to the status band it describes,
     not among the line values. One reserved line, so the card does not jump. */
  .pband { font-size: 0.85rem; line-height: 1.3; min-height: 1.3em; margin-top: 4px; color: var(--primary-color); font-weight: 600;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pband i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
  .pinfo div { display: flex; justify-content: space-between; gap: 8px; }
  .pinfo [data-line] { cursor: pointer; border-radius: 6px; padding: 1px 4px; margin: 0 -4px; }
  .pinfo [data-line]:hover { background: var(--secondary-background-color, rgba(127, 127, 127, 0.15)); }
  .pinfo .off { opacity: 0.35; }
  .pinfo .off span { text-decoration: line-through; }
  .pinfo i, .legend i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
  .pinfo b { color: var(--primary-text-color); font-variant-numeric: tabular-nums; }
  /* touch-action: a finger moving sideways picks a moment, moving up/down still scrolls the dashboard. */
  svg.chart { width: 100%; height: auto; display: block; touch-action: pan-y; user-select: none; -webkit-user-select: none; }
  svg.chart text { fill: var(--secondary-text-color); font-size: 11px; font-family: inherit; }
  svg.chart .grid { stroke: var(--divider-color, #ddd); stroke-width: 1; }
  svg.chart .tick { stroke-dasharray: 2 4; }
  svg.chart .track { fill: var(--divider-color, #ddd); }
  svg.chart .cursor { stroke: var(--primary-color); stroke-width: 1.5; stroke-dasharray: 5 4; }
  svg.chart .curtime rect { fill: var(--primary-color); }
  svg.chart .curtime text { fill: var(--text-primary-color, #fff); font-weight: 600; }
  .graph-bottom { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; margin-top: 4px; }
  /* Spread over the card width like the range buttons; three columns when one row does not fit. */
  .legend { flex: 1 1 100%; display: flex; justify-content: space-between; gap: 2px 10px; font-size: 0.75rem; white-space: nowrap; }
  @container (max-width: 440px) { .legend { display: grid; grid-template-columns: repeat(3, auto); justify-content: space-between; } }
  .legend i { border-radius: 2px; }
  /* Own full-width row; the buttons share it equally, whatever the card width. */
  .ranges { display: flex; gap: 6px; width: 100%; }
  .ranges button { flex: 1 1 0; min-width: 0; white-space: nowrap; font: inherit; font-size: 0.8rem; padding: 4px 2px; border-radius: 8px; cursor: pointer;
    border: 1px solid var(--divider-color, #ddd); background: none; color: var(--primary-text-color); }
  .ranges button.on { background: var(--primary-color); border-color: var(--primary-color); color: var(--text-primary-color, #fff); }
  .nav { display: flex; align-items: center; gap: 6px; width: 100%; }
  .nav button { font: inherit; background: none; border: none; color: var(--primary-text-color); cursor: pointer;
    padding: 4px; border-radius: 8px; display: flex; align-items: center; justify-content: center; --mdc-icon-size: 24px; }
  .nav button:disabled { color: var(--disabled-text-color, #888); cursor: default; }
  .nav .nav-label { flex: 1; font-weight: 600; font-size: 0.95rem; }
  /* The chart keeps its height while a period loads, so the dashboard does not jump: the old chart
     stays, faded, and the message sits on top of it. */
  #chartbox { position: relative; min-height: ${CH.h}px; }
  .graph-msg { position: absolute; top: 45%; left: 50%; transform: translate(-50%, -50%); white-space: nowrap;
    padding: 4px 12px; border-radius: 8px; font-size: 0.85rem; pointer-events: none;
    background: var(--card-background-color, #fff); border: 1px solid var(--divider-color, #ddd); }
  .graph-msg:empty { display: none; }
  .graph.loading svg.chart, .graph.loading .pinfo { opacity: 0.35; transition: opacity 0.2s; }
  .graph.nodata .pinfo, .graph.nodata .pband { visibility: hidden; }
  .graph.stub svg.chart { opacity: 0.35; } /* the current states only, until the history arrives */
`;

class GasBoilerCard extends HTMLElement {
  // Two cards in one file: this one (status, temperatures, today) and the graph card (subclass below).
  get _graphOnly() {
    return false;
  }

  setConfig(config) {
    if (this._graphOnly) {
      if (!SERIES.some((s) => typeof config[s.key] === 'string' && config[s.key])) {
        throw new Error(`${GRAPH_TAG}: set at least one line, e.g. "flow" (an entity ID)`);
      }
    } else if (typeof config.status !== 'string' || !config.status) {
      throw new Error(`${CARD_TAG}: "status" is required (an entity ID, e.g. the gas_boiler_status sensor)`);
    }
    this._config = {
      title: this._graphOnly ? 'Графік котла' : 'Газовий котел',
      graph_hours: 6, // graph card: range shown first (1, 3, 6, 12 or 24 h)
      ...config,
    };
    // New config may name other entities: drop history loaded for the old ones.
    // A request still running for the old config must not write its result: the generation tells.
    this._hist = null;
    this._histAt = 0;
    this._drawnAt = 0;
    this._graphError = false;
    this._loading = false;
    this._gen = (this._gen || 0) + 1;
    this._per = 'day';  // main card: day / month / year
    this._poff = 0;     // 0 = the current one, -1 = the one before, …
    this._ranges = {};  // { 'per:start ms': { loading, error, at, vals: { key: number } } }
    const h = Number(this._config.graph_hours);
    this._hours = RANGES.includes(h) ? h : RANGES.find((r) => r >= h) || HISTORY_HOURS;
    this._off = new Set(); // keys of lines hidden by a tap on their name
    this._selT = null;
    this._geo = null;
    this._end = null;  // null = live (last N hours up to now); else end of a past period, ms
    this._past = null; // { end, h, hist } of the past period on screen
    this._pinfoHtml = '';
    // The visual editor calls setConfig on every keystroke, so the DOM is rebuilt from the new config.
    this._built = false;
    if (this._hass) this._render();
  }

  set hass(hass) {
    // HA calls this on EVERY state change in the house, so updates only touch what changed.
    this._hass = hass;
    if (this._config) this._render();
    if (this._bigCard) this._bigCard.hass = hass;
  }

  // Masonry view: units of 50 px, used only to balance columns.
  getCardSize() {
    return this._graphOnly ? 8 : 7;
  }

  // Sections view: the whole section by default (a section is one narrow column of the view).
  // Side by side: a wider section (column_span: 2) with `grid_options: columns: 12` on each card.
  getGridOptions() {
    return { columns: 12, rows: 'auto', min_columns: 6 };
  }

  static getStubConfig() {
    return { status: '' };
  }

  // ---------- state helpers ----------

  _st(key) {
    const id = this._config[key];
    return id ? this._hass.states[id] : undefined;
  }

  // unavailable / unknown / missing parse to NaN and become null, shown as "—", never as 0.
  _num(key) {
    const st = this._st(key);
    if (!st) return null;
    const v = parseFloat(st.state);
    return Number.isFinite(v) ? v : null;
  }

  // true / false for on / off, null for anything else (unavailable, unknown, not configured).
  _bool(key) {
    const st = this._st(key);
    if (!st) return null;
    return st.state === 'on' ? true : st.state === 'off' ? false : null;
  }

  _text(key) {
    const st = this._st(key);
    if (!st || ['unavailable', 'unknown', ''].includes(st.state)) return null;
    return st.state;
  }

  // Code from the status sensor's `code` attribute (-1 = no code), else from the service code sensor.
  _code() {
    const st = this._st('status');
    const a = st && parseInt(st.attributes.code, 10);
    if (Number.isFinite(a) && a >= 0) return a;
    const n = this._num('service_code');
    return n == null ? null : Math.round(n);
  }

  // ---------- DOM ----------

  _el(id) {
    return this.shadowRoot.getElementById(id);
  }

  _setText(id, text) {
    const el = this._el(id);
    if (el && el.textContent !== text) el.textContent = text;
  }

  _setIcon(id, icon) {
    const el = this._el(id);
    if (el && el.getAttribute('icon') !== icon) el.setAttribute('icon', icon);
  }

  _setClass(id, cls, on) {
    const el = this._el(id);
    if (el && el.classList.contains(cls) !== on) el.classList.toggle(cls, on);
  }

  _setClassEl(el, cls, on) {
    if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on);
  }

  _render() {
    if (!this._built) this._build();
    this._update();
  }

  _build() {
    if (!this.shadowRoot) {
      this.attachShadow({ mode: 'open' });
      // Listeners on the shadow root, not on items: they survive every rebuild of the inner HTML.
      this.shadowRoot.addEventListener('click', (e) => this._moreInfo(e.target.closest('[data-entity]')));
      this.shadowRoot.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const el = e.target.closest('[data-entity]');
        if (!el) return;
        e.preventDefault(); // Space would scroll the dashboard
        this._moreInfo(el);
      });
    }
    // `data-key` marks what opens which entity's dialog; filled in below from the config.
    this.shadowRoot.innerHTML = `
      <style>${STYLES}</style>
      <ha-card id="card" class="${this._big ? 'bigview' : ''}">
        <div class="top"><div class="title" id="title"></div>${this._graphOnly ? `<span class="ptime" id="ptime"></span><button class="expand" id="expand" aria-label="${this._big ? 'Закрити' : 'Розгорнути'}"><ha-icon icon="${this._big ? 'mdi:close' : 'mdi:arrow-expand'}"></ha-icon></button>` : ''}</div>
        <div class="nolink" data-key="link"><ha-icon icon="mdi:lan-disconnect"></ha-icon>Немає зв'язку з котлом</div>
        <div class="body">
          ${this._graphOnly ? '' : `
          <div class="mode" id="mode">
            <div class="mode-icon"><ha-icon id="mode-icon" icon="mdi:help-circle-outline"></ha-icon></div>
            <div class="mode-text" data-key="status">
              <div class="mode-main" id="mode-main">${NA}</div>
              <div class="mode-sub muted" id="mode-sub"></div>
            </div>
            <div class="flame" id="flame" data-key="flame">
              <ha-icon id="flame-icon" icon="mdi:fire-off"></ha-icon>
              <span class="pct num" id="burner" data-key="burner_power">${NA}</span>
            </div>
          </div>

          <div class="blocks">
            <div class="block heat" id="blk-heat">
              <div class="block-head"><ha-icon icon="mdi:radiator"></ha-icon>Опалення</div>
              <div class="big num" id="flow" data-key="flow">${NA}</div>
              <div class="lines">
                <span class="line muted num" id="flow-set" data-key="${this._config.heating_setpoint ? 'heating_setpoint' : 'flow_setpoint'}">задано ${NA}</span>
                ${this._config.heating_setpoint ? '<span class="line muted num" id="flow-now" data-key="flow_setpoint"></span>' : ''}
              </div>
            </div>
            <div class="block dhw" id="blk-dhw">
              <div class="block-head"><ha-icon icon="mdi:water-boiler"></ha-icon>Бойлер ГВП</div>
              <div class="big num" id="dhw" data-key="dhw_temp">${NA}</div>
              <div class="lines">
                <span class="line muted num" id="dhw-set" data-key="dhw_setpoint">задано ${NA}</span>
              </div>
            </div>
          </div>

          <div class="chips">
            <div class="chip" data-key="heatblock"><ha-icon icon="mdi:thermometer"></ha-icon><span class="lbl">Теплообмінник</span><b class="num" id="heatblock">${NA}</b></div>
            <div class="chip" data-key="pressure"><ha-icon icon="mdi:gauge"></ha-icon><span class="lbl">Тиск</span><b class="num" id="pressure">${NA}</b></div>
            <div class="chip" data-key="pump_modulation" data-optional><ha-icon icon="mdi:pump"></ha-icon><span class="lbl">Насос</span><b class="num" id="pump">${NA}</b></div>
            <div class="chip" data-key="pc0_flow" data-optional><ha-icon icon="mdi:waves-arrow-right"></ha-icon><span class="lbl">Потік PC0</span><b class="num" id="pc0">${NA}</b></div>
          </div>

          <div class="today" id="today">
            <div class="today-grid">
              <div class="stat heat" data-key="heating_time_today"><div class="k"><span id="k-heat">Опалення</span></div><div class="v num" id="t-heat">${NA}</div></div>
              <div class="stat dhw" data-key="dhw_time_today"><div class="k"><span id="k-dhw">ГВП</span></div><div class="v num" id="t-dhw">${NA}</div></div>
              <div class="stat pause" data-key="pause_time_today"><div class="k"><span id="k-pause">Пауза</span></div><div class="v num" id="t-pause">${NA}</div></div>
            </div>
            <div class="today-grid gas-grid" id="gas-grid">
              <div class="stat heat" data-key="gas_heating" data-optional><div class="k"><span>Газ опалення</span></div><div class="v num" id="g-heat">${NA}</div></div>
              <div class="stat dhw" data-key="gas_dhw" data-optional><div class="k"><span>Газ ГВП</span></div><div class="v num" id="g-dhw">${NA}</div></div>
              <div class="stat gas" data-key="gas_total" data-optional><div class="k"><span>Газ усього</span></div><div class="v num" id="g-total">${NA}</div></div>
            </div>
            <div class="pnav">
              <div class="nav">
                <button id="d-prev" aria-label="Назад"><ha-icon icon="mdi:chevron-left"></ha-icon></button>
                <button id="d-label" class="nav-label" title="Повернутися до сьогодні"><ha-icon icon="mdi:calendar-blank-outline"></ha-icon><span id="d-text">Сьогодні</span></button>
                <button id="d-next" aria-label="Вперед" disabled><ha-icon icon="mdi:chevron-right"></ha-icon></button>
              </div>
              <div class="seg">${Object.entries(PERIODS).map(([p, n]) => `<button data-p="${p}">${n}</button>`).join('')}</div>
            </div>
          </div>
          `}
          ${this._graphOnly ? `
          <div class="graph nodata" id="graph" hidden>
            <div class="pinfo" id="pinfo"></div>
            <div id="chartbox"><svg class="chart" id="chart"></svg><div class="graph-msg muted" id="graph-msg">Завантаження історії…</div></div>
            <div class="pband" id="pband"></div>
            <div class="graph-bottom">
              <div class="legend muted" id="legend"></div>
              <div class="nav">
                <button id="nav-prev" aria-label="Назад"><ha-icon icon="mdi:chevron-left"></ha-icon></button>
                <button id="nav-label" class="nav-label"></button>
                <button id="nav-next" aria-label="Вперед"><ha-icon icon="mdi:chevron-right"></ha-icon></button>
              </div>
              <div class="ranges" id="ranges"></div>
            </div>
          </div>
          ` : ''}
        </div>
      </ha-card>`;
    // textContent / dataset, not innerHTML: the title and entity IDs come from user YAML.
    this._el('title').textContent = this._config.title || '';
    for (const el of this.shadowRoot.querySelectorAll('[data-key]')) {
      const id = this._config[el.dataset.key];
      // Items added in later versions stay hidden for a YAML without their key.
      if (el.hasAttribute('data-optional')) el.hidden = !id;
      if (!id) continue;
      el.dataset.entity = id;
      el.tabIndex = 0;
      el.setAttribute('role', 'button');
    }
    this._buildGraph();
    if (!this._graphOnly) {
      this._el('d-prev').addEventListener('click', () => this._showRange(this._per, this._poff - 1));
      this._el('d-next').addEventListener('click', () => this._showRange(this._per, this._poff + 1));
      this._el('d-label').addEventListener('click', () => this._showRange('day', 0)); // tap the date: back to today
      this.shadowRoot.querySelectorAll('.seg [data-p]').forEach((b) => b.addEventListener('click', () => this._showRange(b.dataset.p, 0)));
    }
    this._built = true;
  }

  // HA's own dialog for an entity (history, attributes). The card only asks for it: the event must
  // be composed to leave the card's shadow root and bubble up to HA's root element, which opens it.
  // This is the ONLY interaction: the card never changes the boiler or any entity.
  _moreInfo(el) {
    if (!el || !el.dataset.entity) return;
    this.dispatchEvent(
      new CustomEvent('hass-more-info', { detail: { entityId: el.dataset.entity }, bubbles: true, composed: true })
    );
  }

  _update() {
    // Link: only a configured sensor that is not "on" means no link (off, unavailable, missing entity).
    const linkSt = this._st('link');
    const offline = !!this._config.link && (!linkSt || linkSt.state !== 'on');
    this._setClass('card', 'offline', offline);
    if (!this._graphOnly) this._updateMain();
    this._updateGraph();
  }

  _updateMain() {
    // ----- big line -----
    const code = this._code();
    const statusText = this._text('status');
    const flame = this._bool('flame');
    const valve = this._bool('dhw_3wayvalve');
    let mode = MODES[code];
    // Unknown code: guess from the valve so a new code still says where the heat goes.
    if (!mode && statusText && flame) {
      mode = valve ? { ...MODES[201], text: statusText } : { cls: 'other', icon: 'mdi:fire', text: statusText };
    }
    if (!mode) mode = { cls: 'other', icon: 'mdi:help-circle-outline', text: statusText || NA };
    const modeEl = this._el('mode');
    const cls = `mode ${mode.cls}`;
    if (modeEl.className !== cls) modeEl.className = cls;
    this._setIcon('mode-icon', mode.icon);
    this._setText('mode-main', mode.text);
    this._setClass('mode-main', 'long', String(mode.text).length > MODE_SHORT_MAX);
    // Second line only when it adds something: the full status text for other codes (e.g. why it
    // pauses; for 200 / 201 it only repeats the big line), and the 3-way valve when it does NOT match
    // the mode (the highlighted block already shows where the heat goes).
    const sub = [];
    if (statusText && statusText !== mode.text && code !== 200 && code !== 201) sub.push(statusText);
    if (code != null && !MODES[code] && !statusText) sub.push(`код ${code}`);
    if ((code === 200 && valve === true) || (code === 201 && valve === false)) sub.push(valve ? 'клапан на бойлер' : 'клапан на опалення');
    this._setText('mode-sub', sub.join(' · '));

    this._setClass('flame', 'on', flame === true);
    this._setIcon('flame-icon', flame ? 'mdi:fire' : 'mdi:fire-off');
    const pow = this._num('burner_power');
    this._setText('burner', pow == null ? NA : `${Math.round(pow)}%`);

    // ----- blocks -----
    // While the boiler charges the DHW tank (3-way valve to the tank) its flow water and flow setpoint
    // (~80 °C) go to the tank, not to the heating: the heating block says so instead of showing them.
    // That temperature is still on the heat block chip. heating_setpoint is the user's heating setting.
    // Which block gets the heat now (frame, and «не гріє» on the heating block). First the boiler's own
    // yes/no flags heating_active / dhw_charging: they switch on at ignition and dhw_charging stays on
    // through a short pause while the tank is not charged yet (owner's export 2026-12-07/08). Without
    // them (key not set, or unavailable): the status code 200 / 201, then the 3-way valve + flame.
    const heatFlag = this._config.heating_active ? this._bool('heating_active') : null;
    const dhwFlag = this._config.dhw_charging ? this._bool('dhw_charging') : null;
    const toDhw = dhwFlag != null ? dhwFlag : code === 201 || (code == null && valve === true && flame === true);
    const toHeat = heatFlag != null ? heatFlag : code === 200 || (code == null && valve === false && flame === true);
    this._setText('flow', toDhw ? 'не гріє' : fmtUnit(this._num('flow'), '°C'));
    this._setClass('flow', 'idle', toDhw);
    // «задано» = the temperature the owner set on the boiler (heating_setpoint, «Система опал.»).
    // The boiler's own target of the moment (flow_setpoint) is on a second line only while heating and
    // only when it differs (e.g. lower on a mild day); during DHW it is the tank charging temperature,
    // and 0 means «no demand», so it is not shown then. Without heating_setpoint: one line, as before.
    const flowSet = this._num('flow_setpoint');
    const curSet = !toDhw && flowSet != null && flowSet > 0 ? flowSet : null;
    if (this._config.heating_setpoint) {
      const mine = this._num('heating_setpoint');
      this._setText('flow-set', `задано ${fmtUnit(mine, '°C')}`);
      const differs = curSet != null && (mine == null || Math.abs(curSet - mine) >= 0.5);
      this._setText('flow-now', differs ? `зараз гріє до ${fmtUnit(curSet, '°C')}` : '');
    } else {
      this._setText('flow-set', curSet == null ? '' : `задано ${fmtUnit(curSet, '°C')}`);
    }
    this._setText('dhw', fmtUnit(this._num('dhw_temp'), '°C'));
    this._setText('dhw-set', `задано ${fmtUnit(this._num('dhw_setpoint'), '°C')}`);
    this._setClass('blk-dhw', 'active', toDhw);
    this._setClass('blk-heat', 'active', toHeat);

    // ----- chips -----
    this._setText('heatblock', fmtUnit(this._num('heatblock'), '°C'));
    this._setText('pressure', fmtUnit(this._num('pressure'), 'bar'));
    const pump = this._num('pump_modulation');
    this._setText('pump', pump == null ? NA : `${Math.round(pump)}%`);
    const pc0 = this._num('pc0_flow');
    const pc0St = this._st('pc0_flow');
    const pc0Unit = pc0St && pc0St.attributes.unit_of_measurement;
    this._setText('pc0', pc0 == null ? NA : pc0Unit ? `${fmtNum(pc0, 0)} ${UNIT_UK[pc0Unit] || pc0Unit}` : fmtNum(pc0, 0));

    this._updateDay();
  }

  // ----- day / month / year -----
  _range(per = this._per, off = this._poff) {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    if (per === 'day') {
      start.setDate(start.getDate() + off);
      end.setTime(start.getTime());
      end.setDate(end.getDate() + 1);
    } else if (per === 'month') {
      start.setDate(1);
      start.setMonth(start.getMonth() + off);
      end.setTime(start.getTime());
      end.setMonth(end.getMonth() + 1);
    } else {
      start.setMonth(0, 1);
      start.setFullYear(start.getFullYear() + off);
      end.setTime(start.getTime());
      end.setFullYear(end.getFullYear() + 1);
    }
    return { start: start.getTime(), end: end.getTime() };
  }

  _rangeLabel() {
    const d = new Date(this._range().start);
    const dm = `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}`;
    if (this._per === 'month') return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
    if (this._per === 'year') return String(d.getFullYear());
    if (this._poff === 0) return `Сьогодні, ${dm}`;
    if (this._poff === -1) return `Вчора, ${dm}`;
    return `${['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'][d.getDay()]}, ${dm}.${d.getFullYear()}`;
  }

  _isLive() {
    return this._per === 'day' && this._poff === 0;
  }

  _rangeEntry() {
    return this._ranges[`${this._per}:${this._range().start}`];
  }

  _statKeys() {
    return [...(this._isLive() ? [] : STAT_KEYS), ...GAS_KEYS].filter((k) => this._config[k]);
  }

  _dayVal(key) {
    if (this._isLive() && !GAS_KEYS.includes(key)) return this._num(key);
    const r = this._rangeEntry();
    return r && r.vals ? (r.vals[key] ?? null) : null;
  }

  _updateDay() {
    const live = this._isLive();
    let r = this._rangeEntry();
    // First visit, or a period that includes now and has grown (read again now and then, on a hass update).
    const stale = r && r.vals && !r.loading && this._range().end > Date.now() && Date.now() - r.at > STAT_FRESH_MS;
    if ((!r && this._statKeys().length) || stale) {
      this._loadRange();
      r = this._rangeEntry();
    }
    this._setText('d-text', this._rangeLabel());
    this._el('d-next').disabled = this._poff >= 0;
    this._el('d-prev').disabled = !this._hass || !this._hass.callWS;
    this.shadowRoot.querySelectorAll('.seg [data-p]').forEach((b) => {
      const on = b.dataset.p === this._per;
      if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
    });
    // While a period loads the old numbers stay, faded: no «—» flash, no jump.
    const waiting = !r || (r.loading && !r.vals);
    this._setClass('today', 'loading', !live && waiting);
    const gasEl = this._el('gas-grid');
    if (gasEl) {
      const anyGas = GAS_KEYS.some((k) => this._config[k]);
      if (gasEl.hidden !== !anyGas) gasEl.hidden = !anyGas;
      if (anyGas && !(waiting && !live)) {
        const gerr = r && r.error && !r.vals;
        const fmtG = (key) => {
          const v = gerr || !r || !r.vals ? null : this._dayVal(key);
          return v == null ? NA : `≈${fmtNum(v, v < 10 ? 2 : v < 100 ? 1 : 0)} м³`;
        };
        this._setText('g-heat', fmtG('gas_heating'));
        this._setText('g-dhw', fmtG('gas_dhw'));
        this._setText('g-total', fmtG('gas_total'));
      }
    }
    if (!live && waiting) return;
    const err = !live && r.error && !r.vals;
    const fmtH = (key) => (err ? NA : fmtHours(this._dayVal(key)));
    this._setText('t-heat', fmtH('heating_time_today'));
    this._setText('t-dhw', fmtH('dhw_time_today'));
    this._setText('t-pause', fmtH('pause_time_today'));
    // The number of periods in brackets after the name: «ГВП (8)».
    const label = (name, key) => {
      if (!this._config[key]) return name;
      const n = err ? null : this._dayVal(key);
      return `${name} (${n == null ? NA : Math.round(n)})`;
    };
    this._setText('k-heat', label('Опалення', 'heating_count_today'));
    this._setText('k-dhw', label('ГВП', 'dhw_count_today'));
    this._setText('k-pause', label('Пауза', 'pause_count_today'));
  }

  _showRange(per, off) {
    this._per = per;
    this._poff = Math.min(0, off);
    if (this._statKeys().length) this._loadRange();
    this._updateDay();
  }

  // One statistics request for the period: daily rows of every sensor (HA long-term statistics).
  // - *_today time and count sensors reset at midnight. A day's total = the day row's «state» (the last
  //   value before midnight); a month or year = the sum of its days, plus today's live value.
  // - Gas sensors are running totals: the sum of the day rows' «change».
  // A sensor without rows in the period (statistics not kept yet) shows «—», not a guess: the single
  // «change» of recorder/statistic_during_period gave a number even for days before the gas sensors existed.
  // A finished period does not change and is kept; a failed one is tried again on the next visit.
  async _loadRange() {
    const { start, end } = this._range();
    const id = `${this._per}:${start}`;
    const have = this._ranges[id];
    if ((have && have.loading) || !this._hass || !this._hass.callWS) return;
    if (have && have.vals && (end <= Date.now() || Date.now() - have.at <= STAT_FRESH_MS)) return;
    const keys = this._statKeys();
    if (!keys.length) return;
    const entry = (this._ranges[id] = { ...(have || {}), loading: true });
    const gen = this._gen;
    const now = Date.now();
    const stop = Math.min(end, now);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const hasToday = end > today.getTime();
    const ms = (t) => (typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : Date.parse(t));
    try {
      const res = await this._hass.callWS({
        type: 'recorder/statistics_during_period',
        start_time: new Date(start).toISOString(),
        end_time: new Date(stop).toISOString(),
        statistic_ids: [...new Set(keys.map((k) => this._config[k]))],
        period: 'day',
        types: ['state', 'change'],
      });
      const vals = {};
      for (const k of keys) {
        // Only the days of this period: HA also returns the day that starts at end_time
        // (asked for 08.12, it gave 08.12 and 09.12).
        const rows = ((res && res[this._config[k]]) || []).filter((r) => ms(r.start) >= start && ms(r.start) < end);
        if (GAS_KEYS.includes(k)) {
          const ch = rows.filter((r) => Number.isFinite(r.change));
          vals[k] = ch.length ? Math.max(0, ch.reduce((sum, r) => sum + r.change, 0)) : null;
          continue;
        }
        const past = rows.filter((r) => ms(r.start) < today.getTime() && Number.isFinite(r.state));
        let v = past.length ? past.reduce((sum, r) => sum + r.state, 0) : null;
        if (hasToday) {
          const live = this._num(k);
          if (live != null) v = (v || 0) + live;
        }
        vals[k] = v;
      }
      entry.vals = vals;
      entry.error = false;
    } catch (err) {
      console.warn(`${CARD_TAG}: statistics`, err);
      entry.error = true;
    }
    entry.at = Date.now();
    entry.loading = false;
    if (gen === this._gen && this._built) this._updateDay();
  }

  // ---------- graph ----------

  _graphKeys() {
    const c = this._config;
    if (!this._graphOnly) return null; // the graph lives only in the graph card
    const series = SERIES.filter((s) => c[s.key]);
    if (!series.length) return null;
    return { series, band: !!c.service_code };
  }

  _buildGraph() {
    const g = this._graphKeys();
    if (!this._el('graph')) return; // main card: no graph in it
    this._el('graph').hidden = !g;
    if (!g) return;
    // Our own labels and constant colours only, so innerHTML is safe here.
    this._el('ranges').innerHTML = RANGES.map((h) => `<button data-h="${h}">${h} год</button>`).join('');
    this._el('legend').innerHTML = g.band
      ? BAND.map((b) => `<span><i style="background:${b.color}"></i>${b.label}</span>`).join('')
      : '';
    // The elements are new after every build, so the listeners are too.
    const box = this._el('chartbox');
    if (this._ro) this._ro.disconnect();
    if (window.ResizeObserver) {
      this._ro = new ResizeObserver(() => {
        const w = Math.round(box.clientWidth);
        if (w > 0 && w !== this._cw) {
          this._cw = w;
          this._drawGraph();
        }
      });
      this._ro.observe(box);
    }
    box.addEventListener('pointerdown', (e) => this._pick(e));
    box.addEventListener('pointermove', (e) => this._pick(e));
    // Mouse: leaving the chart shows "now" again. Touch: the picked moment stays until tapped elsewhere.
    box.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'mouse') return;
      this._selT = null;
      this._showPoint();
    });
    this._el('pinfo').addEventListener('click', (e) => {
      // Like the Deye app: a tap on a name hides that line, another tap shows it again.
      const item = e.target.closest('[data-line]');
      if (!item) return;
      const k = item.dataset.line;
      if (this._off.has(k)) this._off.delete(k);
      else this._off.add(k);
      this._drawGraph();
    });
    this._el('expand').addEventListener('click', () => (this._big ? this._bigClose() : openBig(this)));
    this._el('ranges').addEventListener('click', (e) => {
      const b = e.target.closest('[data-h]');
      if (!b) return;
      this._hours = Number(b.dataset.h);
      this._selT = null;
      this._drawGraph();
      if (this._end != null) this._loadPast();
    });
    this._el('nav-prev').addEventListener('click', () => this._nav(-1));
    this._el('nav-next').addEventListener('click', () => this._nav(1));
    // Tap on the date: back to live.
    this._el('nav-label').addEventListener('click', () => {
      if (this._end == null) return;
      this._end = null;
      this._selT = null;
      this._drawGraph();
    });
  }

  // One history request (history/history_during_period, as the HA frontend's fetchDateWS).
  // `status` (text) is loaded too: the readout shows its words at the cursor, the card keeps no code table.
  async _fetchHistory(g, start, end) {
    // `status` is optional on the graph card: only keys set in the YAML are asked for.
    const keys = g.series.map((s) => s.key).concat(g.band ? ['service_code', 'status'] : []).filter((k) => this._config[k]);
    const ids = [...new Set(keys.map((k) => this._config[k]))];
    const res = await this._hass.callWS({
      type: 'history/history_during_period',
      start_time: new Date(start).toISOString(),
      end_time: new Date(end).toISOString(),
      entity_ids: ids,
      minimal_response: true,
      no_attributes: true,
    });
    const hist = {};
    for (const k of keys) {
      // Compressed states: s = state, lu = last_updated in SECONDS, lc = last_changed if different.
      const val = k === 'status' ? (x) => (['unavailable', 'unknown', ''].includes(x) ? null : x) : parseNum;
      hist[k] = (res[this._config[k]] || []).map((x) => [(x.lc || x.lu) * 1000, val(x.s)]);
    }
    return hist;
  }

  // Live: the last 24 h, loaded once; then live states are appended from set hass, and every 30 min
  // it is reloaded.
  async _loadHistory() {
    const g = this._graphKeys();
    if (!g || this._loading || !this._hass.callWS) return;
    this._loading = true;
    const gen = this._gen;
    const end = Date.now();
    try {
      const hist = await this._fetchHistory(g, end - HISTORY_HOURS * 3600 * 1000, end);
      if (gen !== this._gen) return;
      this._hist = hist;
      this._histAt = Date.now();
      this._graphError = false;
    } catch (e) {
      if (gen !== this._gen) return;
      console.warn(`${CARD_TAG}: history`, e);
      this._graphError = true;
      this._histAt = Date.now(); // do not retry on every state change
    } finally {
      if (gen === this._gen) this._loading = false;
    }
    this._drawGraph();
  }

  // A past period, loaded when the user steps back to it. Only the latest request may write.
  async _loadPast() {
    const g = this._graphKeys();
    if (!g || !this._hass.callWS || this._end == null) return;
    const end = this._end;
    const h = this._hours;
    const token = (this._pastToken = (this._pastToken || 0) + 1);
    const gen = this._gen;
    let hist = null;
    let error = false;
    try {
      hist = await this._fetchHistory(g, end - h * 3600 * 1000, end);
    } catch (e) {
      console.warn(`${CARD_TAG}: history`, e);
      error = true;
    }
    if (gen !== this._gen || token !== this._pastToken) return;
    this._past = { end, h, hist, error };
    this._drawGraph();
  }

  // One point per series from hass.states: same keys and conversion as _fetchHistory.
  _stubHist() {
    const g = this._graphKeys();
    if (!g || !this._hass) return {};
    const keys = g.series.map((s) => s.key).concat(g.band ? ['service_code', 'status'] : []).filter((k) => this._config[k]);
    const t = Date.now() - 1;
    const hist = {};
    for (const k of keys) {
      const st = this._st(k);
      hist[k] = st ? [[t, k === 'status' ? this._text('status') : parseNum(st.state)]] : [];
    }
    return hist;
  }

  // What the graph shows now: live data up to now, or a loaded past period. null = still loading.
  _src() {
    // Live view without history yet (loading, or the load failed): a stand-in with the current states,
    // so the card has its full height from the first frame and does not grow when the data arrives.
    if (this._end == null) return this._hist ? { hist: this._hist, t1: Date.now(), live: true } : { hist: this._stubHist(), t1: Date.now(), live: true, stub: true };
    const p = this._past;
    if (p && p.end === this._end && p.h === this._hours) return p.hist ? { hist: p.hist, t1: p.end, live: false } : null;
    return null;
  }

  // Step one period back / forward. From live, the first step goes to the last round period
  // (for 24 h: yesterday 00:00–24:00), like the day switch of deye-flow-card.
  _nav(dir) {
    const H = this._hours * 3600 * 1000;
    const now = Date.now();
    if (dir < 0) {
      if (this._end == null) {
        const midnight = new Date(now);
        midnight.setHours(0, 0, 0, 0);
        this._end = midnight.getTime() + Math.floor((now - midnight.getTime()) / H) * H;
      } else {
        this._end -= H;
      }
    } else {
      if (this._end == null) return;
      this._end += H;
      if (this._end >= now) this._end = null;
    }
    this._selT = null;
    this._past = null;
    this._drawGraph();
    if (this._end != null) this._loadPast();
  }

  // 00:00 at the end of a period reads better as 24:00 of the day it closes.
  _endTxt() {
    const end = new Date(this._end);
    return end.getHours() === 0 && end.getMinutes() === 0 ? '24:00' : hhmm(end);
  }

  _navLabel() {
    if (this._end == null) return `Останні ${this._hours} год`;
    const end = new Date(this._end);
    const start = new Date(this._end - this._hours * 3600 * 1000);
    const day = (d) => `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}`;
    const endTxt = this._endTxt();
    if (this._hours === 24 && start.getHours() === 0 && start.getMinutes() === 0) return day(start);
    return `${day(start)}, ${hhmm(start)}–${endTxt}`;
  }

  _updateGraph() {
    const g = this._graphKeys();
    if (!g) return;
    if (Date.now() - this._histAt > HISTORY_REFETCH_MS) {
      this._loadHistory();
      if (!this._hist && !this._geo) this._drawGraph(); // the stand-in in the first frame
      return;
    }
    if (!this._hist) return;
    // Append live changes, so the right edge follows the card without reloading history.
    for (const k of Object.keys(this._hist)) {
      const st = this._st(k);
      if (!st) continue;
      const t = Date.parse(st.last_changed);
      const pts = this._hist[k];
      const last = pts[pts.length - 1];
      if (Number.isFinite(t) && (!last || t > last[0])) pts.push([t, k === 'status' ? this._text('status') : parseNum(st.state)]);
    }
    if (this._end != null) return; // a past period does not change
    if (Date.now() - this._drawnAt > LIVE_REDRAW_MS) this._drawGraph();
    else if (this._selT == null) this._showPoint(); // "now" values follow the live states
  }

  _drawGraph() {
    const g = this._graphKeys();
    if (!g || !this._built) return;
    this._drawnAt = Date.now();
    const src = this._src();
    const pastErr = this._end != null && this._past && this._past.error && this._past.end === this._end;
    const err = this._end == null ? this._graphError : pastErr;
    const stub = !!(src && src.stub);
    this._setText('graph-msg', err ? 'Історія недоступна' : src && !stub ? '' : 'Завантаження історії…');
    this._setClass('graph', 'stub', stub);
    // Nothing drawn yet: empty space of the same height. Drawn before: keep it faded while loading.
    this._setClass('graph', 'nodata', !src && !this._geo);
    this._setClass('graph', 'loading', !src && !!this._geo);
    for (const b of this._el('ranges').children) this._setClassEl(b, 'on', Number(b.dataset.h) === this._hours);
    this._setText('nav-label', this._navLabel());
    this._el('nav-next').disabled = this._end == null;
    if (!src) return;
    const hist = src.hist;

    const W = this._cw || this._el('chartbox').clientWidth || 400;
    const t1 = src.t1;
    const t0 = t1 - this._hours * 3600 * 1000;
    const pw = W - CH.l - CH.r;
    const GH = chartH(this, CH.h); // taller in the large view
    const ph = GH - CH.t - CH.b;
    const X = (t) => CH.l + ((t - t0) / (t1 - t0)) * pw;
    this._geo = { t0, t1, pw, w: W };
    if (this._selT != null && this._selT < t0) this._selT = null;

    const visible = g.series.filter((s) => !this._off.has(s.key));
    const temps = visible.filter((s) => s.axis === 't');
    const pcts = visible.filter((s) => s.axis === 'p');

    // °C range from the visible lines in the window, in steps of 10 °C, at least 20 °C high.
    // A setpoint of 0 means "no demand", not a temperature: it is not drawn.
    const inWin = (pts) => pts.slice(Math.max(0, idxAt(pts, t0)));
    const cleaned = (s) => {
      const pts = inWin(hist[s.key] || []);
      return s.key === 'flow_setpoint' ? pts.map(([t, v]) => [t, v != null && v <= 0 ? null : v]) : pts;
    };
    let lo = Infinity;
    let hi = -Infinity;
    const data = {};
    for (const s of visible) {
      data[s.key] = cleaned(s);
      if (s.axis !== 't') continue;
      for (const [, v] of data[s.key]) {
        if (v == null) continue;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
    }
    if (!Number.isFinite(lo)) { lo = 20; hi = 80; }
    lo = Math.floor(lo / 10) * 10;
    hi = Math.ceil(hi / 10) * 10;
    if (hi - lo < 20) hi = lo + 20;
    const YT = (v) => CH.t + ((hi - Math.min(Math.max(v, lo), hi)) / (hi - lo)) * ph;
    const YP = (v) => CH.t + ((100 - Math.min(Math.max(v, 0), 100)) / 100) * ph;

    let svg = '';
    // Grid follows the °C axis; the % axis gets its own labels on the right at 0/25/50/75/100.
    const step = hi - lo > 60 ? 20 : 10;
    if (temps.length) {
      for (let v = lo; v <= hi; v += step) {
        const y = YT(v).toFixed(1);
        svg += `<line class="grid" x1="${CH.l}" x2="${W - CH.r}" y1="${y}" y2="${y}"/><text x="${CH.l - 6}" y="${+y + 5}" text-anchor="end">${v}°</text>`;
      }
    }
    if (pcts.length) {
      for (let v = 0; v <= 100; v += 25) {
        const y = YP(v).toFixed(1);
        if (!temps.length) svg += `<line class="grid" x1="${CH.l}" x2="${W - CH.r}" y1="${y}" y2="${y}"/>`;
        svg += `<text x="${W - CH.r + 6}" y="${+y + 5}">${v}%</text>`;
      }
    }

    // Time labels on round times: the smallest step that leaves ~48 px per "HH:MM" on this width.
    const pxPerMin = pw / (this._hours * 60);
    const stepMin = [15, 30, 60, 120, 180, 240, 360].find((m) => m * pxPerMin >= 48) || 360;
    // Start at local midnight and step to the first tick after t0: ticks land on 00:00, 03:00, ...
    // (rounding only the minutes never reaches a 3 h boundary).
    const d = new Date(t0);
    d.setHours(0, 0, 0, 0);
    while (d.getTime() < t0) d.setMinutes(d.getMinutes() + stepMin);
    for (; d.getTime() <= t1; d.setMinutes(d.getMinutes() + stepMin)) {
      const x = X(d.getTime());
      if (x < CH.l + 15 || x > W - CH.r - 15) continue;
      svg += `<line class="grid tick" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${CH.t}" y2="${CH.t + ph}"/>`;
      svg += `<text x="${x.toFixed(1)}" y="${GH - 6}" text-anchor="middle">${hhmm(d)}</text>`;
    }

    const marks = [];
    for (const s of visible) {
      const yf = s.axis === 't' ? YT : YP;
      const width = s.axis === 'p' ? 1.2 : 1.8;
      const dash = s.dash ? ' stroke-dasharray="5 3"' : '';
      svg += `<path d="${linePath(data[s.key], X, yf, CH.l, W - CH.r, (s.gap || 0) * 60000)}" fill="none" stroke="${s.color}" stroke-width="${width}" stroke-linejoin="round"${dash}/>`;
      // Lines are drawn from the data itself (no smoothing), so the dot and the value use the same points.
      marks.push({ sm: data[s.key], raw: data[s.key], y: yf, col: s.color, fmt: s.unit === '%' ? (v) => `${Math.round(v)}%` : (v) => `${fmtNum(v)}°` });
    }
    this._marksData = this._big ? { marks, bottom: CH.t + ph + 4 } : null;

    // Status band: one rect per run of the same code; unknown/unavailable stays as the grey track.
    if (g.band) {
      const by = CH.t + ph + 6;
      svg += `<rect class="track" x="${CH.l}" y="${by}" width="${pw}" height="${BAND_H}" rx="2"/>`;
      const pts = inWin(hist.service_code || []);
      for (let i = 0; i < pts.length; i++) {
        const v = pts[i][1];
        if (v == null) continue;
        let j = i;
        while (j + 1 < pts.length && pts[j + 1][1] === v) j++;
        const xa = Math.max(CH.l, X(pts[i][0]));
        const xb = j + 1 < pts.length ? X(pts[j + 1][0]) : W - CH.r;
        if (xb > xa) svg += `<rect x="${xa.toFixed(1)}" y="${by}" width="${Math.max(xb - xa, 0.6).toFixed(1)}" height="${BAND_H}" fill="${bandOf(Math.round(v)).color}"/>`;
        i = j;
      }
    }
    svg += `<line class="cursor" id="cursor" x1="0" x2="0" y1="${CH.t}" y2="${CH.t + ph + (g.band ? 6 + BAND_H : 0)}" visibility="hidden"/>`;
    // The cursor's time on the time axis, over the tick labels (as on the TECH graph cards).
    const pillW = this._big ? 44 : 38;
    svg += `<g class="mk" id="mk"></g>`;
    svg += `<g class="curtime" id="curtime" visibility="hidden"><rect y="${GH - 18}" width="${pillW}" height="16" rx="4"/><text y="${GH - 6}" text-anchor="middle"></text></g>`;
    const chart = this._el('chart');
    chart.setAttribute('viewBox', `0 0 ${W} ${GH}`);
    chart.innerHTML = svg;
    this._mkHtml = null; // the marks group is new and empty
    this._showPoint();
  }

  // Cursor x → time. Any point of the chart picks; vertical scrolling still works (touch-action).
  _pick(e) {
    if (!this._geo) return;
    const r = this._el('chart').getBoundingClientRect();
    const vx = ((e.clientX - r.left) / r.width) * this._geo.w;
    const f = Math.min(Math.max((vx - CH.l) / this._geo.pw, 0), 1);
    this._selT = this._geo.t0 + f * (this._geo.t1 - this._geo.t0);
    this._showPoint();
  }

  // Values at the picked moment (or now) above the chart, like the power profile of deye-flow-card.
  _showPoint() {
    const g = this._graphKeys();
    const src = this._src();
    if (!g || !src || !this._geo) return;
    const hist = src.hist;
    const sel = src.stub ? null : this._selT; // no cursor on the stand-in
    // Without a cursor: now (live), or the end of the past period on screen.
    const t = sel != null ? sel : src.live ? Date.now() : src.t1 - 1;
    const cursor = this._el('cursor');
    const ct = this._el('curtime');
    if (cursor && ct) {
      if (sel == null) {
        cursor.setAttribute('visibility', 'hidden');
        ct.setAttribute('visibility', 'hidden');
      } else {
        const x = (CH.l + ((sel - this._geo.t0) / (this._geo.t1 - this._geo.t0)) * this._geo.pw).toFixed(1);
        cursor.setAttribute('x1', x);
        cursor.setAttribute('x2', x);
        cursor.setAttribute('visibility', 'visible');
        // The pill stays inside the plot at the edges.
        const half = this._big ? 22 : 19; // wider pill for the larger text of the large view
        const cx = Math.min(Math.max(+x, CH.l + half), this._geo.w - CH.r - half);
        ct.querySelector('rect').setAttribute('x', (cx - half).toFixed(1));
        const txt = ct.querySelector('text');
        txt.setAttribute('x', cx.toFixed(1));
        txt.textContent = hhmm(new Date(sel));
        ct.setAttribute('visibility', 'visible');
      }
    }
    this._setText('ptime', sel != null ? hhmm(new Date(sel)) : src.live ? 'Зараз' : this._endTxt());
    // Values at the cursor on the lines: large view only (on the small card they would only clutter).
    const mk = this._el('mk');
    if (mk) {
      const md = this._marksData;
      const html = sel == null || !md ? '' : marksSvg(md.marks, sel, CH.l + ((sel - this._geo.t0) / (this._geo.t1 - this._geo.t0)) * this._geo.pw, this._geo.w, md.bottom, true);
      if (html !== this._mkHtml) {
        this._mkHtml = html;
        mk.innerHTML = html;
      }
    }
    const fmt = (s, v) => {
      if (v == null) return NA;
      if (s.unit === '%') return `${Math.round(v)}%`;
      return `${fmtNum(v)} ${s.unit}`;
    };
    // Status at the cursor: colour of its band, words from the status sensor's history
    // («Програма оптимізації», «Код 283»); without them the band name and the code.
    let status = '';
    if (g.band) {
      const code = valueAt(hist.service_code, t);
      const text = valueAt(hist.status, t);
      const b = code == null ? null : bandOf(Math.round(code));
      const words = text || (b && `${b.label}${b.code == null ? ` (${Math.round(code)})` : ''}`);
      status = b ? `<i style="background:${b.color}"></i>${esc(words)}` : NA;
    }
    // Dimmed: lines hidden by a tap on their name.
    const off = (k) => (this._off.has(k) ? ' off' : '');
    const html =
      g.series.map((s) => `<div data-line="${s.key}" class="${off(s.key)}"><span><i style="background:${s.color}"></i>${s.label}</span><b>${esc(fmt(s, valueAt(hist[s.key], t)))}</b></div>`).join('');
    // set hass comes often; rewrite the readout only when its text changed.
    const bandEl = this._el('pband');
    if (bandEl) {
      if (bandEl.hidden !== !g.band) bandEl.hidden = !g.band;
      if (status !== this._pbandHtml) {
        this._pbandHtml = status;
        bandEl.innerHTML = status; // built from esc() text and our own colours
      }
    }
    if (html !== this._pinfoHtml) {
      this._pinfoHtml = html;
      this._el('pinfo').innerHTML = html;
    }
  }
}

class GasBoilerGraphCard extends GasBoilerCard {
  get _graphOnly() {
    return true;
  }

  static getStubConfig() {
    return { flow: '' };
  }
}

// ---------- mode log card ----------

// Steps shorter than this are left out of the log: the burner start (283, 284) lasts seconds and
// would push the real modes out of the list.
const LOG_MIN_MS = 60 * 1000;
const stateText = (x) => (['unavailable', 'unknown', ''].includes(x) ? null : x);
const fmtDur = (ms) => {
  const total = Math.round(ms / 60000);
  if (total < 1) return '<1 хв';
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return hh ? `${hh} год ${mm} хв` : `${mm} хв`;
};
const dayLabel = (d) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const day = new Date(d);
  day.setHours(0, 0, 0, 0);
  const diff = Math.round((today - day) / 86400000);
  return diff === 0 ? 'Сьогодні' : diff === 1 ? 'Вчора' : `${pad2(day.getDate())}.${pad2(day.getMonth() + 1)}`;
};

const LOG_STYLES = `
  /* The list fills the card and scrolls: next to other cards in one row it takes their height. */
  .lwrap { display: flex; flex-direction: column; height: 100%; }
  .log { flex: 1 1 0; min-height: 240px; overflow-y: auto; display: flex; flex-direction: column; gap: 1px; margin: 0 -4px; }
  .day { font-size: 0.8rem; font-weight: 600; color: var(--secondary-text-color); padding: 8px 8px 2px; }
  .day:first-child { padding-top: 0; }
  .row { display: grid; grid-template-columns: auto auto 1fr auto; align-items: center; gap: 8px; padding: 5px 8px; font-size: 0.9rem; }
  .row:hover { background: var(--secondary-background-color, rgba(127, 127, 127, 0.12)); }
  .row.now { background: var(--secondary-background-color, rgba(127, 127, 127, 0.12)); font-weight: 600; }
  .row i { width: 8px; height: 8px; border-radius: 2px; }
  .row .txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row .d { font-size: 0.8rem; white-space: nowrap; }
  .msg { padding: 8px; }
  .filters { margin-bottom: 8px; }
  .row.err i { background: var(--error-color, #db4437); border-radius: 50%; }
  .row.err .txt { white-space: normal; overflow-wrap: anywhere; }
  .row.err .d { display: flex; color: var(--error-color, #db4437); --mdc-icon-size: 18px; }
`;

// Read-only log of the boiler: its modes (status sensor history, `hours` back) and its errors
// (error text sensor history, `days` back), newest first, mixed by time, so it is clear in which mode
// an error came. With both sensors set, buttons filter: all / modes / errors. A tap on a line opens
// the sensor's own dialog.
const LOG_FILTERS = [
  { key: 'all', label: 'Усе' },
  { key: 'modes', label: 'Режими' },
  { key: 'errors', label: 'Помилки' },
];

class GasBoilerLogCard extends HTMLElement {
  setConfig(config) {
    if (typeof config.status !== 'string' || !config.status) {
      throw new Error(`${LOG_TAG}: "status" is required (an entity ID, e.g. the gas_boiler_status sensor)`);
    }
    this._config = {
      title: 'Режими котла',
      hours: 24,  // modes
      days: 10,   // errors are rare: the recorder's default 10 days
      max_items: 30,
      ...config,
    };
    const both = !!(this._config.status && this._config.last_error_text);
    const f = this._config.filter;
    this._filter = both && LOG_FILTERS.some((x) => x.key === f) ? f : 'all';
    this._raw = null; // { start, status: [[t, text]], code: [[t, n]], errors: [{ key, text, code, t, approx }] }
    this._at = 0;     // when the last full load started
    this._drawnAt = 0;
    this._loading = false;
    this._error = false;
    this._gen = (this._gen || 0) + 1;
    this._html = '';
    this._built = false;
    if (this._hass) this._render();
  }

  set hass(hass) {
    this._hass = hass;
    if (this._config) this._render();
  }

  getCardSize() {
    return 6;
  }

  getGridOptions() {
    return { columns: 12, rows: 'auto', min_columns: 4 };
  }

  static getStubConfig() {
    return { status: '' };
  }

  _render() {
    if (!this._built) this._build();
    if (Date.now() - this._at > HISTORY_REFETCH_MS) {
      this._load();
      return;
    }
    // Durations tick: redraw at most every 30 s, or at once when something new came in.
    if (this._appendLive() || Date.now() - this._drawnAt > LIVE_REDRAW_MS) this._draw();
  }

  _build() {
    if (!this.shadowRoot) {
      this.attachShadow({ mode: 'open' });
      const open = (el) => {
        if (!el || !el.dataset.entity) return;
        this.dispatchEvent(new CustomEvent('hass-more-info', { detail: { entityId: el.dataset.entity }, bubbles: true, composed: true }));
      };
      this.shadowRoot.addEventListener('click', (e) => {
        const f = e.target.closest('[data-filter]');
        if (f) {
          this._filter = f.dataset.filter;
          this._draw();
          return;
        }
        open(e.target.closest('[data-entity]'));
      });
      this.shadowRoot.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const el = e.target.closest('[data-entity]');
        if (!el) return;
        e.preventDefault();
        open(el);
      });
    }
    const both = !!(this._config.status && this._config.last_error_text);
    // Our own labels only, so innerHTML is safe for the buttons.
    this.shadowRoot.innerHTML = `
      <style>${STYLES}${LOG_STYLES}</style>
      <ha-card>
        <div class="lwrap">
          <div class="title" id="title"></div>
          ${both ? `<div class="ranges filters" id="filters">${LOG_FILTERS.map((x) => `<button data-filter="${x.key}">${x.label}</button>`).join('')}</div>` : ''}
          <div class="log" id="log"><div class="msg muted">Завантаження історії…</div></div>
        </div>
      </ha-card>`;
    this.shadowRoot.getElementById('title').textContent = this._config.title || '';
    this._built = true;
  }

  // history/history_during_period, as the HA frontend's fetchDateWS. Errors with attributes and
  // without the "significant changes only" filter: a repeated error changes only its attributes
  // (HA core history/websocket_api.py: significant_changes_only, minimal_response, no_attributes).
  async _load() {
    if (this._loading || !this._hass.callWS) return;
    this._loading = true;
    this._at = Date.now();
    const gen = this._gen;
    const c = this._config;
    const end = Date.now();
    const iso = (t) => new Date(t).toISOString();
    const mStart = end - Math.max(1, Number(c.hours) || 24) * 3600 * 1000;
    const eStart = end - Math.max(1, Number(c.days) || 10) * 86400 * 1000;
    try {
      const [modes, errs] = await Promise.all([
        c.status
          ? this._hass.callWS({
            type: 'history/history_during_period', start_time: iso(mStart), end_time: iso(end),
            entity_ids: [c.status, c.service_code].filter(Boolean), minimal_response: true, no_attributes: true,
          })
          : null,
        c.last_error_text
          ? this._hass.callWS({
            type: 'history/history_during_period', start_time: iso(eStart), end_time: iso(end),
            entity_ids: [c.last_error_text], significant_changes_only: false, minimal_response: false, no_attributes: false,
          })
          : null,
      ]);
      if (gen !== this._gen) return;
      const conv = (res, id, val) => (res && id ? res[id] || [] : []).map((x) => [(x.lc || x.lu) * 1000, val(x.s)]);
      this._raw = {
        start: mStart,
        status: conv(modes, c.status, stateText),
        code: conv(modes, c.service_code, parseNum),
        errors: [],
      };
      let attrs = {};
      ((errs && errs[c.last_error_text]) || []).forEach((x, i) => {
        if (x.a) attrs = x.a; // compressed states may leave out unchanged attributes
        // last_updated, not last_changed: a repeated error changes only the attributes (raw).
        // The first row is the state at the window start: when it really came is not known.
        this._addError(x.s, attrs, x.lu * 1000, i === 0 && x.lu * 1000 <= eStart + 1000);
      });
      this._error = false;
    } catch (err) {
      if (gen !== this._gen) return;
      console.warn(`${this.localName}: history`, err);
      this._error = true;
    } finally {
      if (gen === this._gen) {
        this._loading = false;
        this._draw();
      }
    }
  }

  // One line per error. An error = code + the uptime minute it started, from `raw` (EMS-ESP
  // "--(2965) @uptime 7000 - 7012 min": the end minute grows while the error lasts, it is the same error;
  // gas-boiler-packages keeps approx_time fixed per error since v0.4.0). Unavailable and «no error known» (code -1)
  // are skipped, so a gateway restart does not repeat the last error. True if the list changed.
  // Time, best first: `seen_time` (the sensor's own record of when HA first saw it), then when the
  // history first shows it (late only if the gateway was offline), then «≈approx_time» for an error
  // already there at the window start.
  _addError(state, a, seen, beforeWindow = false) {
    const text = stateText(state);
    if (text == null || String(a.code) === '-1') return false;
    const m = a.raw != null && String(a.raw).match(/\((\w+)\)\s*@uptime\s*(\d+)/);
    const key = m ? `${m[1]}|${m[2]}` : a.raw != null ? String(a.raw) : `${a.code}|${text}`;
    const seenAttr = a.seen_time ? Date.parse(a.seen_time) : NaN;
    const at = a.approx_time ? Date.parse(a.approx_time) : NaN;
    let t;
    let approx = false;
    if (Number.isFinite(seenAttr)) t = seenAttr;
    else if (!beforeWindow) t = seen;
    else if (Number.isFinite(at)) { t = at; approx = true; }
    else t = seen;
    const list = this._raw.errors;
    const last = list[list.length - 1];
    if (last && last.key === key) {
      // The same error again: keep when it was first seen, unless a better time came (seen_time
      // appears, or a newer estimate for an error that has only an estimate).
      const better = (Number.isFinite(seenAttr) && (last.approx || last.t !== seenAttr)) || (last.approx && approx && t !== last.t);
      if (!better && text === last.text) return false;
      list[list.length - 1] = { ...last, text, code: a.code, ...(better ? { t, approx } : {}) };
      return true;
    }
    list.push({ key, text, code: a.code, t, approx });
    return true;
  }

  // New states from hass between full loads. True if something was added.
  _appendLive() {
    if (!this._raw) return false;
    const c = this._config;
    let added = false;
    const add = (key, pts, val) => {
      const st = c[key] && this._hass.states[c[key]];
      if (!st) return;
      const t = Date.parse(st.last_changed);
      const last = pts[pts.length - 1];
      if (last && t <= last[0]) return;
      pts.push([t, val(st.state)]);
      added = true;
    };
    add('status', this._raw.status, stateText);
    add('service_code', this._raw.code, parseNum);
    const est = c.last_error_text && this._hass.states[c.last_error_text];
    if (est && this._addError(est.state, est.attributes || {}, Date.parse(est.last_updated || est.last_changed))) added = true;
    return added;
  }

  // Runs of the same text; short steps dropped, then neighbours with the same text joined again.
  _modeEntries() {
    let runs = [];
    for (const [t, text] of this._raw.status) {
      const last = runs[runs.length - 1];
      if (last && last.text === text) continue;
      runs.push({ t, text });
    }
    runs = runs.filter((r, i) => i === runs.length - 1 || runs[i + 1].t - r.t >= LOG_MIN_MS);
    const out = [];
    for (const r of runs) {
      const last = out[out.length - 1];
      if (last && last.text === r.text) continue;
      out.push(r);
    }
    const now = Date.now();
    return out.map((r, i) => ({
      kind: 'mode',
      ...r,
      current: i + 1 === out.length,
      dur: (i + 1 < out.length ? out[i + 1].t : now) - r.t,
      // The first state is the one at the window start: it began earlier.
      clipped: i === 0 && r.t <= this._raw.start + 1000,
      // The code may arrive a moment before or after the text: take it a few seconds in.
      code: valueAt(this._raw.code, r.t + 5000),
    }));
  }

  _draw() {
    this._drawnAt = Date.now();
    const filters = this.shadowRoot.getElementById('filters');
    if (filters) for (const b of filters.querySelectorAll('[data-filter]')) this._setActive(b, b.dataset.filter === this._filter);
    let html;
    if (!this._raw) {
      html = `<div class="msg muted">${this._error ? 'Історія недоступна' : 'Завантаження історії…'}</div>`;
    } else {
      const c = this._config;
      const modes = c.status && this._filter !== 'errors' ? this._modeEntries() : [];
      const errors = c.last_error_text && this._filter !== 'modes' ? this._raw.errors.map((e) => ({ kind: 'error', ...e })) : [];
      // Newest first; at the same moment the error above the mode it came in.
      const list = [...modes, ...errors]
        .sort((x, y) => y.t - x.t || (x.kind === 'error' ? -1 : 1))
        .slice(0, Math.max(1, Number(c.max_items) || 30));
      if (!list.length) {
        html = `<div class="msg muted">${this._filter === 'errors' ? 'Помилок за цей час немає' : 'Немає даних за цей час'}</div>`;
      } else {
        let day = '';
        html = '';
        for (const e of list) {
          const d = dayLabel(e.t);
          if (d !== day) {
            html += `<div class="day">${d}</div>`;
            day = d;
          }
          html += e.kind === 'error' ? this._errorRow(e) : this._modeRow(e);
        }
      }
    }
    if (html !== this._html) {
      this._html = html;
      this.shadowRoot.getElementById('log').innerHTML = html;
    }
  }

  _setActive(el, on) {
    if (el.classList.contains('on') !== on) el.classList.toggle('on', on); // same look as the graph ranges
  }

  _modeRow(e) {
    const color = e.text == null ? 'var(--disabled-text-color, #888)' : bandOf(e.code == null ? null : Math.round(e.code)).color;
    const time = `${e.clipped ? '≤ ' : ''}${hhmm(new Date(e.t))}`;
    const dur = e.current ? `триває ${fmtDur(e.dur)}` : fmtDur(e.dur);
    return `<div class="row${e.current ? ' now' : ''}" data-entity="${esc(this._config.status)}" tabindex="0" role="button">` +
      `<span class="num">${time}</span><i style="background:${color}"></i>` +
      `<span class="txt">${esc(e.text == null ? 'Немає даних' : e.text)}</span><span class="d muted num">${dur}</span></div>`;
  }

  _errorRow(e) {
    const code = e.code != null && !e.text.includes(String(e.code)) ? `<b class="num">${esc(e.code)}</b> ` : '';
    return `<div class="row err" data-entity="${esc(this._config.last_error_text)}" tabindex="0" role="button">` +
      `<span class="num">${e.approx ? '≈' : ''}${hhmm(new Date(e.t))}</span><i></i>` +
      `<span class="txt">${code}${esc(e.text)}</span><span class="d"><ha-icon icon="mdi:alert-circle"></ha-icon></span></div>`;
  }
}

if (!customElements.get(CARD_TAG)) {
  customElements.define(CARD_TAG, GasBoilerCard);
}
if (!customElements.get(GRAPH_TAG)) {
  customElements.define(GRAPH_TAG, GasBoilerGraphCard);
}
if (!customElements.get(LOG_TAG)) {
  customElements.define(LOG_TAG, GasBoilerLogCard);
}

window.customCards = window.customCards || [];
window.customCards.push({
  type: CARD_TAG,
  name: 'Gas Boiler Card',
  description: 'Read-only: what the gas boiler heats now (heating or DHW tank), key temperatures, today stats.',
});
window.customCards.push({
  type: GRAPH_TAG,
  name: 'Gas Boiler Graph Card',
  description: 'Read-only: the gas boiler graph (temperatures, burner, pump, status band) as a card of its own.',
});
window.customCards.push({
  type: LOG_TAG,
  name: 'Gas Boiler Log Card',
  description: 'Read-only: the last boiler modes and errors from history, with start time and duration.',
});

console.info(`%c ${CARD_TAG} ${CARD_VERSION} `, 'background:#ff7043;color:#fff;border-radius:3px');
