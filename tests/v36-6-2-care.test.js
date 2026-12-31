// v36.6.2: ケア（プラセンタ前後の肌）・プラセンタの追加集計・全項目CSV。値と日付はすべて架空（2030年代）。
// 設計：body-garden-docs/v36.6-phase2-design.md §6〜§9

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadEnv, sampleState } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");
const NOW = new Date(2031, 5, 30, 12, 0, 0); // 2031-06-30
const AT = "2030-01-01T09:00:00.000Z";
const plain = (v) => JSON.parse(JSON.stringify(v));

const skin = (id, date, o = {}) => ({ id, date, total: 70, skinAge: 34, shimi: 68, shiwa: 74, kime: 70, suibun: 66, kusumi: 71, keana: 63, danryoku: 75, hariShita: 69, hariUe: 73, memo: "", override: null, source: "app", externalKey: null, createdAt: AT, updatedAt: AT, ...o });
const shot = (id, date, o = {}) => ({ id, date, time: "", productName: "架空製剤", ampoules: 1, memo: "", source: "app", externalKey: null, createdAt: AT, updatedAt: AT, ...o });
const cycle = (id, startDate, endDate) => ({ id, startDate, endDate, comment: "", createdAt: AT, updatedAt: AT });

function setup({ skins = [], placenta = [], cycles = [] } = {}) {
  const env = loadEnv();
  const s = sampleState(env);
  s.skinEntries = skins;
  s.placentaEntries = placenta;
  s.cycleEntries = cycles;
  vm.runInContext(
    `function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c]));}`,
    env.ctx
  );
  for (const f of ["care-logic.js", "yearly-logic.js", "yearly-specs.js", "ui-yearly.js", "ui-skin-graph.js"]) vm.runInContext(read("js/" + f), env.ctx, { filename: f });
  return { env, s, C: env.get("CareLogic"), P: env.get("PlacentaLogic"), Csv: env.get("CsvLogic"), ui: env.get("SkinGraphUI") };
}
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const ids = (pairs) => plain(pairs.map((p) => [p.day, p.before.id, p.after.id]));

test("組: 投与した日の記録は使わない。前はいちばん近い日の最後、後は最初の日の最初。14日までを含み、15日は入れない", () => {
  const x = setup({
    placenta: [shot(1, "2031-01-15")],
    skins: [skin(1, "2031-01-01"), skin(3, "2031-01-13", { total: 61 }), skin(2, "2031-01-13", { total: 60 }), skin(4, "2031-01-15", { total: 99 }), skin(6, "2031-01-16", { total: 81 }), skin(5, "2031-01-16", { total: 80 }), skin(7, "2031-01-20")],
  });
  assert.deepEqual(ids(x.C.pairs(x.s, NOW).pairs), [["2031-01-15", 3, 5]]);
  const edge = setup({ placenta: [shot(1, "2031-01-15")], skins: [skin(1, "2031-01-01"), skin(2, "2031-01-29")] });
  assert.equal(edge.C.pairs(edge.s, NOW).pairs.length, 1, "14日前と14日後は入る");
  const out = setup({ placenta: [shot(1, "2031-01-15")], skins: [skin(1, "2030-12-31"), skin(2, "2031-01-30")] });
  assert.equal(out.C.pairs(out.s, NOW).pairs.length, 0, "15日は入らない");
  assert.equal(out.C.pairs(out.s, NOW).missing.noBefore, 1);
});

test("組: 別の投与の日に測った記録も使わない。同じ日の複数の投与は1日。未来の投与と肌の記録は使わない", () => {
  const x = setup({
    placenta: [shot(1, "2031-01-10"), shot(2, "2031-01-10"), shot(3, "2031-01-14"), shot(4, "2035-01-01")],
    skins: [skin(1, "2031-01-05"), skin(2, "2031-01-10"), skin(3, "2031-01-12"), skin(4, "2031-01-14"), skin(5, "2031-01-18"), skin(6, "2035-01-02")],
  });
  const r = x.C.pairs(x.s, NOW);
  assert.deepEqual(plain(r.days), ["2031-01-10", "2031-01-14"]);
  assert.deepEqual(ids(r.pairs), [["2031-01-10", 1, 3], ["2031-01-14", 3, 5]]);
});

