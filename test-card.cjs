const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const registry = new Map();
const context = {
  HTMLElement: class {},
  customElements: { define: (name, value) => registry.set(name, value) },
  window: {},
  CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
  console,
};
vm.runInNewContext(fs.readFileSync("ha-llm-subscription-limit-card.js", "utf8"), context);
const Card = registry.get("llm-subscription-limit-card");
assert.ok(Card);
assert.equal(registry.has("usage-meter-card"), false);
assert.ok(Card.getConfigElement, "the card supplies a custom editor");
const hass = { states: { "sensor.go": { attributes: { resets_at: "2026-12-01T00:00:00Z" } } } };
assert.equal(Card.getStubConfig(hass, ["sensor.go"], []).entity, "sensor.go");
assert.equal(context.window.customCards[0].type, "llm-subscription-limit-card");
const card = Object.create(Card.prototype);
const day = 86400000;
const window = { start: 1000000, end: 1000000 + 10 * day };
card._points = [[window.start + 4 * day, 32], [window.start + 5 * day, 40]];
const original = JSON.stringify(card._points);
const estimate = card._estimatedHistory(window, window.start + 6 * day);
assert.equal(estimate[0][0], window.start);
assert.equal(estimate[0][1], 0);
assert.equal(estimate.at(-1)[0], card._points[0][0]);
assert.equal(estimate.at(-1)[1], 32);
assert.equal(JSON.stringify(estimate), JSON.stringify(card._estimatedHistory(window, window.start + 6 * day)));
assert.equal(JSON.stringify(card._points), original, "recorded points must remain untouched");
for (let i = 1; i < estimate.length; i++) {
  assert.ok(estimate[i][0] > estimate[i - 1][0]);
  assert.ok(estimate[i][1] >= estimate[i - 1][1] && estimate[i][1] <= 32);
}
assert.notEqual(estimate[1][1], 8, "intermediate points should have a small variation");
card._points = [];
assert.equal(card._estimatedHistory(window, window.start + 6 * day).length, 0);
card._points = [[window.start + 60 * 1000, 5]];
assert.equal(card._estimatedHistory(window, window.start + 6 * day).length, 0);
card._pointsSource = "statistics";
card._points = [[window.start, 0], [window.start + 3600000, 3]];
assert.equal(card._estimatedHistory(window, window.start + 6 * day).length, 0,
  "a statistics bucket exactly at the window start is recorded history");
card._points = [[window.start + 40 * 60000, 5]];
assert.equal(card._estimatedHistory(window, window.start + 6 * day).length, 0,
  "an hourly bucket less than one hour after start does not establish a gap");
card._points = [[window.start + 3600000, 5]];
assert.ok(card._estimatedHistory(window, window.start + 6 * day).length,
  "a full missing hourly bucket remains estimated");
card._pointsSource = "history";
card._points = [[window.start + 40 * 60000, 5]];
assert.ok(card._estimatedHistory(window, window.start + 6 * day).length,
  "hourly statistics tolerance must not suppress a raw-history gap");
card._points = [[window.start + 4 * day, 32], [window.start + 5 * day, 40]];
card.clientWidth = 500;
const svg = card._svg({ percent: 40, projected: null, now: window.start + 6 * day }, window);
assert.doesNotMatch(svg, /stroke-dasharray="5 5"/);
const projectedSvg = card._svg({ percent: 40, projected: 120, now: window.start + 6 * day }, window);
assert.match(projectedSvg, /stroke-dasharray="5 5"/);
assert.match(svg, /stroke-dasharray="2 4"/);
assert.match(svg, /fill-opacity="0.05"/);
assert.match(svg, /fill="url\(#estimated-usage-hatch\)" opacity="0.55"/);
assert.match(svg, /stroke="var\(--line-usage\)" stroke-width="1" stroke-dasharray="4 4" opacity="0.55"/);

const Badge = registry.get("llm-subscription-refresh-badge");
assert.ok(Badge, "refresh badge element must be registered");
assert.equal(
  JSON.stringify(Array.from(Badge.getConfigForm().schema, (field) => field.name)),
  '["entity","refresh_entity"]'
);
assert.equal(context.window.customCards[1].type, "llm-subscription-refresh-badge");

