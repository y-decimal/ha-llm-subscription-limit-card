/*
 * usage-meter-card — a small, dependency-free card for the "Usage" view.
 *
 * Draws one OpenCode Go / ChatGPT Codex allowance the way the OpenCode console
 * does it: the x-axis is the meter's own window (window start → reset), the
 * solid line is real usage from long-term statistics, the dashed line is the
 * current average pace carried forward to the reset, and the footer states the
 * pace and where the allowance runs out.
 *
 * Configuration:
 *   type: custom:usage-meter-card
 *   entity: sensor.opencode_go_monthly_usage   # required
 *   title: Monthly                             # optional, shown before "21 % used"
 *   subtitle: Go usage                         # optional, e.g. "Go usage"
 *   refresh_seconds: 300                       # optional, matches the rest sensor's scan_interval
 *   blocked_by:                                # optional: a limit that holds a series flat
 *     sensor.opencode_go_weekly_usage_2: sensor.opencode_go_monthly_usage_2
 *   targets: [sensor.a, sensor.b]              # optional, what a click refreshes
 *                                              (defaults to the usage sensors)
 *
 * Everything else comes from the entity's attributes, which the usage bridge
 * supplies: resets_at, window_started_at, projected_percent, rate_per_hour,
 * eta_to_limit_at. If a projection attribute is missing (the Codex sensors),
 * the card derives it from state + resets_at + window_seconds instead, so the
 * same card works for both providers.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Do not forecast from the first tenth of a window: a couple of hours into a
// month says nothing about the month, and the extrapolation reads as an alarm.
const EARLY_FRACTION = 0.10;

// The recent-pace projection uses the last 24 hours, so "Recent" means the
// same thing on a weekly, a monthly or any other window.
const RECENT_MS = 24 * 3600 * 1000;

// Extra series colours; the primary keeps the theme's usage green.
const SERIES_COLOURS = ["#1e88e5", "#8e24aa", "#f4511e", "#00897b", "#d81b60", "#6d4c41"];

const CSS = `
  :host {
    display: block;
    height: 100%;
    /* In a grid row the stretch sets the height; in a view that sizes cards
       itself (masonry), never shrink below the content. */
    min-height: fit-content;
    --usage-amber: #e0a800;
    /* One shade lighter than the theme's green / the amber, keeping whatever
       hue the theme uses. The plain hex first is the fallback for browsers
       without color-mix(); the second declaration wins where supported. */
    --line-usage: #66bb6a;
    --line-usage: color-mix(in srgb, var(--success-color, #43a047) 75%, white);
    --line-amber: #f0b429;
    --line-amber: color-mix(in srgb, var(--usage-amber) 78%, white);
  }
  /* Fill the grid cell: a row's shorter cards then stretch to the tallest, and
     the chart takes the extra height rather than leaving a gap at the bottom. */
  ha-card { padding: 12px 14px 10px; height: 100%; min-height: fit-content;
            box-sizing: border-box; display: flex; flex-direction: column; }
  .head { font-size: 20px; font-weight: 600; color: var(--primary-text-color); line-height: 1.2; }
  .head .num { font-weight: 600; }
  .sub { margin-top: 2px; font-size: 13px; color: var(--secondary-text-color); }
  .status { margin-top: 10px; font-size: 14px; font-weight: 500; }
  .status[hidden] { display: none; }
  .status.warn { color: var(--warning-color, #e0a800); }
  .status.multi { display: flex; flex-direction: column; gap: 2px; }
  .status-row { display: flex; align-items: center; gap: 6px; }
  .status-row.warn { color: var(--warning-color, #e0a800); }
  .rate-row b { color: var(--primary-text-color); font-weight: 600; }
  .status.ok { color: var(--secondary-text-color); }
  /* 230 px is the floor, not the height: the SVG is replaced in place and a
     collapsing box would shorten the page and pull the scroll to the top, so
     the chart grows only when a taller sibling stretches the card. It is taken
     out of flow so its drawn height cannot feed back into the flex basis. */
  .chart { position: relative; flex: 1 1 auto; min-height: 230px; margin-top: 6px; }
  .chart svg { position: absolute; inset: 0; display: block; width: 100%; height: 100%; }
  /* The recent-pace projection: a second model line in the series' own colour,
     heavy and dotted so it stays distinct from the solid long-term forecast. */
  .recent { stroke: var(--recent-colour, var(--line-usage)); stroke-width: 3;
            stroke-dasharray: var(--recent-dash, 1 6); stroke-linecap: round;
            opacity: .9; }
  .foot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px;
          margin-top: 6px; font-size: 13px; color: var(--secondary-text-color); }
  .legend { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
  .legend[hidden] { display: none; }
  .series-items { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
  .legend span.item { display: inline-flex; align-items: center; gap: 6px; }
  .legend span.item[hidden] { display: none; }
  .pill { display: inline-block; width: 4px; height: 13px; border-radius: 2px; }
  .pill.usage { background: var(--line-usage); }
  .pill.estimated { width: 13px; height: 0; border-top: 2px dotted var(--line-usage); border-radius: 0; }
  .pill.series { width: 12px; height: 3px; border-radius: 2px; background: var(--series-colour, var(--line-usage)); }
  .legend .item.series[hidden] { display: none; }
  .legend .item.series .value { color: var(--primary-text-color); font-weight: 600; }
  .pill.forecast { background: var(--line-amber); }
  .pill.recent { width: 13px; height: 0; border-top: 3px dotted var(--recent-colour, var(--line-usage));
                 border-radius: 0; }
  .pill.limit { background: var(--secondary-text-color); opacity: .7; }
  .empty { padding: 18px 4px; color: var(--secondary-text-color); font-size: 14px; }
`;

class UsageMeterCard extends HTMLElement {
  static getStubConfig(hass, entities = [], entitiesFallback = []) {
    const suitable = [...entities, ...entitiesFallback].find((id) =>
      id.startsWith("sensor.") && hass?.states?.[id]?.attributes?.resets_at
    );
    return { entity: suitable || "sensor.select_usage_sensor" };
  }

  static getConfigElement() {
    return document.createElement("llm-subscription-limit-card-editor");
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._points = null;
    this._fetchedAt = 0;
    this._fetchKey = "";
    this._fetching = false;
    this._swipeBuilt = false;
    this._swipePages = [];
    this._swipeActive = 0;
    this._swipePointer = null;
    this._swipeDragging = false;
  }

  /* One place that decides what the series are: `entity` is the primary,
     `entities` adds more, and `names` overrides any label by entity id. */
  static seriesFrom(config) {
    const normalise = (item) => (typeof item === "string"
      ? { entity: item }
      : { entity: item?.entity, name: item?.name });
    const listed = Array.isArray(config?.entities) ? config.entities.map(normalise) : [];
    const primary = typeof config?.entity === "string" && config.entity ? config.entity : null;
    const series = primary
      ? [{ entity: primary }, ...listed.filter((item) => item.entity && item.entity !== primary)]
      : listed.filter((item) => item.entity);
    const names = config?.names && typeof config.names === "object" ? config.names : {};
    return series.map((item) => {
      const label = String(names[item.entity] ?? item.name ?? "").trim();
      return { entity: item.entity, name: label || undefined };
    });
  }

  static clamp(index, total) {
    return Math.max(0, Math.min(total - 1, index));
  }

  /* The swipe card remembers which page it was last left on, per browser and
     per set of series, so closing the dashboard and coming back returns to the
     same account. It is deliberately local: another device keeps its own page. */
  _pageKey() {
    return `llm-subscription-limit-card:page:${(this.config?.entities || []).join(",")}`;
  }

  _savedPage() {
    try {
      if (typeof localStorage === "undefined") return -1;
      const value = Number(localStorage.getItem(this._pageKey()));
      return Number.isInteger(value) && value >= 0 ? value : -1;
    } catch (error) {
      // Private mode or blocked storage simply forgets the page.
      return -1;
    }
  }

  _savePage() {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(this._pageKey(), String(this._swipeActive));
      }
    } catch (error) {
      // Not being able to remember is harmless.
    }
  }

  setConfig(config) {
    if (!config) {
      throw new Error("llm-subscription-limit-card: configuration is required");
    }
    if (config.entity && Array.isArray(config.entity)) {
      throw new Error("llm-subscription-limit-card: 'entity' must be a single entity id");
    }
    const series = UsageMeterCard.seriesFrom(config);
    if (!series.length) {
      throw new Error("llm-subscription-limit-card: 'entity' or 'entities' is required");
    }
    const previousSwipe = this._swipePages?.[this._swipeActive]?.entity;
    const layout = config.layout === "swipe" ? "swipe" : "combined";
    this.config = { title: "", subtitle: "", refresh_seconds: 300, ...config, layout, series };
    // `blocked_by` maps a series to the sensor whose own limit stops it from
    // growing (the monthly allowance for a weekly or five-hour series). The
    // blocker may live on another card; the card only needs the entity id.
    const blocked = config.blocked_by && typeof config.blocked_by === "object"
      ? config.blocked_by
      : {};
    this.config.blocked_by = {};
    for (const [entity, blocker] of Object.entries(blocked)) {
      if (typeof blocker === "string" && blocker && blocker !== entity) {
        this.config.blocked_by[entity] = blocker;
      }
    }
    this.config.entities = series.map((item) => item.entity);
    // The first entity stays the primary for the combined chart: it defines the
    // forecast and the header value, exactly as in single-source mode.
    this.config.entity = this.config.entities[0];
    this._points = null;
    this._extras = [];
    this._fetchKey = "";
    // A config change can change the layout or the page set; rebuild the DOM.
    this._refs = null;
    this._swipeBuilt = false;
    this._swipePages = [];
    this._swipePointer = null;
    this._swipeDragging = false;
    const remembered = previousSwipe ? this.config.entities.indexOf(previousSwipe) : -1;
    // A newly created element (dashboard reload) reopens on the page this
    // browser was left on; a live re-config keeps the page it is showing.
    const saved = remembered >= 0 ? -1 : this._savedPage();
    this._swipeActive = UsageMeterCard.clamp(
      remembered >= 0 ? remembered : (saved >= 0 ? saved : 0),
      series.length,
    );
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    if (!this.config) return;
    if (this._isSwipe()) {
      this._syncSwipe();
      return;
    }
    this._maybeFetch();
    // HA hands us a new hass object on every state change in the instance.
    // Re-rendering on each one is wasteful, so render at most every 5 s and
    // only when something we display actually changed (state, checked_at or
    // the minute, which is what the countdowns tick on).
    const signature = this._signature();
    if (signature === this._signatureAt && Date.now() - this._renderedAt < 5000) return;
    this._signatureAt = signature;
    this._renderedAt = Date.now();
    this._render();
  }

  _signature() {
    const watched = new Set([
      ...this.config.entities,
      ...Object.values(this.config.blocked_by || {}),
    ]);
    const stamps = [...watched].map((id) => {
      const state = this._hass?.states?.[id];
      return `${state?.state}:${state?.attributes?.checked_at ?? ""}`;
    });
    return [...stamps, Math.floor(Date.now() / 60000)].join("|");
  }

  /* The multi-source layout: one combined chart, or one source per page. */
  _isSwipe() {
    return this.config?.layout === "swipe" && (this.config?.series?.length || 0) > 1;
  }

  getCardSize() {
    return this._isSwipe() ? 7 : 6;
  }

  connectedCallback() {
    if (!this._observer && window.ResizeObserver) {
      this._observer = new ResizeObserver(() => {
        // The pages own their own charts and resize observers.
        if (!this._isSwipe()) this._render();
      });
      this._observer.observe(this);
    }
  }

  disconnectedCallback() {
    if (this._observer) {
      this._observer.disconnect();
      this._observer = null;
    }
  }

  /* ---------- data helpers ---------- */

  _state() {
    return this._hass?.states?.[this.config.entity];
  }

  _attrs() {
    return this._state()?.attributes || {};
  }

  /* The axis always covers every source: earliest start, latest reset. */
  _window() {
    const series = this.config?.series?.length
      ? this.config.series
      : [{ entity: this.config?.entity }];
    const windows = series.map((item) => this._windowFor(item.entity)).filter(Boolean);
    if (!windows.length) return null;
    return {
      start: Math.min(...windows.map((w) => w.start)),
      end: Math.max(...windows.map((w) => w.end)),
    };
  }

  /* Labels: an explicit `name` wins. Otherwise use the friendly name with the
     words every selected entity shares removed, so "OpenCode Go Monthly usage"
     and "OpenCode Backup Monthly usage" read as "OpenCode Go" / "OpenCode Backup". */
  static labelsFor(series, hass) {
    const names = (series || []).map((item) => item.name
      || hass?.states?.[item.entity]?.attributes?.friendly_name
      || item.entity);
    if (names.length < 2) return names;
    const words = names.map((name) => name.split(/\s+/));
    const shortest = Math.min(...words.map((parts) => parts.length));
    let shared = 0;
    while (shared < shortest - 1) {
      const candidate = words[0][words[0].length - 1 - shared].toLowerCase();
      if (!words.every((parts) => parts[parts.length - 1 - shared].toLowerCase() === candidate)) break;
      shared += 1;
    }
    if (!shared) return names;
    return words.map((parts, index) => {
      const kept = parts.slice(0, parts.length - shared).join(" ").trim();
      return kept || names[index];
    });
  }

  _labels() {
    return UsageMeterCard.labelsFor(this.config.series, this._hass);
  }

  /* The swipe wrapper reuses this renderer unchanged; it only needs to replace
     the label once friendly names are available (they arrive after setConfig). */
  _setLabel(label) {
    if (!label || !this.config) return;
    if (this.config.title === label && this.config.series?.[0]?.name === label) return;
    this.config.title = label;
    if (this.config.series?.[0]) this.config.series[0].name = label;
    this._render();
  }

  _seriesColour(index) {
    return index === 0 ? "var(--line-usage)" : SERIES_COLOURS[(index - 1) % SERIES_COLOURS.length];
  }

  _windowFor(entity) {
    const a = this._hass?.states?.[entity]?.attributes || {};
    const end = Date.parse(a.resets_at);
    let start = a.window_started_at ? Date.parse(a.window_started_at) : NaN;
    if (!isFinite(start) && a.window_seconds) {
      start = end - a.window_seconds * 1000;
    }
    if (!isFinite(start) || !isFinite(end) || end <= start) return null;
    return { start, end };
  }

  /* A configured blocker that is at its limit stops this series growing until
     the blocker's own window renews. The blocker is usually a longer window
     (monthly) that lives on another card, so only its entity id is needed. */
  _blockerFor(entity) {
    const id = this.config?.blocked_by?.[entity];
    if (!id || id === entity) return null;
    const state = this._hass?.states?.[id];
    if (!state) return null;
    const percent = Number(state.state);
    if (!isFinite(percent) || percent < 100) return null;
    const until = this._windowFor(id)?.end;
    if (!isFinite(until) || until <= Date.now() + 60000) return null;
    return { entity: id, until };
  }

  _projection() {
    return this._projectionFor(
      this.config.entity,
      this._windowFor(this.config.entity) || this._window(),
    );
  }

  /* Same assessment for any series: pace, projection, limit crossing. */
  _projectionFor(entity, window) {
    const st = this._hass?.states?.[entity];
    const w = window;
    if (!st || !w) return null;
    const percent = Number(st.state);
    if (!isFinite(percent)) return null;

    const a = st.attributes || {};
    const now = Date.now();
    const elapsed = now - w.start;
    const total = w.end - w.start;
    const fraction = total > 0 ? elapsed / total : 0;

    let rate = Number(a.rate_per_hour);
    if (!isFinite(rate)) rate = elapsed > 0 ? (percent / (elapsed / 3600000)) : 0;

    // Already over the allowance: there is no pace left to forecast.
    if (percent >= 100) {
      return { percent, rate, projected: null, eta: null, now,
               early: false, reached: true, short: this._isShort(w) };
    }

    // A limit from a longer window stops this one growing until it renews: a
    // full monthly allowance blocks the weekly and five-hour allowances, so
    // the line stays flat instead of climbing into a limit it cannot reach.
    const blocker = this._blockerFor(entity);
    if (blocker) {
      const short = this._isShort(w);
      // Short windows are bursty, and a window that just opened says nothing
      // about its pace yet: both hold flat for the rest of the window.
      const hold = short || fraction < EARLY_FRACTION;
      const resume = hold ? w.end : Math.max(now, Math.min(blocker.until, w.end));
      const hours = Math.max(0, (w.end - resume) / 3600000);
      const projected = percent + rate * hours;
      const eta = projected > 100 && rate > 0
        ? resume + ((100 - percent) / rate) * 3600000
        : null;
      return { percent, rate, projected, eta, now, early: false, reached: false,
               short, resume, blockedBy: blocker.entity, blockedUntil: blocker.until };
    }

    // A five-hour window is bursty: one long session can eat the whole
    // allowance in minutes, and extrapolating that average over the remaining
    // hours produces figures like "429 % by the reset". Short windows get the
    // real usage and the reset countdown, no forecast.
    if (this._isShort(w)) {
      return { percent, rate, projected: null, eta: null, now,
               early: false, reached: false, short: true };
    }

    let projected = Number(a.projected_percent);
    if (!isFinite(projected)) {
      // Extrapolating from a few hours of a multi-week window is noise, and it
      // reads as an alarm ("on pace to hit the limit") rather than information.
      if (fraction < EARLY_FRACTION) {
        return { percent, rate, projected: null, eta: null, now, early: true, short: false };
      }
      projected = percent / fraction;
    }

    let eta = a.eta_to_limit_at ? Date.parse(a.eta_to_limit_at) : NaN;
    if (!isFinite(eta) && projected > 100 && rate > 0) {
      eta = now + ((100 - percent) / rate) * 3600000;
    }
    return { percent, rate, projected, eta: isFinite(eta) ? eta : null,
             now, early: false, reached: false, short: false };
  }

  _maybeFetch() {
    const w = this._window();
    if (!w || !this._hass) return;
    const key = `${this.config.entities.join(",")}|${w.start}|${w.end}`;
    const stale = Date.now() - this._fetchedAt > 5 * 60 * 1000;
    if (this._fetching || (key === this._fetchKey && !stale)) return;
    this._fetchKey = key;
    this._fetchedAt = Date.now();
    this._fetch(w);
  }

  async _fetch(window) {
    this._fetching = true;
    const extras = [];
    for (const entity of this.config.entities.slice(1)) {
      const own = this._windowFor(entity) || window;
      const fetched = await this._fetchSeries(entity, own);
      extras.push({ entity, points: fetched.points, source: fetched.source, window: own });
    }
    this._extras = extras;
    let points = [];
    let source = "statistics";
    if (!this._isShort(window)) {
      try {
        points = await this._statistics(window);
      } catch (error) {
        points = [];
      }
    }
    if (points.length < 2) {
      source = "history";
      try {
        points = await this._history(window);
      } catch (error) {
        points = [];
      }
    }
    this._points = points;
    this._pointsSource = source;
    this._fetching = false;
    this._render();
  }

  async _fetchSeries(entity, window) {
    let points = [];
    let source = "statistics";
    if (!this._isShort(window)) {
      try {
        points = await this._statistics(window, entity);
      } catch (error) {
        points = [];
      }
    }
    if (points.length < 2) {
      source = "history";
      try {
        points = await this._history(window, entity);
      } catch (error) {
        points = [];
      }
    }
    return { points, source };
  }

  // The recorder answers in mixed shapes: ISO strings over REST, epoch seconds
  // in the history websocket command, epoch milliseconds in the statistics one.
  _toMs(value) {
    if (typeof value === "number") return value < 1e11 ? value * 1000 : value;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : NaN;
  }

  async _statistics({ start, end }, entity = this.config.entity) {
    const result = await this._hass.callWS({
      type: "recorder/statistics_during_period",
      start_time: new Date(start).toISOString(),
      end_time: new Date(end).toISOString(),
      statistic_ids: [entity],
      period: "hour",
      types: ["mean"],
    });
    const rows = (result && result[entity]) || [];
    return rows
      .filter((row) => row.mean !== null && row.mean !== undefined)
      .map((row) => [this._toMs(row.start), Number(row.mean)])
      // Buckets are aligned to the hour, so the first one usually starts before
      // the window does; keeping it would draw usage that predates the window.
      .filter(([t]) => Number.isFinite(t) && t >= start && t <= end);
  }

  async _history({ start, end }, entity = this.config.entity) {
    const result = await this._hass.callWS({
      type: "history/history_during_period",
      start_time: new Date(start).toISOString(),
      end_time: new Date(end).toISOString(),
      entity_ids: [entity],
      minimal_response: true,
      no_attributes: true,
      significant_changes_only: false,
    });
    const rows = (result && result[entity]) || [];
    return rows
      .map((row) => [
        this._toMs(row.lu ?? row.lc ?? row.last_changed ?? row.last_updated),
        Number(row.s ?? row.state),
      ])
      // Strictly inside: the history command prepends the state carried into
      // the window (the value from just before a reset) stamped at the start,
      // which would draw a vertical drop right at the left edge.
      .filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v) && t > start && t <= end);
  }

  /* A 24-hour pace for the second projection: the dotted line always covers the
     same horizon, whether the window is a week or a month. Returns null when
     there is no forecast, the series is blocked, or the day has too little
     recorded data. */
  _recentForecast(window, info) {
    if (!window || !info || info.projected === null || info.blockedUntil) return null;
    const from = Math.max(window.start, info.now - RECENT_MS);
    let points = (this._points || [])
      .filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v)
        && t >= window.start && t <= info.now);
    if (points.length && points[points.length - 1][0] < info.now) {
      points = [...points, [info.now, info.percent]];
    }
    if (points.length < 2) return null;
    // A minute of grace keeps a bucket that sits exactly on the cutoff from
    // being dropped by a few milliseconds.
    const cutoff = from - 60 * 1000;
    const index = points.findIndex(([t]) => t >= cutoff);
    const recent = points.slice(index >= 0 ? index : Math.max(0, points.length - 2));
    if (recent.length < 2) return null;
    const first = recent[0];
    const last = recent[recent.length - 1];
    const hours = (last[0] - first[0]) / 3600000;
    if (!(hours > 0)) return null;
    const rate = (last[1] - first[1]) / hours;
    if (!isFinite(rate)) return null;
    const remaining = Math.max(0, (window.end - info.now) / 3600000);
    return {
      rate,
      projected: Math.max(0, info.percent + rate * remaining),
      from,
      spanHours: hours,
    };
  }

  /* ---------- rendering ---------- */

  /* The status sentence, shared by the single and multi renderers. */
  _statusFor(info, window) {
    if (info.blockedUntil) {
      const name = this._blockerName(info.blockedBy);
      const until = this._fmtDate(info.blockedUntil);
      if (info.eta && info.projected > 100) {
        return {
          text: `Blocked until ${until} — then on pace to hit the limit ${this._fmtDate(info.eta)}`,
          warn: true,
        };
      }
      if (info.projected > info.percent + 0.5) {
        return {
          text: `Blocked until ${until} — then on pace to finish at ${Math.round(info.projected)} %`,
          warn: true,
        };
      }
      return { text: `Blocked until ${until} — ${name} is full`, warn: true };
    }
    if (info.early) return { text: "Window just started — no forecast yet", warn: false };
    if (info.reached) {
      const phrase = this._resetPhrase(window, Date.now());
      return { text: `Limit reached — ${phrase.verb.toLowerCase()} ${phrase.detail}`, warn: true };
    }
    if (info.projected === null) return null;
    if (info.projected > 100 && info.eta) {
      return { text: `On pace to hit the limit ${this._fmtDate(info.eta)}`, warn: true };
    }
    return { text: `On pace to finish at ${Math.round(info.projected)} %`, warn: false };
  }

  /* The blocking sensor's name, without the redundant "usage" suffix. */
  _blockerName(entity) {
    const named = this.config?.names?.[entity];
    const friendly = this._hass?.states?.[entity]?.attributes?.friendly_name;
    const name = String(named || friendly || "").replace(/\s+usage$/i, "").trim();
    return name || "a higher allowance";
  }

  _fmtDate(ts) {
    const d = new Date(ts);
    return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  }

  _fmtTick(ts, shortWindow) {
    const d = new Date(ts);
    if (shortWindow) {
      return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    }
    return `${MONTHS[d.getMonth()]} ${d.getDate()}`.toUpperCase();
  }

  // A date is useless on a five-hour window; anything inside a day counts down.
  _isShort(window) {
    return (window.end - window.start) <= 24 * 3600 * 1000;
  }

  _fmtRemaining(window, now) {
    const minutes = Math.round((window.end - now) / 60000);
    if (minutes <= 0) return "now";
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return hours > 0 ? `${hours} h ${rest} m` : `${rest} m`;
  }

  // Reset format by proximity: more than a day out shows the date, under a day
  // shows the clock time, under an hour counts down in minutes.
  _resetPhrase(window, now) {
    const left = window.end - now;
    if (left <= 0) return { verb: "Resetting", detail: "now" };
    if (left >= 24 * 3600 * 1000) {
      return { verb: "Renews", detail: this._fmtDate(window.end) };
    }
    if (left >= 3600 * 1000) {
      return { verb: "Resets", detail: this._fmtClock(window.end) };
    }
    return { verb: "Resets", detail: `in ${this._fmtRemaining(window, now)}` };
  }

  _resetText(window, now) {
    const phrase = this._resetPhrase(window, now);
    return `${phrase.verb} ${phrase.detail}`;
  }

  _fmtClock(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  _fmtFull(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  _render() {
    if (!this.config) return;
    if (this._isSwipe()) {
      this._renderSwipe();
      return;
    }
    const st = this._state();
    if (!this._hass || !st) {
      // Transient states only; the skeleton is rebuilt once real data exists.
      this._refs = null;
      this._chartSig = "";
      this.shadowRoot.innerHTML = `<style>${CSS}</style><ha-card><div class="empty">${
        this._hass ? `${this.config.entity} not found` : "Loading…"}</div></ha-card>`;
      return;
    }

    const window = this._window();
    const ownWindow = this._windowFor(this.config.entity) || window;
    const info = this._projectionFor(this.config.entity, ownWindow);
    const percent = Number(st.state);
    const title = this.config.title || st.attributes.friendly_name || this.config.entity;
    const subtitleParts = [];
    if (this.config.subtitle) subtitleParts.push(this.config.subtitle);
    if (ownWindow) subtitleParts.push(this._resetText(ownWindow, Date.now()));

    const unit = st.attributes.unit_of_measurement || "%";
    const ratePerDay = info && isFinite(info.rate) ? info.rate * 24 : null;

    const refs = this._ensureDom();
    const labels = this._labels();
    const multi = this.config.series.length > 1;
    const recent = !multi && info ? this._recentForecast(ownWindow, info) : null;
    refs.title.textContent = title;
    // In multi mode a single big number would claim to speak for every account.
    refs.num.textContent = multi ? "" : `${percent}${unit}`;
    refs.suffix.hidden = multi;

    if (multi) {
      const rows = this.config.series.map((item, index) => {
        const ownWin = this._windowFor(item.entity) || window;
        const own = this._projectionFor(item.entity, ownWin);
        const phrase = own ? this._statusFor(own, ownWin) : null;
        if (!phrase) return "";
        const value = Number.isFinite(Number(this._hass?.states?.[item.entity]?.state))
          ? ` <b>${this._hass.states[item.entity].state}${unit}</b>`
          : "";
        return `<div class="status-row ${phrase.warn ? "warn" : "ok"}">`
          + `<span class="pill series" style="--series-colour:${this._seriesColour(index)}"></span>`
          + `<span>${labels[index]}</span>${value} ${phrase.text}</div>`;
      }).join("");
      refs.status.innerHTML = rows;
      refs.status.className = "status multi";
      refs.status.hidden = !rows;
    } else {
      const single = info ? this._statusFor(info, ownWindow) : null;
      refs.status.textContent = single ? single.text : "";
      refs.status.className = single ? `status ${single.warn ? "warn" : "ok"}` : "status";
      refs.status.hidden = !single;
    }
    if (multi) {
      refs.rate.innerHTML = this.config.series.map((item, index) => {
        const own = this._projectionFor(item.entity, this._windowFor(item.entity) || window);
        const perDay = own && isFinite(own.rate) ? own.rate * 24 : null;
        if (perDay === null || !isFinite(perDay) || (own && own.early)) return "";
        return `<span class="rate-row"><b>${labels[index]}</b> averaging `
          + `${Math.round(perDay * 10) / 10} % a day</span>`;
      }).join("<span class=\"sep\"> · </span>");
      refs.rate.hidden = !refs.rate.textContent;
    } else {
      const parts = [];
      if (ratePerDay !== null && isFinite(ratePerDay)
          && !(info && (info.early || info.reached || info.short))) {
        parts.push(`Averaging ${Math.round(ratePerDay * 10) / 10} % a day`);
      }
      if (recent) {
        parts.push(`Recent ${Math.round(recent.rate * 240) / 10} % a day`);
      }
      refs.rate.textContent = parts.join(" · ");
      refs.rate.hidden = !refs.rate.textContent;
    }
    // No forecast series means no legend entry for it either.
    refs.legendForecast.hidden = !(info && info.projected !== null);
    refs.legendRecent.hidden = !recent;
    refs.legendEstimated.hidden = !(window && info && this._estimatedHistory(window, info.now).length);
    // In multi mode the status rows already carry the name, value and pace, so
    // the legend below would only repeat them.
    if (refs.legendRow) refs.legendRow.hidden = multi;
    refs.seriesItems.innerHTML = this.config.series.map((item, index) => {
      const colour = this._seriesColour(index);
      const state = this._hass?.states?.[item.entity];
      const value = multi && state ? ` <span class="value">${state.state}${unit}</span>` : "";
      const name = labels[index] || item.entity;
      return `<span class="item series"><span class="pill series" style="--series-colour:${colour}"></span>`
        + `<span class="series-name">${name}</span>${value}</span>`;
    }).join("");
    if (refs.sub) {
      const primaryReset = window ? window.end : NaN;
      const differs = (this._extras || []).some((series) => {
        const end = Date.parse(this._hass?.states?.[series.entity]?.attributes?.resets_at);
        return Number.isFinite(end) && Number.isFinite(primaryReset)
          && Math.abs(end - primaryReset) > 6 * 3600 * 1000;
      });
      refs.sub.textContent = subtitleParts.join(" · ") + (differs ? " · ⚠ windows differ" : "");
    }

    // Rebuild only the drawing, and only when something about it changed: the
    // chart box has a fixed height, so swapping its contents cannot make the
    // page shorter and yank the scroll position.
    const last = (this._points && this._points.length) ? this._points[this._points.length - 1] : null;
    const signature = [
      this._points ? this._points.length : -1,
      this._pointsSource ?? "",
      this._points?.[0]?.[0] ?? "",
      this._points?.[0]?.[1] ?? "",
      last ? last[0] : "",
      last ? last[1] : "",
      window ? window.start : "",
      window ? window.end : "",
      info ? info.projected : "",
      percent,
      Math.round(this.clientWidth / 10),
      Math.round(this._refs.chart.clientHeight || 0),
    ].join("|");
    if (signature !== this._chartSig) {
      this._chartSig = signature;
      refs.chart.innerHTML = this._svg(info, window);
    }
  }

  _ensureDom() {
    if (this._refs) return this._refs;
    this.shadowRoot.innerHTML = `
      <style>${CSS}</style>
      <ha-card>
        <div class="head"><span class="title"></span> <span class="num"></span><span class="suffix"> used</span></div>
        <div class="sub"></div>
        <div class="status" hidden></div>
        <div class="chart"></div>
        <div class="foot">
          <span class="rate"></span>
          <span class="legend" ${""}>
            <span class="series-items"></span>
            <span class="item estimated" hidden><span class="pill estimated"></span>Estimated history</span>
            <span class="item forecast"><span class="pill forecast"></span>Forecast</span>
            <span class="item recent" hidden><span class="pill recent"></span>Recent pace</span>
            <span class="item"><span class="pill limit"></span>Limit</span>
          </span>
        </div>
      </ha-card>`;
    const pick = (selector) => this.shadowRoot.querySelector(selector);
    this._refs = {
      title: pick(".head .title"),
      num: pick(".head .num"),
      suffix: pick(".head .suffix"),
      sub: pick(".sub"),
      status: pick(".status"),
      chart: pick(".chart"),
      rate: pick(".rate"),
      legendForecast: pick(".legend .item.forecast"),
      legendRecent: pick(".legend .item.recent"),
      legendEstimated: pick(".legend .item.estimated"),
      seriesItems: pick(".legend .series-items"),
      legendRow: pick(".legend"),
    };
    return this._refs;
  }

  /* ---------- swipe layout: one source per page ---------- */

  _renderSwipe() {
    if (!this._swipeBuilt) this._buildSwipe();
    this._syncSwipe();
  }

  /* A thin shell around ordinary single-source cards: each page is the same
     renderer with one entity, so nothing about the one-source look is rebuilt
     or approximated here. */
  _buildSwipe() {
    this._refs = null;
    this._swipeDotsSignature = "";
    this._swipeActive = UsageMeterCard.clamp(this._swipeActive, this.config.series.length);
    this.shadowRoot.innerHTML = `
      <style>${SWIPE_CSS}</style>
      <ha-card>
        <div class="headline" hidden><div class="title"></div><div class="sub"></div></div>
        <div class="stage" tabindex="0" role="group" aria-roledescription="carousel">
          <div class="track"></div>
        </div>
        <div class="dots" role="group" aria-label="Sources"></div>
      </ha-card>`;
    const pick = (selector) => this.shadowRoot.querySelector(selector);
    this._swipeStage = pick(".stage");
    this._swipeTrack = pick(".track");
    this._swipeDots = pick(".dots");
    this._swipePages = this.config.series.map((item, index) => {
      const page = document.createElement("div");
      page.className = "page";
      const card = document.createElement("llm-subscription-limit-card");
      const blocker = this.config.blocked_by?.[item.entity];
      card.setConfig({
        entity: item.entity,
        names: item.name ? { [item.entity]: item.name } : {},
        title: item.name || "",
        subtitle: "",
        // Each page keeps its own throttle link; it is a property of the series.
        ...(blocker ? { blocked_by: { [item.entity]: blocker } } : {}),
        // Never recurse into swipe mode from a page.
        layout: "combined",
      });
      // Keep the account's identity from the combined chart: green, blue, …
      if (index > 0) {
        card.style.setProperty(
          "--line-usage",
          SERIES_COLOURS[(index - 1) % SERIES_COLOURS.length],
        );
      }
      page.appendChild(card);
      this._swipeTrack.appendChild(page);
      return { entity: item.entity, page, card };
    });
    this._swipeBuilt = true;
    this._renderSwipeDots();
    this._bindSwipe();
    this._goToSwipe(this._swipeActive, false);
  }

  _syncSwipe() {
    if (!this._swipeBuilt) this._buildSwipe();
    const labels = this._labels();
    this._swipePages.forEach((item, index) => item.card._setLabel(labels[index]));
    this._renderSwipeDots();
    const headline = this.shadowRoot.querySelector(".headline");
    if (headline) {
      const title = this.config.title || "";
      const subtitle = this.config.subtitle || "";
      headline.hidden = !title && !subtitle;
      headline.querySelector(".title").textContent = title;
      headline.querySelector(".sub").textContent = subtitle;
    }
    if (this._hass) {
      for (const item of this._swipePages) item.card.hass = this._hass;
    }
  }

  _renderSwipeDots() {
    if (!this._swipeDots) return;
    const labels = this._labels();
    const signature = this._swipePages
      .map((item, index) => `${item.entity}\u0000${labels[index]}`)
      .join("\u0001");
    if (signature === this._swipeDotsSignature
        && this._swipeDots.children.length === this._swipePages.length) {
      this._updateSwipeDots();
      return;
    }
    this._swipeDotsSignature = signature;
    this._swipeDots.hidden = this._swipePages.length < 2;
    this._swipeDots.textContent = "";
    this._swipePages.forEach((item, index) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "dot";
      dot.dataset.index = String(index);
      dot.title = labels[index] || item.entity;
      dot.setAttribute("aria-label", `Show ${labels[index] || item.entity}`);
      dot.style.setProperty(
        "--dot-colour",
        index === 0
          ? "var(--line-usage)"
          : SERIES_COLOURS[(index - 1) % SERIES_COLOURS.length],
      );
      dot.addEventListener("click", () => this._goToSwipe(index));
      this._swipeDots.appendChild(dot);
    });
    this._updateSwipeDots();
  }

  _updateSwipeDots() {
    if (!this._swipeDots) return;
    [...this._swipeDots.children].forEach((dot, index) => {
      dot.setAttribute("aria-current", index === this._swipeActive ? "true" : "false");
    });
  }

  _goToSwipe(index, animate = true) {
    if (!this._swipePages.length) return;
    this._swipeActive = UsageMeterCard.clamp(index, this._swipePages.length);
    this._savePage();
    this._swipeTrack.classList.toggle("animate", Boolean(animate));
    this._swipeTrack.style.transform = `translateX(${-this._swipeActive * 100}%)`;
    this._swipePages.forEach((item, pageIndex) => {
      item.page.setAttribute("aria-hidden", pageIndex === this._swipeActive ? "false" : "true");
    });
    this._updateSwipeDots();
  }

  _bindSwipe() {
    const stage = this._swipeStage;
    if (!stage) return;
    stage.addEventListener("pointerdown", (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      if (this._swipePages.length < 2) return;
      this._swipePointer = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0 };
      this._swipeDragging = false;
      try {
        stage.setPointerCapture(event.pointerId);
      } catch (error) {
        // Pointer capture is an optimisation; dragging works without it.
      }
    });
    stage.addEventListener("pointermove", (event) => {
      const pointer = this._swipePointer;
      if (!pointer || event.pointerId !== pointer.id) return;
      const dx = event.clientX - pointer.x;
      const dy = event.clientY - pointer.y;
      if (!this._swipeDragging) {
        if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
        this._swipeDragging = true;
        this._swipeTrack.classList.remove("animate");
      }
      pointer.dx = dx;
      // Resist the ends instead of letting a page pull away from the card.
      const atStart = this._swipeActive === 0 && dx > 0;
      const atEnd = this._swipeActive === this._swipePages.length - 1 && dx < 0;
      const shift = atStart || atEnd ? dx * 0.35 : dx;
      this._swipeTrack.style.transform =
        `translateX(calc(${-this._swipeActive * 100}% + ${shift}px))`;
      if (event.cancelable) event.preventDefault();
    });
    const finish = (event) => {
      const pointer = this._swipePointer;
      if (!pointer || event.pointerId !== pointer.id) return;
      this._swipePointer = null;
      const dx = event.type === "pointercancel" ? 0 : pointer.dx;
      if (this._swipeDragging && Math.abs(dx) >= 40) {
        this._goToSwipe(this._swipeActive + (dx < 0 ? 1 : -1));
      } else {
        this._goToSwipe(this._swipeActive);
      }
      this._swipeDragging = false;
    };
    stage.addEventListener("pointerup", finish);
    stage.addEventListener("pointercancel", finish);
    stage.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight") {
        this._goToSwipe(this._swipeActive + 1);
        event.preventDefault();
      } else if (event.key === "ArrowLeft") {
        this._goToSwipe(this._swipeActive - 1);
        event.preventDefault();
      }
    });
  }

  /* One point per local day, keeping the last value of that day. The console
     draws its usage line daily, and hourly buckets make a long window look
     jittery; collapsing keeps today's latest value as the final point. */
  _dailyPoints(points) {
    if (points.length < 3) return points;
    const perDay = new Map();
    for (const point of points) {
      const day = new Date(point[0]);
      perDay.set(`${day.getFullYear()}-${day.getMonth()}-${day.getDate()}`, point);
    }
    const daily = [...perDay.values()];
    // A window whose sensor only started recording today collapses to a single
    // point, which draws nothing. Fall back to the hourly detail in that case.
    if (daily.length < 2) return points;
    // Keep the very first sample as well: otherwise the line starts at the last
    // value of the first day, leaving the start of a young window empty.
    if (points[0][0] < daily[0][0]) daily.unshift(points[0]);
    return daily;
  }

  /* Visual-only estimate between the window start and its first recorded
     point. Anchoring to that point gives a continuous join; it is not a claim
     that the user's real usage followed this curve. Never save these values. */
  _estimatedHistory(window, now, points = this._points, source = this._pointsSource) {
    const first = (points || [])
      .filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v)
        && t >= window.start && t <= Math.min(now, window.end) && v >= 0 && v <= 100)
      .sort((a, b) => a[0] - b[0])[0];
    if (!first) return [];
    const gap = first[0] - window.start;
    // Hourly buckets cannot prove a gap smaller than their own resolution.
    // Raw history remains subject to the existing five-minute threshold.
    const threshold = source === "statistics" ? 60 * 60 * 1000 : 5 * 60 * 1000;
    if (gap < threshold) return [];
    const count = Math.max(4, Math.min(32, Math.ceil(gap / 86400000)));
    const estimate = [];
    for (let i = 0; i <= count; i += 1) {
      const f = i / count;
      // A fixed, bounded wobble: zero at either end and small enough to
      // preserve a nondecreasing trajectory. It never flickers on refresh.
      const variation = 0.04 * Math.sin(2 * Math.PI * f);
      estimate.push([window.start + gap * f, first[1] * (f + variation)]);
    }
    estimate[0] = [window.start, 0];
    estimate[estimate.length - 1] = [...first];
    return estimate;
  }

  /* Monotone cubic interpolation (Fritsch–Carlson) through the samples, in
     pixel space. Plain straight segments gave visible corners at every poll;
     this rounds them while staying monotone between points, so a quota step
     can never be drawn dipping below 0 % or above the last value. */
  _smoothPath(pixelPoints) {
    const points = pixelPoints.slice().sort((a, b) => a[0] - b[0]);
    const n = points.length;
    if (n < 2) return n === 1 ? `M${points[0][0].toFixed(1)},${points[0][1].toFixed(1)}` : "";

    const dx = [];
    const slope = [];
    for (let i = 0; i < n - 1; i += 1) {
      dx[i] = points[i + 1][0] - points[i][0] || 1e-6;
      slope[i] = (points[i + 1][1] - points[i][1]) / dx[i];
    }

    const tangent = new Array(n);
    tangent[0] = slope[0];
    tangent[n - 1] = slope[n - 2];
    for (let i = 1; i < n - 1; i += 1) {
      if (slope[i - 1] * slope[i] <= 0) {
        tangent[i] = 0;
      } else {
        const average = (slope[i - 1] + slope[i]) / 2;
        const limit = 3 * Math.min(Math.abs(slope[i - 1]), Math.abs(slope[i]));
        tangent[i] = Math.sign(average) * Math.min(Math.abs(average), limit);
      }
    }

    let path = `M${points[0][0].toFixed(1)},${points[0][1].toFixed(1)}`;
    for (let i = 0; i < n - 1; i += 1) {
      const h = dx[i];
      const c1x = points[i][0] + h / 3;
      const c1y = points[i][1] + (tangent[i] * h) / 3;
      const c2x = points[i + 1][0] - h / 3;
      const c2y = points[i + 1][1] - (tangent[i + 1] * h) / 3;
      path += `C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} `
        + `${points[i + 1][0].toFixed(1)},${points[i + 1][1].toFixed(1)}`;
    }
    return path;
  }

  /* Multi-source drawing. No series is privileged: each gets its measured
     line, its own estimate, its own dashed forecast and its end dot, in its own
     colour, without the area fills and shading that only work for one line. */
  _multiSvg(info, window, geometry) {
    const { x, y, xNow, yMax, pad, innerH, width } = geometry;
    const right = width - pad.r;
    const marks = [];
    const all = [
      {
        entity: this.config.entity,
        points: this._points,
        source: this._pointsSource,
        window: this._windowFor(this.config.entity) || window,
      },
      ...(this._extras || []),
    ];
    all.forEach((series, index) => {
      const colour = this._seriesColour(index);
      const state = this._hass?.states?.[series.entity];
      const percent = Number(state?.state);
      const span = series.window.end - series.window.start;

      let pts = (series.points || [])
        .filter(([t]) => Number.isFinite(t) && t >= series.window.start && t <= info.now);
      if (span > 2 * 86400000) pts = this._dailyPoints(pts);
      if (pts.length && pts[pts.length - 1][0] < info.now && Number.isFinite(percent)) {
        pts = [...pts, [info.now, percent]];
      }
      const pixels = pts.map(([t, v]) => [x(t), y(v)]);
      if (pixels.length > 1) {
        marks.push(`<path d="${this._smoothPath(pixels)}" fill="none" stroke="${colour}"`
          + ` stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
      }

      const estimate = this._estimatedHistory(series.window, info.now, pts, series.source);
      const estimatePixels = estimate.map(([t, v]) => [x(t), y(v)]);
      if (estimatePixels.length > 1) {
        marks.push(`<path d="${this._smoothPath(estimatePixels)}" fill="none" stroke="${colour}"`
          + ` stroke-width="2" stroke-dasharray="2 4" opacity="0.75" stroke-linecap="round"/>`);
      }

      const own = this._projectionFor(series.entity, series.window);
      if (own && own.projected !== null) {
        const projected = own.projected;
        // Average-pace line back to the window start, as the single card draws it.
        marks.push(`<line x1="${x(series.window.start).toFixed(1)}" y1="${y(0).toFixed(1)}"`
          + ` x2="${xNow.toFixed(1)}" y2="${y(percent).toFixed(1)}" stroke="${colour}"`
          + ` stroke-width="1.5" stroke-dasharray="3 4" opacity="0.55"/>`);

        // A blocked series holds flat until the higher limit renews; only then
        // does the forecast resume at this series' own pace.
        const resume = Math.min(
          Math.max(info.now, isFinite(own.resume) ? own.resume : info.now),
          series.window.end,
        );
        const xResume = x(resume);
        let x2 = Math.min(x(series.window.end), right);
        let y2 = y(projected);
        if (projected > yMax) {
          const rise = projected - percent;
          const cut = rise > 0 ? (yMax - percent) / rise : 1;
          x2 = Math.min(
            x(resume + Math.max(0, Math.min(1, cut)) * (series.window.end - resume)),
            right,
          );
          y2 = y(yMax);
        }
        if (resume > info.now + 1000) {
          marks.push(`<line x1="${xNow.toFixed(1)}" y1="${y(percent).toFixed(1)}"`
            + ` x2="${xResume.toFixed(1)}" y2="${y(percent).toFixed(1)}" stroke="${colour}"`
            + ` stroke-width="2" stroke-dasharray="6 4" stroke-linecap="round"/>`);
        }
        // Dashed, so a projection never reads as measured history.
        if (x2 > xResume + 1) {
          marks.push(`<line x1="${xResume.toFixed(1)}" y1="${y(percent).toFixed(1)}"`
            + ` x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${colour}"`
            + ` stroke-width="2" stroke-dasharray="6 4" stroke-linecap="round"/>`);
        }

        // Crossing marker where this series reaches the allowance.
        if (projected > 100) {
          const rise = projected - percent;
          const fraction = rise > 0 ? (100 - percent) / rise : 1;
          const tCross = resume
            + Math.max(0, Math.min(1, fraction)) * (series.window.end - resume);
          const xCross = Math.min(x(tCross), x2);
          marks.push(`<line x1="${xCross.toFixed(1)}" y1="${pad.t}" x2="${xCross.toFixed(1)}"`
            + ` y2="${pad.t + innerH}" stroke="${colour}" stroke-width="1"`
            + ` stroke-dasharray="4 4" opacity="0.45"/>`);
          marks.push(`<circle cx="${xCross.toFixed(1)}" cy="${y(100).toFixed(1)}" r="3.5" fill="${colour}"`
            + ` stroke="var(--card-background-color)" stroke-width="2"/>`);
        }

        marks.push(`<circle cx="${x2.toFixed(1)}" cy="${y2.toFixed(1)}" r="4" fill="${colour}"`
          + ` stroke="var(--card-background-color)" stroke-width="2"/>`);
        marks.push(`<text x="${(x2 - 6).toFixed(1)}" y="${Math.max(pad.t + 10, y2 - 10).toFixed(1)}"`
          + ` text-anchor="end" font-size="12" font-weight="600" fill="${colour}">`
          + `${Math.round(projected)}%</text>`);
      } else if (Number.isFinite(percent) && percent >= 100) {
        marks.push(`<text x="${(xNow + 8).toFixed(1)}" y="${(pad.t + 12).toFixed(1)}"`
          + ` font-size="12" font-weight="600" fill="${colour}">limit reached</text>`);
      }

      // A series whose window closes before the chart does resets inside the
      // view. Draw its next cycle in its own colour: the value holds until the
      // reset, drops straight down to zero there, and climbs again at the pace
      // it is averaging now.
      const resetAt = series.window.end;
      const room = window.end - resetAt;
      const axisSpan = window.end - window.start;
      const visible = Math.max(2 * 3600000, axisSpan * 0.02);
      if (Number.isFinite(percent) && resetAt > info.now + 60000 && room > visible) {
        const hasForecast = Boolean(own && own.projected !== null);
        const atReset = hasForecast
          ? Math.min(own.projected, yMax)
          : Math.min(percent, yMax);
        const xReset = x(resetAt);
        const yTop = y(atReset);
        const base = y(0);
        const height = base - yTop;
        if (height > 1) {
          // A small radius only softens the two corners; the drop itself stays
          // a 90 degree line at the reset.
          const radius = Math.min(5, height / 2);
          const hold = Math.max(0, xReset - xNow);
          const rTop = Math.min(radius, hold);
          let d;
          if (hasForecast) {
            // The forecast already reaches the reset, so the drop starts there.
            d = `M${xReset.toFixed(1)},${yTop.toFixed(1)}`;
          } else {
            // No forecast: hold the current value until the reset, then drop.
            d = `M${xNow.toFixed(1)},${yTop.toFixed(1)}`
              + ` L${(xReset - rTop).toFixed(1)},${yTop.toFixed(1)}`
              + ` Q${xReset.toFixed(1)},${yTop.toFixed(1)}`
              + ` ${xReset.toFixed(1)},${(yTop + rTop).toFixed(1)}`;
          }
          d += ` L${xReset.toFixed(1)},${(base - radius).toFixed(1)}`
            + ` Q${xReset.toFixed(1)},${base.toFixed(1)}`
            + ` ${(xReset + radius).toFixed(1)},${base.toFixed(1)}`;
          marks.push(`<path d="${d}" fill="none" stroke="${colour}"`
            + ` stroke-width="2" stroke-dasharray="6 4" stroke-linecap="round"/>`);

          const climbRate = own && isFinite(own.rate) ? own.rate : 0;
          // After its own reset the series is still blocked until the higher
          // limit renews, so the climb only starts then.
          const climbFrom = Math.max(resetAt, own?.blockedUntil ?? resetAt);
          if (climbRate > 0 && climbFrom < window.end) {
            const startX = climbFrom > resetAt ? x(climbFrom) : xReset + radius;
            if (climbFrom > resetAt) {
              marks.push(`<line x1="${(xReset + radius).toFixed(1)}" y1="${base.toFixed(1)}"`
                + ` x2="${startX.toFixed(1)}" y2="${base.toFixed(1)}"`
                + ` stroke="${colour}" stroke-width="2" stroke-dasharray="6 4"`
                + ` opacity="0.8" stroke-linecap="round"/>`);
            }
            const hours = Math.max(0, (window.end - climbFrom) / 3600000);
            const climb = Math.min(100, climbRate * hours);
            const xClimb = x(climbFrom + (climb / climbRate) * 3600000);
            if (climb >= 1 && xClimb > startX + 1) {
              marks.push(`<line x1="${startX.toFixed(1)}" y1="${base.toFixed(1)}"`
                + ` x2="${Math.min(xClimb, right).toFixed(1)}" y2="${y(climb).toFixed(1)}"`
                + ` stroke="${colour}" stroke-width="2" stroke-dasharray="6 4"`
                + ` opacity="0.8" stroke-linecap="round"/>`);
            }
          }
        }
      }

      if (Number.isFinite(percent)) {
        marks.push(`<circle cx="${xNow.toFixed(1)}" cy="${y(percent).toFixed(1)}" r="3.5" fill="${colour}"`
          + ` stroke="var(--card-background-color)" stroke-width="2"/>`);
      }
    });

    // No vertical "now" guide: each series already ends in a dot there, and the
    // chart carries enough dashed lines without it.
    return `<svg viewBox="0 0 ${width} ${geometry.height}" height="${geometry.height}"
        preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
      ${geometry.grid.join("")}
      ${marks.join("")}
    </svg>`;
  }

  _extraSeriesSvg(x, y, window) {
    return (this._extras || []).map((series, index) => {
      const colour = this._seriesColour(index + 1);
      const points = (series.points || [])
        .filter(([t]) => Number.isFinite(t))
        .map(([t, v]) => [x(t), y(v)]);
      if (!points.length) return "";
      const path = this._smoothPath(points);
      const dot = points[points.length - 1];
      return `<path d="${path}" fill="none" stroke="${colour}" stroke-width="2"`
        + ` stroke-linejoin="round" stroke-linecap="round"/>`
        + `<circle cx="${dot[0]}" cy="${dot[1]}" r="3.5" fill="${colour}"`
        + ` stroke="var(--card-background-color)" stroke-width="2"/>`;
    }).join("");
  }

  _svg(info, window) {
    if (!window || !info) {
      return `<div class="empty">No window data yet</div>`;
    }
    const width = Math.max(320, this.clientWidth || 500);
    // Normally 230. When a taller card in the same row stretches this one, the
    // chart is redrawn at the height it actually has instead of being scaled.
    const height = Math.max(230, Math.round(this._refs?.chart?.clientHeight || 0));
    const pad = { l: 44, r: 16, t: 12, b: 26 };
    const innerW = width - pad.l - pad.r;
    const innerH = height - pad.t - pad.b;

    const projected = info.projected !== null ? info.projected : info.percent;
    // Cap the axis: a bursty window can project 400 %, and letting the axis
    // follow it squashes the part of the line anyone actually reads. Usage
    // itself stays on top if it ever exceeds the cap.
    const peak = Math.max(info.percent, 100);
    const wanted = Math.max(peak, projected);
    const rounding = Math.max(150, Math.ceil(peak / 50) * 50);
    const yMax = Math.min(Math.max(100, Math.ceil(wanted / 50) * 50), rounding);
    const x = (ts) => pad.l + ((ts - window.start) / (window.end - window.start)) * innerW;
    const y = (v) => pad.t + innerH - (Math.max(0, Math.min(v, yMax)) / yMax) * innerH;
    const xEnd = x(window.end);
    const xNow = Math.min(x(info.now), xEnd);

    const grid = [];
    for (let v = 0; v <= yMax; v += 50) {
      const yy = y(v);
      grid.push(`<line x1="${pad.l}" y1="${yy}" x2="${width - pad.r}" y2="${yy}"
        stroke="var(--divider-color, rgba(128,128,128,.35))"
        stroke-width="${v === 0 ? 1 : 0.7}" opacity="${v === 0 ? 0.8 : 0.5}"/>`);
      grid.push(`<text x="${pad.l - 8}" y="${yy + 4}" text-anchor="end" font-size="11"
        fill="var(--secondary-text-color)">${v}%</text>`);
    }

    // The 100% threshold only needs a separate guide above the normal scale.
    if (yMax > 100) {
      grid.push(`<line x1="${pad.l}" y1="${y(100)}" x2="${width - pad.r}" y2="${y(100)}"
        stroke="var(--secondary-text-color)" stroke-width="1" stroke-dasharray="5 5" opacity="0.65"/>`);
    }

    // x labels: start, thirds, end. A window shorter than two days gets clock
    // times — four identical dates say nothing.
    const shortWindow = (window.end - window.start) <= 48 * 3600 * 1000;
    const ticks = [0, 1 / 3, 2 / 3, 1].map((f) => window.start + f * (window.end - window.start));
    ticks.forEach((tick) => {
      grid.push(`<text x="${x(tick)}" y="${height - 6}" text-anchor="middle" font-size="11"
        fill="var(--secondary-text-color)">${this._fmtTick(tick, shortWindow)}</text>`);
    });

    // Several accounts share one axis and are drawn identically; the single
    // series case keeps its richer treatment below.
    if ((this.config?.series?.length || 1) > 1) {
      return this._multiSvg(info, window, { x, y, xNow, yMax, pad, innerH, width, height, grid });
    }

    // real usage, clipped to the window and to now; long windows are drawn at
    // daily resolution like the console's own chart
    let points = (this._points || [])
      .filter(([t]) => t >= window.start && t <= info.now)
      .map(([t, v]) => [t, v]);
    if (window.end - window.start > 2 * 86400000) {
      points = this._dailyPoints(points);
    }
    // Keep estimates separate from recorder data and from the solid line.
    const estimated = this._estimatedHistory(window, info.now);
    if (points.length && points[points.length - 1][0] < info.now) {
      points.push([info.now, info.percent]);
    }
    const pixelPoints = points.map(([t, v]) => [x(t), y(v)]);
    const usagePath = this._smoothPath(pixelPoints);
    // The area under the usage line is filled solid, like the over-limit region
    // but in a much quieter tone — closing the same curve down to the baseline.
    const usageArea = pixelPoints.length > 1
      ? `${usagePath} L${pixelPoints[pixelPoints.length - 1][0].toFixed(1)},${y(0).toFixed(1)}`
        + ` L${pixelPoints[0][0].toFixed(1)},${y(0).toFixed(1)} Z`
      : "";
    const usageFill = usageArea
      ? `<path d="${usageArea}" fill="var(--line-usage)" fill-opacity="0.12"/>`
      : "";
    const estimatePixels = estimated.map(([t, v]) => [x(t), y(v)]);
    const estimatePath = this._smoothPath(estimatePixels);
    const estimateFill = estimatePixels.length > 1
      ? (() => {
        const area = `${estimatePath} L${estimatePixels[estimatePixels.length - 1][0].toFixed(1)},${y(0).toFixed(1)}`
          + ` L${estimatePixels[0][0].toFixed(1)},${y(0).toFixed(1)} Z`;
        return `<path d="${area}" fill="var(--line-usage)" fill-opacity="0.05"/>
          <path d="${area}" fill="url(#estimated-usage-hatch)" opacity="0.55"/>`;
      })()
      : "";
    const estimateLine = estimatePixels.length > 1
      ? `<path d="${estimatePath}" fill="none" stroke="var(--line-usage)"
           stroke-width="2" stroke-dasharray="2 4" stroke-linecap="round"/>`
      : "";
    const usage = points.length
      ? `<path d="${usagePath}" fill="none" stroke="var(--line-usage)"
           stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`
      : "";

    // Forecast from now to the reset, clipped where it leaves the capped axis:
    // drawing it to the top-right corner would misstate the slope.
    let forecast = "";
    let hatch = "";
    let pace = "";
    // While a higher limit is full the forecast holds flat, then resumes at
    // this window's pace when that limit renews.
    const resume = Math.min(Math.max(info.now, info.resume ?? info.now), window.end);
    const xResume = x(resume);
    const capped = info.projected !== null && projected > yMax;
    let xPlotEnd = xEnd;
    let yPlotEnd = info.projected !== null ? y(projected) : y(info.percent);
    if (capped) {
      const rise = projected - info.percent;
      const fraction = rise > 0 ? (yMax - info.percent) / rise : 1;
      xPlotEnd = xResume + Math.max(0, Math.min(1, fraction)) * (xEnd - xResume);
      yPlotEnd = y(yMax);
    }
    if (info.projected !== null) {
      // The forecast sits on the window's average-pace line, which starts at
      // 0 % when the window opened. Without that segment the line appears to
      // begin at the current point and looks flatter than the recent trend;
      // drawing it makes "you are using faster than the average" readable.
      pace = `<line x1="${x(window.start)}" y1="${y(0)}" x2="${xNow}" y2="${y(info.percent)}"
        stroke="var(--line-amber)" stroke-width="1.5"
        stroke-dasharray="3 4" opacity="0.75"/>`;
      const flat = resume > info.now + 1000
        ? `<line x1="${xNow}" y1="${y(info.percent)}" x2="${xResume.toFixed(1)}" y2="${y(info.percent)}"`
          + ` stroke="var(--line-amber)" stroke-width="2" stroke-linecap="round"/>`
        : "";
      const rise = xPlotEnd > xResume + 1
        ? `<line x1="${xResume.toFixed(1)}" y1="${y(info.percent)}" x2="${xPlotEnd.toFixed(1)}" y2="${yPlotEnd.toFixed(1)}"`
          + ` stroke="var(--line-amber)" stroke-width="2" stroke-linecap="round"/>`
        : "";
      forecast = flat + rise;
      // A faint wash under the stripes: on its own the hatch read lighter than
      // the solid green and orange areas around it.
      const hatchEdge = resume > info.now + 1000
        ? `${xNow.toFixed(1)},${y(info.percent).toFixed(1)} `
          + `${xResume.toFixed(1)},${y(info.percent).toFixed(1)} `
        : `${xNow.toFixed(1)},${y(info.percent).toFixed(1)} `;
      const hatchPoints = hatchEdge
        + `${xPlotEnd.toFixed(1)},${yPlotEnd.toFixed(1)} `
        + `${xPlotEnd.toFixed(1)},${y(0).toFixed(1)} ${xNow.toFixed(1)},${y(0).toFixed(1)}`;
      hatch = `<polygon points="${hatchPoints}" fill="var(--line-amber)" fill-opacity="0.05"/>
        <polygon points="${hatchPoints}" fill="url(#usage-hatch)" opacity="0.55"/>`;
    }

    // A second projection from the last tenth of the window, so the current
    // tempo can be compared with the long-term average forecast.
    let recentLine = "";
    const recent = this._recentForecast(window, info);
    if (recent) {
      const rise = recent.projected - info.percent;
      let xRecentEnd = xEnd;
      let yRecentEnd = y(recent.projected);
      if (recent.projected > yMax) {
        const fraction = rise > 0 ? (yMax - info.percent) / rise : 1;
        xRecentEnd = xNow + Math.max(0, Math.min(1, fraction)) * (xEnd - xNow);
        yRecentEnd = y(yMax);
      }
      recentLine = `<line class="recent" x1="${xNow.toFixed(1)}" y1="${y(info.percent).toFixed(1)}"`
        + ` x2="${xRecentEnd.toFixed(1)}" y2="${yRecentEnd.toFixed(1)}"/>`;
    }

    // The part of the forecast that sits above the allowance: the usage that
    // would happen after the limit is hit, shaded darker between the curve and
    // the 100 % line.
    // Where the drawn line crosses 100 %, taken from the line itself so the
    // guide stays consistent when the axis caps the projection.
    let xCross = null;
    if (info.projected !== null && projected > 100) {
      const rise = projected - info.percent;
      const fraction = rise > 0 ? (100 - info.percent) / rise : 1;
      xCross = Math.min(
        xResume + Math.max(0, Math.min(1, fraction)) * (xEnd - xResume),
        xPlotEnd,
      );
    }

    let overLimit = "";
    if (xCross !== null && xCross < xPlotEnd) {
      overLimit = `<polygon points="${xCross.toFixed(1)},${y(100).toFixed(1)} `
        + `${xPlotEnd.toFixed(1)},${yPlotEnd.toFixed(1)} ${xPlotEnd.toFixed(1)},${y(100).toFixed(1)}"
        fill="var(--usage-overlimit, #c46a00)" fill-opacity="0.26"/>`;
    }

    // A vertical guide separates elapsed usage from the forecast.
    const nowGuide = `<line x1="${xNow}" y1="${pad.t}" x2="${xNow}" y2="${pad.t + innerH}"
      stroke="var(--line-usage)" stroke-width="1" stroke-dasharray="4 4" opacity="0.55"/>`;
    // markers: now (green), limit crossing and window end (amber)
    const dots = [`<circle cx="${xNow}" cy="${y(info.percent)}" r="4"
      fill="var(--line-usage)" stroke="var(--card-background-color)" stroke-width="2"/>`];
    if (info.projected !== null) {
      if (xCross !== null) {
        dots.push(`<line x1="${xCross.toFixed(1)}" y1="${pad.t}" x2="${xCross.toFixed(1)}" y2="${pad.t + innerH}"
          stroke="var(--line-amber)" stroke-width="1" stroke-dasharray="4 4" opacity="0.55"/>`);
        dots.push(`<circle cx="${xCross.toFixed(1)}" cy="${y(100)}" r="4" fill="var(--line-amber)"
          stroke="var(--card-background-color)" stroke-width="2"/>`);
      }
      dots.push(`<circle cx="${xPlotEnd.toFixed(1)}" cy="${yPlotEnd.toFixed(1)}" r="4" fill="var(--line-amber)"
        stroke="var(--card-background-color)" stroke-width="2"/>`);
      dots.push(`<text x="${(xPlotEnd - 6).toFixed(1)}" y="${Math.max(pad.t + 10, yPlotEnd - 10).toFixed(1)}"
        text-anchor="end" font-size="12"
        font-weight="600" fill="var(--line-amber)">${Math.round(projected)}%</text>`);
    }

    return `<svg viewBox="0 0 ${width} ${height}" height="${height}" preserveAspectRatio="none"
        xmlns="http://www.w3.org/2000/svg">
      <defs>
        <pattern id="estimated-usage-hatch" width="7" height="7" patternTransform="rotate(45)"
          patternUnits="userSpaceOnUse">
          <line x1="0" y1="0" x2="0" y2="7" stroke="var(--line-usage)"
            stroke-width="1.2" opacity="0.32"/>
        </pattern>
        <pattern id="usage-hatch" width="7" height="7" patternTransform="rotate(45)"
          patternUnits="userSpaceOnUse">
          <line x1="0" y1="0" x2="0" y2="7" stroke="var(--line-amber)"
            stroke-width="1.2" opacity="0.32"/>
        </pattern>
      </defs>
      ${grid.join("")}
      ${estimateFill}
      ${usageFill}
      ${hatch}
      ${pace}
      ${forecast}
      ${recentLine}
      ${overLimit}
      ${estimateLine}
      ${this._extraSeriesSvg(x, y, window)}
      ${usage}
      ${nowGuide}
      ${dots.join("")}
    </svg>`;
  }
}

