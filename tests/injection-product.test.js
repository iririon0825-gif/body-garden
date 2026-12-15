// v35.0: 投与の画面の薬剤名（初期選択の条件・保存する値）、未設定の件数、薬剤名の採番と空の要素
// すべてメモリ上のダミー。実データには触れない

const test = require("node:test");
const assert = require("node:assert/strict");
const { setup, baseState, withOpening, order, product, ok, loadStockUi, D, admin, clone } = require("./stock-helpers");

const TODAY = D(2026, 12, 10, 12, 0);
const day = "2026-12-10";

// 直前（12/3）を含む、指定した日付の記録に薬剤名を付ける
function name(s, dates, id) {
  for (const r of s.injections) if (dates.includes(r.administeredAt)) r.productId = id;
}

function ready() {
  const { env, S, L } = setup();
  const s = baseState(env);
  const p = product(S, s, "薬A");
  return { env, S, L, s, p };
}

const input = (over = {}) => ({ date: day, time: "09:00", dose: 2.5, noLink: true, confirmDose: true, confirmInterval: true, ...over });
const suggest = (L, s, over = {}) => clone(L.productSuggestion(s, { date: day, dose: 2.5, ...over }, TODAY));
const NONE = { selected: null, previous: null };

// ---------- 初期選択の条件 ----------

test("初期選択: 今日の記録で、直前の記録に薬剤名があり、用量が同じなら選ぶ", () => {
  const { L, s, p } = ready();
  name(s, ["2026-12-03"], p.id);
  assert.deepEqual(suggest(L, s), { selected: p.id, previous: null });
});

test("初期選択: 用量が違う・用量が未選択・実施日が今日でないときは、選ばず候補も出さない", () => {
  const { L, s, p } = ready();
  name(s, ["2026-12-03"], p.id);
  assert.deepEqual(suggest(L, s, { dose: 5 }), NONE);
  assert.deepEqual(suggest(L, s, { dose: null }), NONE);
  assert.deepEqual(suggest(L, s, { date: "2026-12-09" }), NONE);
  assert.deepEqual(suggest(L, s, { date: "" }), NONE);
});

test("初期選択: 直前が用量違いなら、以前に同じ用量の記録があっても候補を出さない", () => {
  const { L, s, p } = ready();
  name(s, ["2026-11-26", "2026-12-03"], p.id);
  s.injections.find((r) => r.administeredAt === "2026-12-03").dose = 5;
  assert.deepEqual(suggest(L, s), NONE);
});

test("初期選択: 直前が未設定なら選ばない。以前の同じ用量の薬剤名を候補として返すだけ", () => {
  const { S, L, s, p } = ready();
  const q = product(S, s, "薬B");
  name(s, ["2026-11-19"], p.id);
  name(s, ["2026-11-26"], q.id);
  assert.deepEqual(suggest(L, s), { selected: null, previous: { productId: q.id, name: "薬B", date: "2026-11-26", dose: 2.5 } });
  // 同じ用量の候補が無ければ、何も出さない
  assert.deepEqual(suggest(L, s, { dose: 7.5 }), NONE);
});

test("初期選択: 直前の薬剤名の参照先が無いときは、未設定と同じ扱い", () => {
  const { L, s, p } = ready();
  name(s, ["2026-11-26"], p.id);
  name(s, ["2026-12-03"], 99);
  const r = suggest(L, s);
  assert.equal(r.selected, null);
  assert.equal(r.previous.productId, p.id);
});

test("初期選択: 直前の記録は「数えない」「要確認」も含む。予定・見送りは含まない", () => {
  const { env, L, s, p } = ready();
  name(s, ["2026-12-03"], p.id);
  admin(env, s, "2026-12-05", "09:00", { stockCount: "excluded" });
  assert.equal(suggest(L, s).selected, null, "直前が数えない記録で未設定なら選ばない");
  assert.equal(suggest(L, s).previous.productId, p.id);
});

test("初期選択: 記録が1件も無ければ何もしない。同じ日の記録は時刻が後のものが直前", () => {
  const { env, S, L, s, p } = ready();
  const empty = clone(s);
  empty.injections = [];
  assert.deepEqual(suggest(L, empty), NONE);
  const q = product(S, s, "薬B");
  admin(env, s, "2026-12-04", "20:00", { productId: q.id });
  admin(env, s, "2026-12-04", "08:00", { productId: p.id });
  assert.equal(suggest(L, s).selected, q.id);
});

