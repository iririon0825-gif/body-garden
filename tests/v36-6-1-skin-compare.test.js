// v36.6.1: くわしい比較の5分析・年ごとの比較（肌）・周期別のシワ／キメ・体調の更新判定。値と日付はすべて架空（2030年代）。
// 設計：body-garden-docs/v36.6-phase2-design.md §2〜§5・§9

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadEnv, sampleState } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");
const NOW = new Date(2031, 3, 20, 12, 0, 0); // 2031-04-20
const AT = "2030-01-01T09:00:00.000Z";
const plain = (v) => JSON.parse(JSON.stringify(v));

const cycle = (id, startDate, endDate) => ({ id, startDate, endDate, comment: "", createdAt: AT, updatedAt: AT });
const skin = (id, date, o = {}) => ({ id, date, total: 70, skinAge: 34, shimi: 68, shiwa: 74, kime: 70, suibun: 66, kusumi: 71, keana: 63, danryoku: 75, hariShita: 69, hariUe: 73, memo: "", override: null, source: "app", externalKey: null, createdAt: AT, updatedAt: AT, ...o });

function setup({ skins = [], cycles = [], placenta = [] } = {}) {
  const env = loadEnv();
  const s = sampleState(env);
  s.skinEntries = skins;
  s.cycleEntries = cycles;
  s.placentaEntries = placenta;
  vm.runInContext(
    `function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c]));}`,
    env.ctx
  );
  for (const f of ["yearly-logic.js", "yearly-specs.js", "ui-yearly.js", "ui-skin-graph.js"]) vm.runInContext(read("js/" + f), env.ctx, { filename: f });
  const ui = env.get("SkinGraphUI");
  return { env, s, ui, G: env.get("SkinGraphLogic"), Y: env.get("YearlyUI"), skinGroup: env.get("SkinYearly").group, placentaGroup: env.get("PlacentaYearly").group };
}
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("前回差: 最初は無し。直前の1件との差で、欠測はさかのぼらない。同じ日は id の順。未来日は除く", () => {
  const x = setup({
    skins: [skin(3, "2030-03-10", { total: 75, kime: 72 }), skin(1, "2030-01-01", { total: 70, kime: 70 }), skin(2, "2030-03-10", { total: 68, kime: null }), skin(4, "2035-01-01", { total: 99 })],
  });
  const rows = plain(x.G.changes(x.s, ["total", "kime"], NOW));
  assert.deepEqual(rows.map((r) => [r.id, r.total, r.kime, r.prevDate, r.days]), [
    [1, null, null, null, null],
    [2, -2, null, "2030-01-01", 68],
    [3, 7, null, "2030-03-10", 0], // キメは直前（id 2）が空なので、id 1 へはさかのぼらない
  ]);
});

test("前回差: 30日を超える空きをまたぐ差は、点は出して線を切る", () => {
  const x = setup({ skins: [skin(1, "2030-01-01"), skin(2, "2030-01-11", { total: 71 }), skin(3, "2030-03-01", { total: 74 })] });
  const series = plain(x.G.series(x.G.changes(x.s, ["total"], NOW), "total", "2030-01-01"));
  assert.deepEqual(series.map((p) => p.y), [null, 1, null, 3]);
});

test("前回差: 条件は後の記録で選び、差は絞る前の直前の記録から計算する", () => {
  const x = setup({ skins: [skin(1, "2030-05-30", { total: 60, kime: 60 }), skin(2, "2030-06-05", { total: 65, kime: 61 })] });
  Object.assign(x.ui, { sub: "compare", analysis: "progress", range: "all", season: "summer" });
  const html = x.ui.html(x.s, NOW);
  assert.match(text(html), /30\/6\/5 前回 30\/5\/30・6日 \+5 \+1/);
  assert.match(text(html), /差を出せた件数：肌スコア 1件（少ない）／キメ 1件（少ない）/);
});

