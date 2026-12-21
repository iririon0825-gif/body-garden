// v36.0 S3〜S5: 排便・「なし」の宣言・プラセンタのロジック。すべてダミー。
// 設計：body-garden-docs/v36.0-design-draft.md

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadEnv, sampleState, clone } = require("./helpers");
const { setupClient, readable, loadAppsScript } = require("./sheets-helpers");

const D = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min);
const NOW = D(2026, 10, 10);

function setup() {
  const env = loadEnv();
  const s = sampleState(env);
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  const L = { R: env.get("RecordLogic"), B: env.get("BowelLogic"), M: env.get("DayMarkLogic"), P: env.get("PlacentaLogic") };
  return { env, s, ...L, stored: () => JSON.parse(env.ls.getItem(env.STORAGE_KEY)) };
}
const bowel = (o = {}) => ({ date: "2026-10-10", time: "07:30", kind: "normal", ...o });
const placenta = (o = {}) => ({ date: "2026-10-10", ampoules: 2, ...o });
const others = (state) => {
  const o = clone(state);
  for (const k of ["bowelEntries", "dayMarks", "placentaEntries"]) delete o[k];
  return o;
};

// ---------- 排便 ----------

test("排便: 同じ日に何件でも記録でき、残便感（未入力は null）とメモを持つ。保存される", () => {
  const { env, s, B, stored } = setup();
  const before = others(s);
  assert.equal(B.add(s, bowel(), NOW).ok, true);
  assert.equal(B.add(s, bowel({ time: "", kind: "hard", residual: true, memo: "一\r\n二\t三" }), NOW).ok, true);
  assert.equal(B.add(s, bowel({ time: "07:30", kind: "diarrhea", residual: false }), NOW).ok, true);
  const list = stored().bowelEntries;
  assert.deepEqual(list.map((e) => [e.id, e.time, e.kind, e.residual, e.memo]), [
    [1, "07:30", "normal", null, ""],
    [2, null, "hard", true, "一\n二 三"],
    [3, "07:30", "diarrhea", false, ""],
  ]);
  assert.deepEqual(clone(B.entriesForDate(s, "2026-10-10").map((e) => e.id)), [2, 1, 3]);
  assert.deepEqual(others(stored()), before, "ほかの記録は変えない");
  assert.equal(env.Backup.selfCheck(env.Backup.serialize(s)).ok, true, "書き出した内容は復元できる");
});

test("排便: 不正な入力は保存しない", () => {
  const { s, B, stored } = setup();
  const raw = JSON.stringify(stored());
  for (const [patch, code] of [
    [{ kind: undefined }, "KIND_REQUIRED"],
    [{ kind: "soft" }, "KIND_REQUIRED"],
    [{ date: "2026-10-11" }, "FUTURE_DATE"],
    [{ date: "2026-02-30" }, "INVALID_DATE"],
    [{ time: "7:30" }, "INVALID_TIME"],
    [{ residual: "yes" }, "INVALID_RESIDUAL"],
    [{ memo: "a".repeat(501) }, "INVALID_MEMO"],
  ]) {
    assert.equal(B.add(s, bowel(patch), NOW).code, code, JSON.stringify(patch));
  }
  assert.equal(JSON.stringify(stored()), raw);
  assert.equal(s.bowelEntries.length, 0);
});

