// v35.1: 注射履歴の月別アコーディオン、在庫カードの簡素化。DOM は最小のダミーで置き換える
// 設計：body-garden-docs/v35.1-design.md（データ構造・在庫や投与の計算・保存形式は変えない）

const test = require("node:test");
const assert = require("node:assert/strict");
const { setup, baseState, withOpening, order, product, ok, loadStockUi, NOW, DOSES, admin, clone } = require("./stock-helpers");
const { rec } = require("./injection-helpers");

const openMonthsIn = (html) => [...html.matchAll(/data-month="([\d-]*)" open/g)].map((m) => m[1]);
const monthsIn = (html) => [...html.matchAll(/<details class="month-group" data-month="([\d-]*)"/g)].map((m) => m[1]);

// 注射タブを描画して、その HTML を返す部品
function view(env, state) {
  loadStockUi(env);
  const el = { innerHTML: "" };
  const listeners = [];
  env.ctx.document = {
    getElementById: (id) => (id === "injection-root" ? el : null),
    querySelectorAll: () => [],
  };
  const ui = env.get("InjectionUI");
  ui._now = NOW;
  env.get("StockUI")._now = NOW;
  env.get("UI").state = state;
  return { ui, el, listeners, render: (s) => (ui.render(s || state), el.innerHTML) };
}

// ---------- 注射履歴 ----------

test("注射履歴: 名称は「注射履歴」。旧名称は出さない。初期はすべて閉じ、新しい月が上で、見出しに件数が付く", () => {
  const { env } = setup();
  const s = withOpening(env, env.get("StockLogic"));
  const { render } = view(env, s);
  const html = render();
  assert.match(html, /注射履歴/);
  assert.doesNotMatch(html, /投与・見送りの履歴/);
  assert.deepEqual(monthsIn(html), ["2026-12", "2026-11", "2026-10"]);
  assert.deepEqual(openMonthsIn(html), [], "当月も開かない");
  assert.match(html, /<summary>2026年12月（1件）<\/summary>/);
  assert.match(html, /<summary>2026年11月（4件）<\/summary>/);
  assert.match(html, /<summary>2026年10月（5件）<\/summary>/);
});

test("注射履歴: 見送りは定例日の月に入る。投与済みと見送りが混在しても件数が合い、状態の表示が残る", () => {
  const { env } = setup();
  const s = withOpening(env, env.get("StockLogic"));
  rec(env, s, { status: "skipped", kind: "regular", regularDate: "2026-09-24", scheduledAt: "2026-09-24", skipReason: "userChoice" });
  rec(env, s, { status: "skipped", kind: "regular", regularDate: "2026-12-10", scheduledAt: "2026-12-11", skipReason: "missedUnder72h" });
  const { render } = view(env, s);
  const html = render();
  assert.deepEqual(monthsIn(html), ["2026-12", "2026-11", "2026-10", "2026-09"]);
  assert.match(html, /<summary>2026年12月（2件）<\/summary>/, "見送りは定例日（12/10）の月");
  assert.match(html, /<summary>2026年9月（1件）<\/summary>/);
  assert.match(html, /本人の確認で見送り/);
  assert.match(html, /打ち忘れ・72時間未満/);
  assert.match(html, /inj-row-skipped/);
  assert.match(html, /投与 2\.5mg/);
});

test("注射履歴: 21件を超えても全件が出る（「もっと見る」は無い）。操作ボタンは全件に残る", () => {
  const { env } = setup();
  const s = withOpening(env, env.get("StockLogic"));
  for (let i = 0; i < 25; i++) admin(env, s, `2027-01-${String(i + 1).padStart(2, "0")}`, "09:00");
  const { render } = view(env, s);
  const html = render();
  assert.match(html, /<summary>2027年1月（25件）<\/summary>/);
  assert.equal((html.match(/data-inj-edit=/g) || []).length, 35);
  assert.equal((html.match(/data-inj-delete=/g) || []).length, 35);
  assert.equal((html.match(/data-inj-site=/g) || []).length, 35);
  assert.doesNotMatch(html, /もっと見る|inj-more-btn/);
});

test("注射履歴: 日付のない古い記録は「日付不明」にまとめて末尾に出す", () => {
  const { env } = setup();
  const s = withOpening(env, env.get("StockLogic"));
  rec(env, s, { status: "administered", kind: "legacy", administeredAt: "", administeredTime: "", dose: 2.5 });
  const { render } = view(env, s);
  const html = render();
  assert.deepEqual(monthsIn(html), ["2026-12", "2026-11", "2026-10", ""]);
  assert.match(html, /<summary>日付不明（1件）<\/summary>/);
});