test("組にならない理由: 前が無い・後が無い・投与から14日たっていない・肌スコアがそろわない", () => {
  const x = setup({
    placenta: [shot(1, "2031-02-01"), shot(2, "2031-04-01"), shot(3, "2031-06-25")],
    skins: [skin(1, "2031-02-03"), skin(2, "2031-03-25"), skin(3, "2031-06-20")],
  });
  assert.deepEqual(plain(x.C.summary(x.s, NOW).missing), { noBefore: 1, noAfter: 1, tooSoon: 1, noTotal: 0 });
  const y = setup({ placenta: [shot(1, "2031-02-01")], skins: [skin(1, "2031-01-30", { total: null }), skin(2, "2031-02-03", { kime: 80 })] });
  const s = y.C.summary(y.s, NOW);
  assert.equal(s.pairCount, 0);
  assert.equal(s.missing.noTotal, 1);
  assert.equal(s.total.diff, null, "欠測は 0 にしない");
  assert.equal(s.items.find((i) => i.key === "kime").n, 1, "項目別は、その項目の値がある組を数える");
});

test("平均と差: 両方に値がある組だけ。差は丸める前に計算し、ほかの記録で埋めない", () => {
  const x = setup({
    placenta: [shot(1, "2031-01-10"), shot(2, "2031-03-10")],
    skins: [skin(1, "2031-01-08", { total: 60, shiwa: null }), skin(2, "2031-01-12", { total: 70, shiwa: 90 }), skin(3, "2031-03-08", { total: 61, shiwa: 50 }), skin(4, "2031-03-12", { total: 72, shiwa: 56 })],
  });
  const s = x.C.summary(x.s, NOW);
  assert.deepEqual(plain(s.total), { n: 2, before: 60.5, after: 71, diff: 10.5 });
  assert.deepEqual(plain(s.items.find((i) => i.key === "shiwa")), { key: "shiwa", label: "シワ", n: 1, before: 50, after: 56, diff: 6 });
});

test("件数: 使い回し・前と後の両方・期間の重なりは28日以下・間に別の投与", () => {
  const skins = [skin(1, "2031-01-08"), skin(2, "2031-01-13"), skin(3, "2031-01-18")];
  const x = setup({ placenta: [shot(1, "2031-01-10"), shot(2, "2031-01-15")], skins });
  const s = x.C.summary(x.s, NOW);
  assert.equal(s.pairCount, 2);
  assert.equal(s.usedCount, 3);
  assert.equal(s.reusedCount, 1);
  assert.equal(s.maxUse, 2);
  assert.equal(s.bothSidesCount, 1, "1/13 は前の投与の後で、次の投与の前");
  assert.equal(s.overlap, 2);
  assert.equal(s.between, 1, "2回目の前の記録は、1回目の投与の後");
  const gap = (second) =>
    setup({ placenta: [shot(1, "2031-02-01"), shot(2, second)], skins: [skin(1, "2031-01-30"), skin(2, "2031-02-03"), skin(3, "2031-02-27"), skin(4, "2031-03-05")] });
  const near = gap("2031-03-01"); // 28日
  assert.equal(near.C.summary(near.s, NOW).overlap, 2);
  const far = gap("2031-03-02"); // 29日
  assert.equal(far.C.summary(far.s, NOW).overlap, 0);
  assert.equal(far.C.summary(far.s, NOW).between, 0);
});

test("日数別: 直近の投与から数え、記録は1回ずつ。当日は「同日・前後不明」。最初の投与より前は別に数える", () => {
  const x = setup({
    placenta: [shot(1, "2031-01-10"), shot(2, "2031-02-10")],
    skins: [skin(1, "2031-01-01"), skin(2, "2031-01-10", { total: 50 }), skin(3, "2031-01-13", { total: 60 }), skin(4, "2031-01-14", { total: 62 }), skin(5, "2031-01-24", { total: 64 }), skin(6, "2031-01-25", { total: 66 }), skin(7, "2031-02-11", { total: null })],
  });
  const d = x.C.daysSince(x.s, NOW);
  assert.deepEqual(plain(d.bins.map((b) => [b.id, b.n, b.avg])), [["same", 1, 50], ["1-3", 1, 60], ["4-7", 1, 62], ["8-14", 1, 64], ["15-", 1, 66]]);
  assert.equal(d.beforeFirst, 1);
  assert.equal(d.noValue, 1);
});

