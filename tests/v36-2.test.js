// v36.2: 7日移動平均・周期ごとの体重の振り返り・補給習慣・週刊の初期表示（すべて架空のデータ）

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { loadEnv, clone } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

const env = loadEnv();
const T = env.get("TrendLogic");
const I = env.get("CycleInsightLogic");
const P = env.get("ProteinHabitLogic");
const H = env.get("HighlightLogic");
vm.runInContext(
  `const UI = { lineIcon() { return ""; } };
   function escapeHtml(v) { return String(v).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";"); }`,
  env.ctx
);
for (const f of ["done-logic.js", "ui-done.js", "ui-cycle-home.js", "ui-protein-trend.js", "ui-highlight.js"]) vm.runInContext(read(`js/${f}`), env.ctx, { filename: f });
const CycleUIH = env.get("CycleHomeUI");
const HabitUI = env.get("ProteinTrendUI");
const UIH = env.get("HighlightUI");

const at = (iso) => new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)), 12, 0);
const add = (iso, n) => T.addDays(iso, n);
const blank = () => {
  const s = env.get("createDefaultState()");
  s.profile.startDate = "2026-01-01";
  return s;
};
const weights = (s, rows) => {
  s.dailyRecords = rows.map(([date, weight]) => ({ date, weight, bodyComposition: {}, comment: "" }));
  return s;
};

// ============ 7日移動平均 ============

test("7日平均: 窓は当日を含む7暦日。3件未満は null。欠けた日を0にしない", () => {
  const map = T.weightMap(weights(blank(), [["2026-12-01", 60], ["2026-12-02", 61], ["2026-12-07", 62]]));
  const [d2, d7, d8] = T.movingAverage7(map, ["2026-12-02", "2026-12-07", "2026-12-08"]);
  assert.equal(d2, null, "2件");
  assert.equal(d7, 61, "3件の平均（12/1 は6日前なので入る）");
  assert.equal(d8, null, "最後の実測日より後は出さない");
});

test("7日平均: 7日前の記録は入らない。表示期間より前の記録は計算に使う。数でない値は無視", () => {
  const map = T.weightMap(weights(blank(), [["2026-12-01", 100], ["2026-12-02", 60], ["2026-12-05", 60], ["2026-12-08", 60], ["2026-12-09", null]]));
  assert.deepEqual(clone(T.movingAverage7(map, ["2026-12-08", "2026-12-09"])), [60, null]);
});

test("直近7日とその前の7日: 境目は6日前と7日前。片方が2件なら差は出さない", () => {
  const rows = [["2026-12-08", 63], ["2026-12-09", 63], ["2026-12-14", 63], ["2026-12-15", 62], ["2026-12-20", 62], ["2026-12-21", 62]];
  const c = T.recentWeekComparison(T.weightMap(weights(blank(), rows)), "2026-12-21");
  assert.deepEqual([c.recent.from, c.recent.n, c.prev.from, c.prev.to, c.prev.n], ["2026-12-15", 3, "2026-12-08", "2026-12-14", 3]);
  assert.equal(c.diff, -1);
  const short = T.recentWeekComparison(T.weightMap(weights(blank(), rows.slice(1))), "2026-12-21");
  assert.equal(short.diff, null);
});

test("前後の流れ: 前後それぞれ3件・合計8件が必要。片側の記録が少なくても、直線の流れはそのまま出る", () => {
  const d = "2026-11-15";
  const rows = (before, after, self) => [...Array.from({ length: before }, (_, i) => [add(d, -(i + 1)), 60]), ...Array.from({ length: after }, (_, i) => [add(d, i + 1), 62]), ...(self ? [[d, 61]] : [])];
  const flow = (r) => T.surroundingFlow(T.weightMap(weights(blank(), r)), d);
  assert.equal(flow(rows(2, 10, true)), null);
  assert.equal(flow(rows(3, 3, true)), null, "合計7件");
  assert.equal(flow(rows(4, 4, false)), 61);
  const line = [-14, -13, -12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => [add(d, n), 65 - 0.1 * n]);
  assert.equal(flow(line).toFixed(3), "65.000", "前は離れた3件だけ");
});

test("7日平均: 日付を打ち間違えた未来の記録があっても、今日より先は出さない", () => {
  const map = T.weightMap(weights(blank(), [["2026-12-01", 60], ["2026-12-02", 60], ["2026-12-03", 60], ["2027-12-01", 60]]));
  assert.deepEqual(clone(T.movingAverage7(map, ["2026-12-03", "2026-12-04"], "2026-12-03")), [60, null]);
});

