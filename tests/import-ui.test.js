// v36.5 過去データの移行：画面（ImportUI）・失敗の画面・F3・照合レポートの書き出し・更新との関係
// 架空データだけ。偽の document・偽の書き出しを使い、実データ・本番の保存領域には触れない。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const H = require("./import-helpers");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const clone = (v) => JSON.parse(JSON.stringify(v));
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const flush = () => new Promise((r) => setTimeout(r, 0));

// 偽の画面。innerHTML と、押した操作（data-imp-act）だけ扱う
function setup({ skin = true, cycles = true, stateCycles } = {}) {
  const env = H.loadImportEnv();
  const state = H.baseState(env, stateCycles ? { cycles: stateCycles } : undefined);
  H.put(env, state);
  const root = { innerHTML: "", listeners: {}, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); } };
  const f3 = { innerHTML: "", addEventListener() {}, id: "import-f3-screen" };
  const exported = [];
  const doc = {
    getElementById: (id) => (id === "import-root" ? root : id === "import-f3-screen" ? f3 : id === "modal-root" ? {} : null),
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: () => f3,
    body: { insertBefore() {} },
  };
  const ui = { state, lineIcon: () => "" };
  env.ctx.document = doc;
  env.ctx.UI = ui;
  env.ctx.navigator = { userAgent: "test", platform: "x", maxTouchPoints: 0 };
  env.ctx.location = { origin: "http://localhost", reload() { env.reloads = (env.reloads || 0) + 1; } };
  env.ctx.banners = [];
  env.ctx.exportedBackups = exported;
  vm.runInContext(
    `function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
     var BackupUI = { storageUsage: () => ({ state: 1000, preMigration: 0, preRestore: 0, corrupted: 0, otherBodyGarden: 0, otherApps: 0, total: 1000 }), showBanner(k){ banners.push(k); }, showReadOnlyBannerIfNeeded(){ if (Storage.readOnly) banners.push(Storage.readOnlyReason); } };
     var __exportMode = "ok";
     Backup.exportFile = async (s) => { if (__exportMode === "throw") throw new Error("x"); if (__exportMode === "cancel") return { ok: true, cancelled: true }; exportedBackups.push(Backup.serialize(s)); return { ok: true }; };`,
    env.ctx
  );
  vm.runInContext(read("js/ui-import.js"), env.ctx, { filename: "ui-import.js" });
  const IU = env.get("ImportUI");
  IU._clock = () => H.NOW;
  const x = { env, state, root, f3, ui, IU, exported, doc };
  x.mode = (m) => vm.runInContext(`__exportMode = ${JSON.stringify(m)}`, env.ctx);
  x.html = () => root.innerHTML;
  x.text = () => text(root.innerHTML);
  x.click = (act, key) => IU._act(act, { dataset: { impKey: key } });
  x.render = () => IU.render(ui.state);
  x.backupText = () => env.Backup.serialize(ui.state);
  x.toFiles = () => {
    x.click("start");
    IU._checkBackup(x.backupText());
    x.click("backup-next");
  };
  const fileOf = (s) => ({ size: s.length, arrayBuffer: async () => new TextEncoder().encode(s).buffer });
  x.pick = async (kind, s) => {
    const input = { files: [fileOf(s)], value: "x" };
    await IU._onCsvFile(kind, input);
  };
  x.toConfirm = async () => {
    x.toFiles();
    if (skin) await x.pick("skin", H.appendixSkinCsv());
    if (cycles) await x.pick("cycles", H.appendixCycleCsv());
    x.click("files-next");
  };
  return x;
}

// ---------- 入口・流れ ----------

test("入口: 取り込みの入口は設定の中の1か所。保存できない状態では押せない", () => {
  const x = setup();
  x.render();
  assert.match(x.html(), /data-imp-act="start"/);
  assert.doesNotMatch(x.html(), /data-imp-act="start"[^>]* disabled/);
  x.env.Storage.readOnly = true;
  x.render();
  assert.match(x.html(), /data-imp-act="start"[^>]* disabled/);
});

test("流れ: ①バックアップ → 選び直して同じなら次へ。違うファイルなら進めない（基準は置き換わらない）", () => {
  const x = setup();
  x.click("start");
  assert.equal(x.IU._s.stage, "backup");
  assert.match(x.text(), /① バックアップ/);
  // 違う内容（記録を足した写し）
  const other = clone(x.state);
  other.skinEntries = other.skinEntries.slice(1);
  x.IU._checkBackup(x.env.Backup.serialize(other));
  assert.equal(x.IU._s.backup.status, "diff");
  assert.equal(x.IU._s.baselines[0], null);
  assert.doesNotMatch(x.html(), /data-imp-act="backup-next"/);
  x.IU._checkBackup("{ not json");
  assert.equal(x.IU._s.backup.status, "invalid");
  x.IU._checkBackup(x.backupText());
  assert.equal(x.IU._s.backup.status, "same");
  assert.equal(x.IU._s.baselines[0], x.env.ls.map.get(x.env.STORAGE_KEY));
  assert.match(x.html(), /data-imp-act="backup-next"/);
});

test("流れ: ②でファイルを読み、③に内容を出し、押すまで何も保存しない", async () => {
  const x = setup();
  const before = x.env.ls.map.get(x.env.STORAGE_KEY);
  await x.toConfirm();
  assert.equal(x.IU._s.stage, "confirm");
  const t = x.text();
  assert.match(t, /③ 確認（まだ保存していません）/);
  assert.match(t, /決めてもらう回（残り3件）/);
  assert.match(t, /範囲外の手動 Day：1件/);
  assert.match(x.html(), /data-imp-act="commit"[^>]* disabled/, "選ぶまで押せない");
  assert.equal(x.env.ls.map.get(x.env.STORAGE_KEY), before);
  assert.equal(x.env.ls.stateSets, 0);
});

test("流れ: 選んで確認にチェックすると、ボタンに件数が出て、押すと取り込み、⑤に照合の結果が出る", async () => {
  const x = setup();
  await x.toConfirm();
  const IU = x.IU;
  for (const [line, v] of Object.entries(H.appendixChoices())) IU._change({ dataset: { impChoice: line }, value: v });
  const html = x.html();
  assert.match(text(html), /肌7件・月経4回を取り込む／1回の終了日を直す|肌\d+件・月経\d+回を取り込む／1回の終了日を直す/);
  const s = IU._s;
  if (/data-imp-ack/.test(html)) IU._change({ dataset: { impAck: "1" }, checked: true });
  assert.doesNotMatch(x.html(), /data-imp-act="commit"[^>]* disabled/);
  x.click("commit");
  assert.equal(s.stage, "result");
  assert.match(x.text(), /⑤ 取り込みました/);
  assert.match(x.text(), /照合：すべて一致/);
  assert.match(x.text(), /範囲外の Day：1件/);
  assert.equal(x.env.ls.stateSets, 1);
  assert.equal(x.env.saved, 1);
  assert.equal(JSON.parse(x.env.ls.map.get(x.env.STORAGE_KEY)).skinEntries.length, 9);
});

