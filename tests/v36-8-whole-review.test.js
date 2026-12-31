"use strict";
// v36.8 第2段：全期間レビューの集計と表示（架空データ）
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const plain = (o) => JSON.parse(JSON.stringify(o));

function loadEnv() {
  const ctx = { console, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } };
  vm.createContext(ctx);
  const files = ["js/data.js", "js/storage.js", "js/calc.js", "js/record-logic.js", "js/logic.js", "js/trend-logic.js", "js/protein-habit-logic.js", "js/highlight-logic.js", "js/whole-review-logic.js", "js/ui-whole-review.js"];
  const code = files.map((f) => read(f)).join("\n");
  vm.runInContext(`${code};function escapeHtml(v){return String(v).replace(/[&<>"']/g,(c)=>"&#"+c.charCodeAt(0)+";")};todayISODate=()=>"2030-06-30";this.env={createDefaultState,Logic,HighlightLogic,WholeReviewLogic,WholeReviewUI};`, ctx);
  return ctx.env;
}

const day = (n) => new Date(Date.UTC(2030, 0, 1 + n)).toISOString().slice(0, 10);
function fixture(env, count = 40) {
  const s = env.createDefaultState();
  s.profile.heightCm = 160;
  s.profile.startWeight = 70;
  s.profile.startDate = day(0);
  for (let i = 0; i < count; i++) {
    s.dailyRecords.push({ date: day(i), weight: 70 - i * 0.1, bodyComposition: { bodyFatMass: 20 - i * 0.05, muscleMass: 40, visceralFat: 8, bodyFatPct: 30 } });
  }
  return s;
}

test("はじめと最新、体組成の中央値。state は書き換えない", () => {
  const env = loadEnv();
  const s = fixture(env);
  const before = JSON.stringify(s);
  const r = env.WholeReviewLogic.summarize(s, "2030-06-30");
  assert.equal(r.weight.count, 40);
  assert.equal(r.weight.changeKg.toFixed(1), "-3.9");
  assert.deepEqual(plain(r.composition.map((c) => c.key)), ["bodyFatMass", "muscleMass", "visceralFat", "bodyFatPct"]);
  assert.equal(r.composition[0].medians.headCount, 14);
  assert.equal(JSON.stringify(s), before);
});

test("期間が重なる・件数が足りないときは中央値を出さない。記録なしでも表示できる", () => {
  const env = loadEnv();
  assert.equal(env.WholeReviewLogic.summarize(fixture(env, 20), "2030-06-30").composition[0].medians, null);
  const empty = env.createDefaultState();
  const html = env.WholeReviewUI.html(empty, "x", "2030-06-30");
  assert.match(html, /体重を記録すると表示されます/);
});

test("目標の履歴：当時の目標は記録がある分だけ。変更に番号、維持の開始日は未記録なら推測しない", () => {
  const env = loadEnv();
  const s = fixture(env);
  s.goals.goal1 = { type: "weight", value: 60, achievedAt: day(5), postAchievementChoice: null };
  s.goals.goal2 = null;
  s.goals.mode = "maintenance";
  s.goals.goalHistory = [
    { id: 1, timestamp: "2030-01-06T00:00:00.000Z", type: "achieved", goalKey: "goal1", detail: { date: day(5), weight: 69.5 } },
    { id: 2, timestamp: "2030-01-11T00:00:00.000Z", type: "edited", goalKey: "goal1", detail: { field: "target", on: day(10), from: { type: "weight", value: 61, targetWeightKg: 61 }, to: { type: "weight", value: 60, targetWeightKg: 60 } } },
  ];
  const r = env.WholeReviewLogic.summarize(s, "2030-06-30");
  assert.equal(r.maintenanceSince, null);
  assert.deepEqual(plain(r.history.map((h) => h.no || 0)), [0, 1]);
  const html = env.WholeReviewUI.html(s, "x", "2030-06-30");
  assert.match(html, /当時の目標は未記録/);
  assert.match(html, /61\.00kg から 60\.00kg に変更/);
  assert.match(html, /開始日 未記録/);
  s.goals.goal1.value = 58;
  assert.equal(env.WholeReviewLogic.summarize(s, "2030-06-30").goals[0].unrecorded, true);
});

test("画面の文に、評価・原因の語を入れない", () => {
  const env = loadEnv();
  const s = fixture(env);
  const text = env.WholeReviewUI.html(s, "x", "2030-06-30").replace(/<[^>]+>/g, " ").replace(env.HighlightLogic.SOFT_NOTE, "");
  for (const w of env.HighlightLogic.FORBIDDEN_WORDS) assert.ok(!text.includes(w), w);
});

test("両タブは同じ表示を使い、読み込みは index.html に1回だけ", () => {
  assert.match(read("js/ui-highlight.js"), /WholeReviewUI\.html\(state, "wr-rec", today\)/);
  assert.match(read("js/ui-composition.js"), /WholeReviewUI\.html\(state, "wr-comp", today\)/);
  const html = read("index.html");
  for (const f of ["whole-review-logic", "ui-whole-review"]) assert.equal([...html.matchAll(new RegExp(`js/${f}\\.js\\?t=1"`, "g"))].length, 1, f);
  for (const f of ["js/whole-review-logic.js", "js/ui-whole-review.js"]) assert.doesNotMatch(read(f), /localStorage|Storage\.save|\.setItem\(/);
});