// ============ 周期ごとの体重の振り返り ============

const DAY_N = 20; // 今日を現在の周期の Day 20 にする
// lengths の長さの完了周期と、今の周期（Day 20）。weightAt(日付, 周期Day) で体重を作る
function cycles(lengths, weightAt) {
  const s = blank();
  const start = "2026-03-01";
  let cur = start;
  s.cycleEntries = [];
  for (const [i, len] of [...lengths, null].entries()) {
    s.cycleEntries.push({ id: i + 1, startDate: cur, endDate: add(cur, 4), comment: "", createdAt: `${cur}T00:00:00.000Z`, updatedAt: `${cur}T00:00:00.000Z` });
    if (len != null) cur = add(cur, len);
  }
  const today = add(cur, DAY_N - 1);
  const rows = [];
  for (let d = add(start, -20); d <= today; d = add(d, 1)) {
    const entry = s.cycleEntries.filter((e) => e.startDate <= d).pop();
    const w = weightAt(d, entry ? env.get("CycleLogic")._diffDays(entry.startDate, d) + 1 : null);
    if (w != null) rows.push([d, w]);
  }
  weights(s, rows);
  return { s, today, comment: () => I.weightComment(s, at(today)) };
}
const bumpAt = (kg, slope = 0) => {
  let i = 0;
  return (d, day) => Math.round((65 - slope * i++ + (day >= 18 && day <= 22 ? kg : 0)) * 100) / 100;
};

test("振り返り: 同じ時期に高い周期が続けば higher。変動幅と実測の値も持つ", () => {
  const c = cycles([29, 27, 28], bumpAt(0.5)).comment();
  assert.equal(c.kind, "higher");
  assert.deepEqual([c.fromDay, c.toDay, c.used.length], [18, 22, 3]);
  assert.equal(c.diffKg.toFixed(1), "0.5");
  assert.equal(c.used[0].minWeight, 65.5);
});

// 周期ごとに違う上下（Day 18〜22）を作る
function perCycle(kg, weightFilter = () => true) {
  const lengths = [29, 27, 28].slice(0, kg.length);
  const starts = lengths.map((_, i) => add("2026-03-01", lengths.slice(0, i).reduce((a, b) => a + b, 0)));
  const end = add("2026-03-01", lengths.reduce((a, b) => a + b, 0));
  return cycles(lengths, (d, day) => {
    const i = starts.filter((x) => x <= d).length - 1;
    if (!weightFilter(d, day)) return null;
    return 65 + (day >= 18 && day <= 22 && i >= 0 && i < kg.length && d < end ? kg[i] : 0);
  });
}

test("振り返り: 減量の長い流れは差し引く。0.4kg 以上で向きを出し、それ未満は言わない（「上下なし」も言わない）", () => {
  assert.equal(cycles([29, 27, 28], bumpAt(0.6, 0.02)).comment().kind, "higher");
  assert.equal(cycles([29, 27, 28], bumpAt(0, 0.07)).comment().kind, "unclear");
  assert.equal(cycles([29, 27, 28], bumpAt(0.4)).comment().kind, "higher");
  assert.equal(cycles([29, 27, 28], bumpAt(0.39)).comment().kind, "unclear");
  assert.equal(cycles([29, 27, 28], bumpAt(0)).comment().kind, "unclear");
  assert.equal(cycles([29, 27, 28], bumpAt(-0.4)).comment().kind, "lower");
  assert.equal(cycles([28, 28, 28], bumpAt(0.6)).comment().kind, "unclear", "開始の曜日がすべて同じ");
});

test("振り返り: すべての周期がそろわなければ向きを言わず、差の数値を出さない", () => {
  assert.equal(perCycle([0.5, 0.6, 0.5]).comment().kind, "higher");
  assert.equal(perCycle([0.5, 0.6, 0.2]).comment().kind, "unclear", "1周期だけ弱い");
  assert.equal(perCycle([1, 0.5, -1]).comment().kind, "unclear");
  const x = perCycle([0, 0.1, 0.9]);
  assert.equal(x.comment().kind, "unclear");
  const html = CycleUIH._insightHtml(x.s, at(x.today));
  assert.ok(html.includes("比べる条件がそろわず、傾向は表示していません。") && html.includes("同じ時期の実測"), html);
  assert.ok(!html.includes("周期ごとの差") && !html.includes("流れとの差") && !html.includes("目立った上下"), html);
});