test("二重押し: 取り込み中の2回目は何もしない（保存は1回）", async () => {
  const x = setup();
  await x.toConfirm();
  for (const [line, v] of Object.entries(H.appendixChoices())) x.IU._change({ dataset: { impChoice: line }, value: v });
  if (/data-imp-ack/.test(x.html())) x.IU._change({ dataset: { impAck: "1" }, checked: true });
  x.IU._s.busy = true;
  x.click("commit");
  assert.equal(x.env.ls.stateSets, 0);
  x.IU._s.busy = false;
  x.click("commit");
  x.click("commit");
  assert.equal(x.env.ls.stateSets, 1);
});

test("③を作るとき、バックアップのあとで記録が変わっていれば①へ戻し、ファイルと選択は残す", async () => {
  const x = setup();
  await x.toConfirm();
  x.IU._change({ dataset: { impChoice: "3" }, value: "legacy" });
  // 別の記録が増えた
  const s2 = clone(x.state);
  s2.skinEntries.push(H.skinRec({ id: 3, date: "2031-09-30" }));
  H.put(x.env, s2);
  x.ui.state = s2;
  x.click("to-files");
  x.click("files-next");
  assert.equal(x.IU._s.stage, "backup");
  assert.match(x.text(), /バックアップのあとで記録が変わりました/);
  assert.ok(x.IU._s.files.skin && x.IU._s.files.cycles);
  assert.equal(x.IU._input().cycles.choices[3], "legacy");
});

test("途中の内容: ほかの画面へ行って戻っても残る（メモリだけ。保存領域には何も書かない）", async () => {
  const x = setup();
  await x.toConfirm();
  const sets = x.env.ls.stateSets;
  x.render();
  assert.equal(x.IU._s.stage, "confirm");
  assert.equal(x.env.ls.stateSets, sets);
  assert.equal(x.env.ls.removeCalls.length, 0);
});

// ---------- 画面の安全 ----------

test("escapeHtml: ファイルのエラー文・日付・行の内容にタグがあっても、そのまま HTML にならない", async () => {
  const x = setup();
  x.toFiles();
  x.IU._s.files.skin = { ok: false, message: "<img src=x onerror=alert(1)>" };
  x.IU._s.files.cycles = { ok: false, message: "x", rowErrors: [{ line: 2, date: "<script>1</script>", reason: "<b>r</b>" }] };
  x.render();
  assert.doesNotMatch(x.html(), /<img|<script|<b>r/);
  assert.match(x.html(), /&lt;img/);
  // 肌 CSV の取り込めない行の内容
  const bad = x.IU._e("<i>\"'&");
  assert.equal(bad, "&lt;i&gt;&quot;&#39;&amp;");
});

test("月経 CSV に不正な行があれば、肌が読めていても先へ進めない（月経 CSV を外す案内つき）", async () => {
  const x = setup();
  x.toFiles();
  await x.pick("skin", H.appendixSkinCsv());
  await x.pick("cycles", H.CYCLE_HEADER + "\r\n2031-05-02,2031-05-01,\r\n");
  assert.equal(x.IU._s.files.cycles.ok, false);
  assert.match(x.html(), /data-imp-act="files-next"[^>]* disabled/);
  assert.match(x.text(), /肌も含めて先へ進めません/);
  assert.match(x.html(), /data-imp-act="cycles-clear"/);
  x.click("cycles-clear");
  assert.match(x.html(), /data-imp-act="files-next"(?![^>]* disabled)/);
});

test("主表示は操作に必要な情報だけ。補足は ⓘ の展開式で、描き直しても開いたまま", async () => {
  const x = setup();
  x.render();
  assert.match(x.html(), /<details class="bowel-details import-info" data-imp-open="entry-info">/);
  x.IU._st().open["entry-info"] = true;
  x.render();
  assert.match(x.html(), /data-imp-open="entry-info" open>/);
});

// ---------- 失敗の画面 ----------

test("失敗の画面（取り込み）: 結果コードごとの文言と戻り先が設計書の表どおり", () => {
  const x = setup();
  const t = (code, extra = {}) => x.IU.failInfo("import", { code, ...extra });
  assert.equal(t("STALE_PREVIEW", { against: "backup" }).buttons[0].act, "to-backup");
  assert.equal(t("STALE_PREVIEW", { against: "preview" }).buttons[0].act, "rebuild");
  assert.equal(t("SYNC_BUSY").buttons[0].act, "back-confirm");
  assert.equal(t("PLAN_INVALID").buttons[0].act, "back-confirm");
  assert.equal(t("PLAN_INVALID", { rowErrors: [{ line: 2 }] }).buttons[0].act, "to-files");
  assert.equal(t("VERIFY_FAILED").buttons[0].act, "home");
  assert.equal(t("NOT_WRITTEN", { quota: true }).buttons[0].act, "storage");
  assert.equal(t("NOT_WRITTEN").buttons[0].act, "rebuild");
  assert.equal(t("ROLLED_BACK").buttons[0].act, "rebuild");
  assert.equal(t("READ_ONLY").buttons[0].act, "home");
  for (const c of ["STATE_MISMATCH", "STALE_TAB"]) {
    const f = t(c);
    assert.equal(f.f2, true);
    assert.equal(f.buttons.length, 0);
  }
  assert.match(t("VERIFY_FAILED").head, /取り込みませんでした。記録は変わっていません/);
});

test("失敗の画面（取り消し）: 文言が取り消し用で、戻り先は取り消しの確認", () => {
  const x = setup();
  const t = (code, extra = {}) => x.IU.failInfo("undo", { code, ...extra });
  assert.match(t("VERIFY_FAILED").head, /取り消しませんでした。記録は変わっていません/);
  assert.equal(t("SYNC_BUSY").buttons[0].act, "undo-back");
  assert.equal(t("ROLLED_BACK").buttons[0].act, "undo-rebuild");
  assert.equal(t("NOT_WRITTEN").buttons[0].act, "undo-rebuild");
  assert.equal(t("PLAN_INVALID").buttons[0].act, "home");
  assert.equal(t("STALE_PREVIEW", { against: "preview" }).buttons[0].act, "undo-rebuild");
});

