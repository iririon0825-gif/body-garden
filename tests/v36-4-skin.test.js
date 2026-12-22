// v36.4: 肌の記録（skinEntries）の追加・修正・削除、保存の失敗、周期の区分。値と日付はすべて架空（2030年代・連番）。
// 設計：body-garden-docs/v36.4-design.md §5・§6

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadEnv, sampleState, clone } = require("./helpers");

const NOW = new Date(2030, 3, 20, 12, 0, 0); // 2030-04-20
const TODAY = "2030-04-20";

function setup() {
  const env = loadEnv();
  const s = sampleState(env);
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  return { env, s, L: env.get("SkinLogic"), C: env.get("CycleLogic") };
}

const cycle = (id, startDate, endDate) => ({ id, startDate, endDate, comment: "", createdAt: `2030-01-0${id}T00:00:00.000Z`, updatedAt: `2030-01-0${id}T00:00:00.000Z` });

// 28日周期の4回（開始 01-01・01-29・02-26・03-26。月経は6日間＝Day 1〜6）。現在の周期は 03-26 から
const regular = () => [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-01-29", "2030-02-03"), cycle(3, "2030-02-26", "2030-03-03"), cycle(4, "2030-03-26", "2030-03-31")];

const withCycles = (t, list) => {
  t.s.cycleEntries = list;
  return t;
};
const phaseAt = (t, date, now = NOW) => t.L.auto(t.s, date, now);

// ---------- 追加・同じ日の複数件・並び ----------

test("追加: 1件＝1回の測定。同じ日の複数件を許し、上書きしない。id は連番、保存データに入る", () => {
  const t = setup();
  const a = t.L.add(t.s, { date: "2030-03-18", total: 72, skinAge: 34, memo: "メモ" }, NOW);
  const b = t.L.add(t.s, { date: "2030-03-18", total: 65.5 }, NOW);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.deepEqual([a.entry.id, b.entry.id], [1, 2]);
  assert.equal(t.s.skinEntries.length, 2);
  assert.equal(t.L.sameDay(t.s, "2030-03-18").length, 2);
  assert.equal(t.L.sameDay(t.s, "2030-03-18", 1).length, 1);
  assert.equal(a.entry.source, "app");
  assert.equal(a.entry.externalKey, null);
  assert.equal(a.entry.override, null);
  assert.equal(a.entry.shimi, null, "未入力は null");
  assert.equal(a.entry.createdAt, NOW.toISOString());
  const stored = JSON.parse(t.env.ls.getItem(t.env.STORAGE_KEY));
  assert.equal(stored.skinEntries.length, 2);
  assert.equal(stored.skinEntries[1].total, 65.5);
});

test("追加: 全項目を持つ。構造・表面・ハリの平均、季節、周期Day、フェーズは保存しない", () => {
  const t = setup();
  const input = { date: "2030-03-18", memo: "" };
  SKIN_KEYS(t).forEach((k, i) => (input[k] = 50 + i));
  const r = t.L.add(t.s, input, NOW);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.entry).sort(), ["id", "date", ...SKIN_KEYS(t), "memo", "override", "source", "externalKey", "createdAt", "updatedAt"].sort());
});

function SKIN_KEYS(t) {
  return clone(t.env.get("SKIN_FIELDS")).map((f) => f.key);
}

test("項目の定義は1か所（11項目・順序・範囲）", () => {
  const t = setup();
  const f = clone(t.env.get("SKIN_FIELDS"));
  assert.deepEqual(f.map((x) => x.key), ["total", "skinAge", "shimi", "shiwa", "kime", "suibun", "kusumi", "keana", "danryoku", "hariShita", "hariUe"]);
  assert.deepEqual(f.filter((x) => x.group === "main").map((x) => [x.key, x.min, x.max]), [["total", 0, 100], ["skinAge", 10, 80]]);
  assert.ok(f.filter((x) => x.group === "item").every((x) => x.min === 0 && x.max === 100));
});

// ---------- 検証の境界値 ----------

