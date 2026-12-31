"use strict";
// v36.8 第1段：目標・モードの履歴、目標変更後の再判定、保存失敗の巻き戻し、復元（架空データ）
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const plain = (o) => JSON.parse(JSON.stringify(o));

function loadEnv(today = "2030-06-10") {
  const store = new Map();
  const ctx = {
    console,
    localStorage: {
      fail: false,
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem(k, v) {
        if (this.fail) throw new Error("quota");
        store.set(k, String(v));
      },
      removeItem: (k) => store.delete(k),
    },
  };
  vm.createContext(ctx);
  const files = ["js/data.js", "js/storage.js", "js/calc.js", "js/record-logic.js", "js/skin-logic.js", "js/logic.js", "js/backup.js"];
  const code = files.map((f) => fs.readFileSync(path.join(ROOT, f), "utf8")).join("\n");
  vm.runInContext(`${code};todayISODate = () => "${today}";this.env={createDefaultState,Logic,Backup,Storage,Calc};`, ctx);
  return { ...ctx.env, ls: ctx.localStorage };
}

function base(env) {
  const s = env.createDefaultState();
  s.profile.heightCm = 160;
  s.profile.startWeight = 70;
  s.goals.goal1 = { type: "weight", value: 60, achievedAt: null, postAchievementChoice: null };
  s.goals.goal2 = null;
  return s;
}
const weigh = (env, s, date, weight) => env.Logic.afterWeightSave(s, { date, weight });
function change(env, s, fn) {
  const before = plain(s.goals);
  const height = s.profile.heightCm;
  fn(s);
  env.Logic.applyGoalChange(s, before, height);
}
const targets = (s) => s.goals.goalHistory.filter((h) => h.detail && h.detail.field === "target");

test("達成の履歴に当時の目標値が残り、体重が戻っても達成は消えない", () => {
  const env = loadEnv();
  const s = base(env);
  weigh(env, s, "2030-05-01", 59.8);
  assert.equal(s.goals.goal1.achievedAt, "2030-05-01");
  assert.equal(s.goals.goalHistory[0].detail.targetWeightKg, 60);
  weigh(env, s, "2030-05-02", 62);
  assert.equal(s.goals.goal1.achievedAt, "2030-05-01");
});

test("目標を変えると改めて判定し、変更日より前の記録では達成しない。過去の達成は残る", () => {
  const env = loadEnv("2030-06-10");
  const s = base(env);
  weigh(env, s, "2030-05-01", 57);
  change(env, s, (x) => (x.goals.goal1.value = 58));
  assert.equal(s.goals.goal1.achievedAt, null);
  assert.equal(s.goals.goal1.targetSetOn, "2030-06-10");
  assert.equal(targets(s)[0].detail.from.achievedAt, "2030-05-01");
  assert.equal(s.goals.goalHistory[0].detail.targetWeightKg, 60);
  weigh(env, s, "2030-06-09", 57);
  assert.equal(s.goals.goal1.achievedAt, null);
  weigh(env, s, "2030-06-10", 57);
  assert.equal(s.goals.goal1.achievedAt, "2030-06-10");
});

test("身長だけの修正・換算値が同じ型の置き換えでは、達成を消さない", () => {
  const env = loadEnv();
  const s = base(env);
  s.goals.goal1 = { type: "bmi", value: 22, achievedAt: "2030-05-01", postAchievementChoice: null };
  change(env, s, (x) => (x.profile.heightCm = 160.5));
  assert.equal(s.goals.goal1.achievedAt, "2030-05-01");
  assert.equal(targets(s).length, 0);
  change(env, s, (x) => (x.goals.goal1 = { ...x.goals.goal1, type: "weight", value: env.Logic.targetKg(x.goals.goal1, 160.5) }));
  assert.equal(s.goals.goal1.achievedAt, "2030-05-01");
});

