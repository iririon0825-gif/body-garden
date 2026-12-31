// v36.7.3: schema 11（肌の測定元・ケアの入れ物）。すべて架空の値。
// tests/fixtures/*-v36.7.2.js は d5f5e2c（本番 v36.7.2、schema 10）の data / storage / backup の写し

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const helpers = require("./helpers");
const { sampleState, clone, FakeStorage } = helpers;
const P = require("./paste-helpers");
const { setupClient, readable, loadAppsScript, ROOT } = require("./sheets-helpers");

const AT = "2030-02-01T09:00:00.000Z";
const NOW = new Date(2030, 3, 20, 12, 0, 0);
const loadEnv = () => {
  const env = helpers.loadEnv();
  env.Backup._today = () => "2030-04-20";
  return env;
};
const vals = (o = {}) => ({ total: 70, skinAge: 30, shimi: 60, shiwa: 60, kime: 60, suibun: 60, kusumi: 60, keana: 60, danryoku: 60, hariShita: 60, hariUe: 60, ...o });
const skin = (id, date, o = {}) => ({ id, date, ...vals(), memo: "", override: null, source: "app", externalKey: null, createdAt: AT, updatedAt: AT, ...o });
const source = (id, name, o = {}) => ({ id, name, method: "ai_photo", isDefault: false, status: "active", createdAt: AT, updatedAt: AT, ...o });
function state11(env, extra = {}) {
  const s = clone(sampleState(env));
  s.measureSources = [source(1, "架空診断A"), source(2, "架空診断B")];
  s.skinEntries = [skin(1, "2030-02-10", { measureSourceId: 1 }), skin(2, "2030-02-11", { measureSourceId: 2 }), skin(3, "2030-02-12")];
  return Object.assign(s, extra);
}
function state10(env) {
  const s = clone(sampleState(env));
  for (const k of ["careItems", "careEvents", "measureSources"]) delete s[k];
  s.skinEntries = [skin(1, "2030-02-10")];
  s.schemaVersion = 10;
  return s;
}
const put = (env, s) => env.ls.map.set(env.STORAGE_KEY, typeof s === "string" ? s : JSON.stringify(s));
const stored = (env) => JSON.parse(env.ls.getItem(env.STORAGE_KEY));
const preKeys = (env) => [...env.ls.map.keys()].filter((k) => k.includes("preMigration.v10"));

// ---------- 移行 ----------

test("v10 → v11: 空の3項目を足すだけ。肌の記録に測定元は足さず、移行前の生データが残る。2回通しても同じ", () => {
  const env = loadEnv();
  const before = state10(env);
  const raw = JSON.stringify(before);
  put(env, raw);
  env.Storage.load();
  const after = stored(env);
  assert.equal(after.schemaVersion, 11);
  for (const k of Object.keys(before)) if (k !== "schemaVersion") assert.deepEqual(after[k], before[k], k);
  for (const k of ["careItems", "careEvents", "measureSources"]) assert.deepEqual(after[k], []);
  assert.equal("measureSourceId" in after.skinEntries[0], false);
  assert.equal(env.ls.getItem(preKeys(env)[0]), raw);
  const once = env.ls.getItem(env.STORAGE_KEY);
  env.Storage.load();
  assert.equal(env.ls.getItem(env.STORAGE_KEY), once);
});

test("移行の控え: 前の控えと今の内容が違うときは、古い控えを残して別のキーにも退避する", () => {
  const env = loadEnv();
  const key = `${env.STORAGE_KEY}.preMigration.v10`;
  env.ls.map.set(key, '{"schemaVersion":10,"old":true}');
  const raw = JSON.stringify(state10(env));
  put(env, raw);
  env.Storage.load();
  assert.equal(env.ls.getItem(key), '{"schemaVersion":10,"old":true}');
  assert.equal(preKeys(env).length, 2);
  assert.equal(env.ls.getItem(preKeys(env).find((k) => k !== key)), raw);
});

test("移行: 新しい一覧が配列でない・控えが書けないときは、保存データを変えず読み取り専用", () => {
  for (const make of [(env) => ({ ...state10(env), measureSources: {} }), (env) => (env.ls.failAllSet = true) && state10(env)]) {
    const env = loadEnv();
    const s = make(env);
    const raw = JSON.stringify(s);
    env.ls.map.set(env.STORAGE_KEY, raw);
    env.Storage.load();
    assert.equal(env.Storage.readOnly, true);
    assert.equal(env.ls.getItem(env.STORAGE_KEY), raw);
  }
});

