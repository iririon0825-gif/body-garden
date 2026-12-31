// v36.0 S1・S2: schema 8 → 9（排便・「なし」の宣言・プラセンタ）の移行、保存容量、復元、同期の往復。すべてダミー。
// 設計：body-garden-docs/v36.0-design-draft.md

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const nodeCrypto = require("node:crypto");
const { loadEnv, sampleState, clone } = require("./helpers");
const { setupClient, readable, loadAppsScript, SNAPSHOT_HEADER, LOG_HEADER, ROOT } = require("./sheets-helpers");

const V9 = ["bowelEntries", "dayMarks", "placentaEntries"];
const AT = "2026-10-01T09:00:00.000Z";

// 公開中の版（v35.4）が保存している形: 17項目
function v8State(env) {
  const s = clone(sampleState(env));
  for (const k of [...V9, "skinEntries", "careItems", "careEvents", "measureSources"]) delete s[k];
  s.schemaVersion = 8;
  return s;
}

const bowel = (o = {}) => ({ id: 1, date: "2026-10-02", time: "07:30", kind: "normal", residual: null, memo: "", createdAt: AT, updatedAt: AT, ...o });
const mark = (o = {}) => ({ id: 1, date: "2026-10-03", type: "noBowel", createdAt: AT, ...o });
const placenta = (o = {}) => ({ id: 1, date: "2026-10-04", time: null, productName: "ラエンネック", ampoules: 2, memo: "", source: "app", externalKey: null, createdAt: AT, updatedAt: AT, ...o });

function v9State(env) {
  const s = sampleState(env);
  s.bowelEntries = [bowel(), bowel({ id: 2, kind: "diarrhea", residual: true, memo: "引用符 \" , と\n改行 🌿" })];
  s.dayMarks = [mark(), mark({ id: 2, type: "noProteinSupplement" })];
  s.placentaEntries = [placenta(), placenta({ id: 2, source: "import", externalKey: "skinlog:2026-09-01:1", ampoules: 3, note2: "知らない項目" })];
  return clone(s);
}

const put = (env, s) => env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
const stored = (env) => JSON.parse(env.ls.getItem(env.STORAGE_KEY));

// 保存領域の上限（文字数。キー＋値）を再現する
function limit(env, quota) {
  const ls = env.ls;
  const set = ls.setItem.bind(ls);
  ls.setItem = (k, v) => {
    let total = k.length + String(v).length;
    for (const [key, val] of ls.map) if (key !== k) total += key.length + val.length;
    if (total > quota) throw new Error("QuotaExceededError (fake)");
    set(k, v);
  };
}
const used = (env) => [...env.ls.map].reduce((n, [k, v]) => n + k.length + v.length, 0);

// ---------- 移行 ----------

test("v8 → 現行（v10）: 既存の17項目は schemaVersion 以外そのまま。空の4項目が増え、移行前の生データが残る", () => {
  const env = loadEnv();
  const before = v8State(env);
  const raw = JSON.stringify(before);
  env.ls.map.set(env.STORAGE_KEY, raw);
  const s = env.Storage.load();
  assert.equal(env.Storage.readOnly, false);
  const after = stored(env);
  assert.equal(Object.keys(before).length, 17);
  assert.equal(Object.keys(after).length, 24);
  for (const k of Object.keys(before)) if (k !== "schemaVersion") assert.deepEqual(after[k], before[k], k);
  assert.equal(after.schemaVersion, 11);
  for (const k of [...V9, "skinEntries"]) assert.deepEqual(after[k], []);
  assert.deepEqual(clone(s), after);
  assert.equal(env.ls.getItem(`${env.STORAGE_KEY}.preMigration.v8`), raw);
});

test("移行を繰り返しても同じ結果になり、2回目の起動は何も書かない", () => {
  const env = loadEnv();
  const raw = JSON.stringify(v8State(env));
  env.ls.map.set(env.STORAGE_KEY, raw);
  env.Storage.load();
  const once = env.ls.getItem(env.STORAGE_KEY);
  env.ls.setCalls.length = 0;
  env.Storage.load();
  assert.equal(env.ls.getItem(env.STORAGE_KEY), once);
  assert.deepEqual(env.ls.setCalls, []);
  // 退避より後に同じ v8 からやり直しても、同じ結果（id や日時を作らない）
  env.ls.map.set(env.STORAGE_KEY, raw);
  env.Storage.load();
  assert.equal(env.ls.getItem(env.STORAGE_KEY), once);
});

