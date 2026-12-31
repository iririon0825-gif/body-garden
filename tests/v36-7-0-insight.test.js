// v36.7.0: 観察目的の見出し、1項目の推移、今の周期と過去の比較、注目ポイント。値と日付はすべて架空（2030年代）。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadEnv, sampleState } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const NOW = new Date(2030, 3, 20, 12, 0, 0); // 2030-04-20
const AT = "2030-01-01T09:00:00.000Z";
const plain = (v) => JSON.parse(JSON.stringify(v));

const cycle = (id, startDate, endDate) => ({ id, startDate, endDate, comment: "", createdAt: AT, updatedAt: AT });
const regular = () => [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-01-29", "2030-02-03"), cycle(3, "2030-02-26", "2030-03-03"), cycle(4, "2030-03-26", "2030-03-31")];
let nextId = 1;
const skin = (date, o = {}) => ({ id: nextId++, date, total: 70, skinAge: 34, shimi: 70, shiwa: 70, kime: 70, suibun: 70, kusumi: 70, keana: 70, danryoku: 70, hariShita: 70, hariUe: 70, memo: "", override: null, source: "app", externalKey: null, createdAt: AT, updatedAt: AT, ...o });
// 月経期（各周期の3日目）の過去3件と、今の周期1件
const past = () => [skin("2030-01-03", { kusumi: 60 }), skin("2030-01-31", { kusumi: 62 }), skin("2030-02-28", { kusumi: 64 })];

function logic({ skins = [], cycles = [] } = {}) {
  const env = loadEnv();
  const s = sampleState(env);
  s.skinEntries = skins;
  s.cycleEntries = cycles;
  return { env, s, G: env.get("SkinGraphLogic") };
}
function ui(data) {
  const x = logic(data);
  vm.runInContext(`function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c]));}`, x.env.ctx);
  for (const f of ["care-logic.js", "ui-skin-graph.js"]) vm.runInContext(fs.readFileSync(path.join(ROOT, "js", f), "utf8"), x.env.ctx);
  const U = x.env.get("SkinGraphUI");
  const html = () => U.html(x.s, NOW);
  return { ...x, U, html };
}

test("周期比較: 過去の平均に今の周期を入れない。フェーズ別の平均（今の周期を含む）は変えない", () => {
  const { G, s } = logic({ cycles: regular(), skins: [...past(), skin("2030-03-28", { kusumi: 80 })] });
  const c = G.currentCycleCompare(s, NOW, "kusumi");
  const m = c.phases.find((p) => p.phase === "menstrual");
  assert.deepEqual(plain([c.status, m.current, m.past, m.diff]), ["ok", { n: 1, avg: 80 }, { n: 3, avg: 62 }, 18]);
  assert.equal(G.phaseSummary(s, NOW).phases[0].stats.total.n, 4);
  assert.equal(c.records.length, 1);
});

test("周期比較: 過去が3件未満は差を出さない。未測定は値なし。欠測を0にしない", () => {
  const skins = [skin("2030-01-03"), skin("2030-01-31"), skin("2030-03-28", { kusumi: null })];
  const { G, s } = logic({ cycles: regular(), skins });
  const m = G.currentCycleCompare(s, NOW, "kusumi").phases[0];
  assert.deepEqual(plain([m.current, m.past.n, m.diff, m.short]), [{ n: 0, avg: null }, 2, null, false]);
  const n = G.currentCycleCompare(s, NOW, "total").phases[0];
  assert.deepEqual([n.diff, n.short], [null, true]);
});

test("周期比較: 推定の区分は画面に明示し、未測定の欄は空欄", () => {
  const x = ui({ cycles: regular(), skins: [...past(), skin("2030-04-12", { kusumi: 66 })] });
  x.U.sub = "cycle";
  x.U.compareKey = "kusumi";
  const html = x.html();
  assert.match(html, /今の周期は、いつもの同じ時期と違う？/);
  assert.match(html, /推定/);
  assert.match(html, /<td><\/td>/);
  assert.match(html, /過去の平均に、今の周期は入れていません/);
});

test("月経の記録が無くても、推移と注目ポイントが動く。周期比較は理由を出す", () => {
  const x = ui({ skins: [skin("2030-04-01"), skin("2030-04-10", { total: 80 })] });
  assert.match(x.html(), /肌全体の調子|調子・うるおい・キメ/);
  assert.match(x.html(), /今回の注目ポイント/);
  assert.doesNotMatch(x.html(), /理由：/);
  x.U.sub = "cycle";
  assert.match(x.html(), /月経の記録がないため、周期の比較は出しません/);
});

test("注目ポイント: 最大3件。前回差の大きい順。欠測と記録1件は出さない", () => {
  const skins = [skin("2030-04-01"), skin("2030-04-10", { total: 80, shimi: 62, kime: 76, suibun: 77, kusumi: null })];
  const { G, s } = logic({ skins });
  const r = G.attentionPoints(s, NOW);
  assert.deepEqual(plain(r.points.map((p) => [p.key, p.diff])), [["total", 10], ["shimi", -8], ["suibun", 7]]);
  assert.equal(r.points[0].days, 9);
  assert.equal(G.attentionPoints({ ...s, skinEntries: skins.slice(1) }, NOW).points.length, 0);
});

test("注目ポイント: 変化が小さければ枠を出さない", () => {
  const x = ui({ skins: [skin("2030-04-01"), skin("2030-04-10", { total: 71 })] });
  assert.doesNotMatch(x.html(), /今回の注目ポイント/);
});

test("注目ポイント: 同じ時期の過去平均との差は、最新の周期を過去に入れず、3件以上で出す", () => {
  const { G, s } = logic({ cycles: regular(), skins: [...past(), skin("2030-03-28", { kusumi: 70 })] });
  const p = G.attentionPoints(s, NOW).points[0];
  assert.deepEqual([p.key, p.go], ["kusumi", "cycle"]);
  assert.match(p.reasons[0], /過去の月経期の平均 62（3件・3周期）との差 \+8/);
});

test("注目ポイント: 最高・最低は10件以上。同じ値があれば「と同じ」。全部同じ値は出さない", () => {
  const days = Array.from({ length: 10 }, (_, i) => `2030-04-${String(i + 1).padStart(2, "0")}`);
  const skins = days.map((d, i) => skin(d, { total: i === 0 || i === 9 ? 73 : 70 }));
  const { G, s } = logic({ skins });
  const r = G.attentionPoints(s, NOW);
  assert.equal(r.points.length, 1);
  assert.match(r.points[0].reasons[0], /全記録 10件の中で、いちばん高い値と同じ/);
  assert.equal(G.attentionPoints({ ...s, skinEntries: skins.slice(1) }, NOW).points.length, 0);
});

test("良し悪しを断定する語を、注目ポイントと比較の欄に出さない", () => {
  const x = ui({ cycles: regular(), skins: [...past(), skin("2030-03-28", { kusumi: 90, total: 40 })] });
  const trend = x.html();
  x.U.sub = "cycle";
  for (const word of ["改善", "悪化", "効果", "良くな", "悪くな"]) assert.ok(!(trend + x.html()).includes(word), word);
});

test("1項目の推移: くすみ・毛穴・弾力を選べる。肌年齢は歳で、点と同じグラフに混ぜない", () => {
  const x = ui({ skins: [skin("2030-04-01"), skin("2030-04-10", { kusumi: 74 })] });
  x.U.preset = "kusumi";
  const html = x.html();
  assert.match(html, /透明感は変化している？/);
  for (const key of ["kusumi", "keana", "danryoku", "skinAge"]) assert.match(html, new RegExp(`<option value="${key}"`));
  assert.match(html, /値がある記録 2件/);
  x.U.preset = "skinAge";
  assert.match(x.html(), /肌年齢（歳）/);
  for (const p of x.G.PRESETS) assert.ok(!p[2].includes("skinAge"));
});

test("画面を開いて切り替えても、保存データは変わらない", () => {
  const x = ui({ cycles: regular(), skins: past() });
  const before = JSON.stringify(x.s);
  for (const sub of ["trend", "cycle", "compare", "care"]) {
    x.U.sub = sub;
    x.html();
  }
  assert.equal(JSON.stringify(x.s), before);
});

test("測定元不明: 確認するまで注目ポイントの差と理由を出さない。推移は見られる。確認は保存しない", () => {
  const x = ui({ skins: [skin("2030-04-01"), skin("2030-04-10", { total: 80 })] });
  const before = JSON.stringify(x.s);
  const locked = x.html();
  assert.match(locked, /測定元（診断の種類や機器）は不明です/);
  assert.match(locked, /自動では取り上げていません/);
  assert.doesNotMatch(locked, /理由：|data-sg-go/);
  assert.match(locked, /skin-chart-trend/);
  x.U.sameSource = true;
  assert.match(x.html(), /理由：前回との差が \+10/);
  assert.equal(JSON.stringify(x.s), before);
});

test("注目ポイント: 理由が複数ある項目は1件にまとめる", () => {
  const days = Array.from({ length: 10 }, (_, i) => `2030-04-${String(i + 1).padStart(2, "0")}`);
  const { G, s } = logic({ skins: days.map((d, i) => skin(d, { total: i === 9 ? 90 : 70 })) });
  const r = G.attentionPoints(s, NOW);
  assert.equal(r.points.length, 1);
  assert.equal(r.points[0].reasons.length, 2);
});

test("注目ポイント: 過去の件数と周期の数を分けて示す（3件が1周期でも「3件・1周期」）", () => {
  const skins = [skin("2030-01-02", { kusumi: 60 }), skin("2030-01-03", { kusumi: 62 }), skin("2030-01-04", { kusumi: 64 }), skin("2030-03-28", { kusumi: 70 })];
  const { G, s } = logic({ cycles: regular(), skins });
  assert.match(G.attentionPoints(s, NOW).points[0].reasons[0], /（3件・1周期）/);
  assert.equal(G.currentCycleCompare(s, NOW, "kusumi").phases[0].pastCycles, 1);
});

test("続けて同じ向き: 欠測・同じ日・31日の空きがあれば数えない", () => {
  const run = (dates, values) => {
    const { G, s } = logic({ skins: dates.map((d, i) => skin(d, { total: values[i] })) });
    return G.attentionPoints(s, NOW).points.length;
  };
  const up = [70, 71, 72, 73];
  assert.equal(run(["2030-01-01", "2030-01-10", "2030-01-20", "2030-01-30"], up), 1);
  assert.equal(run(["2030-01-01", "2030-01-10", "2030-01-20", "2030-02-20"], up), 0);
  assert.equal(run(["2030-01-01", "2030-01-10", "2030-01-10", "2030-01-30"], up), 0);
  assert.equal(run(["2030-01-01", "2030-01-10", "2030-01-20", "2030-01-30"], [70, null, 72, 73]), 0);
});