// ---------- 保存する値 ----------

test("保存: 新しい記録に薬剤名を数値で保存する（画面の値が文字列でも）。バックアップの検証を通る", () => {
  const { env, L, s, p } = ready();
  const r = ok(L.applyAdministration(s, input({ productId: String(p.id) }), TODAY));
  assert.strictEqual(r.record.productId, p.id);
  assert.equal(typeof r.record.productId, "number");
  assert.deepEqual(clone(env.Backup.validateState(clone(s)).errors), []);
});

test("保存: 予定を投与済みにする経路でも薬剤名を保存する", () => {
  const { L, s, p } = ready();
  const planned = s.injections.find((r) => r.status === "scheduled");
  const r = ok(L.applyAdministration(s, input({ recordId: planned.id, noLink: false, productId: String(p.id) }), TODAY));
  assert.equal(r.record.id, planned.id);
  assert.equal(r.record.status, "administered");
  assert.strictEqual(r.record.productId, p.id);
});

test("保存: 薬剤名を送らなければ項目を作らない。null は未設定として保存する", () => {
  const { L, s } = ready();
  const a = ok(L.applyAdministration(s, input(), TODAY));
  assert.equal("productId" in a.record, false);
  const b = ok(L.applyAdministration(s, input({ time: "10:00", productId: null }), TODAY));
  assert.strictEqual(b.record.productId, null);
});

test("保存: 登録の無い薬剤名は INVALID_PRODUCT で、何も変えない", () => {
  const { L, s } = ready();
  for (const bad of [99, "99", ""]) {
    const before = JSON.stringify(s);
    assert.equal(L.applyAdministration(s, input({ productId: bad }), TODAY).code, "INVALID_PRODUCT");
    const target = s.injections.find((r) => r.status === "administered");
    assert.equal(L.applyEditAdministration(s, target.id, input({ date: target.administeredAt, productId: bad }), TODAY).code, "INVALID_PRODUCT");
    assert.equal(JSON.stringify(s), before);
  }
});

test("修正: 薬剤名は指定したときだけ変える。送らなければ、参照先の無い値もそのまま残る", () => {
  const { L, s, p } = ready();
  const target = s.injections.find((r) => r.administeredAt === "2026-12-03");
  target.productId = 99;
  const base = { date: target.administeredAt, time: target.administeredTime, dose: target.dose, confirmDose: true, confirmInterval: true };
  ok(L.applyEditAdministration(s, target.id, { ...base, comment: "メモ" }, TODAY));
  assert.strictEqual(target.productId, 99);
  ok(L.applyEditAdministration(s, target.id, { ...base, productId: String(p.id) }, TODAY));
  assert.strictEqual(target.productId, p.id);
  ok(L.applyEditAdministration(s, target.id, { ...base, productId: null }, TODAY));
  assert.strictEqual(target.productId, null);
  assert.equal(target.stockCount, null);
  assert.equal(target.dose, 2.5);
});

test("保存: 薬剤名がそろうと薬剤別の残りが確定し、残数の計算は薬剤名に左右されない", () => {
  const { env, S, L } = setup();
  const s = withOpening(env, S);
  const p = product(S, s, "薬A");
  s.injectionStock.openingBreakdown[0].productId = p.id;
  name(s, s.injections.map((r) => r.administeredAt), p.id);
  assert.equal(S.breakdown(s).productMode, "confirmed");
  const before = S.summary(s).remaining;
  ok(L.applyAdministration(s, input({ productId: p.id }), TODAY));
  assert.equal(S.breakdown(s).productMode, "confirmed");
  assert.equal(S.summary(s).remaining, before - 1);
});

// ---------- 未設定の件数と画面の文言 ----------

test("未設定の件数: 残りの計算に含む投与だけを数える。参照先の無い薬剤名も未設定", () => {
  const { S, s, p } = ready();
  assert.equal(S.unnamedCountedRecords(s).length, 10);
  name(s, ["2026-10-01"], p.id);
  name(s, ["2026-10-08"], 99);
  s.injections.find((r) => r.administeredAt === "2026-10-15").stockCount = "excluded";
  assert.equal(S.unnamedCountedRecords(s).length, 8);
});

