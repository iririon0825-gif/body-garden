// v36.7.4: ケアルーティンの保存と読み取り。すべて架空の値。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const helpers = require("./helpers");
const { sampleState, clone } = helpers;
const { setupClient, readable, loadAppsScript, ROOT } = require("./sheets-helpers");

const NOW = new Date(2030, 3, 20, 12, 0, 0); // 2030-04-20（土）
const AT = "2030-02-01T09:00:00.000Z";
const withCare = (env) => {
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js", "care-history-logic.js"), "utf8"), env.ctx);
  env.Backup._today = () => "2030-04-20";
  return env.get("CareHistory");
};
function setup() {
  const env = helpers.loadEnv();
  const C = withCare(env);
  const s = clone(sampleState(env));
  s.measureSources = [{ id: 1, name: "架空診断", method: "ai_photo", isDefault: true, status: "active", createdAt: AT, updatedAt: AT }];
  s.skinEntries = [{ id: 1, date: "2030-04-01", total: 70, skinAge: 30, shimi: 60, shiwa: 60, kime: 60, suibun: 60, kusumi: 60, keana: 60, danryoku: 60, hariShita: 60, hariUe: 60, memo: "", override: null, source: "app", externalKey: null, measureSourceId: 1, createdAt: AT, updatedAt: AT }];
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  const item = (name, category = "lotion") => C.addItem(s, { name, category, purpose: "架空の目的", memo: "" }, NOW).entry;
  const ev = (o) => C.addEvent(s, { pattern: "daily", slot: "am", type: "start", date: "2030-04-01", ...o }, NOW);
  return { env, C, s, item, ev };
}
const stored = (env) => JSON.parse(env.ls.getItem(env.STORAGE_KEY));
const src = (e) => ({ id: e.id, createdAt: e.createdAt, updatedAt: e.updatedAt });
const plan = (C, s, date) => clone(C.planFor(s, date).rows.map((r) => [r.item.name, r.slot, r.kind, r.skipped])).sort();

test("商品: 登録・編集・非表示。同じ名前は断り、番号は使い回さない。古い画面からの編集は断る", () => {
  const { env, C, s, item } = setup();
  const a = item("架空の洗顔", "cleanser");
  assert.equal(C.addItem(s, { name: "架空の洗顔", category: "lotion" }, NOW).code, "DUPLICATE_NAME");
  assert.equal(C.addItem(s, { name: "架空B", category: "x" }, NOW).code, "INVALID_CATEGORY");
  const e = C.editItem(s, src(a), { name: "架空の洗顔2", category: "cleanser", purpose: "" }, new Date(2030, 3, 21));
  assert.equal(e.ok, true);
  assert.equal(C.editItem(s, src(a), { name: "x", category: "other" }, NOW).code, "STALE_SOURCE");
  C.setArchived(s, src(e.entry), true, NOW);
  assert.equal(C.activeItems(s).length, 0);
  assert.equal(stored(env).careItems[0].status, "archived");
  assert.equal(item("架空C").id, 2);
});

test("朝夜で違う商品。「朝と夜」は2件になり、片方だけ変えられる", () => {
  const { C, s, item, ev } = setup();
  const a = item("架空朝");
  const b = item("架空夜");
  const c = item("架空両方");
  ev({ itemId: a.id, slot: "am" });
  ev({ itemId: b.id, slot: "pm" });
  assert.equal(ev({ itemId: c.id, slot: "both" }).entries.length, 2);
  ev({ itemId: c.id, slot: "pm", type: "stop", date: "2030-04-10" });
  assert.deepEqual(plan(C, s, "2030-04-20").map((r) => r.slice(0, 3)), [["架空両方", "am", "planned"], ["架空夜", "pm", "planned"], ["架空朝", "am", "planned"]]);
  assert.equal(plan(C, s, "2030-04-09").length, 4);
});

