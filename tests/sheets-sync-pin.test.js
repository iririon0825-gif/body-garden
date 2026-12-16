// v35.0.1 Google Sheets 自動バックアップ：世代ごとに ui を固定して送る／この端末の最新の記録の状態表示
// 端末のコード（js/sheets-sync.js・js/ui-sheets-sync.js）と、実際の apps-script/Code.gs を、メモリ上のモックで動かす。
// 通信・本番の Sheets・実データには一切触れない。旧版（v35.0）の挙動は、tests/fixtures/sheets-sync-v35.0.js（読み込むだけ）で再現する。
// 設計：body-garden-docs/v35.0.1-design.md（シナリオ名の T1〜T9・M1〜M3・N1〜N7 は設計書・レビューの番号）

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const nodeCrypto = require("node:crypto");
const { loadEnv, sampleState, exportText } = require("./helpers");
const { readable, loadAppsScript: loadCurrentAppsScript, ENDPOINT, CONN_KEY } = require("./sheets-helpers");
// v35.4: ここは「上書き保護を入れる前の受け皿（v35.3 の Code.gs）」に対する確認。Apps Script を更新する前や、
// 旧版へ戻した場合に、新しいアプリがこれまでどおり動くこと。保護ありの受け皿の確認は sync-guard.test.js。
const loadAppsScript = (o = {}) => loadCurrentAppsScript({ ...o, file: "tests/fixtures/code-v35.3.gs" });

const NEW_FILE = path.join(__dirname, "..", "js", "sheets-sync.js");
const OLD_FILE = path.join(__dirname, "fixtures", "sheets-sync-v35.0.js"); // v35.0 の端末コード
const UI_FILE = path.join(__dirname, "..", "js", "ui-sheets-sync.js");

function client(file, { map = null, mode = "cors", t0 = Date.now() - 6 * 3600e3, online = true } = {}) {
  const env = loadEnv();
  if (map) for (const [k, v] of map) env.ls.map.set(k, v);
  const timers = [];
  env.ctx.setTimeout = (fn, ms) => (timers.push({ fn, ms, cleared: false }), timers.length);
  env.ctx.clearTimeout = (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; };
  const fetches = [];
  const net = { impl: null };
  env.ctx.fetch = (u, o) => (fetches.push(o), net.impl(u, o));
  env.ctx.navigator = { onLine: online };
  const listeners = {};
  env.ctx.window = { addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f); } };
  env.ctx.crypto = nodeCrypto.webcrypto;
  env.ctx.AbortController = AbortController;
  vm.runInContext(fs.readFileSync(file, "utf8"), env.ctx, { filename: "sheets-sync.js" });
  const S = env.get("SheetsSync");
  const clock = { t: t0 };
  S._now = () => clock.t;
  if (!map) {
    env.ls.map.set(S.META.endpoint, ENDPOINT);
    env.ls.map.set(S.META.key, CONN_KEY);
    env.ls.map.set(S.META.enabled, "1");
    env.ls.map.set(S.META.sendMode, mode);
  }
  const save = async (s) => { env.Storage.save(s); await S._stamping; clock.t += 3000; };
  const serve = (gs) => { net.impl = async (_u, o) => readable(gs.post(o.body)); };
  const lose = (gs) => { net.impl = async (_u, o) => { gs.post(o.body); throw new TypeError("Load failed"); }; }; // 届いて書けたが応答を受け取れない
  const down = () => { net.impl = async () => { throw new TypeError("Failed to fetch"); }; };
  const lastPayload = () => JSON.parse(fetches[fetches.length - 1].body);
  // 予約された自動送信（タイマー）を、いま実行する
  const fire = async () => { const t = timers.filter((x) => !x.cleared); t.forEach((x) => (x.cleared = true)); for (const x of t) x.fn(); await new Promise((r) => setTimeout(r, 30)); };
  return { env, S, clock, save, serve, lose, down, fetches, lastPayload, listeners, timers, net, fire };
}
const sheetUi = (gs) => { const r = gs.snapshot.dataRows().find((x) => x[0] === "ui"); return r ? JSON.parse(r[3]) : null; };
const sheetGen = (gs) => (gs.snapshot.dataRows()[0] || [])[4];
const logRows = (gs) => gs.log.dataRows().length;
const r2 = (r) => JSON.stringify({ ok: r.ok, confirmed: r.confirmed, duplicate: r.duplicate, skipped: r.skipped, serverError: r.serverError, mode: r.mode, uiUnknown: r.uiUnknown });
const ui = (c) => { c.env.ctx.document = { getElementById: () => null }; vm.runInContext(fs.readFileSync(UI_FILE, "utf8"), c.env.ctx); return c.env.get("SheetsSyncUI"); };
const dr = (gs) => JSON.parse(gs.snapshot.dataRows().find((x) => x[0] === "dailyRecords")[3]);
const setup = async () => { const c = client(NEW_FILE); const gs = loadAppsScript(); c.S.init(); c.serve(gs); const s = sampleState(c.env); await c.save(s); await c.S.flush(); return { c, gs, s }; };
const tick = () => new Promise((r) => setTimeout(r, 30));
const rec = (c) => c.S.status().record;

// ================= 設計時の検証（T1〜T9・却下案・手で編集：16件） =================
// ---------- 1. 同一内容の再送信 ----------
test("T1 同一内容の再送信: 今すぐ送信は duplicate（ログ増えず、書き込み日時は保持）", async () => {
  const c = client(NEW_FILE); const gs = loadAppsScript(); c.S.init(); c.serve(gs);
  const s = sampleState(c.env); s.ui.lastScreen = "records"; await c.save(s);
  const a = await c.S.flush(); assert.equal(a.confirmed, true); assert.equal(a.duplicate, false);
  const rows = logRows(gs); const writtenAt = c.S.status().writtenAt; assert.ok(writtenAt);
  const b = await c.S.sendNow(); assert.equal(b.confirmed, true, r2(b)); assert.equal(b.duplicate, true);
  assert.equal(logRows(gs), rows); assert.equal(c.S.status().record, "confirmed"); assert.equal(c.S.status().writtenAt, writtenAt);
});

// ---------- 2. 画面切り替えのみ ----------
test("T2 画面切り替えのみ: 自動は送らない／今すぐ送信は duplicate（v35.0 は stale）。Sheets の ui は固定のまま", async () => {
  for (const [file, expectStale] of [[OLD_FILE, true], [NEW_FILE, false]]) {
    const c = client(file); const gs = loadAppsScript(); c.S.init(); c.serve(gs);
    const s = sampleState(c.env); s.ui.lastScreen = "records"; await c.save(s);
    await c.S.flush(); const n = c.fetches.length;
    for (const sc of ["settings", "home", "injection", "settings"]) { s.ui.lastScreen = sc; await c.save(s); assert.equal((await c.S.flush()).skipped, "unchanged"); }
    assert.equal(c.fetches.length, n, "自動では送らない");
    const r = await c.S.sendNow();
    if (expectStale) assert.equal(r.serverError, "stale_snapshot", "v35.0 の再現");
    else { assert.equal(r.duplicate, true, r2(r)); assert.equal(sheetUi(gs).lastScreen, "records"); assert.equal(c.lastPayload().rows.find((x) => x.key === "ui").json_chunk, '{"lastScreen":"records"}'); }
  }
});

