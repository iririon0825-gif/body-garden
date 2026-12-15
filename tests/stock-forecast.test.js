// 在庫（v8）: 最終投与予定日の試算と、試算しない条件、画面の注意表示

const test = require("node:test");
const assert = require("node:assert/strict");
const { setup, baseState, withOpening, order, receive, product, ok, loadStockUi, NOW, D, admin, sched, clone } = require("./stock-helpers");

const stopCode = (S, s, now = NOW()) => {
  const f = S.forecast(s, now);
  return f.stop ? f.stop.code : null;
};
const allIds = (s) => s.injections.filter((r) => r.status === "administered").map((r) => r.id);

test("現在庫14本 → 2027-03-11。到着待ち12本を含む26本 → 2027-06-03（現在庫と分けて返す）", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  order(S, s);
  const f = S.forecast(s, NOW());
  assert.equal(f.stop, null);
  assert.equal(f.doseMg, 2.5);
  assert.deepEqual([f.current.ok, f.current.pens, f.current.firstDate, f.current.lastDate], [true, 14, "2026-12-10", "2027-03-11"]);
  assert.deepEqual([f.withAwaiting.ok, f.withAwaiting.pens, f.withAwaiting.awaitingPens, f.withAwaiting.lastDate], [true, 26, 12, "2027-06-03"]);
  assert.equal(f.current.unnamed, true);
});

test("試算は state を変えない", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  order(S, s);
  const before = JSON.stringify(s);
  S.forecast(s, NOW());
  assert.equal(JSON.stringify(s), before);
});

test("到着予定日が未入力、または現在庫の最終日より後なら、その旨を添える", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  order(S, s, { expectedDate: null });
  assert.match(S.forecast(s, NOW()).withAwaiting.arrivalNotes.join(""), /未入力/);
  const t = withOpening(env, S);
  order(S, t, { expectedDate: "2027-04-01" });
  assert.match(S.forecast(t, NOW()).withAwaiting.arrivalNotes.join(""), /間があく/);
});

test("残り1本は次の予定日。単発で日程を後ろへ変えた回の次は、変更後の日より後の定例日", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  ok(S.applyAddAdjustment(s, { date: "2026-12-07", pens: -13, reason: "correction", doseMg: 2.5 }, NOW()));
  assert.equal(S.forecast(s, NOW()).current.lastDate, "2026-12-10");
  const t = withOpening(env, S);
  const plan = t.injections.find((r) => r.status === "scheduled");
  plan.kind = "oneOffChange";
  plan.scheduledAt = "2026-12-12";
  assert.equal(S.forecast(t, NOW()).current.firstDate, "2026-12-12");
  assert.equal(S.forecast(t, NOW()).current.lastDate, "2027-03-11", "2本目は12/17。残り13回は定例の木曜");
});

test("単発で日程を前へ変えた回の次は、元の定例日より後の定例日", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  const plan = s.injections.find((r) => r.status === "scheduled");
  plan.kind = "oneOffChange";
  plan.scheduledAt = "2026-12-09";
  const f = S.forecast(s, NOW());
  assert.equal(f.current.firstDate, "2026-12-09");
  assert.equal(f.current.lastDate, "2027-03-11");
});

test("試算しない: 内訳が未設定", () => {
  const { env, S } = setup();
  assert.equal(stopCode(S, baseState(env)), "DOSE_UNCONFIRMED");
});

test("試算しない: 定例未設定・打ち忘れ・複数の予定・長い中断・在庫の確認待ち", () => {
  const { env, S } = setup();
  let s = withOpening(env, S);
  s.injectionSchedule.regular = null;
  assert.equal(stopCode(S, s), "NO_SCHEDULE");

  s = withOpening(env, S);
  assert.equal(stopCode(S, s, D(2026, 12, 14, 12, 0)), "MISSED");

  s = withOpening(env, S);
  sched(env, s, "2026-12-17", "09:00");
  assert.equal(stopCode(S, s), "MULTIPLE_PLANS");

  s = withOpening(env, S);
  s.injections = s.injections.filter((r) => r.status === "administered" && r.administeredAt <= "2026-11-05");
  const code = stopCode(S, s, D(2026, 12, 8, 12, 0));
  assert.ok(code === "MISSED" || code === "LONG_GAP", code);

  s = withOpening(env, S);
  s.injections[0].stockCount = "review";
  assert.equal(stopCode(S, s), "NEEDS_REVIEW");
});

test("試算しない: 基準用量と直近の用量が違う（古い基準用量のまま算出しない）", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  s.injectionSchedule.baseDoseMg = 5;
  assert.equal(stopCode(S, s), "BASE_DOSE_MISMATCH");
  s.injectionSchedule.baseDoseMg = 2.5;
  assert.equal(stopCode(S, s), null);
});