test("注射履歴: 同じ日の記録は時刻の新しい順。月の中も新しい順", () => {
  const { env } = setup();
  const s = withOpening(env, env.get("StockLogic"));
  admin(env, s, "2026-12-03", "18:00", { kind: "makeup" });
  const { render } = view(env, s);
  const html = render();
  const dec = html.slice(html.indexOf('data-month="2026-12"'), html.indexOf('data-month="2026-11"'));
  assert.ok(dec.indexOf("18:00") !== -1 && dec.indexOf("18:00") < dec.indexOf("09:00"), "18:00 が 09:00 より上");
});

test("注射履歴: 開いた月は、描き直しても開いたまま。記録した・修正した月は自動で開く", () => {
  const { env } = setup();
  const s = withOpening(env, env.get("StockLogic"));
  const { ui, render } = view(env, s);
  render();
  ui._openMonths = new Set(["2026-10"]); // 本人が開いた
  assert.deepEqual(openMonthsIn(render()), ["2026-10"]);
  // 新しい投与を記録（保存の直前に、変わった記録の月を開く）
  const L = env.get("InjectionLogic");
  const added = admin(env, s, "2026-09-17", "09:00");
  env.get("Storage").save = () => true;
  ui._commit(s);
  assert.deepEqual([...ui._openMonths].sort(), ["2026-09", "2026-10"]);
  assert.deepEqual(openMonthsIn(render()).sort(), ["2026-09", "2026-10"]);
  // 部位を記録（変更された記録の月が開く）
  const target = s.injections.find((r) => r.administeredAt === "2026-11-12");
  target.site = L.nextSiteId("rightLowerAbdomen");
  ui._commit(s);
  assert.ok(ui._openMonths.has("2026-11"));
  // 日付を別の月へ修正すると、移った先の月が開く
  const moved = s.injections.find((r) => r.administeredAt === "2026-10-08");
  moved.administeredAt = "2026-08-30";
  ui._commit(s);
  assert.ok(ui._openMonths.has("2026-08"));
  // 何も変えずに保存しても、ほかの月は開かない
  const before = [...ui._openMonths].sort().join();
  render();
  ui._commit(s);
  assert.equal([...ui._openMonths].sort().join(), before);
  void added;
});

test("注射履歴: 描画は state を変えない。件数・順序・内容がそのまま", () => {
  const { env } = setup();
  const s = withOpening(env, env.get("StockLogic"));
  rec(env, s, { status: "skipped", kind: "regular", regularDate: "2026-09-24", scheduledAt: "2026-09-24", skipReason: "userChoice" });
  const before = JSON.stringify(s);
  const { render } = view(env, s);
  render();
  render();
  assert.equal(JSON.stringify(s), before);
});

// ---------- 在庫カード ----------

test("在庫カード: 主表示に、残り・使用・前回の投与・次回予定・投与部位・最終投与予定日（現在庫）がある", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  const ui = loadStockUi(env);
  const html = ui.summaryHtml(s);
  assert.match(html, /id="stk-remaining">残り 14本/);
  assert.match(html, /id="stk-used">使用 10本/);
  assert.match(html, /<dt>前回の投与<\/dt><dd>薬剤名未設定　2\.5mg/);
  assert.match(html, /<dt>次回予定<\/dt><dd>/);
  assert.match(html, /<dt>投与部位<\/dt>/);
  assert.match(html, /<dt>最終投与予定日（現在庫）<\/dt><dd><strong class="stk-date">/);
  assert.match(html, /治療の終了日ではありません/);
  assert.doesNotMatch(html, /初期在庫 \d+本|用量別の残り|自動で計算します/, "内訳・説明は主表示に出さない");
});

test("在庫カード: 薬剤名は推測しない。前回の投与に薬剤名があればそれを、無ければ「未設定」と出す", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  const ui = loadStockUi(env);
  assert.match(ui.summaryHtml(s), /薬剤名未設定/);
  const p = product(S, s, "テスト薬A");
  const last = s.injections.filter((r) => r.status === "administered").slice(-1)[0];
  last.productId = p.id;
  assert.match(ui.summaryHtml(s), /<dd>テスト薬A　2\.5mg/);
  // 前の記録に薬剤名があっても、前回の記録に無ければ出さない（過去から推測しない）
  last.productId = null;
  s.injections.filter((r) => r.status === "administered")[0].productId = p.id;
  assert.doesNotMatch(ui.summaryHtml(s), /<dd>テスト薬A/);
});