// ---------- 3. 実際の記録変更 ----------
test("T3 実際の記録変更: 新しい世代で書き込み、固定する ui はその時点の ui", async () => {
  const c = client(NEW_FILE); const gs = loadAppsScript(); c.S.init(); c.serve(gs);
  const s = sampleState(c.env); s.ui.lastScreen = "records"; await c.save(s); await c.S.flush();
  const g1 = sheetGen(gs);
  s.ui.lastScreen = "settings"; await c.save(s);
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); await c.save(s);
  const r = await c.S.flush(); assert.equal(r.confirmed, true); assert.equal(r.duplicate, false); assert.equal(r.mode, "first");
  assert.ok(sheetGen(gs) > g1); assert.equal(sheetUi(gs).lastScreen, "settings");
  assert.equal(JSON.parse(c.env.ls.getItem(c.S.META.pin)).gen, sheetGen(gs));
  assert.equal(c.S.status().writtenAt !== null, true);
});

// ---------- 4. 古いスナップショット ----------
test("T4 古いスナップショット: 端末Aの古い内容は自動・今すぐ送信とも stale。Sheets は B のまま。表示は newerOnServer", async () => {
  const t0 = Date.now() - 5 * 3600e3;
  const a = client(NEW_FILE, { t0 }); const b = client(NEW_FILE, { t0: t0 + 3600e3 }); const gs = loadAppsScript();
  a.S.init(); b.S.init();
  a.down(); const sa = sampleState(a.env); sa.dailyRecords.push({ date: "2026-10-02", weight: 65.9, comment: "" }); await a.save(sa); await a.S.flush();
  b.serve(gs); const sb = sampleState(b.env); for (let i = 0; i < 4; i++) sb.dailyRecords.push({ date: `2026-10-1${i}`, weight: 65, comment: "" }); await b.save(sb); await b.S.flush();
  const before = JSON.stringify(gs.snapshot.rows);
  a.clock.t = t0 + 2 * 3600e3; sa.ui.lastScreen = "settings"; await a.save(sa); a.serve(gs);
  const auto = await a.S.flush(); assert.equal(auto.serverError, "stale_snapshot", r2(auto)); assert.equal(auto.mode, "pinned");
  const man = await a.S.sendNow(); assert.equal(man.serverError, "stale_snapshot");
  assert.equal(JSON.stringify(gs.snapshot.rows), before, "B の内容は1文字も変わらない");
  assert.equal(a.S.status().record, "newerOnServer"); assert.equal(a.S.status().lastConfirmedAt, null);
});

test("T4b 確認済みの端末Aのあとに B が新しい内容を書いた: A の今すぐ送信は stale（確認済みと表示しない）", async () => {
  const t0 = Date.now() - 5 * 3600e3;
  const a = client(NEW_FILE, { t0 }); const b = client(NEW_FILE, { t0: t0 + 3600e3 }); const gs = loadAppsScript();
  a.S.init(); b.S.init(); a.serve(gs); b.serve(gs);
  const sa = sampleState(a.env); await a.save(sa); assert.equal((await a.S.flush()).confirmed, true);
  assert.equal(a.S.status().record, "confirmed");
  const sb = sampleState(b.env); sb.dailyRecords.push({ date: "2026-10-05", weight: 64, comment: "" }); await b.save(sb); await b.S.flush();
  a.clock.t += 2 * 3600e3; sa.ui.lastScreen = "settings"; await a.save(sa);
  assert.equal((await a.S.flush()).skipped, "unchanged", "自動では送らない（送っても拒否されるだけ）");
  const r = await a.S.sendNow(); assert.equal(r.serverError, "stale_snapshot"); assert.equal(r.uiUnknown, false);
  assert.equal(a.S.status().record, "newerOnServer", "過去の確認だけを根拠に『確認済み』と出さない");
  assert.equal(sheetUi(gs).lastScreen, "home");
  // A が次に記録を保存すれば、保存時刻の新しい世代で書く（既存の方針：新しい保存が勝つ）
  sa.dailyRecords.push({ date: "2026-10-06", weight: 63.9, comment: "" }); await a.save(sa);
  assert.equal((await a.S.flush()).confirmed, true); assert.equal(a.S.status().record, "confirmed");
});

// ---------- 5. 未送信データ ----------
test("T5 未送信データ: 保存直後は notSent、送信失敗後は sentUnconfirmed（確認済みとは出さない）", async () => {
  const c = client(NEW_FILE); const gs = loadAppsScript(); c.S.init(); c.serve(gs);
  const s = sampleState(c.env); await c.save(s); await c.S.flush();
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); await c.save(s);
  assert.equal(c.S.status().record, "notSent");
  c.down(); await c.S.flush();
  assert.equal(c.S.status().record, "sentUnconfirmed");
  assert.equal(c.S.status().writtenAt, null, "前の世代の保存日時を、いまの記録の保存日時として出さない");
});

// ---------- 6. 通信失敗後の再送信 ----------
test("T6 応答を受け取れなかった送信（書けていた）→ 画面切替 → 再送: duplicate（v35.0 は stale）。retry gate は従来どおり", async () => {
  for (const [file, expect] of [[OLD_FILE, "stale"], [NEW_FILE, "dup"]]) {
    const c = client(file); const gs = loadAppsScript(); c.S.init();
    const s = sampleState(c.env); s.ui.lastScreen = "records"; await c.save(s);
    c.lose(gs); assert.equal((await c.S.flush()).ok, false); assert.equal(logRows(gs), 1, "サーバーには書けている");
    s.ui.lastScreen = "settings"; await c.save(s); c.serve(gs);
    const early = await c.S.flush(); assert.equal(early.skipped, "retryWait", "1分以内は再送しない");
    c.clock.t += 61e3;
    const r = await c.S.flush();
    if (expect === "stale") assert.equal(r.serverError, "stale_snapshot");
    else { assert.equal(r.duplicate, true, r2(r)); assert.equal(c.S.status().record, "confirmed"); assert.equal(c.S.status().writtenAt, null, "保存日時は端末では分からない"); }
  }
});
test("T6b 届かなかった送信の再送: 書き込まれ、保存日時が分かる。blind でも ui 固定で同じ本文", async () => {
  const c = client(NEW_FILE); const gs = loadAppsScript(); c.S.init();
  const s = sampleState(c.env); await c.save(s); c.down(); await c.S.flush();
  s.ui.lastScreen = "settings"; await c.save(s); c.clock.t += 61e3; c.serve(gs);
  const r = await c.S.flush(); assert.equal(r.duplicate, false); assert.ok(c.S.status().writtenAt);
  assert.equal(sheetUi(gs).lastScreen, "home", "最初に送った時点の ui");
  const cb = client(NEW_FILE, { mode: "blind" }); cb.S.init();
  cb.net.impl = async (_u, o) => { if (o.mode === "cors") throw new TypeError("Failed"); return { type: "opaque" }; };
  const sb = sampleState(cb.env); await cb.save(sb); await cb.S.flush(); const b1 = cb.lastPayload().sha256;
  sb.ui.lastScreen = "settings"; await cb.save(sb); cb.clock.t += 61e3; await cb.S.flush();
  assert.equal(cb.lastPayload().sha256, b1, "blind の再送も同じ本文（サーバーで duplicate になる）");
});

