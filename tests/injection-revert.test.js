// v35.3: 期限のあとの取り消し「投与を取り消して予定に戻す」。設計：body-garden-docs/v35.2-design.md §4-6・§4-8
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadEnv } = require("./helpers");
const { loadDoneUi, todayState, done, core, semantic, D, admin, sched, clone } = require("./injection-done-helpers");

// DONE! で記録した直後の状態（10/14 12:00）
function recorded(opts) {
  const env = loadEnv();
  const ui = loadDoneUi(env);
  const s = todayState(env, opts);
  const before = core(s);
  assert.equal(done(ui, s).code, "OK");
  ui.advance(11 * 60 * 1000);
  return { env, ui, s, before, id: s.injections.at(-1).id };
}
const revert = ({ ui, s, id }) => ui.L.applyRevertAdministration(s, id, ui.Done._now());
const stockView = (ui, s) => clone({ summary: ui.Stock.summary(s, "2026-10-14"), breakdown: ui.Stock.breakdown(s), forecast: ui.Stock.forecast(s, D(2026, 10, 14, 12, 0)) });

test("効果: 予定の記録が残り、DONE! 前と同じ内容に戻る（予定日・予定時刻・定例日・定例は変わらない）", () => {
  const x = recorded();
  const schedule = clone(x.s.injectionSchedule);
  const r = revert(x);
  assert.equal(r.ok, true);
  assert.equal(r.wasCounted, true);
  assert.equal(x.s.injections.length, x.before.injections.length);
  assert.deepEqual(semantic(x.s.injections.at(-1)), semantic(x.before.injections.at(-1)));
  assert.deepEqual(clone(x.s.injections[0]), x.before.injections[0], "ほかの記録は変えない");
  assert.deepEqual(clone(x.s.injectionSchedule), schedule);
  assert.equal(x.ui.L.homeSummary(x.s, x.ui.Done._now()).mode, "today");
  assert.match(x.ui.Done.cardInnerHtml(x.s), /DONE!/);
});

test("在庫: 残り・内訳（用量別・薬剤別）・最終投与予定日が DONE! 前に戻る", () => {
  const env = loadEnv();
  const ui = loadDoneUi(env);
  const s = todayState(env);
  s.stockProducts.push({ id: 1, name: "テスト薬剤A" });
  s.injections[0].productId = 1;
  const stock = stockView(ui, s);
  assert.equal(done(ui, s).code, "OK");
  assert.equal(revert({ ui, s, id: s.injections.at(-1).id }).ok, true);
  assert.deepEqual(stockView(ui, s), stock);
});

test("予定日を過ぎてから戻すと、打ち忘れの判定に戻る。本人のメモは残す", () => {
  const x = recorded();
  x.s.injections.at(-1).comment = "本人のメモ";
  x.ui.clock.t = D(2026, 10, 16, 12, 0);
  assert.equal(revert(x).ok, true);
  assert.equal(x.s.injections.at(-1).comment, "本人のメモ");
  assert.equal(x.ui.L.homeSummary(x.s, x.ui.Done._now()).mode, "missed");
});

test("使えない条件では、何も変えずに失敗する", () => {
  const cases = {
    手動の記録_予定日なし: [({ s }) => (s.injections.at(-1).scheduledAt = null), "NOT_REVERTIBLE"],
    予定日より後の投与_makeup: [({ s }) => (s.injections.at(-1).kind = "makeup"), "NOT_REVERTIBLE"],
    legacy: [({ s }) => (s.injections.at(-1).kind = "legacy"), "NOT_REVERTIBLE"],
    定例の時刻を変えた: [({ ui, s }) => assert.equal(ui.L.applyRegularTime(s, "10:00", ui.Done._now()).ok, true), "SCHEDULE_CHANGED"],
    定例の曜日を変えた: [({ s }) => (s.injectionSchedule.regular = { ...s.injectionSchedule.regular, id: 2, weekday: 4 }), "SCHEDULE_CHANGED"],
    定例の版が無い記録: [({ s }) => (s.injections.at(-1).scheduleVersionId = null), "SCHEDULE_CHANGED"],
    最新でない: [({ env, s }) => admin(env, s, "2026-10-14", "20:00", { regularDate: null, kind: "manual" }), "NOT_LATEST"],
    同じ回の記録がもう1件: [({ env, s }) => admin(env, s, "2026-10-14", "08:00"), "DUPLICATE_ROUND"],
    次の予定がある: [({ ui, s }) => assert.equal(ui.L.applyScheduleNext(s, { date: "2026-10-21", time: "09:00" }, ui.Done._now()).ok, true), "HAS_SCHEDULED"],
    後の回が記録済み_実施日は手前: [({ env, s }) => admin(env, s, "2026-10-13", "09:00", { regularDate: "2026-10-21", scheduledAt: "2026-10-21" }), "NOT_LATEST"],
    孤立した予定が残っている: [({ env, s }) => sched(env, s, "2026-10-07", "09:00", { scheduleVersionId: 1 }), "HAS_SCHEDULED"],
  };
  for (const [label, [apply, code]] of Object.entries(cases)) {
    const x = recorded();
    apply(x);
    const state = core(x.s);
    const r = revert(x);
    assert.equal(r.ok, false, label);
    assert.equal(r.code, code, label);
    assert.deepEqual(core(x.s), state, label);
  }
  const x = recorded();
  assert.equal(x.ui.L.applyRevertAdministration(x.s, 999, x.ui.Done._now()).ok, false);
  assert.equal(x.ui.L.applyRevertAdministration(x.s, x.s.injections[0].id, x.ui.Done._now()).code, "NOT_LATEST");
});