test("振り返り: 比較期間の記録が足りない周期は使わない（8割未満、または3日を超える空白）", () => {
  const kind = (filter) => perCycle([0.5, 0.5, 0.5], filter).comment().kind;
  const dayNo = (d) => env.get("CycleLogic")._diffDays("2026-01-01", d);
  assert.equal(kind((d) => dayNo(d) % 6 !== 0), "higher", "約83%");
  assert.equal(kind((d) => dayNo(d) % 4 !== 0), "fewWeights", "75%");
  assert.equal(kind((d, day) => !(day >= 8 && day <= 10)), "higher", "3日の空白");
  assert.equal(kind((d, day) => !(day >= 8 && day <= 11)), "fewWeights", "4日の空白");
  assert.equal(kind((d, day) => !(day >= 19 && day <= 21)), "fewWeights", "窓の中が2日だけ");
});

test("振り返り: 記録に空白が多い人の模擬データで、実在しない「高め」「低め」を出さない", () => {
  let seed = 11;
  const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  let shown = 0;
  for (let t = 0; t < 60; t++) {
    const rise = [0, 0.5, 0.8][t % 3];
    const miss = [0, 0.1, 0.3, 0.5][t % 4];
    const c = cycles([29, 27, 28], (d, day) => (rnd() < miss ? null : Math.round((65 + (day >= 21 ? rise : 0) + (rnd() - 0.5) * 0.4) * 100) / 100));
    for (const n of [2, 5, 10, 16]) {
      const today = add(c.s.cycleEntries[3].startDate, n - 1);
      const s = { ...c.s, dailyRecords: c.s.dailyRecords.filter((r) => r.date <= today) };
      const kind = I.weightComment(s, at(today)).kind;
      assert.ok(kind !== "higher" && kind !== "lower", `rise=${rise} miss=${miss} Day${n}: ${kind}`);
      if (kind !== "fewWeights") shown++;
    }
  }
  assert.ok(shown > 20, `記録がそろっていれば判定まで進む（${shown}）`);
});

test("振り返り: 減量中に月経の開始から7日間測らなくても、流れだけで高め・低めと言わない", () => {
  const starts = ["2026-07-01", "2026-07-29", "2026-08-27", "2026-09-23", "2026-10-22", "2026-11-18", "2026-12-16"];
  for (const perDay of [0.1, 0.12, -0.1]) {
    const s = blank();
    s.cycleEntries = starts.map((d, i) => ({ id: i + 1, startDate: d, endDate: add(d, 4), comment: "" }));
    const rows = [];
    for (let i = -20, d = add(starts[0], -20); d <= "2027-01-12"; d = add(d, 1), i++) {
      if (starts.some((x) => d >= x && d <= add(x, 6))) continue;
      rows.push([d, Math.round((70 - perDay * i) * 100) / 100]);
    }
    weights(s, rows);
    for (let n = 0; n < 28; n++) {
      const today = add("2026-12-16", n);
      const c = I.weightComment(s, at(today));
      assert.ok(!["higher", "lower"].includes(c.kind), `${perDay} Day${n + 1}: ${c.kind} ${c.diffKg}`);
    }
  }
});

test("振り返り: 月経前だけ体重が上がるとき、上がっていない時期を「低め」と言わない", () => {
  const starts = ["2026-07-01", "2026-07-29", "2026-08-27", "2026-09-23", "2026-10-22", "2026-11-18", "2026-12-16"];
  for (const skip of [false, true]) {
    const s = blank();
    s.cycleEntries = starts.map((d, i) => ({ id: i + 1, startDate: d, endDate: add(d, 4), comment: "" }));
    const rows = [];
    for (let d = add(starts[0], -20); d <= "2027-01-12"; d = add(d, 1)) {
      const st = starts.filter((x) => x <= d).pop();
      const day = st ? env.get("CycleLogic")._diffDays(st, d) + 1 : 0;
      if (skip && day >= 1 && day <= 7) continue;
      rows.push([d, day >= 21 && day <= 28 ? 60.8 : 60]);
    }
    weights(s, rows);
    for (let n = 0; n < 28; n++) {
      const c = I.weightComment(s, at(add("2026-12-16", n)));
      // 上がっていない時期に向きは出さない。月経中に測らない（7日の空白）周期がかかる時期は判定しない
      if (n + 1 <= 18) assert.ok(!["higher", "lower"].includes(c.kind), `skip=${skip} Day${n + 1}: ${c.kind} ${c.diffKg}`);
      if (n + 1 >= 23 && n + 1 <= 26) assert.equal(c.kind, skip ? "fewWeights" : "higher", `skip=${skip} Day${n + 1}`);
    }
  }
});