test("検証: スコア 0〜100（小数可）、肌年齢 10〜80。範囲の外は断り、何も追加しない", () => {
  const t = setup();
  const ok = (v) => t.L.add(t.s, { date: "2030-03-18", ...v }, NOW).ok;
  assert.equal(ok({ total: 0 }), true);
  assert.equal(ok({ total: 100 }), true);
  assert.equal(ok({ total: 72.25 }), true);
  assert.equal(ok({ total: -0.1 }), false);
  assert.equal(ok({ total: 100.1 }), false);
  assert.equal(ok({ skinAge: 10 }), true);
  assert.equal(ok({ skinAge: 80 }), true);
  assert.equal(ok({ skinAge: 9.9 }), false);
  assert.equal(ok({ skinAge: 80.1 }), false);
  for (const k of SKIN_KEYS(t).slice(2)) {
    assert.equal(ok({ [k]: 100 }), true, k);
    assert.equal(ok({ [k]: 101 }), false, k);
    assert.equal(ok({ [k]: -1 }), false, k);
  }
  assert.equal(ok({ total: NaN }), false);
  assert.equal(ok({ total: Infinity }), false);
  assert.equal(ok({ total: "72" }), false, "文字列は受けない（画面で数値にしてから渡す）");
  assert.equal(t.L.add(t.s, { date: "2030-03-18" }, NOW).code, "EMPTY", "すべて空は保存しない");
  assert.equal(t.L.add(t.s, { date: "2030-03-18", memo: "メモだけ" }, NOW).code, "EMPTY");
});

test("検証: 日付（実在・未来でない・2000〜2100年）とメモ（500字・制御文字）", () => {
  const t = setup();
  const add = (o) => t.L.add(t.s, { total: 70, ...o }, NOW);
  assert.equal(add({ date: TODAY }).ok, true);
  assert.equal(add({ date: "2030-04-21" }).code, "FUTURE_DATE");
  assert.equal(add({ date: "2030-02-30" }).code, "INVALID_DATE");
  assert.equal(add({ date: "" }).code, "INVALID_DATE");
  assert.equal(add({ date: undefined }).code, "INVALID_DATE");
  assert.equal(add({ date: "1999-12-31" }).code, "INVALID_DATE");
  assert.equal(add({ date: "2030-03-01", memo: "あ".repeat(500) }).ok, true);
  assert.equal(add({ date: "2030-03-01", memo: "あ".repeat(501) }).code, "INVALID_MEMO");
  assert.equal(add({ date: "2030-03-01", memo: "\u0001" }).code, "INVALID_MEMO");
  assert.equal(add({ date: "2030-03-01", memo: "a\r\nb\tc" }).entry.memo, "a\nb c", "改行コードと tab をそろえる");
});

test("手で直す値: Day は 1〜60 の整数、フェーズは5種だけ。「不明」は手で入れる値にしない。両方 null なら override は null", () => {
  const t = setup();
  const add = (override) => t.L.add(t.s, { date: "2030-03-18", total: 70, override }, NOW);
  assert.deepEqual(clone(add({ cycleDay: 1, phase: null }).entry.override), { cycleDay: 1, phase: null });
  assert.equal(add({ cycleDay: 60, phase: null }).ok, true);
  assert.equal(add({ cycleDay: 0, phase: null }).code, "INVALID_OVERRIDE_DAY");
  assert.equal(add({ cycleDay: 61, phase: null }).code, "INVALID_OVERRIDE_DAY");
  assert.equal(add({ cycleDay: 2.5, phase: null }).code, "INVALID_OVERRIDE_DAY");
  for (const p of ["menstrual", "follicular", "ovulation", "luteal-early", "luteal-late"]) assert.equal(add({ cycleDay: null, phase: p }).ok, true, p);
  assert.equal(add({ cycleDay: null, phase: "unknown" }).code, "INVALID_OVERRIDE_PHASE");
  assert.equal(add({ cycleDay: null, phase: "luteal" }).code, "INVALID_OVERRIDE_PHASE");
  assert.equal(add({ cycleDay: null, phase: null }).entry.override, null);
  assert.equal(add(undefined).entry.override, null);
  assert.equal(add("x").code, "INVALID_OVERRIDE");
});

// ---------- 修正・削除 ----------