test("排便: 修正は変えた項目だけ。知らない項目を残し、取り消しは id と createdAt で照合する", () => {
  const { s, B, R, stored } = setup();
  const first = B.add(s, bowel({ memo: "a" }), NOW).entry;
  first.extra = "後の版の項目";
  const source = R.sourceOf(first);
  const r = B.edit(s, source, { kind: "hard", residual: true }, D(2026, 10, 10, 13));
  assert.equal(r.ok, true);
  assert.equal(r.entry.extra, "後の版の項目");
  assert.equal(r.entry.memo, "a");
  assert.equal(r.entry.createdAt, source.createdAt);
  assert.notEqual(r.entry.updatedAt, source.updatedAt);
  assert.equal(B.edit(s, source, { kind: "normal" }, NOW).code, "STALE_SOURCE");
  assert.equal(B.remove(s, source).code, "STALE_SOURCE");
  const same = B.edit(s, R.sourceOf(r.entry), { kind: "hard" }, D(2026, 10, 10, 14));
  assert.equal(same.unchanged, true);
  assert.equal(same.entry.updatedAt, r.entry.updatedAt);
  assert.equal(B.remove(s, R.sourceOf(r.entry)).ok, true);
  assert.deepEqual(stored().bowelEntries, []);
  // id が再利用されても、古い下書きは別の記録に当たらない
  B.add(s, bowel(), D(2026, 10, 10, 15));
  assert.equal(s.bowelEntries[0].id, 1);
  assert.equal(B.remove(s, source).code, "NOT_FOUND");
});

test("排便: 未入力・排便なし・あり を区別し、実績があれば宣言より優先する", () => {
  const { s, B, M, R, stored } = setup();
  assert.equal(B.status(s, "2026-10-10"), "unrecorded");
  assert.equal(M.declare(s, "noBowel", NOW).ok, true);
  assert.equal(B.status(s, "2026-10-10"), "none");
  assert.equal(M.declare(s, "noBowel", NOW).unchanged, true, "二度押しで増やさない");
  assert.equal(stored().dayMarks.length, 1);
  const added = B.add(s, bowel(), NOW).entry;
  assert.equal(B.status(s, "2026-10-10"), "present");
  assert.equal(stored().dayMarks.length, 1, "宣言は消さない");
  assert.equal(M.withdraw(s, stored().dayMarks[0]).code, "HAS_RECORD");
  assert.equal(M.declare(s, "noBowel", NOW).code, "HAS_RECORD");
  B.remove(s, R.sourceOf(added));
  assert.equal(B.status(s, "2026-10-10"), "none", "実績をすべて取り消すと、宣言が再び有効");
  assert.equal(M.withdraw(s, stored().dayMarks[0]).ok, true);
  assert.equal(B.status(s, "2026-10-10"), "unrecorded");
});

test("排便: 前回からの日数は記録だけで数える（宣言・体調の下痢や便秘は関係しない）", () => {
  const { s, B, M } = setup();
  s.conditionEntries[0].symptoms = ["diarrhea", "constipation"];
  s.conditionEntries[0].date = "2026-10-10";
  assert.equal(B.sinceLast(s, NOW), null);
  assert.equal(B.status(s, "2026-10-10"), "unrecorded");
  B.add(s, bowel({ date: "2026-09-28" }), NOW);
  B.add(s, bowel({ date: "2026-10-07" }), NOW);
  M.declare(s, "noBowel", NOW);
  assert.deepEqual(clone(B.sinceLast(s, NOW)), { date: "2026-10-07", days: 3 });
  assert.deepEqual(clone(B.sinceLast(s, D(2026, 10, 7, 0, 1))), { date: "2026-10-07", days: 0 });
  assert.equal(B.sinceLast(s, D(2026, 9, 1)), null, "今日より後の記録は数えない");
});

// ---------- 補給なし ----------

test("Protein: 未記録・補給なし・記録ありを区別する。食事は補給に数えない", () => {
  const { env, s, M } = setup();
  const today = "2026-10-10";
  const entry = (o) => ({ ...clone(s.proteinEntries[0]), id: 50, date: today, ...o });
  assert.equal(M.supplementStatus(s, today), "unrecorded");
  env.Storage.upsertProteinEntry(s, entry({ id: 40, sourceType: "meal" }));
  assert.equal(M.supplementStatus(s, today), "unrecorded");
  assert.equal(M.declare(s, "noProteinSupplement", NOW).ok, true);
  assert.equal(M.supplementStatus(s, today), "none");
  for (const sourceType of ["whey", "food"]) {
    env.Storage.upsertProteinEntry(s, entry({ sourceType }));
    assert.equal(M.supplementStatus(s, today), "recorded");
    assert.equal(M.withdraw(s, s.dayMarks[0]).code, "HAS_RECORD");
    env.Storage.deleteProteinEntry(s, 50);
    assert.equal(M.supplementStatus(s, today), "none", "補給を取り消すと、宣言が再び有効");
  }
});