test("振り返りの文: 今年以外の周期には年を付ける", () => {
  const used = [{ startDate: "2025-11-20", records: 3, avgWeight: 62, diffKg: 0.5, minWeight: 61.9, maxWeight: 62.1 }];
  const html = CycleUIH._insightTextHtml({ kind: "higher", day: 20, fromDay: 18, toDay: 22, used, diffKg: 0.5, minKg: 0.5, maxKg: 0.5 }, at("2026-12-21"));
  assert.ok(html.includes("2025/11/20開始の周期"), html);
});

test("振り返り: 周期が3つ未満と、周期はあるが体重が足りないのを区別する。長さ19日・46日の周期は比べない", () => {
  assert.equal(cycles([28, 28], bumpAt(0.5)).comment().kind, "fewCycles");
  assert.equal(cycles([28, 19, 46, 28], bumpAt(0.5)).comment().eligible, 2);
  assert.equal(cycles([28, 20, 45], bumpAt(0.5)).comment().eligible, 3);
  assert.equal(cycles([29, 27, 28], () => null).comment().kind, "fewWeights");
  // 窓（Day 18〜22）に1日しか体重が無い周期は数えない
  assert.equal(cycles([29, 27, 28], (d, day) => (day >= 19 && day <= 22 ? null : 65)).comment().kind, "fewWeights");
  assert.equal(cycles([28, 29, 27, 28, 29, 27, 28], bumpAt(0.5)).comment().used.length, 6, "新しい6周期まで");
});

test("振り返り: 月経の記録が無ければ何も出さない。state を書き換えない。記録を直すと結果が変わる", () => {
  assert.equal(I.weightComment(blank(), at("2026-12-21")), null);
  const x = cycles([29, 27, 28], bumpAt(0.5));
  const before = JSON.stringify(x.s);
  assert.equal(x.comment().kind, "higher");
  assert.equal(JSON.stringify(x.s), before);
  x.s.cycleEntries.shift(); // 削除
  assert.equal(x.comment().kind, "fewCycles", "次の表示でそのまま反映される");
});

test("振り返りの文: 周期数・差の幅・実測の値を示し、禁止語を含まない。日付の入力中は出さない", () => {
  const forbidden = clone(H.FORBIDDEN_WORDS);
  const cases = [
    cycles([29, 27, 28], bumpAt(0.5)),
    cycles([29, 27, 28], bumpAt(-0.5)),
    cycles([29, 27, 28], bumpAt(0)),
    cycles([28, 28], bumpAt(0.5)),
    cycles([29, 27, 28], () => null),
    cycles([20, 20, 20], bumpAt(0.5)),
  ];
  for (const x of cases) {
    const html = CycleUIH._insightHtml(x.s, at(x.today));
    assert.ok(html.includes("cycle-home-insight"), html);
    for (const w of forbidden) assert.ok(!html.includes(w), `禁止語「${w}」: ${html}`);
  }
  const higher = CycleUIH._insightHtml(cases[0].s, at(cases[0].today));
  assert.ok(higher.includes("これまでの3周期では、Day 18〜22ごろの体重は前後の流れより 0.5kg ほど高めでした。"), higher);
  assert.ok(higher.includes("周期ごとの差 +0.5kg") && higher.includes("過去の周期の同じ時期の実測 65.50〜65.50kg") && higher.includes("<summary>根拠を見る</summary>"));
  const unclear = CycleUIH._insightTextHtml({ kind: "unclear", day: 20, fromDay: 18, toDay: 22, used: cases[0].comment().used, diffKg: 0.1, minKg: -0.6, maxKg: 0.7 });
  assert.ok(unclear.includes("そろわず") && !unclear.includes("+0.7"), unclear);
  for (const w of forbidden) assert.ok(!unclear.includes(w), w);
});

// ============ 補給習慣 ============

