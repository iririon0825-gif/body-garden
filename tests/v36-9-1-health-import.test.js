// v36.9.1 健診の貼り付け・CSV 取り込み。架空データだけを使う
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { FakeStorage } = require("./helpers.js");

const JS = path.join(__dirname, "..", "js");
const NOW = new Date("2026-12-01T09:00:00Z");
const MAIN = JSON.stringify({ schemaVersion: 11 });
const clone = (o) => JSON.parse(JSON.stringify(o));

function env() {
  const ls = new FakeStorage();
  Object.defineProperty(ls, "length", { configurable: true, get: () => ls.map.size });
  ls.key = (i) => [...ls.map.keys()][i] ?? null;
  ls.map.set("bodyGarden.state", MAIN);
  const ctx = vm.createContext({ localStorage: ls, console, Date, JSON, Math });
  for (const f of ["health-logic.js", "health-store.js", "health-backup.js", "health-import.js"]) vm.runInContext(fs.readFileSync(path.join(JS, f), "utf8"), ctx, { filename: f });
  const get = (x) => vm.runInContext(x, ctx);
  const e = { ls, L: get("HealthLogic"), S: get("HealthStore"), B: get("HealthBackup"), I: get("HealthImport") };
  e.S.load();
  assert.equal(e.S.create("テストA", NOW).ok, true);
  return e;
}

const HEAD = "記録ID,版,健診日,施設,項目名,値,単位,基準値,判定,状態";
const csv = (...rows) => [HEAD, ...rows].join("\n");
const BASE = csv('a1,1,2026-11-01,架空クリニック,架空A,"1,200",mg/dL,0-9999,A,', "a2,1,2026-11-01,架空クリニック,架空B,(−),,,,", "a3,1,2026-11-01,架空クリニック,架空C,読取不能,,,,");
const NEW = { newExam: { type: "定期健診", date: "2026-11-01", facility: "架空クリニック", originalRef: "" } };

function run(e, text, target, choices = []) {
  const p = e.I.parse(text);
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  return e.S.commit((d) => e.I.apply(d, target, p, choices, NOW));
}
function imported() {
  const e = env();
  const res = run(e, BASE, NEW);
  assert.equal(res.ok, true, res.message);
  return Object.assign(e, { examId: res.value.examId, importId: res.value.importId });
}
const status = (e, text) => clone(e.I.plan(e.S.data, e.examId, e.I.parse(text).rows).map((p) => p.status));
const find = (e, name) => e.S.data.results.find((r) => r.rawName === name);

test("取り込み: すべて未確認。表記のまま。読めない値は推測しない。本体は変えない", () => {
  const e = imported();
  assert.equal(e.S.data.results.length, 3);
  assert.ok(e.S.data.results.every((r) => !e.L.isConfirmed(r) && !e.L.isComparable(e.S.data, r)));
  assert.equal(find(e, "架空A").rawValue, "1,200");
  assert.equal(find(e, "架空A").valueNum, 1200);
  assert.equal(find(e, "架空A").refLow, null);
  assert.equal(find(e, "架空B").valueType, "qual");
  assert.equal(find(e, "架空C").state, "読取不能");
  assert.equal(find(e, "架空C").rawValue, "");
  assert.equal(e.ls.map.get("bodyGarden.state"), MAIN);
});

test("形式: タブ区切りと Markdown の表も同じ内容になる。確認の列は信用しない", () => {
  const e = env();
  const tsv = e.I.parse("項目名\t値\t確認\n架空A\t5\ttrue");
  const md = e.I.parse("結果です。\n```\n| 項目名 | 値 | 確認 |\n|---|---|---|\n| 架空A | 5 | true |\n```");
  assert.deepEqual(clone(md.rows), clone(tsv.rows));
  assert.equal(md.outside, 1);
  run(e, "項目名\t値\t確認\n架空A\t5\ttrue", NEW);
  assert.equal(e.L.isConfirmed(e.S.data.results[0]), false);
});

