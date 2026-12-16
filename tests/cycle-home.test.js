// v35.2: HOME の月経カードの表示まとめ（CycleLogic.homeSummary。表示専用・保存しない）と、既存の記録・復元の挙動が変わらないこと

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadEnv, sampleState } = require("./helpers");

const D = (y, m, d, h = 12) => new Date(y, m - 1, d, h, 0, 0);
const e = (id, startDate, endDate) => ({ id, startDate, endDate, comment: "", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" });
const snap = (o) => JSON.parse(JSON.stringify(o));

function setup() {
  const env = loadEnv();
  const s = sampleState(env);
  s.cycleEntries = [];
  return { env, s, L: env.get("CycleLogic") };
}
// 28日周期・月経5日間の完了周期が3件＋現在の周期（11/24 開始・11/28 終了）。次の月経の予測は 12/22
const withHistory = (s) => {
  s.cycleEntries = [e(1, "2026-09-01", "2026-09-05"), e(2, "2026-09-29", "2026-10-03"), e(3, "2026-10-27", "2026-10-31"), e(4, "2026-11-24", "2026-11-28")];
  return s;
};
const sum = (L, s, now) => snap(L.homeSummary(s, now));

test("記録なし: status none。日数・フェーズ・次回の目安は出さない", () => {
  const { s, L } = setup();
  assert.deepEqual(sum(L, s, D(2026, 12, 15)), { status: "none", entryId: null, startDate: null, day: null, phase: null, phaseNote: null, nextDate: null });
});

test("月経間・完了周期が3件未満: フェーズは出さず「記録が少ない」。次回の目安も出さない", () => {
  const { s, L } = setup();
  s.cycleEntries = [e(1, "2026-12-01", "2026-12-05")];
  const r = sum(L, s, D(2026, 12, 15));
  assert.equal(r.status, "between");
  assert.equal(r.day, 15, "周期Day＝今日−最新の開始日＋1");
  assert.equal(r.phase, null);
  assert.equal(r.phaseNote, "few");
  assert.equal(r.nextDate, null);
});

test("月経間・完了周期が3件以上: 卵胞期・黄体期は常に「推定」。次回の目安を出す", () => {
  const { s, L } = setup();
  withHistory(s);
  const foll = sum(L, s, D(2026, 12, 3));
  assert.deepEqual(foll.phase, { key: "follicular", source: "estimated" });
  assert.equal(foll.nextDate, "2026-12-22");
  const lut = sum(L, s, D(2026, 12, 15));
  assert.deepEqual(lut.phase, { key: "luteal", source: "estimated" });
  assert.equal(lut.day, 22);
});

test("月経中（終了が未記録）: 月経期は「実測」。月経間が優先される状態にならない", () => {
  const { s, L } = setup();
  withHistory(s);
  s.cycleEntries.push(e(5, "2026-12-14", null));
  const r = sum(L, s, D(2026, 12, 15));
  assert.equal(r.status, "period");
  assert.equal(r.day, 2);
  assert.deepEqual(r.phase, { key: "period", source: "recorded" });
  assert.equal(r.nextDate, null);
  assert.equal(r.entryId, 5);
});

test("終了した当日は、月経期（実測）。翌日から卵胞期（推定）", () => {
  const { s, L } = setup();
  withHistory(s);
  assert.deepEqual(sum(L, s, D(2026, 11, 28)).phase, { key: "period", source: "recorded" });
  assert.deepEqual(sum(L, s, D(2026, 11, 29)).phase, { key: "follicular", source: "estimated" });
});

test("予測した次回開始日を過ぎたら「予定日を過ぎています」（帯が無くなっても表示を維持）。当日は「予定日です」", () => {
  const { s, L } = setup();
  withHistory(s);
  assert.equal(sum(L, s, D(2026, 12, 22)).phaseNote, "due");
  for (const d of [23, 25, 31]) {
    const r = sum(L, s, D(2026, 12, d));
    assert.equal(r.phase, null);
    assert.equal(r.phaseNote, "overdue", `12/${d}`);
    assert.equal(r.nextDate, "2026-12-22", "次回の目安は予測のまま");
  }
});

test("推定は保存しない: homeSummary は state を変えない（何度呼んでも同じ）", () => {
  const { env, s, L } = setup();
  withHistory(s);
  const before = JSON.stringify(s);
  L.homeSummary(s, D(2026, 12, 15));
  L.homeSummary(s, D(2026, 12, 30));
  assert.equal(JSON.stringify(s), before);
  assert.equal(env.ls.setCalls.length, 0);
  assert.equal(Object.keys(L.homeSummary(s, D(2026, 12, 15))).includes("estimatedAt"), false);
});

test("不正な状態でも例外にならず、優先順が決まっている（月経中が最優先・最新の月経中の記録を使う・未来の開始日は日数を出さない）", () => {
  const { s, L } = setup();
  // 重なった記録
  s.cycleEntries = [e(1, "2026-12-01", "2026-12-10"), e(2, "2026-12-05", "2026-12-12")];
  assert.doesNotThrow(() => L.homeSummary(s, D(2026, 12, 8)));
  assert.deepEqual(sum(L, s, D(2026, 12, 8)).phase, { key: "period", source: "recorded" }, "月経期が最優先");
  // 月経中の記録が2件（古い方が閉じていない）
  s.cycleEntries = [e(1, "2026-11-01", null), e(2, "2026-12-10", null)];
  const two = sum(L, s, D(2026, 12, 15));
  assert.equal(two.status, "period");
  assert.equal(two.entryId, 2, "開始日が最新の月経中の記録を使う");
  assert.equal(two.day, 6);
  // 古い記録だけが月経中のまま、新しい記録は閉じている
  s.cycleEntries = [e(1, "2026-11-01", null), e(2, "2026-12-10", "2026-12-12")];
  assert.doesNotThrow(() => L.homeSummary(s, D(2026, 12, 15)));
  assert.equal(sum(L, s, D(2026, 12, 15)).status, "period");
  // 未来の開始日
  s.cycleEntries = [e(1, "2027-01-10", null)];
  const fut = sum(L, s, D(2026, 12, 15));
  assert.equal(fut.day, null);
  assert.doesNotThrow(() => L.homeSummary(s, D(2026, 12, 15)));
  // 壊れた日付（バックアップの検証が通る範囲外の値でも、HOME が落ちない）
  s.cycleEntries = [{ id: 3, startDate: "bad", endDate: null }, e(4, "2026-12-10", "2026-12-12")];
  assert.doesNotThrow(() => L.homeSummary(s, D(2026, 12, 15)));
  s.cycleEntries = undefined;
  assert.equal(sum(L, s, D(2026, 12, 15)).status, "none");
});

test("既存の記録・復元の挙動は変わらない: revert で開始・終了・編集が直前と完全に一致。終了日は空に戻せない", () => {
  const { s, L } = setup();
  const now = D(2026, 12, 15);
  const b0 = snap(s.cycleEntries);
  const r1 = L.applyStart(s, { date: "2026-12-15", comment: "" }, now);
  assert.ok(r1.ok);
  const b1 = snap(s.cycleEntries);
  L.revert(s, r1.snapshot);
  assert.deepEqual(snap(s.cycleEntries), b0);
  L.applyStart(s, { date: "2026-12-10", comment: "" }, now);
  const open = L.openEntry(s);
  const before = snap(s.cycleEntries);
  const r2 = L.applyEnd(s, open.id, { date: "2026-12-14" }, now);
  assert.ok(r2.ok);
  L.revert(s, r2.snapshot);
  assert.deepEqual(snap(s.cycleEntries), before);
  const r3 = L.applyEdit(s, open.id, { startDate: "2026-12-09" }, null, now);
  assert.ok(r3.ok);
  L.revert(s, r3.snapshot);
  assert.deepEqual(snap(s.cycleEntries), before);
  const bad = L.applyEdit(s, open.id, { endDate: null }, null, now);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "INVALID_DECISION");
  assert.notDeepEqual(b1, b0);
});

test("開始・終了の検証は既存のまま（重なり・日付の逆転・未来日・二重の月経中）", () => {
  const { s, L } = setup();
  const now = D(2026, 12, 15);
  s.cycleEntries = [e(1, "2026-12-01", "2026-12-05")];
  assert.equal(L.applyStart(s, { date: "2026-12-03" }, now).code, "OVERLAP");
  assert.equal(L.applyStart(s, { date: "2026-12-20" }, now).code, "FUTURE_DATE");
  assert.ok(L.applyStart(s, { date: "2026-12-10" }, now).ok);
  assert.equal(L.applyStart(s, { date: "2026-12-12" }, now).code, "ALREADY_OPEN");
  const open = L.openEntry(s);
  assert.equal(L.applyEnd(s, open.id, { date: "2026-12-08" }, now).code, "END_BEFORE_START");
});