/* Styles for layout: swipe (one source per page).

   The layout is deliberately thin: each configured source is rendered by this
   same card in single-source mode, unchanged, and the outer element only slides
   between those pages. Nothing is approximated, so a page looks exactly like a
   normal one-source card — shading, "now" guide, forecast and legend included.

   Navigation: a horizontal drag/swipe, the dots, or the left/right arrow keys.
   The first and last pages are hard stops; the dots jump anywhere. */
const SWIPE_CSS = `
  :host {
    display: block;
    height: 100%;
    min-height: fit-content;
    --line-usage: #66bb6a;
    --line-usage: color-mix(in srgb, var(--success-color, #43a047) 75%, white);
  }
  ha-card { padding: 0; overflow: hidden; height: 100%; min-height: fit-content;
            box-sizing: border-box; display: flex; flex-direction: column; }
  .headline { padding: 14px 14px 0; flex: 0 0 auto; }
  .headline[hidden] { display: none; }
  .headline .title { font-size: 15px; font-weight: 600; color: var(--primary-text-color); }
  .headline .sub { margin-top: 2px; font-size: 12px; color: var(--secondary-text-color); }
  .stage { flex: 1 1 auto; overflow: hidden; touch-action: pan-y; user-select: none;
           -webkit-user-select: none; cursor: grab; outline: none; }
  .stage:active { cursor: grabbing; }
  .stage:focus-visible { box-shadow: inset 0 0 0 2px var(--primary-color); }
  .track { display: flex; align-items: stretch; height: 100%; will-change: transform; }
  .track.animate { transition: transform 220ms ease; }
  .page { flex: 0 0 100%; min-width: 0; height: 100%; }
  /* The outer ha-card owns the chrome; each inner page keeps only its padding. */
  .page > llm-subscription-limit-card {
    display: block;
    height: 100%;
    --ha-card-background: transparent;
    --ha-card-border-width: 0;
    --ha-card-border-radius: 0;
    --ha-card-box-shadow: none;
  }
  .dots { display: flex; justify-content: center; align-items: center; gap: 8px;
          padding: 2px 0 10px; }
  .dots[hidden] { display: none; }
  .dot { width: 8px; height: 8px; padding: 0; border: none; border-radius: 50%;
         background: var(--dot-colour, var(--secondary-text-color)); opacity: .3;
         cursor: pointer; transition: opacity .15s ease, transform .15s ease; }
  .dot:hover { opacity: .6; }
  .dot[aria-current="true"] { opacity: 1; transform: scale(1.2); }
`;

