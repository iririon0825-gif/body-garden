// 在庫（v8）のテスト共通: 本番の使い方に近いダミー状態（実データではない）
// 定例は木曜。2026-10-01〜12-03 の10回を投与済み、次の予定は 12-10。当初在庫24本 → 残り14本。
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadEnv } = require("./helpers");
const { D, stateWith, admin, sched, clone } = require("./injection-helpers");

const NOW = () => D(2026, 12, 8, 12, 0);
const DOSES = ["2026-10-01", "2026-10-08", "2026-10-15", "2026-10-22", "2026-10-29", "2026-11-05", "2026-11-12", "2026-11-19", "2026-11-26", "2026-12-03"];

function setup() {
  const env = loadEnv();
  return { env, S: env.get("StockLogic"), L: env.get("InjectionLogic") };
}

function baseState(env) {
  const s = stateWith(env, { weekday: 4, effectiveFrom: "2026-10-01" });
  for (const d of DOSES) admin(env, s, d, "09:00", { createdAt: `${d}T00:00:00.000Z` });
  sched(env, s, "2026-12-10", "09:00");
  return s;
}

const ok = (r) => {
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r;
};

function withOpening(env, S, productId = null) {
  const s = baseState(env);
  ok(S.applyOpeningBreakdown(s, [{ doseMg: 2.5, productId, pens: 24 }], NOW()));
  return s;
}

function order(S, s, over = {}) {
  return ok(S.applyAddOrder(s, { doseMg: 2.5, productId: null, quantity: 12, orderedDate: "2026-12-01", expectedDate: "2026-12-20", vendor: "", memo: "", ...over }, NOW())).order;
}

function receive(S, s, o, quantity, date = "2026-12-07", over = {}) {
  return S.applyReceipt(s, o.id, { date, quantity, memo: "", confirmOpening: true, confirmDuplicate: true, ...over }, NOW());
}

function product(S, s, name) {
  return ok(S.applyAddProduct(s, { name }, NOW())).product;
}

// 画面の文字列を作る関数だけを使う（DOMは使わない）
function loadStockUi(env) {
  vm.runInContext(
    'function escapeHtml(s){return String(s).replace(/[&<>"\']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","\'":"&#39;"}[c]));} const UI={lineIcon(){return "";}};',
    env.ctx
  );
  for (const f of ["ui-stock.js", "ui-injection.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), env.ctx, { filename: f });
  }
  const ui = env.get("StockUI");
  ui._now = NOW;
  return ui;
}

module.exports = { setup, baseState, withOpening, order, receive, product, ok, loadStockUi, NOW, DOSES, D, admin, sched, clone };