test("在庫カード: 未設定があれば件数と「薬剤名を設定」を出す（要確認の状態でも）", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  const s = withOpening(env, S);
  let html = ui.summaryHtml(s);
  assert.match(html, /薬剤名が未設定：10件/);
  assert.match(html, /data-stk="link">薬剤名を設定</);
  s.injections[0].stockCount = "review";
  html = ui.summaryHtml(s);
  assert.match(html, /残り：要確認/);
  assert.match(html, /薬剤名が未設定：9件/);
});

test("在庫カード: 投与がすべて設定済みで在庫側が未設定なら、在庫の確認を案内する。そろえば何も出さない", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  const s = withOpening(env, S);
  const p = product(S, s, "薬A");
  name(s, s.injections.map((r) => r.administeredAt), p.id);
  let html = ui.summaryHtml(s) + ui.detailHtml(s);
  assert.match(html, /薬剤別の残り：未確定/);
  assert.match(html, /在庫（内訳・注文・調整）の薬剤名を確認してください/);
  assert.doesNotMatch(html, /薬剤名を設定</);
  s.injectionStock.openingBreakdown[0].productId = p.id;
  html = ui.summaryHtml(s);
  assert.doesNotMatch(html, /在庫（内訳・注文・調整）の薬剤名/);
  assert.doesNotMatch(html, /薬剤名を設定</);
});

test("在庫の画面: 「数える／数えない」と薬剤名が別の設定であることと、投与画面の初期選択を説明する", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  const html = ui.manageHtml(withOpening(env, S));
  assert.match(html, /投与の画面では、前回と同じ用量のとき、前回の薬剤名を選んだ状態で開きます/);
  assert.match(html, /「数える／数えない」は残り本数に含めるかどうかの設定/);
  assert.doesNotMatch(html, /アプリは推測で設定しません/);
});

// ---------- 薬剤名の採番と、配列内の空の要素 ----------

test("採番: 空の要素があっても追加できる。空の要素は消さない", () => {
  const { env, S } = setup();
  assert.equal(env.get("nextSequentialId")([null, { id: 3 }, undefined]), 4);
  const s = baseState(env);
  s.stockProducts = [null, { id: 2, name: "薬A" }];
  s.stockOrders = [null];
  s.stockAdjustments = [null];
  assert.equal(product(S, s, "薬B").id, 3);
  assert.equal(order(S, s).id, 1);
  ok(S.applyAddAdjustment(s, { date: "2026-12-01", pens: -1, reason: "discard", doseMg: 2.5, productId: null, memo: "" }, D(2026, 12, 8, 12, 0)));
  assert.equal(s.stockProducts[0], null);
  assert.equal(s.stockProducts.length, 3);
  assert.equal(s.stockOrders[0], null);
  assert.equal(s.stockOrders.length, 2);
  assert.equal(s.stockAdjustments[0], null);
  assert.equal(s.stockAdjustments.length, 2);
});

test("採番: 参照先の無い productId があっても、新しい薬剤名はその番号を使わない（勝手に紐付かない）", () => {
  const places = [
    (s) => (s.injections[0].productId = 5),
    (s) => (s.injectionStock.openingBreakdown = [{ doseMg: 2.5, productId: 5, pens: 24 }]),
    (s) => (s.stockOrders = [{ id: 1, productId: 5, doseMg: 2.5, quantity: 1, receipts: [] }]),
    (s) => (s.stockAdjustments = [null, { id: 1, productId: 5, doseMg: 2.5, pens: -1 }]),
  ];
  for (const put of places) {
    const { env, S } = setup();
    const s = baseState(env);
    put(s);
    const before = clone({ i: s.injections, k: s.injectionStock, o: s.stockOrders, a: s.stockAdjustments });
    const p = product(S, s, "薬A");
    assert.equal(p.id, 6);
    assert.deepEqual(clone({ i: s.injections, k: s.injectionStock, o: s.stockOrders, a: s.stockAdjustments }), before, "既存の記録は書き換えない");
  }
});

test("採番: 参照が無ければ従来どおり、今ある薬剤名の次の番号", () => {
  const { env, S } = setup();
  const s = baseState(env);
  assert.equal(product(S, s, "薬A").id, 1);
  assert.equal(product(S, s, "薬B").id, 2);
});
