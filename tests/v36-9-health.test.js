// v36.9.0 健診・検査の保存、訂正・取消、専用バックアップ。架空データだけを使う
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { FakeStorage } = require("./helpers.js");

const JS = path.join(__dirname, "..", "js");
const NOW = new Date("2026-12-01T09:00:00Z");
const LATER = new Date("2026-12-02T09:00:00Z");

function env(ls = new FakeStorage()) {
  Object.defineProperty(ls, "length", { configurable: true, get: () => ls.map.size });
  ls.key = (i) => [...ls.map.keys()][i] ?? null;
  const ctx = vm.createContext({ localStorage: ls, console, Date, JSON, Math });
  for (const f of ["health-logic.js", "health-store.js", "health-backup.js"]) vm.runInContext(fs.readFileSync(path.join(JS, f), "utf8"), ctx, { filename: f });
  const get = (x) => vm.runInContext(x, ctx);
  return { ls, L: get("HealthLogic"), S: get("HealthStore"), B: get("HealthBackup") };
}
const MAIN = JSON.stringify({ schemaVersion: 11, dailyRecords: [{ date: "2026-12-01", weight: 60 }] });
const clone = (o) => JSON.parse(JSON.stringify(o));

function started(label = "テストA", ls) {
  const e = env(ls);
  e.ls.map.set("bodyGarden.state", MAIN);
  e.S.load();
  assert.equal(e.S.create(label, NOW).ok, true);
  return e;
}
// 健診1件と確認済の結果1件
function filled(label, ls) {
  const e = started(label, ls);
  const res = e.S.commit((d) => {
    const item = e.L.addItem(d, { name: "架空項目", valueType: "num", defaultUnit: "mg/dL" }, NOW);
    const exam = e.L.addExam(d, { type: "定期健診", date: "2026-11-01", facility: "架空クリニック", status: "受診済" }, NOW);
    const r = e.L.addResult(d, exam.examId, { itemId: item.itemId, rawValue: "<0.1", rawUnit: "mg/dL", refLow: "0", refHigh: "1", checked: true }, NOW);
    return { examId: exam.examId, resultId: r.resultId, itemId: item.itemId };
  });
  assert.equal(res.ok, true, res.message);
  return Object.assign(e, { ids: res.value });
}
const result = (e) => e.S.data.results[0];
const comparable = (e) => e.L.isComparable(e.S.data, result(e));

test("分離: 健診の操作は本体のキーを1文字も変えない。本体のキーには書かない", () => {
  const e = filled();
  e.B.restore(e.S, clone(e.S.data), { loss: true });
  assert.equal(e.ls.map.get("bodyGarden.state"), MAIN);
  assert.ok(e.ls.setCalls.every((k) => k.startsWith("bgHealth.")));
  for (const f of ["health-logic.js", "health-store.js", "health-backup.js", "ui-health.js"]) {
    const src = fs.readFileSync(path.join(JS, f), "utf8").replace(/\/\/.*$/gm, "");
    assert.ok(!/\bStorage\.|\bBackup\.|SheetsSync|UI\.state/.test(src), f);
  }
});

test("破損・読めない・新しい版は、空とみなさず、上書きしない", () => {
  for (const [raw, status] of [["{こわれ", "corrupt"], [JSON.stringify({ app: "body-garden-health", healthSchema: 4 }), "newer"], ['{"a":1}', "corrupt"]]) {
    const e = env();
    e.ls.map.set("bgHealth.state", raw);
    assert.equal(e.S.load(), status);
    assert.equal(e.S.create("テストA", NOW).ok, false);
    assert.equal(e.S.commit(() => {}).ok, false);
    assert.equal(e.ls.map.get("bgHealth.state"), raw);
    assert.equal(e.ls.setCalls.length, 0);
  }
  const e = env();
  e.ls.getItem = () => {
    throw new Error("denied");
  };
  assert.equal(e.S.load(), "unreadable");
  assert.equal(e.S.create("テストA", NOW).ok, false);
});

test("呼び名が無いと始められない。始めるたびに利用者IDは新しい", () => {
  const e = env();
  e.S.load();
  assert.equal(e.S.create("  ", NOW).code, "NO_LABEL");
  assert.equal(e.ls.map.size, 0);
  assert.notEqual(started().S.data.profile.profileId, started().S.data.profile.profileId);
});