const protein = (s, date, sourceType, sourceId = null) => s.proteinEntries.push({ id: s.proteinEntries.length + 1, date, time: null, sourceType, sourceId, sourceName: "x", quantity: null, unitProtein: null, servingScoops: null, proteinTotal: 20, memo: null, createdAt: `${date}T00:00:00.000Z` });
const none = (s, date) => s.dayMarks.push({ id: s.dayMarks.length + 1, date, type: "noProteinSupplement", createdAt: `${date}T00:00:00.000Z` });

function habitState() {
  const s = blank();
  protein(s, "2026-12-15", "whey", "w");
  protein(s, "2026-12-15", "whey", "w");
  protein(s, "2026-12-16", "food", "food-oikos"); // オイコスだけの日
  none(s, "2026-12-17");
  protein(s, "2026-12-18", "meal"); // 食事だけの日は記録なし
  protein(s, "2026-12-19", "whey", "w");
  protein(s, "2026-12-19", "food", "food-other");
  return s;
}

test("補給習慣: 分母は補給の記録か「補給なし」がある日。記録なし・食事だけの日・今日の未記録は入れない", () => {
  const r = P.periodSummary(habitState(), "2026-12-01", "2026-12-31", "2026-12-21");
  assert.equal(r.startDate, "2026-12-15", "最初の補給の記録より前は数えない");
  assert.deepEqual([r.recordedDays, r.noneDays, r.unrecordedDays, r.todayUnrecorded, r.knownDays], [3, 1, 2, true, 4]);
  assert.deepEqual(clone(r.items.whey), { days: 2, count: 3, rate: 50 });
  assert.deepEqual(clone(r.items.oikos), { days: 1, count: 1, rate: 25 });
  assert.deepEqual(clone(r.other), { days: 1, count: 1 });
});

test("補給習慣: 分母が2日なら率を出さない。宣言の日に後から記録すれば補給ありになる。state を書き換えない", () => {
  const s = habitState();
  assert.equal(P.periodSummary(s, "2026-12-15", "2026-12-16", "2026-12-21").items.whey.rate, null);
  protein(s, "2026-12-17", "whey", "w");
  const before = JSON.stringify(s);
  const r = P.periodSummary(s, null, "2026-12-21", "2026-12-21");
  assert.deepEqual([r.noneDays, r.recordedDays], [0, 4]);
  assert.equal(JSON.stringify(s), before);
});

test("補給習慣の表示: 「記録上の補給率」と3つの状態を出し、片方を未摂取と言わない", () => {
  const html = HabitUI.habitHtml(habitState(), null, "2026-12-21", "2026-12-21");
  for (const t of ["記録上の補給率（2/4日）", "補給の記録あり 3日", "「補給なし」を記録 1日", "記録なし 2日", "今日：まだ記録なし", "摂らなかったという意味ではありません", "その他の補給食品"]) assert.ok(html.includes(t), t);
  assert.ok(!html.includes("なかった日") && !html.includes("未摂取"));
  assert.ok(HabitUI.habitHtml(blank(), null, "2026-12-21", "2026-12-21").includes("記録すると、補給の日数と回数が表示されます"));
  assert.ok(HabitUI.habitHtml(habitState(), "2026-12-20", "2026-12-21", "2026-12-21").includes("補給の記録も「補給なし」の記録もありません"));
});

test("補給習慣カード: 75gの到達日数とグラフは「詳細」の中", () => {
  vm.runInContext(`todayISODate = () => "2026-12-21";`, env.ctx);
  const html = HabitUI._cardHtml(habitState());
  const [main, detail] = html.split("<details");
  assert.ok(!main.includes("75g") && !main.includes("chart-protein-trend"));
  assert.ok(detail.includes("現在の目標75g") && detail.includes("chart-protein-trend"));
});

test("週刊・月刊: 主の文は補給の記録日数と回数。75g の到達日数は「詳細」だけ", () => {
  const s = habitState();
  for (const period of [H.periodContaining("week", "2026-12-18"), H.periodContaining("month", "2026-12-18")]) {
    const sum = H.summarize(s, period, "2026-12-21");
    const text = clone(sum.discoveries).join("");
    assert.ok(text.includes("プロテイン・オイコスなどの補給を記録した日は3日、回数は5回です。"), text);
    assert.doesNotMatch(clone(H.discoveryCandidates(sum)).join(""), /75g|目標|届きました/);
    UIH._period = period;
    const html = UIH._viewHtml(s, "2026-12-21");
    const outside = html.replace(/<details class="habit-detail">[\s\S]*?<\/details>/g, "");
    assert.doesNotMatch(outside, /75g|届きました|到達 \d/);
    assert.match(html, /<details class="habit-detail">[\s\S]*?現在の目標75g/);
  }
});