test("修正: 変えた項目だけ直し、source・externalKey・id・作成時刻は変えない。変更なしは unchanged。自動に戻す＝override null", () => {
  const t = setup();
  const e = t.L.add(t.s, { date: "2030-03-18", total: 72, override: { cycleDay: 5, phase: "follicular" } }, NOW).entry;
  const later = new Date(2030, 3, 21, 9, 0, 0);
  const same = t.L.edit(t.s, t.env.get("RecordLogic").sourceOf(e), { total: 72 }, later);
  assert.equal(same.unchanged, true);
  const r = t.L.edit(t.s, t.env.get("RecordLogic").sourceOf(e), { total: 80, skinAge: 33, memo: "直した", override: null }, later);
  assert.equal(r.ok, true);
  assert.equal(r.entry.total, 80);
  assert.equal(r.entry.skinAge, 33);
  assert.equal(r.entry.override, null);
  assert.equal(r.entry.id, e.id);
  assert.equal(r.entry.createdAt, e.createdAt);
  assert.equal(r.entry.updatedAt, later.toISOString());
  assert.equal(r.entry.source, "app");
  assert.equal(t.L.edit(t.s, t.env.get("RecordLogic").sourceOf(e), { total: 1 }, later).code, "STALE_SOURCE", "開いたあとで変わった記録は直さない");
});

test("修正: 範囲外・全項目を空にする修正は断り、記録は変わらない", () => {
  const t = setup();
  const e = t.L.add(t.s, { date: "2030-03-18", total: 72 }, NOW).entry;
  const src = t.env.get("RecordLogic").sourceOf(e);
  assert.equal(t.L.edit(t.s, src, { total: 101 }, NOW).code, "INVALID_VALUE");
  assert.equal(t.L.edit(t.s, src, { total: null }, NOW).code, "EMPTY");
  assert.equal(t.L.edit(t.s, src, { date: "2030-12-31" }, NOW).code, "FUTURE_DATE");
  assert.equal(t.s.skinEntries[0].total, 72);
});

test("削除: 開いた時点の記録だけを消す。id が再利用されても別の記録は消さない", () => {
  const t = setup();
  const R = t.env.get("RecordLogic");
  const a = t.L.add(t.s, { date: "2030-03-18", total: 72 }, NOW).entry;
  const src = R.sourceOf(a);
  assert.equal(t.L.remove(t.s, src).ok, true);
  assert.equal(t.s.skinEntries.length, 0);
  const b = t.L.add(t.s, { date: "2030-03-19", total: 60 }, new Date(2030, 3, 20, 13, 0, 0)).entry;
  assert.equal(b.id, a.id, "id は削除後に再利用される");
  assert.equal(t.L.remove(t.s, src).code, "NOT_FOUND");
  assert.equal(t.s.skinEntries.length, 1);
});

// ---------- 保存の失敗 ----------

test("保存に失敗したら、肌の記録を操作前に戻す（追加・修正・削除）。ほかの記録は変わらない", () => {
  const t = setup();
  const R = t.env.get("RecordLogic");
  const first = t.L.add(t.s, { date: "2030-03-18", total: 72 }, NOW).entry;
  const before = JSON.stringify(t.s);
  t.env.ls.failAllSet = true;
  const add = t.L.add(t.s, { date: "2030-03-19", total: 60 }, NOW);
  assert.equal(add.code, "SAVE_FAILED");
  assert.equal(JSON.stringify(t.s), before, "追加が戻る");
  const edit = t.L.edit(t.s, R.sourceOf(first), { total: 10 }, new Date(2030, 3, 21));
  assert.equal(edit.code, "SAVE_FAILED");
  assert.equal(JSON.stringify(t.s), before, "修正が戻る");
  const del = t.L.remove(t.s, R.sourceOf(first));
  assert.equal(del.code, "SAVE_FAILED");
  assert.equal(JSON.stringify(t.s), before, "削除が戻る");
  assert.equal(t.s.skinEntries.length, 1);
  t.env.ls.failAllSet = false;
  assert.equal(t.L.add(t.s, { date: "2030-03-19", total: 60 }, NOW).ok, true, "戻ったあとは、また保存できる");
});

test("読み取り専用のときは何も変えない", () => {
  const t = setup();
  t.env.Storage.readOnly = true;
  const r = t.L.add(t.s, { date: "2030-03-18", total: 72 }, NOW);
  assert.equal(r.code, "READ_ONLY");
  assert.equal(t.s.skinEntries.length, 0);
});

// ---------- 入力欄の文字 → 入力値 ----------

