// v36.4: schema 9 → 10（skinEntries）の移行、バックアップ・復元の検証と確認、CSV、Sheets の比較表。すべて架空の値（2030年代・連番）。
// 設計：body-garden-docs/v36.4-design.md §5。tests/fixtures/*-v36.3.js は 54c44b3（v36.3.0）の data / storage / backup の写し

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const helpers = require("./helpers");
const { sampleState, clone, FakeStorage } = helpers;
// 日付は架空の2030年代。「未来の日付」の判定が実際の今日に左右されないよう、今日を2030年に差し替える
const loadEnv = () => {
  const env = helpers.loadEnv();
  env.Backup._today = () => "2030-04-20";
  return env;
};
const { setupClient, readable, loadAppsScript, ROOT } = require("./sheets-helpers");

const AT = "2030-02-01T09:00:00.000Z";
const NOW = new Date(2030, 3, 20, 12, 0, 0);
const KEYS = ["total", "skinAge", "shimi", "shiwa", "kime", "suibun", "kusumi", "keana", "danryoku", "hariShita", "hariUe"];

const skin = (o = {}) => ({
  id: 1,
  date: "2030-02-10",
  total: 72,
  skinAge: 34,
  shimi: 68,
  shiwa: 74,
  kime: 70,
  suibun: 66,
  kusumi: 71,
  keana: 63,
  danryoku: 75,
  hariShita: 69,
  hariUe: 73,
  memo: "架空のメモ",
  override: null,
  source: "app",
  externalKey: null,
  createdAt: AT,
  updatedAt: AT,
  ...o,
});
const cycle = (id, startDate, endDate) => ({ id, startDate, endDate, comment: "", createdAt: `2030-01-0${id}T00:00:00.000Z`, updatedAt: `2030-01-0${id}T00:00:00.000Z` });

// 現行（schema 10）の状態。skin を入れる
function current(env, skins = [skin(), skin({ id: 2, date: "2030-02-11", total: 55 })]) {
  const s = sampleState(env);
  s.skinEntries = skins;
  return clone(s);
}

// v36.3 以前（schema 9）の状態: skinEntries が無い
function v9State(env) {
  const s = clone(sampleState(env));
  delete s.skinEntries;
  s.schemaVersion = 9;
  return s;
}

const put = (env, s) => env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
const stored = (env) => JSON.parse(env.ls.getItem(env.STORAGE_KEY));
const text = (env, state, mutate) => {
  const e = JSON.parse(env.Backup.serialize(state));
  if (mutate) mutate(e);
  return JSON.stringify(e);
};

// ---------- schema 9 → 10 ----------

test("v9 → v10: skinEntries の空配列を足すだけ。ほかの項目は schemaVersion 以外そのまま。移行前の生データが残る", () => {
  const env = loadEnv();
  const before = v9State(env);
  const raw = JSON.stringify(before);
  env.ls.map.set(env.STORAGE_KEY, raw);
  const s = env.Storage.load();
  assert.equal(env.Storage.readOnly, false);
  const after = stored(env);
  assert.equal(after.schemaVersion, 11);
  assert.deepEqual(after.skinEntries, []);
  assert.equal(Object.keys(after).length, Object.keys(before).length + 1);
  for (const k of Object.keys(before)) if (k !== "schemaVersion") assert.deepEqual(after[k], before[k], k);
  assert.deepEqual(clone(s), after);
  assert.equal(env.ls.getItem(`${env.STORAGE_KEY}.preMigration.v9`), raw);
});

test("移行を2回実行しても同じ結果。2回目の起動は何も書かず、id や日時を作らない", () => {
  const env = loadEnv();
  const raw = JSON.stringify(v9State(env));
  env.ls.map.set(env.STORAGE_KEY, raw);
  env.Storage.load();
  const once = env.ls.getItem(env.STORAGE_KEY);
  env.ls.setCalls.length = 0;
  env.Storage.load();
  assert.equal(env.ls.getItem(env.STORAGE_KEY), once);
  assert.deepEqual(env.ls.setCalls, []);
  env.ls.map.set(env.STORAGE_KEY, raw);
  env.Storage.load();
  assert.equal(env.ls.getItem(env.STORAGE_KEY), once);
  // 移行関数そのものも冪等
  const m = env.get("MIGRATIONS");
  const a = clone(m[9](clone(v9State(env))));
  const b = clone(m[9](clone(a)));
  assert.deepEqual(b, a);
});

test("移行: skinEntries が null なら空にする。配列でない壊れた値は上書きせず、何も保存しない（読み取り専用）", () => {
  const env = loadEnv();
  const s = v9State(env);
  s.skinEntries = null;
  put(env, s);
  env.Storage.load();
  assert.deepEqual(stored(env).skinEntries, []);

  for (const broken of [{ a: 1 }, "x", 5]) {
    const e = loadEnv();
    const b = v9State(e);
    b.skinEntries = broken;
    const raw = JSON.stringify(b);
    e.ls.map.set(e.STORAGE_KEY, raw);
    e.Storage.load();
    assert.equal(e.Storage.readOnlyReason, "migrationFailed");
    assert.equal(e.ls.getItem(e.STORAGE_KEY), raw);
    assert.equal(e.Storage.save(b), false);
  }
});

test("同じ版（v10）: skinEntries が無ければ補い、配列でなければ上書きしない。既にある記録は変えない", () => {
  const env = loadEnv();
  const s = current(env);
  delete s.skinEntries;
  put(env, s);
  env.Storage.load();
  assert.deepEqual(stored(env).skinEntries, []);

  const kept = loadEnv();
  const k = current(kept);
  put(kept, k);
  kept.ls.setCalls.length = 0;
  kept.Storage.load();
  assert.deepEqual(kept.ls.setCalls, [], "揃っているデータは書き換えない");
  assert.deepEqual(stored(kept).skinEntries, k.skinEntries);

  const env2 = loadEnv();
  const broken = current(env2);
  broken.skinEntries = "x";
  const raw = JSON.stringify(broken);
  env2.ls.map.set(env2.STORAGE_KEY, raw);
  env2.Storage.load();
  assert.equal(env2.Storage.readOnlyReason, "migrationFailed");
  assert.equal(env2.ls.getItem(env2.STORAGE_KEY), raw);
});

test("移行の連鎖: v1 からでも v10 まで進み、新しい版（v11）は読み取り専用のまま触らない", () => {
  const env = loadEnv();
  const migrated = env.Storage.migrate({ schemaVersion: 1, dailyRecords: [], injections: [] }, { strict: true });
  assert.equal(migrated.schemaVersion, 11);
  assert.deepEqual(clone(migrated.skinEntries), []);
  const raw = JSON.stringify({ schemaVersion: 12, skinEntries: [skin()] });
  env.ls.map.set(env.STORAGE_KEY, raw);
  env.Storage.load();
  assert.equal(env.Storage.readOnlyReason, "newerSchema");
  assert.equal(env.ls.getItem(env.STORAGE_KEY), raw);
});

// ---------- v36.3（schema 9 のアプリ）との関係 ----------

// v36.3.0 の data / storage / backup を読み込む（計算や画面は不要）
function loadV363() {
  const ls = new FakeStorage();
  const ctx = vm.createContext({ localStorage: ls, console: { log() {}, warn() {}, error() {} }, TextEncoder });
  const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
  for (const f of ["tests/fixtures/data-v36.3.js", "js/calc.js", "tests/fixtures/storage-v36.3.js", "js/stock-logic.js", "tests/fixtures/backup-v36.3.js"]) vm.runInContext(read(f), ctx, { filename: f });
  const get = (e) => vm.runInContext(e, ctx);
  return { ls, ctx, get, Backup: get("Backup"), Storage: get("Storage"), STORAGE_KEY: get("STORAGE_KEY") };
}

test("v36.3 は schema 10 の保存データを読み取り専用で開き、書き換えない（一方通行）", () => {
  const env = loadEnv();
  const raw = JSON.stringify(current(env));
  const old = loadV363();
  assert.equal(old.get("SCHEMA_VERSION"), 9);
  old.ls.map.set(old.STORAGE_KEY, raw);
  old.Storage.load();
  assert.equal(old.Storage.readOnly, true);
  assert.equal(old.Storage.readOnlyReason, "newerSchema");
  assert.equal(old.ls.getItem(old.STORAGE_KEY), raw);
  assert.equal(old.Storage.save(JSON.parse(raw)), false);
});