test("古いタブは保存できない（相手の記録を巻き戻さない）", () => {
  const a = filled();
  const b = env(a.ls);
  b.S.load();
  assert.equal(a.S.commit((d) => a.L.addExam(d, { date: "2026-11-20" }, NOW)).ok, true);
  const saved = a.ls.map.get("bgHealth.state");
  const res = b.S.commit((d) => b.L.addExam(d, { date: "2026-11-30" }, NOW));
  assert.equal(res.code, "STALE");
  assert.equal(a.ls.map.get("bgHealth.state"), saved);
  b.S.load();
  assert.equal(b.S.commit((d) => b.L.addExam(d, { date: "2026-11-30" }, NOW)).ok, true);
});

test("入力の誤りと書き込みの失敗では、何も変わらない", () => {
  const e = filled();
  const before = e.ls.map.get("bgHealth.state");
  assert.equal(e.S.commit((d) => e.L.addExam(d, { date: "2026-02-30" }, NOW)).code, "INPUT");
  e.ls.failSetKeys.add("bgHealth.state");
  assert.equal(e.S.commit((d) => e.L.addExam(d, { date: "2026-11-30" }, NOW)).code, "WRITE");
  assert.equal(e.ls.map.get("bgHealth.state"), before);
  assert.equal(e.S.data.exams.length, 1);
});

test("容量: 本体の保存データ1つ分の空きが残らなければ、健診側を断る", () => {
  const e = filled();
  const before = e.ls.map.get("bgHealth.state");
  e.ls.map.set("bodyGarden.state", "x".repeat(2400000));
  const res = e.S.commit((d) => e.L.addExam(d, { date: "2026-11-30" }, NOW));
  assert.equal(res.code, "FULL");
  assert.equal(e.ls.map.get("bgHealth.state"), before);
  assert.equal(e.B.restore(e.S, clone(e.S.data), { loss: true }).ok, false);
});

test("訂正: 前の内容が履歴に残り、確認済は未確認に戻る。照合した訂正は確認済", () => {
  const e = filled();
  assert.equal(result(e).comparator, "<");
  assert.equal(result(e).valueNum, 0.1);
  assert.equal(comparable(e), true);
  e.S.commit((d) => e.L.updateResult(d, e.ids.resultId, { itemId: e.ids.itemId, rawValue: "0.5", rawUnit: "mg/dL" }, LATER, "打ち間違い"));
  assert.equal(result(e).rawValue, "0.5");
  assert.equal(comparable(e), false);
  const h = e.S.data.history.at(-1);
  assert.equal(h.before.rawValue, "<0.1");
  assert.equal(h.reason, "打ち間違い");
  e.S.commit((d) => e.L.updateResult(d, e.ids.resultId, { itemId: e.ids.itemId, rawValue: "0.6", checked: true }, LATER));
  assert.equal(comparable(e), true);
});

test("取消と未確認の値は比較に使わない。健診の取消・予定・日付の訂正も含む。記録は消えない", () => {
  const cases = [
    (e, d) => e.L.setVoided(d, "results", e.ids.resultId, true, LATER, ""),
    (e, d) => e.L.setVoided(d, "exams", e.ids.examId, true, LATER, ""),
    (e, d) => e.L.setConfirmed(d, e.ids.resultId, false, LATER, ""),
    (e, d) => e.L.updateExam(d, e.ids.examId, { date: "2026-11-02" }, LATER, ""),
    (e, d) => e.L.updateExam(d, e.ids.examId, { status: "予定" }, LATER, ""),
  ];
  for (const change of cases) {
    const e = filled();
    assert.equal(e.S.commit((d) => change(e, d)).ok, true);
    assert.equal(comparable(e), false);
    assert.equal(e.S.data.results.length, 1);
    assert.ok(e.S.data.history.length >= 1);
  }
  const e = filled();
  e.S.commit((d) => e.L.setVoided(d, "exams", e.ids.examId, true, LATER, ""));
  e.S.commit((d) => e.L.setVoided(d, "exams", e.ids.examId, false, LATER, ""));
  assert.equal(comparable(e), false, "解除のあとは見比べ直し");
});