test("失敗: 取り込み中に別の記録が保存されると、確認の作り直しへ戻る。画面の内容は変わらない", async () => {
  const x = setup();
  await x.toConfirm();
  for (const [line, v] of Object.entries(H.appendixChoices())) x.IU._change({ dataset: { impChoice: line }, value: v });
  if (/data-imp-ack/.test(x.html())) x.IU._change({ dataset: { impAck: "1" }, checked: true });
  // ③の作成後に、保存データだけが変わった（別タブ）
  const raw = JSON.parse(x.env.ls.map.get(x.env.STORAGE_KEY));
  raw.skinEntries.push(H.skinRec({ id: 3, date: "2031-09-30" }));
  const changed = JSON.stringify(raw);
  x.env.ls.map.set(x.env.STORAGE_KEY, changed);
  x.click("commit");
  assert.equal(x.IU._s.stage, "fail");
  assert.equal(x.env.ls.map.get(x.env.STORAGE_KEY), changed, "別タブの内容を書き戻さない");
  assert.equal(x.env.ls.stateSets, 0);
});

test("F2（STATE_MISMATCH）: 画面の内容を書き出せる。書き出すまで再読み込みは押せない。保存データには書かない", async () => {
  const x = setup();
  await x.toConfirm();
  for (const [line, v] of Object.entries(H.appendixChoices())) x.IU._change({ dataset: { impChoice: line }, value: v });
  if (/data-imp-ack/.test(x.html())) x.IU._change({ dataset: { impAck: "1" }, checked: true });
  // 画面の state と保存データが食い違う
  const tampered = JSON.parse(x.env.ls.map.get(x.env.STORAGE_KEY));
  tampered.skinEntries = tampered.skinEntries.slice(1);
  x.env.ls.map.set(x.env.STORAGE_KEY, JSON.stringify(tampered));
  x.click("commit");
  assert.equal(x.IU._s.stage, "fail");
  assert.match(x.text(), /保存済みの内容と、画面の内容が違います/);
  assert.match(x.html(), /data-imp-act="reload"[^>]* disabled/);
  assert.ok(x.env.Storage.readOnly);
  await x.IU._exportF2();
  assert.equal(x.exported.length, 1);
  assert.doesNotMatch(x.html(), /data-imp-act="reload"[^>]* disabled/);
  assert.equal(JSON.parse(x.exported[0]).state.skinEntries.length, 2, "画面の内容を書き出す");
});

// ---------- F3 と更新 ----------

function toF3(x) {
  x.IU._after("import", { ok: false, code: "UNKNOWN_STATE", prevRaw: x.env.ls.map.get(x.env.STORAGE_KEY) });
}

test("F3: 全画面。書き出すまで再読み込みは出ない。文言は取り込み用/取り消し用で違う", () => {
  const x = setup();
  toF3(x);
  const h = x.IU._f3Html();
  assert.match(text(h), /保存データを確かめられません/);
  assert.match(h, /取り込み前のデータを書き出す/);
  assert.doesNotMatch(h, /data-imp-act="reload"/);
  assert.equal(x.IU.isUpdateBlocked(), true);
  x.IU._s.f3.kind = "undo";
  const u = x.IU._f3Html();
  assert.match(u, /取り消す前のデータを書き出す/);
  assert.doesNotMatch(u, /取り込み前のデータを書き出す/);
});

test("F3: 書き出し（キャンセルは済みにならない・失敗はテキスト欄）。書き出したら再読み込みが出て、更新の保留が外れる", async () => {
  const x = setup();
  toF3(x);
  x.mode("cancel");
  await x.IU._exportF3();
  assert.equal(x.IU.isUpdateBlocked(), true);
  assert.doesNotMatch(x.IU._f3Html(), /data-imp-act="reload"/);
  x.mode("throw");
  await x.IU._exportF3();
  assert.equal(x.IU.isUpdateBlocked(), true);
  assert.match(x.IU._f3Html(), /<textarea/);
  x.mode("ok");
  await x.IU._exportF3();
  assert.equal(x.IU.isUpdateBlocked(), false);
  assert.match(x.IU._f3Html(), /data-imp-act="reload"/);
  assert.match(text(x.IU._f3Html()), /復元前の控え/);
});

test("F3: 保存データには何も書かない・控えのキーに触れない", async () => {
  const x = setup();
  const before = x.env.ls.map.get(x.env.STORAGE_KEY);
  toF3(x);
  await x.IU._exportF3();
  assert.equal(x.env.ls.map.get(x.env.STORAGE_KEY), before);
  assert.equal(x.env.ls.stateSets, 0);
  assert.equal(x.env.ls.removeCalls.length, 0);
});

function updateController(isBlocked) {
  const ctx = vm.createContext({ console: { log() {}, warn() {}, error() {} }, Date, JSON, Math, Promise, setTimeout, clearTimeout });
  vm.runInContext(read("js/update-logic.js"), ctx, { filename: "update-logic.js" });
  const L = vm.runInContext("UpdateLogic", ctx);
  const map = new Map();
  const env = { reloads: 0, blocked: isBlocked, editing: false };
  env.c = L.createController({
    current: "36.4.0",
    pageVersion: "36.4.0",
    fetchText: async () => '<meta name="app-version" content="36.5.0" />',
    isOnline: () => true,
    now: () => 1000000,
    getRegistration: async () => null,
    reload: () => env.reloads++,
    session: { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) },
    isEditing: () => env.editing,
    isBlocked: () => env.blocked,
    onChange() {},
  });
  return env;
}

test("更新: 保存データを確かめられない間は、force でも再読み込みせず、書き出しを促す", async () => {
  const e = updateController(true);
  await e.c.check();
  await e.c.apply();
  assert.equal(e.reloads, 0);
  assert.equal(e.c.view().blockedNotice, true);
  await e.c.apply({ force: true });
  assert.equal(e.reloads, 0);
});

test("更新: 待っている間に断る状態になっても、再読み込みの直前で止める。普通の force は今までどおり", async () => {
  const e = updateController(false);
  e.editing = true;
  await e.c.check();
  await e.c.apply();
  assert.equal(e.c.view().phase, "confirm");
  await e.c.apply({ force: true });
  assert.equal(e.reloads, 1, "断る状態でなければ force は今までどおり");
  const e2 = updateController(false);
  await e2.c.check();
  const p = e2.c.apply();
  e2.blocked = true;
  await p;
  assert.equal(e2.reloads, 0);
});

test("更新: ui-update.js は取り込みの保留を isBlocked・hasDraft で参照する", () => {
  const src = read("js/ui-update.js");
  assert.match(src, /ImportUI\.isUpdateBlocked\(\)/);
  assert.match(src, /ImportUI\.hasDraft\(\)/);
  assert.match(src, /先にデータを書き出してください/);
});

