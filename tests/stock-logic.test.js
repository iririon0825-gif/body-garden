// 在庫（v8）: 残数の一元計算、当初の内訳、注文と分割入庫、調整、薬剤名、二重計上の確認

const test = require("node:test");
const assert = require("node:assert/strict");
const { setup, baseState, withOpening, order, receive, product, ok, NOW, admin, clone } = require("./stock-helpers");

test("総残数: 追加の記録が無ければ、これまでと同じ（24 − 投与10 = 14）", () => {
  const { env, S, L } = setup();
  const s = baseState(env);
  assert.equal(S.summary(s).remaining, 14);
  assert.equal(L.stockSummary(s).remaining, 14);
  assert.deepEqual(Object.keys(L.stockSummary(s)).sort(), ["initial", "needsReview", "over", "remaining", "reviewRecords", "used"]);
});

test("総残数: stockCount の review / excluded は数えない。counts と未設定は数える", () => {
  const { env, S } = setup();
  const s = baseState(env);
  s.injections[0].stockCount = "excluded";
  s.injections[1].stockCount = "review";
  s.injections[2].stockCount = "counts";
  const k = S.summary(s);
  assert.equal(k.used, 8);
  assert.equal(k.remaining, 16);
  assert.equal(k.needsReview, true);
});

test("総残数: 当初の本数より多く使った記録は、0で切り捨てずマイナスで返す", () => {
  const { env, S } = setup();
  const s = baseState(env);
  s.injectionStock.initialPens = 8;
  assert.equal(S.summary(s).remaining, -2);
  assert.equal(S.summary(s).over, true);
});

test("在庫の配列が欠けた・壊れたデータでも例外を出さない", () => {
  const { env, S } = setup();
  const s = baseState(env);
  s.stockOrders = [null, "x", { id: 1 }];
  s.stockAdjustments = undefined;
  s.stockProducts = {};
  assert.equal(S.summary(s).remaining, 14);
  assert.doesNotThrow(() => S.breakdown(s));
  assert.doesNotThrow(() => S.forecast(s, NOW()));
});

// ---------- 当初の内訳 ----------

test("当初の内訳を設定しても、残数は変わらない（本数は増えない）", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const before = clone(S.summary(s));
  const injections = clone(s.injections);
  ok(S.applyOpeningBreakdown(s, [{ doseMg: 2.5, productId: null, pens: 24 }], NOW()));
  assert.deepEqual(clone(S.summary(s)), before);
  assert.deepEqual(clone(s.injections), injections);
  assert.equal(s.injectionStock.initialPens, 24);
  assert.ok(s.injectionStock.openingBreakdownAt);
});

test("当初の内訳は、合計が当初の本数と一致しなければ保存しない", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const before = JSON.stringify(s);
  for (const rows of [[{ doseMg: 2.5, pens: 23 }], [{ doseMg: 2.5, pens: 24 }, { doseMg: 5, pens: 1 }], [{ doseMg: 3, pens: 24 }], [{ doseMg: 2.5, pens: 24, productId: 99 }], []]) {
    assert.equal(S.applyOpeningBreakdown(s, rows, NOW()).ok, false, JSON.stringify(rows));
  }
  assert.equal(JSON.stringify(s), before);
});

// ---------- 注文と分割入庫 ----------

test("注文を登録しただけでは残数は増えない（到着待ちにだけ入る）", () => {
  const { env, S } = setup();
  const s = baseState(env);
  order(S, s);
  const k = S.summary(s);
  assert.equal(k.remaining, 14);
  assert.equal(k.awaiting, 12);
});

test("分割入庫: 12本の注文に4本、続けて8本。費用の置き場所は注文に1つだけ", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const o = order(S, s);
  ok(receive(S, s, o, 4, "2026-12-06"));
  assert.equal(S.summary(s).remaining, 18);
  assert.equal(S.awaitingPens(o), 8);
  ok(receive(S, s, o, 8, "2026-12-07"));
  assert.equal(S.summary(s).remaining, 26);
  assert.equal(S.awaitingPens(o), 0);
  assert.equal(new Set(o.receipts.map((r) => r.id)).size, 2);
  assert.ok(o.receipts.every((r) => !("charges" in r)));
  assert.equal(s.stockOrders.length, 1);
});

test("到着待ちを超える入庫・未来の日付・0本は保存しない", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const o = order(S, s);
  const before = JSON.stringify(s);
  assert.equal(receive(S, s, o, 13).code, "OVER_AWAITING");
  assert.equal(receive(S, s, o, 4, "2026-12-09").code, "INVALID_DATE");
  assert.equal(receive(S, s, o, 0).code, "INVALID_QUANTITY");
  assert.equal(receive(S, s, o, NaN).code, "INVALID_QUANTITY");
  assert.equal(JSON.stringify(s), before);
});

