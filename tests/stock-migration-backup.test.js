// schemaVersion 7 → 8 の移行、JSONバックアップ・復元、CSVとの整合

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadEnv, sampleState, exportText } = require("./helpers");
const { setup, baseState, withOpening, order, receive, product, ok, NOW, clone } = require("./stock-helpers");

const NEW_TOP = ["stockProducts", "stockOrders", "stockAdjustments"];
const V9_TOP = ["bowelEntries", "dayMarks", "placentaEntries"];
const NEW_STOCK = ["openingBreakdown", "openingBreakdownAt", "openingPurchase"];

// 本番相当の v7（全種類の記録を持つダミー）
function v7State(env) {
  const s = baseState(env);
  const sample = sampleState(env);
  s.dailyRecords = clone(sample.dailyRecords);
  s.proteinEntries = clone(sample.proteinEntries);
  s.conditionEntries = clone(sample.conditionEntries);
  s.cycleEntries = [{ id: 1, startDate: "2026-11-01", endDate: "2026-11-05", comment: "", createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-05T00:00:00.000Z" }];
  s.goals = clone(sample.goals);
  s.injections[0].site = "rightThigh";
  s.injections[1].stockCount = "counts";
  s.schemaVersion = 7;
  for (const k of [...NEW_TOP, ...V9_TOP]) delete s[k];
  s.injectionStock = { initialPens: 24, setupAt: "2026-09-29T03:00:00.000Z" };
  return JSON.parse(JSON.stringify(s));
}

// 移行後のデータから、v8で足した項目を取り除くと、移行前と同じになるはず
function stripV8(state) {
  const s = clone(state);
  for (const k of [...NEW_TOP, ...V9_TOP]) delete s[k];
  for (const k of NEW_STOCK) delete s.injectionStock[k];
  s.schemaVersion = 7;
  return s;
}

const envelope7 = (env, state, counts) => ({
  app: "body-garden",
  kind: "full-backup",
  formatVersion: 1,
  schemaVersion: state.schemaVersion,
  exportedAt: "2026-12-07T00:00:00.000Z",
  counts: counts || Object.fromEntries(["dailyRecords", "proteinEntries", "conditionEntries", "cycleEntries", "injections", "proteinProducts", "registeredFoods"].map((k) => [k, state[k].length])),
  state,
});

test("v7 → v8: 既存の全項目は1つも変わらず、残数も同じ。足すのは空の項目だけ", () => {
  const env = loadEnv();
  const before = v7State(env);
  env.ls.setItem(env.STORAGE_KEY, JSON.stringify(before));
  const s = env.Storage.load();
  assert.equal(s.schemaVersion, 11);
  assert.deepEqual(stripV8(s), before);
  for (const k of NEW_TOP) assert.deepEqual(clone(s[k]), []);
  for (const k of NEW_STOCK) assert.equal(s.injectionStock[k], null, k);
  assert.ok(s.injections.every((r) => !("productId" in r)), "投与記録には何も書かない");
  assert.equal(env.get("StockLogic").summary(s).remaining, 14);
  assert.equal(env.ls.getItem(`${env.STORAGE_KEY}.preMigration.v7`), JSON.stringify(before));
  assert.deepEqual(JSON.parse(env.ls.getItem(env.STORAGE_KEY)), clone(s));
});

test("v7 → v8: 冪等（2回目の読み込みでは何も書かない・変わらない）", () => {
  const env = loadEnv();
  env.ls.setItem(env.STORAGE_KEY, JSON.stringify(v7State(env)));
  env.Storage.load();
  const saved = env.ls.getItem(env.STORAGE_KEY);
  env.ls.setCalls.length = 0;
  env.Storage.load();
  assert.deepEqual(env.ls.setCalls, []);
  assert.equal(env.ls.getItem(env.STORAGE_KEY), saved);
});

test("v7 → v8: 在庫の設定が無い v7 は、投与済みを「要確認」にする（同じ版の読み込みと同じ扱い）", () => {
  const env = loadEnv();
  const before = v7State(env);
  delete before.injectionStock;
  before.injections.forEach((r) => (r.stockCount = null));
  env.ls.setItem(env.STORAGE_KEY, JSON.stringify(before));
  const s = env.Storage.load();
  assert.equal(s.injectionStock.initialPens, 24);
  assert.ok(s.injections.filter((r) => r.status === "administered").every((r) => r.stockCount === "review"));
  const r = loadEnv().Backup.parse(JSON.stringify(envelope7(env, before)), null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.warnings.join(""), /在庫（残本数）の設定がないため/);
});

test("移行の途中でエラーになったら、何も保存せず読み取り専用で止まる", () => {
  const env = loadEnv();
  const raw = JSON.stringify(v7State(env));
  env.ls.setItem(env.STORAGE_KEY, raw);
  env.get("(MIGRATIONS[7] = (s) => { s.injections = []; throw new Error('boom'); }, 0)");
  const s = env.Storage.load();
  assert.equal(env.Storage.readOnly, true);
  assert.equal(env.Storage.readOnlyReason, "migrationFailed");
  assert.equal(env.ls.getItem(env.STORAGE_KEY), raw);
  assert.equal(s.schemaVersion, 7);
  assert.equal(s.injections.length, 11, "途中まで書き換えたものは返さない");
  assert.equal(env.Storage.save(s), false);
});

// ---------- バックアップ・復元 ----------

test("v7 のバックアップは v8 へ移行して復元できる。残数は同じ", () => {
  const env = loadEnv();
  const before = v7State(env);
  const r = env.Backup.parse(JSON.stringify(envelope7(env, before)), null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(stripV8(r.state), before);
  assert.equal(r.summary.representative.incoming.stockRemaining, 14);
  assert.equal(env.Backup.applyRestore(r.state).ok, true);
});

function richState(env, S) {
  const s = withOpening(env, S);
  const p = product(S, s, "テスト薬A");
  const o = order(S, s, { productId: p.id, vendor: "テスト薬局" });
  ok(receive(S, s, o, 4));
  o.charges.push({ id: 1, kind: "drug", amountYen: null, amountStatus: "estimate", paymentStatus: "unpaid", paidDate: null, includesShipping: true, memo: "" });
  o.charges.push({ id: 2, kind: "consultation", amountYen: 0, amountStatus: "final", paymentStatus: "paid", paidDate: "2026-12-01", includesShipping: false, memo: "" });
  ok(S.applyAddAdjustment(s, { date: "2026-12-07", pens: -1, reason: "discard", doseMg: 2.5, productId: p.id }, NOW()));
  ok(S.applyLinkProduct(s, [1], p.id, NOW()));
  return s;
}

test("v8 の書き出し → 復元で、在庫の記録がそのまま残る（未入力と0円の区別も保つ）", () => {
  const { env, S } = setup();
  const s = richState(env, S);
  const r = env.Backup.parse(exportText(env, s, NOW()), null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(clone(r.state), clone(s));
  assert.equal(r.state.stockOrders[0].charges[0].amountYen, null);
  assert.equal(r.state.stockOrders[0].charges[1].amountYen, 0);
  assert.equal(env.Backup.applyRestore(r.state).ok, true);
});

test("件数の記載が無い v8（旧アプリの「保存データをそのまま書き出す」）も復元できる", () => {
  const { env, S } = setup();
  const s = richState(env, S);
  const e = envelope7(env, clone(s));
  const r = env.Backup.parse(JSON.stringify(e), null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.warnings.join(""), /件数は照合していません/);
});

test("件数の記載があるのに合わなければ拒否。v8 で在庫の配列が欠けていれば拒否", () => {
  const { env, S } = setup();
  const s = richState(env, S);
  const e = JSON.parse(exportText(env, s, NOW()));
  e.counts.stockOrders = 2;
  assert.equal(env.Backup.parse(JSON.stringify(e), null).code, "INTEGRITY");
  for (const k of NEW_TOP) {
    const cut = clone(s);
    delete cut[k];
    const r = env.Backup.parse(JSON.stringify(envelope7(env, cut)), null);
    assert.equal(r.ok, false, k);
  }
});

test("在庫の不正な値は拒否する", () => {
  const { env, S } = setup();
  const base = richState(env, S);
  const cases = {
    "入庫が注文本数を超える": (s) => (s.stockOrders[0].receipts[0].quantity = 13),
    "入庫idの重複": (s) => s.stockOrders[0].receipts.push({ ...s.stockOrders[0].receipts[0], quantity: 1 }),
    "注文idの重複": (s) => s.stockOrders.push(clone(s.stockOrders[0])),
    "存在しない日付": (s) => (s.stockOrders[0].receipts[0].date = "2026-02-30"),
    "本数が小数": (s) => (s.stockOrders[0].quantity = 1.5),
    "調整0本": (s) => (s.stockAdjustments[0].pens = 0),
    "調整の理由": (s) => (s.stockAdjustments[0].reason = "x"),
    "薬剤名が空": (s) => (s.stockProducts[0].name = ""),
    "薬剤参照が文字列": (s) => (s.stockOrders[0].productId = "<img>"),
    "費用の項目": (s) => (s.stockOrders[0].charges[0].kind = "x"),
    "費用が負": (s) => (s.stockOrders[0].charges[0].amountYen = -1),
    "送料の二重計上": (s) => s.stockOrders[0].charges.push({ id: 3, kind: "shipping", amountYen: 1, amountStatus: "final", paymentStatus: "paid", paidDate: null, includesShipping: false, memo: "" }),
    "内訳の合計不一致": (s) => (s.injectionStock.openingBreakdown[0].pens = 23),
    "当初購入の形": (s) => (s.injectionStock.openingPurchase = "x"),
    "投与の薬剤参照": (s) => (s.injections[0].productId = { a: 1 }),
    "入庫が配列でない": (s) => (s.stockOrders[0].receipts = null),
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const s = clone(base);
    mutate(s);
    const r = env.Backup.parse(exportText(env, s, NOW()), null);
    assert.equal(r.ok, false, name);
  }
});

test("参照先の無い薬剤は、警告にとどめて復元する（未設定として扱う）", () => {
  const { env, S } = setup();
  const s = richState(env, S);
  s.injections[0].productId = 99;
  const r = env.Backup.parse(exportText(env, s, NOW()), null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.warnings.join(""), /薬剤名が見つかりません/);
});

test("古さの判定: 入庫で残数が多いだけでは警告せず、欠けた入庫・取り消し前の状態は警告する", () => {
  const { env, S } = setup();
  const older = withOpening(env, S);
  const o = order(S, older);
  const current = clone(older);
  const co = current.stockOrders[0];
  const incomingNewer = clone(older);
  ok(receive(S, incomingNewer, incomingNewer.stockOrders[0], 4));
  const fresh = (inc, cur) => env.Backup.parse(exportText(env, inc, NOW()), cur).summary.freshness;
  assert.deepEqual(clone(fresh(incomingNewer, current).reasons), [], "残数が増えるだけなら古くない");

  const rec = ok(receive(S, current, co, 4)).receipt;
  assert.match(fresh(older, current).reasons.join(""), /バックアップにありません/);
  const withReceipt = clone(current);
  ok(S.applyVoidReceipt(current, co.id, rec.id, new Date(2026, 11, 8, 13, 0)));
  assert.match(fresh(withReceipt, current).reasons.join(""), /古くなっています/);
  assert.ok(o);
});

test("古さの判定: 数える投与が現在より少なければ警告する", () => {
  const { env, S } = setup();
  const current = withOpening(env, S);
  const older = clone(current);
  older.injections = older.injections.filter((r) => r.id !== 10);
  const r = env.Backup.parse(exportText(env, older, NOW()), current);
  assert.match(r.summary.freshness.reasons.join(""), /現在より少なく/);
});

test("最後の記録日には、取り消していない入庫日と調整日を含め、到着予定日は含めない", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  const o = order(S, s, { expectedDate: "2027-01-31" });
  assert.equal(env.Backup.latestRecordDate(s), "2026-12-03");
  const r = ok(receive(S, s, o, 1, "2026-12-07")).receipt;
  assert.equal(env.Backup.latestRecordDate(s), "2026-12-07");
  ok(S.applyVoidReceipt(s, o.id, r.id, NOW()));
  assert.equal(env.Backup.latestRecordDate(s), "2026-12-03");
});

// ---------- CSV ----------

test("画面・復元確認・CSV の残数は一致する。在庫の各シートが出て、数式は無効化される", () => {
  const { env, S, L } = setup();
  const s = richState(env, S);
  s.stockProducts[0].name = "=1+1";
  const C = env.get("CsvLogic");
  const defs = C.buildAll(s, NOW());
  const info = Object.fromEntries(defs.find((d) => d.sheet === "export_info").rows.map((r) => [r[0], r[1]]));
  const expected = 24 + 4 - 1 - 10;
  assert.equal(L.stockSummary(s).remaining, expected);
  assert.equal(env.Backup._stockRemaining(s), expected);
  assert.equal(info["在庫_残り本数"], expected);
  assert.equal(info["在庫_入庫本数"], 4);
  assert.equal(info["在庫_調整本数"], -1);
  assert.equal(info["在庫_到着待ち本数"], 8);

  const sheet = (n) => defs.find((d) => d.sheet === n);
  assert.equal(sheet("stock_orders").rows.length, 1);
  assert.equal(sheet("stock_receipts").rows.length, 1);
  assert.equal(sheet("stock_adjustments").rows[0][2], -1);
  assert.equal(sheet("stock_charges").rows[0][4], null, "未入力は空欄");
  assert.equal(sheet("stock_charges").rows[1][4], 0, "0円は0");
  const inj = sheet("injections");
  assert.equal(inj.headers[inj.headers.length - 1], "薬剤名");
  assert.equal(inj.rows.filter((r) => r[r.length - 1] === "=1+1").length, 1);
  assert.match(C.build(inj.headers, inj.rows), /'=1\+1/);
  for (const d of defs) for (const r of d.rows) assert.equal(r.length, d.headers.length, d.sheet);
});

// ---------- 壊れた形への備え ----------

test("在庫の設定がオブジェクトでない v7 は、移行失敗として何も保存しない", () => {
  const env = loadEnv();
  const before = v7State(env);
  before.injectionStock = "x";
  const raw = JSON.stringify(before);
  env.ls.setItem(env.STORAGE_KEY, raw);
  env.Storage.load();
  assert.equal(env.Storage.readOnlyReason, "migrationFailed");
  assert.equal(env.ls.getItem(env.STORAGE_KEY), raw);
});

test("v8 で在庫の入れ物が欠けていれば、空の配列を足して保存する（他の記録は変えない）", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  const cut = clone(s);
  for (const k of NEW_TOP) delete cut[k];
  env.ls.setItem(env.STORAGE_KEY, JSON.stringify(cut));
  const loaded = env.Storage.load();
  assert.deepEqual(clone(loaded), clone(s));
  assert.equal(env.Backup.parse(exportText(env, loaded, NOW()), null).ok, true);
});

test("v8 で在庫の入れ物が null なら空の配列にする。配列でない壊れた値は、読み込みで上書きしない", () => {
  const { env, S } = setup();
  const s = clone(withOpening(env, S));
  s.stockProducts = null;
  s.stockOrders = { keep: "x" };
  env.ls.setItem(env.STORAGE_KEY, JSON.stringify(s));
  env.Storage.load();
  const stored = JSON.parse(env.ls.getItem(env.STORAGE_KEY));
  assert.deepEqual(stored.stockProducts, []);
  assert.deepEqual(stored.stockOrders, { keep: "x" });
});

test("在庫の入れ物が配列でない v7 は、移行失敗として何も保存しない（復元も拒否）", () => {
  for (const k of NEW_TOP) {
    for (const bad of [{ keep: "x" }, "x", 0, false]) {
      const env = loadEnv();
      const before = v7State(env);
      before[k] = bad;
      const raw = JSON.stringify(before);
      env.ls.setItem(env.STORAGE_KEY, raw);
      env.Storage.load();
      assert.equal(env.Storage.readOnlyReason, "migrationFailed", k);
      assert.equal(env.ls.getItem(env.STORAGE_KEY), raw, k);
      assert.equal(loadEnv().Backup.parse(JSON.stringify(envelope7(env, before)), null).code, "MIGRATION_FAILED", k);
    }
  }
});

test("配列でない壊れた値があるとき、在庫の操作は何も変えずに失敗する", () => {
  const { env, S } = setup();
  const base = clone(withOpening(env, S));
  const adjust = { date: "2026-12-07", pens: -1, reason: "discard", doseMg: 2.5, productId: null };
  const ops = {
    product: (s) => S.applyAddProduct(s, { name: "A" }, NOW()),
    order: (s) => S.applyAddOrder(s, { doseMg: 2.5, productId: null, quantity: 1 }, NOW()),
    adjust: (s) => S.applyAddAdjustment(s, adjust, NOW()),
  };
  for (const k of NEW_TOP) {
    for (const [name, op] of Object.entries(ops)) {
      const s = clone(base);
      s[k] = { keep: "x" };
      const snapshot = JSON.stringify(s);
      assert.equal(op(s).code, "BROKEN_DATA", `${k}/${name}`);
      assert.equal(JSON.stringify(s), snapshot, `${k}/${name}`);
    }
  }
  const s = clone(base);
  const o = order(S, s);
  o.receipts = { keep: "x" };
  const snapshot = JSON.stringify(s);
  assert.equal(receive(S, s, o, 1).code, "BROKEN_DATA");
  assert.equal(S.applyDeleteOrder(s, o.id).code, "BROKEN_DATA");
  assert.equal(JSON.stringify(s), snapshot);
});