test("hasDraft: ①〜④の途中・範囲外ありで未書き出しの⑤・取り消しの結果は、更新の前に確認を出す", async () => {
  const x = setup();
  assert.equal(x.IU.hasDraft(), false);
  x.click("start");
  assert.equal(x.IU.hasDraft(), true);
  x.click("cancel");
  assert.equal(x.IU.hasDraft(), false);
  const s = x.IU._st();
  s.stage = "result";
  s.result = { outOfRangeDays: [{ line: 9, date: "2031-10-12", raw: "75", autoDay: 24 }], fixed: [], added: {}, counts: {} };
  assert.equal(x.IU.hasDraft(), true);
  s.reportDone.result = true;
  assert.equal(x.IU.hasDraft(), false);
  s.reportDone.result = false;
  s.result.outOfRangeDays = [];
  assert.equal(x.IU.hasDraft(), false);
  s.stage = "undoResult";
  s.undoResult = { removedOutOfRange: [{ date: "2031-10-12", raw: "75", autoDay: 24 }], kept: [], counts: {} };
  assert.equal(x.IU.hasDraft(), true);
  s.reportDone.undo = true;
  assert.equal(x.IU.hasDraft(), false);
});

// ---------- 照合レポート ----------

async function importedX() {
  const x = setup();
  await x.toConfirm();
  for (const [line, v] of Object.entries(H.appendixChoices())) x.IU._change({ dataset: { impChoice: line }, value: v });
  if (/data-imp-ack/.test(x.html())) x.IU._change({ dataset: { impAck: "1" }, checked: true });
  x.click("commit");
  assert.equal(x.IU._s.stage, "result");
  return x;
}

// 書き出しは偽物。ダウンロードの経路で、内容・名前・形式を受け取る
function captureDownload(x) {
  const got = { blobs: [], names: [], clicks: 0 };
  x.env.ctx.Blob = function Blob(parts, opts) {
    this.parts = parts;
    this.type = opts && opts.type;
  };
  x.env.ctx.URL = { createObjectURL: (b) => (got.blobs.push(b), "blob:x"), revokeObjectURL() {} };
  x.env.ctx.document.createElement = () => ({ click() { got.clicks++; }, remove() {}, set download(v) { got.names.push(v); }, set href(v) {} });
  x.env.ctx.document.body = { appendChild() {}, insertBefore() {} };
  return got;
}

test("照合レポート: 名前・BOM・CRLF・text/plain。点数・メモ・フェーズ・CSVのファイル名は入らない", async () => {
  const x = await importedX();
  const got = captureDownload(x);
  const before = x.env.ls.map.get(x.env.STORAGE_KEY);
  const lastBackup = x.env.ls.map.get("bodyGarden.meta.lastBackupAt");
  x.click("report-result");
  assert.equal(got.clicks, 1);
  assert.match(got.names[0], /^body-garden-import-report-result-\d{8}-\d{6}\.txt$/);
  assert.equal(got.blobs[0].type, "text/plain");
  const body = got.blobs[0].parts[0];
  assert.equal(body.charCodeAt(0), 0xfeff);
  assert.ok(body.includes("\r\n"));
  assert.ok(!/(?<!\r)\n/.test(body), "改行はすべて CRLF");
  assert.match(body, /範囲外の手動 Day：1件/);
  assert.match(body, /行 9｜日付 2031-10-12｜原値 75｜計算の Day 24/);
  assert.match(body, /照合の結果：すべて一致/);
  assert.doesNotMatch(body, /架空メモ|肌スコア|フェーズ|\.csv/);
  // 保存データ・最後のバックアップ日時・同期の予約は変わらない
  assert.equal(x.env.ls.map.get(x.env.STORAGE_KEY), before);
  assert.equal(x.env.ls.map.get("bodyGarden.meta.lastBackupAt"), lastBackup);
  assert.equal(x.exported.length, 0, "Backup.exportFile は使わない");
  assert.match(x.text(), /書き出しました。保存先を確かめてください。/);
  assert.equal(x.IU._s.reportDone.result, true);
});

test("照合レポート: 履歴・取り消しの種別。行番号・CSVの件数・照合の結果は「記録なし」", async () => {
  const x = await importedX();
  const got = captureDownload(x);
  const createdAt = x.IU._s.result.createdAt;
  x.IU._s = x.IU._fresh();
  x.render();
  assert.match(x.html(), /元の値を見る（1件）/);
  x.click("report-history", createdAt);
  assert.match(got.names[0], /^body-garden-import-report-history-/);
  const body = got.blobs[0].parts[0];
  assert.match(body, /肌 CSV の行数：記録なし/);
  assert.match(body, /月経 CSV の行数：記録なし/);
  assert.match(body, /照合の結果：記録なし/);
  assert.match(body, /行 記録なし｜日付 2031-10-12/);
});

test("照合レポート: 範囲外が0件なら、書き出しのボタンは出ない", () => {
  const x = setup();
  const s = x.IU._st();
  s.stage = "result";
  s.result = { ok: true, outOfRangeDays: [], fixed: [], added: { skin: 1, cycles: 0 }, counts: { skinBefore: 2, skinAfter: 3, cycleBefore: 4, cycleAfter: 4 } };
  x.render();
  assert.doesNotMatch(x.html(), /report-result/);
  s.stage = "undoResult";
  s.undoResult = { ok: true, removedOutOfRange: [], kept: [], counts: { skinBefore: 3, skinAfter: 2, cycleBefore: 4, cycleAfter: 4 } };
  x.render();
  assert.doesNotMatch(x.html(), /report-undo/);
});

test("照合レポート: 書き出しに失敗しても、画面・保存データは変わらず、済みにもならない", async () => {
  const x = await importedX();
  const got = captureDownload(x);
  x.env.ctx.URL.createObjectURL = () => {
    throw new Error("x");
  };
  const before = x.env.ls.map.get(x.env.STORAGE_KEY);
  x.click("report-result");
  assert.equal(x.IU._s.reportDone.result, false);
  assert.equal(x.IU._s.stage, "result");
  assert.match(x.text(), /書き出せませんでした/);
  assert.equal(x.env.ls.map.get(x.env.STORAGE_KEY), before);
  assert.equal(got.clicks, 0);
});

test("閉じる: 書き出さずに閉じるときは、確認を1回だけ出す。書き出したあとは確認なし", async () => {
  const x = await importedX();
  x.click("close-result");
  assert.equal(x.IU._s.stage, "result");
  assert.match(x.text(), /照合レポートをまだ書き出していません/);
  x.click("close-result");
  assert.equal(x.IU._s.stage, "idle", "2回めはそのまま閉じる");
  const y = await importedX();
  captureDownload(y);
  y.click("report-result");
  y.click("close-result");
  assert.equal(y.IU._s.stage, "idle");
});