// ---------- 登録先の漏れ ----------

test("初期状態の配列は、バックアップの件数・既知の項目・表示名のすべてに登録されている", () => {
  const env = loadEnv();
  const state = env.get("createDefaultState()");
  const lists = Object.keys(state).filter((k) => Array.isArray(state[k]));
  const B = env.Backup;
  for (const k of lists) {
    assert.ok(B.KNOWN_TOP_KEYS.includes(k), `KNOWN_TOP_KEYS: ${k}`);
    assert.ok(k in B.counts(state), `COUNT_KEYS: ${k}`);
  }
  const ui = fs.readFileSync(path.join(ROOT, "js", "ui-backup.js"), "utf8");
  const tool = fs.readFileSync(path.join(ROOT, "tools", "sheets-check.html"), "utf8");
  for (const k of ["careItems", "careEvents", "measureSources"]) {
    for (const name of ["OPTIONAL_COUNT_KEYS", "LOST_KEYS"]) assert.ok(B[name].includes(k), `${name}: ${k}`);
    assert.ok(B.LIST_LABELS[k], `LIST_LABELS: ${k}`);
    assert.ok(env.get("RecordLogic").KEYS.includes(k), `RecordLogic.KEYS: ${k}`);
    assert.ok(ui.includes(`${k}:`), `COUNT_LABELS: ${k}`);
    assert.ok(tool.includes(`"${k}"`), `sheets-check: ${k}`);
  }
});

// ---------- バックアップと復元 ----------

test("v11 の書き出し → 読み込みで、測定元と指定が一致する", () => {
  const env = loadEnv();
  const s = state11(env);
  const r = env.Backup.parse(env.Backup.serialize(s), s);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(clone(r.state.measureSources), s.measureSources);
  assert.deepEqual(clone(r.state.skinEntries), s.skinEntries);
  assert.equal(r.summary.freshness.older, false);
});

test("測定元が外れる・変わる復元は、記録の件数が同じでも確認が必要", () => {
  const env = loadEnv();
  const cur = state11(env);
  const inc = clone(cur);
  delete inc.skinEntries[0].measureSourceId;
  inc.skinEntries[1].measureSourceId = 1;
  assert.equal(env.Backup.lostRecords(inc, cur).skinSource, 2);
  const r = env.Backup.parse(env.Backup.serialize(inc), cur);
  assert.equal(r.summary.freshness.older, true);
  assert.match(r.summary.freshness.reasons.join(), /測定元の指定が外れる・変わる肌の記録のうち2件/);
});

test("v10 のバックアップは復元できて、測定元が空になることを知らせる", () => {
  const env = loadEnv();
  const old = state10(env);
  const text = JSON.stringify({ app: env.Backup.APP_ID, kind: env.Backup.KIND, formatVersion: 1, schemaVersion: 10, exportedAt: AT, counts: env.Backup.counts(old), state: old });
  const r = env.Backup.parse(text, state11(env));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.warnings.some((w) => w.includes("肌の測定元とケアの項目がありません")));
  assert.equal(r.summary.freshness.older, true);
});

test("参照切れ・知らない選択肢は警告にして値を保つ。型の間違い・id の重複はエラー", () => {
  const env = loadEnv();
  const s = state11(env);
  s.skinEntries[2].measureSourceId = 99;
  s.careItems = [{ id: 1, name: "架空の品", category: "future-kind", purpose: "", memo: "", referenceEventId: 7, status: "active", createdAt: AT, updatedAt: AT }];
  s.careEvents = [{ id: 1, itemId: 5, type: "start", date: null, frequency: null, dryness: null, irritation: null, memo: "", createdAt: AT, updatedAt: AT }];
  const r = env.Backup.parse(env.Backup.serialize(s), null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.state.skinEntries[2].measureSourceId, 99);
  assert.equal(r.warnings.filter((w) => /見つかりません|選択肢にありません/.test(w)).length, 4);
  for (const bad of [(x) => (x.measureSources[1].id = 1), (x) => (x.skinEntries[0].measureSourceId = "1"), (x) => (x.careEvents[0].date = "2030-02-30")]) {
    const b = clone(s);
    bad(b);
    assert.equal(env.Backup.parse(env.Backup.serialize(b), null).ok, false);
  }
});

// ---------- 旧版（v36.7.2）との競合 ----------