test("形式: 1行でも読めなければ、何も取り込まない", () => {
  const e = env();
  for (const bad of [
    "氏名,項目名,値\nx,架空A,1",
    "項目名,単位\n架空A,mg",
    "項目名,値\n架空A,",
    "項目名,値\n架空A,1,2",
    "項目名,値\n,1",
    "項目名,値,状態\n架空A,1,正常",
    "健診日,項目名,値\n2026-11-31,架空A,1",
    "健診日,項目名,値\n2026-11-01,架空A,1\n2026-11-02,架空B,1",
    "記録ID,項目名,値\nx,架空A,1\nx,架空B,1",
    '項目名,値\n架空A,"1',
    "項目名,値",
  ]) assert.equal(e.I.parse(bad).ok, false, bad);
});

test("再取り込み: 同じ表は何も増えない。新しい健診は作られない", () => {
  const e = imported();
  const before = e.ls.map.get("bgHealth.state");
  assert.deepEqual(status(e, BASE), ["same", "same", "same"]);
  const res = run(e, BASE, { examId: e.examId });
  assert.equal(res.ok, false);
  assert.equal(e.ls.map.get("bgHealth.state"), before);
});

test("再取り込み: 違う内容は選ぶまで保存しない。確認済は自動で変わらない。置き換えは未確認に戻り履歴が残る", () => {
  const e = imported();
  const a = find(e, "架空A").resultId;
  e.S.commit((d) => e.L.setConfirmed(d, a, true, NOW, ""));
  const next = csv("a1,2,2026-11-01,架空クリニック,架空A,1300,mg/dL,0-9999,A,");
  assert.deepEqual(status(e, next), ["change"]);
  const before = e.ls.map.get("bgHealth.state");
  assert.equal(run(e, next, { examId: e.examId }).ok, false);
  assert.equal(run(e, next, { examId: e.examId }, ["skip"]).ok, false);
  assert.equal(e.ls.map.get("bgHealth.state"), before);
  const res = run(e, next, { examId: e.examId }, ["replace"]);
  assert.equal(res.ok, true, res.message);
  assert.equal(e.S.data.results.length, 3);
  assert.equal(find(e, "架空A").rawValue, "1300");
  assert.equal(e.L.isConfirmed(find(e, "架空A")), false);
  assert.equal(e.S.data.history.at(-1).before.rawValue, "1,200");
});

test("再取り込み: 端末で訂正した後に同じ表を入れても、戻らない。古い版と同じ版の違いは飛ばす", () => {
  const e = imported();
  const a = find(e, "架空A");
  e.S.commit((d) => e.L.updateResult(d, a.resultId, { rawName: "架空A", rawValue: "1250", rawUnit: "mg/dL" }, NOW));
  assert.deepEqual(status(e, BASE), ["same", "same", "same"]);
  assert.deepEqual(status(e, csv("a1,1,2026-11-01,,架空A,1400,mg/dL,,,")), ["conflict"]);
  run(e, csv("a1,3,2026-11-01,,架空A,1500,mg/dL,,,"), { examId: e.examId }, ["replace"]);
  assert.deepEqual(status(e, csv("a1,2,2026-11-01,,架空A,1600,mg/dL,,,")), ["oldRev"]);
});

test("取消: 取り消した結果は復活しない。別の結果として追加はできる", () => {
  const e = imported();
  const a = find(e, "架空A").resultId;
  e.S.commit((d) => e.L.setVoided(d, "results", a, true, NOW, ""));
  const row = csv('a1,1,2026-11-01,,架空A,"1,200",mg/dL,0-9999,A,');
  assert.deepEqual(status(e, row), ["voided"]);
  assert.equal(run(e, row, { examId: e.examId }).ok, false);
  assert.equal(run(e, row, { examId: e.examId }, ["add"]).ok, true);
  assert.notEqual(e.S.data.results.find((r) => r.resultId === a).voidedAt, null);
  assert.equal(e.S.data.results.length, 4);
});