test("投与した日のフェーズ別は、3組未満なら差を出さない", () => {
  const cycles = [cycle(1, "2031-01-01", "2031-01-05")];
  const x = setup({ cycles, placenta: [shot(1, "2031-01-03")], skins: [skin(1, "2031-01-02"), skin(2, "2031-01-04")] });
  const p = plain(x.C.summary(x.s, NOW).phases);
  assert.deepEqual(p, [{ phase: "menstrual", n: 1, diff: null }]);
});

test("計算と画面は記録を変えない", () => {
  const x = setup({ placenta: [shot(2, "2031-01-15"), shot(1, "2031-01-10")], skins: [skin(2, "2031-01-12"), skin(1, "2031-01-08")] });
  const before = JSON.stringify(x.s);
  x.C.summary(x.s, NOW);
  x.C.daysSince(x.s, NOW);
  x.ui.sub = "care";
  x.ui.html(x.s, NOW);
  x.P.periodTotals(x.s, NOW);
  x.Csv.buildSkinFull(x.s, NOW);
  x.Csv.buildPlacenta(x.s, NOW);
  assert.equal(JSON.stringify(x.s), before);
});

test("ケアの画面: 4つの切り替え。参考の比較と書き、効果・改善・原因とは書かない", () => {
  const x = setup({ placenta: [shot(1, "2031-01-10")], skins: [skin(1, "2031-01-08", { total: 60 }), skin(2, "2031-01-12", { total: 66 })] });
  x.ui.sub = "care";
  const html = x.ui.html(x.s, NOW);
  assert.deepEqual([...html.matchAll(/data-sg="sub" data-value="(\w+)"/g)].map((m) => m[1]), ["trend", "cycle", "year", "care"]);
  assert.match(html, /data-value="care" aria-pressed="true"/);
  const t = text(html);
  assert.match(t, /プラセンタ前後の肌（参考）/);
  assert.match(t, /1回ごとの投与の効果は、この表からは判定できません。/);
  assert.match(t, /投与した日と同じ日の肌の記録は、打つ前か後か分からないので比べていません。/);
  assert.match(t, /投与の前 60 投与の後 66 差 \+6/);
  assert.match(t, /比べた組 1組（少ない）（投与した日 1日のうち）/);
  assert.match(t, /期間が別の投与と重なる組 0組/);
  assert.match(t, /間に別の投与がある組 0組/);
  assert.doesNotMatch(t, /改善|原因|効果があ|効いて/);
});

test("ケアの画面: 組が0なら理由を出し、表は出さない。投与の記録が無ければその旨だけ", () => {
  const x = setup({ placenta: [shot(1, "2031-01-10")], skins: [skin(1, "2031-01-12")] });
  x.ui.sub = "care";
  const t = text(x.ui.html(x.s, NOW));
  assert.match(t, /前後の両方に、比べられる肌の記録がある投与はまだありません。/);
  assert.match(t, /前の14日に、比べられる肌の記録が無い 1日/);
  assert.doesNotMatch(t, /使った肌の記録/);
  const none = setup({ skins: [skin(1, "2031-01-12")] });
  none.ui.sub = "care";
  assert.match(text(none.ui.html(none.s, NOW)), /プラセンタの記録がありません。/);
});

test("ケアの画面: 投与した日にだけ測ったとき・肌スコアが片方に無いときも、数字と食い違わない文にする", () => {
  const days = ["2031-05-01", "2031-05-08", "2031-05-15"];
  const x = setup({ placenta: days.map((d, i) => shot(i + 1, d)), skins: days.map((d, i) => skin(i + 1, d)) });
  x.ui.sub = "care";
  const t = text(x.ui.html(x.s, NOW));
  assert.match(t, /前後の両方に、比べられる肌の記録がある投与はまだありません。/);
  assert.match(t, /前の14日に、比べられる肌の記録が無い 3日/);
  const y = setup({ placenta: [shot(1, "2031-02-01")], skins: [skin(1, "2031-01-30", { total: null }), skin(2, "2031-02-03")] });
  y.ui.sub = "care";
  const u = text(y.ui.html(y.s, NOW));
  assert.match(u, /肌スコアを前後で比べられる投与はまだありません。/);
  assert.match(u, /肌スコアが前後の両方にそろわない 1日/);
});

