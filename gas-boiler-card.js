/**
 * gas-boiler-card — what a gas boiler is doing now (heating vs DHW) and its key temperatures.
 *
 * Vanilla Web Component: no build step, no dependencies, read-only (no controls, no service calls).
 * Made for a Bosch Condens 5700i W read through EMS-ESP, but every entity comes from the card YAML.
 */
const CARD_VERSION = '0.4.0';
const CARD_TAG = 'gas-boiler-card';
const GRAPH_TAG = 'gas-boiler-graph-card'; // the same graph as a card of its own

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
const HISTORY_REFETCH_MS = 30 * 60 * 1000; // full reload: trims the window and fixes missed updates
const LIVE_REDRAW_MS = 30 * 1000;          // set hass comes several times a second in a busy house

// Chart geometry in CSS pixels: the viewBox width follows the real chart width (ResizeObserver),
// so text and lines keep their size on a phone instead of shrinking with the card.
// Below the plot: the status band, then the time labels.
const CH = { h: 220, l: 30, r: 34, t: 8, b: 38 };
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
  return hh ? `${hh} год ${mm} хв` : `${mm} хв`;
};

const STYLES = `
  /* container-type: the two blocks stack by the CARD width (phone, narrow section), not the screen. */
  /* Fill the grid cell: in a sections view the main card and the graph card in one row get the same height. */
  :host { display: block; height: 100%; }
  ha-card { display: block; height: 100%; box-sizing: border-box; padding: 16px; container-type: inline-size; color: var(--primary-text-color); }
  .title { font-size: 1.15rem; font-weight: 600; margin-bottom: 12px; }
  .title:empty { display: none; }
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
  .mode-main { font-size: 1.5rem; font-weight: 700; line-height: 1.2; color: var(--c); }
  .mode-sub { font-size: 0.85rem; overflow-wrap: anywhere; }
  .mode-sub:empty { display: none; }
  .flame { flex: none; display: flex; flex-direction: column; align-items: center; padding: 4px 6px; --mdc-icon-size: 28px; }
  .flame ha-icon { color: var(--disabled-text-color, #888); }
  .flame.on ha-icon { color: #ff5722; }
  .flame .pct { font-weight: 700; font-size: 1rem; }

  .blocks { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 12px; }
  @container (max-width: 360px) { .blocks { grid-template-columns: 1fr; } }
  .block { border: 1px solid var(--divider-color, #ddd); border-radius: 12px; padding: 10px 12px; }
  .block.active { border-color: var(--c); box-shadow: inset 0 0 0 1px var(--c); }
  .block.heat { --c: #ff7043; }
  .block.dhw { --c: #4aa8ff; }
  .block-head { display: flex; align-items: center; gap: 6px; font-size: 0.85rem; font-weight: 600; color: var(--c); --mdc-icon-size: 18px; }
  .big { font-size: 1.8rem; font-weight: 700; line-height: 1.2; margin: 4px 0 2px; padding: 0 2px; display: inline-block; }
  .line { font-size: 0.85rem; padding: 1px 2px; display: inline-block; }
  .lines { display: flex; flex-direction: column; align-items: flex-start; }

  /* Two equal columns, label left and value right; one column on a narrow card (same breakpoint
     as the heating / DHW blocks). The last error takes a whole row: its text can be long. */
  .chips { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-bottom: 12px; }
  @container (max-width: 360px) { .chips { grid-template-columns: 1fr; } }
  .chip { display: flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 8px; min-width: 0;
    background: var(--secondary-background-color, rgba(127, 127, 127, 0.12)); font-size: 0.85rem; --mdc-icon-size: 16px; }
  .chip .lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chip b { font-weight: 600; white-space: nowrap; }
  .chip[hidden] { display: none; }
  /* The error text is long: always on its own line, left-aligned under the label. */
  .chip.err { grid-column: 1 / -1; display: grid; grid-template-columns: auto 1fr; gap: 2px 6px; }
  .chip.err b { grid-column: 2; white-space: normal; overflow-wrap: anywhere; }

  /* Three tiles like the chips, each marked with its mode colour (same colours as the graph band). */
  .today-title { display: flex; align-items: center; gap: 6px; font-size: 0.85rem; font-weight: 600; margin-bottom: 6px; --mdc-icon-size: 18px; }
  .today-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
  @container (max-width: 280px) { .today-grid { grid-template-columns: 1fr; } }
  .stat { --c: var(--secondary-text-color); min-width: 0; padding: 8px 10px; border-radius: 8px;
    background: var(--secondary-background-color, rgba(127, 127, 127, 0.12)); }
  .stat.heat { --c: #ff7043; }
  .stat.dhw { --c: #4aa8ff; }
  .stat.pause { --c: #f5b400; }
  .stat .k { display: flex; align-items: center; gap: 6px; font-size: 0.8rem; color: var(--secondary-text-color); }
  .stat .k::before { content: ''; flex: none; width: 8px; height: 8px; border-radius: 2px; background: var(--c); }
  .stat .v { font-weight: 700; font-size: 1.05rem; margin-top: 2px; }
  .stat .n { font-size: 0.75rem; }
  .stat .n:empty { display: none; }

  .pinfo { display: grid; grid-template-columns: 1fr 1fr; gap: 3px 16px; font-size: 0.85rem; color: var(--secondary-text-color); margin-bottom: 6px; }
  @container (max-width: 300px) { .pinfo { grid-template-columns: 1fr; } }
  .pinfo .ptime { grid-column: 1 / -1; color: var(--primary-color); font-weight: 600; }
  .pinfo div { display: flex; justify-content: space-between; gap: 8px; }
  .pinfo [data-line] { cursor: pointer; border-radius: 6px; padding: 1px 4px; margin: 0 -4px; }
  .pinfo [data-line]:hover { background: var(--secondary-background-color, rgba(127, 127, 127, 0.15)); }
  .pinfo .off { opacity: 0.35; }
  .pinfo .off span { text-decoration: line-through; }
  .pinfo i, .legend i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
  .pinfo b { color: var(--primary-text-color); font-variant-numeric: tabular-nums; }
  .phint { font-size: 0.75rem; margin-bottom: 4px; }
  /* touch-action: a finger moving sideways picks a moment, moving up/down still scrolls the dashboard. */
  svg.chart { width: 100%; height: auto; display: block; touch-action: pan-y; user-select: none; -webkit-user-select: none; }
  svg.chart text { fill: var(--secondary-text-color); font-size: 11px; font-family: inherit; }
  svg.chart .grid { stroke: var(--divider-color, #ddd); stroke-width: 1; }
  svg.chart .tick { stroke-dasharray: 2 4; }
  svg.chart .track { fill: var(--divider-color, #ddd); }
  svg.chart .cursor { stroke: var(--primary-color); stroke-width: 1.5; stroke-dasharray: 5 4; }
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
  .graph.nodata .pinfo, .graph.nodata .phint { visibility: hidden; }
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
  }

  // Masonry view: units of 50 px, used only to balance columns.
  getCardSize() {
    return this._graphOnly ? 8 : 7;
  }

  // Sections view: half width each, so the two cards sit side by side; at 6 of 12 columns the two
  // blocks of the main card stack (container query).
  getGridOptions() {
    return { columns: 6, rows: 'auto', min_columns: 6 };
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

  // Last error. Preferred: the text sensor of gas-boiler-packages (state = Ukrainian text from the
  // Bosch table, attributes `code`, `approx_time`), so the card keeps no code table of its own.
  // Fallback: the code in brackets of EMS-ESP's "--(2972) @uptime 1084183 - 1084183 min".
  _errorText() {
    const textSt = this._st('last_error_text');
    if (textSt && !['unavailable', 'unknown', ''].includes(textSt.state)) {
      const a = textSt.attributes;
      const code = a.code != null && !String(textSt.state).includes(String(a.code)) ? `${a.code} — ` : '';
      // approx_time is estimated from the boiler's uptime: it can only be late, so "≈".
      const d = a.approx_time ? new Date(a.approx_time) : null;
      const when = d && Number.isFinite(d.getTime()) ? ` (≈${pad2(d.getDate())}.${pad2(d.getMonth() + 1)} ${hhmm(d)})` : '';
      return `${code}${textSt.state}${when}`;
    }
    const err = this._text('last_error');
    const m = err && err.match(/\((\w+)\)/);
    return err == null ? NA : m ? m[1] : err;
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
      <ha-card id="card">
        <div class="title" id="title"></div>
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
                <span class="line muted num" id="flow-set" data-key="flow_setpoint">задано ${NA}</span>
                <span class="line muted" id="heat-active" data-key="heating_active">активне: ${NA}</span>
              </div>
            </div>
            <div class="block dhw" id="blk-dhw">
              <div class="block-head"><ha-icon icon="mdi:water-boiler"></ha-icon>Бойлер ГВП</div>
              <div class="big num" id="dhw" data-key="dhw_temp">${NA}</div>
              <div class="lines">
                <span class="line muted num" id="dhw-set" data-key="dhw_setpoint">задано ${NA}</span>
                <span class="line muted" id="dhw-charging" data-key="dhw_charging">нагрів: ${NA}</span>
              </div>
            </div>
          </div>

          <div class="chips">
            <div class="chip" data-key="heatblock"><ha-icon icon="mdi:thermometer"></ha-icon><span class="lbl">Теплообмінник</span><b class="num" id="heatblock">${NA}</b></div>
            <div class="chip" data-key="pressure"><ha-icon icon="mdi:gauge"></ha-icon><span class="lbl">Тиск</span><b class="num" id="pressure">${NA}</b></div>
            <div class="chip" data-key="pump_modulation" data-optional><ha-icon icon="mdi:pump"></ha-icon><span class="lbl">Насос</span><b class="num" id="pump">${NA}</b></div>
            <div class="chip" data-key="pc0_flow" data-optional><ha-icon icon="mdi:waves-arrow-right"></ha-icon><span class="lbl">Потік PC0</span><b class="num" id="pc0">${NA}</b></div>
            <div class="chip err" id="err-chip" data-key="${this._config.last_error_text ? 'last_error_text' : 'last_error'}"><ha-icon icon="mdi:alert-circle-outline"></ha-icon><span class="lbl">Остання помилка</span><b class="num" id="err">${NA}</b></div>
          </div>

          <div class="today">
            <div class="today-title muted"><ha-icon icon="mdi:calendar-today"></ha-icon>Сьогодні</div>
            <div class="today-grid">
              <div class="stat heat" data-key="heating_time_today"><div class="k">Опалення</div><div class="v num" id="t-heat">${NA}</div></div>
              <div class="stat dhw" data-key="dhw_time_today"><div class="k">ГВП</div><div class="v num" id="t-dhw">${NA}</div><div class="n muted num" id="n-dhw" data-key="dhw_count_today"></div></div>
              <div class="stat pause" data-key="pause_time_today"><div class="k">Пауза</div><div class="v num" id="t-pause">${NA}</div><div class="n muted num" id="n-pause" data-key="pause_count_today"></div></div>
            </div>
          </div>
          `}
          ${this._graphOnly ? `
          <div class="graph nodata" id="graph" hidden>
            <div class="pinfo" id="pinfo"></div>
            <div class="phint muted" id="phint"></div>
            <div id="chartbox"><svg class="chart" id="chart"></svg><div class="graph-msg muted" id="graph-msg">Завантаження історії…</div></div>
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
    // Second line: the full status text (e.g. why it pauses) when it says more than the short name,
    // and the 3-way valve position, which shows where the hot water really goes.
    const sub = [];
    if (statusText && statusText !== mode.text) sub.push(statusText);
    if (code != null && !MODES[code] && !statusText) sub.push(`код ${code}`);
    if (valve != null) sub.push(valve ? 'клапан на бойлер' : 'клапан на опалення');
    this._setText('mode-sub', sub.join(' · '));

    this._setClass('flame', 'on', flame === true);
    this._setIcon('flame-icon', flame ? 'mdi:fire' : 'mdi:fire-off');
    const pow = this._num('burner_power');
    this._setText('burner', pow == null ? NA : `${Math.round(pow)}%`);

    // ----- blocks -----
    this._setText('flow', fmtUnit(this._num('flow'), '°C'));
    this._setText('flow-set', `задано ${fmtUnit(this._num('flow_setpoint'), '°C')}`);
    const ha = this._bool('heating_active');
    this._setText('heat-active', `активне: ${ha == null ? NA : ha ? 'так' : 'ні'}`);
    this._setText('dhw', fmtUnit(this._num('dhw_temp'), '°C'));
    this._setText('dhw-set', `задано ${fmtUnit(this._num('dhw_setpoint'), '°C')}`);
    const ch = this._bool('dhw_charging');
    this._setText('dhw-charging', `нагрів: ${ch == null ? NA : ch ? 'так' : 'ні'}`);
    // Highlight the block that gets the heat now: by code first, the valve as a fallback.
    const toDhw = code === 201 || (code == null && valve === true && flame === true);
    const toHeat = code === 200 || (code == null && valve === false && flame === true);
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
    // EMS-ESP: "--(2972) @uptime 1084183 - 1084183 min"; the number in brackets is the code,
    // the full text (with when it happened) is in the entity's dialog.
    this._setText('err', this._errorText());

    // ----- today -----
    this._setText('t-heat', fmtHours(this._num('heating_time_today')));
    this._setText('t-dhw', fmtHours(this._num('dhw_time_today')));
    this._setText('t-pause', fmtHours(this._num('pause_time_today')));
    const count = (key) => {
      if (!this._config[key]) return '';
      const n = this._num(key);
      return `разів: ${n == null ? NA : Math.round(n)}`;
    };
    this._setText('n-dhw', count('dhw_count_today'));
    this._setText('n-pause', count('pause_count_today'));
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

  // What the graph shows now: live data up to now, or a loaded past period. null = still loading.
  _src() {
    if (this._end == null) return this._hist ? { hist: this._hist, t1: Date.now(), live: true } : null;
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
    this._setText('graph-msg', err ? 'Історія недоступна' : src ? '' : 'Завантаження історії…');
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
    const ph = CH.h - CH.t - CH.b;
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
      svg += `<text x="${x.toFixed(1)}" y="${CH.h - 6}" text-anchor="middle">${hhmm(d)}</text>`;
    }

    for (const s of visible) {
      const yf = s.axis === 't' ? YT : YP;
      const width = s.axis === 'p' ? 1.2 : 1.8;
      const dash = s.dash ? ' stroke-dasharray="5 3"' : '';
      svg += `<path d="${linePath(data[s.key], X, yf, CH.l, W - CH.r, (s.gap || 0) * 60000)}" fill="none" stroke="${s.color}" stroke-width="${width}" stroke-linejoin="round"${dash}/>`;
    }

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
    const chart = this._el('chart');
    chart.setAttribute('viewBox', `0 0 ${W} ${CH.h}`);
    chart.innerHTML = svg;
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
    const sel = this._selT;
    // Without a cursor: now (live), or the end of the past period on screen.
    const t = sel != null ? sel : src.live ? Date.now() : src.t1 - 1;
    const cursor = this._el('cursor');
    if (cursor) {
      if (sel == null) cursor.setAttribute('visibility', 'hidden');
      else {
        const x = (CH.l + ((sel - this._geo.t0) / (this._geo.t1 - this._geo.t0)) * this._geo.pw).toFixed(1);
        cursor.setAttribute('x1', x);
        cursor.setAttribute('x2', x);
        cursor.setAttribute('visibility', 'visible');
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
      status = b ? ` · <i style="background:${b.color}"></i>${esc(words)}` : ` · ${NA}`;
    }
    // Dimmed: lines hidden by a tap on their name.
    const off = (k) => (this._off.has(k) ? ' off' : '');
    const html =
      `<span class="ptime">${sel != null ? hhmm(new Date(sel)) : src.live ? 'Зараз' : this._endTxt()}${status}</span>` +
      g.series.map((s) => `<div data-line="${s.key}" class="${off(s.key)}"><span><i style="background:${s.color}"></i>${s.label}</span><b>${esc(fmt(s, valueAt(hist[s.key], t)))}</b></div>`).join('');
    // set hass comes often; rewrite the readout only when its text changed.
    if (html !== this._pinfoHtml) {
      this._pinfoHtml = html;
      this._el('pinfo').innerHTML = html;
    }
    this._setText('phint', 'Натисни на назву, щоб сховати або показати лінію.');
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

if (!customElements.get(CARD_TAG)) {
  customElements.define(CARD_TAG, GasBoilerCard);
}
if (!customElements.get(GRAPH_TAG)) {
  customElements.define(GRAPH_TAG, GasBoilerGraphCard);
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

console.info(`%c ${CARD_TAG} ${CARD_VERSION} `, 'background:#ff7043;color:#fff;border-radius:3px');