test("バックアップ: 往復で全内容が一致する。空の端末は本人の確認が要る", () => {
  const a = filled();
  a.S.commit((d) => a.L.updateResult(d, a.ids.resultId, { itemId: a.ids.itemId, rawValue: "0.5" }, LATER));
  const text = a.B.serialize(a.S.data, LATER);
  const parsed = a.B.parse(text);
  assert.equal(parsed.ok, true);
  const b = env();
  b.S.load();
  assert.equal(b.B.restore(b.S, parsed.data, {}).code, "NEED_PROFILE");
  assert.equal(b.ls.setCalls.length, 0);
  assert.equal(b.B.restore(b.S, parsed.data, { profile: true }).ok, true);
  assert.deepEqual(clone(b.S.data), clone(a.S.data));
});

test("バックアップ: 本体のファイル・新しい版・知らない項目・参照切れ・件数違いは中止", () => {
  const e = filled();
  const file = JSON.parse(e.B.serialize(e.S.data, NOW));
  assert.equal(e.B.parse(JSON.stringify({ app: "body-garden", kind: "full-backup" })).code, "MAIN_FILE");
  const bad = (fn) => {
    const f = clone(file);
    fn(f);
    return e.B.parse(JSON.stringify(f)).ok;
  };
  assert.equal(bad((f) => (f.healthSchema = 4)), false);
  assert.equal(bad((f) => (f.extra = 1)), false);
  assert.equal(bad((f) => (f.data.unknownList = [])), false);
  assert.equal(bad((f) => (f.data.results[0].extra = 1)), false);
  assert.equal(bad((f) => (f.data.results[0].examId = "nothing")), false);
  assert.equal(bad((f) => (f.counts.results = 5)), false);
  assert.equal(bad((f) => (f.data.results = [])), false);
  assert.equal(e.B.parse("{こわれ").ok, false);
});

test("復元: 別の利用者は確認なしに入らない", () => {
  const a = filled("テストA");
  const b = filled("テストB");
  const before = b.ls.map.get("bgHealth.state");
  const p = b.B.preview(b.S, clone(a.S.data));
  assert.equal(p.otherProfile, true);
  assert.equal(b.B.restore(b.S, clone(a.S.data), {}).code, "NEED_REPLACE");
  assert.equal(b.ls.map.get("bgHealth.state"), before);
  assert.equal(b.B.restore(b.S, clone(a.S.data), { replaceOther: true }).ok, true);
  assert.equal(b.B.preData(b.S).profile.label, "テストB");
});

test("復元: 古いファイルで訂正・取消が戻る場合は、件数を出して確認する。控えから戻せる", () => {
  const e = filled();
  const old = clone(e.S.data);
  e.S.commit((d) => e.L.setVoided(d, "results", e.ids.resultId, true, LATER, ""));
  const current = clone(e.S.data);
  const p = e.B.preview(e.S, old);
  assert.equal(p.needLoss, true);
  assert.deepEqual([p.diff.older, p.diff.voidReverted, p.diff.historyLost], [1, 1, 1]);
  assert.equal(e.B.restore(e.S, old, {}).code, "NEED_LOSS");
  assert.equal(e.B.restore(e.S, old, { loss: true }).ok, true);
  assert.equal(result(e).voidedAt, null);
  assert.equal(e.B.restore(e.S, e.B.preData(e.S), { loss: true }).ok, true);
  assert.deepEqual(clone(e.S.data), current);
});

test("復元: 控えを作れない・書き込めないときは、元のまま", () => {
  for (const key of ["bgHealth.state.preRestore", "bgHealth.state"]) {
    const e = filled();
    const old = clone(e.S.data);
    e.S.commit((d) => e.L.addExam(d, { date: "2026-11-30" }, NOW));
    const before = e.ls.map.get("bgHealth.state");
    e.ls.failSetKeys.add(key);
    assert.equal(e.B.restore(e.S, old, { loss: true }).ok, false);
    assert.equal(e.ls.map.get("bgHealth.state"), before);
    assert.equal(e.ls.map.has("bgHealth.state.preRestore"), false);
  }
});

test("壊れた端末への復元: 本人の確認が要り、壊れた内容は控えに残る", () => {
  const a = filled();
  const e = env();
  e.ls.map.set("bgHealth.state", "{こわれ");
  e.S.load();
  assert.equal(e.B.restore(e.S, clone(a.S.data), {}).code, "NEED_PROFILE");
  assert.equal(e.B.restore(e.S, clone(a.S.data), { profile: true }).ok, true);
  assert.equal(e.ls.map.get("bgHealth.state.preRestore"), "{こわれ");
});