test("追加の集計: 今月・先月・直近7日・直近30日・累計・月ごと。未来の日付は数えず、記録の無い月は0件", () => {
  const x = setup({ placenta: [shot(1, "2031-03-05", { ampoules: 2 }), shot(2, "2031-05-31"), shot(3, "2031-06-01"), shot(4, "2031-06-24"), shot(5, "2031-06-23"), shot(6, "2031-07-01")] });
  const t = plain(x.P.periodTotals(x.s, NOW));
  assert.deepEqual(t.rows.map((r) => [r.id, r.count, r.ampoules]), [["month", 3, 3], ["lastMonth", 1, 1], ["d7", 1, 1], ["d30", 3, 3], ["all", 5, 6]]);
  assert.deepEqual(t.months.map((m) => [m.month, m.count]), [["2031-06", 3], ["2031-05", 1], ["2031-04", 0], ["2031-03", 1]]);
  assert.equal(t.future, 1);
  assert.equal(t.months.reduce((a, m) => a + m.count, 0), t.rows[4].count);
});

test("CSV: プラセンタは今の9列の右に周期Day・フェーズ。計算できない日は空欄", () => {
  const x = setup({ cycles: [cycle(1, "2031-01-01", "2031-01-05")], placenta: [shot(1, "2030-12-20"), shot(2, "2031-01-03"), shot(3, "2035-01-01")] });
  const d = x.Csv.buildPlacenta(x.s, NOW);
  assert.deepEqual(plain(d.headers), ["ID", "日付", "時刻", "製剤名", "アンプル数_A", "メモ", "入力元", "記録日時", "更新日時", "周期Day", "フェーズ"]);
  assert.deepEqual(plain(d.rows.map((r) => [r[1], r[9], r[10]])), [["2030-12-20", "", ""], ["2031-01-03", 3, "月経期"], ["2035-01-01", "", ""]]);
});

test("CSV: 肌の全項目は通常の列の右に旧の3列。通常の肌CSVと「すべて書き出す」は変わらない。式は無害化する", () => {
  const x = setup({
    skins: [skin(1, "2031-01-01", { memo: "=SUM(A1)", legacy: { avgCycle: 29, cycleLength: 30, lutealLen: 14, phase: "架空" } }), skin(2, "2031-01-02")],
  });
  const base = x.Csv.buildSkin(x.s, NOW);
  const full = x.Csv.buildSkinFull(x.s, NOW);
  assert.deepEqual(plain(full.headers), [...plain(base.headers), "平均周期（旧・参考）", "実績周期長（旧・参考）", "黄体期長（旧・参考）", "測定元"]);
  assert.deepEqual(plain(full.rows.map((r) => r.slice(0, base.headers.length))), plain(base.rows));
  assert.deepEqual(plain(full.rows.map((r) => r.slice(base.headers.length))), [[29, 30, 14, "不明"], [null, null, null, "不明"]]);
  assert.match(x.Csv.build(full.headers, full.rows), /'=SUM\(A1\)/);
  assert.ok(!x.Csv.buildAll(x.s, NOW).some((f) => f.sheet === "skin_full"));
  assert.equal(x.Csv.SHEET_LABELS.skin_full, undefined);
});

test("読み込み: care-logic.js は index.html に ?t= 付きで1回だけ。画面より前に読み込む", () => {
  const html = read("index.html");
  assert.equal([...html.matchAll(/js\/care-logic\.js\?t=\d+/g)].length, 1);
  assert.ok(html.indexOf("js/care-logic.js") > 0 && html.indexOf("js/care-logic.js") < html.indexOf("js/ui-skin-graph.js"));
  assert.doesNotMatch(read("js/care-logic.js"), /localStorage|STORAGE_KEY|\.setItem\(/);
});