// ============ 週刊の初期表示 ============

const week = (rows, today) => UIH._initialPeriod(weights(blank(), rows), "week", today);

test("週刊: 今週の体重が3日未満なら先週を開き、3日あれば今週。月刊は変えない", () => {
  const prev = [["2026-12-14", 62], ["2026-12-20", 62]];
  assert.equal(week(prev, "2026-12-21").from, "2026-12-14");
  assert.equal(week([...prev, ["2026-12-21", 62], ["2026-12-22", 62]], "2026-12-23").from, "2026-12-14");
  assert.equal(week([...prev, ["2026-12-21", 62], ["2026-12-22", 62], ["2026-12-23", 62]], "2026-12-23").from, "2026-12-21");
  assert.equal(week([], "2026-12-21").from, "2026-12-14", "先週の記録がなくても、利用開始が先週より前なら先週");
  assert.equal(UIH._initialPeriod(blank(), "month", "2026-12-01").from, "2026-12-01");
  const fresh = blank();
  fresh.profile.startDate = "2026-12-21";
  assert.equal(UIH._initialPeriod(fresh, "week", "2026-12-21").from, "2026-12-21", "今週より前が無ければ今週");
});

test("週刊: 先週は「先週」と期間を示し、先週・今週を選べる。今週に切り替えると案内は出ない", () => {
  const s = weights(blank(), [["2026-12-14", 62], ["2026-12-20", 61.9]]);
  UIH._period = UIH._initialPeriod(s, "week", "2026-12-21");
  let html = UIH._viewHtml(s, "2026-12-21");
  assert.ok(html.includes("12/14（月）〜12/20（日）・先週"), html.slice(0, 900));
  assert.ok(html.includes('data-hl-week="last"') && html.includes('data-hl-week="this"'));
  assert.ok(html.includes("先週のレビューを表示しています"));
  UIH._period = H.periodContaining("week", "2026-12-21");
  html = UIH._viewHtml(s, "2026-12-21");
  assert.ok(!html.includes("先週のレビューを表示しています") && !html.includes("・先週") && html.includes("途中経過"));
});

test("週の境目は日本時間: 12/20(日) 23:59 JST は前の週、12/21(月) 00:00 JST から新しい週", () => {
  const script = `
    const { loadEnv } = require(${JSON.stringify(path.join(__dirname, "helpers.js"))});
    const env = loadEnv();
    const out = ["2026-12-20T14:59:59Z", "2026-12-20T15:00:00Z"].map((iso) => {
      const today = env.get("RecordLogic").ymd(new Date(iso));
      return today + ":" + env.get("HighlightLogic").periodContaining("week", today).from;
    });
    console.log(out.join(","));`;
  const out = execFileSync(process.execPath, ["-e", script], { env: { ...process.env, TZ: "Asia/Tokyo" } }).toString().trim();
  assert.equal(out, "2026-12-20:2026-12-14,2026-12-21:2026-12-21");
});

test("7日平均の線: 前後のない単独の値だけ丸を出し、足りない日はつながない", () => {
  vm.runInContext(read("js/charts.js"), env.ctx, { filename: "charts.js" });
  const line = env.get("averageLine")([null, 1, null, 2, 3], "#000");
  assert.deepEqual(clone(line.pointRadius), [0, 2.5, 0, 0, 0]);
  assert.equal(line.spanGaps, false);
});

// ============ 画面の言葉と保存 ============

test("画面の「Undo」は「取り消す」。DONE! と「✓ Recorded」は変えない", () => {
  for (const f of ["js/ui-done.js", "js/ui-cycle-home.js", "js/ui-injection-done.js"]) assert.doesNotMatch(read(f), /Undo：|>Undo<|（Undo）/, f);
  assert.match(read("js/ui-done.js"), />取り消す<\/button>/);
  assert.match(read("js/ui-done.js"), /✓ Recorded/);
  assert.match(read("js/ui-injection-done.js"), /DONE!/);
});

test("新しい計算は保存も state への代入もしない", () => {
  for (const f of ["js/trend-logic.js", "js/cycle-insight-logic.js", "js/protein-habit-logic.js", "js/ui-protein-trend.js"]) {
    const code = read(f).split(/\r?\n/).filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|STORAGE_KEY|\.setItem\(|Storage\.save|state\.\w+\s*=[^=]/, f);
  }
});
