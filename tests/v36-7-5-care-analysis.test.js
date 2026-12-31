"use strict";
// v36.7.5: ケア履歴と肌の記録を並べる計算（架空データ）
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

function load() {
  const ctx = { console, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } };
  vm.createContext(ctx);
  const files = ["js/data.js", "js/storage.js", "js/record-logic.js", "js/cycle-logic.js", "js/skin-logic.js", "js/care-history-logic.js", "js/care-analysis-logic.js", "js/skin-graph-logic.js"].filter((f) => fs.existsSync(path.join(root, f)));
  vm.runInContext(files.map(read).join("\n") + "\nthis.api = { createDefaultState, CareAnalysis, CareHistory, SkinSources };", ctx);
  return ctx.api;
}
const api = load();
const { CareAnalysis, SkinSources } = api;
const now = new Date(2026, 11, 31);
const at = "2026-01-01T00:00:00.000Z";

const item = (id, extra = {}) => ({ id, name: `架空${id}`, category: "lotion", purpose: "", memo: "", referenceEventId: null, status: "active", createdAt: at, updatedAt: at, ...extra });
let eventId = 1;
const ev = (itemId, type, date, extra = {}) => ({ id: eventId++, itemId, type, date, slot: "am", frequency: "daily", dryness: null, irritation: null, memo: "", createdAt: at, updatedAt: at, ...extra });
let skinId = 1;
const skin = (date, values, extra = {}) => ({ id: skinId++, date, source: "app", memo: "", createdAt: at, updatedAt: at, ...values, ...extra });
function state({ items = [item(1)], events = [], skins = [], sources = [] } = {}) {
  const s = api.createDefaultState();
  s.careItems = items;
  s.careEvents = events;
  s.skinEntries = skins;
  s.measureSources = sources;
  return s;
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const compare = (s, keys = ["total"], at_ = now) => CareAnalysis.compare(s, CareAnalysis.starts(s)[0], keys, at_);

test("前後比較の境界: 開始当日は除き、90日前と90日後は含み、91日は含まない", () => {
  const start = "2026-06-30";
  const s = state({
    events: [ev(1, "start", start)],
    skins: ["2026-03-31", "2026-04-01", "2026-05-01", "2026-06-29", "2026-06-30", "2026-07-01", "2026-08-01", "2026-09-28", "2026-09-29"].map((d) => skin(d, { total: d === start ? 100 : d === "2026-03-31" || d === "2026-09-29" ? 0 : 50 })),
  });
  const c = compare(s);
  assert.deepStrictEqual([...c.before, ...c.after], ["2026-04-01", "2026-06-29", "2026-07-01", "2026-09-28"]);
  assert.strictEqual(c.rows[0].before.days, 3);
  assert.strictEqual(c.rows[0].after.days, 3);
  assert.strictEqual(c.rows[0].before.avg, 50);
  assert.strictEqual(c.rows[0].diff, 0);
  assert.strictEqual(c.afterRunning, false);
});

test("測定日が3日未満なら保留。同じ日の複数の記録は1日で、値の無い記録は数えない", () => {
  const s = state({
    events: [ev(1, "start", "2026-06-30")],
    skins: [
      skin("2026-06-01", { total: 40 }), skin("2026-06-01", { total: 60 }), skin("2026-06-01", { total: 80 }), skin("2026-06-02", { total: 50 }), skin("2026-06-03", {}),
      skin("2026-07-01", { total: 70 }), skin("2026-07-02", { total: 70 }), skin("2026-07-03", { total: 70 }),
    ],
  });
  let c = compare(s);
  assert.strictEqual(c.rows[0].before.days, 2);
  assert.strictEqual(c.rows[0].before.records, 4);
  assert.strictEqual(c.rows[0].before.avg, 55); // 6/1 の平均60 と 6/2 の50
  assert.strictEqual(c.rows[0].ready, false);
  assert.strictEqual(c.rows[0].diff, null);
  s.skinEntries.push(skin("2026-06-04", { total: 55 }));
  c = compare(s);
  assert.strictEqual(c.rows[0].ready, true);
  assert.strictEqual(c.rows[0].diff, 15);
  assert.strictEqual(compare(s, ["kime"]).rows[0].before.avg, null);
});

test("開始日不明と先の開始は保留。途中の期間は示す", () => {
  assert.strictEqual(compare(state({ events: [ev(1, "start", null)] })).status, "unknownStart");
  assert.strictEqual(compare(state({ events: [ev(1, "start", "2027-01-05")] })).status, "future");
  assert.strictEqual(compare(state({ events: [ev(1, "start", "2026-12-01")] })).afterRunning, true);
});

test("測定元が違う値は混ぜず、不明は本人が確認したときだけ含める", () => {
  const sources = [{ id: 1, name: "架空A", method: "", status: "active", isDefault: true, createdAt: at, updatedAt: at }, { id: 2, name: "架空B", method: "", status: "active", isDefault: false, createdAt: at, updatedAt: at }];
  const s = state({
    sources,
    events: [ev(1, "start", "2026-06-30")],
    skins: [skin("2026-06-01", { total: 10 }, { measureSourceId: 1 }), skin("2026-06-02", { total: 90 }, { measureSourceId: 2 }), skin("2026-06-03", { total: 30 })],
  });
  const only = compare(SkinSources.scoped(s, "1"));
  assert.strictEqual(only.rows[0].before.days, 1);
  assert.strictEqual(only.rows[0].before.avg, 10);
  const merged = compare(SkinSources.scoped(s, "1", true));
  assert.strictEqual(merged.rows[0].before.days, 2);
  assert.strictEqual(merged.rows[0].before.avg, 20);
});

test("期間内のほかの商品の変更と、同じ商品の中断を示す。朝と夜の2件は1つ", () => {
  const s = state({
    items: [item(1), item(2)],
    events: [
      ev(1, "start", "2026-06-30"), ev(1, "start", "2026-06-30", { slot: "pm" }), ev(2, "start", "2026-06-30"),
      ev(1, "pause", "2026-08-01"), ev(2, "change", "2027-03-01"), ev(1, "skip", "2026-07-02"), ev(1, "used", "2026-07-03"),
    ],
  });
  const c = CareAnalysis.compare(s, CareAnalysis.starts(s).find((x) => x.item.id === 1), ["total"], now);
  assert.deepStrictEqual(plain(c.others.map((r) => `${r.item.id}${r.type}`)), ["2start", "1pause"]);
  assert.strictEqual(c.skipped, 1);
  assert.strictEqual(c.extra, 1);
});

test("目印: 同じ日の変更は1つにまとめ、使用の記録は分ける。期間外と開始日不明は数える", () => {
  const s = state({
    items: [item(1), item(2), item(3)],
    events: [
      ev(1, "start", "2026-06-01"), ev(1, "start", "2026-06-01", { slot: "pm" }), ev(2, "stop", "2026-06-01"), ev(1, "resume", "2026-06-10"),
      ev(1, "skip", "2026-06-05"), ev(2, "note", "2026-06-05"), ev(1, "change", "2026-09-01"), ev(3, "start", null),
    ],
  });
  const m = CareAnalysis.markers(s, "2026-05-01", "2026-07-01");
  assert.deepStrictEqual(plain(m.groups.map((g) => [g.date, g.changes.length])), [["2026-06-01", 2], ["2026-06-10", 1]]);
  assert.deepStrictEqual(plain(m.groups[0].changes[0].slots), ["am", "pm"]);
  assert.deepStrictEqual(plain(m.actual.map((a) => a.type)), ["skip"]);
  assert.strictEqual(m.outside, 1);
  assert.strictEqual(m.unknown.length, 1);
});

test("案内は観察指標を登録した表示中の商品だけ。指標は推測しない。保存内容は変えない", () => {
  const s = state({
    items: [item(1, { category: "lotion", purpose: "保湿" }), item(2, { watchKeys: ["shiwa", "kime"], category: "retinol" }), item(3, { watchKeys: ["suibun"], status: "archived" })],
    events: [ev(2, "start", "2026-12-01")],
    skins: [skin("2026-12-10", { kime: 60 }), skin("2026-01-01", { shiwa: 30 })],
  });
  const before = JSON.stringify(s);
  const list = CareAnalysis.coach(s, now);
  assert.deepStrictEqual(plain(list.map((x) => x.item.id)), [2]);
  assert.deepStrictEqual(plain(list[0].metrics.map((m) => m.key)), ["shiwa", "kime"]);
  assert.strictEqual(list[0].metrics[0].recent.days, 0);
  assert.strictEqual(list[0].metrics[0].latest.date, "2026-01-01");
  assert.strictEqual(list[0].metrics[1].recent.days, 1);
  assert.strictEqual(list[0].start.date, "2026-12-01");
  assert.strictEqual(JSON.stringify(s), before);
});

test("目的の候補は指定の5つで、すべて実在の指標。ボタンは足すだけで、目的は保存項目にしない", () => {
  assert.deepStrictEqual(plain(api.CareHistory.PURPOSE_SUGGESTIONS), [
    ["保湿", ["suibun", "kime"]], ["透明感", ["kusumi", "shimi"]], ["ハリ", ["danryoku", "hariUe", "hariShita"]],
    ["毛穴ケア", ["keana", "kime"]], ["エイジングケア", ["shiwa", "kime", "danryoku"]],
  ]);
  const ui = read("js/ui-care-history.js");
  const handler = ui.slice(ui.indexOf('on("[data-care-suggest]"'), ui.indexOf('on("[data-care-item-save]"'));
  assert.ok(handler.includes("c.checked = true"));
  assert.ok(!/checked = false|renderScreen|CareHistory\.(add|edit)/.test(handler));
});