function loadOld() {
  const ls = new FakeStorage();
  const ctx = vm.createContext({ localStorage: ls, console: { log() {}, warn() {}, error() {} }, TextEncoder });
  const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
  for (const f of ["tests/fixtures/data-v36.7.2.js", "js/calc.js", "tests/fixtures/storage-v36.7.2.js", "js/stock-logic.js", "tests/fixtures/backup-v36.7.2.js"]) vm.runInContext(read(f), ctx, { filename: f });
  const get = (e) => vm.runInContext(e, ctx);
  return { ls, get, Backup: get("Backup"), Storage: get("Storage"), STORAGE_KEY: get("STORAGE_KEY") };
}

test("v36.7.2（schema 10）は、v11 の保存データとファイルを書き換えない", () => {
  const env = loadEnv();
  const raw = JSON.stringify(state11(env));
  const old = loadOld();
  assert.equal(old.get("SCHEMA_VERSION"), 10);
  old.ls.map.set(old.STORAGE_KEY, raw);
  old.Storage.load();
  assert.equal(old.Storage.readOnly, true);
  assert.equal(old.Storage.save({ ...JSON.parse(raw), schemaVersion: 10 }), false);
  assert.equal(old.ls.getItem(old.STORAGE_KEY), raw);
  const parsed = old.Backup.parse(env.Backup.serialize(JSON.parse(raw)), null);
  assert.equal(parsed.code, "NEWER_SCHEMA");
});

// ---------- 入力経路 ----------

function setup() {
  const env = loadEnv();
  const s = state11(env, { skinEntries: [], measureSources: [] });
  put(env, s);
  const Src = env.get("SkinSources");
  const Skin = env.get("SkinLogic");
  return { env, s, Src, Skin };
}

test("測定元の登録: 同じ名前は断り、初期値は1つ。非表示にしても番号を使い回さない", () => {
  const { s, Src } = setup();
  assert.equal(Src.add(s, { name: "架空A", method: "ai_photo", isDefault: true }, NOW).ok, true);
  assert.equal(Src.add(s, { name: "架空A", method: "self" }, NOW).code, "DUPLICATE_NAME");
  assert.equal(Src.add(s, { name: "架空B", method: "self", isDefault: true }, NOW).ok, true);
  assert.deepEqual(clone(s.measureSources.map((m) => m.isDefault)), [false, true]);
  Src.setArchived(s, 2, true, NOW);
  assert.equal(Src.defaultId(s), null);
  s.skinEntries = [skin(1, "2030-02-10", { measureSourceId: 7 })];
  assert.equal(Src.add(s, { name: "架空C", method: "other" }, NOW).entry.id, 8, "記録が参照している番号は使わない");
});

test("追加と編集: 指定した測定元が入り、ほかの項目の編集では変わらず、不明に戻せる。存在しない測定元は断る", () => {
  const { s, Src, Skin } = setup();
  Src.add(s, { name: "架空A", method: "ai_photo" }, NOW);
  assert.equal(Skin.add(s, { date: "2030-02-10", total: 70, measureSourceId: 9 }, NOW).code, "INVALID_SOURCE");
  const e = Skin.add(s, { date: "2030-02-10", total: 70, measureSourceId: 1 }, NOW).entry;
  assert.equal(e.measureSourceId, 1);
  const unknown = Skin.add(s, { date: "2030-02-11", total: 70, measureSourceId: null }, NOW).entry;
  assert.equal("measureSourceId" in unknown, false);
  const ref = (x) => ({ id: x.id, createdAt: x.createdAt, updatedAt: x.updatedAt });
  const memo = Skin.edit(s, ref(e), { memo: "架空" }, NOW).entry;
  assert.equal(memo.measureSourceId, 1);
  const cleared = Skin.edit(s, ref(memo), { measureSourceId: null }, NOW);
  assert.equal(cleared.unchanged, undefined);
  assert.equal("measureSourceId" in cleared.entry, false);
  assert.equal("measureSourceId" in s.skinEntries[1], false, "対象外の記録は変わらない");
});