/* Editor: the stock form plus a free-text label for every selected series, so
   names are editable without YAML. Labels are stored in `names` by entity id. */
class UsageMeterCardEditor extends HTMLElement {
  setConfig(config) {
    this._config = config || {};
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  _render() {
    if (!this._config) return;
    const series = UsageMeterCard.seriesFrom(this._config);
    const extras = series.slice(1).map((item) => item.entity);
    const schema = [
      { name: "entity", required: true, selector: { entity: { domain: "sensor" } } },
      { name: "entities", selector: { entity: { domain: "sensor", multiple: true, reorder: true } } },
      {
        name: "layout",
        selector: {
          select: {
            options: [
              { value: "combined", label: "One combined chart" },
              { value: "swipe", label: "One source per page (swipe)" },
            ],
          },
        },
      },
      ...series.map((item) => ({
        name: `label__${item.entity}`,
        selector: { text: {} },
        label: `Label for ${item.entity}`,
      })),
      ...series.map((item) => ({
        name: `block__${item.entity}`,
        selector: { entity: { domain: "sensor" } },
        label: `Blocked by ${item.entity}`,
      })),
      { name: "title", selector: { text: {} } },
      { name: "subtitle", selector: { text: {} } },
    ];
    const data = {
      entity: this._config.entity || series[0]?.entity,
      entities: extras,
      layout: this._config.layout === "swipe" ? "swipe" : "combined",
      title: this._config.title || "",
      subtitle: this._config.subtitle || "",
    };
    series.forEach((item, index) => {
      const state = this._hass?.states?.[item.entity];
      data[`label__${item.entity}`] = this._config.names?.[item.entity]
        || this._config.series?.[index]?.name
        || "";
      data[`block__${item.entity}`] = this._config.blocked_by?.[item.entity] || "";
      if (state?.attributes?.friendly_name) {
        data[`__friendly__${item.entity}`] = state.attributes.friendly_name;
      }
    });

    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.computeLabel = (field) => {
        if (field.name?.startsWith("label__")) {
          const entity = field.name.slice("label__".length);
          const friendly = this._hass?.states?.[entity]?.attributes?.friendly_name;
          return friendly ? `Label for ${friendly}` : "Label";
        }
        if (field.name?.startsWith("block__")) return "Blocked by (optional)";
        const swipe = this._config?.layout === "swipe";
        return ({
          entity: swipe ? "First source" : "Primary usage sensor",
          entities: swipe ? "More sources" : "Also show",
          layout: "Multi-source layout",
          title: "Title",
          subtitle: "Subtitle",
        })[field.name];
      };
      this._form.computeHelper = (field) => (field.name === "layout"
        ? "With more than one source: one combined chart, or one source per page."
        : field.name?.startsWith("block__")
          ? "A limit that keeps this series flat while it is at 100 %, e.g. the monthly limit for a weekly series."
          : undefined);
      this._form.addEventListener("value-changed", (event) => this._changed(event));
      this.appendChild(this._form);
    }
    this._form.hass = this._hass;
    this._form.schema = schema;
    this._form.data = data;
  }