test("在庫カード: 在庫の確認が必要なとき、残りも使用も「要確認」。使用 0本とは出さない", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  s.injections.filter((r) => r.status === "administered")[0].stockCount = "review";
  const ui = loadStockUi(env);
  const html = ui.summaryHtml(s);
  assert.match(html, /残り：要確認/);
  assert.match(html, /使用：要確認/);
  assert.doesNotMatch(html, /使用 \d+本/);
  assert.match(ui.detailHtml(s), /使用済み 要確認/);
  // 在庫の設定が無い（内部の使用本数が0になる）状態も同じ
  const t = baseNoStock(env);
  const h2 = ui.summaryHtml(t);
  assert.match(h2, /使用：要確認/);
  assert.doesNotMatch(h2, /使用 0本/);
});

function baseNoStock(env) {
  const s = baseState(env);
  s.injectionStock = null;
  return s;
}

test("在庫カード: 値が無い・試算できないときは、その理由を出す（空欄にしない）", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  // 投与の記録が無い
  const empty = require("./injection-helpers").stateWith(env, { weekday: 4, effectiveFrom: "2026-10-01" });
  const h = ui.summaryHtml(empty);
  assert.match(h, /<dt>前回の投与<\/dt><dd><span class="muted">投与の記録なし<\/span>/);
  assert.match(h, /<dt>投与部位<\/dt><dd><span class="muted">投与の記録なし<\/span>/);
  assert.match(h, /試算できません/);
  // 前回の部位が未記録 → 候補なし
  const s = withOpening(env, S);
  assert.match(ui.summaryHtml(s), /前回の部位が未記録のため、候補なし/);
  // 部位があれば次回候補（目安）
  const last = s.injections.filter((r) => r.status === "administered").slice(-1)[0];
  last.site = "rightLowerAbdomen";
  const withSite = ui.summaryHtml(s);
  assert.match(withSite, /次回候補：左下腹部/);
  assert.match(withSite, /前回：右下腹部。目安です/);
});

test("在庫カード: 到着待ちの行は、該当するときだけ出す。購入履歴は到着待ちのない注文", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  const s = withOpening(env, S);
  assert.doesNotMatch(ui.summaryHtml(s), /到着待ち/);
  assert.doesNotMatch(ui.manageHtml(s), /購入履歴|到着待ちの注文/);
  const o = order(S, s, {});
  let html = ui.summaryHtml(s);
  assert.match(html, /到着待ち 12本（残りには含みません）/);
  assert.ok(html.indexOf("id=\"stk-remaining\"") < html.indexOf("到着待ち 12本") && html.indexOf("到着待ち 12本") < html.indexOf("<dl class=\"stk-facts\">"), "到着待ちは「残り」の直下（4項目の上）");
  assert.match(ui.manageHtml(s), /到着待ちの注文/);
  assert.doesNotMatch(ui.manageHtml(s), /購入履歴/, "到着待ちのある注文は、購入履歴ではなく到着待ちに出る");
  ok(S.applyReceipt(s, o.id, { date: "2026-12-07", quantity: 12, memo: "", confirmOpening: true, confirmDuplicate: true }, NOW()));
  html = ui.manageHtml(s);
  assert.match(html, /購入履歴（1件）/);
  assert.doesNotMatch(html, /到着待ちのない注文/, "旧名称は出さない");
  assert.doesNotMatch(html, /到着待ちの注文<\/p>/);
});

test("在庫カード: 追加購入のボタンが主表示の直下にあり、詳細・管理の外にある", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  const s = withOpening(env, S);
  const html = ui.manageHtml(s);
  const add = html.indexOf('data-stk="add-order">追加購入を登録<');
  const detail = html.indexOf('data-stk-open="detail"');
  assert.ok(add !== -1 && detail !== -1 && add < detail, "ボタンは詳細・管理より前にある");
  assert.match(html, /btn-primary" data-stk="add-order"/);
  assert.doesNotMatch(html, /追加の注文を登録/);
});