test("v1 からの連鎖でも現行（v10）まで進む。既にある3項目の中身は残す", () => {
  const env = loadEnv();
  const migrated = env.Storage.migrate({ schemaVersion: 1, dailyRecords: [], injections: [] }, { strict: true });
  assert.equal(migrated.schemaVersion, 11);
  const s = v8State(env);
  s.bowelEntries = [bowel()];
  put(env, s);
  env.Storage.load();
  assert.deepEqual(stored(env).bowelEntries, [bowel()]);
});

test("移行できない形（配列でない値・移行関数の欠落）は、何も書き換えずに読み取り専用", () => {
  for (const breakIt of [(env, s) => (s.dayMarks = { a: 1 }), (env) => env.get("delete MIGRATIONS[8]")]) {
    const env = loadEnv();
    const s = v8State(env);
    breakIt(env, s);
    const raw = JSON.stringify(s);
    env.ls.map.set(env.STORAGE_KEY, raw);
    env.Storage.load();
    assert.equal(env.Storage.readOnlyReason, "migrationFailed");
    assert.equal(env.ls.getItem(env.STORAGE_KEY), raw);
    assert.equal(env.Storage.save(s), false);
  }
});

test("同じ版（v9）: 3項目が無ければ補い、配列でなければ上書きしない", () => {
  const env = loadEnv();
  const s = v9State(env);
  delete s.bowelEntries;
  s.dayMarks = null;
  put(env, s);
  env.Storage.load();
  assert.deepEqual(stored(env).bowelEntries, []);
  assert.deepEqual(stored(env).dayMarks, []);
  assert.equal(stored(env).placentaEntries.length, 2);

  const env2 = loadEnv();
  const broken = v9State(env2);
  broken.placentaEntries = "x";
  const raw = JSON.stringify(broken);
  env2.ls.map.set(env2.STORAGE_KEY, raw);
  env2.Storage.load();
  assert.equal(env2.Storage.readOnlyReason, "migrationFailed");
  assert.equal(env2.ls.getItem(env2.STORAGE_KEY), raw);
});

// ---------- 保存容量 ----------

test("移行時の使用量の最大は「移行前の全体 + 本体とほぼ同じ大きさの控え + 数十文字」。足りなくても元のデータは残る", () => {
  const probe = loadEnv();
  const s = v8State(probe);
  s.dailyRecords = Array.from({ length: 800 }, (_, i) => ({ date: new Date(Date.UTC(2023, 0, 1 + i)).toISOString().slice(0, 10), weight: 60, comment: "あ".repeat(40) }));
  const raw = JSON.stringify(s);
  probe.ls.map.set(probe.STORAGE_KEY, raw);
  const before = used(probe);
  probe.Storage.load();
  const after = used(probe);
  const added = after - before;
  const backupKey = `${probe.STORAGE_KEY}.preMigration.v8`;
  assert.ok(added > raw.length && added < raw.length + backupKey.length + 200, `増分 ${added}`);

  for (const [quota, reason] of [
    [after, null],
    [after - 1, "migrationSaveFailed"],
    [before + backupKey.length + raw.length - 1, "preMigrationBackupFailed"],
    [before, "preMigrationBackupFailed"],
  ]) {
    const env = loadEnv();
    env.ls.map.set(env.STORAGE_KEY, raw);
    limit(env, quota);
    const state = env.Storage.load();
    assert.equal(env.Storage.readOnlyReason, reason, `quota=${quota}`);
    assert.equal(state.schemaVersion, 11);
    if (reason) {
      assert.equal(env.ls.getItem(env.STORAGE_KEY), raw, "保存データは移行前のまま");
      assert.equal(env.Storage.save(state), false);
      // 画面上の内容は、書き出せば復元できる
      assert.equal(env.Backup.parse(env.Backup.serialize(state), null).ok, true);
    }
  }
});

