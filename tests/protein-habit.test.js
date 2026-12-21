// v35.2: HOME の Protein「補給習慣」の表示。回数は記録の件数、補給量は whey＋food だけ（meal は含めない・別の1行）。
// 記録タブ・75g 目標・グラフ・週刊月刊の集計・既存データは変わらない

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { loadEnv, sampleState } = require("./helpers");

function setup() {
  const env = loadEnv();
  vm.runInContext(
    `function fmt(v, d){ if (v == null || Number.isNaN(v)) return "—"; return v.toFixed(d); }
     const UI = { lineIcon(){ return ""; } };`,
    env.ctx
  );
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", "ui-protein-home.js"), "utf8"), env.ctx, { filename: "ui-protein-home.js" });
  const s = sampleState(env);
  const today = env.get("todayISODate()");
  const mk = (id, sourceType, sourceId, name, g, extra = {}) => ({ id, date: today, time: null, sourceType, sourceId, sourceName: name, quantity: sourceType === "meal" ? null : 1, unitProtein: g, servingScoops: sourceType === "whey" ? 3 : null, proteinTotal: g, memo: null, createdAt: `${today}T00:00:0${id}.000Z`, ...extra });
  s.proteinEntries = [];
  s.registeredFoods = [{ id: "food-oikos", name: "オイコス（プレーン）", unit: "個", proteinPerUnit: 10, status: "active" }];
  return { env, s, today, mk, Home: env.get("ProteinHomeUI"), Calc: env.get("Calc") };
}
const plain = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("未記録: プロテイン・オイコスとも「未記録」。補給量は約0g。食事の行は出ない", () => {
  const { s, Home } = setup();
  const h = plain(Home.cardInnerHtml(s));
  assert.match(h, /プロテイン ＋ [^›]*?未記録/);
  assert.match(h, /オイコス ＋ [^›]*?未記録/);
  assert.match(h, /今日の補給量 約0g/);
  assert.doesNotMatch(h, /食事の記録/);
});

test("回数は記録の件数（ホエイのスプーン数ではない）。オイコスは food-oikos の記録", () => {
  const { s, mk, Home } = setup();
  s.proteinEntries = [mk(1, "whey", "p1", "ホエイ", 20.8, { quantity: 3 }), mk(2, "whey", "p1", "ホエイ", 20.8, { quantity: 3 }), mk(3, "food", "food-oikos", "オイコス（プレーン）", 10)];
  const sm = Home.habitSummary(s, s.proteinEntries[0].date);
  assert.equal(sm.wheyCount, 2, "スプーン数（3＋3）ではなく件数");
  assert.equal(sm.oikosCount, 1);
  const h = plain(Home.cardInnerHtml(s));
  assert.match(h, /プロテイン ＋ 3スプーン・20\.8g ✓ 2回/);
  assert.match(h, /オイコス ＋ 1個・10g ✓ 1回/);
});

test("参考gは whey＋food だけ。meal は含めず、あるときだけ別の1行（件数と量）で補足する", () => {
  const { s, mk, Home, Calc } = setup();
  s.proteinEntries = [mk(1, "whey", "p1", "ホエイ", 20.8), mk(2, "food", "food-oikos", "オイコス", 10), mk(3, "meal", null, "サラダチキン", 24)];
  const h = plain(Home.cardInnerHtml(s));
  assert.match(h, /今日の補給量 約30\.8g/, "20.8 + 10。食事の24gは含まない");
  assert.match(h, /食事の記録 1件・約24\.0g/);
  assert.doesNotMatch(h, /約54\.8g/);
  assert.equal(Calc.proteinTotalForDate(s.proteinEntries[0].date, s.proteinEntries), 54.8, "記録タブ・グラフ・集計が読む合計は、meal を含むまま変わらない");
});

test("meal だけの日: 補給量は約0g、食事の行だけが出る。食事の入力ボタンは残る", () => {
  const { s, mk, Home } = setup();
  s.proteinEntries = [mk(1, "meal", null, "ご飯", 12.5), mk(2, "meal", null, "魚", 20)];
  const html = Home.cardInnerHtml(s);
  const h = plain(html);
  assert.match(h, /プロテイン ＋ [^›]*?未記録/);
  assert.match(h, /今日の補給量 約0g/);
  assert.match(h, /食事の記録 2件・約32\.5g/);
  assert.match(Home._todayListHtml([], s), /data-protein-detail="add-meal"/, "既存の食事入力");
  assert.match(html, /data-protein-action="view-today"/, "今日の記録（編集・削除）への導線");
});

test("ほかの登録食品は「その他の補給食品」に入る。オイコスが未登録で記録も無いときはオイコスの行を出さない", () => {
  const { s, mk, Home } = setup();
  s.registeredFoods = [{ id: "food-x", name: "ヨーグルト", unit: "個", proteinPerUnit: 4, status: "active" }];
  assert.doesNotMatch(plain(Home.cardInnerHtml(s)), /オイコス ＋ [^›]*?未記録/);
  s.proteinEntries = [mk(1, "food", "food-x", "ヨーグルト", 4), mk(2, "food", "food-x", "ヨーグルト", 4)];
  const h = plain(Home.cardInnerHtml(s));
  assert.match(h, /その他の補給食品 ✓ 2回/);
  assert.match(h, /今日の補給量 約8\.0g/);
});

test("75g の達成率・プログレスバー・割合による評価は HOME の主表示に出さない。設定値・グラフの目標・既存データは変わらない", () => {
  const { s, mk, Home, Calc, env } = setup();
  s.profile.proteinTarget = 75;
  s.proteinEntries = [mk(1, "whey", "p1", "ホエイ", 20.8)];
  const before = JSON.stringify(s);
  const html = Home.cardInnerHtml(s);
  assert.doesNotMatch(html, /progress-bar|progress-fill|protein-value/);
  assert.doesNotMatch(html, /\/\s*75|75\s*g|達成|率|%/);
  assert.equal(JSON.stringify(s), before, "状態を変えない");
  assert.equal(s.profile.proteinTarget, 75);
  assert.equal(env.ls.setCalls.length, 0);
  // 集計の読み手（グラフ・週刊月刊）は従来どおり
  const pts = env.get("ProteinLogic").trendPoints(s);
  assert.equal(pts.length, 1);
  assert.equal(pts[0].value, 20.8);
  assert.equal(Calc.proteinTotalForDate(pts[0].date, s.proteinEntries), 20.8);
});

test("ワンタップ・数量指定・食事の追加・今日の記録の既存の入口はそのまま残る", () => {
  const { s, Home } = setup();
  s.proteinProducts = [{ id: "p1", name: "WINZONE", servingScoops: 2, proteinPerServing: 14, status: "active", isDefault: true, quickScoops: 3 }];
  const html = Home.cardInnerHtml(s);
  // v36.1: HOMEは2つの主ボタンと「詳細」。ほかの入口は「詳細」の中にある
  for (const a of ["whey-quick", "food-quick", "view-today"]) assert.match(html, new RegExp(`data-protein-action="${a}"`), a);
  for (const a of ["whey", "food-custom", "add-meal"]) assert.doesNotMatch(html, new RegExp(`data-protein-action="${a}"`), a);
  const detail = Home._todayListHtml([], s);
  for (const a of ["whey", "food-custom", "add-meal", "trend"]) assert.match(detail, new RegExp(`data-protein-detail="${a}"`), a);
  assert.match(detail, /data-protein-action="food-quick" data-food-id="food-oikos"/);
});
