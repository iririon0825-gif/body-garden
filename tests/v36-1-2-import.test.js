// v36.1.2: 旧「素肌美チェック記録」の CSV 取り込み。データはすべて匿名のダミー（実データは入れない）。

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadEnv, sampleState, clone } = require("./helpers");

const NOW = new Date(2026, 11, 21, 12, 0, 0);
const HEADER = "日付,本数(A),周期Day,フェーズ,メモ";
const csv = (...lines) => "\ufeff" + [HEADER, ...lines].join("\r\n");
const DUMMY = csv("2025-01-05,2,,unknown,", "2025-01-20,3,5,menstrual,", '2025-03-02,4,27,luteal-late,"一行目\n二行目, ""引用"""');

function setup(entries = []) {
  const env = loadEnv();
  const state = sampleState(env);
  state.placentaEntries = entries;
  return { env, state, L: env.get("PlacentaLogic") };
}
const appEntry = (id, date, ampoules = 2) => ({ id, date, time: null, productName: "ダミー剤", ampoules, memo: "", source: "app", externalKey: null, createdAt: `2026-12-21T0${id}:00:00.000Z`, updatedAt: `2026-12-21T0${id}:00:00.000Z` });
const pick = (list, ...statuses) => list.filter((c) => statuses.includes(c.status)).map((c) => ({ key: c.row.externalKey, status: c.status }));
function run(L, state, text, { productName = "ダミー剤", statuses = ["new"], now = NOW } = {}) {
  const { rows } = L.parseCsv(text);
  return L.importCsvRows(state, rows, { productName, selected: pick(L.classify(state, rows, now), ...statuses) }, now);
}

test("CSV: BOM・CRLF・引用符の中の改行とカンマを読み、月の集計は記録の無い月を0で並べる", () => {
  const { L } = setup();
  const r = L.parseCsv(DUMMY);
  assert.equal(r.ok, true);
  assert.equal(r.rows.length, 3);
  assert.equal(r.rows[2].memo, '一行目\n二行目, "引用"');
  const s = clone(L.csvSummary(r.rows));
  assert.deepEqual([s.count, s.ampoules, s.from, s.to, s.cycleKnown], [3, 9, "2025-01-05", "2025-03-02", 2]);
  assert.deepEqual(s.months, [{ month: "2025-01", count: 2, ampoules: 5 }, { month: "2025-02", count: 0, ampoules: 0 }, { month: "2025-03", count: 1, ampoules: 4 }]);
});

test("CSV: 月の集計は年をまたいでも順に並ぶ", () => {
  const { L } = setup();
  const s = L.csvSummary(L.parseCsv(csv("2025-11-05,2,,unknown,", "2026-02-01,3,,unknown,")).rows);
  assert.deepEqual(clone(s.months.map((m) => [m.month, m.count])), [["2025-11", 1], ["2025-12", 0], ["2026-01", 0], ["2026-02", 1]]);
});

test("CSV: 形式違い・途中で切れたもの・空は全体を断る", () => {
  const { L } = setup();
  for (const text of ["", "a,b\n1,2", HEADER, csv("2025-01-05,2"), csv('2025-01-05,2,,unknown,"閉じていない'), csv('2025-01-05,2,,unknown,"x"y'), "日付,本数,周期Day,フェーズ,メモ\n2025-01-05,2,,unknown,"]) {
    assert.equal(L.parseCsv(text).ok, false, JSON.stringify(text));
  }
});

test("取り込み: 薬剤名は本人の指定、時刻は空、日付は直さず、周期は参考値として持ち、月経の記録と他の項目は変えない", () => {
  const { env, state, L } = setup([appEntry(1, "2026-12-21")]);
  const before = clone(state);
  const r = run(L, state, DUMMY);
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(clone([r.before, r.after, r.added, r.matched]), [{ count: 1, ampoules: 2 }, { count: 4, ampoules: 11 }, 3, true]);
  const added = clone(state.placentaEntries.slice(1));
  assert.deepEqual(added.map((e) => [e.date, e.time, e.productName, e.ampoules, e.source]), [["2025-01-05", null, "ダミー剤", 2, "import"], ["2025-01-20", null, "ダミー剤", 3, "import"], ["2025-03-02", null, "ダミー剤", 4, "import"]]);
  assert.deepEqual(added.map((e) => e.legacyCycle), [{ day: null, phase: "unknown" }, { day: 5, phase: "menstrual" }, { day: 27, phase: "luteal-late" }]);
  assert.equal(added[2].memo, '一行目\n二行目, "引用"');
  assert.deepEqual(clone(state.placentaEntries[0]), before.placentaEntries[0]);
  for (const k of Object.keys(before)) if (k !== "placentaEntries") assert.deepEqual(clone(state[k]), before[k], k);
  assert.equal(JSON.parse(env.ls.getItem(env.STORAGE_KEY)).placentaEntries.length, 4);
});