test("移行の保存に失敗しても、次の起動（空きができた後）でやり直せる", () => {
  const env = loadEnv();
  const raw = JSON.stringify(v8State(env));
  env.ls.map.set(env.STORAGE_KEY, raw);
  env.ls.failSetKeys.add(env.STORAGE_KEY);
  env.Storage.load();
  assert.equal(env.Storage.readOnlyReason, "migrationSaveFailed");
  assert.equal(env.ls.getItem(env.STORAGE_KEY), raw);
  env.ls.failSetKeys.clear();
  env.Storage.readOnly = false;
  env.Storage.readOnlyReason = null;
  env.Storage.load();
  assert.equal(stored(env).schemaVersion, 11);
});

// ---------- バックアップと復元 ----------

test("現行（v10）の書き出し → 復元で、21項目すべてが一致する（記録内の知らない項目も残る）", () => {
  const env = loadEnv();
  const s = v9State(env);
  const r = env.Backup.parse(env.Backup.serialize(s), s);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(clone(r.state), s);
  assert.equal(Object.keys(r.state).length, 24);
  assert.deepEqual(clone(r.summary.mustConfirm), []);
  assert.equal(r.summary.freshness.older, false);
  assert.equal(env.Backup.applyRestore(r.state).ok, true);
  assert.deepEqual(stored(env), s);
});

test("v8 のバックアップは移行して復元でき、項目が無いことを知らせる。今ある記録が消えるときは確認を必要とする", () => {
  const env = loadEnv();
  const old = v8State(env);
  const text = JSON.stringify({ app: "body-garden", kind: "full-backup", formatVersion: 1, schemaVersion: 8, exportedAt: AT, counts: Object.fromEntries(Object.entries(env.Backup.counts(old)).filter(([k]) => !V9.includes(k))), state: old });
  const r = env.Backup.parse(text, v9State(env));
  assert.equal(r.ok, true, JSON.stringify(r));
  for (const k of V9) assert.deepEqual(clone(r.state[k]), []);
  assert.ok(r.warnings.some((w) => w.includes("項目がありません")));
  assert.equal(r.summary.freshness.older, true);
  for (const label of ["排便の記録のうち2件", "「なし」の宣言のうち2件", "プラセンタの記録のうち2件"]) assert.ok(r.summary.freshness.reasons.some((x) => x.includes(label)), label);
});

test("同じ id でも createdAt が違えば別の記録として数える（id は削除後に再利用される）", () => {
  const env = loadEnv();
  const cur = v9State(env);
  const inc = clone(cur);
  inc.bowelEntries[0].createdAt = "2026-09-01T00:00:00.000Z";
  assert.deepEqual(clone(env.Backup.lostRecords(inc, cur)), { bowelEntries: 1, dayMarks: 0, placentaEntries: 0, skinEntries: 0, cycleEntries: 0, careItems: 0, careEvents: 0, measureSources: 0 });
});