function paste(sourceId, replaceExisting) {
  const t = P.setupPaste();
  t.s.measureSources = [source(1, "架空A"), source(2, "架空B")];
  if (replaceExisting !== undefined) t.s.skinEntries[0] = { ...t.s.skinEntries[0], measureSourceId: replaceExisting };
  t.env.ls.map.set(t.env.STORAGE_KEY, JSON.stringify(t.s));
  t.raw = t.env.ls.map.get(t.env.STORAGE_KEY);
  const date = replaceExisting === undefined ? "2031-10-01" : t.s.skinEntries[0].date;
  let row = P.srow(0, date, 7, sourceId === null ? {} : { measureSourceId: sourceId });
  if (replaceExisting !== undefined) {
    const final = { ...t.PL._skinFinal(row, P.NOW), measureSourceId: sourceId };
    const entry = t.s.skinEntries[0];
    row = { ...row, action: "replace", target: clone(t.PL._ref(entry)), confirmed: t.PL.confirmationOf(entry, final), cleared: clone(t.PL.clearedKeys(entry, final)) };
  }
  const made = t.PL.makeSkinPlan(t.s, { text: P.skinText([row]), rows: [P.strip(row)], ...(replaceExisting === undefined ? {} : { backupText: t.env.Backup.serialize(t.s) }) }, P.NOW, replaceExisting === undefined ? [t.raw] : [t.raw, t.raw]);
  assert.equal(made.ok, true, JSON.stringify(made));
  return { t, plan: made.plan };
}

test("貼り付けの追加と取り消し: 選んだ測定元が入り、不明のときは項目を持たない", () => {
  for (const id of [2, null]) {
    const { t, plan } = paste(id);
    const before = clone(t.s.skinEntries);
    const r = t.env.IL.commit(t.s, plan);
    assert.equal(r.ok, true, JSON.stringify(r));
    const added = t.s.skinEntries[t.s.skinEntries.length - 1];
    assert.equal(added.measureSourceId, id === null ? undefined : id);
    assert.deepEqual(clone(t.s.skinEntries.slice(0, before.length)), before);
  }
});

test("貼り付けの置き換え: 値と測定元が一緒に変わり、前の測定元は残らない", () => {
  for (const [from, to] of [[1, 2], [1, null]]) {
    const { t, plan } = paste(to, from);
    const r = t.env.IL.commit(t.s, plan);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(t.s.skinEntries[0].measureSourceId, to === null ? undefined : to);
    assert.equal("measureSourceId" in t.s.skinEntries[0], to !== null);
  }
});

test("貼り付け: 存在しない測定元は断り、何も書かない", () => {
  const { t, plan } = paste(9);
  const r = t.env.IL.commit(t.s, plan);
  assert.equal(r.ok, false);
  assert.equal(t.env.ls.map.get(t.env.STORAGE_KEY), t.raw);
});

test("CSV: 肌の全項目に測定元の列が付く。通常の肌CSVの列は変わらない", () => {
  const env = loadEnv();
  const s = state11(env);
  const Csv = env.get("CsvLogic");
  const full = Csv.buildSkinFull(s, NOW);
  assert.equal(full.headers.at(-1), "測定元");
  assert.deepEqual(clone(full.rows.map((r) => r.at(-1))), ["架空診断A", "架空診断B", "不明"]);
  assert.equal(Csv.buildSkin(s, NOW).headers.includes("測定元"), false);
});

// ---------- 比較の分離 ----------

test("比較: 違う測定元は一緒にならない。不明は、含めると指定したときだけ一緒になる", () => {
  const env = loadEnv();
  const s = state11(env);
  const Src = env.get("SkinSources");
  const ids = (x) => clone(x.skinEntries.map((e) => e.id));
  assert.deepEqual(clone(Src.keys(s, s.skinEntries)), ["unknown", "2", "1"]);
  assert.deepEqual(ids(Src.scoped(s, "1")), [1]);
  assert.deepEqual(ids(Src.scoped(s, "1", true)), [1, 3]);
  assert.deepEqual(ids(Src.scoped(s, "unknown")), [3]);
  assert.equal(s.skinEntries.length, 3, "元の状態は変えない");
  const all = state11(env, { skinEntries: [skin(1, "2030-02-10")] });
  assert.equal(Src.scoped(all, "unknown"), all);
});

// ---------- Sheets ----------

test("Sheets: 版が上がる送信で控えが残り、新しい一覧と測定元が往復で一致する。以後の v10 は拒否（架空データ・偽のシート）", async () => {
  const gs = loadAppsScript();
  const c = setupClient();
  c.net.impl = async (_u, o) => readable(gs.post(o.body));
  const env = c.env;
  env.Backup._today = () => "2030-04-20";
  const s = state11(env);
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  assert.equal((await c.S.flush({ force: true })).confirmed, true);
  assert.equal(gs.props.BG_SCHEMA_FLOOR, "11");
  const rows = gs.snapshot.dataRows().map((r) => ({ key: r[0], chunk_index: Number(r[1]), chunk_count: Number(r[2]), json_chunk: r[3] }));
  const back = c.S.reconstruct(rows).state;
  assert.deepEqual(clone(back), s);
  assert.equal(env.Backup.parse(env.Backup.serialize(back), null).ok, true);
  const old = clone(s);
  old.schemaVersion = 10;
  for (const k of ["careItems", "careEvents", "measureSources"]) delete old[k];
  const written = JSON.stringify(gs.snapshot.dataRows());
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(old));
  const r = await c.S.flush({ force: true });
  assert.notEqual(r.confirmed, true);
  assert.equal(JSON.stringify(gs.snapshot.dataRows()), written);
});