// ---------- 7. 複数端末 ----------
test("T7 複数端末: 交互に記録すると、新しい保存の世代が毎回書く。巻き戻らない", async () => {
  const t0 = Date.now() - 5 * 3600e3;
  const a = client(NEW_FILE, { t0 }); const b = client(NEW_FILE, { t0: t0 + 1000 }); const gs = loadAppsScript();
  a.S.init(); b.S.init(); a.serve(gs); b.serve(gs);
  const sa = sampleState(a.env); const sb = sampleState(b.env);
  sa.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "A" }); await a.save(sa); await a.S.flush();
  b.clock.t = a.clock.t + 60e3; sb.dailyRecords.push({ date: "2026-10-02", weight: 65.5, comment: "B" }); await b.save(sb); assert.equal((await b.S.flush()).confirmed, true);
  const r = await a.S.sendNow(); assert.equal(r.serverError, "stale_snapshot");
  assert.equal(JSON.parse(gs.snapshot.dataRows().find((x) => x[0] === "dailyRecords")[3]).slice(-1)[0].comment, "B");
  a.clock.t = b.clock.t + 60e3; sa.dailyRecords.push({ date: "2026-10-03", weight: 65.4, comment: "A2" }); await a.save(sa);
  assert.equal((await a.S.flush()).confirmed, true);
  assert.equal((await b.S.sendNow()).serverError, "stale_snapshot");
  assert.equal(b.S.status().record, "newerOnServer");
});

// ---------- 8. PWA 更新前後 ----------
test("T8 v35.0 の iPhone 状態（stale が残る）→ v35.0.1: 起動・画面切替では送らない、旧エラーは残して前の版の結果として扱う", async () => {
  const o = client(OLD_FILE, { t0: Date.now() - 4 * 3600e3 }); const gs = loadAppsScript(); o.S.init();
  const s = sampleState(o.env); s.ui.lastScreen = "home"; await o.save(s);
  o.lose(gs); await o.S.flush(); // 19:15 書けたが応答なし
  o.clock.t += 2.7 * 3600e3; o.serve(gs); await o.S._startupCheck(); await o.S.flush(); // 21:57 duplicate で確認
  s.ui.lastScreen = "settings"; await o.save(s); await o.S.flush();
  assert.equal((await o.S.sendNow()).serverError, "stale_snapshot"); // 22:00
  const lsBefore = new Map(o.env.ls.map);
  // v35.0.1 に更新（localStorage はそのまま）
  const n = client(NEW_FILE, { map: lsBefore, t0: o.clock.t + 3600e3 }); n.serve(gs);
  n.S.init(); await new Promise((r) => setTimeout(r, 20));
  assert.equal(n.timers.filter((t) => !t.cleared).length, 0, "起動時に送信を予約しない");
  const st = n.S.status(); assert.equal(st.legacyError, true); assert.match(st.lastError, /stale_snapshot/);
  assert.equal(st.record, "confirmed", "記録は前回確認できた内容のまま（Sheets の今は未確認）"); assert.equal(st.writtenAt, null);
  for (const [k, v] of lsBefore) assert.equal(n.env.ls.map.get(k), v, `起動だけでは既存キー ${k} を変えない`);
  s.ui.lastScreen = "settings"; await n.save(s); assert.equal((await n.S.flush()).skipped, "unchanged");
  assert.equal(n.fetches.length, 0, "更新直後に送信しない");
  for (const [k, v] of lsBefore) if (!/lastSnapshotMs|pending/.test(k)) assert.equal(n.env.ls.map.get(k), v, `画面切替のあとも既存キー ${k} を変えない（世代の候補・予約は従来どおり）`);
  // 今すぐ送信（ui が違う）→ stale、ただし uiUnknown として区別。固定はしない
  const m = await n.S.sendNow(); assert.equal(m.serverError, "stale_snapshot"); assert.equal(m.uiUnknown, true);
  assert.equal(n.S.status().record, "mismatchUnknown"); assert.equal(n.env.ls.getItem(n.S.META.pin), null);
  // 次の記録で解消し、以後の今すぐ送信は duplicate
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); await n.save(s);
  assert.equal((await n.S.flush()).confirmed, true); assert.equal(n.S.status().lastError, null);
  s.ui.lastScreen = "home"; await n.save(s); assert.equal((await n.S.sendNow()).duplicate, true);
});
test("T8b 更新前の未確認（応答なし）を v35.0.1 が再送: ui が同じなら duplicate→固定、違えば stale(uiUnknown)", async () => {
  for (const changeUi of [false, true]) {
    const o = client(OLD_FILE); const gs = loadAppsScript(); o.S.init();
    const s = sampleState(o.env); await o.save(s); o.lose(gs); await o.S.flush();
    const n = client(NEW_FILE, { map: new Map(o.env.ls.map), t0: o.clock.t + 120e3 }); n.serve(gs); n.S.init();
    if (changeUi) { s.ui.lastScreen = "settings"; await n.save(s); }
    const r = await n.S.flush();
    if (!changeUi) { assert.equal(r.duplicate, true, r2(r)); assert.ok(n.env.ls.getItem(n.S.META.pin)); }
    else { assert.equal(r.serverError, "stale_snapshot"); assert.equal(r.uiUnknown, true); assert.equal(n.S.status().record, "mismatchUnknown"); }
  }
});
test("T8c 更新前に確認済み・Sheets が手で空にされた: 今すぐ送信で書き直せる（旧 ui 不明でも）", async () => {
  const o = client(OLD_FILE); const gs = loadAppsScript(); o.S.init(); o.serve(gs);
  const s = sampleState(o.env); await o.save(s); await o.S.flush();
  gs.snapshot.getRange(2, 1, gs.snapshot.getLastRow() - 1, 5).clearContent();
  const n = client(NEW_FILE, { map: new Map(o.env.ls.map), t0: o.clock.t + 60e3 }); n.serve(gs); n.S.init();
  s.ui.lastScreen = "settings"; await n.save(s);
  const r = await n.S.sendNow(); assert.equal(r.confirmed, true); assert.equal(r.duplicate, false); assert.ok(n.S.status().writtenAt);
});