const badge = Object.create(Badge.prototype);
badge.shadowRoot = { innerHTML: "" };
assert.throws(() => badge.setConfig({}), /entity/);
assert.throws(() => badge.setConfig({ entity: "sensor.next" }), /refresh_entity/);

const due = new Date(Date.now() + 90 * 1000).toISOString();
badge.setConfig({ entity: "sensor.next", refresh_entity: "button.refresh" });
badge._hass = { states: { "sensor.next": { state: due, attributes: {} } } };
assert.match(badge._status(), /^Refreshing in 1:[0-9]{2}$/);
badge._hass = { states: { "sensor.next": { state: "unavailable", attributes: {} } } };
assert.equal(badge._status(), "Waiting for the first poll");
badge._hass = { states: {} };
assert.equal(badge._status(), "Next refresh sensor not found");
badge._hass = { states: { "sensor.next": { state: new Date(Date.now() - 5000).toISOString(), attributes: {} } } };
assert.equal(badge._status(), "Due now");
badge._pending = true;
assert.equal(badge._status(), "Refreshing…");
badge._refreshedUntil = Date.now() + 1000;
assert.equal(badge._status(), "Refreshed", "confirmation wins over the countdown");
badge._refreshedUntil = 0;

// A changed timestamp ends the pending state without any timer.
badge._hass = { states: { "sensor.next": { state: due, attributes: {} } } };
badge._pending = true;
const set = Object.getOwnPropertyDescriptor(Badge.prototype, "hass").set;
set.call(badge, { states: { "sensor.next": { state: new Date(Date.now() + 60 * 1000).toISOString(), attributes: {} } } });
assert.equal(badge._pending, false);
assert.ok(badge._refreshedUntil > Date.now(), "a landed poll shows the confirmation");

// Multi-source: one primary plus extra series on a shared axis.
const multi = Object.create(Card.prototype);
multi.setConfig = Card.prototype.setConfig;
multi.attachShadow = () => ({ innerHTML: "" });
multi.shadowRoot = { innerHTML: "" };
multi.setConfig({ entities: ["sensor.a", "sensor.b"] });
assert.equal(multi.config.entity, "sensor.a", "first entity is primary");
assert.equal(JSON.stringify(multi.config.entities), '["sensor.a","sensor.b"]');
assert.throws(() => Object.create(Card.prototype).setConfig({}), /entity/);

