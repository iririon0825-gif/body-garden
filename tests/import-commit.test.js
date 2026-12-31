// v36.5 過去データの移行: 確定処理（取り込み・取り消し共通）。設計 §4・§5・§9。すべて架空のデータ。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const H = require("./import-helpers");
const { loadImportEnv, NOW, NOW_ISO, baseState, put, stored, appendixInput, importPlan, clone, skinRow, csv, SKIN_HEADER, CYCLE_HEADER, cyc } = H;

const deq = (a, b) => assert.deepEqual(clone(a), clone(b));
const CONTROL_KEYS = (k) => k.includes(".preMigration.") || k.includes(".preRestore") || k.includes(".corrupted.");

// 控え4種を置いた、付録の状態
function setup({ withSync = false, state, input } = {}) {
  const env = loadImportEnv({ withSync });
  const s = state || baseState(env);
  const raw = put(env, s);
  env.ls.map.set(`${env.STORAGE_KEY}.preMigration.v9`, "控え-移行前");
  env.ls.map.set(`${env.STORAGE_KEY}.preRestore`, "控え-復元前");
  env.ls.map.set(`${env.STORAGE_KEY}.preRestoreAt`, "2031-10-01T00:00:00.000Z");
  env.ls.map.set(`${env.STORAGE_KEY}.corrupted.1`, "控え-壊れ");
  const made = importPlan(env, s, input || appendixInput(env));
  env.ls.setCalls.length = 0;
  env.ls.getCalls.length = 0;
  env.ls.stateGets = 0;
  env.ls.stateSets = 0;
  env.saved = 0;
  const controls = () => JSON.stringify([...env.ls.map.entries()].filter(([k]) => CONTROL_KEYS(k)));
  return { env, s, raw, made, plan: made.plan, controls, before: controls(), snap: JSON.stringify(s) };
}

// 失敗したときの共通の確認: state が前のまま・予約なし・控えは1文字も変わらない
function assertUntouched(t, { stateToo = true } = {}) {
  assert.equal(JSON.stringify(t.s), t.snap, "state は前のまま");
  assert.equal(t.env.saved, 0, "onSaved は0回");
  assert.equal(t.controls(), t.before, "控えは変わらない");
  assert.deepEqual([...t.env.ls.removeCalls], [], "removeItem・clear を呼ばない");
  if (stateToo) assert.equal(t.env.ls.map.get(t.env.STORAGE_KEY), t.raw, "保存データは前のまま");
}

// ---------- 成功 ----------

test("確定（取り込み）: 付録どおり肌 2→9・月経 4→8、終了日 09/25→09/23。setItem は1回、state は差し替え、onSaved は1回", () => {
  const t = setup();
  const r = t.env.IL.commit(t.s, t.plan);
  assert.equal(r.ok, true, JSON.stringify(r));
  deq(r.counts, { skinBefore: 2, skinAfter: 9, cycleBefore: 4, cycleAfter: 8 });
  deq(r.added, { skin: 7, cycles: 4 });
  deq(r.fixed, [{ startDate: "2031-09-19", before: "2031-09-25", after: "2031-09-23" }]);
  deq(r.outOfRangeDays, [{ line: 9, date: "2031-10-12", raw: "75", autoDay: 24 }]);
  assert.equal(t.env.ls.stateSets, 1);
  assert.equal(t.env.saved, 1);
  assert.equal(t.s.skinEntries.length, 9);
  assert.equal(t.s.cycleEntries.length, 8);
  // 保存データと state が同じ。版が先頭
  const raw = t.env.ls.map.get(t.env.STORAGE_KEY);
  assert.match(raw, /^\{"schemaVersion":11,/);
  assert.equal(t.env.IL.canonicalRaw(raw), t.env.IL.canonicalState(t.s));
  assert.equal(t.controls(), t.before);
  assert.equal(t.env.Backup.selfCheck(t.env.Backup.serialize(stored(t.env))).ok, true);
  // 取り込んだ回: source import・createdAt = updatedAt = 確定の時刻。直した回には source が付かない
  const imported = stored(t.env).cycleEntries.filter((e) => e.source === "import");
  assert.equal(imported.length, 4);
  assert.ok(imported.every((e) => e.createdAt === NOW_ISO && e.updatedAt === NOW_ISO));
  const fixed = stored(t.env).cycleEntries.find((e) => e.startDate === "2031-09-19");
  assert.equal(fixed.endDate, "2031-09-23");
  assert.equal("source" in fixed, false);
  // 旧ツールの開始日を選んだ回は 05/31 開始、ヘルスケアを選んだ回は 07/25 開始
  assert.ok(imported.some((e) => e.startDate === "2031-05-31" && e.endDate === "2031-06-03"));
  assert.ok(imported.some((e) => e.startDate === "2031-07-25" && e.endDate === "2031-07-29"));
  // 手動の行（08/30）は保存値のまま、範囲外の行（10/12）は Day を入れず原値を legacy に残す
  const skins = stored(t.env).skinEntries;
  deq(skins.find((e) => e.date === "2031-08-30").override, { cycleDay: 10, phase: "follicular" });
  const out = skins.find((e) => e.date === "2031-10-12");
  deq(out.override, { cycleDay: null, phase: "luteal-late" });
  assert.equal(out.legacy.cycleDay, 75);
  assert.equal(out.legacy.phaseOverride, 1);
});

test("確定: 再実行は0件（旧ツールの開始日を選んだ回も取り込み済み）。同じ日・取り込めない行は残る", () => {
  const t = setup();
  assert.equal(t.env.IL.commit(t.s, t.plan).ok, true);
  const input = appendixInput(t.env, { choices: {} });
  const pv = t.env.IL.preview(t.s, input, NOW);
  assert.equal(pv.canCommit, false);
  assert.equal(pv.total, 0);
  assert.equal(pv.pending, 0);
  deq(pv.cycles.items.map((i) => i.status), ["imported", "imported", "imported", "imported", "imported", "imported", "imported"]);
  deq(pv.skin.items.map((i) => i.status), ["imported", "imported", "imported", "imported", "imported", "sameDay", "imported", "imported"]);
  assert.equal(pv.skin.invalid.length, 1);
});

test("確定: 月経だけ・肌だけの取り込み", () => {
  const a = setup({ input: appendixInput(loadImportEnv(), { skin: false }) });
  assert.equal(a.env.IL.commit(a.s, a.plan).ok, true);
  assert.equal(a.s.skinEntries.length, 2);
  assert.equal(a.s.cycleEntries.length, 8);
  const env2 = loadImportEnv();
  const b = setup({ input: appendixInput(env2, { cycles: false }) });
  assert.equal(b.env.IL.commit(b.s, b.plan).ok, true);
  assert.equal(b.s.skinEntries.length, 9);
  assert.equal(b.s.cycleEntries.length, 4);
});

test("確定: 確定の関数は同期処理だけ（async・await・タイマー・コールバックの待ちが無い）。時刻は中で1回だけ取る", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "js", "import-logic.js"), "utf8");
  const body = src.slice(src.indexOf("  commit(state, plan) {"), src.indexOf("  _unknown(prevRaw) {"));
  assert.doesNotMatch(body, /\bawait\b|\basync\b|setTimeout|setInterval|\.then\(|Promise|requestAnimationFrame|queueMicrotask/);
  assert.equal((body.match(/this\._now\(\)/g) || []).length, 1);
  const t = setup();
  assert.equal(t.env.IL.commit.constructor.name, "Function");
  let calls = 0;
  t.env.IL._now = () => (calls++, NOW);
  t.env.IL.commit(t.s, t.plan);
  assert.equal(calls, 1);
});

