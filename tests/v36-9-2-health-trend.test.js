// v36.9.2 健診の経年比較。架空データだけを使う（2024年3月・2025年3月・2026年1月・2026年12月）
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const JS = path.join(__dirname, "..", "js");
const NOW = new Date("2027-01-01T00:00:00Z");
const clone = (o) => JSON.parse(JSON.stringify(o));

function env() {
  const writes = [];
  const localStorage = { getItem: () => null, setItem: (k) => writes.push(k), removeItem: (k) => writes.push(k) };
  const ctx = vm.createContext({ localStorage, console, Date, JSON, Math });
  vm.runInContext("function escapeHtml(v){return String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;')}", ctx);
  for (const f of ["health-logic.js", "health-trend.js", "ui-health-trend.js"]) vm.runInContext(fs.readFileSync(path.join(JS, f), "utf8"), ctx, { filename: f });
  const get = (x) => vm.runInContext(x, ctx);
  return { L: get("HealthLogic"), T: get("HealthTrend"), U: get("HealthTrendUI"), writes };
}

function sample() {
  const e = env();
  const L = e.L;
  const d = L.emptyData("テストA", NOW);
  const exam = (date, type, facility, note) => L.addExam(d, { date, type, facility, note }, NOW);
  const add = (x, rawName, rawValue, more) => L.addResult(d, x.examId, Object.assign({ rawName, rawValue, checked: true }, more), NOW);
  const y24 = exam("2024-03-01", "定期健診", "架空病院A");
  const y25 = exam("2025-03-01", "人間ドック", "架空病院B", "架空の所見メモ");
  const y26a = exam("2026-01-15", "外来採血", "架空クリニック");
  const y26b = exam("2026-12-01", "定期健診", "架空病院A");
  add(y24, "LDLコレステロール", "120", { rawUnit: "mg/dL", rawRefText: "70〜139" });
  add(y26a, "LDLコレステロール", "150", { rawUnit: "mg/dL" });
  add(y26b, "LDLコレステロール", "110", { rawUnit: "mg/dl", rawRefText: "65-163（施設B式）" });
  add(y24, "空腹時血糖", "5.0", { rawUnit: "mmol/L" });
  add(y25, "空腹時血糖", "95", { rawUnit: "mg/dL" });
  add(y26b, "空腹時血糖", "92", { rawUnit: "mg/dL", method: "架空法" });
  add(y24, "尿蛋白", "(−)", { valueType: "qual" });
  add(y25, "胸部X線", "異常なし", { valueType: "text" });
  add(y24, "CRP", "<0.1", { rawUnit: "mg/dL" });
  add(y25, "AST", "30", { checked: false });
  const gone = add(y26b, "ALT", "40", {});
  L.setVoided(d, "results", gone.resultId, true, NOW, "");
  add(y26b, "γ-GT", "", { state: "未実施" });
  return Object.assign(e, { d, exams: { y24, y25, y26a, y26b } });
}
const row = (e, name, scope = "all") => e.T.rows(e.d, e.T.columns(e.d, scope).columns).find((r) => r.name === name);
const kinds = (e, name, scope) => clone(row(e, name, scope).cells.map((c) => c.kind));

test("列: 古い順。健診のみは外来を外し、件数を示す。予定と取消は含まない", () => {
  const e = sample();
  e.L.addExam(e.d, { date: "2027-02-01", status: "予定" }, NOW);
  const checkup = e.T.columns(e.d, "checkup");
  assert.deepEqual(clone(checkup.columns.map((x) => x.date)), ["2024-03-01", "2025-03-01", "2026-12-01"]);
  assert.equal(checkup.hidden, 1);
  assert.equal(e.T.columns(e.d, "all").columns.length, 4);
  e.L.setVoided(e.d, "exams", e.exams.y25.examId, true, NOW, "");
  assert.equal(e.T.columns(e.d, "all").voided, 1);
  assert.equal(e.T.columns(e.d, "all").columns.length, 3);
});

test("表: 未検査・未確認・取消・未実施を区別する。未確認の値は出さない", () => {
  const e = sample();
  assert.deepEqual(kinds(e, "LDLコレステロール"), ["value", "none", "value", "value"]);
  assert.deepEqual(kinds(e, "AST"), ["none", "unconfirmed", "none", "none"]);
  assert.deepEqual(kinds(e, "ALT"), ["none", "none", "none", "voided"]);
  assert.deepEqual(kinds(e, "γ-GT"), ["none", "none", "none", "state"]);
  assert.equal(row(e, "AST").cells[1].results.length, 0);
  const html = e.U.html(e.d);
  assert.ok(!html.includes(">30<") && html.includes("未確認") && html.includes("未検査"));
});