test("v35 の「そのまま書き出す」で作った v9 ファイル（件数欄が10項目）は復元でき、確認を必要とする", () => {
  const env = loadEnv();
  const s = v9State(env);
  const e = JSON.parse(env.Backup.serialize(s));
  for (const k of V9) delete e.counts[k];
  const r = env.Backup.parse(JSON.stringify(e), null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(clone(r.state), s);
  assert.equal(r.summary.mustConfirm.length, 1);
  assert.match(r.summary.mustConfirm[0], /排便の記録 2件/);
});

test("v9 のファイルで3項目の配列が無い・件数が合わない場合は、読み込まない", () => {
  const env = loadEnv();
  const e = JSON.parse(env.Backup.serialize(v9State(env)));
  const missing = clone(e);
  delete missing.state.dayMarks;
  delete missing.counts.dayMarks;
  assert.equal(env.Backup.parse(JSON.stringify(missing), null).code, "INVALID_STRUCTURE");
  const cut = clone(e);
  cut.state.placentaEntries.pop();
  assert.equal(env.Backup.parse(JSON.stringify(cut), null).code, "INTEGRITY");
});

test("3項目の検証: 不正な値は拒否する", () => {
  const env = loadEnv();
  const bad = [
    ["bowelEntries", { kind: "soft" }],
    ["bowelEntries", { residual: "yes" }],
    ["bowelEntries", { memo: null }],
    ["bowelEntries", { createdAt: undefined }],
    ["bowelEntries", { updatedAt: undefined }],
    ["bowelEntries", { time: "7:30" }],
    ["bowelEntries", { date: "2026-02-30" }],
    ["bowelEntries", { id: "1" }],
    ["dayMarks", { type: "<b>" }],
    ["dayMarks", { createdAt: undefined }],
    ["placentaEntries", { ampoules: 0 }],
    ["placentaEntries", { ampoules: 1.5 }],
    ["placentaEntries", { ampoules: 100 }],
    ["placentaEntries", { productName: "" }],
    ["placentaEntries", { source: "ocr" }],
    ["placentaEntries", { externalKey: "a b" }],
  ];
  for (const [list, patch] of bad) {
    const s = v9State(env);
    s[list] = [{ ...s[list][0], ...patch }];
    const r = env.Backup.parse(env.Backup.serialize(s), null);
    assert.equal(r.ok, false, `${list} ${JSON.stringify(patch)}`);
  }
  const dup = v9State(env);
  dup.placentaEntries = [placenta({ externalKey: "k1" }), placenta({ id: 2, externalKey: "k1" })];
  assert.equal(env.Backup.parse(env.Backup.serialize(dup), null).ok, false);
});

test("重複した宣言は古い方を残して1件にまとめ、知らない種類は警告にとどめる", () => {
  const env = loadEnv();
  const s = v9State(env);
  s.dayMarks = [mark({ id: 1, createdAt: "2026-10-03T10:00:00.000Z" }), mark({ id: 2, createdAt: "2026-10-03T08:00:00.000Z" }), mark({ id: 3, type: "noSomething" })];
  const r = env.Backup.parse(env.Backup.serialize(s), null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(clone(r.state.dayMarks.map((m) => m.id)), [2, 3]);
  assert.ok(r.warnings.some((w) => w.includes("1件にまとめました")));
  assert.ok(r.warnings.some((w) => w.includes("noSomething")));
});

test("最後の記録日に3項目を含める。復元前に戻すと外れる件数を出せる", () => {
  const env = loadEnv();
  const s = v9State(env);
  s.placentaEntries[0].date = "2026-12-01";
  assert.equal(env.Backup.latestRecordDate(s), "2026-12-01");
  put(env, s);
  const empty = v9State(env);
  for (const k of V9) empty[k] = [];
  env.ls.map.set(env.Backup.PRE_RESTORE_KEY, JSON.stringify(empty));
  assert.deepEqual(clone(env.Backup.preRestoreLoss()), { bowelEntries: 2, dayMarks: 2, placentaEntries: 2, skinEntries: 0, cycleEntries: 0, careItems: 0, careEvents: 0, measureSources: 0 });
});

// ---------- CSV ----------

test("CSV: 3項目を書き出し、実績がある日の宣言は無効と示す", () => {
  const env = loadEnv();
  const s = v9State(env);
  s.proteinEntries.push({ ...s.proteinEntries[0], id: 9, date: "2026-10-03" });
  const C = env.get("CsvLogic");
  assert.deepEqual(clone(C.buildDayMarks(s).rows.map((r) => [r[2], r[3]])), [["排便なし", "有効"], ["補給なし", "実績により無効"]]);
  s.bowelEntries.push(bowel({ id: 3, date: "2026-10-03" }));
  s.proteinEntries[s.proteinEntries.length - 1].sourceType = "meal"; // 食事は補給に数えない
  assert.deepEqual(clone(C.buildDayMarks(s).rows.map((r) => r[3])), ["実績により無効", "有効"]);
  assert.equal(C.buildBowel(s).rows.length, 3);
  assert.equal(C.buildPlacenta(s).rows[0][4], 2);
});

// ---------- 同期の往復と上書き保護 ----------

function device(gs) {
  const c = setupClient();
  c.net.impl = async (_u, o) => readable(gs.post(o.body));
  c.save = async (s) => {
    c.clock.t += 60000;
    put(c.env, s);
    c.S._onSaved();
    await c.S._stamping;
    return c.S.flush();
  };
  // アプリ更新後の最初の起動: 移行して、起動時の確認が送信する
  c.update = () => {
    c.clock.t += 60000;
    c.env.Storage.load();
    return c.S.flush();
  };
  return c;
}

const sheetState = (gs, S) => S.reconstruct(gs.snapshot.dataRows().map((r) => ({ key: r[0], chunk_index: Number(r[1]), chunk_count: Number(r[2]), json_chunk: r[3] }))).state;

test("更新後の初回送信: 保護を通り、版が上がる前の控えを作り、下限が 10 になる。以後の v8 は拒否", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s8 = v8State(a.env);
  assert.equal((await a.save(s8)).confirmed, true);
  const v8Request = JSON.parse(a.fetches[a.fetches.length - 1].opts.body);
  assert.equal(gs.props.BG_REQUIRE_BASE, "1");
  assert.equal(gs.props.BG_SCHEMA_FLOOR, "8");
  assert.equal((await a.update()).confirmed, true);
  assert.equal(gs.props.BG_SCHEMA_FLOOR, "11");
  assert.equal(gs.book.copies.length, 1, "版が上がる前の控え");
  assert.equal(sheetState(gs, a.S).schemaVersion, 11);
  assert.equal(a.S.conflictInfo(), null);
  assert.equal(gs.post({ ...v8Request, snapshotCreatedAt: new Date(a.clock.t + 60000).toISOString() }).error, "schema_downgrade");
});

test("古い内容のまま更新した別の端末は、競合になり Sheets を上書きしない", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const b = device(gs);
  const s = v8State(a.env);
  await a.save(s);
  b.clock.t = a.clock.t;
  await b.save(s);
  a.clock.t = b.clock.t;
  const newer = clone(s);
  newer.dailyRecords.push({ date: "2026-10-05", weight: 65, comment: "" });
  await a.save(newer);
  await a.update();
  const before = JSON.stringify(gs.snapshot.rows);
  b.clock.t = a.clock.t;
  const r = await b.update();
  assert.equal(r.serverError, "base_mismatch");
  assert.ok(b.S.conflictInfo());
  assert.equal(JSON.stringify(gs.snapshot.rows), before);
});