test("在庫カード: 内訳・長い説明・管理の操作は「詳細・管理」の中。警告は外にある", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  const s = withOpening(env, S);
  const main = ui.summaryHtml(s);
  const manage = ui.manageHtml(s);
  const detail = manage.slice(manage.indexOf('data-stk-open="detail"'));
  for (const t of [/初期在庫 24本/, /用量別の残り/, /自動で計算します/, /最終投与予定日の試算/, /当初の24本の内訳を修正/, /在庫の調整（廃棄・数え違い）/, /薬剤名<\/summary>/]) {
    assert.match(detail, t);
    assert.doesNotMatch(main, t);
  }
  // 警告（薬剤名が未設定）は主表示にある
  assert.match(main, /薬剤名が未設定：10件/);
  assert.match(main, /data-stk="link">薬剤名を設定/);
  // 登録と投与記録が合わない
  const t = clone(s);
  t.injectionStock = { ...t.injectionStock, initialPens: 8, openingBreakdown: null };
  assert.match(ui.summaryHtml(t), /在庫の登録と投与記録が合いません/);
});

test("在庫カード: 詳細の開閉は、描き直しても保たれる（メモリのみ）。開閉の通知で記録する", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  const s = withOpening(env, S);
  assert.deepEqual(openKeys(ui.manageHtml(s)), []);
  ui._open = new Set(["detail", "adjust"]);
  assert.deepEqual(openKeys(ui.manageHtml(s)), ["detail", "adjust"]);
  // bind: toggle を覚える。描いた直後の toggle（状態が変わらない）は無視する
  const items = [{ dataset: { stkOpen: "detail" }, open: true }, { dataset: { stkOpen: "names" }, open: false }].map((d) => ({ ...d, addEventListener(_, fn) { this.fire = fn; } }));
  env.ctx.document = { querySelectorAll: (q) => (q === "details[data-stk-open]" ? items : []) };
  ui.bind(s);
  items[0].fire();
  assert.deepEqual([...ui._open].sort(), ["adjust", "detail"]);
  items[1].open = true;
  items[1].fire();
  assert.ok(ui._open.has("names"));
  items[0].open = false;
  items[0].fire();
  assert.ok(!ui._open.has("detail"));
});
const openKeys = (html) => [...html.matchAll(/data-stk-open="(\w+)" open/g)].map((m) => m[1]);

test("在庫カード: 投与記録ごとの数え方は、詳細・管理の中に残る", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  const { render } = view(env, s);
  const html = render();
  const detail = html.slice(html.indexOf('data-stk-open="detail"'));
  assert.match(detail, /投与記録ごとの数え方（10件）を確認・変更/);
  assert.match(detail, /data-stock-set=/);
});

test("在庫カード: 在庫の確認が必要なときの案内・一覧・ボタンは、詳細の外（主表示の側）にある", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  s.injections.filter((r) => r.status === "administered")[0].stockCount = "review";
  const { render } = view(env, s);
  const html = render();
  const card = html.slice(html.indexOf("注射の在庫"));
  const notice = card.indexOf("在庫の確認が必要です");
  assert.ok(notice !== -1 && notice < card.indexOf('data-stk-open="detail"'));
  assert.match(card, /id="inj-stock-all-counts"/);
  assert.match(card, /data-stock-review=/);
});

test("在庫カードの表示は state を変えない。在庫の計算結果も同じ", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  order(S, s, {});
  const before = JSON.stringify(s);
  const sumBefore = JSON.stringify(S.summary(s));
  const fcBefore = JSON.stringify(S.forecast(s, NOW()));
  const { render } = view(env, s);
  render();
  assert.equal(JSON.stringify(s), before);
  assert.equal(JSON.stringify(S.summary(s)), sumBefore);
  assert.equal(JSON.stringify(S.forecast(s, NOW())), fcBefore);
  assert.equal(S.summary(s).remaining, 14);
});

test("注射タブの描画: 例外にならず、画面の他の部品（次回の予定・操作・スケジュール）が残る", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  const { render } = view(env, s);
  const html = render();
  assert.doesNotMatch(html, /表示できませんでした/);
  for (const t of [/次回の予定/, /id="inj-admin-btn"/, /定例の投与スケジュール/, /注射の在庫/, /注射履歴/]) assert.match(html, t);
  assert.ok(DOSES.length === 10);
});

// ---------- 独立レビュー（Opus）の指摘への対応 ----------