test("入力欄: 全角の数字・小数を受け、空は未入力。数字でない文字は断る", () => {
  const t = setup();
  const p = (values, extra = {}) => t.L.parseForm({ date: "2030-03-18", values, memo: "", ...extra });
  const r = p({ total: "７２", skinAge: " 34 ", shimi: "68.5", shiwa: "" });
  assert.equal(r.ok, true);
  assert.equal(r.input.total, 72);
  assert.equal(r.input.skinAge, 34);
  assert.equal(r.input.shimi, 68.5);
  assert.equal(r.input.shiwa, null);
  assert.equal(r.input.override, null);
  assert.equal(p({ total: "7a" }).code, "INVALID_VALUE");
  assert.equal(p({ total: "-5" }).code, "INVALID_VALUE");
  assert.equal(p({ total: "1e2" }).code, "INVALID_VALUE");
  assert.equal(p({ total: "72" }, { overrideDay: "abc" }).code, "INVALID_OVERRIDE_DAY");
  assert.deepEqual(clone(p({ total: "72" }, { overrideDay: "14", overridePhase: "ovulation" }).input.override), { cycleDay: 14, phase: "ovulation" });
  assert.deepEqual(clone(p({ total: "72" }, { overrideDay: "", overridePhase: "luteal-late" }).input.override), { cycleDay: null, phase: "luteal-late" });
});

// ---------- 一覧：検索・並べ替え・季節・色分け ----------

test("一覧: 検索（日付・メモ）、並べ替え4種。スコア順は未入力を末尾に置く（どちらの順でも）", () => {
  const t = setup();
  const add = (date, total, memo = "") => t.L.add(t.s, { date, total, skinAge: total === null ? 40 : null, memo }, NOW).entry;
  add("2030-03-10", 70, "朝");
  add("2030-03-12", null, "スコアなし");
  add("2030-03-11", 90, "夜に測定");
  add("2030-03-12", 50, "朝");
  const ids = (o) => Array.from(t.L.view(t.s, o).map((e) => e.id));
  assert.deepEqual(ids({ sort: "new" }), [4, 2, 3, 1], "新しい順：同じ日は後に入れた方が先");
  assert.deepEqual(ids({ sort: "old" }), [1, 3, 2, 4]);
  assert.deepEqual(ids({ sort: "high" }), [3, 1, 4, 2], "高い順：未入力は末尾");
  assert.deepEqual(ids({ sort: "low" }), [4, 1, 3, 2], "低い順：未入力は末尾");
  assert.deepEqual(ids({ query: "朝" }), [4, 1]);
  assert.deepEqual(ids({ query: "2030-03-12" }), [4, 2]);
  assert.deepEqual(ids({ query: "2030/03/11" }), [3], "スラッシュ区切りの日付でも探せる");
  assert.deepEqual(ids({ query: "  " }), [4, 2, 3, 1]);
  assert.deepEqual(ids({ query: "なし" }), [2]);
  assert.deepEqual(ids({ query: "存在しない" }), []);
  assert.deepEqual(ids({ sort: "unknown" }), [4, 2, 3, 1], "知らない並びは新しい順");
});

test("季節は月で判定（春3〜5・夏6〜8・秋9〜11・冬12〜2）。色分けは 70以上／50以上／未満", () => {
  const t = setup();
  const m = { 1: "winter", 2: "winter", 3: "spring", 5: "spring", 6: "summer", 8: "summer", 9: "autumn", 11: "autumn", 12: "winter" };
  for (const [mo, season] of Object.entries(m)) assert.equal(t.L.season(`2030-${String(mo).padStart(2, "0")}-15`), season, mo);
  assert.equal(t.L.season("x"), null);
  assert.equal(t.L.scoreTone(70), "high");
  assert.equal(t.L.scoreTone(69.9), "mid");
  assert.equal(t.L.scoreTone(50), "mid");
  assert.equal(t.L.scoreTone(49.9), "low");
  assert.equal(t.L.scoreTone(0), "low");
  assert.equal(t.L.scoreTone(null), "none");
});

// ---------- 周期の区分 ----------