  _changed(event) {
    const value = { ...event.detail.value };
    const names = {};
    const blocked_by = {};
    for (const key of Object.keys(value)) {
      if (key.startsWith("label__")) {
        const entity = key.slice("label__".length);
        const label = String(value[key] || "").trim();
        if (label) names[entity] = label;
        delete value[key];
      } else if (key.startsWith("block__")) {
        const entity = key.slice("block__".length);
        const blocker = value[key];
        if (blocker && blocker !== entity) blocked_by[entity] = blocker;
        delete value[key];
      }
    }
    for (const key of Object.keys(value)) {
      if (key.startsWith("__friendly__")) delete value[key];
    }
    const entities = (Array.isArray(value.entities) ? value.entities : [])
      .filter((entity) => entity && entity !== value.entity);
    this._config = {
      type: "custom:llm-subscription-limit-card",
      entity: value.entity,
      entities,
      layout: value.layout === "swipe" ? "swipe" : "combined",
      names,
      ...(Object.keys(blocked_by).length ? { blocked_by } : {}),
      title: value.title || "",
      subtitle: value.subtitle || "",
    };
    this.dispatchEvent(new CustomEvent("config-changed", {
      detail: { config: this._config },
      bubbles: true,
      composed: true,
    }));
  }
}

customElements.define("llm-subscription-limit-card", UsageMeterCard);
customElements.define("llm-subscription-limit-card-editor", UsageMeterCardEditor);