test("取り消し: 確認 → 結果。編集済みは残り、原値は書き出せる。取り消しは1回の保存", async () => {
  const x = await importedX();
  const createdAt = x.IU._s.result.createdAt;
  x.click("close-result-anyway");
  x.render();
  assert.match(x.html(), /data-imp-act="undo-open"/);
  x.click("undo-open", createdAt);
  assert.equal(x.IU._s.stage, "undoConfirm");
  assert.match(x.text(), /取り消しの確認/);
  assert.match(x.text(), /元の値 1件もアプリから消えます/);
  const sets = x.env.ls.stateSets;
  const html = x.html();
  if (/data-imp-undo-ack/.test(html)) x.IU._change({ dataset: { impUndoAck: "1" }, checked: true });
  x.click("undo-commit");
  assert.equal(x.IU._s.stage, "undoResult");
  assert.equal(x.env.ls.stateSets, sets + 1);
  assert.match(x.text(), /取り消しました/);
  assert.match(x.html(), /report-undo/);
  const st = JSON.parse(x.env.ls.map.get(x.env.STORAGE_KEY));
  assert.equal(st.skinEntries.length, 2);
  assert.equal(st.cycleEntries.filter((c) => c.source === "import").length, 0);
});

test("原値の一覧: 範囲外の Day（原値・計算の Day）は、取り込み済みの履歴の「元の値を見る」にも出る", async () => {
  const x = await importedX();
  x.click("close-result-anyway");
  x.render();
  assert.match(x.text(), /元の値を見る（1件）/);
  assert.match(x.html(), /原値 75/);
});

// ---------- CSS・ファイルの検査 ----------

test("375px・390px: 取り込みの CSS は固定幅を使わず、折り返し・縮小を許す", () => {
  const css = read("css/style.css").replace(/\r\n/g, "\n");
  const start = css.indexOf("過去データの移行（v36.5");
  assert.ok(start > 0);
  const block = css.slice(start);
  assert.match(block, /\.import-card \{[^}]*min-width: 0/);
  assert.match(block, /overflow-wrap: anywhere/);
  assert.match(block, /\.import-actions \{[^}]*flex-wrap: wrap/);
  assert.doesNotMatch(block, /(?<![-a-z])width:\s*\d{3,}px/, "300px 以上の固定幅を使わない");
  assert.doesNotMatch(block, /min-width:\s*[1-9]\d{2,}px/);
  assert.match(block, /min-height: 44px/);
});