test("判定する目標：goal2の削除→再追加、「維持する」の後の追加。維持モードは変えない", () => {
  const env = loadEnv();
  const s = base(env);
  weigh(env, s, "2030-05-01", 59);
  env.Logic.resolveGoalChoice(s, "goal1", "maintain");
  assert.equal(s.goals.mode, "maintenance");
  change(env, s, (x) => (x.goals.goal2 = { type: "weight", value: 57, achievedAt: null, postAchievementChoice: null }));
  assert.equal(s.goals.activeGoal, 2);
  assert.equal(s.goals.mode, "maintenance");
  change(env, s, (x) => {
    x.goals.goal2 = null;
    x.goals.activeGoal = 1;
  });
  change(env, s, (x) => (x.goals.goal2 = { type: "weight", value: 56, achievedAt: null, postAchievementChoice: null }));
  assert.equal(s.goals.activeGoal, 2);
  assert.equal(targets(s).length, 3);
  change(env, s, (x) => (x.goals.goal1.value = 55));
  assert.equal(s.goals.activeGoal, 1);
});

test("旧データ：当時の目標値や移行日を作らない", () => {
  const env = loadEnv();
  const s = base(env);
  s.goals.goal1.achievedAt = "2029-01-01";
  s.goals.mode = "maintenance";
  change(env, s, () => {});
  env.Logic.confirmMaintenanceMode(s);
  assert.deepEqual(plain(s.goals.goalHistory), []);
});

test("維持準備と維持モードへの各経路で、切り替えた日が1回だけ残る", () => {
  const env = loadEnv("2030-06-10");
  for (const enter of [
    (s) => env.Logic.resolveBmi21Alert(s, { date: "2030-06-10" }, "viewPrep"),
    (s) => env.Logic.resolveBmi20Alert(s, "viewPrep"),
  ]) {
    const s = base(env);
    enter(s);
    env.Logic.confirmMaintenanceMode(s);
    env.Logic.confirmMaintenanceMode(s);
    const modes = s.goals.goalHistory.map((h) => [h.detail.field, h.detail.to, h.detail.on]);
    assert.deepEqual(plain(modes), [["mode", "maintenancePrep", "2030-06-10"], ["mode", "maintenance", "2030-06-10"]]);
  }
});

test("保存に失敗したら、目標・案内・プロフィールを元に戻す", () => {
  const env = loadEnv();
  const s = base(env);
  const before = plain([s.goals, s.guardrails, s.profile]);
  env.ls.fail = true;
  const ok = env.Logic.saveOrRevert(s, () => {
    s.profile.heightCm = 170;
    s.guardrails.bmi20.acknowledgedAt = "x";
    env.Logic.resolveBmi20Alert(s, "viewPrep");
  });
  assert.equal(ok, false);
  assert.deepEqual(plain([s.goals, s.guardrails, s.profile]), before);
  env.ls.fail = false;
});

test("書き出し→復元で履歴が残る。不正な値は拒否し、項目の無い旧履歴は通す", () => {
  const env = loadEnv();
  const s = base(env);
  weigh(env, s, "2030-05-01", 59);
  change(env, s, (x) => (x.goals.goal1.value = 58));
  env.Logic.confirmMaintenanceMode(s);
  s.goals.goalHistory.push({ id: 9, timestamp: "2030-01-01T00:00:00.000Z", type: "choiceMade", goalKey: "goal1", detail: { choice: "maintain" } });
  const r = env.Backup.parse(env.Backup.serialize(s), s);
  assert.equal(r.ok, true);
  assert.deepEqual(plain(r.state.goals), plain(s.goals));
  for (const bad of [
    (x) => (x.goals.goal1.targetSetOn = "zzz"),
    (x) => (x.goals.goalHistory[0].detail = null),
    (x) => (x.goals.goalHistory[1].detail.on = "<img>"),
    (x) => (x.goals.goalHistory[1].detail.to = { type: "weight", value: "a" }),
  ]) {
    const copy = plain(s);
    bad(copy);
    assert.notEqual(env.Backup.validateState(copy).errors.length, 0);
  }
});

test("履歴が減る復元は件数を出す", () => {
  const env = loadEnv();
  const s = base(env);
  weigh(env, s, "2030-05-01", 59);
  const old = plain(s);
  old.goals.goalHistory = [];
  assert.equal(env.Backup.lostRecords(old, s).goalHistory, 1);
  assert.equal(env.Backup.lostRecords(s, s).goalHistory, undefined);
});