// ---------- 9. 将来のグラフ表示設定 ----------
test("T9 v35.1 の ui.chart 切替: 自動は送らず、今すぐ送信は duplicate。設定は次の記録で Sheets に入る", async () => {
  const c = client(NEW_FILE); const gs = loadAppsScript(); c.S.init(); c.serve(gs);
  const s = sampleState(c.env); s.ui.lastScreen = "home"; await c.save(s); await c.S.flush(); const n = c.fetches.length;
  s.ui.chart = { movingAverage: false, cycleBands: true }; await c.save(s);
  s.ui.chart = { movingAverage: false, cycleBands: false }; await c.save(s);
  assert.equal((await c.S.flush()).skipped, "unchanged"); assert.equal(c.fetches.length, n);
  assert.equal((await c.S.sendNow()).duplicate, true); assert.equal(sheetUi(gs).chart, undefined);
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); await c.save(s); await c.S.flush();
  assert.deepEqual(sheetUi(gs).chart, { movingAverage: false, cycleBands: false });
});

// ---------- 却下案の確認 ----------
test("却下B: ui だけ違うときに世代を進めて送ると、古い端末が新しい内容を上書きしてしまう", async () => {
  const c = client(NEW_FILE); const gs = loadAppsScript();
  const mk = async (state, at) => c.S.buildPayload(await c.S.snapshotFromRaw(JSON.stringify(state)), CONN_KEY, at);
  const base = Date.now() - 3600e3;
  const old = sampleState(c.env); const newer = sampleState(c.env); newer.dailyRecords.push({ date: "2026-10-09", weight: 64, comment: "B" });
  assert.equal(gs.post(await mk(old, new Date(base).toISOString())).ok, true);
  assert.equal(gs.post(await mk(newer, new Date(base + 60e3).toISOString())).ok, true); // 別端末
  old.ui.lastScreen = "settings";
  const bumped = gs.post(await mk(old, new Date(base + 120e3).toISOString())); // 案B: 今の時刻で世代を進める
  assert.equal(bumped.ok, true, "書けてしまう＝上書き防止が効かない");
  assert.equal(JSON.parse(gs.snapshot.dataRows().find((x) => x[0] === "dailyRecords")[3]).length, 3, "B の記録が消えた");
});
test("却下C: ui を送らない形に変えると、更新後の最初の同一内容の送信は stale（全端末で次の記録まで）", async () => {
  const c = client(NEW_FILE); const gs = loadAppsScript();
  const s = sampleState(c.env); const at = new Date(Date.now() - 3600e3).toISOString();
  assert.equal(gs.post(c.S.buildPayload(await c.S.snapshotFromRaw(JSON.stringify(s)), CONN_KEY, at)).ok, true);
  const { ui, ...noUi } = s;
  const r = gs.post(c.S.buildPayload(await c.S.snapshotFromRaw(JSON.stringify(noUi)), CONN_KEY, at));
  assert.equal(r.error, "stale_snapshot");
});

// ---------- 追加: 手で編集（世代を残したまま内容を変更） ----------
test("追加: Sheets の内容が手で編集された（updated_at はそのまま）→ 今すぐ送信は stale（上書きしない）。updated_at も消すと unknown_generation", async () => {
  const c = client(NEW_FILE); const gs = loadAppsScript(); c.S.init(); c.serve(gs);
  const s = sampleState(c.env); await c.save(s); await c.S.flush();
  const row = gs.snapshot.rows.find((x) => x && x[0] === "dailyRecords"); row[3] = "[]";
  const r = await c.S.sendNow(); assert.equal(r.serverError, "stale_snapshot"); assert.equal(c.S.status().record, "newerOnServer");
  gs.snapshot.rows.forEach((x, i) => { if (i > 0 && x) x[4] = ""; });
  const r2_ = await c.S.sendNow(); assert.equal(r2_.serverError, "unknown_generation"); assert.equal(c.S.status().record, "rejected");
});