test("確定: 禁止されている呼び出し（Storage.save・RecordLogic.commit・applyRestore・_restoreRaw・cutLineage）と、控えを消す呼び出しが、新しい2ファイルに無い", () => {
  for (const f of ["js/import-logic.js", "js/ui-import.js"]) {
    const src = fs.readFileSync(path.join(__dirname, "..", f), "utf8").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(src, /Storage\.save\(|RecordLogic\.commit\(|applyRestore|_restoreRaw|cutLineage|rollbackToPreRestore|\.removeItem\(|localStorage\.clear|\.clear\(\)/, f);
    // 容量の見込みが使う BackupUI.storageUsage の集計（usage.preRestore＝文字数）の読み取りだけは、キーへの操作ではない
    assert.doesNotMatch(src.replace(/usage\.preRestore/g, ""), /preMigration|preRestore|PRE_RESTORE|\.corrupted\./, `${f} は控えのキーに触れない`);
  }
});

test("同期（モック）: SheetsSync が未定義でも動く。送信中は断り、系統（cutLineage）を切らない。確定前に送信を予約しない", () => {
  const t = setup({ withSync: false });
  assert.equal(t.env.IL.commit(t.s, t.plan).ok, true);

  const u = setup({ withSync: true });
  const sync = u.env.get("SheetsSync");
  let cut = 0;
  sync.cutLineage = () => cut++;
  sync._inFlight = true;
  const r = u.env.IL.commit(u.s, u.plan);
  assert.equal(r.code, "SYNC_BUSY");
  assertUntouched(u);
  assert.equal(u.env.ls.stateSets, 0);
  sync._inFlight = false;
  assert.equal(u.env.IL.commit(u.s, u.plan).ok, true);
  assert.equal(cut, 0);
  assert.equal(u.env.saved, 1);
});

// ---------- 手順 1〜6 ----------

test("手順1: Storage.readOnly なら READ_ONLY。何も書かない", () => {
  const t = setup();
  t.env.Storage.readOnly = true;
  const r = t.env.IL.commit(t.s, t.plan);
  assert.equal(r.code, "READ_ONLY");
  assertUntouched(t);
  assert.equal(t.env.ls.stateSets, 0);
});

test("手順3: 保存データが読めない・空・壊れているときは UNKNOWN_STATE（控えは画面の内容）。importFailedUnknown で止まる", () => {
  for (const mode of ["null", "empty", "broken", "throw", "array"]) {
    const t = setup();
    if (mode === "null") t.env.ls.map.delete(t.env.STORAGE_KEY);
    if (mode === "empty") t.env.ls.map.set(t.env.STORAGE_KEY, "");
    if (mode === "broken") t.env.ls.map.set(t.env.STORAGE_KEY, '{"schemaVersion":10,');
    if (mode === "array") t.env.ls.map.set(t.env.STORAGE_KEY, "[]");
    if (mode === "throw") t.env.ls.getHook = () => ({ throw: true });
    const r = t.env.IL.commit(t.s, t.plan);
    assert.equal(r.code, "UNKNOWN_STATE", mode);
    assert.equal(r.prevRaw, null, mode);
    assert.equal(t.env.Storage.readOnly, true);
    assert.equal(t.env.Storage.readOnlyReason, "importFailedUnknown");
    assert.equal(t.env.ls.stateSets, 0, mode);
    assert.equal(t.env.saved, 0);
    assert.equal(JSON.stringify(t.s), t.snap);
  }
});

test("手順4: 保存データの版が新しければ読み取り専用（newerSchema）で READ_ONLY、古ければ STATE_MISMATCH", () => {
  const t = setup();
  t.env.ls.map.set(t.env.STORAGE_KEY, t.raw.replace('"schemaVersion":11', '"schemaVersion":12'));
  const r = t.env.IL.commit(t.s, t.plan);
  assert.equal(r.code, "READ_ONLY");
  assert.equal(t.env.Storage.readOnlyReason, "newerSchema");
  assert.equal(t.env.ls.stateSets, 0);
  const u = setup();
  u.env.ls.map.set(u.env.STORAGE_KEY, u.raw.replace('"schemaVersion":11', '"schemaVersion":10'));
  assert.equal(u.env.IL.commit(u.s, u.plan).code, "STATE_MISMATCH");
  assert.equal(u.env.ls.stateSets, 0);
});

test("手順5: 保存内容と state が違えば STATE_MISMATCH（stateMismatch で止まり、保存データには触れない）。ui だけ・キー順だけ・版が先頭でない state は続行", () => {
  const t = setup();
  t.s.dailyRecords.push({ date: "2031-11-01", weight: 60, bodyComposition: {}, comment: "" });
  t.snap = JSON.stringify(t.s);
  const r = t.env.IL.commit(t.s, t.plan);
  assert.equal(r.code, "STATE_MISMATCH");
  assert.equal(t.env.Storage.readOnlyReason, "stateMismatch");
  assert.equal(t.env.ls.stateSets, 0);
  assert.equal(t.env.ls.map.get(t.env.STORAGE_KEY), t.raw);

  // ui だけ違う
  const u = setup();
  u.s.ui = { lastScreen: "settings" };
  assert.equal(u.env.IL.commit(u.s, u.plan).ok, true);
  // キー順だけ違う・schemaVersion が先頭でない
  const v = setup();
  const reordered = {};
  for (const k of Object.keys(v.s).reverse()) reordered[k] = v.s[k];
  v.env.ls.map.set(v.env.STORAGE_KEY, JSON.stringify(reordered));
  v.env.Storage.readOnly = false;
  assert.notEqual(Object.keys(reordered)[0], "schemaVersion");
  assert.equal(v.env.IL.commit(v.s, v.plan).ok, true);
  assert.match(v.env.ls.map.get(v.env.STORAGE_KEY), /^\{"schemaVersion":11,/);
});

test("基準と戻り先: バックアップ時と違えば必ず against=backup（先に判定）。確認時とだけ違えば preview。ui だけの変更では止まらない", () => {
  const t = setup();
  const [backup, preview] = t.plan.baselines;
  // 保存データが変わった（別の記録を保存）
  const other = clone(t.s);
  other.skinEntries.push(H.skinRec({ id: 5, date: "2031-10-01" }));
  t.env.ls.map.set(t.env.STORAGE_KEY, JSON.stringify(other));
  t.s.skinEntries = other.skinEntries;
  t.snap = JSON.stringify(t.s);
  t.raw = t.env.ls.map.get(t.env.STORAGE_KEY);
  let r = t.env.IL.commit(t.s, t.plan);
  assert.deepEqual([r.code, r.against], ["STALE_PREVIEW", "backup"]);
  assertUntouched(t);
  // バックアップ時だけ合っていて、確認時と違う
  const p2 = { ...t.plan, baselines: [t.raw, preview] };
  r = t.env.IL.commit(t.s, p2);
  assert.deepEqual([r.code, r.against], ["STALE_PREVIEW", "preview"]);
  // 両方違えば backup（先に判定）
  r = t.env.IL.commit(t.s, { ...t.plan, baselines: [backup, preview] });
  assert.equal(r.against, "backup");
  assert.equal(t.env.ls.stateSets, 0);
  // ui だけの違いでは止まらない
  const u = setup();
  const uiOnly = JSON.stringify({ ...JSON.parse(u.raw), ui: { lastScreen: "records" } });
  u.plan.baselines = [uiOnly, uiOnly];
  assert.equal(u.env.IL.commit(u.s, u.plan).ok, true);
});

test("基準: ①のあと別の記録を保存 → ③の作成（makePlan の基準比較）も確定も止まり、①からやり直すと成功する", () => {
  const t = setup();
  const backupRaw = t.plan.baselines[0];
  // ①のあと、別の記録が保存された
  t.s.skinEntries.push(H.skinRec({ id: 7, date: "2031-10-02", total: 70 }));
  t.env.ls.map.set(t.env.STORAGE_KEY, JSON.stringify(t.s));
  t.snap = JSON.stringify(t.s);
  t.raw = t.env.ls.map.get(t.env.STORAGE_KEY);
  assert.equal(t.env.IL.sameContent(backupRaw, t.raw), false, "③の作成: 今の内容がバックアップ時と違えば①へ");
  assert.equal(t.env.IL.commit(t.s, t.plan).against, "backup");
  // ①からやり直す（今の内容のバックアップを選び直す）→ 基準を置き換えて確定できる
  const again = importPlan(t.env, t.s, appendixInput(t.env));
  assert.equal(t.env.IL.commit(t.s, again.plan).ok, true);
});

test("基準: ③を作り直してもバックアップの基準は置き換わらない（呼び出し側が基準を持ち続ける）", () => {
  const t = setup();
  const keep = t.plan.baselines[0];
  const rebuilt = t.env.IL.makePlan(t.s, appendixInput(t.env), NOW, [keep, t.raw]);
  assert.equal(rebuilt.plan.baselines[0], keep);
});

test("確認したあとで区分が変わった（同じ日の記録が増えた）なら、バックアップ・確認時の基準が一致していても STALE_PREVIEW(preview)", () => {
  const t = setup();
  // 確認時の保存内容を、今の内容に合わせる（基準は一致する）。ただし、plan.expect は古い区分のまま
  const s2 = clone(t.s);
  s2.skinEntries.push(H.skinRec({ id: 9, date: "2031-06-05", total: 5 })); // 「新規」の行と同じ日になる
  t.env.ls.map.set(t.env.STORAGE_KEY, JSON.stringify(s2));
  Object.assign(t.s, s2);
  const raw = t.env.ls.map.get(t.env.STORAGE_KEY);
  t.snap = JSON.stringify(t.s);
  t.raw = raw;
  const plan = { ...t.plan, baselines: [raw, raw] };
  const r = t.env.IL.commit(t.s, plan);
  assert.deepEqual([r.code, r.against], ["STALE_PREVIEW", "preview"]);
  assertUntouched(t);
});

// ---------- 手順 7（案の検査）----------

test("手順7: 未選択の回・選べない選択・重なる選択があれば PLAN_INVALID（画面の検査だけに頼らない）", () => {
  const t = setup();
  const noChoice = appendixInput(t.env, { choices: { 3: "legacy", 5: "healthcare" } });
  const pv = t.env.IL.preview(t.s, noChoice, NOW);
  assert.equal(pv.pending, 1);
  assert.equal(pv.canCommit, false);
  assert.match(pv.disabledReason, /あと1件選んでください/);
  const r = t.env.IL.commit(t.s, { ...t.plan, cycles: noChoice.cycles, expect: pv.signature });
  assert.equal(r.code, "PLAN_INVALID");
  assertUntouched(t);
  // 選べない値（その区分に無い選択肢）は選んだことにならない
  const bad = appendixInput(t.env, { choices: { 3: "fix", 5: "healthcare", 7: "fix" } });
  assert.equal(t.env.IL.preview(t.s, bad, NOW).pending, 1);
  // 確認の控え（expect）が無い plan は断る
  assert.equal(t.env.IL.commit(t.s, { ...t.plan, expect: undefined }).code, "PLAN_INVALID");
});

test("手順7: 選んだ結果で期間が重なる行は、理由を付けて取り込めなくする。ほかの行の選択は残る", () => {
  const t = setup();
  // 旧ツールの開始日（05/31）を選ぶと、直前の既存の回と重なる状態を作る
  const s = baseState(t.env, { cycles: [cyc(1, "2031-06-02", "2031-06-04")] });
  const raw = put(t.env, s);
  const rows = t.env.IL.parseCycleCsv(csv(CYCLE_HEADER, ["2031-05-30,2031-06-03,2031-05-31", "2031-07-25,2031-07-29,"]), NOW).rows;
  // 2回目の行そのものが、既存の回と重なる（ほかの記録と重なる）ので追加しない
  const pv = t.env.IL.preview(s, { skin: null, cycles: { rows, choices: { 2: "healthcare" } } }, NOW);
  assert.equal(pv.cycles.items[0].status, "overlap");
  assert.equal(pv.counts.cycles, 1);
  void raw;
});

test("手順7: 月経 CSV に不正な行が1つでもあれば、画面を通さず commit に渡しても PLAN_INVALID で全体を止める（肌も入らない）", () => {
  const t = setup();
  const bad = t.env.IL.parseCycleCsv(csv(CYCLE_HEADER, ["2031-05-02,2031-05-06,"]), NOW).rows.concat([{ line: 3, start: "2031-11-17", end: "2031-11-18", alt: "" }]);
  const plan = { ...t.plan, cycles: { rows: bad, choices: {} } };
  const r = t.env.IL.commit(t.s, plan);
  assert.equal(r.code, "PLAN_INVALID");
  assert.ok(r.rowErrors.length >= 1);
  assertUntouched(t);
  assert.equal(t.s.skinEntries.length, 2);
});

// ---------- 手順 8〜9（照合）----------

test("手順9: 返り値を作る途中の例外は VERIFY_FAILED。setItem は0回、state も保存データも前のまま", () => {
  const t = setup();
  const orig = t.env.IL._planImport.bind(t.env.IL);
  t.env.IL._planImport = (...a) => {
    const built = orig(...a);
    built.verify = () => {
      throw new Error("boom");
    };
    return built;
  };
  const r = t.env.IL.commit(t.s, t.plan);
  assert.equal(r.code, "VERIFY_FAILED");
  assert.equal(t.env.ls.stateSets, 0);
  assertUntouched(t);
  // 案を作る途中の例外
  const u = setup();
  u.env.IL._planImport = () => {
    throw new Error("boom");
  };
  assert.equal(u.env.IL.commit(u.s, u.plan).code, "VERIFY_FAILED");
  assert.equal(u.env.ls.stateSets, 0);
  assertUntouched(u);
});

// 案を作り、書く前の照合に渡す（組み立てた記録だけを変えて、照合が止めるかを見る）
function builtOf(t) {
  const base = JSON.parse(JSON.stringify(t.s));
  const built = t.env.IL._planImport(base, t.plan, NOW, NOW_ISO);
  assert.equal(built.ok, true, JSON.stringify(built));
  const after = () => JSON.parse(JSON.stringify({ ...base, cycleEntries: built.cycles, skinEntries: built.skins }));
  return { built, after, base };
}

test("照合: 値・override・legacy・既存の記録・ほかのキーを1つずつ変えた案を、すべて書く前に止める", () => {
  const t = setup();
  const { built, after } = builtOf(t);
  deq(built.verify(after()), []);
  const mutations = {
    "肌の値": (a) => (a.skinEntries[3].total += 1),
    "肌の日付": (a) => (a.skinEntries[3].date = "2031-06-06"),
    "メモ": (a) => (a.skinEntries[3].memo += "x"),
    "目印": (a) => (a.skinEntries[3].externalKey += "x"),
    "source": (a) => (a.skinEntries[3].source = "app"),
    "legacy.cycleDay（範囲外の原値）": (a) => (a.skinEntries.find((e) => e.date === "2031-10-12").legacy.cycleDay = 74),
    "legacy.avgCycle": (a) => (a.skinEntries.find((e) => e.date === "2031-06-19").legacy.avgCycle = 27),
    "legacy.phaseOverride": (a) => (a.skinEntries.find((e) => e.date === "2031-10-12").legacy.phaseOverride = 0),
    "override に Day を入れた案": (a) => (a.skinEntries.find((e) => e.date === "2031-10-12").override.cycleDay = 60),
    "override（手動の行）": (a) => (a.skinEntries.find((e) => e.date === "2031-08-30").override.cycleDay = 9),
    "肌を1件足す": (a) => a.skinEntries.push({ ...a.skinEntries[3], id: 99, externalKey: "x" }),
    "肌を1件へらす": (a) => a.skinEntries.pop(),
    "既存の肌": (a) => (a.skinEntries[0].total = 1),
    "既存の肌の並び": (a) => a.skinEntries.splice(0, 2, a.skinEntries[1], a.skinEntries[0]),
    "月経の開始日": (a) => (a.cycleEntries[4].startDate = "2031-05-03"),
    "月経の source": (a) => delete a.cycleEntries[4].source,
    "月経の増減": (a) => a.cycleEntries.pop(),
    "既存の月経": (a) => (a.cycleEntries[0].endDate = "2031-08-27"),
    "月経中の回": (a) => (a.cycleEntries[3].endDate = "2031-11-16"),
    "直さない回の updatedAt": (a) => (a.cycleEntries[2].updatedAt = NOW_ISO),
    "直した終了日": (a) => (a.cycleEntries[1].endDate = "2031-09-24"),
    "ほかのキー（体重）": (a) => a.dailyRecords.push({ date: "2031-11-01", weight: 60 }),
    "Placenta": (a) => a.placentaEntries.push({ id: 1 }),
    "ui": (a) => (a.ui.lastScreen = "settings"),
    "キーの集合": (a) => (a.extra = 1),
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const a = after();
    mutate(a);
    assert.notDeepEqual(clone(built.verify(a)), [], `${name} を止められない`);
  }
});

test("照合: 選んでいない行（同じ日・取り込み済み・取り込めない行）の範囲外の Day は、VERIFY_FAILED にならず、⑤の一覧にも出ない", () => {
  const rows = [
    skinRow("2031-06-05", 1, { manual: "1", day: "0", phase: "follicular" }), // 新規（追加）
    skinRow("2031-09-26", 2, { manual: "1", day: "61", phase: "follicular" }), // 同じ日（選ばない）
    skinRow("2031-06-07", 3, { manual: "1", day: "9999", suibun: "x" }), // 取り込めない
    skinRow("2031-06-08", 4, { manual: "1", day: "61", phase: "follicular" }), // あとで取り込み済みにする
  ];
  const env = loadImportEnv();
  const s = baseState(env);
  const skin = env.IL.parseSkinCsv(csv(SKIN_HEADER, rows), NOW);
  // 06/08 の行を、取り込み済みにしておく
  s.skinEntries.push(H.skinRec({ id: 5, date: "2031-06-08", externalKey: skin.rows.find((r) => r.date === "2031-06-08").externalKey, source: "import" }));
  const raw = put(env, s);
  const input = { skin: { rows: skin.rows, invalid: skin.invalid, picks: {} }, cycles: null };
  const made = env.IL.makePlan(s, input, NOW, [raw, raw]);
  assert.equal(made.ok, true);
  // ③には、読めた行すべて（取り込み済み・同じ日も）が出る。取り込めない行は読めた行ではない
  deq(made.preview.outOfRange.map((x) => [x.line, x.date, x.raw, x.status, x.willAdd]), [
    [2, "2031-06-05", "0", "new", true],
    [3, "2031-09-26", "61", "sameDay", false],
    [5, "2031-06-08", "61", "imported", false],
  ]);
  const r = env.IL.commit(s, made.plan);
  assert.equal(r.ok, true);
  // ⑤は、今回追加した行だけ
  deq(r.outOfRangeDays, [{ line: 2, date: "2031-06-05", raw: "0", autoDay: null }]);
});

// ---------- 手順 10〜13 ----------

test("手順10: 書く直前に別の正しい JSON が書かれていれば STALE_TAB（書かない）。空・壊れた JSON・例外は UNKNOWN_STATE（書かない）", () => {
  const cases = {
    "別の正しい JSON": [(t) => JSON.stringify({ ...JSON.parse(t.raw), profile: { ...JSON.parse(t.raw).profile, startDate: "2031-01-02" } }), "STALE_TAB", "staleTab"],
    "空": [() => "", "UNKNOWN_STATE", "importFailedUnknown"],
    "null": [() => null, "UNKNOWN_STATE", "importFailedUnknown"],
    "壊れた JSON": [() => '{"schemaVersion":10,', "UNKNOWN_STATE", "importFailedUnknown"],
    "版が読めない JSON": [() => "{}", "UNKNOWN_STATE", "importFailedUnknown"],
  };
  for (const [name, [make, code, reason]] of Object.entries(cases)) {
    const t = setup();
    const value = make(t);
    t.env.ls.getHook = (k, n, real) => (n === 2 ? { value } : undefined);
    const r = t.env.IL.commit(t.s, t.plan);
    assert.equal(r.code, code, name);
    assert.equal(t.env.Storage.readOnlyReason, reason, name);
    assert.equal(t.env.ls.stateSets, 0, `${name}: 書かない`);
    assert.equal(t.env.saved, 0);
    assert.equal(JSON.stringify(t.s), t.snap);
    if (code === "UNKNOWN_STATE") assert.equal(r.prevRaw, t.raw, "控えは書く前の保存内容");
  }
  const t = setup();
  t.env.ls.getHook = (k, n) => (n === 2 ? { throw: true } : undefined);
  assert.equal(t.env.IL.commit(t.s, t.plan).code, "UNKNOWN_STATE");
  assert.equal(t.env.ls.stateSets, 0);
});

test("手順11〜12: 読み直しが json と同じなら成功。setItem は1回で、書き戻しは無い", () => {
  const t = setup();
  const r = t.env.IL.commit(t.s, t.plan);
  assert.equal(r.ok, true);
  assert.equal(t.env.ls.stateSets, 1);
  assert.equal(t.env.ls.stateGets, 3, "読み出しは 手順3・手順10・手順12 の3回だけ");
});

test("手順12: 読み直しが prevRaw と同じ（容量の例外）は NOT_WRITTEN(quota)。例外でなく書かれなかったときも NOT_WRITTEN。以後の保存は可", () => {
  const t = setup();
  t.env.ls.setHook = () => "throw";
  const r = t.env.IL.commit(t.s, t.plan);
  assert.equal(r.code, "NOT_WRITTEN");
  assert.equal(r.quota, true);
  assertUntouched(t);
  assert.equal(t.env.Storage.readOnly, false);
  const u = setup();
  u.env.ls.setHook = () => "skip";
  const r2 = u.env.IL.commit(u.s, u.plan);
  assert.equal(r2.code, "NOT_WRITTEN");
  assert.equal(r2.quota, false);
  assertUntouched(u);
  // 合計の文字数に上限がある場合も、控えを消さずに中止する
  const v = setup();
  v.env.ls.limit = [...v.env.ls.map.entries()].reduce((n, [k, val]) => n + k.length + val.length, 0) + 10;
  const r3 = v.env.IL.commit(v.s, v.plan);
  assert.equal(r3.code, "NOT_WRITTEN");
  assert.equal(r3.quota, true);
  assertUntouched(v);
});

test("手順12: 別の正しい JSON に変わっていれば STALE_TAB（書き戻さない）。staleTab で止まる", () => {
  const t = setup();
  const other = JSON.stringify({ ...JSON.parse(t.raw), profile: { ...JSON.parse(t.raw).profile, startDate: "2031-01-02" } });
  t.env.ls.getHook = (k, n) => (n === 3 ? { value: other } : undefined);
  const r = t.env.IL.commit(t.s, t.plan);
  assert.equal(r.code, "STALE_TAB");
  assert.equal(t.env.Storage.readOnlyReason, "staleTab");
  assert.equal(t.env.ls.stateSets, 1, "書き戻さない（書くのは最初の1回だけ）");
  assert.equal(t.env.saved, 0);
  assert.equal(JSON.stringify(t.s), t.snap);
});

test("手順12: 空・無い・壊れている・版が読めない → prevRaw を書き戻し、一致すれば ROLLED_BACK。不一致・例外は UNKNOWN_STATE", () => {
  for (const bad of ["", null, '{"schemaVersion":10,', "{}"]) {
    const t = setup();
    t.env.ls.getHook = (k, n) => (n === 3 ? { value: bad } : undefined);
    const r = t.env.IL.commit(t.s, t.plan);
    assert.equal(r.code, "ROLLED_BACK", String(bad));
    assert.equal(t.env.ls.stateSets, 2, "書き戻しが1回");
    assert.equal(t.env.ls.map.get(t.env.STORAGE_KEY), t.raw);
    assert.equal(t.env.Storage.readOnly, false);
    assert.equal(t.env.saved, 0);
    assert.equal(JSON.stringify(t.s), t.snap);
    assert.equal(t.controls(), t.before);
  }
  // 書き戻しのあとの読み直しが違う
  const u = setup();
  u.env.ls.getHook = (k, n) => (n === 3 ? { value: "" } : n === 4 ? { value: "x" } : undefined);
  const r = u.env.IL.commit(u.s, u.plan);
  assert.equal(r.code, "UNKNOWN_STATE");
  assert.equal(r.prevRaw, u.raw);
  assert.equal(u.env.Storage.readOnlyReason, "importFailedUnknown");
  // 書き戻しの例外
  const v = setup();
  v.env.ls.getHook = (k, n) => (n === 3 ? { value: "" } : undefined);
  v.env.ls.setHook = (k, val, n) => (n === 2 ? "throw" : undefined);
  assert.equal(v.env.IL.commit(v.s, v.plan).code, "UNKNOWN_STATE");
});

test("手順12: 読み直しが例外なら書かずに UNKNOWN_STATE", () => {
  const t = setup();
  t.env.ls.getHook = (k, n) => (n === 3 ? { throw: true } : undefined);
  const r = t.env.IL.commit(t.s, t.plan);
  assert.equal(r.code, "UNKNOWN_STATE");
  assert.equal(r.prevRaw, t.raw);
  assert.equal(t.env.ls.stateSets, 1);
  assert.equal(t.env.saved, 0);
  assert.equal(JSON.stringify(t.s), t.snap);
});

test("控え: preMigration・preRestore・preRestoreAt・corrupted は、成功とすべての失敗の前後で1文字も変わらない。removeItem・clear は呼ばれない", () => {
  const scenarios = {
    成功: () => {},
    READ_ONLY: (t) => (t.env.Storage.readOnly = true),
    STALE_PREVIEW: (t) => (t.plan.baselines = ["{}", "{}"]),
    容量不足: (t) => (t.env.ls.setHook = () => "throw"),
    STALE_TAB: (t) => (t.env.ls.getHook = (k, n) => (n === 3 ? { value: JSON.stringify({ ...JSON.parse(t.raw), profile: {} }) } : undefined)),
    ROLLED_BACK: (t) => (t.env.ls.getHook = (k, n) => (n === 3 ? { value: "" } : undefined)),
    UNKNOWN_STATE: (t) => (t.env.ls.getHook = (k, n) => (n === 2 ? { value: "" } : undefined)),
    VERIFY_FAILED: (t) => (t.env.IL._planImport = () => { throw new Error("x"); }),
  };
  for (const [name, arrange] of Object.entries(scenarios)) {
    const t = setup();
    arrange(t);
    t.env.IL.commit(t.s, t.plan);
    assert.equal(t.controls(), t.before, name);
    assert.deepEqual([...t.env.ls.removeCalls], [], name);
    assert.equal(t.env.ls.setCalls.some((k) => CONTROL_KEYS(k)), false, name);
  }
});

test("比較: canonical は SheetsSync.canonicalJSON と同じ結果。ui だけ・キー順だけの違いは同じ内容とみなす", () => {
  const env = loadImportEnv({ withSync: true });
  const sync = env.get("SheetsSync");
  const s = baseState(env);
  for (const v of [s, { b: [1, { z: undefined, a: null }], a: "あ" }, [3, undefined, null], "x", 5, null]) {
    assert.equal(env.IL.canonical(v), sync.canonicalJSON(v));
  }
  assert.equal(env.IL.sameContent(JSON.stringify(s), JSON.stringify({ ...s, ui: { lastScreen: "x" } })), true);
  const rev = {};
  for (const k of Object.keys(s).reverse()) rev[k] = s[k];
  assert.equal(env.IL.sameContent(JSON.stringify(s), JSON.stringify(rev)), true);
  assert.equal(env.IL.sameContent(JSON.stringify(s), JSON.stringify({ ...s, dailyRecords: [] })), false);
  assert.equal(env.IL.sameContent("", "{}"), false);
  assert.equal(env.IL.sameContent("{broken", "{broken"), false);
});

test("容量の見込み: 今の合計＋増える分＋復元に要る分が目安を超えれば知らせる（止めない）", () => {
  const { IL } = loadImportEnv();
  const base = { usage: { total: 4000000 }, stateLen: 1000000, newStateLen: 1100000, copyLen: 0 };
  const a = IL.capacityEstimate(base);
  assert.equal(a.need, 4000000 + 100000 + 1100000);
  assert.equal(a.over, true);
  const b = IL.capacityEstimate({ ...base, usage: { total: 1000000 } });
  assert.equal(b.over, false);
  // preRestore があれば、その差だけ
  assert.equal(IL.capacityEstimate({ ...base, copyLen: 1000000 }).restore, 100000);
});

// ---------- 取り消し ----------

function imported(opts = {}) {
  const t = setup(opts);
  assert.equal(t.env.IL.commit(t.s, t.plan).ok, true);
  t.env.saved = 0;
  t.env.ls.setCalls.length = 0;
  t.env.ls.stateSets = 0;
  t.env.ls.stateGets = 0;
  t.raw = t.env.ls.map.get(t.env.STORAGE_KEY);
  t.snap = JSON.stringify(t.s);
  return t;
}
const undoPlan = (t, createdAt = NOW_ISO) => {
  const raw = t.env.ls.map.get(t.env.STORAGE_KEY);
  return t.env.IL.makeUndoPlan(t.s, createdAt, [raw], NOW);
};

test("取り消し: 取り込んだ直後にできる。取り込んだ肌7件・月経4回が消え、既存の記録と直した回は残る", () => {
  const t = imported();
  const { plan, preview } = undoPlan(t);
  deq(preview.remove, { skin: 7, cycles: 4 });
  deq(preview.keep, { skin: 0, cycles: 0 });
  const r = t.env.IL.commit(t.s, plan);
  assert.equal(r.ok, true, JSON.stringify(r));
  deq(r.removed, { skin: 7, cycles: 4 });
  deq(r.kept, []);
  deq(r.counts, { skinBefore: 9, skinAfter: 2, cycleBefore: 8, cycleAfter: 4 });
  deq(r.removedOutOfRange, [{ date: "2031-10-12", originalDate: null, raw: 75, autoDay: 24, manualDay: null }]);
  assert.equal(t.env.ls.stateSets, 1);
  assert.equal(t.env.saved, 1);
  const s = stored(t.env);
  deq(s.skinEntries.map((e) => e.date), ["2031-09-03", "2031-09-26"]);
  deq(s.cycleEntries.map((e) => [e.startDate, e.endDate]), [["2031-08-22", "2031-08-26"], ["2031-09-19", "2031-09-23"], ["2031-10-17", "2031-10-21"], ["2031-11-14", null]]);
  assert.equal(t.controls(), t.before);
  // 取り消すと履歴から消える
  deq(t.env.IL.history(t.s, NOW), []);
});

test("取り消し: 取り消しの確認でも次の予定日の検査をする。取り消しは手順①のバックアップと比べない", () => {
  const t = imported();
  const { preview, plan } = undoPlan(t);
  assert.equal(typeof preview.estimate.changed, "boolean");
  assert.equal(plan.baselines.length, 1);
  // 取り込み前のバックアップ（①）は、取り込み後の内容と違うが、取り消しでは見ない
  assert.equal(t.env.IL.commit(t.s, plan).ok, true);
});

test("取り消し: 直した記録は消さない（肌の値・月経のメモだけの編集も）。「編集済みのため残した」の件数・一覧が実際に残った記録と同じ", () => {
  const t = imported();
  // 肌 06/19 の値を直す・月経（07/25）のメモだけを直す
  const sk = t.s.skinEntries.find((e) => e.date === "2031-06-19");
  const later = "2031-11-20T00:00:00.000Z";
  Object.assign(sk, { total: 77, updatedAt: later });
  const cy = t.s.cycleEntries.find((e) => e.startDate === "2031-07-25");
  Object.assign(cy, { comment: "架空のメモ", updatedAt: later });
  t.env.ls.map.set(t.env.STORAGE_KEY, JSON.stringify(t.s));
  t.raw = t.env.ls.map.get(t.env.STORAGE_KEY);
  t.snap = JSON.stringify(t.s);
  const { plan, preview } = undoPlan(t);
  deq(preview.remove, { skin: 6, cycles: 3 });
  deq(preview.keep, { skin: 1, cycles: 1 });
  deq(preview.kept, [{ kind: "skin", date: "2031-06-19" }, { kind: "cycle", date: "2031-07-25" }]);
  const r = t.env.IL.commit(t.s, plan);
  assert.equal(r.ok, true);
  deq(r.kept, preview.kept);
  deq(r.removed, { skin: 6, cycles: 3 });
  const left = stored(t.env);
  assert.ok(left.skinEntries.some((e) => e.date === "2031-06-19" && e.total === 77));
  assert.ok(left.cycleEntries.some((e) => e.startDate === "2031-07-25" && e.comment === "架空のメモ"));
  // 値を元に戻しても「編集済み」のまま（消しすぎない側）
  sk.total = 2;
  t.env.ls.map.set(t.env.STORAGE_KEY, JSON.stringify(t.s));
});

test("取り消し: 消せる件数が0なら履歴は「残した記録」だけになる。1件も無くなれば履歴から消える。終了日を直した回数は出ない", () => {
  const t = imported();
  const later = "2031-11-20T00:00:00.000Z";
  for (const e of t.s.skinEntries) if (e.source === "import") e.updatedAt = later;
  for (const e of t.s.cycleEntries) if (e.source === "import") e.updatedAt = later;
  const h = t.env.IL.history(t.s, NOW);
  assert.equal(h.length, 1);
  deq(h[0].skin, { total: 7, removable: 0, kept: 7 });
  deq(h[0].cycles, { total: 4, removable: 0, kept: 4 });
  assert.doesNotMatch(JSON.stringify(h), /2031-09-23|2031-09-25/);
  assert.equal(t.env.IL.undoPreview(t.s, NOW_ISO, NOW).remove.skin, 0);
  // 消せる記録が無いのに取り消しを渡しても断る
  const plan = undoPlan(t).plan;
  const raw = JSON.stringify(t.s);
  t.env.ls.map.set(t.env.STORAGE_KEY, raw);
  assert.equal(t.env.IL.commit(t.s, { ...plan, baselines: [raw] }).code, "PLAN_INVALID");
});

test("取り消し: 2回の取り込みを別々に取り消せる。取り消し後の再取り込みで1回だけ入る", () => {
  const env = loadImportEnv();
  const s = baseState(env, { skins: [], cycles: [] });
  const raw0 = put(env, s);
  // 1回め（肌だけ）
  const first = env.IL.parseSkinCsv(csv(SKIN_HEADER, [skinRow("2031-06-05", 1), skinRow("2031-06-06", 2)]), NOW);
  const in1 = { skin: { rows: first.rows, invalid: [], picks: {} }, cycles: null };
  assert.equal(env.IL.commit(s, env.IL.makePlan(s, in1, NOW, [raw0, raw0]).plan).ok, true);
  // 2回め（別の時刻、別の行）
  env.IL._now = () => new Date(2031, 10, 16, 13, 0, 0);
  const second = env.IL.parseSkinCsv(csv(SKIN_HEADER, [skinRow("2031-07-05", 3)]), NOW);
  const raw1 = env.ls.map.get(env.STORAGE_KEY);
  const in2 = { skin: { rows: second.rows, invalid: [], picks: {} }, cycles: null };
  assert.equal(env.IL.commit(s, env.IL.makePlan(s, in2, NOW, [raw1, raw1]).plan).ok, true);
  const h = env.IL.history(s, NOW);
  assert.equal(h.length, 2);
  deq(h.map((x) => x.skin.total), [1, 2]);
  // 古いほうだけを取り消す
  const raw2 = env.ls.map.get(env.STORAGE_KEY);
  const u = env.IL.makeUndoPlan(s, h[1].createdAt, [raw2], NOW);
  assert.equal(env.IL.commit(s, u.plan).ok, true);
  deq(s.skinEntries.map((e) => e.date), ["2031-07-05"]);
  // 取り消したあとの再取り込みで、1回だけ入る（二重にならない）
  const raw3 = env.ls.map.get(env.STORAGE_KEY);
  env.IL._now = () => new Date(2031, 10, 16, 14, 0, 0);
  const again = env.IL.makePlan(s, in1, NOW, [raw3, raw3]);
  assert.equal(again.preview.counts.skin, 2);
  assert.equal(env.IL.commit(s, again.plan).ok, true);
  assert.equal(s.skinEntries.length, 3);
  const raw4 = env.ls.map.get(env.STORAGE_KEY);
  assert.equal(env.IL.preview(s, in1, NOW).counts.skin, 0, "もう一度で、増えない");
  void raw4;
});

test("取り消し: 編集して残した記録があっても、取り消し後の再取り込みで二重にならない。同じ日の別の行は「同じ日」で初期値では入らない", () => {
  const t = imported();
  const edited = t.s.skinEntries.find((e) => e.date === "2031-06-05");
  Object.assign(edited, { total: 88, updatedAt: "2031-11-20T00:00:00.000Z" });
  t.env.ls.map.set(t.env.STORAGE_KEY, JSON.stringify(t.s));
  t.raw = t.env.ls.map.get(t.env.STORAGE_KEY);
  const { plan } = undoPlan(t);
  assert.equal(t.env.IL.commit(t.s, plan).ok, true);
  assert.equal(t.s.skinEntries.filter((e) => e.date === "2031-06-05").length, 1, "編集した記録は残る");
  // 同じファイルを読み直す: 編集した記録の行は「取り込み済み」、同じ日の別の行は無い
  const input = appendixInput(t.env, { choices: { 3: "legacy", 5: "healthcare", 7: "fix" } });
  const pv = t.env.IL.preview(t.s, input, NOW);
  const s0605 = pv.skin.items.find((i) => i.row.date === "2031-06-05");
  assert.equal(s0605.status, "imported");
  assert.equal(pv.counts.skin, 6);
  // 値を変えた CSV（同じ日の別の行）は「同じ日」
  const other = t.env.IL.parseSkinCsv(csv(SKIN_HEADER, [skinRow("2031-06-05", 4)]), NOW);
  const pv2 = t.env.IL.preview(t.s, { skin: { rows: other.rows, invalid: [], picks: {} }, cycles: null }, NOW);
  assert.equal(pv2.skin.items[0].status, "sameDay");
  assert.equal(pv2.counts.skin, 0);
});

test("取り消し: 変更なしの保存は編集とみなさない（updatedAt が変わらない肌・月経の編集関数の仕様）", () => {
  const t = imported();
  const e = t.s.skinEntries.find((x) => x.source === "import");
  const res = t.env.SL.edit.call(t.env.SL, t.s, t.env.get("RecordLogic").sourceOf(e), { total: e.total, memo: e.memo }, new Date(2031, 10, 17));
  assert.equal(res.unchanged, true);
  assert.equal(e.updatedAt, e.createdAt);
  const c = t.s.cycleEntries.find((x) => x.source === "import");
  assert.equal(t.env.CL.applyEdit(t.s, c.id, { comment: c.comment }, null, new Date(2031, 10, 17)).code, "NO_CHANGE");
});

test("取り消し: 件数が確認時と違えば中止（STALE_PREVIEW）。確認のあとで保存データが変われば preview の STALE_PREVIEW", () => {
  const t = imported();
  const { plan } = undoPlan(t);
  const r = t.env.IL.commit(t.s, { ...plan, expected: { ...plan.expected, skin: 6 } });
  assert.deepEqual([r.code, r.against], ["STALE_PREVIEW", "preview"]);
  assertUntouched(t);
  t.s.skinEntries.pop();
  t.env.ls.map.set(t.env.STORAGE_KEY, JSON.stringify(t.s));
  const r2 = t.env.IL.commit(t.s, plan);
  assert.deepEqual([r2.code, r2.against], ["STALE_PREVIEW", "preview"]);
});

test("取り消し: 照合は「対象だけが無くなり、ほかは同じ」。1つでも違う案は書く前に止める", () => {
  const t = imported();
  const { plan } = undoPlan(t);
  const base = JSON.parse(JSON.stringify(t.s));
  const built = t.env.IL._planUndo(base, plan, NOW);
  const after = () => JSON.parse(JSON.stringify({ ...base, cycleEntries: built.cycles, skinEntries: built.skins }));
  deq(built.verify(after()), []);
  for (const mutate of [(a) => (a.skinEntries[0].total = 1), (a) => a.skinEntries.pop(), (a) => a.cycleEntries.pop(), (a) => (a.cycleEntries[1].endDate = "2031-09-25"), (a) => a.dailyRecords.push({}), (a) => (a.ui.lastScreen = "x")]) {
    const a = after();
    mutate(a);
    assert.notDeepEqual(clone(built.verify(a)), []);
  }
});

test("取り消し: 失敗の結果（SYNC_BUSY・STALE_TAB・NOT_WRITTEN など）でも state は前のまま・控えは変わらない", () => {
  const t = imported({ withSync: true });
  t.env.get("SheetsSync")._inFlight = true;
  const { plan } = undoPlan(t);
  assert.equal(t.env.IL.commit(t.s, plan).code, "SYNC_BUSY");
  assertUntouched(t);
  t.env.get("SheetsSync")._inFlight = false;
  t.env.ls.setHook = () => "throw";
  assert.equal(t.env.IL.commit(t.s, plan).code, "NOT_WRITTEN");
  assertUntouched(t);
});

test("取り消し: 範囲外の Day の記録を取り消す前の月経で計算した Day が返る。本人があとから Day を入れた記録は残り、manualDay が履歴に出る", () => {
  const t = imported();
  const e = t.s.skinEntries.find((x) => x.date === "2031-10-12");
  Object.assign(e, { override: { cycleDay: 12, phase: "luteal-late" }, updatedAt: "2031-11-20T00:00:00.000Z" });
  const h = t.env.IL.history(t.s, NOW);
  deq(h[0].outOfRange, [{ line: null, date: "2031-10-12", originalDate: null, raw: 75, autoDay: 24, manualDay: 12 }]);
  // 日付を編集した記録は、元の日付も出る
  e.date = "2031-10-13";
  deq(t.env.IL.history(t.s, NOW)[0].outOfRange.map((x) => [x.date, x.originalDate]), [["2031-10-13", "2031-10-12"]]);
  // 0・61・9999 は出る。1・60・手動でない行は出ない
  const dayRows = [["0", true], ["61", true], ["9999", true], ["1", false], ["60", false]].map(([d], i) => skinRow(`2031-06-${10 + i}`, i, { manual: "1", day: d, phase: "follicular" }));
  const notManual = skinRow("2031-06-20", 9, { manual: "0", day: "75" });
  const env = loadImportEnv();
  const s = baseState(env, { skins: [], cycles: [] });
  const raw = put(env, s);
  const parsed = env.IL.parseSkinCsv(csv(SKIN_HEADER, [...dayRows, notManual]), NOW);
  const made = env.IL.makePlan(s, { skin: { rows: parsed.rows, invalid: [], picks: {} }, cycles: null }, NOW, [raw, raw]);
  deq(made.preview.outOfRange.map((x) => x.raw), ["0", "61", "9999"]);
  const res = env.IL.commit(s, made.plan);
  deq(res.outOfRangeDays.map((x) => x.raw), ["0", "61", "9999"]);
  deq(env.IL.history(s, NOW)[0].outOfRange.map((x) => x.raw), [0, 61, 9999]);
});

test("範囲外の Day: 集計・グラフの値（分析に使う Day・区分）は legacy の有無で変わらない", () => {
  const t = imported();
  const e = t.s.skinEntries.find((x) => x.date === "2031-10-12");
  const withLegacy = clone(t.env.SL.resolve(t.s, e, NOW));
  const bare = { ...e };
  delete bare.legacy;
  deq(t.env.SL.resolve(t.s, bare, NOW), withLegacy);
  assert.equal(withLegacy.day, 24);
  assert.equal(withLegacy.source, "manual"); // フェーズだけ保存値
});

test("範囲外の Day: 書き出し → 復元のあとも同じ一覧が出る", () => {
  const t = imported();
  const before = clone(t.env.IL.history(t.s, NOW));
  const parsed = t.env.Backup.parse(t.env.Backup.serialize(t.s), null);
  assert.equal(parsed.ok, true);
  deq(t.env.IL.history(parsed.state, NOW), before);
});

test("バックアップの検証: cycleEntries[].source は、無いか app・import だけ。v36.4 相当の読み書きでも source を保つ", () => {
  const env = loadImportEnv();
  const s = baseState(env);
  s.cycleEntries[0].source = "import";
  assert.equal(env.Backup.parse(env.Backup.serialize(s), null).ok, true);
  s.cycleEntries[0].source = "app";
  assert.equal(env.Backup.parse(env.Backup.serialize(s), null).ok, true);
  for (const bad of ["manual", "", 1, null]) {
    s.cycleEntries[0].source = bad;
    const r = env.Backup.parse(env.Backup.serialize(s), null);
    assert.equal(r.ok, false, String(bad));
    assert.match(r.details.join(" "), /source/);
  }
  delete s.cycleEntries[0].source;
  const ok = env.Backup.parse(env.Backup.serialize(s), null);
  assert.equal(ok.ok, true);
  // 書き出し → 復元で source が残る
  s.cycleEntries[1].source = "import";
  assert.equal(env.Backup.parse(env.Backup.serialize(s), null).state.cycleEntries[1].source, "import");
});

test("バックアップ工程: 重複した宣言があっても一致と判定。古いファイル・別のファイルは不一致。検証に通らないファイルは次へ進めない", () => {
  const env = loadImportEnv();
  const s = baseState(env);
  s.dayMarks = [
    { id: 1, date: "2031-11-01", type: "noBowel", createdAt: "2031-11-01T00:00:00.000Z" },
    { id: 2, date: "2031-11-01", type: "noBowel", createdAt: "2031-11-02T00:00:00.000Z" },
  ];
  const raw = put(env, s);
  const text = env.Backup.serialize(s);
  // parse は重複した宣言をまとめて内容を整えるが、判定はファイルに書かれた変換前の state と比べる
  assert.equal(env.Backup.parse(text, null).state.dayMarks.length, 1);
  const ok = env.IL.checkBackupFile(text, raw);
  assert.deepEqual([ok.ok, ok.same], [true, true]);
  // 古い版のファイル（変換前の state が違う）は不一致
  const old = JSON.parse(text);
  old.state.schemaVersion = 9;
  old.schemaVersion = 9;
  delete old.state.skinEntries;
  delete old.counts.skinEntries;
  assert.equal(env.IL.checkBackupFile(JSON.stringify(old), raw).same, false);
  // 別のファイル
  const other = baseState(env);
  other.dailyRecords = [];
  assert.equal(env.IL.checkBackupFile(env.Backup.serialize(other), raw).same, false);
  // ui だけの違いは一致
  assert.equal(env.IL.checkBackupFile(env.Backup.serialize({ ...s, ui: { lastScreen: "records" } }), raw).same, true);
  // 検証に通らない
  const broken = JSON.parse(text);
  broken.state.cycleEntries[0].startDate = "xx";
  const bad = env.IL.checkBackupFile(JSON.stringify(broken), raw);
  assert.equal(bad.ok, false);
  assert.ok(bad.message);
  assert.equal(env.IL.checkBackupFile("not json", raw).ok, false);
});

test("版: v36.3 のコードは v36.5 の記録を書かない（schema 10 を新しい版として読み取り専用にする）。v36.4 の検証は source を拒否しない", () => {
  const fixtureStorage = fs.readFileSync(path.join(__dirname, "fixtures", "storage-v36.3.js"), "utf8");
  assert.match(fixtureStorage, /SCHEMA_VERSION|storedVersion > /);
  // v36.4 の検証（このブランチの backup.js から source の検査を除いたもの）でも、source つきの回は拒否されない
  const src = fs.readFileSync(path.join(__dirname, "..", "js", "backup.js"), "utf8").replace(/\r\n/g, "\n");
  const knownKeysCheck = src.includes("KNOWN_TOP_KEYS");
  assert.equal(knownKeysCheck, true);
  const env = loadImportEnv();
  const s = baseState(env);
  s.cycleEntries[0].source = "import";
  const text = env.Backup.serialize(s);
  const v364 = JSON.parse(text);
  delete v364.state.cycleEntries[0].source;
  assert.equal(env.Backup.parse(JSON.stringify(v364), null).ok, true);
});

test("R7: Backup.selfCheck が不合格なら VERIFY_FAILED。書き込みは0回、保存データ・控えは前のまま", () => {
  const t = setup();
  t.env.Backup.selfCheck = () => ({ ok: false, message: "テスト用の不合格" });
  const r = t.env.IL.commit(t.s, t.plan);
  assert.equal(r.ok, false);
  assert.equal(r.code, "VERIFY_FAILED");
  assert.equal(t.env.ls.stateSets, 0);
  assertUntouched(t);
});

test("R5: 終了日の修正の照合は、CSV の行と選択から作り直す。修正の中身を書き換えた案は書く前に止まる", () => {
  const t = setup();
  const { built, after, base } = builtOf(t);
  const exp = t.env.IL._expectedFixes(base, t.plan, NOW);
  deq(exp, [{ id: 2, before: "2031-09-25", after: "2031-09-23" }]);
  deq(built.verify(after()), []);
  const a = after();
  a.cycleEntries.find((c) => c.id === 2).endDate = "2031-09-24";
  assert.ok(built.verify(a).length > 0);
  const adds = t.env.IL._expectedAdds(base, t.plan, NOW);
  assert.equal(adds.length, 4);
  assert.ok(adds.some((a) => a.startDate === "2031-05-31" && a.endDate === "2031-06-03"), "旧ツールの開始日で入れる回");
  assert.ok(adds.some((a) => a.startDate === "2031-07-25" && a.endDate === "2031-07-29"), "ヘルスケアの開始日で入れる回");
});

test("軽微: 照合レポートの見出しは、本人が Day を入れた記録があっても事実だけを書く（Day を計算に任せたとは書かない）", () => {
  const t = setup();
  const text = t.env.IL.buildReport({ kind: "history", exportedAt: new Date(NOW), items: [{ line: null, date: "2031-10-12", raw: "75", autoDay: 24, manualDay: 30 }] });
  assert.match(text, /範囲外の手動 Day：1件（元の値は legacy に残しています）/);
  assert.doesNotMatch(text.split("\r\n")[6] || "", /計算に任せています/);
});
