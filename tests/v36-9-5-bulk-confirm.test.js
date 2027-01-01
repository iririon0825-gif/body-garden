// v36.9.5 健診の一括確定。架空データだけを使う
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const JS = path.join(__dirname, "..", "js");
const NOW = new Date("2026-12-01T09:00:00Z");
const LATER = new Date("2026-12-02T09:00:00Z");
const clone = (o) => JSON.parse(JSON.stringify(o));
const KEY = "bgHealth.state";

function env() {
  const map = new Map([["bodyGarden.state", "架空の本体"]]);
  const ls = {
    map, fail: false, writes: 0,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem(k, v) {
      this.writes++;
      if (this.fail) throw new Error("quota");
      map.set(k, String(v));
    },
    removeItem: (k) => map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
  const ctx = vm.createContext({ localStorage: ls, console, Date, JSON, Math });
  for (const f of ["health-logic.js", "health-store.js", "health-backup.js", "health-trend.js"]) vm.runInContext(fs.readFileSync(path.join(JS, f), "utf8"), ctx, { filename: f });
  const get = (x) => vm.runInContext(x, ctx);
  return { ls, L: get("HealthLogic"), S: get("HealthStore"), B: get("HealthBackup") };
}

// 架空の健診1件に、未確認の結果を44件
function filled() {
  const e = env();
  assert.equal(e.S.create("架空", NOW).ok, true);
  const res = e.S.commit((d) => {
    const exam = e.L.addExam(d, { date: "2026-11-01", type: "定期健診" }, NOW);
    for (let i = 1; i <= 44; i++) e.L.addResult(d, exam.examId, { rawName: `架空項目${i}`, rawValue: String(i), rawUnit: "mg/dL" }, NOW);
    return exam.examId;
  });
  e.exam = res.value;
  return e;
}
const ids = (e) => Array.from(e.L.bulkTargets(e.S.data, e.exam).eligible, (r) => r.resultId);
const comparable = (e) => e.S.data.results.filter((r) => e.L.isComparable(e.S.data, r)).length;

test("44件を1回の書き込みで確定する。経年の比較に使え、履歴とバックアップに残る。本体は変わらない", () => {
  const e = filled();
  assert.equal(comparable(e), 0);
  const writes = e.ls.writes;
  const res = e.S.commit((d) => e.L.confirmMany(d, e.exam, ids(e), LATER));
  assert.equal(res.value, 44);
  assert.equal(e.ls.writes, writes + 1);
  assert.equal(comparable(e), 44);
  assert.equal(e.S.data.history.filter((h) => h.action === "confirm" && h.reason === "一括確定").length, 44);
  assert.equal(e.S.data.healthSchema, 2);
  const file = e.B.parse(e.B.serialize(e.S.data, LATER));
  assert.equal(file.ok, true);
  assert.equal(file.data.results.filter((r) => e.L.isConfirmed(r)).length, 44);
  assert.equal(e.ls.map.get("bodyGarden.state"), "架空の本体");
});

test("部分選択: 選んだ分だけ確定し、残りは未確認のまま。個別の確定と訂正も使える", () => {
  const e = filled();
  const pick = ids(e).slice(0, 10);
  assert.equal(e.S.commit((d) => e.L.confirmMany(d, e.exam, pick, LATER)).value, 10);
  assert.equal(comparable(e), 10);
  assert.equal(ids(e).length, 34);
  const rest = ids(e)[0];
  assert.equal(e.S.commit((d) => e.L.setConfirmed(d, rest, true, LATER, "")).ok, true);
  assert.equal(e.S.commit((d) => e.L.updateResult(d, pick[0], { rawName: "架空項目1", rawValue: "99" }, LATER, "")).ok, true);
  assert.equal(comparable(e), 10);
});

test("保存失敗と別タブの書き換え: 1件も確定しない", () => {
  const e = filled();
  const before = e.ls.map.get(KEY);
  e.ls.fail = true;
  assert.equal(e.S.commit((d) => e.L.confirmMany(d, e.exam, ids(e), LATER)).ok, false);
  assert.equal(e.ls.map.get(KEY), before);
  assert.equal(comparable(e), 0);
  e.ls.fail = false;
  e.ls.map.set(KEY, before + " ");
  assert.equal(e.S.commit((d) => e.L.confirmMany(d, e.exam, ids(e), LATER)).ok, false);
  assert.equal(e.ls.map.get(KEY), before + " ");
});

test("対象外: 取消済み・読取不能・同じ項目に違う値。混ぜて指定すると全体を断る。取消の健診は対象なし", () => {
  const e = filled();
  const all = ids(e);
  e.S.commit((d) => {
    e.L.setVoided(d, "results", all[0], true, LATER, "");
    e.L.addResult(d, e.exam, { rawName: "架空読めない", state: "読取不能" }, NOW);
    e.L.addResult(d, e.exam, { rawName: "架空項目2", rawValue: "200", rawUnit: "mg/dL" }, NOW);
    e.L.addResult(d, e.exam, { rawName: "架空未実施", state: "未実施" }, NOW);
  });
  const t = e.L.bulkTargets(e.S.data, e.exam);
  assert.equal(t.eligible.length, 43);
  assert.deepEqual(Array.from(t.excluded, (x) => x.why).sort(), ["取消済み", "同じ項目に違う値があります", "同じ項目に違う値があります", "読取不能"].sort());
  const before = e.ls.map.get(KEY);
  assert.equal(e.S.commit((d) => e.L.confirmMany(d, e.exam, [ids(e)[0], all[0]], LATER)).ok, false);
  assert.equal(e.S.commit((d) => e.L.confirmMany(d, e.exam, [], LATER)).ok, false);
  assert.equal(e.ls.map.get(KEY), before);
  e.S.commit((d) => e.L.setVoided(d, "exams", e.exam, true, LATER, ""));
  assert.equal(e.L.bulkTargets(e.S.data, e.exam).eligible.length, 0);
});