test("試算しない: 在庫の登録と投与記録が合わない", () => {
  const { env, S } = setup();
  const s = baseState(env);
  ok(S.applyOpeningBreakdown(s, [{ doseMg: 5, pens: 24 }], NOW()));
  assert.equal(stopCode(S, s), "INCONSISTENT");
});

test("別の用量の在庫は試算に足さず、換算もしない", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  const o = order(S, s, { doseMg: 5, quantity: 4 });
  ok(receive(S, s, o, 4));
  order(S, s, { doseMg: 7.5, quantity: 4 });
  const f = S.forecast(s, NOW());
  assert.equal(f.current.pens, 14);
  assert.equal(f.current.lastDate, "2027-03-11");
  assert.equal(f.otherDosePens, 4);
  assert.equal(f.withAwaiting, null, "別の用量の到着待ちは含めない");
});

test("直近の用量の在庫が無ければ、算出しない", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  ok(S.applyAddAdjustment(s, { date: "2026-12-07", pens: -14, reason: "discard", doseMg: 2.5 }, NOW()));
  assert.equal(S.forecast(s, NOW()).current.code, "NO_STOCK");
  order(S, s);
  const f = S.forecast(s, NOW());
  assert.equal(f.current.ok, false);
  assert.equal(f.withAwaiting.ok, true);
  assert.match(f.withAwaiting.arrivalNotes.join(""), /現在庫がありません/);
});

test("薬剤名を設定した後、薬剤名の無い投与が増えても、1種類なら注記付きで試算が続く", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const p = product(S, s, "テスト薬A");
  ok(S.applyOpeningBreakdown(s, [{ doseMg: 2.5, productId: p.id, pens: 24 }], NOW()));
  ok(S.applyLinkProduct(s, allIds(s), p.id, NOW()));
  assert.equal(S.forecast(s, NOW()).current.unnamed, false);
  s.injections.find((r) => r.status === "scheduled").scheduledAt = "2026-12-17";
  s.injections.find((r) => r.status === "scheduled").regularDate = "2026-12-17";
  admin(env, s, "2026-12-10", "09:00");
  const f = S.forecast(s, D(2026, 12, 11, 12, 0));
  assert.equal(f.stop, null);
  assert.equal(f.current.ok, true);
  assert.equal(f.current.unnamed, true);
  assert.equal(f.current.pens, 13);
});

test("同じ用量に2種類の薬剤名があれば停止する", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const a = product(S, s, "テスト薬A");
  const b = product(S, s, "テスト薬B");
  ok(S.applyOpeningBreakdown(s, [{ doseMg: 2.5, productId: a.id, pens: 12 }, { doseMg: 2.5, productId: b.id, pens: 12 }], NOW()));
  assert.equal(S.forecast(s, NOW()).current.code, "MULTIPLE_PRODUCTS");
});

test("直近の投与の薬剤名と在庫の薬剤名が違えば停止し、切り替え後の記録に薬剤名を付けると再開する", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const a = product(S, s, "テスト薬A");
  const b = product(S, s, "テスト薬B");
  ok(S.applyOpeningBreakdown(s, [{ doseMg: 2.5, productId: a.id, pens: 24 }], NOW()));
  ok(S.applyLinkProduct(s, allIds(s), a.id, NOW()));
  ok(S.applyAddAdjustment(s, { date: "2026-12-07", pens: -14, reason: "correction", doseMg: 2.5, productId: a.id }, NOW()));
  const o = order(S, s, { productId: b.id });
  ok(receive(S, s, o, 12));
  assert.equal(S.forecast(s, NOW()).current.code, "MULTIPLE_PRODUCTS");
  s.injections.find((r) => r.status === "scheduled").scheduledAt = "2026-12-17";
  s.injections.find((r) => r.status === "scheduled").regularDate = "2026-12-17";
  const rec = admin(env, s, "2026-12-10", "09:00");
  ok(S.applyLinkProduct(s, [rec.id], b.id, NOW()));
  const f = S.forecast(s, D(2026, 12, 11, 12, 0));
  assert.equal(f.current.ok, true, JSON.stringify(f));
  assert.equal(f.current.pens, 11);
});

test("到着待ちだけが別の薬剤なら、到着待ち込みの試算だけを停止する", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const a = product(S, s, "テスト薬A");
  const b = product(S, s, "テスト薬B");
  ok(S.applyOpeningBreakdown(s, [{ doseMg: 2.5, productId: a.id, pens: 24 }], NOW()));
  order(S, s, { productId: b.id });
  const f = S.forecast(s, NOW());
  assert.equal(f.current.ok, true);
  assert.equal(f.withAwaiting.ok, false);
  assert.equal(f.withAwaiting.code, "MULTIPLE_PRODUCTS");
});

