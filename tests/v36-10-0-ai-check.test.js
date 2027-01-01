// v36.10.0: healthSchema 3（AI 照合の記録）。架空データだけを使う
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const JS = path.join(__dirname, "..", "js");
const NOW = new Date("2027-01-02T09:00:00Z");
const KEY = "bgHealth.state";
const COPY = "bgHealth.state.preSchema3";
const MAIN = '{"schemaVersion":11,"架空":true}';
const clone = (o) => JSON.parse(JSON.stringify(o));

function env(raw) {
  const map = new Map([["bodyGarden.state", MAIN]]);
  if (raw !== undefined) map.set(KEY, raw);
  const ls = {
    map, fail: new Set(), sets: [],
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem(k, v) {
      this.sets.push(k);
      if (this.fail.has(k)) throw new Error("quota");
      map.set(k, String(v));
    },
    removeItem: (k) => map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
  const ctx = vm.createContext({ localStorage: ls, console, Date, JSON, Math });
  vm.runInContext("function escapeHtml(v){return String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;')}", ctx);
  for (const f of ["health-logic.js", "health-store.js", "health-backup.js", "health-import.js", "health-trend.js", "ui-health-trend.js"]) vm.runInContext(fs.readFileSync(path.join(JS, f), "utf8"), ctx, { filename: f });
  const get = (x) => vm.runInContext(x, ctx);
  return { ls, L: get("HealthLogic"), S: get("HealthStore"), B: get("HealthBackup"), I: get("HealthImport"), T: get("HealthTrend"), U: get("HealthTrendUI") };
}

const HEAD = "記録ID,健診日,項目名,値,単位,原本照合,書込確認,照合メモ";
const table = (...rows) => [HEAD, ...rows].join("\n");
function imported(e, ...rows) {
  const d = e.L.emptyData("架空", NOW);
  const parsed = e.I.parse(table(...rows));
  assert.equal(parsed.ok, true, String(parsed.errors));
  const res = e.I.apply(d, { newExam: { type: "定期健診", date: "2026-11-01", facility: "", originalRef: "" } }, parsed, [], NOW);
  return { d, examId: res.examId };
}
const states = (e, d) => d.results.map((r) => e.L.reviewState(d, r));
const ROWS = ["1,2026-11-01,架空A,10,mg/dL,一致,,", "2,2026-11-01,架空B,20,mg/dL,不一致,,桁が違う", "3,2026-11-01,架空C,30,mg/dL,,一致,", "4,2026-11-01,架空D,40,mg/dL,,,"];

// 版2の保存データ（36.9.5 が書く形）
function v2(e) {
  const d = e.L.emptyData("架空", NOW);
  const x = e.L.addExam(d, { date: "2026-11-01" }, NOW);
  const r = e.L.addResult(d, x.examId, { rawName: "架空A", rawValue: "1" }, NOW);
  e.L.setConfirmed(d, r.resultId, true, NOW, "");
  d.healthSchema = 2;
  return JSON.stringify(d);
}

test("取り込み: 一致だけが AI照合。書込確認だけでは照合済みにしない。本人確認は付かない", () => {
  const e = env();
  const { d, examId } = imported(e, ...ROWS);
  assert.deepEqual(clone(states(e, d)), ["ai", "check", "unconfirmed", "unconfirmed"]);
  assert.ok(d.results.every((r) => !e.L.isConfirmed(r) && !e.L.isComparable(d, r)));
  assert.equal(e.L.validate(d).length, 0);
  assert.deepEqual(clone(e.L.bulkTargets(d, examId).excluded.map((x) => x.why)), ["照合が不一致です"]);
  assert.equal(e.I.parse(table("1,2026-11-01,架空A,10,,はい,,")).ok, false);
  assert.equal(e.I.parse(table("1,,架空A,10,,一致,,")).ok, false, "照合の記録には健診日が要る");
  assert.equal(e.I.parse(table("1,,架空A,10,,未照合,未確認,")).rows[0].verification, null);
});

test("経年: 切り替えがオフなら出さない。オンは別の印。要確認は出さない", () => {
  const e = env();
  const { d } = imported(e, ...ROWS);
  const { columns } = e.T.columns(d, "checkup");
  const kinds = (ai) => clone(e.T.rows(d, columns, ai).map((r) => r.cells[0].kind));
  assert.deepEqual(kinds(false), ["unconfirmed", "unconfirmed", "unconfirmed", "unconfirmed"]);
  assert.deepEqual(kinds(true), ["ai", "unconfirmed", "unconfirmed", "unconfirmed"]);
  const row = e.T.rows(d, columns, true)[0];
  assert.equal(e.T.series(columns, row).series[0].points[0].ai, true);
  assert.equal(e.U.showAi(d), false);
  e.U.setAi(d, true);
  assert.equal(e.U.showAi(d), true);
  assert.equal(e.U.showAi(e.L.emptyData("別人", NOW)), false);
  assert.match(e.U.html(d), /AI照合・本人未確認/);
});

test("無効化: 訂正・健診日の訂正・取消の解除で一致は外れる。不一致は内容を直すまで残る", () => {
  for (const op of [
    (e, d, x) => e.L.updateExam(d, x, { date: "2026-11-02" }, NOW, ""),
    (e, d, x) => (e.L.setVoided(d, "exams", x, true, NOW, ""), e.L.setVoided(d, "exams", x, false, NOW, "")),
    (e, d) => (e.L.setVoided(d, "results", d.results[0].resultId, true, NOW, ""), e.L.setVoided(d, "results", d.results[0].resultId, false, NOW, "")),
    (e, d) => e.L.updateResult(d, d.results[0].resultId, { rawName: "架空A", rawValue: "11", rawUnit: "mg/dL" }, NOW, ""),
  ]) {
    const e = env();
    const { d, examId } = imported(e, ...ROWS);
    op(e, d, examId);
    assert.equal(e.L.reviewState(d, d.results[0]), "unconfirmed");
    assert.equal(e.L.validate(d).length, 0);
  }
  const e = env();
  const { d } = imported(e, ...ROWS);
  const bad = d.results[1].resultId;
  e.L.setVoided(d, "results", bad, true, NOW, "");
  e.L.setVoided(d, "results", bad, false, NOW, "");
  assert.equal(e.L.reviewState(d, d.results[1]), "check");
  e.L.updateResult(d, bad, { rawName: "架空B", rawValue: "21", rawUnit: "mg/dL" }, NOW, "");
  assert.equal(e.L.reviewState(d, d.results[1]), "unconfirmed");
});

test("再取り込み: 照合の結果だけ反映できる。確認済と訂正した値には付けない。取り込みの回は変えない", () => {
  const e = env();
  const { d, examId } = imported(e, "1,2026-11-01,架空A,10,mg/dL,,,", "2,2026-11-01,架空B,20,mg/dL,,,", "3,2026-11-01,架空C,30,mg/dL,,,");
  const [a, b, c] = d.results;
  e.L.setConfirmed(d, b.resultId, true, NOW, "");
  e.L.updateResult(d, c.resultId, { rawName: "架空C", rawValue: "31", rawUnit: "mg/dL" }, NOW, "");
  const parsed = e.I.parse(table("1,2026-11-01,架空A,10,mg/dL,一致,,", "2,2026-11-01,架空B,20,mg/dL,一致,,", "3,2026-11-01,架空C,30,mg/dL,一致,,"));
  assert.deepEqual(clone(e.I.plan(d, examId, parsed.rows).map((p) => p.options)), [["skip", "verify"], ["skip"], ["skip"]]);
  const importId = a.source.importId;
  const res = e.I.apply(d, { examId }, parsed, ["verify"], NOW);
  assert.deepEqual([res.verified, res.added, res.replaced], [1, 0, 0]);
  assert.equal(d.results[0].source.importId, importId);
  assert.equal(e.L.reviewState(d, d.results[0]), "ai");
  assert.equal(e.I.importsOf(d, examId)[0].resultIds.length, 3);
  assert.equal(e.L.validate(d).length, 0);
});

test("同じ項目に違う値があると、AI照合の値は出さない", () => {
  const e = env();
  const { d } = imported(e, "1,2026-11-01,架空A,10,mg/dL,一致,,", "2,2026-11-01,架空A,11,mg/dL,一致,,");
  assert.deepEqual(clone(states(e, d)), ["unconfirmed", "unconfirmed"]);
});

test("移行: 版2は壊れ扱いにせず、読むだけでは書かない。最初の保存の前に原文を控える", () => {
  const raw = v2(env());
  const e = env(raw);
  assert.equal(e.S.load(), "ok");
  assert.equal(e.ls.sets.length, 0);
  assert.equal(e.S.data.healthSchema, 3);
  assert.equal(e.S.commit((d) => e.L.addExam(d, { date: "2026-12-01" }, NOW)).ok, true);
  assert.equal(e.ls.map.get(COPY), raw);
  assert.deepEqual(e.ls.sets, [COPY, KEY]);
  assert.equal(JSON.parse(e.ls.map.get(KEY)).healthSchema, 3);
  assert.ok(e.L.isConfirmed(e.S.data.results[0]));
  assert.equal(e.ls.map.get("bodyGarden.state"), MAIN);
  for (const key of [COPY, KEY]) {
    const f = env(raw);
    f.S.load();
    f.ls.fail.add(key);
    assert.equal(f.S.commit((d) => f.L.addExam(d, { date: "2026-12-01" }, NOW)).ok, false);
    assert.equal(f.ls.map.get(KEY), raw);
  }
});

test("検査: 版2に照合の記録があれば不合格。版3でも形と版を確かめる。版4は新しい版", () => {
  const e = env();
  const { d } = imported(e, ...ROWS);
  assert.ok(e.L.validate(Object.assign(clone(d), { healthSchema: 2 })).length > 0);
  for (const fn of [(v) => (v.rev = 99), (v) => (v.pdf = "OK"), (v) => (v.extra = 1), (v) => delete v.note]) {
    const x = clone(d);
    fn(x.results[0].verification);
    assert.ok(e.L.validate(x).length > 0);
  }
  assert.equal(env(JSON.stringify(Object.assign(clone(d), { healthSchema: 4 }))).S.load(), "newer");
});

test("バックアップ: 版3の往復。版2で戻すと消える照合の件数を出し、確認なしでは書かない", () => {
  const e = env();
  const { d } = imported(e, ...ROWS);
  e.ls.map.set(KEY, JSON.stringify(d));
  e.S.load();
  const back = e.B.parse(e.B.serialize(e.S.data, NOW));
  assert.deepEqual(clone(back.data), clone(e.S.data));
  const old = clone(e.S.data);
  old.healthSchema = 2;
  old.results.forEach((r) => delete r.verification);
  const parsed = e.B.parse(e.B.serialize(old, NOW));
  assert.equal(parsed.fromSchema, 2);
  assert.equal(e.B.preview(e.S, parsed.data).diff.verificationLost, 3);
  assert.equal(e.B.restore(e.S, parsed.data, {}).code, "NEED_LOSS");
});