test("更新後の初回送信が通信に失敗しても、端末も Sheets も壊れず、後で送れる", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  await a.save(v8State(a.env));
  const before = JSON.stringify(gs.snapshot.rows);
  const ok = a.net.impl;
  a.net.impl = async () => {
    throw new Error("network");
  };
  const r = await a.update();
  assert.notEqual(r.confirmed, true);
  assert.equal(stored(a.env).schemaVersion, 11);
  assert.equal(JSON.stringify(gs.snapshot.rows), before);
  a.net.impl = ok;
  a.clock.t += 3 * 60 * 60 * 1000;
  assert.equal((await a.S.flush()).confirmed, true);
  assert.equal(sheetState(gs, a.S).schemaVersion, 11);
});

test("Google 側は書けたが応答が届かなかった場合も、競合にならず確認できる", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  await a.save(v8State(a.env));
  const ok = a.net.impl;
  a.net.impl = async (_u, o) => {
    gs.post(o.body);
    throw new Error("network");
  };
  await a.update();
  a.net.impl = ok;
  a.clock.t += 3 * 60 * 60 * 1000;
  assert.equal((await a.S.flush()).confirmed, true);
  assert.equal(a.S.conflictInfo(), null);
});

test("控えのタブを作れなければ書かず、端末の記録はそのまま。作れるようになれば送れる", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  await a.save(v8State(a.env));
  const before = JSON.stringify(gs.snapshot.rows);
  gs.book.failCopy = true;
  const r = await a.update();
  assert.equal(r.serverError, "archive_failed");
  assert.equal(JSON.stringify(gs.snapshot.rows), before);
  assert.equal(gs.props.BG_SCHEMA_FLOOR, "8");
  gs.book.failCopy = false;
  a.clock.t += 3 * 60 * 60 * 1000;
  assert.equal((await a.S.flush()).confirmed, true);
});