// ================= レビュー指摘への対応（M1〜M3・文言：12件） =================
test("M1-R1 内容（プロフィール）を保存した直後の描画は checking、判定後は notSent、送信後に onChange で描き直し", async () => {
  const { c, s } = await setup();
  let calls = 0; c.S.onChange = () => { calls += 1; };
  s.profile.heightCm = 171; c.env.Storage.save(s);
  assert.equal(c.S.status().record, "checking");
  assert.doesNotMatch(ui(c).statusText(c.S.status()), /確認済み/);
  await c.S._stamping; assert.equal(c.S.status().record, "notSent"); assert.ok(calls >= 1, "世代付けのあとに描き直しの連絡");
  const before = calls; await c.S.flush(); assert.equal(c.S.status().record, "confirmed"); assert.ok(calls > before, "送信の完了で描き直しの連絡");
});
test("M1-R2 無効の間に記録 → 有効化直後は off→checking（確認済みと出さない）→ 送信後 confirmed", async () => {
  const { c, gs, s } = await setup();
  c.S.setEnabled(false); s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); await c.save(s);
  assert.equal(c.S.status().record, "off");
  assert.match(ui(c).statusText(c.S.status()), /自動バックアップは使っていません/);
  c.S.setEnabled(true); assert.equal(c.S.status().record, "checking");
  await c.S.flush(); assert.equal(c.S.status().record, "confirmed"); assert.equal(dr(gs).length, 4);
});
test("M1-R3 JSON 復元（直接書き換え）→ 再読込直後は checking、起動時の確認後は notSent、送信後 confirmed", async () => {
  const { c, gs } = await setup();
  const r = JSON.parse(c.env.ls.getItem(c.env.STORAGE_KEY)); r.dailyRecords.pop(); c.env.ls.setItem(c.env.STORAGE_KEY, JSON.stringify(r));
  const n = client(NEW_FILE, { map: new Map(c.env.ls.map), t0: c.clock.t + 1000 }); n.serve(gs);
  n.S.init(); assert.equal(n.S.status().record, "checking");
  await n.S._startupCheck(); assert.equal(n.S.status().record, "notSent");
  await n.S.flush(); assert.equal(n.S.status().record, "confirmed"); assert.equal(dr(gs).length, 2);
});
test("M2-Q1 接続設定の入れ直し（pin は残す）→ ui を変えて自動送信: duplicate（newerOnServer と出さない）", async () => {
  const { c, s } = await setup();
  c.S.setConnection(ENDPOINT, CONN_KEY); s.ui.lastScreen = "settings"; await c.save(s);
  const r = await c.S.flush(); assert.equal(r.duplicate, true, JSON.stringify(r)); assert.equal(c.S.status().record, "confirmed");
  assert.ok(c.env.ls.getItem(c.S.META.pin), "pin は消さない");
});
test("M2-R5 pin の書き込み失敗（古い pin が残る）→ ui を変えて今すぐ送信: mismatchUnknown（断定しない）", async () => {
  const { c, s } = await setup();
  c.env.ls.failSetKeys.add(c.S.META.pin);
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); await c.save(s); await c.S.flush();
  s.ui.lastScreen = "settings"; await c.save(s);
  const r = await c.S.sendNow(); assert.equal(r.serverError, "stale_snapshot"); assert.equal(r.uiUnknown, true);
  assert.equal(c.S.status().record, "mismatchUnknown");
});
test("M2-R4 版の行き来（v35.0.1→v35.0 で送信→v35.0.1）→ 今すぐ送信: mismatchUnknown（newerOnServer と出さない）", async () => {
  const { c: a, gs, s } = await setup();
  const o = client(OLD_FILE, { map: new Map(a.env.ls.map), t0: a.clock.t + 60e3 }); o.S.init(); o.serve(gs);
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); s.ui.lastScreen = "records"; await o.save(s); await o.S.flush();
  const n = client(NEW_FILE, { map: new Map(o.env.ls.map), t0: o.clock.t + 60e3 }); n.S.init(); n.serve(gs);
  s.ui.lastScreen = "settings"; await n.save(s);
  const r = await n.S.sendNow(); assert.equal(r.uiUnknown, true); assert.equal(n.S.status().record, "mismatchUnknown");
});
test("M3-R7 X確認済み→Y送信（書けたが応答なし）→Xに戻す: 自動で送り、Sheets は X、世代は Y より新しい", async () => {
  const { c, gs, s } = await setup();
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "Y" }); await c.save(s);
  c.lose(gs); await c.S.flush(); const genY = sheetGen(gs); assert.equal(dr(gs).length, 4);
  s.dailyRecords.pop(); await c.save(s);
  assert.notEqual(c.S.status().record, "confirmed", "Sheets に Y が残る間は確認済みと出さない");
  c.serve(gs); const r = await c.S.flush();
  assert.equal(r.confirmed, true, JSON.stringify(r)); assert.equal(dr(gs).length, 3); assert.ok(sheetGen(gs) > genY, "上書きは保存時刻の新しい世代でだけ");
  assert.equal(c.S.status().record, "confirmed");
});
test("M3 の上書き防止: X に戻したあと、別の端末がもっと新しい内容を書いていれば stale（巻き戻さない）", async () => {
  const t0 = Date.now() - 5 * 3600e3;
  const c = client(NEW_FILE, { t0 }); const b = client(NEW_FILE, { t0: t0 + 3600e3 }); const gs = loadAppsScript(); c.S.init(); b.S.init(); c.serve(gs); b.serve(gs);
  const s = sampleState(c.env); await c.save(s); await c.S.flush();
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "Y" }); await c.save(s); c.lose(gs); await c.S.flush();
  s.dailyRecords.pop(); await c.save(s); // 世代 G3（端末Aの時計）
  const sb = sampleState(b.env); sb.dailyRecords.push({ date: "2026-10-09", weight: 60, comment: "B" }); await b.save(sb); await b.S.flush(); // B は A の G3 より新しい
  c.serve(gs); const r = await c.S.flush(); assert.equal(r.serverError, "stale_snapshot");
  assert.equal(dr(gs).slice(-1)[0].comment, "B");
});
test("M3 余計な送信が増えない: 確認済みの内容で今すぐ送信が stale・通信失敗のあと、自動送信は unchanged", async () => {
  const { c, s } = await setup();
  c.down(); await c.S.sendNow(); s.ui.lastScreen = "settings"; await c.save(s);
  assert.equal((await c.S.flush()).skipped, "unchanged");
  assert.equal(c.S.status().record, "confirmed");
});
test("文言: notSent の出し分け（通常・オフライン・再送停止）と off", async () => {
  const { c, s } = await setup(); const U = ui(c);
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); await c.save(s);
  assert.match(U.statusText(c.S.status()), /「自動バックアップ待ち」未送信の変更があります。自動で送信します。/);
  c.env.ctx.navigator.onLine = false; assert.match(U.statusText(c.S.status()), /通信できるようになったら、自動で送信します/);
  // 再送が上限に達していても、いまの内容がその送信と違えば、自動で送る（止めていると言わない）
  c.env.ctx.navigator.onLine = true; c.env.ls.map.set(c.S.META.attemptCount, "5");
  assert.equal(c.S.status().retryStopped, false, "内容が、上限まで送った内容と違うので、止まっていない");
  assert.match(U.statusText(c.S.status()), /「自動バックアップ待ち」未送信の変更があります。自動で送信します。/);
  assert.doesNotMatch(U.statusText(c.S.status()), /自動の再送は止めています/, "自動で送る状態で、止めていると言わない（レビュー指摘）");
  // 同じ内容を上限まで送って確認できていない状態は、止めていると表示する
  const d = client(NEW_FILE, { t0: Date.now() - 30 * 3600e3 }); const gsd = loadAppsScript(); d.S.init(); d.serve(gsd); // 時計を進めても、サーバーの「未来の世代」の拒否に当たらないよう、十分に前から始める
  const sd = sampleState(d.env); await d.save(sd); await d.S.flush(); const Ud = ui(d);
  sd.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "Y" }); await d.save(sd);
  d.down(); for (let i = 0; i < 5; i++) { await d.S.flush(); d.clock.t += 3 * 3600e3; }
  assert.equal(d.S.status().attemptCount, 5); assert.equal(rec(d), "sentUnconfirmed"); assert.equal(d.S.status().retryStopped, true);
  assert.match(Ud.statusText(d.S.status()), /自動の再送は止めています/);
  assert.doesNotMatch(Ud.statusText(d.S.status()), /自動で送信します/, "再送を止めているときに、自動で送ると言わない");
  // 止まっている状態で新しい記録を保存すると、自動で送る（止めていると言わない）
  sd.dailyRecords.push({ date: "2026-10-03", weight: 65, comment: "Z" }); await d.save(sd);
  assert.equal(d.S.status().retryStopped, false); assert.equal(rec(d), "notSent");
  d.serve(gsd); d.clock.t += 3 * 3600e3; assert.equal((await d.S.flush()).ok, true, "実際に自動で送れる");
});

