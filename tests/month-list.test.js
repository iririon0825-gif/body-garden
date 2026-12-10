// v35.0: 月別の記録一覧（体重・体組成）と、筋肉量のグラフ。DOM は最小のダミーで置き換える

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadEnv, sampleState, clone } = require("./helpers");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8");
const rows = (...dates) => dates.map((date) => ({ date }));

function loadUi() {
  const env = loadEnv();
  vm.runInContext(
    `function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c]));}
     const UI = { lineIcon(){return "";}, showModal(){}, hideModal(){}, enqueueGuardrailModals(){} };
     const __els = {};
     const __el = () => ({ addEventListener(){}, remove(){}, insertAdjacentHTML(){}, scrollIntoView(){}, querySelectorAll(){ return []; }, innerHTML: "", value: "", checked: false });
     const document = { getElementById(id){ return __els[id] || (__els[id] = __el()); }, querySelector(){ return null; }, querySelectorAll(){ return []; } };`,
    env.ctx
  );
  for (const f of ["ui-records.js", "ui-composition.js"]) vm.runInContext(read(f), env.ctx, { filename: f });
  const el = (id) => env.get("document").getElementById(id);
  return { env, el, R: env.get("RecordsUI"), C: env.get("CompositionUI"), Calc: env.get("Calc"), M: env.get("MonthList"), B: env.get("BodyCompositionLogic") };
}

const pad = (n) => String(n).padStart(2, "0");
const weights = (month, n) => Array.from({ length: n }, (_, i) => ({ date: `${month}-${pad(i + 1)}`, weight: 66, bodyComposition: {}, compositionMeta: null, comment: "" }));
const comps = (month, n) => weights(month, n).map((r) => ({ ...r, weight: null, bodyComposition: { muscleMass: 40 } }));
const openMonthsIn = (html) => [...html.matchAll(/data-month="([\d-]+)" open/g)].map((m) => m[1]);

// ---------- 月ごとの分け方 ----------

test("月ごとに分ける: 新しい順。年をまたいでも正しい。月の中も新しい順", () => {
  const { Calc } = loadUi();
  const g = Calc.groupByMonth(rows("2026-12-31", "2027-01-01", "2026-12-01", "2027-01-02", "2026-11-30"));
  assert.deepEqual(clone(g.map((x) => x.month)), ["2027-01", "2026-12", "2026-11"]);
  assert.deepEqual(clone(g[0].rows.map((r) => r.date)), ["2027-01-02", "2027-01-01"]);
  assert.equal(g[1].rows.length, 2);
  assert.deepEqual(clone(Calc.groupByMonth([])), []);
});

test("最初に開く月: 当月があれば当月、無ければ最新の月。未来の記録があっても当月を開く", () => {
  const { Calc } = loadUi();
  const g = Calc.groupByMonth(rows("2027-01-05", "2026-12-05", "2026-11-05"));
  assert.equal(Calc.initialOpenMonth(g, "2026-12-10"), "2026-12");
  assert.equal(Calc.initialOpenMonth(g, "2027-03-01"), "2027-01");
  assert.equal(Calc.initialOpenMonth([], "2026-12-10"), null);
});

test("折りたたみ: 見出しは「年月（件数）」。開閉していなければ初期の月だけ、開閉した後はその状態", () => {
  const { Calc, M } = loadUi();
  const g = Calc.groupByMonth(rows("2027-01-05", "2026-12-05", "2026-12-06"));
  const html = M.html(g, null, "2026-12-10", () => "");
  assert.match(html, /<summary>2027年1月（1件）<\/summary>/);
  assert.match(html, /<summary>2026年12月（2件）<\/summary>/);
  assert.deepEqual(openMonthsIn(html), ["2026-12"]);
  assert.deepEqual(openMonthsIn(M.html(g, new Set(["2027-01"]), "2026-12-10", () => "")), ["2027-01"]);
  assert.deepEqual(openMonthsIn(M.html(g, new Set(), "2026-12-10", () => "")), [], "すべて閉じた状態は保つ");
});