test("分類: 優先する7分類。分類に書いた名前が優先", () => {
  const T = env().T;
  const g = (n, c) => T.groupOf(n, c);
  assert.deepEqual(
    ["中性脂肪", "HDL-C", "HbA1c", "ヘモグロビンA1c", "尿糖", "eGFR", "尿アルブミン", "γ-GTP", "AST(GOT)", "収縮期血圧", "ヘモグロビン", "Hb", "BMI", "腹囲", "HBs抗原", "CRP"].map((n) => g(n)),
    ["lipid", "lipid", "glucose", "glucose", "glucose", "kidney", "kidney", "liver", "liver", "pressure", "anemia", "anemia", "body", "body", "other", "other"]
  );
  assert.equal(g("架空項目", "脂質"), "lipid");
});

test("グラフ: 欠けた回は null。単位か測定法が違う値は別の系列。不等号つきは点にしない", () => {
  const e = sample();
  const cols = e.T.columns(e.d, "all").columns;
  const ldl = e.T.series(cols, row(e, "LDLコレステロール"));
  assert.equal(ldl.series.length, 1, "大文字小文字だけの違いは同じ単位");
  assert.deepEqual(clone(ldl.series[0].points.map((p) => p && p.y)), [120, null, 150, 110]);
  const sugar = e.T.series(cols, row(e, "空腹時血糖"));
  assert.equal(sugar.series.length, 3);
  assert.equal(row(e, "空腹時血糖").mixedUnits, true);
  const crp = e.T.series(cols, row(e, "CRP"));
  assert.deepEqual([crp.series.length, crp.excluded], [0, 1]);
  assert.ok(row(e, "CRP").cells[0].results[0].rawValue === "<0.1");
});

test("画面: 目的が題・指標が副題。基準値は回ごとの原文。所見は一覧。判定の言葉を足さない", () => {
  const e = sample();
  e.U.scope = "all";
  const table = e.U.html(e.d);
  assert.ok(table.includes("基準 70〜139") && table.includes("基準 65-163（施設B式）"));
  assert.ok(table.includes("架空病院A") && table.includes("架空クリニック"));
  e.U.action("tsub", "graph");
  const graph = e.U.html(e.d);
  assert.ok(graph.includes("脂質の経年") && graph.includes("LDLコレステロール（mg/dL）"));
  e.U.action("tsub", "findings");
  const notes = e.U.html(e.d);
  assert.ok(notes.includes("架空の所見メモ") && notes.includes("胸部X線: 異常なし") && notes.includes("尿蛋白: (−)"));
  for (const h of [table, graph, notes]) assert.ok(!/改善|悪化|正常です|異常値/.test(h));
});

test("読むだけ: データを変えず、保存領域にも書かない", () => {
  const e = sample();
  const before = JSON.stringify(e.d);
  for (const scope of ["checkup", "all"]) for (const sub of ["table", "graph", "findings"]) {
    Object.assign(e.U, { scope, sub });
    e.U.html(e.d);
  }
  assert.equal(JSON.stringify(e.d), before);
  assert.deepEqual(e.writes, []);
});

test("採血条件: 血糖・中性脂肪は条件不明を表とグラフに示し、値は表で見える。A1cやLDLには付けない", () => {
  const e = sample();
  for (const [n, want] of [["空腹時血糖", "採血"], ["血糖", "採血"], ["中性脂肪", "採血"], ["TG", "採血"], ["インスリン", "採血"], ["尿糖", "採尿"], ["尿中グルコース", "採尿"], ["HbA1c", ""], ["LDLコレステロール", ""], ["TGAb", ""]]) assert.equal(e.T.conditionKind(n), want, n);
  e.U.scope = "all";
  const table = e.U.html(e.d);
  assert.ok(table.includes("採血条件は不明") && table.includes("同じ条件での変化とは限りません") && table.includes("95 mg/dL"));
  e.U.action("tsub", "graph");
  e.U.action("tgroup", "glucose");
  assert.ok(e.U.html(e.d).includes("同じ条件の値かは確認できません"));
  e.U.action("tgroup", "lipid");
  assert.ok(!e.U.html(e.d).includes("採血条件"));
  assert.equal(e.d.healthSchema, 3); // v36.10.0 で健診の形式は 3
});

test("尿糖は採尿条件の注意にする。採血条件とは表示しない", () => {
  const e = sample();
  e.L.addResult(e.d, e.exams.y24.examId, { rawName: "尿糖", rawValue: "100", rawUnit: "mg/dL", checked: true }, NOW);
  const only = e.T.rows(e.d, e.T.columns(e.d, "all").columns).find((r) => r.name === "尿糖");
  assert.equal(only.condition, "採尿");
  e.U.scope = "all";
  const table = e.U.html(e.d);
  assert.ok(table.includes("採尿条件は不明") && table.includes("「採血条件は不明」「採尿条件は不明」"));
  e.U.action("tsub", "graph");
  e.U.action("tgroup", "glucose");
  const graph = e.U.html(e.d);
  assert.ok(graph.includes("採尿条件（空腹時・食後など）") && graph.includes("採血条件（空腹時・食後など）"));
});