// ================= 最終レビューの指摘への対応（推奨1・2・4） =================
test("レビュー推奨1: v35.0 から更新した直後（控えなし・確認済み）に接続設定を入れ直しても、別の端末の内容があるとは表示しない", async () => {
  const { c, gs, s } = await setup();
  // v35.0 の状態を再現：控え（pin・written・errorInfo）が無い
  for (const k of [c.S.META.pin, c.S.META.written, c.S.META.errorInfo]) c.env.ls.map.delete(k);
  s.ui.lastScreen = "settings"; await c.save(s); // ui だけ違う（Sheets の ui とは違う）
  c.S.setConnection(ENDPOINT, CONN_KEY);
  assert.deepEqual(JSON.parse(c.env.ls.getItem(c.S.META.pin)), { gen: c.env.ls.getItem(c.S.META.stateAt), unknown: true }, "入れ直しの前に、印を残す");
  const r = await c.S.sendNow();
  assert.equal(r.mode, "legacy"); assert.equal(r.uiUnknown, true);
  assert.ok(r.duplicate === true || r.serverError === "stale_snapshot");
  assert.notEqual(rec(c), "newerOnServer", "原因を断定しない");
  if (r.serverError) assert.equal(rec(c), "mismatchUnknown");
  assert.equal(logRows(gs), 1, "Sheets には何も書き足さない");
  // 次の記録は通常どおり送れて、その世代から控えが付く
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); await c.save(s);
  assert.equal((await c.S.flush()).confirmed, true);
  assert.equal(JSON.parse(c.env.ls.getItem(c.S.META.pin)).unknown, undefined, "新しい世代では、印ではなく本来の控えになる");
});
test("レビュー推奨1: 控えがある世代の入れ直しは、これまでどおり控え（pinned）で送る。まだ送っていない内容では、印を残さない", async () => {
  const { c } = await setup();
  const before = c.env.ls.getItem(c.S.META.pin);
  c.S.setConnection(ENDPOINT, CONN_KEY);
  assert.equal(c.env.ls.getItem(c.S.META.pin), before, "控えが有効なら、変えない");
  const { c: d, s: sd } = await setup();
  sd.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); await d.save(sd); // 新しい内容（まだ送っていない）
  d.S.setConnection(ENDPOINT, CONN_KEY);
  assert.equal(JSON.parse(d.env.ls.getItem(d.S.META.pin)).unknown, undefined, "未送信の内容には、印を付けない");
});
test("レビュー推奨4: 上書きを断られた警告は、同じ世代の通信失敗・読み取れない応答では「確認済み」に戻らない。確認できれば消える", async () => {
  const t0 = Date.now() - 5 * 3600e3;
  const a = client(NEW_FILE, { t0 }); const b = client(NEW_FILE, { t0: t0 + 3600e3 }); const gs = loadAppsScript(); a.S.init(); b.S.init(); a.serve(gs); b.serve(gs);
  const sa = sampleState(a.env); await a.save(sa); await a.S.flush();
  const sb = sampleState(b.env); sb.dailyRecords.push({ date: "2026-10-05", weight: 64, comment: "B" }); await b.save(sb); await b.S.flush();
  a.clock.t += 2 * 3600e3; sa.ui.lastScreen = "settings"; await a.save(sa); await a.S.sendNow();
  assert.equal(rec(a), "newerOnServer");
  a.down(); await a.S.sendNow(); assert.equal(rec(a), "newerOnServer", "通信失敗でも、断られた事実を消さない");
  a.env.ls.map.set(a.S.META.sendMode, "blind"); a.net.impl = async (_u, o) => { if (o.mode === "cors") throw new TypeError("blocked"); return {}; };
  const rb = await a.S.sendNow(); assert.equal(rb.readable, false, "応答を読めない送信（blind）");
  assert.equal(rec(a), "newerOnServer", "応答を読めない送信でも、断られた事実を消さない");
  assert.equal(dr(gs).slice(-1)[0].comment, "B", "Sheets は別の端末の内容のまま");
});
test("文言: 手動送信の結果（新規・duplicate・stale・uiUnknown・その他の拒否・blind・通信失敗）と保存日時", async () => {
  const { c } = await setup(); const U = ui(c); const st = c.S.status();
  assert.match(U.resultHead({ ok: true, confirmed: true, duplicate: false }, { writtenAt: "2026-12-10T10:00:00.000Z" }), /保存したと、Google側から応答/);
  assert.match(U.resultHead({ ok: true, confirmed: true, duplicate: true }, st), /同じであることを確認しました/);
  const stale = U.resultHead({ unconfirmed: true, serverError: "stale_snapshot", uiUnknown: false }, st);
  assert.match(stale, /Google Sheetsは更新されませんでした/); assert.doesNotMatch(stale, /より新しい|別の端末から送った記録があります/);
  assert.match(U.resultHead({ unconfirmed: true, serverError: "stale_snapshot", uiUnknown: true }, st), /Google Sheetsは更新されませんでした/);
    assert.match(U.recordText({ record: "mismatchUnknown" }), /区別できません/, "原因を区別できないときは、そう表示する");
  assert.match(U.resultHead({ unconfirmed: true, serverError: "unauthorized" }, st), /unauthorized/);
  assert.match(U.resultHead({ unconfirmed: true }, st), /確認できていません/);
  assert.match(U.resultHead({ ok: false, error: "x" }, st), /送信が完了しませんでした/);
  assert.match(U.statusText(st), /保存日時：/);
  for (const t of [U.statusText(st), U.html ? "" : ""]) assert.doesNotMatch(t, /保存(に)?成功しました|バックアップ完了|保存されました/);
});
test("文言: 保存日時が不明なときは理由を断定しない", async () => {
  const { c, gs, s } = await setup();
  c.env.ls.map.delete(c.S.META.written);
  const t = ui(c).statusText(c.S.status()); assert.match(t, /保存日時：この端末では確認できません/); assert.doesNotMatch(t, /ため）/);
});