/* Counts down to the integration's next poll.

   Deliberately dumb: the integration owns the schedule (it exposes a
   "Next refresh" timestamp sensor) and the refresh action (a button). This card
   only renders the difference and presses the button, so there is one source of
   truth and nothing to configure twice. */
const REFRESHED_MS = 1800;

class SubscriptionRefreshBadge extends HTMLElement {
  static getStubConfig(hass, entities = [], entitiesFallback = []) {
    const stamps = (id) => hass?.states?.[id]?.attributes?.device_class === "timestamp";
    const sensor = [...entities, ...entitiesFallback].find(
      (id) => id.startsWith("sensor.") && stamps(id)
    );
    const button = [...entities, ...entitiesFallback].find((id) => id.startsWith("button."));
    return { entity: sensor || "sensor.select_next_refresh", refresh_entity: button || "button.select_refresh_now" };
  }

  static getConfigForm() {
    return {
      schema: [
        {
          name: "entity",
          required: true,
          selector: { entity: { domain: "sensor", device_class: "timestamp" } },
        },
        { name: "refresh_entity", required: true, selector: { entity: { domain: "button" } } },
      ],
      computeLabel: (field) => ({
        entity: "Next refresh sensor",
        refresh_entity: "Refresh button",
      })[field.name],
      computeHelper: (field) => {
        if (field.name === "entity") {
          return "A timestamp sensor for when the next poll is due.";
        }
        return field.name === "refresh_entity" ? "Pressed when the badge is clicked." : undefined;
      },
    };
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  setConfig(config) {
    if (!config || !config.entity) {
      throw new Error(
        "llm-subscription-refresh-badge: 'entity' (next refresh timestamp sensor) is required"
      );
    }
    if (!config.refresh_entity) {
      throw new Error(
        "llm-subscription-refresh-badge: 'refresh_entity' (button) is required"
      );
    }
    this.config = { ...config };
    this._pending = false;
    this._pendingSince = 0;
    this._refreshedUntil = 0;
    this._render();
  }

  set hass(hass) {
    const previous = this._hass?.states?.[this.config.entity]?.state;
    this._hass = hass;
    const current = hass.states[this.config.entity]?.state;
    // A new timestamp means the poll landed: confirm it briefly, then count down.
    if (this._pending && current !== previous) {
      this._pending = false;
      this._refreshedUntil = Date.now() + REFRESHED_MS;
    }
    this._render();
  }

  connectedCallback() {
    // Fast enough to catch the confirmation window; identical renders are skipped.
    this._timer = setInterval(() => this._render(), 500);
    if (!this._clickBound) {
      this._clickBound = true;
      this.addEventListener("click", () => this._refreshNow());
    }
  }

  disconnectedCallback() {
    clearInterval(this._timer);
  }

  async _refreshNow() {
    if (!this._hass) return;
    this._pending = true;
    this._pendingSince = Date.now();
    this._render();
    try {
      await this._hass.callService("button", "press", {
        entity_id: this.config.refresh_entity,
      });
    } catch (error) {
      this._pending = false;
      this._render();
      throw error;
    }
  }

  _status() {
    if (Date.now() < (this._refreshedUntil || 0)) return "Refreshed";
    const state = this._hass?.states?.[this.config.entity];
    if (!state) return "Next refresh sensor not found";
    const due = Date.parse(state.state);
    if (!Number.isFinite(due)) return "Waiting for the first poll";
    const left = due - Date.now();
    if (left > 0) {
      const minutes = Math.floor(left / 60000);
      const seconds = Math.floor((left % 60000) / 1000);
      return `Refreshing in ${minutes}:${String(seconds).padStart(2, "0")}`;
    }
    return this._pending ? "Refreshing…" : "Due now";
  }

  _render() {
    if (!this.config) return;
    // Give up waiting if a press never produced a new timestamp.
    if (this._pending && Date.now() - (this._pendingSince || 0) > 30000) {
      this._pending = false;
    }
    const confirming = Date.now() < (this._refreshedUntil || 0);
    const text = this._status();
    const html = `
      <style>
        :host { display: block; cursor: pointer; }
        ha-card { transition: opacity .15s ease; }
        ha-card:hover { opacity: .92; }
        /* centred, and only as wide as its own text */
        ha-card { display: flex; justify-content: center; align-items: center;
                  gap: 8px; width: fit-content; margin: 0 auto;
                  padding: 5px 14px; font-size: 12px;
                  color: var(--secondary-text-color);
                  background: color-mix(in srgb, var(--card-background-color) 80%, transparent);
                  border-radius: 999px; box-shadow: none; border: none;
                  backdrop-filter: blur(6px); }
        .dot { width: 7px; height: 7px; border-radius: 50%;
               background: var(--line-amber, #f0b429); opacity: .8; }
        .dot.ok { background: var(--success-color, #43a047); opacity: 1; }
        /* A short, obvious acknowledgement that the press did something. */
        @keyframes badge-pop {
          0% { transform: scale(.82); opacity: 0; }
          60% { transform: scale(1.08); opacity: 1; }
          100% { transform: scale(1); opacity: 1; }
        }
        .label { display: inline-block; }
        .label.ok { color: var(--success-color, #43a047); font-weight: 600;
                    animation: badge-pop 280ms ease-out; }
      </style>
      <ha-card title="Click to refresh now"><span class="dot${confirming ? " ok" : ""}"></span><span class="label${confirming ? " ok" : ""}">${text}</span></ha-card>`;
    if (html !== this._html) {
      this._html = html;
      this.shadowRoot.innerHTML = html;
    }
  }
}

customElements.define("llm-subscription-refresh-badge", SubscriptionRefreshBadge);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "llm-subscription-limit-card",
  name: "LLM subscription limit",
  description: "Usage history and projected subscription limits",
  documentationURL: "https://github.com/y-decimal/ha-llm-subscription-limit-card",
});
window.customCards.push({
  type: "llm-subscription-refresh-badge",
  name: "Subscription refresh badge",
  description: "Shows when the usage sensors poll next; click to refresh now",
  documentationURL: "https://github.com/y-decimal/ha-llm-subscription-limit-card",
});