test("くわしい比較: 6つから選ぶ。どれも表示でき、記録は変えない", () => {
  const x = setup({ skins: [skin(1, "2030-01-01"), skin(2, "2030-01-11", { total: 72, shiwa: 76 }), skin(3, "2030-01-21", { total: 71 })], cycles: [cycle(1, "2030-01-01", "2030-01-05")] });
  const before = JSON.stringify(x.s);
  Object.assign(x.ui, { sub: "compare", range: "all" });
  assert.deepEqual(plain(x.G.ANALYSES.map((a) => a.label)), ["水分×肌スコア", "部位差", "攻めと守り", "進捗×変化", "時間×変化", "構造改善"]);
  for (const a of x.G.ANALYSES) {
    x.ui.analysis = a.id;
    const html = x.ui.html(x.s, NOW);
    assert.equal((html.match(/<option value="/g) || []).length, 6, a.id);
    assert.match(html, new RegExp(`<option value="${a.id}" selected>`));
    assert.match(html, a.id === "scatter" ? /id="skin-chart-scatter"/ : /id="skin-chart-lines"/);
    assert.doesNotMatch(html, /undefined|NaN/);
  }
  x.ui.analysis = "time";
  const time = text(x.ui.html(x.s, NOW));
  assert.match(time, /日付 肌スコアの差 水分の差 キメの差 フェーズ/);
  assert.match(time, /前の記録なし — — — 月経/);
  assert.equal(JSON.stringify(x.s), before);
});

test("構造改善: 最初は値。前回差に切り替えられる", () => {
  const x = setup({ skins: [skin(1, "2030-01-01", { shiwa: 74 }), skin(2, "2030-01-11", { shiwa: 70 })] });
  Object.assign(x.ui, { sub: "compare", analysis: "structure", range: "all" });
  assert.match(text(x.ui.html(x.s, NOW)), /日付 シワ キメ 30\/1\/11 70 70/);
  x.ui.structMode = "d";
  assert.match(text(x.ui.html(x.s, NOW)), /日付 シワの差 キメの差 30\/1\/11 前回 30\/1\/1・10日 −4 ±0/);
});

test("前回差を出せる記録が無いときは、そう伝える", () => {
  const x = setup({ skins: [skin(1, "2030-01-01")] });
  Object.assign(x.ui, { sub: "compare", analysis: "progress", range: "all" });
  const html = x.ui.html(x.s, NOW);
  assert.match(html, /前回との差を出せる記録がありません。/);
  assert.doesNotMatch(html, /id="skin-chart-lines"/);
});

test("年: 指標は肌スコア・シワ・キメ。折れ線だけで、記録の無い月をまたぐ線は破線（v36.6.2）。測定した日数を示す", () => {
  const x = setup({ skins: [skin(1, "2030-01-05", { total: 60 }), skin(2, "2030-01-05", { total: 70 }), skin(3, "2030-02-05", { total: 68 }), skin(4, "2030-05-05", { total: 72 })] });
  x.ui.sub = "year";
  const html = x.ui.html(x.s, NOW);
  assert.match(html, /data-sg="sub" data-value="year" aria-pressed="true"/);
  assert.deepEqual([...html.matchAll(/data-y-measure="(\w+)"/g)].map((m) => m[1]), ["total", "shiwa", "kime"]);
  assert.doesNotMatch(html, /data-y-type|（）/);
  assert.equal((html.match(/data-seg="gap"/g) || []).length, 1, "2月と5月は破線で結ぶ");
  assert.match(text(html), /破線：間の月は記録なし/);
  assert.doesNotMatch(html, /線は引きません/);
  assert.match(html, /間の値は推測していません。/);
  assert.equal((html.match(/data-seg="solid"/g) || []).length, 1, "1月と2月だけを結ぶ");
  assert.match(html, /比べる年がまだありません。/);
  assert.match(text(html), /実線：となりの月/);
  // 1月は同じ日の2件を平均して1日
  assert.match(text(html), /1月 65\.0 1日・少ない/);
  assert.match(text(html), /3か月 1・2・5月 測定3日/);
});

test("年: 選んだ指標だけ記録が無いときも、指標の切り替えを残す。全部無ければ出さない", () => {
  const x = setup({ skins: [skin(1, "2030-01-05", { shiwa: null })] });
  x.Y._memoryPref.skin = { measure: "shiwa" };
  const html = x.Y.html(x.skinGroup, x.s, "2031-04-20");
  assert.equal((html.match(/data-y-measure=/g) || []).length, 3);
  assert.match(html, /シワの記録がありません。/);
  const empty = setup({ skins: [skin(1, "2030-01-05", { total: null, shiwa: null, kime: null })] });
  assert.equal(empty.Y.html(empty.skinGroup, empty.s, "2031-04-20"), "");
  empty.ui.sub = "year";
  assert.match(empty.ui.html(empty.s, NOW), /年ごとに比べられる記録がありません。/);
});

test("年: 指標の選択は端末に残さない。プラセンタの年間比較は、今まで通り残し、破線も出る", () => {
  const x = setup({
    skins: [skin(1, "2030-01-05")],
    placenta: [{ id: 1, date: "2030-01-05", time: "", ampoules: 1, drug: "架空", memo: "" }, { id: 2, date: "2030-05-05", time: "", ampoules: 1, drug: "架空", memo: "" }],
  });
  x.Y.savePref("skin", { measure: "kime" }, x.skinGroup.persist !== false);
  assert.equal(x.env.ls.map.get("bodyGarden.viewPrefs"), undefined);
  assert.match(x.Y.html(x.skinGroup, x.s, "2031-04-20"), /aria-pressed="true">キメ</);
  x.env.ls.map.set("bodyGarden.viewPrefs", JSON.stringify({ yearly: { skin: { measure: "shiwa" }, placenta: { type: "line" } } }));
  x.Y._memoryPref = {};
  assert.match(x.Y.html(x.skinGroup, x.s, "2031-04-20"), /aria-pressed="true">肌スコア</, "端末の値は読まない");
  const placenta = x.Y.html(x.placentaGroup, x.s, "2031-04-20");
  assert.match(placenta, /data-y-type="line" aria-pressed="true"/);
  assert.match(placenta, /破線：記録なし/);
});

test("周期別: シワ・キメに切り替えられる。件数1の区分も点を出す。4指標の値は変わらない。重ね合わせでも選べる", () => {
  const x = setup({ skins: [skin(1, "2030-01-02", { shiwa: 80, kime: 60 }), skin(2, "2030-01-03", { shiwa: null, kime: 64 })], cycles: [cycle(1, "2030-01-01", "2030-01-05"), cycle(2, "2030-01-29", "2030-02-02")] });
  const summary = x.G.phaseSummary(x.s, NOW);
  assert.deepEqual(plain([summary.phases[0].stats.shiwa, summary.phases[0].stats.kime, summary.phases[0].stats.total.n]), [{ n: 1, avg: 80 }, { n: 2, avg: 62 }, 2]);
  Object.assign(x.ui, { sub: "cycle", phaseSet: "detail", metric: "shiwa" });
  const html = x.ui.html(x.s, NOW);
  assert.match(text(html), /フェーズ シワ キメ 月経期 2件 80 （1件・少ない） 62 （2件・少ない）/);
  assert.match(html, /data-sg="metric" data-value="shiwa" aria-pressed="true"/);
  assert.match(text(html), /シワの平均/);
  x.ui.phaseSet = "";
  assert.match(text(x.ui.html(x.s, NOW)), /フェーズ 肌スコア 構造 表面 ハリ/);
});

test("体調の更新判定: 自動の日付・時刻は入力中にしない。手で入れた時刻は、描き直した後も入力中", () => {
  const env = loadEnv();
  const source = read("js/ui-condition.js");
  const sync = source.slice(source.indexOf("  _syncDay() {"), source.indexOf("  _detailFromEntry(e) {"));
  assert.match(sync, /input\.value = input\.defaultValue = input\.max = d\.date;/);
  assert.match(sync, /if \(d\.timeAuto\) time\.defaultValue = d\.time;/);
  const make = (value) => ({ value, defaultValue: value, max: value });
  const els = { "cond-date": make("2030-01-01"), "cond-time": make("23:59"), "cond-day-note": { textContent: "", hidden: true } };
  env.ctx.__els = els;
  vm.runInContext(`const document = { getElementById: (id) => __els[id], querySelector: () => null, querySelectorAll: () => [], addEventListener() {} };`, env.ctx);
  for (const f of ["ui-condition.js", "update-logic.js", "ui-update.js"]) vm.runInContext(read("js/" + f), env.ctx, { filename: f });
  const ui = env.get("ConditionUI");
  const update = env.get("AppUpdateUI");
  let now = new Date(2030, 0, 1, 23, 59);
  ui._now = () => now;
  ui._view = "new";
  ui._new = ui._detailNew(now);
  now = new Date(2030, 0, 2, 0, 1);
  ui._syncDay();
  for (const id of ["cond-date", "cond-time"]) assert.equal(els[id].value, els[id].defaultValue, id);
  assert.equal(els["cond-date"].value, "2030-01-02");
  assert.equal(update._hasDraft(), false);
  ui._new.timeAuto = false;
  assert.equal(update._hasDraft(), true);
});

test("版: 36.7.4", () => {
  assert.match(read("js/update-logic.js"), /const APP_VERSION = "36\.11\.0";/);
});