test("Protein: 宣言は補給の記録・合計・75g の目標を変えない。当日だけ宣言できる", () => {
  const { env, s, M, stored } = setup();
  const entries = JSON.stringify(s.proteinEntries);
  const total = env.get("Calc").proteinTotalForDate("2026-10-01", s.proteinEntries);
  M.declare(s, "noProteinSupplement", NOW);
  assert.equal(JSON.stringify(stored().proteinEntries), entries);
  assert.equal(env.get("Calc").proteinTotalForDate("2026-10-01", stored().proteinEntries), total);
  assert.equal(env.get("Calc").proteinTotalForDate("2026-10-10", stored().proteinEntries), 0);
  assert.equal(stored().profile.proteinTarget, 75);
  assert.equal(stored().dayMarks[0].date, "2026-10-10", "日付は押した時点の当日");
  assert.equal(M.declare(s, "noLunch", NOW).code, "INVALID_TYPE");
});

// ---------- プラセンタ ----------

test("プラセンタ: 本数は前回の値が初期選択。履歴が無ければ指定が必要", () => {
  const { s, P } = setup();
  assert.deepEqual(clone(P.defaults(s)), { productName: "ラエンネック", ampoules: null });
  assert.equal(P.add(s, placenta({ ampoules: null }), NOW).code, "AMPOULES_REQUIRED");
  P.add(s, placenta({ date: "2026-10-05", ampoules: 3, productName: "別の製剤" }), NOW);
  P.add(s, placenta({ date: "2026-10-01", ampoules: 1 }), NOW);
  assert.deepEqual(clone(P.defaults(s)), { productName: "ラエンネック", ampoules: 3 });
  for (const bad of [0, 1.5, 100, "2"]) assert.equal(P.add(s, placenta({ ampoules: bad }), NOW).code, "AMPOULES_REQUIRED", String(bad));
  assert.equal(P.add(s, placenta({ productName: "  " }), NOW).code, "INVALID_NAME");
  assert.equal(P.add(s, placenta({ date: "2026-10-11" }), NOW).code, "FUTURE_DATE");
});

test("プラセンタ: 同じ内容は二重に登録せず、確認した場合だけ残す。修正・取り消し", () => {
  const { env, s, P, R, stored } = setup();
  const a = P.add(s, placenta({ time: "10:00", memo: "院内" }), NOW).entry;
  assert.deepEqual([a.productName, a.source, a.externalKey], ["ラエンネック", "app", null]);
  assert.equal(P.add(s, placenta({ time: "10:00" }), NOW).code, "DUPLICATE");
  assert.equal(P.add(s, placenta({ time: "18:00" }), NOW).ok, true);
  assert.equal(P.add(s, placenta({ time: "10:00", allowDuplicate: true }), NOW).ok, true);
  assert.equal(stored().placentaEntries.length, 3);
  const r = P.edit(s, R.sourceOf(a), { ampoules: 4, source: "import", externalKey: "x" }, D(2026, 10, 10, 13));
  assert.deepEqual([r.entry.ampoules, r.entry.source, r.entry.externalKey, r.entry.memo], [4, "app", null, "院内"]);
  assert.equal(P.remove(s, R.sourceOf(a)).code, "STALE_SOURCE");
  assert.equal(P.remove(s, R.sourceOf(r.entry)).ok, true);
  assert.equal(stored().placentaEntries.length, 2);
  assert.equal(env.Backup.selfCheck(env.Backup.serialize(s)).ok, true);
});