test("曜日別と週の回数。変更日より前は元の設定", () => {
  const { C, s, item, ev } = setup();
  const a = item("架空曜日");
  const b = item("架空週");
  ev({ itemId: a.id, pattern: "weekdays", weekdays: [5, 1, 3, 1] });
  ev({ itemId: b.id, pattern: "times", timesPerWeek: "3", slot: "pm" });
  assert.deepEqual(clone(s.careEvents[0].weekdays), [1, 3, 5]);
  assert.equal(plan(C, s, "2030-04-19")[0][2], "planned"); // 金
  assert.equal(plan(C, s, "2030-04-20")[0][2], "off"); // 土
  assert.equal(plan(C, s, "2030-04-20")[1][2], "flexible");
  ev({ itemId: a.id, type: "change", date: "2030-04-20", pattern: "daily" });
  assert.equal(plan(C, s, "2030-04-20")[0][2], "planned");
  assert.equal(plan(C, s, "2030-04-13")[0][2], "off");
  assert.equal(ev({ itemId: a.id, pattern: "weekdays", weekdays: [] }).code, "INVALID_WEEKDAYS");
  assert.equal(ev({ itemId: a.id, pattern: "" }).code, "INVALID_PATTERN");
});

test("中断・再開・終了と、単発の休み・予定外の使用は予定を変えない", () => {
  const { C, s, item, ev } = setup();
  const a = item("架空A");
  ev({ itemId: a.id, pattern: "weekdays", weekdays: [1] });
  ev({ itemId: a.id, slot: "", type: "pause", date: "2030-04-05" });
  assert.equal(plan(C, s, "2030-04-08")[0][2], "paused");
  ev({ itemId: a.id, slot: "", type: "resume", date: "2030-04-09", pattern: "" });
  assert.equal(plan(C, s, "2030-04-15")[0][2], "planned", "再開で曜日の指定は残る");
  ev({ itemId: a.id, type: "skip", date: "2030-04-15" });
  assert.deepEqual(plan(C, s, "2030-04-15")[0].slice(2), ["planned", true]);
  assert.deepEqual(plan(C, s, "2030-04-22")[0].slice(2), ["planned", false]);
  ev({ itemId: a.id, type: "used", slot: "pm", date: "2030-04-16" });
  assert.equal(C.planFor(s, "2030-04-16").extra.length, 1);
  ev({ itemId: a.id, slot: "", type: "stop", date: "2030-04-18" });
  assert.equal(plan(C, s, "2030-04-20").length, 0);
});

test("日付: 開始だけ不明を許す。予定は先の日付も可、実際の使用と使用感は今日まで", () => {
  const { C, s, item, ev } = setup();
  const a = item("架空A");
  assert.equal(ev({ itemId: a.id, date: "" }).ok, true);
  assert.equal(s.careEvents[0].date, null);
  assert.equal(ev({ itemId: a.id, type: "change", date: "" }).code, "INVALID_DATE");
  assert.equal(ev({ itemId: a.id, type: "change", date: "2030-05-01" }).ok, true);
  assert.equal(ev({ itemId: a.id, type: "used", date: "2030-05-01" }).code, "FUTURE_DATE");
  assert.equal(ev({ itemId: a.id, type: "note" }).code, "EMPTY_NOTE");
  assert.equal(ev({ itemId: a.id, type: "note", irritation: "little" }).ok, true);
  assert.equal(ev({ itemId: a.id, slot: "" }).code, "INVALID_SLOT");
});

test("削除: 出来事を消すと、起点の参照は外れる。読み取り専用なら何も変えない", () => {
  const { env, C, s, item, ev } = setup();
  const a = item("架空A");
  const e = ev({ itemId: a.id }).entries[0];
  s.careItems = s.careItems.map((x) => ({ ...x, referenceEventId: e.id }));
  assert.equal(C.removeEvent(s, src(e), NOW).ok, true);
  assert.equal(s.careEvents.length, 0);
  assert.equal(s.careItems[0].referenceEventId, null);
  env.Storage.readOnly = true;
  const raw = env.ls.getItem(env.STORAGE_KEY);
  assert.equal(ev({ itemId: a.id }).ok, false);
  assert.equal(env.ls.getItem(env.STORAGE_KEY), raw);
});