test("区分（L=28 の実績）: 月経期 Day1〜6／卵胞期〜12／排卵期（目安）13〜15／黄体前期 16〜20／黄体後期 21〜28", () => {
  const t = withCycles(setup(), regular());
  const expect = {
    "2030-01-01": [1, "menstrual"],
    "2030-01-06": [6, "menstrual"],
    "2030-01-07": [7, "follicular"],
    "2030-01-12": [12, "follicular"],
    "2030-01-13": [13, "ovulation"],
    "2030-01-15": [15, "ovulation"],
    "2030-01-16": [16, "luteal-early"],
    "2030-01-20": [20, "luteal-early"],
    "2030-01-21": [21, "luteal-late"],
    "2030-01-28": [28, "luteal-late"],
    "2030-01-29": [1, "menstrual"], // 次の開始日は、次の周期の Day 1
  };
  for (const [date, [day, phase]] of Object.entries(expect)) {
    const a = phaseAt(t, date);
    assert.deepEqual([date, a.day, a.phase], [date, day, phase]);
  }
  assert.equal(phaseAt(t, "2030-01-10").lengthSource, "actual");
  assert.equal(phaseAt(t, "2030-01-10").length, 28);
});

test("現在の周期の L は、既存の推定（直近3回の中央値）を使う。予定日を過ぎたら不明", () => {
  const t = withCycles(setup(), regular());
  assert.equal(t.C.estimateCycleLength(t.s), 28);
  const a = phaseAt(t, "2030-04-20"); // 03-26 から Day 26
  assert.deepEqual([a.day, a.phase, a.lengthSource, a.length], [26, "luteal-late", "estimated", 28]);
  const last = t.L.auto(t.s, "2030-04-22", new Date(2030, 3, 22)); // Day 28（その日になってから）
  assert.equal(last.phase, "luteal-late");
  const over = t.L.auto(t.s, "2030-04-23", new Date(2030, 3, 23)); // Day 29 ＞ L
  assert.deepEqual([over.day, over.phase, over.reason], [29, "unknown", "overdue"]);
  // 中央値が変われば区分も変わる（式を複製していない）
  const long = withCycles(setup(), [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-02-01", "2030-02-06"), cycle(3, "2030-03-04", "2030-03-09"), cycle(4, "2030-04-04", "2030-04-09")]);
  assert.equal(long.C.estimateCycleLength(long.s), 31);
  assert.equal(long.L.auto(long.s, "2030-04-19", NOW).length, 31);
});

test("月経の記録が無い・記録より前の日は不明（Day も出さない）。完了した周期が3回に満たない現在の周期は不明", () => {
  const none = setup();
  assert.deepEqual(clone(phaseAt(none, "2030-03-18")), { day: null, phase: "unknown", reason: "beforeFirst", length: null, lengthSource: null });
  const t = withCycles(setup(), regular());
  assert.deepEqual([phaseAt(t, "2029-12-31").day, phaseAt(t, "2029-12-31").phase], [null, "unknown"]);
  const two = withCycles(setup(), [cycle(1, "2030-02-26", "2030-03-03"), cycle(2, "2030-03-26", "2030-03-31")]);
  const r = phaseAt(two, "2030-04-10");
  assert.deepEqual([r.day, r.phase, r.reason], [16, "unknown", "noEstimate"]);
  assert.equal(phaseAt(two, "2030-03-28").phase, "menstrual", "月経期は推定が無くても判定できる");
});

test("短い周期・長い周期: L が20未満か45超なら月経期以外は不明。20と45は範囲内", () => {
  const addDays = (iso, n) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + n)).toISOString().slice(0, 10);
  const mk = (days) => withCycles(setup(), [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, addDays("2030-01-01", days), null)]);
  const at = (t, day) => t.L.auto(t.s, new Date(Date.UTC(2030, 0, day)).toISOString().slice(0, 10), NOW);
  const short = mk(19);
  assert.equal(at(short, 3).phase, "menstrual");
  assert.deepEqual([at(short, 10).phase, at(short, 10).reason], ["unknown", "outOfRange"]);
  const long = mk(46);
  assert.deepEqual([at(long, 20).phase, at(long, 20).reason], ["unknown", "outOfRange"]);
  const min = mk(20); // L=20: 卵胞期 〜4、排卵期 5〜7（Day5・6 は月経期を優先）、黄体前期 8〜12、黄体後期 13〜20
  assert.deepEqual([1, 5, 6, 7, 8, 12, 13, 20].map((d) => at(min, d).phase), ["menstrual", "menstrual", "menstrual", "ovulation", "luteal-early", "luteal-early", "luteal-late", "luteal-late"]);
  const max = mk(45); // L=45: 卵胞期 〜29、排卵期 30〜32、黄体前期 33〜37、黄体後期 38〜45
  assert.deepEqual([7, 29, 30, 32, 33, 37, 38, 45].map((d) => at(max, d).phase), ["follicular", "follicular", "ovulation", "ovulation", "luteal-early", "luteal-early", "luteal-late", "luteal-late"]);
});