test("Sheets: v10 → v11 の送信の前にできる控えタブから、v10 の内容を復元用ファイルに戻せる", async () => {
  const gs = loadAppsScript();
  const c = setupClient();
  c.net.impl = async (_u, o) => readable(gs.post(o.body));
  const env = c.env;
  env.Backup._today = () => "2030-04-20";
  const before = state10(env);
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(before));
  assert.equal((await c.S.flush({ force: true })).confirmed, true);
  env.Storage.load(); // 移行
  c.clock.t += 60000;
  assert.equal((await c.S.flush({ force: true })).confirmed, true);
  assert.equal(gs.book.copies.length, 1);
  const copy = gs.book.copies[0];
  const rows = (copy.dataRows ? copy.dataRows() : copy.rows).map((r) => ({ key: r[0], chunk_index: Number(r[1]), chunk_count: Number(r[2]), json_chunk: r[3] }));
  const kept = c.S.reconstruct(rows).state;
  assert.deepEqual(clone(kept), before);
  const parsed = env.Backup.parse(env.Backup.serialize(kept), null);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.equal(parsed.state.schemaVersion, 11);
});

// ---------- 重複の判定 ----------

function classify(existingSource, pasteSource, date) {
  const t = P.setupPaste();
  t.s.measureSources = [source(1, "架空A"), source(2, "架空B")];
  const row = P.srow(0, "2031-10-01", 7, pasteSource === null ? {} : { measureSourceId: pasteSource });
  const final = t.PL._skinFinal(row, P.NOW);
  const entry = { id: 50, date: date || "2031-10-01", ...final.values, memo: final.memo, override: null, source: "import", externalKey: t.PL.SKIN_PREFIX + final.base + ":1", createdAt: AT, updatedAt: AT };
  if (existingSource !== null) entry.measureSourceId = existingSource;
  t.s.skinEntries = [entry];
  return t.PL.classifySkin(t.s, [row], P.NOW)[0];
}

test("重複: 同じ測定元（不明どうしを含む）の同じ内容だけが登録済み", () => {
  for (const src of [1, null]) assert.equal(classify(src, src).status, "registered", String(src));
});

test("重複: 測定元が違えば、同じ内容でも別の記録として追加できる。不明は推測でまとめない", () => {
  for (const [have, paste] of [[1, 2], [null, 1], [1, null]]) {
    const c = classify(have, paste);
    assert.equal(c.status, "sameDay", `${have}→${paste}`);
    assert.ok(c.allowed.includes("addAnother"), `${have}→${paste}`);
    assert.equal(classify(have, paste, "2031-09-01").status, "new", "日付が違えば、日付違いの同じ内容にもしない");
  }
});

test("重複: 別の測定元で追加すると2件になり、元の記録は変わらない", () => {
  const t = P.setupPaste();
  t.s.measureSources = [source(1, "架空A"), source(2, "架空B")];
  const first = P.srow(0, "2031-10-01", 7, { measureSourceId: 1 });
  const run = (row) => {
    t.env.ls.map.set(t.env.STORAGE_KEY, JSON.stringify(t.s));
    const made = t.PL.makeSkinPlan(t.s, { text: P.skinText([row]), rows: [P.strip(row)] }, P.NOW, [t.env.ls.map.get(t.env.STORAGE_KEY)]);
    assert.equal(made.ok, true, JSON.stringify(made));
    const r = t.env.IL.commit(t.s, made.plan);
    assert.equal(r.ok, true, JSON.stringify(r));
  };
  const count = t.s.skinEntries.length;
  run(first);
  const kept = clone(t.s.skinEntries);
  run({ ...first, measureSourceId: 2, action: "addAnother" });
  assert.equal(t.s.skinEntries.length, count + 2);
  assert.deepEqual(clone(t.s.skinEntries.slice(0, count + 1)), kept);
  assert.equal(t.s.skinEntries.at(-1).measureSourceId, 2);
});