test("取り込みの取消: その回に追加した結果だけを取り消し、置き換えた結果は残す", () => {
  const e = imported();
  const res = run(e, csv("a1,2,2026-11-01,,架空A,1300,mg/dL,,,", "b1,1,2026-11-01,,架空D,7,,,,"), { examId: e.examId }, ["replace"]);
  assert.equal(res.ok, true, res.message);
  const list = e.I.importsOf(e.S.data, e.examId);
  assert.deepEqual(clone(list.map((x) => x.resultIds.length)), [1, 2]);
  assert.equal(e.S.commit((d) => e.I.voidImport(d, e.examId, res.value.importId, NOW)).ok, true);
  assert.notEqual(find(e, "架空D").voidedAt, null);
  assert.equal(find(e, "架空A").voidedAt, null);
});

test("取り込み先: 健診日の違いと取り消した健診は断る。取消の行は取り込まない", () => {
  const e = imported();
  assert.equal(run(e, "健診日,項目名,値\n2026-10-01,架空E,1", { examId: e.examId }).ok, false);
  e.S.commit((d) => e.L.setVoided(d, "exams", e.examId, true, NOW, ""));
  assert.equal(run(e, "項目名,値\n架空E,1", { examId: e.examId }).ok, false);
  assert.equal(run(e, "項目名,値,取消\n架空E,1,true", NEW).ok, false);
});

test("保存に失敗したら何も変わらない。バックアップの往復で取り込み元も戻り、復元後の再取り込みで増えない", () => {
  const e = imported();
  const before = e.ls.map.get("bgHealth.state");
  e.ls.failSetKeys.add("bgHealth.state");
  assert.equal(run(e, "項目名,値\n架空F,1", { examId: e.examId }).ok, false);
  e.ls.failSetKeys.delete("bgHealth.state");
  assert.equal(e.ls.map.get("bgHealth.state"), before);
  const file = e.B.parse(e.B.serialize(e.S.data, NOW));
  assert.equal(file.ok, true, file.message);
  run(e, "項目名,値\n架空F,1", { examId: e.examId });
  assert.equal(e.B.restore(e.S, file.data, { loss: true }).ok, true);
  assert.deepEqual(clone(e.S.data), clone(file.data));
  assert.deepEqual(status(e, BASE), ["same", "same", "same"]);
  assert.equal(e.ls.map.get("bodyGarden.state"), MAIN);
});

test("依頼文: 指示した見出しと状態は取り込みが読める。指示どおりの表は通る", () => {
  const e = env();
  const head = e.I.PROMPT.split("\n")[1];
  assert.equal(head, "記録ID,健診日,施設,項目名,値,単位,基準値,判定,状態,原本照合,照合メモ");
  for (const s of e.L.RESULT_STATES) assert.ok(e.I.PROMPT.includes(s), s);
  const cols = head.split(",");
  const row = (v) => `| ${v.join(" | ")} |`;
  const p = e.I.parse(
    [row(cols), row(cols.map(() => "---")), row(["a1", "2026-11-01", "架空クリニック", "架空A", "1,200", "mg/dL", "0〜9999", "A", "測定", "一致", ""]), row(["a2", "2026-11-01", "架空クリニック", "架空B", "", "", "", "", "読取不能", "", ""])].join("\n")
  );
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.equal(p.rows[0].rawValue, "1,200");
  assert.equal(p.rows[1].state, "読取不能");
});

test("画面: 取り込みの取消で置き換えは戻らないことを出す", () => {
  const src = fs.readFileSync(path.join(JS, "ui-health.js"), "utf8");
  assert.ok(src.includes("置き換えた結果は自動では元に戻りません"));
  assert.ok(src.includes("取り込みの取消では元に戻りません"));
});