test("月経中で終了日が無い回は、開始日〜今日を月経期にする。次の開始があれば、その前日まで", () => {
  const t = withCycles(setup(), [cycle(1, "2030-04-14", null)]);
  const now = new Date(2030, 3, 20);
  for (const d of ["2030-04-14", "2030-04-17", "2030-04-20"]) assert.equal(t.L.auto(t.s, d, now).phase, "menstrual", d);
  // 終了日が無いまま次の開始がある（復元データなどの不整合）でも、次の開始日を食い込まない
  const odd = withCycles(setup(), [cycle(1, "2030-01-01", null), cycle(2, "2030-01-29", "2030-02-03"), cycle(3, "2030-02-26", "2030-03-03")]);
  const loc = odd.L.locate(odd.s, "2030-01-28", NOW);
  assert.equal(loc.menstrualDays, 28);
  assert.equal(odd.L.locate(odd.s, "2030-01-29", NOW).day, 1);
});

test("L−13 の1日は、肌の画面では排卵期（目安）、他の画面（月経の帯）では黄体期になる", () => {
  const t = withCycles(setup(), regular());
  const day14 = phaseAt(t, "2030-01-14"); // L-14
  const day15 = phaseAt(t, "2030-01-15"); // L-13
  assert.equal(day14.phase, "ovulation");
  assert.equal(day15.phase, "ovulation");
  const lastOvulation = phaseAt(t, "2030-01-15");
  assert.equal(lastOvulation.day, 15);
  const bands = t.C.bands(t.s, NOW).filter((b) => b.source === "derived" && b.from <= "2030-01-15" && "2030-01-15" <= b.to);
  assert.deepEqual(Array.from(bands.map((b) => b.phase)), ["luteal"], "2030-01-15（Day15=L−13）は、体重グラフの帯では黄体期");
  const day12 = t.C.bands(t.s, NOW).filter((b) => b.from <= "2030-01-12" && "2030-01-12" <= b.to);
  assert.deepEqual(Array.from(day12.map((b) => b.phase)), ["follicular"]);
  // 黄体期の帯は L−13 から（＝排卵期（目安）の最後の1日から）
  assert.equal(t.C.bands(t.s, NOW).find((b) => b.phase === "luteal" && b.source === "derived").from, "2030-01-15");
  assert.equal(phaseAt(t, "2030-01-13").phase, "ovulation");
  assert.equal(phaseAt(t, "2030-01-16").phase, "luteal-early");
});

test("手動上書き: 直した値を表示する。Day だけ直したときは、その日を含む周期の L で区分を出し直す", () => {
  const t = withCycles(setup(), regular());
  const r = (override, date = "2030-01-10") => t.L.resolve(t.s, { date, override }, NOW);
  const auto = r(null);
  assert.deepEqual([auto.day, auto.phase, auto.dayOverridden, auto.phaseOverridden], [10, "follicular", false, false]);
  // フェーズだけ直す：Day は自動のまま
  const p = r({ cycleDay: null, phase: "luteal-late" });
  assert.deepEqual([p.day, p.phase, p.phaseOverridden, p.dayOverridden], [10, "luteal-late", true, false]);
  // Day だけ直す：区分は直した Day で出し直す（L=28）
  const d = (n) => r({ cycleDay: n, phase: null });
  assert.deepEqual([3, 6, 7, 12, 13, 15, 16, 20, 21, 28].map((n) => d(n).phase), ["menstrual", "menstrual", "follicular", "follicular", "ovulation", "ovulation", "luteal-early", "luteal-early", "luteal-late", "luteal-late"]);
  assert.equal(d(14).day, 14);
  assert.equal(d(14).dayOverridden, true);
  assert.equal(d(29).phase, "unknown", "d が L より大きいときは不明");
  // Day とフェーズの両方：そのまま
  const both = r({ cycleDay: 40, phase: "follicular" });
  assert.deepEqual([both.day, both.phase], [40, "follicular"]);
  assert.equal(both.phaseLabel, "卵胞期");
});