test("入庫の取り消し: 履歴は残り、到着待ちに戻り、登録し直せる", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const o = order(S, s);
  const r = ok(receive(S, s, o, 12)).receipt;
  assert.equal(S.summary(s).remaining, 26);
  ok(S.applyVoidReceipt(s, o.id, r.id, NOW()));
  assert.equal(S.summary(s).remaining, 14);
  assert.equal(S.awaitingPens(o), 12);
  assert.equal(o.receipts.length, 1, "消さずに残す");
  assert.equal(S.applyVoidReceipt(s, o.id, r.id, NOW()).ok, false, "二度は取り消せない");
  const again = ok(receive(S, s, o, 12)).receipt;
  assert.notEqual(again.id, r.id);
  assert.equal(S.summary(s).remaining, 26);
});

test("二重操作の防止: 画面を開いた後に注文が変わっていれば保存しない", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const o = order(S, s);
  const opened = S.orderStamp(o);
  const input = { date: "2026-12-07", quantity: 4, confirmOpening: true, confirmDuplicate: true };
  ok(S.applyReceipt(s, o.id, input, NOW(), opened));
  assert.equal(S.applyReceipt(s, o.id, input, NOW(), opened).code, "STALE_SOURCE");
  assert.equal(S.summary(s).remaining, 18);
});

test("同じ日・同じ本数の入庫は、確認が無ければ保存しない", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const o = order(S, s);
  ok(receive(S, s, o, 4));
  const r = S.applyReceipt(s, o.id, { date: "2026-12-07", quantity: 4, confirmOpening: true }, NOW());
  assert.equal(r.code, "CONFIRM_REQUIRED");
  assert.ok(r.needs.includes("duplicate"));
});

test("当初在庫との二重計上の確認: setupAt が無くても、基準日以前の入庫は確認が要る", () => {
  const { env, S } = setup();
  const s = baseState(env);
  assert.equal(s.injectionStock.setupAt, null);
  const o = order(S, s);
  assert.equal(S.baselineDate(s), "2026-10-01", "最初の投与日");
  assert.equal(S.receiptWarnings(s, o, { date: "2026-09-28", quantity: 1 }).mayBeOpening, true);
  assert.equal(S.receiptWarnings(s, o, { date: "2026-12-07", quantity: 1 }).mayBeOpening, false);
  const r = S.applyReceipt(s, o.id, { date: "2026-10-01", quantity: 1 }, NOW());
  assert.equal(r.code, "CONFIRM_REQUIRED");
  assert.ok(r.needs.includes("opening"));
});

test("当初在庫との二重計上の確認: setupAt があればその日。決められないときは常に確認する", () => {
  const { env, S } = setup();
  const s = baseState(env);
  s.injectionStock.setupAt = "2026-09-29T03:00:00.000Z";
  assert.equal(S.baselineDate(s), "2026-09-29");
  const empty = env.get("createDefaultState()");
  assert.equal(S.baselineDate(empty), null);
  assert.equal(S.receiptWarnings(empty, { receipts: [] }, { date: "2026-12-07", quantity: 1 }).mayBeOpening, true);
});

test("本数の制約: 注文本数は入庫＋キャンセルより少なくできず、キャンセルは残りを超えられない", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const o = order(S, s);
  ok(receive(S, s, o, 4));
  assert.equal(S.applySetCancelled(s, o.id, 9, NOW()).ok, false);
  ok(S.applySetCancelled(s, o.id, 8, NOW()));
  assert.equal(S.awaitingPens(o), 0);
  assert.equal(receive(S, s, o, 1).code, "OVER_AWAITING", "キャンセル後は、先にキャンセル数を直す");
  const input = { doseMg: 2.5, productId: null, quantity: 11, orderedDate: null, expectedDate: null };
  assert.equal(S.applyEditOrder(s, o.id, input, NOW()).code, "QUANTITY_TOO_SMALL");
  ok(S.applyEditOrder(s, o.id, { ...input, quantity: 14 }, NOW()));
  assert.equal(S.awaitingPens(o), 2);
});