// ================= 再レビューの指摘への対応（N1〜N7：7件） =================
test("N1 起動時に pending が残り、オフライン: 「確認しています…」のまま戻らず、notSent（通信なし）", async () => {
  const c = client(NEW_FILE); const gs = loadAppsScript(); c.S.init(); c.serve(gs);
  const s = sampleState(c.env); await c.save(s); await c.S.flush();
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); await c.save(s); // pending=1 のまま終了
  const n = client(NEW_FILE, { map: new Map(c.env.ls.map), t0: c.clock.t + 60e3, online: false }); n.S.init(); await tick(); await n.fire();
  assert.equal(rec(n), "notSent"); assert.equal(n.fetches.length, 0);
  assert.match(ui(n).statusText(n.S.status()), /通信できるようになったら、自動で送信します/);
  // 上の1件目（N1）の続き：読み取り専用（N1b）
  const gs2 = loadAppsScript(); const c2 = client(NEW_FILE); c2.S.init(); c2.serve(gs2);
  const s2 = sampleState(c2.env); await c2.save(s2); await c2.S.flush();
  s2.ui.lastScreen = "records"; await c2.save(s2); // ui のみ、pending=1
  const ro = client(NEW_FILE, { map: new Map(c2.env.ls.map), t0: c2.clock.t + 60e3 }); ro.env.Storage.readOnly = true; ro.serve(gs2); ro.S.init(); await tick(); await ro.fire();
  assert.equal(rec(ro), "confirmed", "N1b 読み取り専用で起動しても checking のまま残らない");
  // N1c：送信が再送の上限で止まっている
  const c3 = client(NEW_FILE); c3.S.init(); c3.down();
  const s3 = sampleState(c3.env); await c3.save(s3);
  for (let i = 0; i < 6; i++) { await c3.S.flush(); c3.clock.t += 3 * 3600e3; }
  const lim = client(NEW_FILE, { map: new Map(c3.env.ls.map), t0: c3.clock.t }); lim.down(); lim.S.init(); await tick(); await lim.fire();
  assert.equal(rec(lim), "sentUnconfirmed", "N1c 上限で止まったまま起動"); assert.equal(lim.S.status().attemptCount, 5, "既存の再送制御（5回）は変えない");
});
test("N2 X確認済み→Y（書けたが応答なし）→Xに戻す→Xの送信が通信失敗: 確認済みと出さず、再送で Sheets が X になる", async () => {
  const { c, gs, s } = await setup();
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "Y" }); await c.save(s);
  c.lose(gs); await c.S.flush();
  s.dailyRecords.pop(); await c.save(s);
  c.down(); const r = await c.S.flush(); assert.ok(r.error, "通信失敗");
  assert.equal(rec(c), "sentUnconfirmed"); assert.equal(dr(gs).length, 4, "Sheets には Y が残っている"); assert.equal(s.dailyRecords.length, 3);
  assert.equal(c.env.ls.getItem(c.S.META.confirmedSha), null, "以前の確認は、いまの Sheets の根拠にならない");
  c.serve(gs); c.clock.t += 3600e3; const r2_ = await c.S.flush(); assert.equal(r2_.confirmed, true); assert.equal(dr(gs).length, 3);
  const n = client(NEW_FILE, { map: new Map(c.env.ls.map), t0: c.clock.t }); n.serve(gs); n.S.init(); await tick(); await n.fire();
  assert.equal(rec(n), "confirmed"); assert.equal(n.S.status().pending, false);
});
test("N3 N2 の途中で別の端末が新しい内容を書く: stale・newerOnServer。Sheets は別の端末の内容のまま。再送は5回で止まる", async () => {
  const t0 = Date.now() - 5 * 3600e3;
  const a = client(NEW_FILE, { t0 }); const b = client(NEW_FILE, { t0: t0 + 3600e3 }); const gs = loadAppsScript(); a.S.init(); b.S.init(); a.serve(gs); b.serve(gs);
  const sa = sampleState(a.env); await a.save(sa); await a.S.flush();
  sa.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "Y" }); await a.save(sa); a.down(); await a.S.flush(); // Y は届かない
  const sb = sampleState(b.env); sb.dailyRecords.push({ date: "2026-10-09", weight: 60, comment: "B" }); b.clock.t = a.clock.t + 3600e3; await b.save(sb); await b.S.flush();
  sa.dailyRecords.pop(); await a.save(sa); a.serve(gs); // A は B より前の時刻で X に戻す
  const r = await a.S.flush(); assert.equal(r.serverError, "stale_snapshot"); assert.equal(dr(gs).slice(-1)[0].comment, "B"); assert.equal(rec(a), "newerOnServer");
  for (let i = 0; i < 8; i++) { a.clock.t += 3 * 3600e3; await a.S.flush(); }
  assert.equal(rec(a), "newerOnServer"); assert.equal(a.S.status().attemptCount, 5); assert.equal(dr(gs).slice(-1)[0].comment, "B", "再送を繰り返しても、B の内容は消えない");
});
test("N4 いまの iPhone の状態（attemptSha=confirmedSha=X、stale が残る）で v35.0.1 を起動: 送信0件、confirmed、旧エラーは前の版の結果として残す", async () => {
  const gs = loadAppsScript();
  const c = client(NEW_FILE); c.S.init(); c.serve(gs); const s = sampleState(c.env); await c.save(s); await c.S.flush();
  s.ui.lastScreen = "settings"; await c.save(s); await c.S.flush();
  const m = new Map(c.env.ls.map); m.delete(c.S.META.pin); m.delete(c.S.META.written); m.delete(c.S.META.errorInfo);
  m.set(c.S.META.attemptSha, m.get(c.S.META.confirmedSha)); m.set(c.S.META.attemptCount, "1"); m.set(c.S.META.lastError, "サーバーが受け付けませんでした（stale_snapshot）");
  const n = client(NEW_FILE, { map: m, t0: c.clock.t + 3600e3 }); n.serve(gs); n.S.init(); await tick(); await n.fire();
  assert.equal(rec(n), "confirmed"); assert.equal(n.S.status().pending, false); assert.equal(n.fetches.length, 0, "起動しても送信しない"); assert.equal(n.S.status().legacyError, true);
  assert.equal(n.env.ls.getItem(n.S.META.confirmedSha), m.get(n.S.META.confirmedSha), "confirmedSha を消さない");
  assert.match(ui(n).statusText(n.S.status()), /前の版での送信結果/);
});
test("N5 連続保存（await しない3回）: 判定前は checking、判定後に正しい状態、送信は増えない", async () => {
  const { c, s } = await setup(); const base = c.fetches.length;
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); c.env.Storage.save(s);
  s.ui.lastScreen = "records"; c.env.Storage.save(s);
  s.dailyRecords.pop(); c.env.Storage.save(s);
  assert.equal(rec(c), "checking"); await c.S._stamping; assert.equal(rec(c), "confirmed", "結局、確認済みの内容に戻っている");
  await c.fire(); assert.equal(rec(c), "confirmed"); assert.equal(c.fetches.length, base);
});
test("N6 送信中に保存が割り込む: 完了後は notSent（確認済みと出さない）", async () => {
  const c = client(NEW_FILE); const gs = loadAppsScript(); c.S.init();
  const s = sampleState(c.env); await c.save(s);
  let rel; const gate = new Promise((r) => (rel = r)); c.env.ctx.fetch = async (_u, o) => { await gate; return readable(gs.post(o.body)); };
  const p = c.S.flush(); await tick();
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); c.env.Storage.save(s); await c.S._stamping;
  rel(); await p; assert.equal(rec(c), "notSent");
});
test("N7 保存データが壊れている／新しい版: checking のまま残らず unreadable（送信しない）", async () => {
  const c = client(NEW_FILE); const gs = loadAppsScript(); c.serve(gs);
  c.env.ls.map.set("bodyGarden.state", JSON.stringify({ schemaVersion: 999 })); c.S.init(); await tick(); await c.fire();
  assert.equal(rec(c), "unreadable"); assert.equal(c.fetches.length, 0);
  assert.match(ui(c).statusText(c.S.status()), /状態を確かめられません/);
});