test("プラセンタ: 修正でも、確認なしに同じ内容の記録を作らない", () => {
  const { s, P, R, stored } = setup();
  P.add(s, placenta({ time: "10:00" }), NOW);
  const b = P.add(s, placenta({ date: "2026-10-09", time: "10:00" }), NOW).entry;
  assert.equal(P.edit(s, R.sourceOf(b), { date: "2026-10-10" }, D(2026, 10, 10, 13)).code, "DUPLICATE");
  assert.equal(stored().placentaEntries[1].date, "2026-10-09");
  const kept = P.edit(s, R.sourceOf(b), { date: "2026-10-10", allowDuplicate: true }, D(2026, 10, 10, 13));
  assert.equal(kept.ok, true);
  assert.equal("allowDuplicate" in kept.entry, false);
  assert.equal(P.edit(s, R.sourceOf(kept.entry), { memo: "あとから" }, D(2026, 10, 10, 14)).ok, true, "重複を残した記録も、ほかの項目は直せる");
});

test("入力できる最大の長さの記録は、書き出しても復元できる", () => {
  const { env, s, B, P } = setup();
  assert.equal(P.add(s, placenta({ productName: "🌿".repeat(251) }), NOW).code, "INVALID_NAME");
  assert.equal(P.add(s, placenta({ productName: "🌿".repeat(250), memo: "🌿".repeat(500) }), NOW).ok, true);
  assert.equal(B.add(s, bowel({ memo: "🌿".repeat(500) }), NOW).ok, true);
  const parsed = env.Backup.parse(env.Backup.serialize(s), null);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(clone(parsed.state), clone(s));
});

test("プラセンタ: マンジャロの記録・在庫・用量には触れない", () => {
  const { env, s, P, R } = setup();
  const before = others(s);
  const stock = JSON.stringify(env.get("StockLogic").summary(s));
  const a = P.add(s, placenta(), NOW).entry;
  P.edit(s, R.sourceOf(a), { ampoules: 5 }, D(2026, 10, 10, 13));
  P.importEntries(s, [{ date: "2026-09-01", ampoules: 2, externalKey: "k1" }], NOW);
  P.remove(s, R.sourceOf(s.placentaEntries[0]));
  assert.deepEqual(others(s), before);
  assert.equal(JSON.stringify(env.get("StockLogic").summary(s)), stock);
  assert.ok(s.placentaEntries.every((e) => !("dose" in e)));
});

test("プラセンタの取り込み: 何度取り込んでも増えない。1件でも不正なら何も追加しない。二重の疑いは飛ばして知らせる", () => {
  const { s, P, stored } = setup();
  const rows = [
    { date: "2026-09-01", ampoules: 2, externalKey: "skinlog:1" },
    { date: "2026-09-08", ampoules: 3, externalKey: "skinlog:2" },
  ];
  assert.equal(P.importEntries(s, rows, NOW).added, 2);
  const again = P.importEntries(s, rows, NOW);
  assert.deepEqual([again.added, again.skipped.length, again.unchanged], [0, 2, true]);
  assert.deepEqual(stored().placentaEntries.map((e) => [e.id, e.source]), [[1, "import"], [2, "import"]]);

  const bad = P.importEntries(s, [{ date: "2026-09-15", ampoules: 2, externalKey: "skinlog:3" }, { date: "2026-09-16", ampoules: 0, externalKey: "skinlog:4" }, { date: "2026-09-17", ampoules: 1 }], NOW);
  assert.equal(bad.code, "INVALID_ROWS");
  assert.deepEqual(clone(bad.errors.map((e) => e.index)), [1, 2]);
  assert.equal(stored().placentaEntries.length, 2);
  assert.equal(P.importEntries(s, [rows[0], rows[0]], NOW).code, "INVALID_ROWS");

  P.add(s, placenta({ date: "2026-09-22" }), NOW);
  const manual = [{ date: "2026-09-22", ampoules: 2, externalKey: "skinlog:5" }];
  assert.deepEqual(clone(P.importEntries(s, manual, NOW).possibleDuplicates), [0]);
  assert.equal(stored().placentaEntries.length, 3);
  assert.equal(P.importEntries(s, manual, NOW, { includePossibleDuplicates: true }).added, 1);
});

// ---------- 共通 ----------