test("レビュー必須1: 記録のない回があっても、登録済みの次回の予定を「未設定」と出さない", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  const L = env.get("InjectionLogic");
  // 12/3 の回の記録が無いまま、12/10 の予定は登録済み（今日は 12/8）
  const s = require("./injection-helpers").stateWith(env, { weekday: 4, effectiveFrom: "2026-10-01" });
  for (const d of DOSES.slice(0, 9)) admin(env, s, d, "09:00");
  require("./injection-helpers").sched(env, s, "2026-12-10", "09:00");
  ok(S.applyOpeningBreakdown(s, [{ doseMg: 2.5, productId: null, pens: 24 }], NOW()));
  assert.equal(L.homeSummary(s, NOW()).mode, "missed", "前提：記録のない回がある");
  const html = ui.summaryHtml(s);
  assert.match(html, /<dt>次回予定<\/dt><dd>12\/10（木）　09:00/);
  assert.match(html, /記録のない回があります/);
  assert.doesNotMatch(html, /<dt>次回予定<\/dt><dd><span class="muted">未設定/);
  // 予定も無いときは「未設定」ではなく、記録のない回の日付を出す
  const t = clone(s);
  t.injections = t.injections.filter((r) => r.status !== "scheduled");
  const h2 = ui.summaryHtml(t);
  assert.match(h2, /<dt>次回予定<\/dt><dd><span class="muted">未設定<\/span><span class="stk-fact-sub">12\/3（木） の記録がありません/);
});

test("レビュー必須2: 最終投与予定日に、試算に使った用量・本数と、含めない他の用量の在庫を併記する", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  const s = withOpening(env, S);
  let html = ui.summaryHtml(s);
  assert.match(html, /<strong class="stk-date">[^<]+<\/strong><span class="stk-fact-sub">2\.5mg・14本で試算<\/span><span class="stk-fact-sub">治療の終了日ではありません/);
  assert.doesNotMatch(html, /他の用量の在庫/);
  // 用量が2種類ある在庫（5mg が4本）: 残りは18本でも、試算は 2.5mg の14本だけ。その旨を出す
  order(S, s, { doseMg: 5, quantity: 4, expectedDate: "2026-12-05" });
  const o = S.orders(s).slice(-1)[0];
  ok(S.applyReceipt(s, o.id, { date: "2026-12-07", quantity: 4, memo: "", confirmOpening: true, confirmDuplicate: true }, NOW()));
  html = ui.summaryHtml(s);
  assert.match(html, /残り 18本/);
  assert.match(html, /2\.5mg・14本で試算。他の用量の在庫4本は含みません/);
  assert.match(html, /治療の終了日ではありません/);
});

test("レビュー推奨2: 当初の内訳が未設定で試算できないとき、操作の場所（詳細・管理）を案内する", () => {
  const { env, S } = setup();
  const ui = loadStockUi(env);
  const s = baseState(env);
  s.injectionStock = { initialPens: 24, openingBreakdown: null };
  const html = ui.summaryHtml(s);
  assert.match(html, /当初の在庫の内訳（用量）が未設定のため、試算しません/);
  assert.match(html, /操作は「詳細・管理」の中にあります/);
  assert.match(ui.manageHtml(s), /当初の24本の内訳を設定/);
  // 用量の無い投与記録が原因のときは、直す場所は注射履歴の「修正」なので、詳細・管理の案内は出さない
  const u = withOpening(env, S);
  u.injections.find((r) => r.status === "administered").dose = null;
  const h2 = ui.summaryHtml(u);
  assert.match(h2, /試算できません/);
  assert.doesNotMatch(h2, /操作は「詳細・管理」の中にあります/);
});

test("レビュー推奨1: 在庫の「数える／数えない」を変えても、注射履歴の月は開かない。投与の中身を変えたときは開く", () => {
  const { env, S } = setup();
  const s = withOpening(env, S);
  const { ui, render } = view(env, s);
  render();
  env.get("Storage").save = () => true;
  for (const r of s.injections.filter((x) => x.status === "administered")) r.stockCount = "excluded";
  ui._commit(s);
  assert.equal(ui._openMonths, null, "数え方の変更だけでは、月を開かない");
  s.injections.find((r) => r.administeredAt === "2026-11-12").comment = "メモ";
  ui._commit(s);
  assert.deepEqual([...ui._openMonths], ["2026-11"]);
});