// ================= 端末内の新しい保存項目（pin・written・errorInfo）の安全性 =================
test("新しい3キー: 初期化・起動では作らない。記録を保存して送ったときだけ pin・written ができる", async () => {
  const c = client(NEW_FILE); const gs = loadAppsScript(); c.S.init(); c.serve(gs);
  for (const k of [c.S.META.pin, c.S.META.written, c.S.META.errorInfo]) assert.equal(c.env.ls.map.has(k), false, `${k} は最初は無い`);
  await tick(); for (const k of [c.S.META.pin, c.S.META.written, c.S.META.errorInfo]) assert.equal(c.env.ls.map.has(k), false, "起動しただけでは作らない");
  const s = sampleState(c.env); await c.save(s); await c.S.flush();
  assert.ok(c.env.ls.getItem(c.S.META.pin)); assert.ok(c.env.ls.getItem(c.S.META.written)); assert.equal(c.env.ls.getItem(c.S.META.errorInfo), null);
});
test("新しい3キー: 壊れた値が入っていても、表示も送信も例外にならず、書き込みも誤らない", async () => {
  for (const bad of ["not json", "{", "null", "[]", "123", '{"gen":5}', '{"gen":"x"}', '{"ui":1}']) {
    const { c, gs, s } = await setup();
    for (const k of [c.S.META.pin, c.S.META.written, c.S.META.errorInfo]) c.env.ls.map.set(k, bad);
    assert.doesNotThrow(() => c.S.status(), bad); assert.doesNotThrow(() => ui(c).statusText(c.S.status()), bad);
    s.ui.lastScreen = "settings"; await c.save(s);
    const r = await c.S.sendNow(); assert.ok(r.duplicate === true || r.serverError === "stale_snapshot" || r.confirmed === true, `${bad}: ${r2(r)}`);
    assert.equal(logRows(gs), 1, `${bad}: 壊れた値のせいで、Sheets に書き足さない`);
    s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); await c.save(s);
    assert.equal((await c.S.flush()).confirmed, true, `${bad}: 次の記録は通常どおり送れる`);
  }
});
test("新しい3キー: JSON 書き出しにも、Sheets に送る本文にも入らない（復元しても影響しない）", async () => {
  const { c, s } = await setup();
  c.env.ls.map.set(c.S.META.pin, JSON.stringify({ gen: "G", ui: { lastScreen: "PIN-MARKER" } }));
  const text = exportText(c.env, s);
  for (const w of ["PIN-MARKER", "bodyGarden.meta", "errorInfo", "written"]) assert.ok(!text.includes(w), `書き出しに ${w} が入っていない`);
  assert.ok(!JSON.stringify(c.lastPayload()).includes("bodyGarden.meta"));
});
test("接続設定の入れ直し: written・errorInfo は消え、pin は残る（画面の状態だけで、世代と対）", async () => {
  const { c } = await setup();
  c.env.ls.map.set(c.S.META.errorInfo, JSON.stringify({ gen: "G", code: "network", uiUnknown: false }));
  assert.ok(c.env.ls.getItem(c.S.META.written));
  c.S.setConnection(ENDPOINT, CONN_KEY);
  assert.equal(c.env.ls.getItem(c.S.META.written), null); assert.equal(c.env.ls.getItem(c.S.META.errorInfo), null); assert.ok(c.env.ls.getItem(c.S.META.pin));
});
test("onChange（表示の再描画）が例外を出しても、同期は止まらない", async () => {
  const { c, s } = await setup();
  c.S.onChange = () => { throw new Error("描画の失敗"); };
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); await c.save(s);
  assert.equal((await c.S.flush()).confirmed, true);
});
test("「今すぐ送信」の結果の1文: 記録の保存による描き直しで消え、送信の終わりの描き直しでは残る", async () => {
  const { c } = await setup(); const U = ui(c);
  const el = { textContent: "" }; c.env.ctx.document = { getElementById: (id) => (id === "sheets-status" ? el : null) };
  U.bind(); U._head = "前の結果。";
  c.S.onChange("sync"); assert.match(el.textContent, /^前の結果。 /);
  c.S.onChange("saved"); assert.doesNotMatch(el.textContent, /前の結果/); assert.equal(U._head, "");
  U._sending = true; el.textContent = "送信しています…"; c.S.onChange("sync"); assert.equal(el.textContent, "送信しています…", "送信中は描き直さない");
});

test("文言: 実装管理の指定する見出しと説明（正常・未送信・上書き拒否・保存日時不明）。事実と違う状態では出さない", async () => {
  const { c, s } = await setup(); const U = ui(c);
  // 正常時
  let t = U.statusText(c.S.status());
  assert.match(t, /「バックアップ確認済み」最終確認日時の時点でGoogle Sheetsに保存されていることを確認しました。/);
  assert.match(t, /保存日時：/);
  // 未送信時（自動で送る状態）
  s.dailyRecords.push({ date: "2026-10-02", weight: 66, comment: "" }); await c.save(s);
  t = U.statusText(c.S.status());
  assert.match(t, /「自動バックアップ待ち」未送信の変更があります。自動で送信します。/);
  assert.doesNotMatch(t, /バックアップ確認済み/, "未送信のものを確認済みと出さない");
  // 送ったが応答なし（未送信とは言わない）
  c.down(); await c.S.flush(); t = U.statusText(c.S.status());
  assert.match(t, /「バックアップ未確認」/); assert.doesNotMatch(t, /バックアップ確認済み|自動で送信します/);
  // 上書き拒否時
  const t0 = Date.now() - 5 * 3600e3;
  const a = client(NEW_FILE, { t0 }); const b = client(NEW_FILE, { t0: t0 + 3600e3 }); const gs = loadAppsScript(); a.S.init(); b.S.init(); a.serve(gs); b.serve(gs);
  const sa = sampleState(a.env); await a.save(sa); await a.S.flush();
  const sb = sampleState(b.env); sb.dailyRecords.push({ date: "2026-10-05", weight: 64, comment: "B" }); await b.save(sb); await b.S.flush();
  a.clock.t += 2 * 3600e3; sa.ui.lastScreen = "settings"; await a.save(sa); await a.S.sendNow();
  t = ui(a).statusText(a.S.status());
  assert.match(t, /「上書き防止機能が作動しました」Google Sheetsに異なる内容があるため、上書きしませんでした。端末内の記録は保持されています。/);
  assert.doesNotMatch(t, /バックアップ確認済み/, "上書きを断られた記録を、確認済みと出さない");
  assert.equal(a.env.Storage.load().dailyRecords.length, sa.dailyRecords.length, "端末内の記録は変わらない");
  // 保存日時が不明なとき
  const { c: c2 } = await setup(); c2.env.ls.map.delete(c2.S.META.written);
  assert.match(ui(c2).statusText(c2.S.status()), /保存日時：この端末では確認できません/);
});