// どの操作も、失敗したら画面上のデータと保存データを操作前のままにする
function operations(t) {
  const { s, B, M, P, R } = t;
  const b = B.add(s, bowel({ date: "2026-10-05" }), NOW).entry;
  const p = P.add(s, placenta({ date: "2026-10-05" }), NOW).entry;
  M.declare(s, "noBowel", NOW);
  return [
    ["排便の追加", () => B.add(s, bowel(), NOW)],
    ["排便の修正", () => B.edit(s, R.sourceOf(b), { kind: "hard" }, D(2026, 10, 10, 13))],
    ["排便の取り消し", () => B.remove(s, R.sourceOf(b))],
    ["宣言", () => M.declare(s, "noProteinSupplement", NOW)],
    ["宣言の取り消し", () => M.withdraw(s, s.dayMarks[0])],
    ["プラセンタの追加", () => P.add(s, placenta(), NOW)],
    ["プラセンタの修正", () => P.edit(s, R.sourceOf(p), { ampoules: 3 }, D(2026, 10, 10, 13))],
    ["プラセンタの取り消し", () => P.remove(s, R.sourceOf(p))],
    ["取り込み", () => P.importEntries(s, [{ date: "2026-09-01", ampoules: 2, externalKey: "k" }], NOW)],
  ];
}

test("保存に失敗したら、どの操作も元に戻る", () => {
  const t = setup();
  const ops = operations(t);
  const before = clone(t.s);
  const raw = t.env.ls.getItem(t.env.STORAGE_KEY);
  t.env.ls.failSetKeys.add(t.env.STORAGE_KEY);
  for (const [name, op] of ops) {
    assert.equal(op().code, "SAVE_FAILED", name);
    assert.deepEqual(clone(t.s), before, name);
    assert.equal(t.env.ls.getItem(t.env.STORAGE_KEY), raw, name);
  }
});

test("読み取り専用のときは、どの操作も何も変えない", () => {
  const t = setup();
  const ops = operations(t);
  const before = clone(t.s);
  t.env.Storage.readOnly = true;
  t.env.ls.setCalls.length = 0;
  for (const [name, op] of ops) {
    assert.equal(op().code, "READ_ONLY", name);
    assert.deepEqual(clone(t.s), before, name);
  }
  assert.deepEqual(t.env.ls.setCalls, []);
});

test("別の新しい版が保存されていた場合も、上書きせず元に戻る", () => {
  const t = setup();
  const newer = JSON.stringify({ schemaVersion: 10 });
  t.env.ls.map.set(t.env.STORAGE_KEY, newer);
  assert.equal(t.B.add(t.s, bowel(), NOW).code, "SAVE_FAILED");
  assert.equal(t.s.bowelEntries.length, 0);
  assert.equal(t.env.ls.getItem(t.env.STORAGE_KEY), newer);
});

test("ロジックで作った3種の記録は、同期 → 読み戻し → 復元で一致する（取り消しも反映される）", async () => {
  const gs = loadAppsScript();
  const c = setupClient();
  c.net.impl = async (_u, o) => readable(gs.post(o.body));
  const env = c.env;
  const s = sampleState(env);
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  env.Storage.onSaved = () => c.S._onSaved();
  const get = (n) => env.get(n);
  const [B, M, P, R] = ["BowelLogic", "DayMarkLogic", "PlacentaLogic", "RecordLogic"].map(get);
  const flush = async () => {
    c.clock.t += 60000;
    await c.S._stamping;
    return c.S.flush();
  };
  const b = B.add(s, bowel(), NOW).entry;
  B.add(s, bowel({ kind: "hard" }), NOW);
  M.declare(s, "noProteinSupplement", NOW);
  P.add(s, placenta(), NOW);
  assert.equal((await flush()).confirmed, true);
  B.remove(s, R.sourceOf(b));
  assert.equal((await flush()).confirmed, true);
  const sheet = c.S.reconstruct(gs.snapshot.dataRows().map((r) => ({ key: r[0], chunk_index: Number(r[1]), chunk_count: Number(r[2]), json_chunk: r[3] }))).state;
  assert.deepEqual(clone(sheet), clone(s));
  const parsed = env.Backup.parse(env.Backup.serialize(sheet), null);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(clone(parsed.state), clone(s));
});
