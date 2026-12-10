# Gas Boiler Card

Three Home Assistant cards for a gas boiler, in one file:

- **Gas Boiler Card** (`custom:gas-boiler-card`): at a glance, what the boiler heats right now (space heating or the DHW tank), the key temperatures and today's time per mode.
- **Gas Boiler Graph Card** (`custom:gas-boiler-graph-card`): the graph of the last hours, e.g. to the right of the main card.
- **Gas Boiler Log Card** (`custom:gas-boiler-log-card`): the last modes and when each one started, with the errors in the same list.

Made for a Bosch Condens 5700i W read through [EMS-ESP](https://github.com/emsesp/EMS-ESP32), but every entity comes from the card YAML.

One JavaScript file, no build step, no dependencies. **Read-only:** the cards never call services and never shows controls. Clicking an item opens the standard Home Assistant dialog of its entity (history), nothing else. Boiler `number` entities (flow setpoint) are only displayed as values.

## What the main card shows

- Big line: «Опалення» / «Бойлер ГВП» / «Пауза» / «Очікування», or the status text for other codes; below it the full status text when it says more (e.g. why it pauses), and the 3-way valve only when it does not match the mode. Nothing else repeats what the highlighted block already shows.
- Flame icon (on / off) and burner power, %.
- Two blocks side by side (stacked only on a very narrow card, below ~330 px): heating flow °C vs setpoint, DHW tank °C vs setpoint. The block that gets the heat now is highlighted: by the boiler's own flags `heating_active` / `dhw_charging` when they are set (they switch on already at burner ignition), otherwise by the status code 200 / 201. While the boiler heats the DHW tank, its hot water (often ~80 °C) and flow setpoint go to the tank, not to the radiators, so the heating block says «не гріє» instead (that temperature is still on the heat block line). With `heating_setpoint` «задано» is your heating setting (the «Система опал.» value on the boiler); a second line «зараз гріє до …» shows the boiler's own target of the moment, only while heating and only when it differs. Without it «задано» is the boiler's target (`flow_setpoint`). The card keeps the same height in every mode: the block lines have their space reserved, and a long status text (other codes) is shown smaller on up to two lines (beyond that it ends with «…») (the full text is in the status dialog and the log card).
- Heat block °C, system pressure, pump modulation %, PC0 flow (unit as Home Assistant reports it) in two columns (on a narrow card a long name ends with «…»; one column below ~330 px). Errors are in the log card.
- «Немає зв'язку з котлом» when the link sensor is off or unavailable; the values below are faded (they are the last ones received).
- Time per day in heating (200), DHW (201) and pause (204), and the number of heating (optional key `heating_count_today`), DHW and pause periods, in brackets after the name: «ГВП (8)». День / Міс. / Рік and ‹ › pick the period; tap the date to return to today. Today shows the live sensors; any other day, month or year comes from the daily rows of HA long-term statistics: a day = the `*_today` sensor's last value before midnight, a month or year = the sum of its days (plus today live). These sensors need a `state_class` (gas-boiler-packages sets `total_increasing`). Periods before the sensors had statistics show «—». The switcher sits at the bottom of the card, as in the other cards.
- Gas for the same period (optional keys `gas_heating`, `gas_dhw`, `gas_total`, from gas-boiler-packages v0.6.0+): three tiles «Газ опалення», «Газ ГВП», «Газ усього» in «≈ м³». These sensors are running totals estimated from the burner, not a gas meter, so every period (today too) is the sum of their daily «change» in HA statistics (today may lag up to an hour); without the keys the row is hidden.
- `unavailable` / `unknown` / missing values are shown as «—», never as 0.
- Light and dark theme follow the Home Assistant theme.

## What the graph card shows

- Graph for the last 1 / 3 / 6 / 12 / 24 hours (buttons under it): flow, flow setpoint (dashed; 0 = no demand is left out), heat block and DHW tank on the °C axis, burner power and pump modulation on the % axis, and a coloured status band: heating (200), DHW (201), pause (204), optimisation program (202), standby (203), other. Gaps mean no data. The PC0 flow is not on the graph, only in the main card.
- ‹ › under the graph step back and forward in time: with 24 h by calendar days (02.12, 01.12, …), with shorter ranges by round periods (e.g. 12:00–18:00). Tap the date to return to the live view. Past periods are loaded from the recorder when you open them; how far back depends on the recorder's `purge_keep_days` (10 days by default).
- Move the mouse or a finger over the graph: the values at that moment are shown above it, and the status in words (from the `status` sensor's history, e.g. «Програма оптимізації», «Код 283») right under the status band it belongs to; the time is right after the title («Зараз» without a cursor, or the end of a past period) and in a small pill on the time axis. Tap a name to hide that line (it is greyed out and struck through), tap it again to show it, so any pair of lines can be compared.
- ⛶ at the right of the title row opens the graph large over the dashboard (the whole window, clear of the iPhone notch / Dynamic Island; on a phone on its side the chart and values fill the screen and the buttons below scroll; on a phone held upright the chart is at most 0.8 of its width tall; title, values and buttons larger in a centred column, the chart full width; under the cursor each visible line gets a dot and its value right on the chart), with the same range, period and hidden lines; close it with ✕, Esc or a tap outside.

## What the log cards show

- **Modes:** from the `status` sensor history (last 24 hours by default), newest first: start time, a colour mark (same colours as the graph band, from `service_code`), the status text and how long it lasted; the current one says «триває …». Steps shorter than a minute (burner start 283 / 284) are left out. «≤» on the first one: it started before the period shown.
- **Errors** (with `last_error_text`, e.g. `sensor.gas_boiler_last_error` from gas-boiler-packages; last 10 days by default): a red line with time, code and text, between the modes at the moment it came, so it is clear in which mode it happened. Time: when the history first shows it (late only if the gateway was offline then), or «≈» with `approx_time` for an error that was already there at the start of the period. A `seen_time` attribute (ISO time), if the sensor has one, is used first. The same error is one line while it lasts (code + start minute from `raw`); a gateway restart does not repeat it; «no error known» (code `-1`) is not shown.
- With both sensors set, buttons under the title filter the list: «Усе» (default), «Режими», «Помилки». Modes reach back `hours`, errors `days`, so with «Усе» older errors come after the last day of modes.
- Day headers: «Сьогодні», «Вчора», dates. The list fills the card and scrolls; next to other cards in one row it takes the row's height. Tap a line to open the sensor's history dialog.

## Install (HACS)

1. HACS → ⋮ → Custom repositories → paste this repository URL, category **Dashboard** → Add.
2. Open **Gas Boiler Card** in HACS → Download.
3. Reload the browser page.

HACS adds the dashboard resource automatically; it holds both cards. Updates come as new releases in HACS.

## Add to a dashboard

Edit dashboard → Add card → search "Gas Boiler Card", or add a Manual card with YAML. Full example with EMS-ESP entity IDs: [examples/bosch-ems-esp.yaml](examples/bosch-ems-esp.yaml).

Graph card: search "Gas Boiler Graph Card", or a Manual card; example: [examples/bosch-ems-esp-graph.yaml](examples/bosch-ems-esp-graph.yaml). In a sections view each card takes its whole section by default. To put them side by side with the same height, use one wider section (`column_span: 2`) and give both cards `grid_options: columns: 12` (half of it), e.g.:

```yaml
- type: grid
  column_span: 2
  cards:
    - type: custom:gas-boiler-card
      grid_options:
        columns: 12
      status: sensor.gas_boiler_status
      # ...
    - type: custom:gas-boiler-graph-card
      grid_options:
        columns: 12
      flow: sensor.boiler_curflowtemp
      # ...
```

### Main card keys

| Key | Required | Meaning |
|---|---|---|
| `status` | yes | Status sensor with a text state and a numeric `code` attribute (service code; `-1` = none), e.g. `sensor.gas_boiler_status` from gas-boiler-packages |
| `service_code` | no | Service code number sensor; used when the status sensor has no `code` |
| `link` | no | Binary sensor, `on` = gateway talks to the boiler |
| `flame` | no | Binary sensor, `on` = flame |
| `burner_power` | no | Burner power, % |
| `heating_active` | no | Binary sensor, `on` = the boiler heats the heating circuit now; highlights the heating block |
| `flow` / `flow_setpoint` | no | Flow temperature and its setpoint, °C (a `number` entity is fine, it is only read) |
| `heating_setpoint` | no | Your heating flow temperature setting, °C (EMS-ESP `number.boiler_heatingtemp`, the «Система опал.» value on the boiler), shown as «задано»; only read |
| `heatblock` | no | Heat block temperature, °C |
| `pump_modulation` | no | Heating pump modulation, % |
| `pc0_flow` | no | Flow rate sensor (EMS-ESP `pc0flow`); shown with the unit from Home Assistant |
| `pressure` | no | System pressure, bar |
| `dhw_temp` / `dhw_setpoint` | no | DHW tank temperature and setpoint, °C |
| `dhw_charging` | no | Binary sensor, `on` = the boiler charges the DHW tank now; highlights the DHW block |
| `dhw_3wayvalve` | no | Binary sensor, `on` = 3-way valve on DHW |
| `heating_time_today` / `dhw_time_today` / `pause_time_today` | no | Hours today (e.g. `history_stats`) |
| `dhw_count_today` / `pause_count_today` | no | Number of periods today |
| `title` | no | Card title; `''` hides it. Default «Газовий котел» |

### Graph card keys

| Key | Required | Meaning |
|---|---|---|
| `flow`, `flow_setpoint`, `heatblock`, `dhw_temp`, `burner_power`, `pump_modulation` | at least one | Lines, same entities as in the main card |
| `service_code` | no | Status band under the graph |
| `status` | no | Status in words at the cursor (from its history) |
| `link` | no | Same as in the main card: «Немає зв'язку з котлом» and faded graph |
| `graph_hours` | no | Range shown first: `1`, `3`, `6`, `12` or `24` hours. Default `6` |
| `title` | no | Card title; `''` hides it. Default «Графік котла» |

### Log card keys

| Key | Required | Meaning |
|---|---|---|
| `status` | yes | Status sensor (text): modes |
| `service_code` | no | Service code sensor: colour of each mode |
| `last_error_text` | no | Error text sensor with attributes `code`, `raw`, `approx_time` |
| `hours` | no | Modes: how far back, default `24` |
| `days` | no | Errors: how far back, default `10` (recorder `purge_keep_days`) |
| `filter` | no | Shown first, `all` (default), `modes` or `errors` |
| `max_items` | no | Lines at most, default `30` |
| `title` | no | Default «Режими котла» |

Example: [examples/bosch-ems-esp-logs.yaml](examples/bosch-ems-esp-logs.yaml).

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