test("ケアの操作で、肌の記録・測定元・ほかの項目は変わらない。バックアップと復元の検査を通る", () => {
  const { env, s, item, ev } = setup();
  const before = stored(env);
  const a = item("架空A");
  ev({ itemId: a.id, slot: "both", pattern: "weekdays", weekdays: [1, 4] });
  ev({ itemId: a.id, type: "change", date: "2030-05-01", pattern: "times", timesPerWeek: 2 });
  ev({ itemId: a.id, type: "skip" });
  const after = stored(env);
  for (const k of Object.keys(before)) if (!["careItems", "careEvents"].includes(k)) assert.deepEqual(after[k], before[k], k);
  const r = env.Backup.parse(env.Backup.serialize(after), null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(clone(r.warnings), []);
  assert.deepEqual(clone(r.state.careEvents), after.careEvents);
  assert.deepEqual(clone(r.state.careItems), after.careItems);
  for (const bad of [(x) => (x.careEvents[0].weekdays = [7]), (x) => (x.careEvents[0].timesPerWeek = 0)]) {
    const b = clone(after);
    bad(b);
    assert.equal(env.Backup.parse(env.Backup.serialize(b), null).ok, false);
  }
});

test("Sheets: ルーティンの項目が往復で一致する（架空データ・偽のシート）", async () => {
  const gs = loadAppsScript();
  const c = setupClient();
  c.net.impl = async (_u, o) => readable(gs.post(o.body));
  const { C, s, item, ev } = setup();
  const a = item("架空A");
  ev({ itemId: a.id, slot: "both", pattern: "weekdays", weekdays: [2] });
  C.editItem(s, src(a), { name: "架空A", category: "lotion", watchKeys: ["keana", "kusumi"] }, NOW);
  c.env.ls.map.set(c.env.STORAGE_KEY, JSON.stringify(s));
  assert.equal((await c.S.flush({ force: true })).confirmed, true);
  const rows = gs.snapshot.dataRows().map((r) => ({ key: r[0], chunk_index: Number(r[1]), chunk_count: Number(r[2]), json_chunk: r[3] }));
  assert.deepEqual(clone(c.S.reconstruct(rows).state), clone(s));
});

test("観察したい肌指標: 未選択で登録でき、後から選んで外せる。知らない指標は断る。旧データはそのまま", () => {
  const { env, C, s, item } = setup();
  const a = item("架空A");
  assert.equal("watchKeys" in a, false);
  const e = C.editItem(s, src(a), { name: "架空A", category: "lotion", watchKeys: ["keana", "kusumi", "keana"] }, NOW).entry;
  assert.deepEqual(clone(e.watchKeys), ["kusumi", "keana"]);
  assert.deepEqual(clone(C.watchLabels(e)), ["くすみ", "毛穴"]);
  assert.deepEqual(clone(C.setArchived(s, src(e), true, NOW).entry.watchKeys), ["kusumi", "keana"], "非表示にしても残る");
  const back = env.Backup.parse(env.Backup.serialize(s), null);
  assert.deepEqual(clone(back.state.careItems), clone(s.careItems));
  const now = C.items(s)[0];
  assert.equal(C.editItem(s, src(now), { name: "架空A", category: "lotion", watchKeys: ["x"] }, NOW).code, "INVALID_WATCH_KEYS");
  assert.equal("watchKeys" in C.editItem(s, src(now), { name: "架空A", category: "lotion", watchKeys: [] }, NOW).entry, false);
  const bad = clone(s);
  bad.careItems[0].watchKeys = "keana";
  assert.equal(env.Backup.parse(env.Backup.serialize(bad), null).ok, false);
  bad.careItems[0].watchKeys = ["future"];
  const r = env.Backup.parse(env.Backup.serialize(bad), null);
  assert.equal(r.ok, true);
  assert.equal(r.warnings.length, 1);
});