test("ui-import.js: console に出さない・保存領域のキーを操作しない・コード中に危険な呼び出しがない", () => {
  const src = read("js/ui-import.js");
  assert.doesNotMatch(src, /console\./);
  assert.doesNotMatch(src, /localStorage\.(setItem|removeItem|clear)|\.removeItem\(|sessionStorage/);
  assert.doesNotMatch(src, /Storage\.save\(|RecordLogic\.commit\(|cutLineage|applyRestore|_restoreRaw/);
  assert.doesNotMatch(src.replace(/usage\.preRestore/g, ""), /preMigration|preRestore|PRE_RESTORE|\.corrupted\./);
});

test("読み込み: import-logic.js と ui-import.js は index.html に ?t= 付きで1回だけ。順序は依存どおり", () => {
  const html = read("index.html");
  for (const f of ["import-logic", "ui-import"]) assert.equal([...html.matchAll(new RegExp(`js/${f}\\.js\\?t=\\d+`, "g"))].length, 1, f);
  const pos = (f) => html.indexOf(`js/${f}.js`);
  assert.ok(pos("cycle-logic") < pos("import-logic") && pos("skin-logic") < pos("import-logic") && pos("backup") < pos("ui-import"));
  assert.ok(pos("ui-backup") < pos("ui-import") && pos("ui-import") < pos("ui-update"));
  assert.match(html, /<div id="backup-root"><\/div>\s*<div id="import-root"><\/div>/);
  assert.match(read("js/ui-settings.js"), /ImportUI\.render\(state\)/);
  assert.match(read("js/update-logic.js"), /const APP_VERSION = "36\.10\.0";/);
  assert.equal(html.match(/js\/update-logic\.js\?t=(\d+)/)[1], "36100");
});

test("Day が計算と違う行: 初期は保存値のまま。「計算に任せる」を選んだ行だけ、手動の Day・フェーズを持たない（原値は legacy に残る）", async () => {
  const x = setup();
  await x.toConfirm();
  const IU = x.IU;
  const pv = x.env.IL.preview(x.state, IU._input(), H.NOW);
  assert.equal(pv.differs.length, 1);
  const row = pv.differs[0].row;
  assert.equal(pv.differs[0].mode, "keep");
  for (const [line, v] of Object.entries(H.appendixChoices())) IU._change({ dataset: { impChoice: line }, value: v });
  assert.match(x.html(), /name="dv6"/);
  const keepRec = x.env.IL.overrideOf(row, "keep");
  const calcRec = x.env.IL.overrideOf(row, "calc");
  assert.equal(JSON.parse(JSON.stringify(keepRec.override)).cycleDay, 10);
  assert.notEqual(JSON.stringify(keepRec.override), JSON.stringify(calcRec.override));
  // 選び直すと、その行だけ変わる（ほかの行・選択は残る）
  IU._change({ dataset: { impOvr: "6" }, value: "calc" });
  assert.equal(IU._s.picks[row.externalKey].override, "calc");
  assert.equal(IU._input().cycles.choices[3], "legacy");
  assert.match(x.text(), /Day・フェーズが計算と違う行：1件（一部は計算に任せる）/);
  if (/data-imp-ack/.test(x.html())) IU._change({ dataset: { impAck: "1" }, checked: true });
  x.click("commit");
  assert.equal(IU._s.stage, "result");
  const saved = JSON.parse(x.env.ls.map.get(x.env.STORAGE_KEY)).skinEntries.find((r) => r.date === "2031-08-30");
  assert.equal(saved.override === null || saved.override === undefined || saved.override.cycleDay === undefined || saved.override.cycleDay === null, true);
});

test("不一致（開始日が違う）の選択: 未選択では取り込めず、選ぶとほかの回の選択は残る。「旧ツールの開始日」で入れた回は再実行で取り込み済みになる", async () => {
  const x = setup({ skin: false });
  await x.toConfirm();
  const IU = x.IU;
  assert.match(x.html(), /data-imp-act="commit"[^>]* disabled/);
  assert.match(x.text(), /決めてもらう回（残り3件）/);
  IU._change({ dataset: { impChoice: "3" }, value: "legacy" });
  IU._change({ dataset: { impChoice: "5" }, value: "healthcare" });
  assert.match(x.text(), /残り1件/);
  assert.match(x.html(), /data-imp-act="commit"[^>]* disabled/);
  IU._change({ dataset: { impChoice: "7" }, value: "keep" });
  assert.equal(IU._input().cycles.choices[3], "legacy");
  assert.equal(IU._input().cycles.choices[5], "healthcare");
  if (/data-imp-ack/.test(x.html())) IU._change({ dataset: { impAck: "1" }, checked: true });
  x.click("commit");
  assert.equal(IU._s.stage, "result");
  const cycles = JSON.parse(x.env.ls.map.get(x.env.STORAGE_KEY)).cycleEntries;
  assert.ok(cycles.some((c) => c.startDate === "2031-05-31"), "旧ツールの開始日で入る");
  // 同じ CSV をもう一度: 旧ツールの開始日の回は「取り込み済み」
  const st2 = JSON.parse(x.env.ls.map.get(x.env.STORAGE_KEY));
  const again = x.env.IL.parseCycleCsv(H.appendixCycleCsv(), H.NOW);
  const cls = x.env.IL.classifyCycles(st2, again.rows, H.NOW);
  const alt = cls.filter((c) => c.status === "altStart").map((c) => c.row.line);
  assert.ok(!alt.includes(3), "旧ツールの開始日で入れた回（3行目）は、もう一度聞かれない");
  const l3 = cls.find((c) => c.row.line === 3);
  assert.equal(l3.status, "imported");
});

test("次の予定日の目安が変わる取り込みは、確認のチェックを入れるまで押せない", async () => {
  const x = setup({ skin: false });
  await x.toConfirm();
  const IU = x.IU;
  for (const [line, v] of Object.entries(H.appendixChoices())) IU._change({ dataset: { impChoice: line }, value: v });
  const pv = x.env.IL.preview(x.state, IU._input(), H.NOW);
  if (pv.estimate.changed) {
    assert.match(x.html(), /data-imp-act="commit"[^>]* disabled/);
    assert.match(x.html(), /data-imp-ack/);
    IU._change({ dataset: { impAck: "1" }, checked: true });
  }
  assert.doesNotMatch(x.html(), /data-imp-act="commit"[^>]* disabled/);
});

// ---------- レビュー反映（M1・R1〜R4・R6・軽微） ----------

const csvOf = (rows) => H.CYCLE_HEADER + "\r\n" + rows.join("\r\n") + "\r\n";

test("M1: 選択は行の内容に結びつく。別の月経 CSV に選び直すと、行番号が同じでも別の回には使われない（未選択に戻る）", async () => {
  const x = setup({ skin: false });
  x.toFiles();
  await x.pick("cycles", H.appendixCycleCsv());
  x.click("files-next");
  x.IU._change({ dataset: { impChoice: "3" }, value: "legacy" });
  x.IU._change({ dataset: { impChoice: "7" }, value: "fix" });
  assert.equal(x.IU._input().cycles.choices[3], "legacy");
  // 別の CSV: 3行目が、別の「開始日が違う」回になる
  x.click("to-files");
  await x.pick("cycles", csvOf(["2031-06-27,2031-07-01,", "2031-07-25,2031-07-29,2031-07-24", "2031-10-17,2031-10-20,"]));
  const ch = x.IU._input().cycles.choices;
  assert.equal(ch[3], undefined, "行番号が同じでも、別の回には選択を使わない");
  assert.equal(ch[4], undefined, "終了日が違う別の回にも使わない");
  x.click("files-next");
  assert.match(x.text(), /決めてもらう回（残り2件）/);
});

test("M1: 同じ内容のファイルを選び直す・月経 CSV を外して戻す・③を作り直す、では選択が残る", async () => {
  const x = setup({ skin: false });
  x.toFiles();
  await x.pick("cycles", H.appendixCycleCsv());
  x.click("files-next");
  x.IU._change({ dataset: { impChoice: "3" }, value: "legacy" });
  x.IU._change({ dataset: { impChoice: "7" }, value: "fix" });
  x.click("to-files");
  x.click("cycles-clear");
  assert.equal(x.IU._s.files.cycles, null);
  await x.pick("cycles", H.appendixCycleCsv());
  assert.equal(x.IU._input().cycles.choices[3], "legacy");
  assert.equal(x.IU._input().cycles.choices[7], "fix");
  x.click("files-next");
  assert.equal(x.IU._input().cycles.choices[3], "legacy");
  // 行の並びが変わっても、内容が同じ行には同じ選択が付く
  x.click("to-files");
  await x.pick("cycles", csvOf(["2031-09-19,2031-09-23,", "2031-05-30,2031-06-03,2031-05-31"]));
  assert.equal(x.IU._input().cycles.choices[2], "fix");
  assert.equal(x.IU._input().cycles.choices[3], "legacy");
});

test("M1: 対象の既存の回が変わったら、選択は外れる（終了日が違う回・開始日が違う回とも）", async () => {
  const x = setup({ skin: false });
  x.toFiles();
  await x.pick("cycles", H.appendixCycleCsv());
  x.click("files-next");
  x.IU._change({ dataset: { impChoice: "7" }, value: "fix" });
  assert.equal(x.IU._input().cycles.choices[7], "fix");
  // 画面の記録（対象の回 id=2）の終了日が、別のところで変わった
  x.state.cycleEntries.find((c) => c.id === 2).endDate = "2031-09-24";
  assert.equal(x.IU._input().cycles.choices[7], undefined);
  // 区分が変わる（Body Garden に 05/30〜 の回が入った）と、元の選択は外れる
  x.IU._change({ dataset: { impChoice: "3" }, value: "legacy" });
  assert.equal(x.IU._input().cycles.choices[3], "legacy");
  x.state.cycleEntries.push(H.cyc(9, "2031-05-31", "2031-06-02"));
  assert.equal(x.IU._input().cycles.choices[3], undefined);
});

test("M1: 選んでいない既存の回の終了日は、別のファイルを選んでも書き換わらない（保存データで確かめる）", async () => {
  const x = setup({ skin: false });
  x.toFiles();
  await x.pick("cycles", H.appendixCycleCsv());
  x.click("files-next");
  for (const [line, v] of Object.entries(H.appendixChoices())) x.IU._change({ dataset: { impChoice: line }, value: v });
  x.click("to-files");
  // 7行目が、別の既存の回（10/17〜10/21）の終了日が違う行になる別の CSV
  await x.pick("cycles", csvOf(["2031-05-02,2031-05-06,", "2031-06-27,2031-07-01,", "2031-07-25,2031-07-29,", "2031-08-22,2031-08-26,", "2031-09-19,2031-09-25,", "2031-10-17,2031-10-20,"]));
  x.click("files-next");
  assert.match(x.html(), /data-imp-act="commit"[^>]* disabled/, "選んでいない回が残るので押せない");
  assert.match(x.text(), /決めてもらう回（残り1件）/);
  const before = JSON.stringify(JSON.parse(x.env.ls.map.get(x.env.STORAGE_KEY)).cycleEntries.find((c) => c.id === 3));
  assert.equal(x.IU._input().cycles.choices[7], undefined);
  assert.equal(JSON.stringify(JSON.parse(x.env.ls.map.get(x.env.STORAGE_KEY)).cycleEntries.find((c) => c.id === 3)), before);
});

test("R1: 次の予定日の目安が変わる確認は、変化の中身が変わると外れる", async () => {
  const x = setup({ skin: false, stateCycles: [H.cyc(1, "2031-10-17", "2031-10-21"), H.cyc(2, "2031-11-14", null)] });
  x.toFiles();
  await x.pick("cycles", csvOf(["2031-08-22,2031-08-26,", "2031-09-19,2031-09-25,2031-09-18"]));
  x.click("files-next");
  x.IU._change({ dataset: { impChoice: "3" }, value: "healthcare" });
  assert.match(x.html(), /data-imp-ack/);
  assert.match(x.html(), /data-imp-act="commit"[^>]* disabled/);
  x.IU._change({ dataset: { impAck: "1" }, checked: true });
  assert.doesNotMatch(x.html(), /data-imp-act="commit"[^>]* disabled/);
  assert.match(x.html(), /data-imp-ack="1" checked/);
  // 選び直して、変わったあとの目安が違う内容になると、確認は外れる
  x.IU._change({ dataset: { impChoice: "3" }, value: "legacy" });
  assert.match(x.html(), /data-imp-act="commit"[^>]* disabled/);
  assert.doesNotMatch(x.html(), /data-imp-ack="1" checked/);
  x.IU._change({ dataset: { impAck: "1" }, checked: true });
  assert.doesNotMatch(x.html(), /data-imp-act="commit"[^>]* disabled/);
});

test("R2: 選んだ結果で重なって外れた回は、行・期間・理由つきで一覧に出る（選択肢の無い「新規」の行も）", async () => {
  const x = setup({ skin: false, stateCycles: [H.cyc(1, "2031-10-17", "2031-10-21"), H.cyc(2, "2031-11-14", null)] });
  x.toFiles();
  await x.pick("cycles", csvOf(["2031-07-05,2031-07-10,2031-06-30", "2031-06-25,2031-07-01,"]));
  x.click("files-next");
  x.IU._change({ dataset: { impChoice: "2" }, value: "legacy" });
  const t = x.text();
  assert.match(t, /追加できない回（1件）/);
  assert.match(t, /3行目（2031\/06\/25/);
  assert.match(x.html(), /data-imp-act="commit"[^>]* disabled/);
  assert.match(t, /重なる回があります/);
});

test("R3: 手動上書きなのに Day もフェーズも使えない行は、件数と行を③に出す", async () => {
  const x = setup({ cycles: false });
  x.toFiles();
  await x.pick("skin", H.csv(H.SKIN_HEADER, [H.skinRow("2031-06-05", 1, { manual: "1", day: "75", phase: "unknown" }), H.skinRow("2031-06-19", 2)]));
  assert.ok(x.IU._s.files.skin.ok, JSON.stringify(x.IU._s.files.skin.message));
  x.click("files-next");
  assert.match(x.text(), /手動上書きの値がない行：1件/);
  assert.match(x.text(), /2行目（2031\/06\/05）/);
});

test("R4: 失敗の画面（容量不足・送信中）の間と、F2 で書き出す前は、更新の前に確認を出す", async () => {
  const x = setup();
  await x.toConfirm();
  const s = x.IU._s;
  s.stage = "fail";
  s.fail = { kind: "import", code: "NOT_WRITTEN", quota: true };
  assert.equal(x.IU.hasDraft(), true);
  s.fail = { kind: "import", code: "SYNC_BUSY" };
  assert.equal(x.IU.hasDraft(), true);
  s.fail = { kind: "import", code: "STATE_MISMATCH", exported: false };
  assert.equal(x.IU.hasDraft(), true);
  s.fail = { kind: "import", code: "STATE_MISMATCH", exported: true };
  assert.equal(x.IU.hasDraft(), false);
  s.fail = { kind: "undo", code: "STALE_TAB", exported: false };
  assert.equal(x.IU.hasDraft(), true);
  // ファイルが残っていない F1 は、失う入力がない
  s.fail = { kind: "undo", code: "SYNC_BUSY" };
  s.files = { skin: null, cycles: null };
  assert.equal(x.IU.hasDraft(), false);
});

test("R6: 取り消しの確認で「先にバックアップを書き出す」を押すと、成功・キャンセル・失敗の表示が出る", async () => {
  const x = await importedX();
  const createdAt = x.IU._s.result.createdAt;
  x.click("close-result-anyway");
  x.click("undo-open", createdAt);
  assert.doesNotMatch(x.text(), /書き出しました。保存先|キャンセルしました|書き出せませんでした/);
  await x.IU._exportBackup();
  assert.match(x.text(), /書き出しました。保存先にファイルがあることを確かめて/);
  x.mode("cancel");
  await x.IU._exportBackup();
  assert.match(x.text(), /キャンセルしました/);
  x.mode("throw");
  await x.IU._exportBackup();
  assert.match(x.text(), /書き出せませんでした/);
  assert.equal(x.IU._s.stage, "undoConfirm");
});

test("軽微: 再実行の表示は「取り込み済み（旧ツールの開始日）」と区別する。③の ⓘ に、同じ日の行と月経の例外の説明がある", async () => {
  const x = await importedX();
  x.click("close-result-anyway");
  x.IU._s.files = { skin: null, cycles: null };
  x.toFiles();
  await x.pick("cycles", H.appendixCycleCsv());
  x.click("files-next");
  x.IU._st().open["cy-list"] = true;
  x.render();
  assert.match(x.text(), /2031\/05\/31 開始\）：取り込み済み（旧ツールの開始日）|旧ツールの開始日 2031\/05\/31）：取り込み済み（旧ツールの開始日）/);
  assert.match(x.text(), /編集して残した記録と同じ日の別の行は「同じ日の記録がある」/);
  assert.match(x.text(), /月経の行を元の期間と重ならない日付へ直した行/);
});

test("R6-a: 取り消しの確認の書き出し成功の文言に、①用の「2.で選んでください」を使わない", async () => {
  const x = await importedX();
  const createdAt = x.IU._s.result.createdAt;
  x.click("close-result-anyway");
  x.click("undo-open", createdAt);
  await x.IU._exportBackup();
  assert.match(x.text(), /書き出しました。保存先にファイルがあることを確かめてください。/);
  assert.doesNotMatch(x.text(), /2\.で選んでください/);
});

test("軽微1: 取り込み案の作成で例外が出ても、固まらず失敗画面になる（保存は0回）", async () => {
  const x = setup();
  await x.toConfirm();
  for (const [line, v] of Object.entries(H.appendixChoices())) x.IU._change({ dataset: { impChoice: line }, value: v });
  if (/data-imp-ack/.test(x.html())) x.IU._change({ dataset: { impAck: "1" }, checked: true });
  x.IU._input = () => {
    throw new Error("テスト用の例外");
  };
  x.click("commit");
  assert.equal(x.IU._s.busy, false);
  assert.equal(x.IU._s.stage, "fail");
  assert.equal(x.env.ls.stateSets, 0);
});

// ---------- 2026-12-24 iPhone 実機の指摘 ----------

const named = (name, s) => ({ name, size: s.length, arrayBuffer: async () => new TextEncoder().encode(s).buffer, text: async () => s });
const choose = (x, kind, file) => x.IU._onCsvFile(kind, { files: file ? [file] : [], value: "x" });

test("②: 選んだファイル名が出る。選び直すと替わり、選ばずに閉じると前のまま、外すと未選択に戻る", async () => {
  const x = setup();
  x.toFiles();
  assert.equal((x.text().match(/まだ選んでいません/g) || []).length, 2);
  await choose(x, "skin", named("skin-a.csv", H.appendixSkinCsv()));
  assert.match(x.text(), /選んだファイル：skin-a\.csv/);
  assert.equal((x.text().match(/まだ選んでいません/g) || []).length, 1);
  assert.match(x.html(), />選び直す<input type="file"[^>]*data-imp-file="skin"/);
  await choose(x, "skin", named("<b>skin-b.csv", H.appendixSkinCsv()));
  assert.doesNotMatch(x.text(), /skin-a\.csv/);
  assert.match(x.html(), /選んだファイル：&lt;b&gt;skin-b\.csv/);
  await choose(x, "skin", null);
  assert.match(x.text(), /選んだファイル：/);
  await choose(x, "cycles", named("cycle-bad.csv", "x"));
  assert.match(x.text(), /選んだファイル：cycle-bad\.csv/); // 読めなくても、どれを選んだかは出る
  x.click("cycles-clear");
  assert.doesNotMatch(x.text(), /cycle-bad\.csv/);
});

test("①: 選んだバックアップの名前が出て、選び直しの前に戻ると消える", async () => {
  const x = setup();
  x.click("start");
  assert.match(x.text(), /まだ選んでいません/);
  await x.IU._onBackupFile({ files: [named("backup-a.json", x.backupText())], value: "x" });
  assert.match(x.text(), /選んだファイル：backup-a\.json/);
  assert.match(x.text(), /今の内容と同じです/);
  x.click("to-backup");
  assert.doesNotMatch(x.text(), /backup-a\.json/);
  assert.match(x.text(), /まだ選んでいません/);
});

test("取り込みと取り消しのあと、保存容量の表示だけを作り直す（開閉は保つ）", async () => {
  const x = setup();
  let renders = 0;
  const card = { open: true, set outerHTML(v) { this.written = v; renders++; this.open = false; } };
  x.doc.querySelector = (q) => (q === "details.storage-usage" ? card : null);
  vm.runInContext(`BackupUI._storageUsageHtml = () => "<details class=\\"storage-usage\\">新しい表示</details>";`, x.env.ctx);
  await x.toConfirm();
  assert.equal(renders, 0);
  for (const [line, v] of Object.entries(H.appendixChoices())) x.IU._change({ dataset: { impChoice: line }, value: v });
  if (/data-imp-ack/.test(x.html())) x.IU._change({ dataset: { impAck: "1" }, checked: true });
  x.click("commit");
  await flush();
  assert.equal(x.IU._s.stage, "result");
  const createdAt = x.IU._s.result.createdAt;
  assert.equal(renders, 1);
  assert.match(card.written, /新しい表示/);
  assert.equal(card.open, true);
  x.IU._finish();
  x.click("undo-open", createdAt);
  if (/data-imp-undo-ack/.test(x.html())) x.IU._change({ dataset: { impUndoAck: "1" }, checked: true });
  x.click("undo-commit");
  await flush();
  assert.equal(x.IU._s.stage, "undoResult");
  assert.equal(renders, 2);
});

test("無効なボタンは、ダイアログの外でも薄く表示する", () => {
  assert.match(read("css/style.css"), /\.btn-primary:disabled,\s*\.btn-secondary:disabled,\s*\.btn-text:disabled\s*\{[^}]*opacity:\s*0\.45/);
});

// ---------- 2026-12-24 「やめる」の確認（ファイルを選んだあとだけ） ----------

test("やめる: ファイルを選ぶ前は、①でも②でも確認せずに入口へ戻る", () => {
  const x = setup();
  x.click("start");
  x.click("cancel");
  assert.equal(x.IU._s.stage, "idle");
  x.toFiles(); // ここではバックアップをファイル欄から選んでいない
  x.click("cancel");
  assert.equal(x.IU._s.stage, "idle");
  assert.doesNotMatch(x.text(), /中断しますか/);
});

test("やめる: CSV を選んだあとは確認を1回出し、続けると画面と選択が残り、中断すると入口へ戻る", async () => {
  const x = setup();
  x.toFiles();
  await choose(x, "skin", named("skin-a.csv", H.appendixSkinCsv()));
  const saved = x.env.ctx.localStorage.getItem("bodyGarden.state");
  x.click("cancel");
  assert.equal(x.IU._s.stage, "files");
  assert.match(x.text(), /取り込みを中断しますか？/);
  assert.match(x.text(), /選んだファイルと選んだ内容は消えます。今回の記録はまだ追加していません。/);
  x.click("cancel");
  assert.equal((x.html().match(/class="import-confirm"/g) || []).length, 1);
  x.click("cancel-keep");
  assert.equal(x.IU._s.stage, "files");
  assert.doesNotMatch(x.text(), /中断しますか/);
  assert.match(x.text(), /選んだファイル：skin-a\.csv/);
  x.click("cancel");
  x.click("cancel-stop");
  assert.equal(x.IU._s.stage, "idle");
  assert.equal(x.IU._s.files.skin, null);
  assert.equal(x.env.ctx.localStorage.getItem("bodyGarden.state"), saved);
});

test("やめる: ①でバックアップを選んだあとも確認し、ほかの操作をすると確認は閉じる", async () => {
  const x = setup();
  x.click("start");
  await x.IU._onBackupFile({ files: [named("backup-a.json", x.backupText())], value: "x" });
  x.click("cancel");
  assert.match(x.text(), /中断しますか/);
  x.click("backup-next");
  assert.equal(x.IU._s.stage, "files");
  assert.doesNotMatch(x.text(), /中断しますか/);
  x.click("cancel"); // ①で選んだあとなので、②でも確認する
  assert.match(x.text(), /中断しますか/);
  await choose(x, "cycles", named("cycle-a.csv", H.appendixCycleCsv()));
  assert.doesNotMatch(x.text(), /中断しますか/);
});
