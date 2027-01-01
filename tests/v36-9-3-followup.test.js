// v36.9.3 健診の予定・フォローと、健診の形式 1→2。架空データだけを使う
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const JS = path.join(__dirname, "..", "js");
const NOW = new Date("2026-12-01T09:00:00Z");
const MAIN = '{"schemaVersion":11,"架空":true}';
const clone = (o) => JSON.parse(JSON.stringify(o));
const KEY = "bgHealth.state";
const V1 = "bgHealth.state.preSchema3"; // 形式を上げる前の控え（v36.10.0 から版3の控え）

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
  for (const f of ["health-logic.js", "health-store.js", "health-backup.js", "health-plan.js", "ui-health-plan.js"]) vm.runInContext(fs.readFileSync(path.join(JS, f), "utf8"), ctx, { filename: f });
  const get = (x) => vm.runInContext(x, ctx);
  return { ls, L: get("HealthLogic"), S: get("HealthStore"), B: get("HealthBackup"), P: get("HealthPlan"), U: get("HealthPlanUI") };
}

// 版1の保存データ（36.9.2 が書く形）
function v1() {
  const L = env().L;
  const d = L.emptyData("テストA", NOW);
  const e = L.addExam(d, { date: "2026-03-10", type: "定期健診" }, NOW);
  L.addResult(d, e.examId, { rawName: "架空A", rawValue: "1", checked: true }, NOW);
  d.healthSchema = 1;
  delete d.followups;
  return JSON.stringify(d);
}
const loaded = (raw) => {
  const e = env(raw);
  assert.equal(e.S.load(), "ok");
  return e;
};
const add = (e, input) => e.S.commit((d) => e.L.addFollowup(d, input, NOW));

test("移行: 読むだけでは書き換えない。最初の保存の前に原文を控える。本体は変わらない", () => {
  const raw = v1();
  const e = loaded(raw);
  assert.equal(e.ls.map.get(KEY), raw);
  assert.equal(e.ls.sets.length, 0);
  assert.equal(add(e, { kind: "再検査", targets: "架空A" }).ok, true);
  assert.equal(e.ls.map.get(V1), raw);
  assert.deepEqual(e.ls.sets, [V1, KEY]);
  const saved = JSON.parse(e.ls.map.get(KEY));
  assert.equal(saved.healthSchema, 3);
  assert.equal(saved.results.length, 1);
  assert.equal(add(e, { kind: "要受診", targets: "架空B" }).ok, true);
  assert.equal(e.ls.map.get(V1), raw, "控えは書き直さない");
  assert.equal(e.ls.map.get("bodyGarden.state"), MAIN);
});

test("移行の失敗: 控えが作れない・本データが書けない・容量不足では、元のまま", () => {
  for (const key of [V1, KEY]) {
    const raw = v1();
    const e = loaded(raw);
    e.ls.fail.add(key);
    assert.equal(add(e, { kind: "再検査", targets: "架空A" }).ok, false);
    assert.equal(e.ls.map.get(KEY), raw);
  }
  const raw = v1();
  const e = loaded(raw);
  e.S.LIMIT_CHARS = e.S.MARGIN_CHARS + raw.length * 2 + MAIN.length + 300;
  assert.equal(add(e, { kind: "再検査", targets: "架空A" }).code, "FULL");
  assert.equal(e.ls.sets.length, 0, "控えだけを書かない");
});

test("控え: 内容の違う版1をもう一度上げても、前の控えを残す。復元が最初の書き込みでも控える", () => {
  const raw = v1();
  const e = loaded(raw);
  assert.equal(e.B.restore(e.S, clone(e.S.data), { loss: true }).ok, true);
  assert.equal(e.ls.map.get(V1), raw);
  assert.equal(e.B.restore(e.S, clone(e.S.data), { loss: true }).ok, true);
  assert.equal(e.ls.map.get(V1), raw, "2回目の復元でも残る");
  const other = v1();
  e.ls.map.set(KEY, other);
  e.S.load();
  add(e, { kind: "再検査", targets: "架空A" });
  assert.deepEqual(Array.from(e.S.v1CopyKeys(), (k) => e.ls.map.get(k)).sort(), [raw, other].sort());
  const file = e.B.serialize(JSON.parse(raw), NOW);
  assert.equal(JSON.parse(file).healthSchema, 1);
  assert.equal(e.B.parse(file).ok, true);
});

test("版の検査: 版1に予定があれば不合格。外側と中の版の不一致は中止。版4は新しい版", () => {
  const e = env();
  const d = JSON.parse(v1());
  assert.equal(e.L.validate(d).length, 0);
  assert.ok(e.L.validate(Object.assign({}, d, { followups: [] })).length > 0);
  const file = JSON.parse(e.B.serialize(d, NOW));
  file.healthSchema = 2;
  assert.equal(e.B.parse(JSON.stringify(file)).ok, false);
  assert.equal(env(JSON.stringify(Object.assign(d, { healthSchema: 4 }))).S.load(), "newer");
});

test("古いバックアップの復元: 消える予定の件数を出し、確認なしでは書かない", () => {
  const raw = v1();
  const e = loaded(raw);
  const old = e.B.parse(e.B.serialize(JSON.parse(raw), NOW));
  assert.equal(old.fromSchema, 1);
  add(e, { kind: "再検査", targets: "架空A" });
  const before = e.ls.map.get(KEY);
  const p = e.B.preview(e.S, old.data);
  assert.equal(p.diff.followupsLost, 1);
  assert.equal(p.needLoss, true);
  assert.equal(e.B.restore(e.S, old.data, {}).code, "NEED_LOSS");
  assert.equal(e.ls.map.get(KEY), before);
  const now = e.B.parse(e.B.serialize(e.S.data, NOW));
  assert.equal(now.counts.followups, 1);
});