test("前の回の実施日を後ろへ直して「最新」になっても、後の回が記録済みなら戻さない", () => {
  const x = recorded();
  x.s.injections[0].administeredAt = "2026-10-15"; // 10/7 の回を、10/14 の回より後の実施日に修正した形
  const state = core(x.s);
  assert.equal(x.ui.L.applyRevertAdministration(x.s, x.s.injections[0].id, x.ui.Done._now()).code, "NOT_LATEST");
  assert.deepEqual(core(x.s), state);
});

test("数えていない記録（対象外・確認待ち）は wasCounted=false。在庫は変わらない", () => {
  for (const stockCount of ["excluded", "review"]) {
    const x = recorded();
    x.s.injections.at(-1).stockCount = stockCount;
    const remaining = x.ui.Stock.summary(x.s, "2026-10-14").remaining;
    const r = revert(x);
    assert.equal(r.wasCounted, false, stockCount);
    assert.equal(x.ui.Stock.summary(x.s, "2026-10-14").remaining, remaining, stockCount);
  }
});

// ---------- 画面 ----------

test("確認画面: 数えている記録だけ「在庫が1本戻ります」と出し、「修正」を案内する。確定するまで何も変えない", () => {
  for (const [stockCount, hasStock] of [[null, true], ["excluded", false], ["review", false]]) {
    const x = recorded();
    x.s.injections.at(-1).stockCount = stockCount;
    x.env.get("UI").state = x.s;
    const state = core(x.s);
    x.ui.Inj._confirmRevert(x.id);
    assert.deepEqual(core(x.s), state);
    const c = x.ui.calls.confirm.at(-1);
    assert.equal(c.okLabel, "予定に戻す");
    assert.match(c.body, /日時・用量・部位・薬剤名）が消え、予定に戻ります/);
    assert.match(c.body, /「修正」を使ってください/);
    assert.equal(/在庫が1本戻ります/.test(c.body), hasStock, String(stockCount));
    c.onOk();
    assert.equal(x.s.injections.find((r) => r.id === x.id).status, "scheduled");
  }
});

test("画面: 次の予定があるときは、先に取り消すよう案内して、確認画面を出さない", () => {
  const x = recorded();
  x.env.get("UI").state = x.s;
  x.ui.L.applyScheduleNext(x.s, { date: "2026-10-21", time: "09:00" }, x.ui.Done._now());
  x.ui.Inj._confirmRevert(x.id);
  assert.equal(x.ui.calls.confirm.length, 0);
  assert.match(x.ui.calls.info.at(-1).body, /先に次回の予定を取り消してください/);
});

test("画面: 保存に失敗したら戻す前の状態のまま（並び順も）。もう一度実行できる。読み取り専用では実行しない", () => {
  const x = recorded();
  x.env.get("UI").state = x.s;
  x.s.injections.reverse();
  const state = core(x.s);
  x.env.ls.failSetKeys.add(x.env.STORAGE_KEY);
  x.ui.Inj._confirmRevert(x.id);
  x.ui.calls.confirm.at(-1).onOk();
  assert.deepEqual(core(x.s), state);
  assert.match(x.ui.calls.info.at(-1).body, /何も変更していません/);
  x.env.ls.failSetKeys.clear();
  x.env.Storage.readOnly = true;
  x.ui.calls.confirm.at(-1).onOk();
  assert.deepEqual(core(x.s), state);
  x.env.Storage.readOnly = false;
  x.ui.calls.confirm.at(-1).onOk();
  assert.equal(x.s.injections.find((r) => r.id === x.id).status, "scheduled");
});

test("予定に戻したあとは、残っていた即時 Undo の写しを実行できない", () => {
  const env = loadEnv();
  const ui = loadDoneUi(env);
  const s = todayState(env);
  assert.equal(done(ui, s).code, "OK");
  ui.advance(2000);
  assert.equal(ui.L.applyRevertAdministration(s, s.injections.at(-1).id, ui.Done._now()).ok, true);
  const state = core(s);
  ui.Done.undo(s);
  assert.deepEqual(core(s), state);
});