test("v36.3 が書く schema 10 の生データ書き出し（件数欄に肌が無い）は、確認つきで復元できる。件数欄が合わなければ断る", () => {
  const env = loadEnv();
  const s = current(env);
  const old = loadV363();
  const wrapped = old.Backup.wrapRaw(JSON.stringify(s), NOW);
  const e = JSON.parse(wrapped);
  assert.equal(e.schemaVersion, 11);
  assert.equal("skinEntries" in e.counts, false, "v36.3 の件数欄に肌は無い");
  const r = env.Backup.parse(wrapped, null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(clone(r.state), s, "肌の記録を落とさない");
  assert.equal(r.summary.mustConfirm.length, 1);
  assert.match(r.summary.mustConfirm[0], /肌の記録 2件/);
  assert.ok(r.warnings.some((w) => w.includes("肌の記録 2件")));
  // 肌が0件なら確認は要らない
  const empty = old.Backup.wrapRaw(JSON.stringify({ ...s, skinEntries: [] }), NOW);
  const r0 = env.Backup.parse(empty, null);
  assert.equal(r0.ok, true);
  assert.deepEqual(clone(r0.summary.mustConfirm), []);
  // 件数欄があるなら、どの版でも一致が必須
  const bad = JSON.parse(wrapped);
  bad.counts.skinEntries = 3;
  assert.equal(env.Backup.parse(JSON.stringify(bad), null).code, "INTEGRITY");
  const good = JSON.parse(wrapped);
  good.counts.skinEntries = 2;
  const rg = env.Backup.parse(JSON.stringify(good), null);
  assert.equal(rg.ok, true);
  assert.deepEqual(clone(rg.summary.mustConfirm), []);
});

test("v9 のバックアップ（肌の項目も件数欄も無い）は復元できる。確認は要らず、肌が空になることを知らせる", () => {
  const env = loadEnv();
  const old = v9State(env);
  const counts = env.Backup.counts(old);
  delete counts.skinEntries;
  const file = JSON.stringify({ app: "body-garden", kind: "full-backup", formatVersion: 1, schemaVersion: 9, exportedAt: AT, counts, state: old });
  const r = env.Backup.parse(file, null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.state.schemaVersion, 11);
  assert.deepEqual(clone(r.state.skinEntries), []);
  assert.deepEqual(clone(r.summary.mustConfirm), []);
  assert.ok(r.warnings.some((w) => w.includes("肌の記録の項目がありません")));
  assert.equal(r.summary.migrated, true);
  assert.equal(env.Backup.applyRestore(r.state).ok, true);
  assert.equal(stored(env).schemaVersion, 11);
  assert.deepEqual(stored(env).skinEntries, []);
  // v10 のファイルには、その注意は出ない
  const r10 = env.Backup.parse(env.Backup.serialize(current(env)), null);
  assert.equal(r10.warnings.some((w) => w.includes("肌の記録の項目がありません")), false);
});

test("v9 のバックアップで復元すると、いまある肌の記録が消える。件数を示して確認を必須にする", () => {
  const env = loadEnv();
  const cur = current(env);
  const old = v9State(env);
  const counts = env.Backup.counts(old);
  delete counts.skinEntries;
  const r = env.Backup.parse(JSON.stringify({ app: "body-garden", kind: "full-backup", formatVersion: 1, schemaVersion: 9, exportedAt: AT, counts, state: old }), cur);
  assert.equal(r.ok, true);
  assert.equal(r.summary.freshness.older, true);
  assert.ok(r.summary.freshness.reasons.some((x) => x.includes("肌の記録のうち2件")));
});

// ---------- 書き出し → 復元の往復 ----------

test("現在の版の書き出し → 復元で、肌の記録が全項目そのまま戻る（override・legacy・externalKey を含む）", () => {
  const env = loadEnv();
  const s = current(env, [
    skin(),
    skin({ id: 2, date: "2030-02-10", total: null, skinAge: 35.5, override: { cycleDay: 14, phase: null } }),
    skin({ id: 3, date: "2030-02-12", override: { cycleDay: null, phase: "luteal-early" }, source: "import", externalKey: "skinlog:skin:c:2030-02-12:1", legacy: { id: 7, phase: "luteal", cycleDay: 14, avgCycle: 28, cycleLength: null, lutealLen: 14 }, memo: "引用符 \" , と\n改行 🌿" }),
  ]);
  env.Backup._today = () => "2030-04-20";
  const r = env.Backup.parse(env.Backup.serialize(s), s);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(clone(r.state), s);
  assert.deepEqual(clone(r.summary.mustConfirm), []);
  assert.equal(r.summary.freshness.older, false);
  assert.equal(env.Backup.applyRestore(r.state).ok, true);
  assert.deepEqual(stored(env), s);
  assert.equal(env.Backup.counts(s).skinEntries, 3);
});

test("KNOWN_TOP_KEYS・COUNT_KEYS・件数欄・既定の状態に skinEntries が入っている（入れ忘れると復元で捨てられる）", () => {
  const env = loadEnv();
  assert.ok(Array.from(env.Backup.KNOWN_TOP_KEYS).includes("skinEntries"));
  assert.ok(Array.from(env.Backup.COUNT_KEYS).includes("skinEntries"));
  assert.ok(Array.from(env.Backup.OPTIONAL_COUNT_KEYS).includes("skinEntries"));
  assert.equal(env.Backup.LIST_LABELS.skinEntries, "肌の記録");
  assert.deepEqual(Object.keys(env.get("createDefaultState()")).sort(), clone(env.Backup.KNOWN_TOP_KEYS).sort());
  const r = env.Backup.parse(env.Backup.serialize(current(env)), null);
  assert.equal(r.warnings.some((w) => w.includes("未知の項目")), false, "肌の記録が未知の項目として捨てられない");
});

// ---------- 検証の境界値 ----------

function check(mutate, { skins, today = "2030-04-20" } = {}) {
  const env = loadEnv();
  env.Backup._today = () => today;
  const s = current(env, skins || [skin()]);
  mutate(s.skinEntries[0], s);
  const r = env.Backup.parse(env.Backup.serialize(s), null);
  return { ok: r.ok, code: r.code, details: (r.details || []).join("\n"), r };
}

test("検証: スコア 0〜100・肌年齢 10〜80。11項目すべて、範囲内は通り、外は拒否する", () => {
  assert.equal(check((e) => (e.total = 0)).ok, true);
  assert.equal(check((e) => (e.total = 100)).ok, true);
  assert.equal(check((e) => (e.total = 72.25)).ok, true);
  assert.equal(check((e) => (e.total = 100.01)).ok, false);
  assert.equal(check((e) => (e.total = -0.01)).ok, false);
  assert.equal(check((e) => (e.skinAge = 10)).ok, true);
  assert.equal(check((e) => (e.skinAge = 80)).ok, true);
  assert.equal(check((e) => (e.skinAge = 9.99)).ok, false);
  assert.equal(check((e) => (e.skinAge = 80.01)).ok, false);
  for (const k of KEYS) {
    assert.equal(check((e) => (e[k] = null)).ok, true, `${k}: null`);
    assert.equal(check((e) => delete e[k]).ok, false, `${k}: キーが欠けた記録は断る（null は通る）`);
    assert.equal(check((e) => (e[k] = "50")).ok, false, `${k}: 文字列`);
    assert.equal(check((e) => (e[k] = 1000)).ok, false, `${k}: 範囲外`);
  }
});

test("検証: date は実在する日（未来日は警告で通す）。メモは500字まで", () => {
  assert.equal(check((e) => (e.date = "2030-04-20")).ok, true);
  assert.equal(check((e) => (e.date = "2030-04-21")).ok, true, "未来日だけでは拒否しない（警告＋確認必須。下のテスト）");
  assert.equal(check((e) => (e.date = "2030-02-30")).ok, false);
  assert.equal(check((e) => (e.date = "2030/02/10")).ok, false);
  assert.equal(check((e) => (e.date = null)).ok, false);
  assert.equal(check((e) => (e.memo = "あ".repeat(500))).ok, true);
  assert.equal(check((e) => (e.memo = "あ".repeat(501))).ok, false);
  assert.equal(check((e) => (e.memo = "😀".repeat(500))).ok, true, "文字数は1文字ずつ数える（アプリで入れられるものは、復元でも通る）");
  assert.equal(check((e) => (e.memo = 5)).ok, false);
  assert.equal(check((e) => delete e.memo).ok, false);
});

test("検証: id は正の整数で重複しない。source は app|import。externalKey は文字列|null で重複しない", () => {
  assert.equal(check((e) => (e.id = 0)).ok, false);
  assert.equal(check((e) => (e.id = -1)).ok, false);
  assert.equal(check((e) => (e.id = 1.5)).ok, false);
  assert.equal(check((e) => (e.id = "1")).ok, false);
  assert.equal(check((e) => (e.id = null)).ok, false);
  assert.equal(check(() => {}, { skins: [skin(), skin({ id: 1, date: "2030-02-11" })] }).ok, false, "id の重複");
  assert.equal(check((e) => (e.source = "app")).ok, true);
  assert.equal(check((e) => (e.source = "import")).ok, true);
  assert.equal(check((e) => (e.source = "x")).ok, false);
  assert.equal(check((e) => delete e.source).ok, false);
  assert.equal(check((e) => (e.externalKey = null)).ok, true);
  assert.equal(check((e) => delete e.externalKey).ok, true);
  assert.equal(check((e) => (e.externalKey = "skinlog:skin:c:2030-02-10:72,34:abcd:1")).ok, true);
  assert.equal(check((e) => (e.externalKey = 5)).ok, false);
  assert.equal(check((e) => (e.externalKey = "")).ok, false);
  assert.equal(check((e) => (e.externalKey = "空白 を 含む")).ok, false);
  assert.equal(check((e) => (e.externalKey = "a".repeat(257))).ok, false);
  assert.equal(check(() => {}, { skins: [skin({ externalKey: "k:1" }), skin({ id: 2, externalKey: "k:1" })] }).ok, false, "externalKey の重複");
});

test("検証: override（Day 1〜60・フェーズは5種か null。unknown は不可）・legacy（任意）・作成時刻", () => {
  const ov = (o) => check((e) => (e.override = o));
  assert.equal(ov(null).ok, true);
  assert.equal(ov({ cycleDay: 1, phase: null }).ok, true);
  assert.equal(ov({ cycleDay: 60, phase: "menstrual" }).ok, true);
  assert.equal(ov({ cycleDay: null, phase: null }).ok, true);
  assert.equal(ov({ cycleDay: 0, phase: null }).ok, false);
  assert.equal(ov({ cycleDay: 61, phase: null }).ok, false);
  assert.equal(ov({ cycleDay: 1.5, phase: null }).ok, false);
  assert.equal(ov({ cycleDay: "3", phase: null }).ok, false);
  for (const p of ["menstrual", "follicular", "ovulation", "luteal-early", "luteal-late"]) assert.equal(ov({ cycleDay: null, phase: p }).ok, true, p);
  assert.equal(ov({ cycleDay: null, phase: "unknown" }).ok, false);
  assert.equal(ov({ cycleDay: null, phase: "luteal" }).ok, false);
  assert.equal(ov("x").ok, false);
  assert.equal(ov([]).ok, false);
  const lg = (v) => check((e) => (e.legacy = v));
  assert.equal(lg({ id: 7, phase: "luteal", cycleDay: 14, avgCycle: 28, cycleLength: null, lutealLen: 14 }).ok, true);
  assert.equal(lg([1]).ok, false);
  assert.equal(lg("x").ok, false);
  assert.equal(lg({ a: { b: 1 } }).ok, false, "入れ子は不可");
  assert.equal(check((e) => delete e.legacy).ok, true);
  assert.equal(check((e) => (e.createdAt = "x y")).ok, false);
  assert.equal(check((e) => delete e.updatedAt).ok, false);
});

test("検証: skinEntries が配列でない・件数が多すぎるファイルは拒否する", () => {
  const env = loadEnv();
  const s = current(env);
  const e = JSON.parse(env.Backup.serialize(s));
  e.state.skinEntries = { a: 1 };
  assert.equal(env.Backup.parse(JSON.stringify(e), null).ok, false);
});

// ---------- 復元・「復元前に戻す」の確認（lost の式） ----------

test("lost 式: 今ある記録のうち、置き換え後に id|createdAt が同じものが無い件数（件数の増減では判定しない）", () => {
  const env = loadEnv();
  const B = env.Backup;
  assert.deepEqual(Array.from(B.LOST_KEYS), ["bowelEntries", "dayMarks", "placentaEntries", "skinEntries", "cycleEntries", "careItems", "careEvents", "measureSources"]);
  const cur = current(env, [skin(), skin({ id: 2 })]);
  const none = (o) => ({ bowelEntries: 0, dayMarks: 0, placentaEntries: 0, skinEntries: 0, cycleEntries: 0, careItems: 0, careEvents: 0, measureSources: 0, ...o });
  assert.deepEqual(clone(B.lostRecords(cur, cur)), none({}));
  // 差し替わって件数が同じ（id は同じで createdAt が違う、または id が違う）
  const swapped = clone(cur);
  swapped.skinEntries = [skin({ createdAt: "2030-03-01T00:00:00.000Z" }), skin({ id: 9 })];
  assert.equal(swapped.skinEntries.length, cur.skinEntries.length);
  assert.deepEqual(clone(B.lostRecords(swapped, cur)), none({ skinEntries: 2 }));
  // 増えていても、今ある記録が無ければ lost
  const more = clone(cur);
  more.skinEntries = [skin(), skin({ id: 3 }), skin({ id: 4 })];
  assert.deepEqual(clone(B.lostRecords(more, cur)), none({ skinEntries: 1 }));
  // 上位集合なら 0
  const sup = clone(cur);
  sup.skinEntries.push(skin({ id: 3 }));
  assert.deepEqual(clone(B.lostRecords(sup, cur)), none({}));
  // 月経
  cur.cycleEntries = [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-01-29", null)];
  const fewer = clone(cur);
  fewer.cycleEntries = [cycle(1, "2030-01-01", "2030-01-06")];
  assert.deepEqual(clone(B.lostRecords(fewer, cur)), none({ cycleEntries: 1 }));
  // 中身の編集だけが巻き戻る場合（id・createdAt が同じ）は数えない
  const edited = clone(cur);
  edited.skinEntries[0].total = 1;
  assert.deepEqual(clone(B.lostRecords(edited, cur)), none({}));
  // 入れ物が無い（v9 の退避）
  assert.deepEqual(clone(B.lostRecords({ schemaVersion: 9 }, cur)), none({ skinEntries: 2, cycleEntries: 2, goalHistory: 1 })); // v36.8：目標の履歴が消える復元も数える
  assert.deepEqual(clone(B.lostRecords(cur, null)), none({}));
});

test("復元の確認: 肌・月経が差し替わる・減るとき、ファイルの版に関係なく freshness.reasons に入り、チェック必須になる", () => {
  const env = loadEnv();
  const cur = current(env, [skin(), skin({ id: 2 })]);
  cur.cycleEntries = [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-01-29", "2030-02-03")];
  // 同じ件数で中身（createdAt）が違うバックアップ
  const inc = clone(cur);
  inc.skinEntries = [skin({ createdAt: "2030-03-01T00:00:00.000Z" }), skin({ id: 2, createdAt: "2030-03-02T00:00:00.000Z" })];
  inc.cycleEntries = [cycle(1, "2030-01-01", "2030-01-06"), { ...cycle(2, "2030-01-29", "2030-02-03"), createdAt: "2030-03-01T00:00:00.000Z" }];
  const r = env.Backup.parse(env.Backup.serialize(inc), cur);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.summary.freshness.older, true);
  const reasons = Array.from(r.summary.freshness.reasons);
  assert.ok(reasons.some((x) => x.includes("肌の記録のうち2件")), reasons.join("|"));
  assert.ok(reasons.some((x) => x.includes("月経の記録のうち1件")), reasons.join("|"));
  // 同じ内容なら確認は要らない
  const same = env.Backup.parse(env.Backup.serialize(cur), cur);
  assert.equal(same.summary.freshness.older, false);
  // 肌が増えるだけなら要らない
  const plus = clone(cur);
  plus.skinEntries.push(skin({ id: 5, date: "2030-02-20" }));
  const rp = env.Backup.parse(env.Backup.serialize(plus), cur);
  assert.equal(rp.summary.freshness.older, false);
});

test("最新の記録日に肌の日付を含める（Sheets の最新記録日にも効く）", () => {
  const env = loadEnv();
  const s = current(env, [skin({ date: "2030-02-10" })]);
  s.dailyRecords = [{ date: "2030-01-05", weight: 60, comment: "" }];
  s.proteinEntries = [];
  s.conditionEntries = [];
  s.injections = [];
  assert.equal(env.Backup.latestRecordDate(s), "2030-02-10");
  s.skinEntries.push(skin({ id: 2, date: "2030-03-03" }));
  assert.equal(env.Backup.latestRecordDate(s), "2030-03-03");
});

test("「復元前に戻す」: 退避との差を skin・月経も数える。退避が読めないときは null（比較できません）", () => {
  const env = loadEnv();
  const cur = current(env, [skin(), skin({ id: 2 })]);
  cur.cycleEntries = [cycle(1, "2030-01-01", "2030-01-06")];
  put(env, cur);
  const pre = v9State(env);
  env.ls.map.set(env.Backup.PRE_RESTORE_KEY, JSON.stringify(pre));
  assert.deepEqual(clone(env.Backup.preRestoreLoss()), { bowelEntries: 0, dayMarks: 0, placentaEntries: 0, skinEntries: 2, cycleEntries: 1, careItems: 0, careEvents: 0, measureSources: 0 });
  env.ls.map.set(env.Backup.PRE_RESTORE_KEY, "{壊れている");
  assert.equal(env.Backup.preRestoreLoss(), null);
  env.ls.map.delete(env.Backup.PRE_RESTORE_KEY);
  assert.equal(env.Backup.preRestoreLoss(), null);
});

// ---------- CSV ----------

test("CSV: 肌の表を追加。季節・周期Day・フェーズ・手動で直した印が付き、引用符内の改行は元に戻る", () => {
  const env = loadEnv();
  const s = current(env, [
    skin({ id: 1, date: "2030-01-10", memo: "1行目\n2行目 \"引用\", カンマ" }),
    skin({ id: 2, date: "2030-01-11", total: null, override: { cycleDay: 3, phase: null } }),
    skin({ id: 3, date: "2030-01-12", override: { cycleDay: null, phase: "luteal-late" }, source: "import", externalKey: "k:3", memo: "=SUM(A1)" }),
  ]);
  s.cycleEntries = [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-01-29", "2030-02-03"), cycle(3, "2030-02-26", "2030-03-03"), cycle(4, "2030-03-26", "2030-03-31")];
  const C = env.get("CsvLogic");
  const def = C.buildAll(s, NOW).find((d) => d.sheet === "skin");
  assert.ok(def);
  assert.deepEqual(Array.from(def.headers), ["ID", "日付", "肌スコア", "肌年齢", "シミ", "シワ", "キメ", "水分", "くすみ", "毛穴", "弾力", "下顔ハリ", "上顔ハリ", "季節", "周期Day", "フェーズ", "手動で直した", "手入力Day", "手入力フェーズ", "メモ", "入力元", "記録日時", "更新日時"]);
  const file = C.toFile(def, NOW);
  assert.match(file.fileName, /^body-garden-skin-/);
  const rows = env.get("PlacentaLogic")._csvRows(file.text);
  assert.equal(rows.length, 4);
  const col = (name) => rows[0].indexOf(name);
  assert.equal(rows[1][col("メモ")], "1行目\n2行目 \"引用\", カンマ", "引用符内の改行・引用符・カンマが元に戻る");
  assert.equal(rows[1][col("季節")], "冬");
  assert.equal(rows[1][col("周期Day")], "10");
  assert.equal(rows[1][col("フェーズ")], "卵胞期");
  assert.equal(rows[1][col("手動で直した")], "");
  assert.equal(rows[2][col("肌スコア")], "", "未入力は空欄（0にしない）");
  assert.equal(rows[2][col("周期Day")], "3");
  assert.equal(rows[2][col("フェーズ")], "月経期");
  assert.equal(rows[2][col("手動で直した")], "Day");
  assert.equal(rows[3][col("フェーズ")], "黄体後期");
  assert.equal(rows[3][col("手動で直した")], "フェーズ");
  assert.equal(rows[3][col("入力元")], "取り込み");
  assert.equal(rows[3][col("メモ")], "'=SUM(A1)", "数式として開かれないよう、先頭に ' を付ける");
  const info = C.buildAll(s, NOW).find((d) => d.sheet === "export_info");
  assert.ok(info.rows.some((r) => r[0] === "skin 件数" && r[1] === 3));
  assert.equal(C.SHEET_LABELS.skin, "肌");
});

test("CSV: 肌の記録が無くても、見出しだけのシートを出す。state は変えない", () => {
  const env = loadEnv();
  const s = sampleState(env);
  const before = JSON.stringify(s);
  const def = env.get("CsvLogic").buildAll(s, NOW).find((d) => d.sheet === "skin");
  assert.equal(def.rows.length, 0);
  assert.equal(JSON.stringify(s), before);
});

// ---------- Sheets（モックだけ） ----------

test("Sheets: 肌の記録は最上位キーごとの行として送られ、読み戻して復元できる。最新記録日にも効く。本番には送らない", async () => {
  const gs = loadAppsScript();
  const c = setupClient();
  c.net.impl = async (_u, o) => readable(gs.post(o.body));
  const env = c.env;
  env.Backup._today = () => "2030-04-20";
  const s = current(env, [skin(), skin({ id: 2, date: "2030-03-03", override: { cycleDay: 4, phase: "follicular" } })]);
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  assert.equal((await c.S.flush({ force: true })).confirmed, true);
  const keys = gs.snapshot.dataRows().map((r) => r[0]);
  assert.ok(keys.includes("skinEntries"), "skinEntries の行がある");
  const sheet = c.S.reconstruct(gs.snapshot.dataRows().map((r) => ({ key: r[0], chunk_index: Number(r[1]), chunk_count: Number(r[2]), json_chunk: r[3] }))).state;
  assert.deepEqual(clone(sheet), clone(s));
  assert.equal(gs.props.BG_SCHEMA_FLOOR, "11");
  const body = JSON.parse(c.fetches[c.fetches.length - 1].opts.body);
  assert.equal(body.latestRecordDate, "2030-03-03", "最新記録日に肌が効く（体重などより新しい）");
  const parsed = env.Backup.parse(env.Backup.serialize(sheet), null);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(clone(parsed.state), clone(s));
  assert.ok(c.fetches.every((f) => String(f.url).includes("AKfycbTEST_dummy-id")), "ダミーの接続先だけ");
});

test("Sheets: 比較画面に「肌の記録」の件数が出る（ログの件数欄の固定項目は変えない）", () => {
  const env = loadEnv();
  env.ctx.escapeHtml = (v) => String(v);
  env.ctx.SheetsSync = {};
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js", "ui-sheets-sync.js"), "utf8"), env.ctx);
  const s = current(env);
  const html = env.get("SheetsSyncUI").conflictHtml({ record: "conflict", conflict: { at: null, readable: true, schemaVersion: 10, counts: { skinEntries: 5 } } }, s);
  assert.match(html, /肌の記録<\/th><td>5 件<\/td><td>2 件/);
  assert.match(html, /Sheets側 v10 ／ この端末 v11/);
  const labels = env.get("SheetsSyncUI").CONFLICT_ROWS.map((r) => r[0]);
  assert.ok(Array.from(labels).includes("skinEntries"));
  const code = fs.readFileSync(path.join(ROOT, "apps-script", "Code.gs"), "utf8");
  assert.doesNotMatch(code, /skinEntries/, "Apps Script は変更しない（ログの件数欄は固定の項目のまま）");
});

test("照合ツール（tools/sheets-check.html）の件数の項目は、アプリと同じ（skinEntries を含む）", () => {
  const env = loadEnv();
  const html = fs.readFileSync(path.join(ROOT, "tools", "sheets-check.html"), "utf8");
  const ctx = vm.createContext({});
  vm.runInContext(html.match(/<script id="tool">([\s\S]*?)<\/script>/)[1].split("if (typeof document")[0], ctx);
  assert.deepEqual(Array.from(vm.runInContext("SheetsCheck.COUNT_KEYS", ctx)), Array.from(env.Backup.COUNT_KEYS));
});

// ---------- 独立レビューの指摘（M1・R2・m1・m2） ----------

test("M1: schema 9 で排便・宣言・プラセンタの入れ物が配列でない → 移行は失敗し、保存データは変わらず読み取り専用。何も書けない", () => {
  for (const k of ["bowelEntries", "dayMarks", "placentaEntries"]) {
    for (const broken of [{ a: 1 }, "x", 5]) {
      const env = loadEnv();
      const s = v9State(env);
      s[k] = broken;
      const raw = JSON.stringify(s);
      env.ls.map.set(env.STORAGE_KEY, raw);
      env.ls.setCalls.length = 0;
      const loaded = env.Storage.load();
      assert.equal(env.Storage.readOnly, true, k);
      assert.equal(env.Storage.readOnlyReason, "migrationFailed", k);
      assert.equal(env.ls.getItem(env.STORAGE_KEY), raw, `${k}: 保存データは変わらない`);
      assert.deepEqual(clone(loaded[k]), broken);
      assert.equal(env.Storage.save(loaded), false, `${k}: 書けない`);
      assert.equal(env.ls.getItem(env.STORAGE_KEY), raw);
      // 壊れた値を新しい配列で上書きしない（ほかの入れ物も触らない）
      assert.equal(loaded.schemaVersion, 9);
    }
  }
  // 無い・null は空にする（従来どおり）
  const env = loadEnv();
  const s = v9State(env);
  delete s.bowelEntries;
  s.dayMarks = null;
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  env.Storage.load();
  assert.equal(env.Storage.readOnly, false);
  const after = stored(env);
  assert.deepEqual([after.bowelEntries, after.dayMarks, after.skinEntries], [[], [], []]);
});

test("M1: v9 に在庫の入れ物が無くても、移行のあとに補われ、書き出したバックアップが検証を通る", () => {
  const env = loadEnv();
  const s = v9State(env);
  for (const k of ["stockProducts", "stockOrders", "stockAdjustments"]) delete s[k];
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  const loaded = env.Storage.load();
  assert.equal(env.Storage.readOnly, false);
  const after = stored(env);
  assert.equal(after.schemaVersion, 11);
  for (const k of ["stockProducts", "stockOrders", "stockAdjustments", "skinEntries"]) assert.ok(Array.isArray(after[k]), k);
  const r = env.Backup.parse(env.Backup.serialize(clone(loaded)), null);
  assert.equal(r.ok, true, JSON.stringify(r));
  // 揃っているデータの移行は、従来どおり余計なものを変えない
  const env2 = loadEnv();
  const full = v9State(env2);
  env2.ls.map.set(env2.STORAGE_KEY, JSON.stringify(full));
  env2.Storage.load();
  const a = stored(env2);
  for (const k of Object.keys(full)) if (k !== "schemaVersion") assert.deepEqual(a[k], full[k], k);
});

test("R2: 11項目のキーが欠けた肌の記録は、復元で断る（あとで直せず undefined が出る記録を作らない）", () => {
  for (const k of KEYS) {
    const r = check((e) => delete e[k]);
    assert.equal(r.ok, false, `${k}: キーなし`);
    assert.match(r.details, new RegExp(`skinEntries\\[0\\]\\.${k} がありません`));
  }
  assert.equal(check((e) => (e.shiwa = null)).ok, true, "null は未入力として通る");
});

test("R2: 復元できる肌の記録は、そのまま直せる（edit が INVALID_VALUE にならない）。画面に undefined が出ない", () => {
  const env = loadEnv();
  const s = current(env, [skin({ shiwa: null })]);
  const r = env.Backup.parse(env.Backup.serialize(s), null);
  assert.equal(r.ok, true);
  const L = env.get("SkinLogic");
  const e = r.state.skinEntries[0];
  const res = L.edit(r.state, env.get("RecordLogic").sourceOf(e), { total: 80 }, NOW);
  assert.equal(res.ok, true, JSON.stringify(res));
  // 欠けた項目（古い移行データなど）があっても、表示は「—」
  const ui = fs.readFileSync(path.join(ROOT, "js", "ui-skin.js"), "utf8");
  assert.doesNotMatch(ui, /(total|skinAge) === null/);
});

test("m2: メモの制御文字は、アプリの入力と同じ基準で復元でも断る。改行は通る（タブは通らない）", () => {
  assert.equal(check((e) => (e.memo = "1行目\n2行目")).ok, true);
  assert.equal(check((e) => (e.memo = "a\tb")).ok, false, "アプリの入力でも通らないタブは、復元でも通さない");
  for (const bad of ["\u0000", "\u0007", "\u001b", "\u007f", "\u200b", "\u202e", "\ufeff"]) assert.equal(check((e) => (e.memo = `a${bad}b`)).ok, false, JSON.stringify(bad));
  const env = loadEnv();
  const L = env.get("SkinLogic");
  assert.equal(L._memoError("a\u200bb").code, "INVALID_MEMO", "アプリ側も同じ基準");
});

// ---------- R1: 未来日の肌の記録（復元は警告＋確認必須。分析には含めない） ----------

test("R1 復元: 未来日の肌の記録が1件あっても全体が通り、警告と確認必須になる。記録は変えず、往復で全項目が同一", () => {
  const env = loadEnv();
  const cur = current(env, [skin({ id: 1, date: "2030-04-10" })]);
  const withFuture = current(env, [skin({ id: 1, date: "2030-04-10" }), skin({ id: 2, date: "2030-04-21", total: 66, memo: "未来の記録 \"引用\"\n改行", override: { cycleDay: 5, phase: "follicular" }, source: "import", externalKey: "k:future", legacy: { id: 3 } })]);
  const file = env.Backup.serialize(withFuture);
  const r = env.Backup.parse(file, cur);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.warnings.some((w) => /skinEntries\[1\]\.date が未来の日付です（2030-04-21）/.test(w)));
  assert.equal(r.summary.mustConfirm.length, 1);
  assert.match(r.summary.mustConfirm[0], /肌の記録に未来の日付が1件あります/);
  assert.deepEqual(clone(r.state), withFuture, "元データはそのまま保持（自動修正・削除なし）");
  assert.equal(env.Backup.counts(r.state).skinEntries, 2, "件数も変わらない");
  // 復元して書き戻し、もう一度書き出しても同一
  assert.equal(env.Backup.applyRestore(r.state).ok, true);
  assert.deepEqual(stored(env), withFuture);
  const again = env.Backup.parse(env.Backup.serialize(stored(env)), null);
  assert.equal(again.ok, true);
  assert.deepEqual(clone(again.state), withFuture);
  // 未来日が無ければ確認は要らない
  assert.deepEqual(clone(env.Backup.parse(env.Backup.serialize(cur), null).summary.mustConfirm), []);
  // 2件なら件数が変わる
  const two = current(env, [skin({ id: 1, date: "2030-04-21" }), skin({ id: 2, date: "2031-01-01" })]);
  assert.match(env.Backup.parse(env.Backup.serialize(two), null).summary.mustConfirm[0], /2件/);
});

test("R1 復元: 不正な日付形式・実在しない日付は、これまでどおり拒否する（未来でも過去でも）", () => {
  for (const bad of ["2030-02-30", "2031-13-01", "2030/04/21", "20300421", "", null, 20300421, "2030-4-21"]) assert.equal(check((e) => (e.date = bad)).ok, false, String(bad));
  assert.equal(check((e) => (e.date = "2031-02-29")).ok, false, "実在しない（うるう年でない）");
  assert.equal(check((e) => (e.date = "2032-02-29")).ok, true, "実在する未来日は通る");
});

test("R1 復元: 未来日があっても、ほかの検証エラーがあれば拒否する。確認の文言は出さない", () => {
  const r = check((e) => { e.date = "2030-04-21"; e.total = 101; });
  assert.equal(r.ok, false);
  assert.equal((r.r.summary || { mustConfirm: [] }).mustConfirm.length, 0);
});

test("R1 新規登録・日付の変更は、これまでどおり未来日を拒否する。日付を変えない編集（メモだけ等）は通る", () => {
  const env = loadEnv();
  const L = env.get("SkinLogic");
  const R = env.get("RecordLogic");
  const s = current(env, [skin({ id: 1, date: "2030-04-10" }), skin({ id: 2, date: "2030-04-21", memo: "" })]);
  const before = JSON.stringify(s);
  const add = L.add(s, { date: "2030-04-21", total: 50 }, NOW);
  assert.equal(add.ok, false);
  assert.equal(add.code, "FUTURE_DATE");
  const move = L.edit(s, R.sourceOf(s.skinEntries[0]), { date: "2030-04-22" }, NOW);
  assert.equal(move.code, "FUTURE_DATE");
  assert.equal(JSON.stringify(s), before, "拒否したら何も変わらない");
  // 未来日のまま、日付を変えずにメモ・スコアだけ直す
  const e = L.edit(s, R.sourceOf(s.skinEntries[1]), { date: "2030-04-21", memo: "直した", total: 61 }, NOW);
  assert.equal(e.ok, true, JSON.stringify(e));
  assert.deepEqual([s.skinEntries[1].date, s.skinEntries[1].memo, s.skinEntries[1].total], ["2030-04-21", "直した", 61]);
  // 未来日を過去・今日に直すこともできる
  assert.equal(L.edit(s, R.sourceOf(s.skinEntries[1]), { date: "2030-04-20" }, NOW).ok, true);
});

test("R1 分析から除外: 未来日の記録は、周期の区分・最新・CSV の周期列に含めない。一覧には出す", () => {
  const env = loadEnv();
  const L = env.get("SkinLogic");
  const cycles = [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-01-29", "2030-02-03"), cycle(3, "2030-02-26", "2030-03-03"), cycle(4, "2030-03-26", "2030-03-31")];
  const s = current(env, [skin({ id: 1, date: "2030-04-10" }), skin({ id: 2, date: "2030-05-02", override: { cycleDay: 9, phase: null } }), skin({ id: 3, date: "2030-05-03", override: { cycleDay: null, phase: "ovulation" } })]);
  s.cycleEntries = cycles;
  assert.equal(L.isFuture("2030-04-21", NOW), true);
  assert.equal(L.isFuture("2030-04-20", NOW), false);
  assert.equal(L.isFuture("2030-02-30", NOW), false, "日付でないものは対象外");
  // 区分: 未来日は不明（周期の推定を当てはめない）。手で入れた値は、その値のまま
  const auto = L.auto(s, "2030-05-02", NOW);
  assert.deepEqual([auto.day, auto.phase, auto.reason], [null, "unknown", "future"]);
  const r2 = L.resolve(s, s.skinEntries[1], NOW);
  assert.deepEqual([r2.day, r2.phase, r2.dayOverridden, r2.source], [null, "unknown", true, "excluded"], "Day だけ直した未来日でも、分析の値は使わない（原値は残る）");
  const r3 = L.resolve(s, s.skinEntries[2], NOW);
  assert.deepEqual([r3.phase, r3.phaseOverridden, r3.source], ["unknown", true, "excluded"], "手で入れたフェーズも、未来日は分析に使わない");
  assert.equal(L.resolve(s, s.skinEntries[0], NOW).phase, "luteal-early", "過去日は従来どおり（Day 16）");
  assert.equal(L.cycleContext(s, "2030-05-02", NOW), null);
  // 最新（カード）
  assert.equal(L.latest(s, NOW).id, 1);
  assert.equal(L.latest({ skinEntries: [skin({ date: "2030-05-02" })] }, NOW), null);
  // 一覧には出る
  assert.deepEqual(Array.from(L.view(s, {}).map((e) => e.id)), [3, 2, 1]);
  // CSV: 周期Day・フェーズ列に未来日の推定を出さない
  const C = env.get("CsvLogic");
  const def = C.buildAll(s, NOW).find((d) => d.sheet === "skin");
  const rows = env.get("PlacentaLogic")._csvRows(C.toFile(def, NOW).text);
  const col = (n) => rows[0].indexOf(n);
  assert.equal(rows[2][col("フェーズ")], "不明");
  assert.equal(rows[1][col("フェーズ")], "黄体前期");
});

test("R1 画面: 一覧は未来日の行に「分析に含めません」を出す。カードの最新に出さない。編集画面の周期表示は出さない", () => {
  const src = fs.readFileSync(path.join(ROOT, "js", "ui-skin.js"), "utf8");
  assert.match(src, /未来の日付（分析に含めません）/);
  assert.match(src, /SkinLogic\.latest\(state, this\._now\(\)\)/);
  assert.match(src, /未来の日付のため、周期は表示しません/);
});

// ---------- R-A: 最後の記録日に、肌の未来日を含めない ----------

test("R-A: 最後の記録日は肌の未来日を除く。ほかの記録は従来どおり（未来日でも含める）", () => {
  const env = loadEnv();
  const base = () => {
    const s = current(env, []);
    s.dailyRecords = [{ date: "2030-04-10", weight: 60, comment: "" }];
    s.proteinEntries = [];
    s.conditionEntries = [];
    s.injections = [];
    s.cycleEntries = [];
    s.bowelEntries = [];
    s.dayMarks = [];
    s.placentaEntries = [];
    return s;
  };
  const s = base();
  s.skinEntries = [skin({ date: "2030-05-01" })];
  assert.equal(env.Backup.latestRecordDate(s), "2030-04-10", "未来日の肌だけでは最後の記録日にならない");
  s.skinEntries.push(skin({ id: 2, date: "2030-04-15" }));
  assert.equal(env.Backup.latestRecordDate(s), "2030-04-15", "今日までの肌は含める");
  const f = base();
  f.dailyRecords.push({ date: "2030-06-01", weight: 61, comment: "" });
  assert.equal(env.Backup.latestRecordDate(f), "2030-06-01", "体重など、ほかの記録は v36.3 と同じ（未来日も含める）");
});

test("R-A: 古いバックアップに未来日の肌が1件あっても、「現在より古い」を出す。現在側に未来日の肌があっても誤報しない", () => {
  const env = loadEnv();
  const mk = (weightDate, skins) => {
    const s = current(env, skins);
    s.dailyRecords = [{ date: weightDate, weight: 60, comment: "" }];
    s.proteinEntries = [];
    s.conditionEntries = [];
    s.injections = [];
    s.cycleEntries = [];
    return s;
  };
  const cur = mk("2030-04-10", []);
  const oldWithFuture = mk("2030-02-01", [skin({ date: "2030-05-01" })]);
  const r = env.Backup.parse(env.Backup.serialize(oldWithFuture), cur);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.summary.freshness.older, true);
  assert.ok(Array.from(r.summary.freshness.reasons).some((x) => x.includes("最後の記録日が、現在より前")));
  // 現在のデータに未来日の肌があっても、同じ日付までのバックアップを「古い」と言わない
  const curFuture = mk("2030-04-10", [skin({ date: "2030-05-01" })]);
  const same = mk("2030-04-10", [skin({ date: "2030-05-01" })]);
  const r2 = env.Backup.parse(env.Backup.serialize(same), curFuture);
  assert.equal(r2.ok, true);
  assert.equal(r2.summary.freshness.older, false);
  assert.equal(r2.summary.representative.current.latestRecordDate, "2030-04-10");
});

// ---------- 管理の回答: 未来日は、手入力も含めて分析に使わない。原値は保持する ----------

test("分析の値: 未来日は手入力のフェーズ・Day があっても unknown/null。過去・当日の手入力は従来どおり入る。自動と手入力を source で区別する", () => {
  const env = loadEnv();
  const L = env.get("SkinLogic");
  const s = current(env, [
    skin({ id: 1, date: "2030-04-10" }), // 過去・手入力なし → auto
    skin({ id: 2, date: "2030-04-10", override: { cycleDay: null, phase: "ovulation" } }), // 過去・手入力フェーズ
    skin({ id: 3, date: "2030-04-20", override: { cycleDay: 14, phase: null } }), // 当日・手入力 Day
    skin({ id: 4, date: "2030-04-21", override: { cycleDay: null, phase: "luteal-late" } }), // 未来・手入力フェーズ
    skin({ id: 5, date: "2030-04-21", override: { cycleDay: 14, phase: "ovulation" } }), // 未来・両方
    skin({ id: 6, date: "2030-04-21" }), // 未来・手入力なし
  ]);
  s.cycleEntries = [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-01-29", "2030-02-03"), cycle(3, "2030-02-26", "2030-03-03"), cycle(4, "2030-03-26", "2030-03-31")];
  const r = (i) => L.resolve(s, s.skinEntries[i], NOW);
  assert.deepEqual([r(0).source, r(0).phase, r(0).day, r(0).excluded], ["auto", "luteal-early", 16, false]);
  assert.deepEqual([r(1).source, r(1).phase, r(1).day], ["manual", "ovulation", 16], "過去の手入力フェーズは入る");
  assert.deepEqual([r(2).source, r(2).phase, r(2).day], ["manual", "ovulation", 14], "当日の手入力 Day は入る（その日の周期で区分を出し直す）");
  for (const i of [3, 4, 5]) assert.deepEqual([r(i).source, r(i).phase, r(i).day, r(i).excluded, r(i).phaseLabel], ["excluded", "unknown", null, true, "不明"], `未来日 #${i + 1}`);
  assert.equal(r(5).source, "excluded");
  assert.equal(r(5).auto.reason, "future");
  // 原値は resolve の外でも残る
  assert.deepEqual(clone(r(3).override), { cycleDay: null, phase: "luteal-late" });
  assert.deepEqual(clone(L.rawOverride(s.skinEntries[4])), { cycleDay: 14, phase: "ovulation" });
  assert.deepEqual(clone(L.rawOverride(s.skinEntries[0])), { cycleDay: null, phase: null });
  // 「今日」を進めると、同じ記録が分析に入る（日付だけで決まる。保存値は変えない）
  const later = new Date(2030, 3, 22);
  assert.deepEqual([L.resolve(s, s.skinEntries[3], later).source, L.resolve(s, s.skinEntries[3], later).phase], ["manual", "luteal-late"]);
});

test("原値の保持: 未来日の手入力は、保存・一覧・CSV・バックアップの往復で変わらない", () => {
  const env = loadEnv();
  const L = env.get("SkinLogic");
  const R = env.get("RecordLogic");
  const s = current(env, [skin({ id: 1, date: "2030-04-21", override: { cycleDay: 9, phase: "luteal-early" } })]);
  s.cycleEntries = [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-01-29", "2030-02-03"), cycle(3, "2030-02-26", "2030-03-03"), cycle(4, "2030-03-26", "2030-03-31")];
  const before = JSON.stringify(s.skinEntries);
  // 一覧（view）は原値のまま
  assert.deepEqual(clone(L.view(s, {})[0].override), { cycleDay: 9, phase: "luteal-early" });
  // 分析の値を取り出しても、保存データは変わらない
  L.resolve(s, s.skinEntries[0], NOW);
  L.auto(s, "2030-04-21", NOW);
  assert.equal(JSON.stringify(s.skinEntries), before);
  // 日付を変えない編集で、手入力はそのまま残る
  assert.equal(L.edit(s, R.sourceOf(s.skinEntries[0]), { date: "2030-04-21", memo: "直した" }, NOW).ok, true);
  assert.deepEqual(clone(s.skinEntries[0].override), { cycleDay: 9, phase: "luteal-early" });
  // CSV: 周期Day・フェーズは分析の値（空・不明）、手入力の2列に原値、「手動で直した」は印
  const C = env.get("CsvLogic");
  const def = C.buildAll(s, NOW).find((d) => d.sheet === "skin");
  const rows = env.get("PlacentaLogic")._csvRows(C.toFile(def, NOW).text);
  const col = (n) => rows[0].indexOf(n);
  assert.equal(rows[1][col("周期Day")], "");
  assert.equal(rows[1][col("フェーズ")], "不明");
  assert.equal(rows[1][col("手動で直した")], "Dayとフェーズ");
  assert.equal(rows[1][col("手入力Day")], "9");
  assert.equal(rows[1][col("手入力フェーズ")], "黄体前期");
  // バックアップ往復（未来日は警告＋確認必須。値は同一）
  const r = env.Backup.parse(env.Backup.serialize(s), null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(clone(r.state.skinEntries), clone(s.skinEntries));
  assert.deepEqual(clone(r.state.skinEntries[0].override), { cycleDay: 9, phase: "luteal-early" });
});

test("過去の記録の CSV は、手入力の2列にも原値が出る（Day だけ・フェーズだけ・なし）", () => {
  const env = loadEnv();
  const s = current(env, [skin({ id: 1, date: "2030-04-10" }), skin({ id: 2, date: "2030-04-10", override: { cycleDay: 12, phase: null } }), skin({ id: 3, date: "2030-04-10", override: { cycleDay: null, phase: "menstrual" } })]);
  s.cycleEntries = [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-01-29", "2030-02-03"), cycle(3, "2030-02-26", "2030-03-03"), cycle(4, "2030-03-26", "2030-03-31")];
  const C = env.get("CsvLogic");
  const rows = env.get("PlacentaLogic")._csvRows(C.toFile(C.buildAll(s, NOW).find((d) => d.sheet === "skin"), NOW).text);
  const col = (n) => rows[0].indexOf(n);
  assert.deepEqual([rows[1][col("手入力Day")], rows[1][col("手入力フェーズ")]], ["", ""]);
  assert.deepEqual([rows[2][col("手入力Day")], rows[2][col("手入力フェーズ")], rows[2][col("周期Day")], rows[2][col("フェーズ")]], ["12", "", "12", "卵胞期"]);
  assert.deepEqual([rows[3][col("手入力Day")], rows[3][col("手入力フェーズ")], rows[3][col("フェーズ")]], ["", "月経期", "月経期"]);
});

// ---------- 公開前の安全確認: 旧端末（v36.3）が schema 10 を上書きしない／往復 ----------

test("旧端末: schema 10 の保存データを v36.3 が開くと読み取り専用になり、Sheets へも送らない（送信は Storage.readOnly で止まる）", async () => {
  const gs = loadAppsScript();
  const c = setupClient();
  c.net.impl = async (_u, o) => readable(gs.post(o.body));
  const s = current(c.env, [skin()]);
  c.env.ls.map.set(c.env.STORAGE_KEY, JSON.stringify(s));
  assert.equal((await c.S.flush({ force: true })).confirmed, true); // 更新した端末が schema 10 を送る
  assert.equal(gs.props.BG_SCHEMA_FLOOR, "11");
  const written = JSON.stringify(gs.snapshot.dataRows());
  // v36.3（fixtures）で同じ保存データを開く → 読み取り専用。保存は false、保存データは変わらない
  const raw = JSON.stringify(s);
  const old = loadV363();
  old.ls.map.set(old.STORAGE_KEY, raw);
  old.Storage.load();
  assert.equal(old.Storage.readOnly, true);
  assert.equal(old.Storage.save({ ...clone(s), schemaVersion: 9 }), false);
  assert.equal(old.ls.getItem(old.STORAGE_KEY), raw);
  assert.deepEqual(old.ls.setCalls.filter((k) => k === old.STORAGE_KEY), [], "保存データへ書き込もうとすらしない");
  // 送信側（v36.4 と同じ js/sheets-sync.js。v36.3 から変更なし）は、読み取り専用のあいだ送らない
  c.env.Storage.readOnly = true;
  const r = await c.S.flush({ force: true });
  assert.equal(r.skipped, "readOnly");
  assert.equal(JSON.stringify(gs.snapshot.dataRows()), written, "Sheets は変わらない");
});

test("旧端末: 更新していない端末（schema 9 のまま）の送信は、Sheets の版の下限 10 で断られ、Sheets は変わらない", async () => {
  const gs = loadAppsScript();
  const mk = () => {
    const c = setupClient();
    c.net.impl = async (_u, o) => readable(gs.post(o.body));
    return c;
  };
  const updated = mk();
  const s10 = current(updated.env, [skin()]);
  updated.env.ls.map.set(updated.env.STORAGE_KEY, JSON.stringify(s10));
  assert.equal((await updated.S.flush({ force: true })).confirmed, true);
  const written = JSON.stringify(gs.snapshot.dataRows());
  const logRows = JSON.stringify(gs.log.rows);
  const stale = mk(); // v36.3 のまま（schema 9）の端末
  const s9 = v9State(stale.env);
  s9.dailyRecords.push({ date: "2030-01-05", weight: 59, comment: "" });
  stale.env.ls.map.set(stale.env.STORAGE_KEY, JSON.stringify(s9));
  stale.clock.t += 60000;
  const r = await stale.S.flush({ force: true });
  assert.notEqual(r.confirmed, true);
  assert.equal(r.serverError, "schema_downgrade");
  assert.equal(JSON.stringify(gs.snapshot.dataRows()), written, "latest_snapshot は変わらない");
  assert.equal(JSON.stringify(gs.log.rows), logRows, "backup_log も変わらない");
});

test("往復: v36.3 が書いた schema 9 のバックアップ（件数欄あり・肌なし）を v36.4 が復元できる。確認は要らず、肌は空になる", () => {
  const env = loadEnv();
  const old = loadV363();
  const s9 = v9State(env);
  const file = old.Backup.serialize(s9, NOW);
  assert.equal(JSON.parse(file).schemaVersion, 9);
  const r = env.Backup.parse(file, null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.state.schemaVersion, 11);
  assert.deepEqual(clone(r.state.skinEntries), []);
  assert.deepEqual(clone(r.summary.mustConfirm), []);
  assert.equal(env.Backup.applyRestore(r.state).ok, true);
  assert.deepEqual(stored(env).skinEntries, []);
});

// ---------- 移行前の控え（preMigration.v9）を消さない ----------
// 方針: 自動削除しない。移行の成功・照合・Sheets 同期・独立バックアップの確認が済むまで保持する。
// 容量が足りないときは移行を中止する（削除による回避はしない）

const PRE_KEY = "bodyGarden.state.preMigration.v9";

// 本体以外のキー（消えていないことの確認用）
function seedOthers(env) {
  const others = {
    "bodyGarden.state.preRestore": '{"x":1}',
    "bodyGarden.state.preRestoreAt": "2030-01-01T00:00:00.000Z",
    "bodyGarden.state.corrupted.1893456000000": "{壊れた控え",
    "bodyGarden.meta.lastBackupAt": "2030-01-01T00:00:00.000Z",
    "bodyGarden.viewPrefs": "{}",
    "otherApp.key": "keep",
  };
  for (const [k, v] of Object.entries(others)) env.ls.map.set(k, v);
  return others;
}
const holds = (env, others) => Object.entries(others).every(([k, v]) => env.ls.getItem(k) === v);

test("控え: 容量不足で preMigration.v9 を書けない → 移行しない。本体は一文字も変わらず、他のキーも消さない", () => {
  const env = loadEnv();
  const raw = JSON.stringify(v9State(env));
  env.ls.map.set(env.STORAGE_KEY, raw);
  const others = seedOthers(env);
  env.ls.failSetKeys.add(PRE_KEY);
  const loaded = env.Storage.load();
  assert.equal(env.Storage.readOnly, true);
  assert.equal(env.Storage.readOnlyReason, "preMigrationBackupFailed");
  assert.equal(env.ls.getItem(env.STORAGE_KEY), raw, "本体は一文字も変わらない");
  assert.equal(JSON.parse(env.ls.getItem(env.STORAGE_KEY)).schemaVersion, 9);
  assert.equal(env.ls.getItem(PRE_KEY), null);
  assert.ok(holds(env, others), "削除で空きを作らない（他のキーはそのまま）");
  assert.equal(env.ls.setCalls.filter((k) => k === env.STORAGE_KEY).length, 0, "本体へ書き込もうとしない");
  assert.equal(loaded.schemaVersion, 11, "メモリ上だけで使う（保存しない）");
  assert.equal(env.Storage.save(loaded), false);
  assert.equal(env.ls.getItem(env.STORAGE_KEY), raw);
  // 容量が空いたら、次の起動でやり直せる
  env.ls.failSetKeys.clear();
  env.Storage.readOnly = false;
  env.Storage.readOnlyReason = null;
  env.Storage.load();
  assert.equal(env.Storage.readOnly, false);
  assert.equal(env.ls.getItem(PRE_KEY), raw);
  assert.equal(JSON.parse(env.ls.getItem(env.STORAGE_KEY)).schemaVersion, 11);
});

test("控え: 控えは書けたが本体の保存に失敗 → 読み取り専用（migrationSaveFailed）。本体は移行前のまま、控えは残り、次の起動でやり直せる", () => {
  const env = loadEnv();
  const raw = JSON.stringify(v9State(env));
  env.ls.map.set(env.STORAGE_KEY, raw);
  const others = seedOthers(env);
  env.ls.failSetKeys.add(env.STORAGE_KEY);
  env.Storage.load();
  assert.equal(env.Storage.readOnly, true);
  assert.equal(env.Storage.readOnlyReason, "migrationSaveFailed");
  assert.equal(env.ls.getItem(env.STORAGE_KEY), raw, "本体は移行前のまま");
  assert.equal(env.ls.getItem(PRE_KEY), raw, "控えは残る");
  assert.ok(holds(env, others));
  // 次の起動（同じ localStorage）。容量が空いたら成功し、控えは変わらない
  env.ls.failSetKeys.clear();
  env.Storage.readOnly = false;
  env.Storage.readOnlyReason = null;
  env.Storage.load();
  assert.equal(env.Storage.readOnly, false);
  assert.equal(JSON.parse(env.ls.getItem(env.STORAGE_KEY)).schemaVersion, 11);
  assert.equal(env.ls.getItem(PRE_KEY), raw, "控えは一文字も変わらない");
  // 控えが既にあるときは上書きしない（やり直しの途中で本体が変わっていても、最初の控えを守る）
  const env2 = loadEnv();
  const raw2 = JSON.stringify(v9State(env2));
  env2.ls.map.set(env2.STORAGE_KEY, raw2);
  env2.ls.map.set(PRE_KEY, "最初の控え");
  env2.Storage.load();
  assert.equal(env2.ls.getItem(PRE_KEY), "最初の控え");
});

test("控え: 移行成功後の通常操作（記録・保存・Sheets 同期・書き出し・復元・復元前に戻す）でも、preMigration.v9 は一文字も変わらず残る", async () => {
  const gs = loadAppsScript();
  const c = setupClient();
  c.net.impl = async (_u, o) => readable(gs.post(o.body));
  const env = c.env;
  env.Backup._today = () => "2030-04-20";
  const raw = JSON.stringify(v9State(env));
  env.ls.map.set(env.STORAGE_KEY, raw);
  const state = env.Storage.load();
  assert.equal(env.Storage.readOnly, false);
  assert.equal(env.ls.getItem(PRE_KEY), raw);
  const same = () => assert.equal(env.ls.getItem(PRE_KEY), raw, "preMigration.v9 が変わった");
  // 記録の追加・保存
  const r = env.get("BowelLogic").add(state, { date: "2026-10-10", time: "07:30", kind: "normal" }, new Date(2026, 9, 12));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(env.Storage.save(state), true);
  env.get("SkinLogic").add(state, { date: "2026-10-10", total: 70 }, new Date(2026, 9, 12));
  assert.equal(env.Storage.save(state), true);
  same();
  // Sheets 同期（モック）
  assert.equal((await c.S.flush({ force: true })).confirmed, true);
  same();
  // 独立バックアップの書き出し
  const file = env.Backup.serialize(state, NOW);
  env.Backup.setLastBackupAt(new Date().toISOString());
  same();
  // 復元（別の内容に置き換える）→ 復元前に戻す → もう一度戻す
  const other = clone(state);
  other.bowelEntries = [];
  const parsed = env.Backup.parse(env.Backup.serialize(other, NOW), state);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.equal(env.Backup.applyRestore(parsed.state).ok, true);
  same();
  assert.equal(env.Backup.rollbackToPreRestore().ok, true);
  same();
  assert.equal(env.Backup.rollbackToPreRestore().ok, true);
  same();
  // 書き出したファイルからの復元
  const again = env.Backup.parse(file, null);
  assert.equal(again.ok, true);
  assert.equal(env.Backup.applyRestore(again.state).ok, true);
  same();
  // 起動し直し（同じ localStorage で再度 load）
  env.Storage.load();
  same();
  assert.ok(env.ls.setCalls.length > 0);
});

test("控え（静的）: js/*.js で preMigration を扱うのは storage.js の load() の作成処理だけ。削除・上書き・切り詰めの経路は無い", () => {
  const dir = path.join(ROOT, "js");
  const hits = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".js"))) {
    fs.readFileSync(path.join(dir, f), "utf8").split("\n").forEach((line, i) => {
      if (/preMigration/.test(line) && !line.trim().startsWith("//")) hits.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  const code = hits.filter((h) => !h.startsWith("storage.js:"));
  // storage.js の作成処理（getItem が null のときだけ setItem）以外に、preMigration を removeItem / setItem の対象にしていない
  for (const h of hits) assert.doesNotMatch(h, /removeItem|\.clear\(/, h);
  const storage = hits.filter((h) => h.startsWith("storage.js:"));
  assert.ok(storage.some((h) => /const backupKey = `\$\{STORAGE_KEY\}\.preMigration\.v\$\{storedVersion\}`/.test(h)));
  assert.ok(storage.some((h) => /preMigrationBackupFailed/.test(h)));
  // ほかのファイルは「読み取り専用の集計・文言」のみ（ui-backup.js: 容量の表示・帯の文言）
  for (const h of code) {
    assert.match(h.split(": ").slice(1).join(": "), /startsWith\(`\$\{STORAGE_KEY\}\.preMigration\.`\)|preMigration: 0|\["データ形式の更新前の控え"|preMigrationBackupFailed:|u\.preMigration|group = "preMigration"/, `想定外の preMigration の扱い: ${h}`);
  }
  // 削除する処理（removeItem・clear）は、決まったキーだけが対象
  // v36.9.0: 健診の2か所は、書き込みに失敗したとき健診のキー（bgHealth.*）を元の「無し」に戻すだけ
  const src = (f) => fs.readFileSync(path.join(dir, f), "utf8");
  const removes = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".js"))) {
    src(f).split("\n").forEach((line, i) => {
      if (/localStorage\.(removeItem|clear)\(|storage\.(removeItem|clear)\(/.test(line) && !/sessionStorage/.test(line)) removes.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  for (const r of removes) assert.match(r, /^(backup\.js:\d+: .*(PRE_RESTORE_KEY|PRE_RESTORE_AT_KEY|STORAGE_KEY)|sheets-sync\.js:\d+: localStorage\.removeItem\(k\)|health-store\.js:\d+: if \(prev === null\) localStorage\.removeItem\(key\);$|health-backup\.js:\d+: if \(prevPre === null\) localStorage\.removeItem\(store\.PRE_KEY\);$)/, `削除の対象を確認: ${r}`);
  assert.equal(removes.filter((r) => /\.clear\(/.test(r)).length, 0, "localStorage 全消去は無い");
  // Sheets 連携が消すのは META のキーだけ（bodyGarden.meta.sheets.*）で、本体や控えの名前を含まない
  const env = loadEnv();
  const meta = JSON.parse(JSON.stringify(vm.runInContext(fs.readFileSync(path.join(dir, "sheets-sync.js"), "utf8") + "\nSheetsSync.META", vm.createContext({ localStorage: new FakeStorage(), console, TextEncoder, Date, JSON, Math, STORAGE_KEY: env.STORAGE_KEY, Storage: {}, Backup: {}, SCHEMA_VERSION: 10, APP_VERSION: "x", window: {}, document: {}, navigator: {} }))));
  for (const v of Object.values(meta)) assert.ok(String(v).startsWith("bodyGarden.meta."), String(v));
});
