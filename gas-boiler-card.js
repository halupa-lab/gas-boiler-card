/**
 * gas-boiler-card — what a gas boiler is doing now (heating vs DHW) and its key temperatures.
 *
 * Vanilla Web Component: no build step, no dependencies, read-only (no controls, no service calls).
 * Made for a Bosch Condens 5700i W read through EMS-ESP, but every entity comes from the card YAML.
 */
const CARD_VERSION = '0.1.0';
const CARD_TAG = 'gas-boiler-card';

// Short names for the big line. Codes: Bosch service manual as used by the gas-boiler-packages
// status sensor (200 heating, 201 DHW tank, 203 standby, 204 pause). Other codes show the status text.
const MODES = {
  200: { text: 'Опалення', cls: 'heat', icon: 'mdi:radiator' },
  201: { text: 'Бойлер ГВП', cls: 'dhw', icon: 'mdi:water-boiler' },
  203: { text: 'Очікування', cls: 'idle', icon: 'mdi:sleep' },
  204: { text: 'Пауза', cls: 'pause', icon: 'mdi:pause-circle-outline' },
};

const NA = '—';

// Temperatures from EMS-ESP come as 83 or 23.9: keep one decimal only when there is one.
const fmtNum = (v, digits = 1) => (v == null ? NA : String(Math.round(v * 10 ** digits) / 10 ** digits));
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
  ha-card { display: block; padding: 16px; container-type: inline-size; color: var(--primary-text-color); }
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

  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
  .chip { display: flex; align-items: center; gap: 4px; padding: 4px 8px; border-radius: 8px;
    background: var(--secondary-background-color, rgba(127, 127, 127, 0.12)); font-size: 0.85rem; --mdc-icon-size: 16px; }
  .chip b { font-weight: 600; }
  .chip.warn { color: var(--warning-color, #ffa600); }

  .today { border-top: 1px solid var(--divider-color, #ddd); padding-top: 10px; }
  .today-title { font-size: 0.8rem; margin-bottom: 6px; }
  .today-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
  .stat { padding: 2px 4px; }
  .stat .k { font-size: 0.75rem; }
  .stat .v { font-weight: 700; font-size: 0.95rem; }
  .stat .n { font-size: 0.75rem; }
  .stat .n:empty { display: none; }
`;

class GasBoilerCard extends HTMLElement {
  setConfig(config) {
    if (typeof config.status !== 'string' || !config.status) {
      throw new Error(`${CARD_TAG}: "status" is required (an entity ID, e.g. the gas_boiler_status sensor)`);
    }
    this._config = { title: 'Газовий котел', ...config };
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
    return 7;
  }

  // Sections view: full width by default; at 6 of 12 columns the two blocks stack (container query).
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
            <div class="chip" data-key="heatblock"><ha-icon icon="mdi:thermometer"></ha-icon>Теплообмінник <b class="num" id="heatblock">${NA}</b></div>
            <div class="chip" data-key="pressure"><ha-icon icon="mdi:gauge"></ha-icon>Тиск <b class="num" id="pressure">${NA}</b></div>
            <div class="chip" data-key="dhw_priority"><ha-icon icon="mdi:priority-high"></ha-icon>Пріоритет ГВП <b id="prio">${NA}</b></div>
            <div class="chip" id="err-chip" data-key="last_error"><ha-icon icon="mdi:alert-circle-outline"></ha-icon>Остання помилка <b class="num" id="err">${NA}</b></div>
          </div>

          <div class="today">
            <div class="today-title muted">Сьогодні</div>
            <div class="today-grid">
              <div class="stat" data-key="heating_time_today"><div class="k muted">Опалення</div><div class="v num" id="t-heat">${NA}</div></div>
              <div class="stat" data-key="dhw_time_today"><div class="k muted">ГВП</div><div class="v num" id="t-dhw">${NA}</div><div class="n muted num" id="n-dhw" data-key="dhw_count_today"></div></div>
              <div class="stat" data-key="pause_time_today"><div class="k muted">Пауза</div><div class="v num" id="t-pause">${NA}</div><div class="n muted num" id="n-pause" data-key="pause_count_today"></div></div>
            </div>
          </div>
        </div>
      </ha-card>`;
    // textContent / dataset, not innerHTML: the title and entity IDs come from user YAML.
    this._el('title').textContent = this._config.title || '';
    for (const el of this.shadowRoot.querySelectorAll('[data-key]')) {
      const id = this._config[el.dataset.key];
      if (!id) continue;
      el.dataset.entity = id;
      el.tabIndex = 0;
      el.setAttribute('role', 'button');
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
    const prio = this._bool('dhw_priority');
    this._setText('prio', prio == null ? NA : prio ? 'увімк.' : 'вимк.');
    // EMS-ESP: "--(2972) @uptime 1084183 - 1084183 min"; the number in brackets is the code,
    // the full text (with when it happened) is in the entity's dialog.
    const err = this._text('last_error');
    const m = err && err.match(/\((\w+)\)/);
    this._setText('err', err == null ? NA : m ? m[1] : err);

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
}

if (!customElements.get(CARD_TAG)) {
  customElements.define(CARD_TAG, GasBoilerCard);
}

window.customCards = window.customCards || [];
window.customCards.push({
  type: CARD_TAG,
  name: 'Gas Boiler Card',
  description: 'Read-only: what the gas boiler heats now (heating or DHW tank), key temperatures, today stats.',
});

console.info(`%c ${CARD_TAG} ${CARD_VERSION} `, 'background:#ff7043;color:#fff;border-radius:3px');