test("折りたたみ: 月を開くとき、まだ開閉していなければ初期の月も開いたままにする", () => {
  const { Calc, M } = loadUi();
  const g = Calc.groupByMonth(rows("2026-12-05", "2026-11-05"));
  assert.deepEqual([...M.withMonth(null, g, "2026-12-10", "2026-11")].sort(), ["2026-11", "2026-12"]);
  assert.deepEqual([...M.withMonth(new Set(), g, "2026-12-10", "2026-11")], ["2026-11"]);
});

test("折りたたみ: 本人の開閉だけを知らせる（描いた直後の toggle は無視する）", () => {
  const { M } = loadUi();
  const item = (month, open) => ({ dataset: { month }, open, addEventListener(_, fn) { this.fire = fn; } });
  const items = [item("2026-12", true), item("2026-11", false)];
  const calls = [];
  M.bind({ querySelectorAll: () => items }, (set) => calls.push([...set]));
  items[0].fire();
  assert.equal(calls.length, 0);
  items[1].open = true;
  items[1].fire();
  items[0].open = false;
  items[0].fire();
  assert.deepEqual(calls, [["2026-12", "2026-11"], ["2026-11"]]);
});

test("折りたたみ: 入力欄を増やさない（開閉しても、更新機能の「保存していない入力」にならない）", () => {
  const { Calc, M } = loadUi();
  const html = M.html(Calc.groupByMonth(rows("2026-12-05", "2026-11-05")), null, "2026-12-10", () => "");
  assert.doesNotMatch(html, /<(input|select|textarea)/);
});

// ---------- 体重の記録一覧 ----------

test("体重の一覧: 30件を超えても全件を月別に出す。見出しは全件数", () => {
  const { env, R, el } = loadUi();
  const s = sampleState(env);
  s.dailyRecords = [...weights("2026-10", 31), ...weights("2026-11", 30), ...weights("2026-12", 7)];
  R.render(s);
  const html = el("records-root").innerHTML;
  assert.match(html, /記録一覧（全68件）/);
  assert.equal((html.match(/data-edit-date=/g) || []).length, 68);
  assert.match(html, /2026年10月（31件）/);
});

test("体重の保存: 保存した日付の月を開く", () => {
  const { env, R, el } = loadUi();
  const s = sampleState(env);
  s.dailyRecords = [...weights("2026-09", 3), ...weights("2026-10", 3)];
  env.get("Storage").save = () => true;
  env.get("Logic").afterWeightSave = () => [];
  R.render(s);
  el("weight-date").value = "2026-08-15";
  el("weight-value").value = "66.5";
  R._handleSave(s);
  assert.ok(R._openMonths.has("2026-08"));
  assert.ok(R._openMonths.has("2026-10"), "最初に開いていた月も開いたまま");
  assert.match(el("records-root").innerHTML, /data-month="2026-08" open/);
});

// ---------- 体組成の記録一覧 ----------

function compositionSetup(records) {
  const ui = loadUi();
  const s = sampleState(ui.env);
  s.dailyRecords = records;
  ui.env.get("Storage").save = () => true;
  ui.C._now = () => new Date(2026, 11, 10, 12, 0);
  ui.html = () => ui.el("composition-root").innerHTML;
  return { ...ui, s };
}

test("体組成の履歴: 件数を省くと全件。21件を超えても全部出る", () => {
  const { s, B, C, html } = compositionSetup([...comps("2026-11", 20), ...comps("2026-12", 5)]);
  assert.equal(B.historyRows(s).length, 25);
  assert.equal(B.historyRows(s, 2).length, 2);
  C.render(s);
  assert.match(html(), /体組成の記録（全25件）/);
  assert.equal((html().match(/data-comp-detail=/g) || []).length, 25);
  assert.deepEqual(openMonthsIn(html()), ["2026-12"]);
});