test("薬剤名が無い取り込みは、自動で「ラエンネック」にせず断る", () => {
  const { state, L } = setup();
  for (const productName of [undefined, "", "  "]) {
    const { rows } = L.parseCsv(DUMMY);
    const r = L.importCsvRows(state, rows, { productName, selected: pick(L.classify(state, rows, NOW), "new") }, NOW);
    assert.equal(r.ok, false);
  }
  assert.equal(state.placentaEntries.length, 0);
});

test("再取り込み: 2回目は0件。ファイルと貼り付けで改行の形が違っても同じ記録とわかる。直した記録は上書きしない", () => {
  const { state, L } = setup();
  run(L, state, DUMMY);
  const pasted = DUMMY.replace(/\r\n/g, "\n");
  assert.deepEqual([...new Set(clone(L.classify(state, L.parseCsv(pasted).rows, NOW)).map((c) => c.status))], ["imported"]);
  state.placentaEntries[0] = { ...state.placentaEntries[0], date: "2025-01-06", updatedAt: "2026-12-21T09:00:00.000Z" };
  assert.equal(run(L, state, DUMMY).code, "STALE_PREVIEW");
  assert.equal(state.placentaEntries.length, 3);
  assert.equal(state.placentaEntries[0].date, "2025-01-06");
});

test("同じ日の記録がある行は、選んだものだけ追加する（時刻・薬剤名・本数が同じでも、選べば入る）", () => {
  const existing = () => [appEntry(1, "2025-01-05", 2)];
  let { state, L } = setup(existing());
  assert.equal(run(L, state, DUMMY).added, 2);
  ({ state, L } = setup(existing()));
  const r = run(L, state, DUMMY, { statuses: ["new", "sameDay"] });
  assert.deepEqual([r.added, r.matched], [3, true]);
});

test("同じ内容の行が複数あれば、その数だけ入る", () => {
  const { state, L } = setup();
  const text = csv("2025-01-05,2,,unknown,", "2025-01-05,2,,unknown,");
  assert.equal(run(L, state, text).added, 2);
  assert.equal(run(L, state, text, { statuses: ["new", "sameDay"] }).ok, false);
});

test("取り込めない行は理由を出して外し、ほかの行は入る（本数0・実在しない日付・未来日・長いメモ・禁止文字・周期の形）", () => {
  const { state, L } = setup();
  const text = csv("2025-02-30,2,,unknown,", "2025-01-01,0,,unknown,", "2027-01-01,2,,unknown,", "2025-01-02,2,,unknown," + "あ".repeat(501), "2025-01-03,2,,unknown,a\u200bb", "2025-01-04,2,x,unknown,", "2025-01-05,100,,unknown,", "2025/01/06,2,,unknown,", "2025-01-07,2,,unknown,");
  const list = L.classify(state, L.parseCsv(text).rows, NOW);
  assert.equal(list.filter((c) => c.status === "invalid").length, 8);
  assert.ok(list.filter((c) => c.status === "invalid").every((c) => c.problem));
  assert.equal(run(L, state, text).added, 1);
});

test("保存に失敗したら、何も増えない", () => {
  const { env, state, L } = setup([appEntry(1, "2026-12-01")]);
  const before = clone(state.placentaEntries);
  env.ls.failAllSet = true;
  const r = run(L, state, DUMMY);
  assert.equal(r.code, "SAVE_FAILED");
  assert.deepEqual(clone(state.placentaEntries), before);
});

test("取り消し: その取り込みの直していない記録だけを消し、アプリの記録と直した記録は残る", () => {
  const { state, L } = setup([appEntry(1, "2026-12-01")]);
  run(L, state, DUMMY);
  const createdAt = NOW.toISOString();
  assert.deepEqual(clone(L.importBatches(state)), [{ createdAt, count: 3, ampoules: 9, removable: 3 }]);
  state.placentaEntries[2] = { ...state.placentaEntries[2], memo: "直した", updatedAt: "2026-12-21T10:00:00.000Z" };
  assert.equal(L.removeImportBatch(state, createdAt, 3).ok, false, "確認のあとで変わったら消さない");
  assert.equal(L.removeImportBatch(state, createdAt, 2).removed, 2);
  assert.deepEqual(clone(state.placentaEntries.map((e) => e.date)), ["2026-12-01", "2025-01-20"]);
});

test("バックアップ: 取り込んだ記録（周期の参考値・改行）は書き出しの検証を通り、壊れた参考値は断る", () => {
  const { env, state, L } = setup();
  run(L, state, DUMMY);
  const errorsOf = (s) => env.Backup.validateState(clone(s)).errors.filter((e) => e.includes("placenta"));
  assert.deepEqual(clone(errorsOf(state)), []);
  const broken = clone(state);
  broken.placentaEntries[0].legacyCycle = { day: "5", phase: "x" };
  assert.equal(errorsOf(broken).length, 1);
});