const cell = (v) => {
  const s = String(v === undefined ? "" : v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (header, rows) => [header, ...rows].map((r) => header.map((_, i) => cell(r[i])).join(",")).join("\r\n");

test("保存 → 同期 → Sheets の CSV → 照合ツール → 復元 の往復で、20項目が一致する", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s = v9State(a.env);
  assert.equal((await a.save(s)).confirmed, true);
  const html = fs.readFileSync(path.join(ROOT, "tools", "sheets-check.html"), "utf8");
  const ctx = vm.createContext({ crypto: nodeCrypto.webcrypto, TextEncoder });
  vm.runInContext(html.match(/<script id="tool">([\s\S]*?)<\/script>/)[1], ctx);
  const r = await vm.runInContext("SheetsCheck", ctx).check(csv(SNAPSHOT_HEADER, gs.snapshot.dataRows()), csv(LOG_HEADER, gs.log.dataRows()));
  assert.ok(r.matched);
  const fresh = loadEnv();
  const p = fresh.Backup.parse(r.json, null);
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.deepEqual(clone(p.summary.mustConfirm), []);
  assert.deepEqual(clone(p.state), s);
  assert.equal(fresh.Backup.applyRestore(p.state).ok, true);
  assert.deepEqual(stored(fresh), s);
});

test("競合の比較表に、3項目の件数と双方のデータの版が出る", () => {
  const env = loadEnv();
  env.ctx.escapeHtml = (v) => String(v);
  env.ctx.SheetsSync = {};
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js", "ui-sheets-sync.js"), "utf8"), env.ctx);
  const html = env.get("SheetsSyncUI").conflictHtml({ record: "conflict", conflict: { at: null, readable: true, schemaVersion: 9, counts: { bowelEntries: 7 } } }, v9State(env));
  assert.match(html, /排便の記録<\/th><td>7 件<\/td><td>2 件/);
  assert.match(html, /「なし」の宣言/);
  assert.match(html, /プラセンタの記録/);
  assert.match(html, /Sheets側 v9 ／ この端末 v11/);
});

// ---------- 公開中の版（v35.4）との組み合わせ ----------

// v35.4 の data / storage / backup をそのまま読み込む（tests/fixtures は 7fba00a の写し）
function loadV354() {
  const { FakeStorage } = require("./helpers");
  const ls = new FakeStorage();
  const ctx = vm.createContext({ localStorage: ls, console: { log() {}, warn() {}, error() {} }, TextEncoder });
  const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
  for (const f of ["tests/fixtures/data-v35.4.js", "js/calc.js", "tests/fixtures/storage-v35.4.js", "js/stock-logic.js", "tests/fixtures/backup-v35.4.js"]) vm.runInContext(read(f), ctx, { filename: f });
  const get = (e) => vm.runInContext(e, ctx);
  return { ls, ctx, get, Backup: get("Backup"), Storage: get("Storage"), STORAGE_KEY: get("STORAGE_KEY") };
}

test("v35.4 は v9 の保存データを書き換えず、そのまま書き出したファイルは v36 で復元できる", () => {
  const env = loadEnv();
  const s = v9State(env);
  const raw = JSON.stringify(s);
  const old = loadV354();
  assert.equal(old.get("SCHEMA_VERSION"), 8);
  old.ls.map.set(old.STORAGE_KEY, raw);
  old.Storage.load();
  assert.equal(old.Storage.readOnlyReason, "newerSchema");
  assert.equal(old.ls.getItem(old.STORAGE_KEY), raw);
  assert.equal(old.Backup.parse(env.Backup.serialize(s), null).code, "NEWER_SCHEMA");
  const r = env.Backup.parse(old.Backup.wrapRaw(raw), null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(clone(r.state), s);
  assert.equal(r.summary.mustConfirm.length, 1);
});

test("版が上がる前の控え（v8 の内容）は、CSV → 照合ツール → v36 で移行して復元できる", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s8 = v8State(a.env);
  await a.save(s8);
  await a.update();
  const html = fs.readFileSync(path.join(ROOT, "tools", "sheets-check.html"), "utf8");
  const ctx = vm.createContext({ crypto: nodeCrypto.webcrypto, TextEncoder });
  vm.runInContext(html.match(/<script id="tool">([\s\S]*?)<\/script>/)[1], ctx);
  const r = await vm.runInContext("SheetsCheck", ctx).check(csv(SNAPSHOT_HEADER, gs.book.copies[0].dataRows()), csv(LOG_HEADER, gs.log.dataRows()));
  assert.ok(r.matched);
  assert.equal(r.schemaVersion, 8);
  const fresh = loadEnv();
  const p = fresh.Backup.parse(r.json, null);
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.equal(p.state.schemaVersion, 11);
  for (const k of Object.keys(s8)) if (k !== "schemaVersion") assert.deepEqual(clone(p.state[k]), s8[k], k);
  for (const k of V9) assert.deepEqual(clone(p.state[k]), []);
});
