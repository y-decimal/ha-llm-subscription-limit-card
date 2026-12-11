# LLM Subscription Limit Card

![LLM Subscription Limit Card icon](icon.svg)

[![Open in Home Assistant Marketplace](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=y-decimal&repository=ha-llm-subscription-limit-card&category=plugin)

An experimental Home Assistant dashboard card for subscription usage, history
and estimated forecasts. It is designed for the companion
[LLM Subscription Limits integration](https://github.com/y-decimal/ha-llm-subscription-limit-integration).

## Installation

In Marketplace, add this repository by URL as a Dashboard custom repository and
install it. Reload your browser, edit a dashboard, select **Add card**, then
choose **LLM subscription limit**. Select an appropriate percentage sensor in
the visual editor and optionally set a title and subtitle.

For YAML-managed dashboard resources, follow the installation dialog to add
the resource manually. Install the companion integration separately and
configure an account before adding the card. Entity IDs may differ between
installations.

Requires Home Assistant 2026.11 or newer. The card expects a percentage state
and `resets_at`, plus `window_started_at` or `window_seconds` attributes.
It uses recorder history/statistics when available. Forecasts are linear
estimates, not provider predictions, and monthly start dates may be estimates.
The five-hour window does not show a forecast.

The vertical axis is capped at 150 %. A bursty window can project several
hundred percent, and scaling the axis to that flattens the part of the curve
worth reading; the forecast line simply runs into the top of the chart instead.
If usage itself ever passes 150 %, the axis follows it.

When recorded data starts after the beginning of the window, the card draws a
dotted green **Estimated history** line and a faint, hatched shaded area up to the first
recorded reading. The curve assumes a zero start and an average pace to that
first value, with small repeatable variations. It is illustrative, not a
reconstruction of actual usage; it does not fill internal gaps or write any
history or statistics. No estimate is drawn without a recorded point.
For hourly statistics, gaps shorter than one hour cannot be distinguished from
bucket alignment and are not estimated; raw history uses a five-minute cutoff.

A single-source card also draws a **Recent pace** line: a heavy dotted line in
the series' own colour, projected from the current value at the pace of the last
24 hours. The horizon is the same on every card — a week and a month both measure
the last day — so the two lines compare like with like: the solid amber forecast
is the whole-window average, the dotted one is the current tempo. They together
show whether usage is currently faster or slower than the average;
the footer states both (`Averaging 3 % a day · Recent 9.7 % a day`) and the
legend names the dotted line. It is drawn only when there is a forecast, so a
window that just opened, a five-hour window, a blocked series and one already at
its limit show none. Like the forecast, it is a model and not provider data.

## Several accounts on one chart

Pick the account in **Primary usage sensor** and add others under **Also show**
in the card's visual editor. In YAML that is `entity` plus `entities`:

```yaml
type: custom:llm-subscription-limit-card
entity: sensor.opencode_go_monthly_usage_2
entities:
  - sensor.opencode_backup_monthly_usage
```

Every source is shown exactly as the single-source card shows it: measured line,
own estimated history, own average-pace line, own forecast, own limit-crossing
marker, own projected percentage, and its own "on pace…" line and averaging
figure. Nothing is privileged. In multi mode the per-source status lines carry the name,
the current value and the pace, so the legend is omitted; a projection is drawn
dashed and history solid, so the two can never be confused.

The **time axis spans every source**: it starts at the earliest window start and
ends at the latest reset, so a source that began earlier is never clipped. Each
series is still paced against its own window, and if the windows differ the
subtitle says `⚠ windows differ`.

The one thing multi-source mode drops is the shading — the green area fill, the
hatched forecast band and the over-limit wedge — because overlapping fills read
as noise. The single-source card keeps all three.

A source that resets **before the axis ends** also gets its next cycle drawn: a
dashed line holds its value to the reset, drops straight down to zero there
(corners lightly rounded, so it is a 90° drop rather than a wedge) and then
climbs again at the pace it is averaging now, capped at 100 %. A source already
at its limit simply holds at that value until its reset. Both are models, like
the forecast, so they use the same dashed style.

### When a higher limit blocks a series

A monthly allowance caps the weekly and five-hour allowances: while the monthly
is at 100 %, the shorter windows cannot grow either. Point a series at that
limit and its forecast becomes a flat hold instead of a climb:

```yaml
entity: sensor.opencode_go_weekly_usage_2
entities:
  - sensor.opencode_backup_weekly_usage
blocked_by:
  sensor.opencode_go_weekly_usage_2: sensor.opencode_go_monthly_usage_2
```

The editor shows a **Blocked by** field under every selected sensor, so this
needs no YAML. The blocking sensor may live on another card; the card only reads
its state and its reset. The series is held flat until that reset and then
resumes at its own pace if its window is still open, and its status line says
`Blocked until …`. A series that resets before the block lifts drops to zero at
its own reset, stays at zero until the block lifts, and then climbs. This is a
model too, drawn dashed like the forecast.

`entities` alone also works — the first entry then becomes primary — which is
how the dashboard was configured before the editor gained the field.

```yaml
type: custom:llm-subscription-limit-card
title: OpenCode Go
entities:
  - sensor.opencode_go_monthly_usage_2
  - sensor.opencode_backup_monthly_usage
```

In multi mode the big number is replaced by a compact value row, so no single
account claims the headline.

The legend names every series, the primary included. Labels come from, in order:
a custom name, the entity's friendly name, the entity ID. Custom names can be
typed in the editor — one **Label** field appears for each selected sensor — and
they are stored by entity id:

```yaml
entity: sensor.opencode_go_monthly_usage_2
entities:
  - sensor.opencode_backup_monthly_usage
names:
  sensor.opencode_go_monthly_usage_2: Main account
  sensor.opencode_backup_monthly_usage: Backup
```

`- entity: …` / `name: …` entries inside `entities` still work and are used when
`names` has no entry for that entity.

## One source at a time (swipe)

When several accounts on one chart read as noise, switch the multi-source
layout: the same card then shows exactly one account per page. Each page is the
ordinary single-source card, unchanged — shading, "now" guide, forecast, pace
line and legend included — and a horizontal swipe moves to the next account.

Set **Multi-source layout** to **One source per page (swipe)** in the visual
editor, or in YAML:

```yaml
type: custom:llm-subscription-limit-card
entity: sensor.opencode_go_monthly_usage_2
entities:
  - sensor.opencode_backup_monthly_usage
names:
  sensor.opencode_go_monthly_usage_2: Main
  sensor.opencode_backup_monthly_usage: Backup
layout: swipe
title: Monthly - OpenCode      # optional heading above the pages
```

`layout` defaults to `combined`, so existing cards are unaffected. The rest of
the configuration is the same `entity` + `entities` + `names` as the combined
card. `entity` and the first `entities` entry are simply the first two pages:
there is no privileged source. Each page is titled with its short label
("Main", "Backup", …), and `title`/`subtitle` label the card as a whole.

Drag or swipe horizontally, click a dot, or focus the chart and use the left and
right arrow keys. The first and last page are hard stops, and the dots jump
directly to any source. The page you leave the card on is remembered per browser
and per set of sources, so closing the dashboard and opening it again returns to
that account instead of the first one; another device keeps its own page. A
single configured source ignores the layout and shows the normal one-source card
with no dots. Each source keeps the colour it has on the combined chart (green,
blue, …), so the same account is recognisable in both layouts.

This is a new card type (`custom:llm-subscription-limit-card`), distinct from
the older local `custom:usage-meter-card`, so existing dashboards remain
unchanged and both can be loaded together.

```yaml
type: custom:llm-subscription-limit-card
entity: sensor.example_usage
title: Monthly
subtitle: OpenCode Go
```

## Refresh badge

`custom:llm-subscription-refresh-badge` counts down to the next poll and
refreshes on click. It is deliberately thin: the integration owns both the
schedule and the action, so the badge only reads a timestamp and presses a
button. Both fields are required, and there is nothing to configure twice.

```yaml
type: custom:llm-subscription-refresh-badge
entity: sensor.llm_subscription_limits_next_refresh   # timestamp sensor
refresh_entity: button.llm_subscription_limits_refresh_now
```

What it shows:

- `Refreshing in m:ss` — counting down to the timestamp.
- `Refreshed` — shown for about two seconds after a click, with a green dot and
  a short pop, so the press has visible feedback.
- `Refreshing…` — while a click's poll is still outstanding.
- `Due now` — the timestamp has passed and the poll has not landed yet.
- `Waiting for the first poll` — the sensor has no timestamp yet.
- `Next refresh sensor not found` — wrong entity configured.

Place it in a view's `footer` to keep it visible while scrolling. With the
companion integration it needs no polling interval and no target list: changing
the integration's poll interval changes this countdown automatically.

## Icon

The icon is the `chart-donut` glyph from [Material Design Icons](https://pictogrammers.com/library/mdi/icon/chart-donut/)
(Pictogrammers), Apache-2.0 — see [LICENSES/MDI-Apache-2.0.txt](LICENSES/MDI-Apache-2.0.txt).
It matches the glyph the companion integration's sensors use.