// ---------- 画面の文言 ----------

test("画面: 試算には常に「治療の終了日ではない」「薬剤の同一性を示さない」を表示し、未設定を明示する", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  for (const s of [baseState(env), withOpening(env, S)]) {
    const html = ui.forecastHtml(s);
    assert.match(html, /治療の終了日ではありません/);
    assert.match(html, /薬剤が同一であることや、置き換えられることを示すものではありません/);
  }
  const s = withOpening(env, S);
  order(S, s);
  const html = ui.forecastHtml(s);
  assert.match(html, /薬剤名が未設定の在庫・投与を含みます/);
  assert.match(html, /現在庫（2\.5mg・14本）/);
  assert.match(html, /到着待ちを含む（26本。うち到着待ち12本）/);
});

test("画面: 当初の内訳（本数は増えない）と追加の注文は別の入口。薬剤名などはエスケープする", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  const s = withOpening(env, S);
  const p = product(S, s, "<img src=x>");
  order(S, s, { productId: p.id, vendor: "<b>店</b>", memo: "<script>" });
  const html = ui.manageHtml(s) + ui.summaryHtml(s);
  assert.match(html, /当初の24本の内訳を修正<span class="stk-btn-note">（本数は増えません）/);
  assert.match(html, /追加購入を登録/);
  assert.doesNotMatch(html, /追加の注文を登録/);
  assert.doesNotMatch(html, /<img|<script|<b>店/);
  assert.match(html, /&lt;img/);
});

test("画面: 注射タブの描画に在庫の表示がそろい、マイナスは0に切り捨てない", () => {
  const { env, S } = setup();
  loadStockUi(env);
  const el = { innerHTML: "" };
  env.ctx.document = { getElementById: (id) => (id === "injection-root" ? el : null), querySelectorAll: () => [] };
  const view = env.get("InjectionUI");
  view._now = NOW;
  const s = withOpening(env, S);
  view.render(s);
  assert.doesNotMatch(el.innerHTML, /表示できませんでした/);
  assert.match(el.innerHTML, /残り 14本/);
  assert.match(el.innerHTML, /最終投与予定日の試算/);
  s.injectionStock = { ...clone(s.injectionStock), initialPens: 8, openingBreakdown: null };
  view.render(s);
  assert.match(el.innerHTML, /残り -2本/);
  assert.match(el.innerHTML, /在庫の登録と投与記録が合いません/);
});

test("在庫の薬剤名がすべて分かっていて、在庫に無い薬剤名の投与記録があれば停止する（直近が薬剤名なしでも）", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const a = product(S, s, "テスト薬A");
  const b = product(S, s, "テスト薬B");
  ok(S.applyOpeningBreakdown(s, [{ doseMg: 2.5, productId: b.id, pens: 24 }], NOW()));
  ok(S.applyLinkProduct(s, allIds(s).slice(0, 9), a.id, NOW()));
  assert.equal(S.forecast(s, NOW()).current.code, "MULTIPLE_PRODUCTS");
  // 当初の内訳が薬剤名なしなら、記録した薬剤名が当初分かもしれないので、1種類のうちは続ける
  ok(S.applyOpeningBreakdown(s, [{ doseMg: 2.5, productId: null, pens: 24 }], NOW()));
  assert.equal(S.forecast(s, NOW()).current.ok, true);
});

// ---------- 保存できないとき ----------

test("画面: 保存に失敗した操作は、メモリ上にも残さない（登録し直しても二重に数えない）", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  const s = withOpening(env, S);
  const o = order(S, s);
  env.Storage.save(s);
  const before = JSON.stringify(s);
  const shown = [];
  const view = env.get("InjectionUI");
  view._info = (title) => shown.push(title);
  view._close = () => shown.push("close");
  view._reRender = () => shown.push("render");
  const input = { date: "2026-12-07", quantity: 4, confirmOpening: true, confirmDuplicate: true };
  const op = () => S.applyReceipt(s, o.id, input, NOW());

  const save = env.Storage.save;
  env.Storage.save = () => false;
  ui._commit(s, op);
  assert.equal(JSON.stringify(s), before);
  assert.deepEqual(shown, ["保存できませんでした"]);

  env.Storage.save = save;
  ui._commit(s, op);
  assert.equal(S.summary(s).remaining, 18);
  assert.equal(S.summary(s).received, 4);
});