test("手動上書き（Day だけ）: L が出せない・範囲外のときは不明。月経の日数以内なら月経期。月経中の回は今日までの日数", () => {
  const none = setup();
  assert.equal(none.L.resolve(none.s, { date: "2030-03-18", override: { cycleDay: 5, phase: null } }, NOW).phase, "unknown", "月経の記録が無い");
  const two = withCycles(setup(), [cycle(1, "2030-02-26", "2030-03-03"), cycle(2, "2030-03-26", "2030-03-31")]); // 現在の周期は推定できない
  const r2 = (n, date = "2030-04-10") => two.L.resolve(two.s, { date, override: { cycleDay: n, phase: null } }, NOW).phase;
  assert.equal(r2(6), "menstrual", "終了日−開始日+1＝6日以内は月経期");
  assert.equal(r2(7), "unknown", "L が出せない");
  const open = withCycles(setup(), [cycle(1, "2030-04-16", null)]);
  const r3 = (n) => open.L.resolve(open.s, { date: "2030-04-18", override: { cycleDay: n, phase: null } }, NOW).phase;
  assert.equal(r3(5), "menstrual", "開始日〜今日（04-16〜04-20）＝5日");
  assert.equal(r3(6), "unknown");
  const short = withCycles(setup(), [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-01-19", null)]); // L=18
  assert.equal(short.L.resolve(short.s, { date: "2030-01-10", override: { cycleDay: 10, phase: null } }, NOW).phase, "unknown");
  assert.equal(short.L.resolve(short.s, { date: "2030-01-10", override: { cycleDay: 6, phase: null } }, NOW).phase, "menstrual");
});

test("手動上書き: 保存した記録の override.phase はそのまま表示する。自動に戻す（override=null）と自動の値に戻る", () => {
  const t = withCycles(setup(), regular());
  const e = t.L.add(t.s, { date: "2030-01-10", total: 70, override: { cycleDay: 14, phase: "luteal-late" } }, NOW).entry;
  let v = t.L.resolve(t.s, t.s.skinEntries[0], NOW);
  assert.deepEqual([v.day, v.phase], [14, "luteal-late"]);
  t.L.edit(t.s, t.env.get("RecordLogic").sourceOf(e), { override: null }, new Date(2030, 3, 21));
  v = t.L.resolve(t.s, t.s.skinEntries[0], NOW);
  assert.deepEqual([v.day, v.phase, v.dayOverridden, v.phaseOverridden], [10, "follicular", false, false]);
});

test("周期の状況（入力画面の展開内）: 長さ・排卵期の目安・黄体期の目安・次回予定", () => {
  const t = withCycles(setup(), regular());
  const cur = t.L.cycleContext(t.s, "2030-04-10", NOW);
  assert.deepEqual(clone(cur), { length: 28, lengthSource: "estimated", inRange: true, ovulationFrom: 13, ovulationTo: 15, lutealDays: 14, nextDate: "2030-04-23" });
  const past = t.L.cycleContext(t.s, "2030-01-10", NOW);
  assert.deepEqual([past.lengthSource, past.length, past.nextDate], ["actual", 28, "2030-01-29"]);
  assert.equal(t.L.cycleContext(t.s, "2029-12-01", NOW), null);
  const two = withCycles(setup(), [cycle(1, "2030-02-26", "2030-03-03"), cycle(2, "2030-03-26", "2030-03-31")]);
  const none = two.L.cycleContext(two.s, "2030-04-10", NOW);
  assert.deepEqual([none.length, none.nextDate, none.ovulationFrom], [null, null, null]);
});

test("区分の計算は state を変えない（保存しない・毎回計算する）", () => {
  const t = withCycles(setup(), regular());
  t.L.add(t.s, { date: "2030-01-10", total: 70 }, NOW);
  const before = JSON.stringify(t.s);
  for (const d of ["2030-01-10", "2030-04-20", "2029-01-01"]) {
    t.L.auto(t.s, d, NOW);
    t.L.resolve(t.s, t.s.skinEntries[0], NOW);
    t.L.cycleContext(t.s, d, NOW);
  }
  assert.equal(JSON.stringify(t.s), before);
  // 月経の記録を直すと、次の表示に反映される
  t.s.cycleEntries[0].endDate = "2030-01-03";
  assert.equal(t.L.resolve(t.s, t.s.skinEntries[0], NOW).phase, "follicular");
  t.s.cycleEntries[0].startDate = "2030-01-05"; // Day 6 → 周期の長さも 24 に
  assert.equal(t.L.auto(t.s, "2030-01-10", NOW).length, 24);
});