test("予定の操作: 期限には決めた人が要る。予約済は予約日が要る。元の健診への紐付けは拒否。訂正と取消は履歴に残る", () => {
  const e = loaded(v1());
  const exam = e.S.data.exams[0].examId;
  for (const bad of [{ targets: "架空A", dueDate: "2027-01-10" }, { targets: "架空A", status: "予約済" }, { sourceExamId: exam, linkedExamId: exam }]) assert.equal(add(e, bad).ok, false);
  const res = add(e, { kind: "再検査", sourceExamId: exam, dueDate: "2027-01-10", dueSource: "医師指定" });
  const id = res.value.followupId;
  assert.equal(e.S.commit((d) => e.L.updateFollowup(d, id, { status: "予約済", reservedDate: "2027-01-05" }, NOW, "")).ok, true);
  assert.equal(e.S.commit((d) => e.L.setVoided(d, "followups", id, true, NOW, "")).ok, true);
  assert.equal(e.S.load(), "ok");
  assert.deepEqual(clone(e.S.data.history.map((h) => h.targetType)), ["followup", "followup"]);
  assert.deepEqual(clone(e.P.guidance(e.S.data, e.S.data.followups[0], "2027-02-01")), []);
});

test("案内: 1年後の目安、2か月前と1か月前、予約後は催促しない。予定・取消の健診では止まらない", () => {
  const e = loaded(v1());
  const d = e.S.data;
  assert.equal(e.P.next(d).estimate, "2027-03-10");
  assert.equal(e.P.addMonths("2028-02-29", 12), "2029-02-28");
  assert.ok(e.P.bookingNote("2027-03-10", "2027-01-09").includes("2027-01-10 から"));
  assert.ok(e.P.bookingNote("2027-03-10", "2027-01-10").includes("2か月前"));
  assert.ok(e.P.bookingNote("2027-03-10", "2027-02-10").includes("1か月前"));
  add(e, e.U.checkupPrefill(d));
  const id = e.S.data.followups[0].followupId;
  e.S.commit((x) => e.L.updateFollowup(x, id, { status: "予約済", reservedDate: "2027-03-12" }, NOW, ""));
  const text = () => e.P.guidance(e.S.data, e.S.data.followups[0], "2027-02-20").join("");
  assert.ok(text().includes("受診前") && !text().includes("予約の目安"));
  const planned = e.S.commit((x) => e.L.addExam(x, { date: "2027-03-12", type: "定期健診", status: "予定" }, NOW));
  assert.ok(!text().includes("新しい健診"), "予定の健診では止めない");
  e.S.commit((x) => e.L.updateExam(x, planned.value.examId, { status: "受診済" }, NOW, ""));
  assert.ok(text().includes("新しい健診"));
  e.S.commit((x) => e.L.setVoided(x, "exams", planned.value.examId, true, NOW, ""));
  assert.ok(!text().includes("新しい健診"));
});

test("再検査: 受診済→結果登録済→完了。紐付けた健診を取り消すと結果登録済を外す。期限は入力した日だけ", () => {
  const e = loaded(v1());
  add(e, { kind: "再検査", targets: "架空A" });
  const f = () => e.S.data.followups[0];
  assert.deepEqual(clone(e.P.guidance(e.S.data, f(), "2030-01-01")), ["期限の指定はありません。"]);
  const exam = e.S.commit((d) => e.L.addExam(d, { date: "2026-11-20", type: "再検査" }, NOW)).value.examId;
  e.S.commit((d) => e.L.updateFollowup(d, f().followupId, { status: "受診済", linkedExamId: exam }, NOW, ""));
  assert.ok(e.P.guidance(e.S.data, f(), "2026-12-01").join("").includes("結果を登録"));
  e.S.commit((d) => e.L.addResult(d, exam, { rawName: "架空A", rawValue: "2" }, NOW));
  assert.ok(e.P.guidance(e.S.data, f(), "2026-12-01").join("").includes("結果登録済"));
  assert.equal(e.S.commit((d) => e.L.setVoided(d, "exams", exam, true, NOW, "")).ok, true);
  assert.equal(e.P.hasResults(e.S.data, exam), false);
  assert.ok(e.U.html(e.S.data, NOW).includes("紐付けた健診は取消か予定"));
  assert.equal(e.S.commit((d) => e.L.updateFollowup(d, f().followupId, { status: "完了" }, NOW, "")).ok, true);
});

test("空の予定は保存しない。期限や予約日が未定でも、中身があれば保存できる。保存済みの空の予定は読めて復元もできる", () => {
  const e = loaded(v1());
  const exam = e.S.data.exams[0].examId;
  for (const bad of [{}, { kind: "定期健診" }, { kind: "再検査", note: "メモだけ" }, { kind: "要受診", dueDate: "2027-01-10", dueSource: "医師指定" }, { kind: "再検査", targets: "  " }]) assert.equal(add(e, bad).ok, false, JSON.stringify(bad));
  assert.equal(e.ls.sets.length, 0);
  for (const good of [{ kind: "再検査", targets: "架空A" }, { kind: "要受診", instruction: "受診する（架空）" }, { kind: "再検査", sourceExamId: exam }, { kind: "定期健診", dueDate: "2027-03-01", dueSource: "本人" }, { kind: "定期健診", status: "予約済", reservedDate: "2027-03-02" }]) assert.equal(add(e, good).ok, true, JSON.stringify(good));
  const d = clone(e.S.data);
  d.followups[0].targets = "";
  assert.equal(e.L.validate(d).length, 0);
  assert.equal(e.B.parse(e.B.serialize(d, NOW)).ok, true);
});