const mstart = Date.UTC(2026, 11, 1), mend = mstart + 10 * day;
multi._hass = { states: {
  "sensor.a": { state: "40", attributes: { resets_at: new Date(mend).toISOString(), window_started_at: new Date(mstart).toISOString() } },
  "sensor.b": { state: "12", attributes: { resets_at: new Date(mend).toISOString(), window_started_at: new Date(mstart).toISOString(), friendly_name: "Backup usage" } },
} };
multi._points = [[mstart + 4 * day, 32], [mstart + 6 * day, 40]];
multi._pointsSource = "statistics";
multi._extras = [{ entity: "sensor.b", points: [[mstart + 4 * day, 8], [mstart + 6 * day, 12]], window: { start: mstart, end: mend } }];
multi.clientWidth = 700;
multi._extras = [{ entity: "sensor.b", points: [[mstart + 4 * day, 8], [mstart + 6 * day, 12]], source: "statistics", window: { start: mstart, end: mend } }];
const ms = multi._svg({ percent: 40, projected: null, now: mstart + 6 * day }, { start: mstart, end: mend });
assert.match(ms, /#1e88e5/, "extra series uses the palette colour");
assert.match(ms, /fill="none" stroke="#1e88e5"/, "extra series is drawn as a line");
assert.match(ms, /stroke="var\(--line-usage\)"/, "primary is drawn in the same style");
assert.doesNotMatch(ms, /usage-hatch/, "multi mode has no hatch or shaded areas");
assert.doesNotMatch(
  ms,
  /stroke="var\(--secondary-text-color\)" stroke-width="1" stroke-dasharray="4 4"/,
  "multi mode draws no vertical now guide"
);
assert.doesNotMatch(ms, /--usage-overlimit/, "multi mode has no over-limit wedge");
assert.ok(
  /stroke="#1e88e5" stroke-width="2" stroke-dasharray="6 4"/.test(ms),
  "forecast is dashed so it cannot be mistaken for history"
);
assert.ok(
  /stroke="#1e88e5" stroke-width="1.5" stroke-dasharray="3 4"/.test(ms),
  "every series draws its own average-pace line"
);
const seriesSvg = multi._extraSeriesSvg((t) => t, (v) => v, { start: mstart, end: mend });
assert.match(seriesSvg, /#1e88e5/);
multi._extras = [];
assert.equal(multi._extraSeriesSvg((t) => t, (v) => v, { start: mstart, end: mend }), "", "no extras, no extra paths");

// Labels: shared words are stripped; an explicit name always wins.
const stub = () => ({ textContent: "", innerHTML: "", hidden: false, className: "" });
const lab = Object.create(Card.prototype);
lab.shadowRoot = { innerHTML: "", querySelector: stub };
lab.setConfig({ entities: ["sensor.a", "sensor.b"] });
lab._hass = { states: {
  "sensor.a": { state: "1", attributes: { friendly_name: "OpenCode Go Monthly usage" } },
  "sensor.b": { state: "2", attributes: { friendly_name: "OpenCode Backup Monthly usage" } },
} };
assert.equal(JSON.stringify(lab._labels()), '["OpenCode Go","OpenCode Backup"]');
lab._hass.states["sensor.b"].attributes.friendly_name = "Something else";
assert.equal(JSON.stringify(lab._labels()), '["OpenCode Go Monthly usage","Something else"]');
lab.setConfig({ entities: [{ entity: "sensor.a", name: "Main" }, "sensor.b"] });
assert.equal(lab._labels()[0], "Main", "explicit name wins");
assert.equal(lab._seriesColour(0), "var(--line-usage)", "primary keeps the usage colour");
assert.equal(lab._seriesColour(1), "#1e88e5");

// `entity` is the primary, `entities` adds series; list-only still works.
const mixed = Object.create(Card.prototype);
mixed.shadowRoot = { innerHTML: "", querySelector: stub };
mixed.setConfig({ entity: "sensor.a", entities: ["sensor.b", { entity: "sensor.c", name: "Third" }] });
assert.equal(mixed.config.entity, "sensor.a");
assert.equal(JSON.stringify(mixed.config.entities), '["sensor.a","sensor.b","sensor.c"]');
assert.equal(mixed.config.series[2].name, "Third");
mixed.setConfig({ entity: "sensor.a", entities: ["sensor.a", "sensor.b"] });
assert.equal(mixed.config.entities.length, 2, "primary is not duplicated when listed again");

// names{} wins over series names and friendly names, and only for its entity.
const named = Card.seriesFrom({
  entity: "sensor.a",
  entities: ["sensor.b", { entity: "sensor.c", name: "From list" }],
  names: { "sensor.a": "Main account", "sensor.b": "  " },
});
assert.equal(named[0].name, "Main account");
assert.equal(named[1].name, undefined, "a blank label falls back to the friendly name");
assert.equal(named[2].name, "From list");
assert.equal(named.length, 3);

// The editor element is registered and maps label fields back into names.
const Editor = registry.get("llm-subscription-limit-card-editor");
assert.ok(Editor, "editor element must be registered");
const editor = Object.create(Editor.prototype);
editor._config = { entity: "sensor.a", entities: ["sensor.b"], names: {} };
const changed = [];
editor.dispatchEvent = (event) => changed.push(event.detail.config);
editor._changed({ detail: { value: {
  entity: "sensor.a", entities: ["sensor.b"], title: "T", subtitle: "S",
  "label__sensor.a": "Main", "label__sensor.b": "Backup", "__friendly__sensor.a": "x",
} } });
assert.equal(changed[0].names["sensor.a"], "Main");
assert.equal(changed[0].names["sensor.b"], "Backup");
assert.equal(JSON.stringify(changed[0].entities), '["sensor.b"]');
assert.equal(changed[0].layout, "combined", "the layout defaults to combined");
assert.equal(changed[0].type, "custom:llm-subscription-limit-card");
assert.equal("label__sensor.a" in changed[0], false, "label keys are not left in the config");
editor._config = { entity: "sensor.a", entities: ["sensor.b"], names: {}, layout: "swipe" };
editor._changed({ detail: { value: {
  entity: "sensor.a", entities: ["sensor.b"], layout: "swipe", title: "", subtitle: "",
} } });
assert.equal(changed[1].layout, "swipe", "the editor preserves the swipe layout");
editor._changed({ detail: { value: {
  entity: "sensor.a", entities: ["sensor.b"], title: "", subtitle: "",
  "block__sensor.a": "sensor.monthly", "block__sensor.b": "",
} } });
assert.equal(changed[2].blocked_by["sensor.a"], "sensor.monthly");
assert.equal("sensor.b" in changed[2].blocked_by, false, "an empty blocker is dropped");
assert.equal("block__sensor.a" in changed[2], false, "blocker fields are not left in the config");
assert.equal("blocked_by" in changed[1], false, "no blocker map when none is set");

// The y axis stops at 150 % however wild the projection is.
const scaled = Object.create(Card.prototype);
scaled.shadowRoot = { innerHTML: "", querySelector: stub };
scaled.setConfig({ entity: "sensor.a" });
scaled._hass = { states: {
  "sensor.a": { state: "71", attributes: { resets_at: new Date(mend).toISOString(), window_started_at: new Date(mstart).toISOString() } },
} };
scaled._points = [];
scaled._extras = [];
scaled.clientWidth = 700;
const wild = scaled._svg(
  { percent: 71, projected: 452, now: mstart + 4 * day, eta: mstart + 5 * day },
  { start: mstart, end: mend },
);
assert.match(wild, />150%</, "axis tops out at 150 %");
assert.match(wild, /--usage-overlimit/, "the over-limit wedge is still drawn");
// The forecast stops where it leaves the capped axis instead of flattening to the corner.
const forecastLine = wild.split('stroke="var(--line-amber)" stroke-width="2"')[0].split('<line ').pop();
const coords = forecastLine.match(/x1="([\d.]+)" y1="[\d.]+" x2="([\d.]+)" y2="([\d.]+)"/);
assert.ok(coords, "forecast line present");
assert.ok(Number(coords[2]) < 684, "clipped before the window end (xEnd = 684)");
assert.equal(Number(coords[3]), 12, "ends on the plot's top edge");
assert.doesNotMatch(wild, />500%</);
assert.doesNotMatch(wild, />450%</);
const calm = scaled._svg(
  { percent: 40, projected: 80, now: mstart + 4 * day, eta: null },
  { start: mstart, end: mend },
);
assert.match(calm, />100%</);
assert.doesNotMatch(calm, />150%</, "a calm window keeps its own scale");

// The recent-pace line always covers the last 24 hours, so a month and a week
// measure the same horizon instead of a tenth of their own length.
const recent = Object.create(Card.prototype);
recent.shadowRoot = { innerHTML: "", querySelector: stub };
recent.setConfig({ entity: "sensor.a" });
const rNow = Date.now();
const rStart = rNow - 20 * day;
const rEnd = rNow + 10 * day;
recent._hass = { states: {
  "sensor.a": { state: "60", attributes: {
    window_started_at: new Date(rStart).toISOString(),
    resets_at: new Date(rEnd).toISOString(),
  } },
} };
recent._points = [
  [rStart, 0], [rStart + 10 * day, 30], [rStart + 17 * day, 31],
  [rStart + 19.5 * day, 55], [rStart + 19.9 * day, 58],
];
recent._pointsSource = "history";
recent.clientWidth = 700;
const rWindow = recent._windowFor("sensor.a");
const rInfo = recent._projectionFor("sensor.a", rWindow);
assert.ok(rInfo.projected < 100, "the long-term forecast is calmer than the recent burst");
const rRecent = recent._recentForecast(rWindow, rInfo);
assert.ok(rRecent, "a recent pace is available");
assert.ok(Math.abs(rRecent.rate * 24 - 10) < 0.1, "the last day, not the whole window, sets the recent rate");
assert.ok(rRecent.projected > rInfo.projected, "the recent projection is steeper than the forecast");
assert.equal(recent._recentForecast(rWindow, { ...rInfo, blockedUntil: rNow + day }), null,
  "a blocked series has no recent projection");
recent._points = [[rStart + 10 * day, 30]];
assert.equal(recent._recentForecast(rWindow, rInfo), null,
  "a single point in the last day is not a pace");
recent._points = [
  [rStart, 0], [rStart + 10 * day, 30], [rStart + 17 * day, 31],
  [rStart + 19.5 * day, 55], [rStart + 19.9 * day, 58],
];
const recentSvg = recent._svg(rInfo, { start: rStart, end: rEnd });
assert.match(recentSvg, /class="recent"/, "the recent projection is drawn as its own dashed line");
assert.match(recentSvg, /class="recent"[^>]*y2="12\.0"/, "the recent line stops at the capped axis");
recent._points = [[rStart + 10 * day, 30]];
assert.doesNotMatch(recent._svg(rInfo, { start: rStart, end: rEnd }), /class="recent"/,
  "no line without a recent window of data");

// A young window measured a tenth of itself before v0.9.3, which on a month
// was the whole elapsed time; the fixed day makes it independent of window age.
const young = Object.create(Card.prototype);
young.shadowRoot = { innerHTML: "", querySelector: stub };
young.setConfig({ entity: "sensor.a" });
const yNow = Date.now();
const yStart = yNow - 4 * day;
const yEnd = yStart + 31 * day;
young._hass = { states: { "sensor.a": { state: "44", attributes: {
  window_started_at: new Date(yStart).toISOString(),
  resets_at: new Date(yEnd).toISOString(),
} } } };
young._points = [
  [yStart, 0], [yStart + 2 * day, 10], [yStart + 3.5 * day, 20], [yNow, 44],
];
young._pointsSource = "history";
const yWindow = young._windowFor("sensor.a");
const yInfo = young._projectionFor("sensor.a", yWindow);
const yRecent = young._recentForecast(yWindow, yInfo);
assert.ok(yRecent, "a young window still has a recent pace");
assert.ok(Math.abs(yRecent.rate * 24 - 48) < 0.5,
  "a young window measures its last day, not its whole history");
assert.ok(Math.abs(yRecent.from - (yNow - day)) < 5000,
  "the slice starts a day back even when the window is four days old");

// The axis spans every source: earliest start, latest reset.
const axis = Object.create(Card.prototype);
axis.shadowRoot = { innerHTML: "", querySelector: stub };
axis.setConfig({ entities: ["sensor.a", "sensor.b"] });
const mon = Date.UTC(2026, 11, 1), tue = Date.UTC(2026, 11, 2);
axis._hass = { states: {
  "sensor.a": { state: "10", attributes: { window_started_at: new Date(tue).toISOString(), resets_at: new Date(tue + 6 * day).toISOString() } },
  "sensor.b": { state: "20", attributes: { window_started_at: new Date(mon).toISOString(), resets_at: new Date(mon + 8 * day).toISOString() } },
} };
const spanned = axis._window();
assert.equal(spanned.start, mon, "axis starts at the earliest window");
assert.equal(spanned.end, mon + 8 * day, "axis ends at the latest reset");
assert.equal(axis._windowFor("sensor.a").start, tue, "each source keeps its own window");

// A source that already hit its limit names its own renewal, not the shared end.
const rows = Object.create(Card.prototype);
rows.shadowRoot = { innerHTML: "", querySelector: stub };
rows.setConfig({ entities: ["sensor.a", "sensor.b"] });
const base = Date.now();
const resetA = base + 5 * day;
const resetB = base + 40 * day;
rows._hass = { states: {
  "sensor.a": { state: "100", attributes: { window_started_at: new Date(base - 2 * day).toISOString(), resets_at: new Date(resetA).toISOString() } },
  "sensor.b": { state: "10", attributes: { window_started_at: new Date(base - day).toISOString(), resets_at: new Date(resetB).toISOString() } },
} };
const ownA = rows._windowFor("sensor.a");
const phrase = rows._statusFor(rows._projectionFor("sensor.a", ownA), ownA);
assert.equal(phrase.warn, true);
assert.equal(phrase.text, `Limit reached — ${rows._resetPhrase(ownA, Date.now()).verb.toLowerCase()} ${rows._resetPhrase(ownA, Date.now()).detail}`);
assert.match(phrase.text, new RegExp(rows._fmtDate(resetA)), "uses the source's own reset, not the axis end");
assert.equal(rows._window().end, resetB, "axis still spans to the latest reset");

// A series projected past 100 % must render its crossing guide (regression:
// an undefined innerH threw here and blanked the whole card).
const over = Object.create(Card.prototype);
over.shadowRoot = { innerHTML: "", querySelector: stub };
over.setConfig({ entity: "sensor.a", entities: ["sensor.b"] });
over._hass = { states: {
  "sensor.a": { state: "90", attributes: { window_started_at: new Date(mstart).toISOString(), resets_at: new Date(mend).toISOString(), projected_percent: 115 } },
  "sensor.b": { state: "11", attributes: { window_started_at: new Date(mstart).toISOString(), resets_at: new Date(mend).toISOString() } },
} };
over._points = [[mstart, 0], [mstart + 6 * day, 90]];
over._pointsSource = "statistics";
over._extras = [{ entity: "sensor.b", points: [[mstart, 0], [mstart + 4 * day, 11]], source: "statistics", window: { start: mstart, end: mend } }];
over.clientWidth = 700;
let overSvg;
assert.doesNotThrow(() => {
  overSvg = over._svg({ percent: 90, projected: 115, now: mstart + 6 * day, eta: mstart + 8 * day }, { start: mstart, end: mend });
}, "multi renderer handles a projection above 100 %");
assert.match(overSvg, /stroke-dasharray="4 4"/, "crossing guide drawn per series");

// A source that resets before the axis ends gets its next cycle: a drop to zero
// at the reset, then a dashed climb at the pace it is averaging now.
const cycle = Object.create(Card.prototype);
cycle.shadowRoot = { innerHTML: "", querySelector: stub };
cycle.setConfig({ entity: "sensor.a", entities: ["sensor.b"] });
const cycleStart = base - 2 * day;
const cycleStates = (resetForA) => ({ states: {
  "sensor.a": { state: "100", attributes: {
    window_started_at: new Date(cycleStart).toISOString(),
    resets_at: new Date(resetForA).toISOString(),
  } },
  "sensor.b": { state: "10", attributes: {
    window_started_at: new Date(base - day).toISOString(),
    resets_at: new Date(resetB).toISOString(),
  } },
} });
cycle._hass = cycleStates(resetA);
cycle._points = [];
cycle._pointsSource = "history";
cycle._extras = [{ entity: "sensor.b", points: [], source: "history",
  window: { start: base - day, end: resetB } }];
cycle.clientWidth = 700;
const cycleSvg = cycle._svg(
  { percent: 100, projected: null, now: base },
  { start: cycleStart, end: resetB },
);
assert.match(cycleSvg, /<path d="M/, "a reset inside the axis draws a drop to zero");
assert.match(cycleSvg, /opacity="0.8"/, "the climb after the reset is drawn");

cycle._hass = cycleStates(resetB);
const sameSvg = cycle._svg(
  { percent: 100, projected: null, now: base },
  { start: cycleStart, end: resetB },
);
assert.doesNotMatch(sameSvg, /<path d="M/,
  "no reset marker when the window ends with the axis");

// A series blocked by a higher limit holds flat: it cannot grow into a limit
// that its provider has already exhausted.
const held = Object.create(Card.prototype);
held.shadowRoot = { innerHTML: "", querySelector: stub };
held.setConfig({
  entity: "sensor.weekly",
  entities: ["sensor.backup"],
  blocked_by: { "sensor.weekly": "sensor.monthly" },
});
assert.equal(held.config.blocked_by["sensor.weekly"], "sensor.monthly");
const heldStart = base - 2 * day;
const weeklyReset = base + 5 * day;
const heldStates = (monthlyPercent, monthlyReset = base + 9 * day) => ({ states: {
  "sensor.weekly": { state: "71", attributes: {
    window_started_at: new Date(heldStart).toISOString(),
    resets_at: new Date(weeklyReset).toISOString(),
    friendly_name: "OpenCode Go Weekly usage",
  } },
  "sensor.backup": { state: "0", attributes: {
    window_started_at: new Date(heldStart).toISOString(),
    resets_at: new Date(base + 40 * day).toISOString(),
  } },
  "sensor.monthly": { state: String(monthlyPercent), attributes: {
    window_started_at: new Date(heldStart).toISOString(),
    resets_at: new Date(monthlyReset).toISOString(),
    friendly_name: "OpenCode Go Monthly usage",
  } },
} });

held._hass = heldStates(100);
const heldInfo = held._projectionFor("sensor.weekly", held._windowFor("sensor.weekly"));
assert.equal(heldInfo.projected, 71, "a blocked series cannot grow before its reset");
assert.equal(heldInfo.blockedUntil, base + 9 * day);
assert.equal(heldInfo.blockedBy, "sensor.monthly");
assert.match(
  held._statusFor(heldInfo, held._windowFor("sensor.weekly")).text,
  /^Blocked until .* — OpenCode Go Monthly is full$/,
  "the status names the limit that holds the series",
);

// Not full means no block.
held._hass = heldStates(70);
const freeInfo = held._projectionFor("sensor.weekly", held._windowFor("sensor.weekly"));
assert.ok(freeInfo.projected > 71, "below the limit the pace still applies");
assert.equal(freeInfo.blockedUntil, undefined);

// If the blocking limit renews before this window ends, the line holds and
// only then resumes, at this series' own pace.
const lateReset = base + 3 * day;
held._hass = heldStates(100, lateReset);
const lateInfo = held._projectionFor("sensor.weekly", held._windowFor("sensor.weekly"));
assert.equal(lateInfo.resume, lateReset);
assert.ok(lateInfo.projected > 100, "after the block lifts the projection climbs again");
assert.ok(lateInfo.eta > lateReset, "the crossing is after the block lifts");

// The combined renderer draws the flat hold and never a crossing while blocked.
held._hass = heldStates(100);
held._points = [[heldStart, 0], [base, 71]];
held._pointsSource = "history";
held._extras = [{ entity: "sensor.backup", points: [], source: "history",
  window: held._windowFor("sensor.backup") }];
held.clientWidth = 700;
const heldWindow = { start: heldStart, end: base + 40 * day };
const flatInfo = held._projectionFor("sensor.weekly", held._windowFor("sensor.weekly"));
const flatSvg = held._svg(flatInfo, heldWindow);
assert.match(flatSvg,
  /<line x1="[\d.]+" y1="([\d.]+)" x2="[\d.]+" y2="\1" stroke="var\(--line-usage\)" stroke-width="2" stroke-dasharray="6 4"/,
  "the forecast is a flat dashed line while blocked");
assert.doesNotMatch(flatSvg, /stroke-dasharray="4 4"/,
  "a blocked series never draws a limit-crossing guide");

// After its own reset the series stays at zero until the higher limit renews.
const blockedCycle = Object.create(Card.prototype);
blockedCycle.shadowRoot = { innerHTML: "", querySelector: stub };
blockedCycle.setConfig({
  entity: "sensor.weekly",
  entities: ["sensor.backup"],
  blocked_by: { "sensor.weekly": "sensor.monthly" },
});
const cycleReset = base + 2 * day;
const cycleUnblock = base + 4 * day;
blockedCycle._hass = { states: {
  "sensor.weekly": { state: "71", attributes: {
    window_started_at: new Date(heldStart).toISOString(),
    resets_at: new Date(cycleReset).toISOString(),
  } },
  "sensor.monthly": { state: "100", attributes: {
    window_started_at: new Date(heldStart).toISOString(),
    resets_at: new Date(cycleUnblock).toISOString(),
  } },
  "sensor.backup": { state: "10", attributes: {
    window_started_at: new Date(heldStart).toISOString(),
    resets_at: new Date(base + 10 * day).toISOString(),
  } },
} };
blockedCycle._points = [];
blockedCycle._pointsSource = "history";
blockedCycle._extras = [{ entity: "sensor.backup", points: [], source: "history",
  window: blockedCycle._windowFor("sensor.backup") }];
blockedCycle.clientWidth = 700;
const cycleWindow = { start: heldStart, end: base + 10 * day };
const blockedSvg = blockedCycle._svg(
  blockedCycle._projectionFor("sensor.weekly", blockedCycle._windowFor("sensor.weekly")),
  cycleWindow,
);
// x(unblock) = 44 + (6 days / 12 days) * 640 = 364, and the baseline is y(0) = 204.
assert.match(blockedSvg, /x2="364\.0" y2="204\.0"/,
  "zero is held from the reset until the higher limit renews");
assert.match(blockedSvg, /x1="364\.0" y1="204\.0"[^>]*opacity="0\.8"/,
  "the climb starts at the higher limit's reset, not at this series' reset");

// Multi-source layout: combined by default, swipe on request, same card type.
const paged = Object.create(Card.prototype);
paged.shadowRoot = { innerHTML: "", querySelector: stub };
paged._render = () => {}; // DOM rendering is covered by the jsdom harness
paged.setConfig({ entities: ["sensor.a", "sensor.b"], layout: "swipe" });
assert.equal(paged.config.layout, "swipe");
assert.equal(paged._isSwipe(), true);
assert.equal(paged.getCardSize(), 7);
assert.equal(Card.clamp(-2, 3), 0, "first page is a hard stop");
assert.equal(Card.clamp(7, 3), 2, "last page is a hard stop");
assert.equal(Card.clamp(1, 3), 1);

paged.setConfig({ entities: ["sensor.a", "sensor.b"] });
assert.equal(paged.config.layout, "combined", "combined is the default");
assert.equal(paged._isSwipe(), false);
assert.equal(paged.getCardSize(), 6);

paged.setConfig({ entity: "sensor.a", layout: "swipe" });
assert.equal(paged._isSwipe(), false, "one source ignores the swipe layout");

assert.equal(registry.has("llm-subscription-limit-swipe-card"), false,
  "the swipe layout is not a second card element");
assert.equal(context.window.customCards.length, 2);

// A swipe card remembers its page per browser and per set of series.
const store = new Map();
context.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
};
const swipeCard = Object.create(Card.prototype);
swipeCard.shadowRoot = { innerHTML: "", querySelector: stub };
swipeCard._render = () => {};
swipeCard.setConfig({ entities: ["sensor.a", "sensor.b", "sensor.c"], layout: "swipe" });
assert.equal(swipeCard._swipeActive, 0, "a fresh card starts on the first page");
swipeCard._swipeActive = 2;
swipeCard._savePage();
const restored = Object.create(Card.prototype);
restored.shadowRoot = { innerHTML: "", querySelector: stub };
restored._render = () => {};
restored.setConfig({ entities: ["sensor.a", "sensor.b", "sensor.c"], layout: "swipe" });
assert.equal(restored._swipeActive, 2, "a reopened card returns to the last page");
restored.setConfig({ entities: ["sensor.c", "sensor.b", "sensor.a"], layout: "swipe" });
assert.equal(restored._swipeActive, 0, "a different set of series keeps its own page");
delete context.localStorage;
assert.equal(restored._savedPage(), -1, "without storage the card starts on page one");

console.log("Card registration and visual form smoke tests passed");