test("注文の修正・削除: 入庫がある注文の用量は変えられず、入庫の履歴があれば削除できない", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const o = order(S, s);
  const r = ok(receive(S, s, o, 4)).receipt;
  const input = { doseMg: 5, productId: null, quantity: 12 };
  assert.equal(S.applyEditOrder(s, o.id, input, NOW()).code, "DOSE_LOCKED");
  ok(S.applyVoidReceipt(s, o.id, r.id, NOW()));
  assert.equal(S.applyDeleteOrder(s, o.id).code, "HAS_RECEIPTS", "取り消した入庫も履歴");
  ok(S.applyEditOrder(s, o.id, input, NOW()));
  const o2 = order(S, s);
  ok(S.applyDeleteOrder(s, o2.id));
  assert.equal(s.stockOrders.length, 1);
});

// ---------- 調整 ----------

test("調整: 廃棄と数え違いが残数に反映され、取り消すと戻る", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const base = { date: "2026-12-07", doseMg: 2.5, productId: null };
  const a = ok(S.applyAddAdjustment(s, { ...base, reason: "discard", pens: -2 }, NOW())).adjustment;
  assert.equal(S.summary(s).remaining, 12);
  ok(S.applyAddAdjustment(s, { ...base, reason: "correction", pens: 1 }, NOW()));
  assert.equal(S.summary(s).remaining, 13);
  ok(S.applyVoidAdjustment(s, a.id, NOW()));
  assert.equal(S.summary(s).remaining, 15);
  assert.equal(S.applyAddAdjustment(s, { ...base, reason: "discard", pens: 1 }, NOW()).ok, false, "廃棄で増やせない");
  assert.equal(S.applyAddAdjustment(s, { ...base, reason: "correction", pens: 0 }, NOW()).ok, false);
});

// ---------- 薬剤名と用量 ----------

test("薬剤名: 重複は登録できず、使用中は削除できない", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const p = product(S, s, "テスト薬A");
  assert.equal(S.applyAddProduct(s, { name: " テスト薬Ａ " }, NOW()).code, "DUPLICATE_NAME");
  assert.equal(S.applyAddProduct(s, { name: "  " }, NOW()).code, "INVALID_NAME");
  order(S, s, { productId: p.id });
  assert.equal(S.applyDeleteProduct(s, p.id).code, "IN_USE");
  const q = product(S, s, "テスト薬B");
  ok(S.applyDeleteProduct(s, q.id));
});

test("投与記録の薬剤名: 選んだ記録だけが変わり、変わるのは productId と updatedAt だけ", () => {
  const { env, S } = setup();
  const s = baseState(env);
  const p = product(S, s, "テスト薬A");
  const before = clone(s.injections);
  ok(S.applyLinkProduct(s, [1, 3], p.id, NOW()));
  s.injections.forEach((r, i) => {
    if (r.id === 1 || r.id === 3) {
      const a = clone(r);
      const b = { ...before[i] };
      assert.equal(a.productId, p.id);
      delete a.productId;
      delete a.updatedAt;
      delete b.updatedAt;
      assert.deepEqual(a, b);
    } else {
      assert.deepEqual(clone(r), before[i]);
    }
  });
  const snapshot = JSON.stringify(s);
  assert.equal(S.applyLinkProduct(s, [1, 11], p.id, NOW()).ok, false, "予定の記録を含むと、全体を保存しない");
  assert.equal(JSON.stringify(s), snapshot);
});

test("用量別・薬剤別: 内訳が無ければ未確定。薬剤名の有無が混ざると薬剤別だけ未確定", () => {
  const { env, S } = setup();
  const s = baseState(env);
  assert.deepEqual([S.breakdown(s).doseConfirmed, S.breakdown(s).doseReason], [false, "opening"]);
  const p = product(S, s, "テスト薬A");
  ok(S.applyOpeningBreakdown(s, [{ doseMg: 2.5, productId: p.id, pens: 24 }], NOW()));
  let bd = S.breakdown(s);
  assert.equal(bd.doseConfirmed, true);
  assert.deepEqual(clone(bd.byDose), [{ doseMg: 2.5, pens: 14 }]);
  assert.equal(bd.productMode, "mixed");
  assert.deepEqual(clone(bd.byProduct), []);
  ok(S.applyLinkProduct(s, s.injections.filter((r) => r.status === "administered").map((r) => r.id), p.id, NOW()));
  bd = S.breakdown(s);
  assert.equal(bd.productMode, "confirmed");
  assert.deepEqual(clone(bd.byProduct), [{ doseMg: 2.5, productId: p.id, pens: 14 }]);
});

test("用量別: 別の用量は別々に数え、足りない用量はマイナスのまま知らせる", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  admin(env, s, "2026-12-07", "09:00", { dose: 5 });
  const bd = S.breakdown(s);
  assert.deepEqual(clone(bd.byDose), [{ doseMg: 2.5, pens: 14 }, { doseMg: 5, pens: -1 }]);
  assert.equal(bd.negative, true);
});
