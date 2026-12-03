# Gas Boiler Card

Home Assistant card for a gas boiler: at a glance, what the boiler heats right now (space heating or the DHW tank), the key temperatures and today's time per mode.

Made for a Bosch Condens 5700i W read through [EMS-ESP](https://github.com/emsesp/EMS-ESP32), but every entity comes from the card YAML.

One JavaScript file, no build step, no dependencies. **Read-only:** the card never calls services and never shows controls. Clicking an item opens the standard Home Assistant dialog of its entity (history), nothing else. Boiler `number` entities (flow setpoint) are only displayed as values.

## What it shows

- Big line: «Опалення» / «Бойлер ГВП» / «Пауза» / «Очікування», or the status text for other codes; below it the full status text and the 3-way valve position.
- Flame icon (on / off) and burner power, %.
- Two blocks side by side (stacked when the card is narrow, e.g. on a phone): heating flow °C vs setpoint, DHW tank °C vs setpoint. The block that gets the heat now is highlighted.
- Heat block °C, system pressure, pump modulation %, PC0 flow (unit as Home Assistant reports it) in two columns (one on a narrow card), and the last error.
- «Немає зв'язку з котлом» when the link sensor is off or unavailable; the values below are faded (they are the last ones received).
- Today: time in heating (200), DHW (201) and pause (204), and the number of DHW and pause periods.
- Graph for the last 1 / 3 / 6 / 12 / 24 hours (buttons under it): flow, flow setpoint (dashed; 0 = no demand is left out), heat block and DHW tank on the °C axis, burner power and pump modulation on the % axis, and a coloured status band: heating (200), DHW (201), pause (204), optimisation program (202), standby (203), other. Gaps mean no data. The PC0 flow (l/h) is drawn only alone, with its own axis: tap its name.
- ‹ › under the graph step back and forward in time: with 24 h by calendar days (02.12, 01.12, …), with shorter ranges by round periods (e.g. 12:00–18:00). Tap the date to return to the live view. Past periods are loaded from the recorder when you open them; how far back depends on the recorder's `purge_keep_days` (10 days by default).
- Move the mouse or a finger over the graph: the values at that moment and the status in words (from the `status` sensor's history, e.g. «Програма оптимізації», «Код 283») are shown above it; without a cursor they show «Зараз». Tap a name to show only that line, tap it again for all lines.
- `unavailable` / `unknown` / missing values are shown as «—», never as 0.
- Light and dark theme follow the Home Assistant theme.

## Install (HACS)

1. HACS → ⋮ → Custom repositories → paste this repository URL, category **Dashboard** → Add.
2. Open **Gas Boiler Card** in HACS → Download.
3. Reload the browser page.

HACS adds the dashboard resource automatically. Updates come as new releases in HACS.

## Add to a dashboard

Edit dashboard → Add card → search "Gas Boiler Card", or add a Manual card with YAML. Full example with EMS-ESP entity IDs: [examples/bosch-ems-esp.yaml](examples/bosch-ems-esp.yaml).

| Key | Required | Meaning |
|---|---|---|
| `status` | yes | Status sensor with a text state and a numeric `code` attribute (service code; `-1` = none), e.g. `sensor.gas_boiler_status` from gas-boiler-packages |
| `service_code` | no | Service code number sensor; used when the status sensor has no `code` |
| `link` | no | Binary sensor, `on` = gateway talks to the boiler |
| `flame` | no | Binary sensor, `on` = flame |
| `burner_power` | no | Burner power, % |
| `heating_active` | no | Binary sensor, heating active |
| `flow` / `flow_setpoint` | no | Flow temperature and its setpoint, °C (a `number` entity is fine, it is only read) |
| `heatblock` | no | Heat block temperature, °C |
| `pump_modulation` | no | Heating pump modulation, % |
| `pc0_flow` | no | Flow rate sensor (EMS-ESP `pc0flow`); shown with the unit from Home Assistant |
| `pressure` | no | System pressure, bar |
| `dhw_temp` / `dhw_setpoint` | no | DHW tank temperature and setpoint, °C |
| `dhw_charging` | no | Binary sensor, tank is being charged |
| `dhw_3wayvalve` | no | Binary sensor, `on` = 3-way valve on DHW |
| `last_error` | no | Last error; for EMS-ESP text like `--(2972) @uptime …` the code in brackets is shown |
| `last_error_text` | no | Sensor with the error as text (state) and attributes `code` and `approx_time`, e.g. `sensor.gas_boiler_last_error` from gas-boiler-packages. When it has a value, the card shows «code — text (≈ time)» instead of the bare code |
| `heating_time_today` / `dhw_time_today` / `pause_time_today` | no | Hours today (e.g. `history_stats`) |
| `dhw_count_today` / `pause_count_today` | no | Number of periods today |
| `graph_hours` | no | Range shown first: `1`, `3`, `6`, `12` or `24` hours. Default `6`; `0` hides the graph. The graph uses `flow`, `flow_setpoint`, `heatblock`, `dhw_temp`, `burner_power`, `pump_modulation` (those that are set), `pc0_flow` in the readout, and `service_code` for the status band |
| `title` | no | Card title; `''` hides it. Default «Газовий котел» |

Codes used for the big line: 200 heating, 201 DHW tank, 203 standby, 204 pause (Bosch service codes). Any other code shows the status sensor's text.

The graph reads the last 24 hours from the Home Assistant recorder (`history/history_during_period`, the same call the history panel uses) once when the card opens, adds new states live and reloads every 30 minutes. It only reads; nothing is written.

## Troubleshooting

- **Card not found after install or update**: reload the browser page (in the companion app, close and reopen it).
- **Graph says «Історія недоступна»**: the recorder did not answer; the browser console has the error. The rest of the card works without it.
- **Which version is loaded**: the browser console shows `gas-boiler-card X.Y.Z` when the card loads.

## Development

`dev/preview.html` shows the card with stub data (scenarios, light / dark, widths 320 / 450 / 600). Open it via a local web server from the repository root, or directly as a file.

## License

MIT