test("体組成の削除: 削除した月は開いたまま", () => {
  const { s, C, html } = compositionSetup([...comps("2026-11", 3), ...comps("2026-12", 3)]);
  C._delete(s, "2026-11-02");
  assert.deepEqual(openMonthsIn(html()).sort(), ["2026-11", "2026-12"]);
  assert.match(html(), /2026年11月（2件）/);
});

test("体組成の削除: 月が0件になれば月ごと消える。開いた月が無くなれば初期の月を開く", () => {
  const { s, C, html } = compositionSetup([...comps("2026-10", 2), ...comps("2026-11", 1)]);
  C._openMonths = new Set(["2026-11"]);
  C._delete(s, "2026-11-01");
  assert.doesNotMatch(html(), /2026年11月/);
  assert.deepEqual(openMonthsIn(html()), ["2026-10"]);
});

test("体組成の削除: 他に開いている月があれば、その状態を保つ", () => {
  const { s, C, html } = compositionSetup([...comps("2026-10", 2), ...comps("2026-11", 1), ...comps("2026-12", 1)]);
  C._openMonths = new Set(["2026-10", "2026-11"]);
  C._delete(s, "2026-11-01");
  assert.deepEqual(openMonthsIn(html()), ["2026-10"]);
});

test("体組成の削除: 全部消えたら、記録なしの案内", () => {
  const { s, C, html } = compositionSetup(comps("2026-12", 1));
  C._delete(s, "2026-12-01");
  assert.match(html(), /まだ体組成の記録がありません/);
});

test("体組成の取り込み: 保存した測定日の月を開く。体重も登録したら体重の一覧でも開く", () => {
  const { s, C, R, B, html } = compositionSetup(comps("2026-12", 2));
  C._draft = C._fresh();
  const d = C._d();
  d.parsed = B.parse(B.sampleText(), new Date(2026, 11, 10, 12, 0));
  d.date = "2026-10-01";
  C._resetChoices(s);
  d.ack = true;
  assert.equal(d.weight, "set");
  C._save(s);
  assert.deepEqual(openMonthsIn(html()).sort(), ["2026-10", "2026-12"]);
  assert.ok(R._openMonths.has("2026-10"));
});

// ---------- 筋肉量のグラフ ----------

test("筋肉量: 指標に追加し、グラフの上に指標名と単位を出す（骨格筋量と区別できる）", () => {
  const { s, C, B, html } = compositionSetup(comps("2026-12", 2));
  C.render(s);
  assert.match(html(), /data-trend-metric="muscleMass">筋肉量</);
  C._trend.metric = "muscleMass";
  C.render(s);
  assert.match(html(), /class="comp-trend-metric">筋肉量（kg）</);
  C._trend.metric = "skeletalMuscleMass";
  C.render(s);
  assert.match(html(), /class="comp-trend-metric">骨格筋量（kg）</);
  C._trend.metric = "bodyFatPct";
  C.render(s);
  assert.match(html(), /class="comp-trend-metric">体脂肪率（%）</);
  assert.equal(B.TREND_FIELDS.length, 4);
});

test("筋肉量: 全期間は、筋肉量の最初の記録から", () => {
  const { env, B } = loadUi();
  const s = sampleState(env);
  s.dailyRecords = [
    { date: "2026-09-01", bodyComposition: { bodyFatMass: 20 } },
    { date: "2026-10-01", bodyComposition: { muscleMass: 40.1 } },
    { date: "2026-10-03", bodyComposition: { muscleMass: 40.3 } },
  ];
  const r = B.trendSeries(s, "muscleMass", "all", new Date(2026, 9, 4, 12, 0));
  assert.equal(r.days[0], "2026-10-01");
  assert.deepEqual(clone(r.data), [40.1, null, 40.3, null]);
});
