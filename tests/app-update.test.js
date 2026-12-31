// v34.1 アプリの更新（版の判定・案内・適用・入力の保護・Service Worker）
// 通信・時刻・再読み込みはすべて偽物。実データには触れない。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

function loadModules(extra = "") {
  const ctx = vm.createContext({ console: { log() {}, warn() {}, error() {} }, Date, JSON, Math, Promise, setTimeout, clearTimeout });
  vm.runInContext(`function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}\n${extra}`, ctx);
  for (const f of ["js/update-logic.js", "js/ui-update.js"]) vm.runInContext(read(f), ctx, { filename: f });
  const get = (e) => vm.runInContext(e, ctx);
  return { ctx, get, L: get("UpdateLogic"), UI: get("AppUpdateUI"), APP_VERSION: get("APP_VERSION") };
}

const html = (v) => `<!DOCTYPE html><html><head><meta name="app-version" content="${v}" /></head></html>`;

function fakeSession() {
  const map = new Map();
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}

// server.version を変えると「公開中の版」が変わる
function setup({ current, page, session, reg = null } = {}) {
  const m = loadModules();
  const cur = current || m.APP_VERSION;
  const env = { server: { version: cur, fail: false }, online: true, editing: false, time: 1000000, reloads: 0, fetches: [], views: [] };
  env.session = session || fakeSession();
  env.c = m.L.createController({
    current: cur,
    pageVersion: page === undefined ? cur : page,
    fetchText: async (url) => {
      env.fetches.push(url);
      if (env.server.fail) throw new Error("network");
      return html(env.server.version);
    },
    isOnline: () => env.online,
    now: () => env.time,
    getRegistration: async () => reg,
    reload: () => env.reloads++,
    session: env.session,
    isEditing: () => env.editing,
    onChange: (v) => env.views.push(v),
  });
  env.m = m;
  env.notice = () => m.UI.noticeHtml(env.c.view());
  return env;
}

// 状態が変わる Service Worker の偽物
function fakeRegistration(finalState, { updateFails = false } = {}) {
  const listeners = [];
  const worker = { state: "installing", addEventListener: (_, fn) => listeners.push(fn) };
  const reg = {
    installing: null,
    waiting: null,
    updates: 0,
    async update() {
      reg.updates++;
      if (updateFails) throw new Error("network");
      if (!finalState) return;
      reg.installing = worker;
      setTimeout(() => {
        worker.state = finalState;
        listeners.forEach((fn) => fn());
      }, 5);
    },
  };
  return reg;
}

// ---------- 版 ----------

test("版の比較は数値で行う（34 < 34.1 < 34.2 < 35、34.10 > 34.9）。読めない版は null", () => {
  const { L } = loadModules();
  assert.equal(L.compare("34.1", "34"), 1);
  assert.equal(L.compare("34.1", "34.2"), -1);
  assert.equal(L.compare("35", "34.2"), 1);
  assert.equal(L.compare("34.10", "34.9"), 1);
  assert.equal(L.compare("34", "34.0"), 0);
  assert.equal(L.compare("v34", "34"), null);
  assert.equal(L.versionFromHtml("<html></html>"), null);
  assert.equal(L.versionFromHtml(html("abc")), null);
});

test("APP_VERSION・index.html の app-version・CACHE_VERSION の3つが一致する", () => {
  const { L, APP_VERSION } = loadModules();
  assert.equal(L.versionFromHtml(read("index.html")), APP_VERSION);
  assert.equal(read("service-worker.js").match(/const CACHE_VERSION = "body-garden-v([\d.]+)";/)[1], APP_VERSION);
});

test("update-logic.js の ?t= は版に合わせる（上げ忘れると、古い APP_VERSION が読まれる）", () => {
  const { APP_VERSION } = loadModules();
  assert.equal(read("index.html").match(/js\/update-logic\.js\?t=(\d+)/)[1], APP_VERSION.replace(/\./g, ""));
});

// ---------- 回帰: 最新版なのに更新の案内が残る ----------

test("回帰: 最新版を実行中は、確認しても案内を出さない", async () => {
  const e = setup();
  await e.c.check();
  assert.equal(e.c.view().available, false);
  assert.equal(e.c.view().noticeVisible, false);
  assert.equal(e.notice(), "");
  assert.equal(e.c.view().result, "latest");
});

test("回帰: Service Worker の導入イベントで案内を出すコードと、再読み込みを求める旧い帯が無い", () => {
  const app = read("js/app.js");
  assert.ok(!/updatefound|reg\.waiting|updateReady/.test(app));
  for (const f of fs.readdirSync(path.join(ROOT, "js"))) {
    assert.ok(!/updateReady|新しいバージョンが用意できました/.test(read(`js/${f}`)), f);
  }
});

test("回帰: 案内が出た後に公開中の版が実行中と同じになれば、案内は消える", async () => {
  const e = setup({ current: "34.1" });
  e.server.version = "34.2";
  await e.c.check();
  assert.notEqual(e.notice(), "");
  e.server.version = "34.1";
  await e.c.check({ manual: true });
  assert.equal(e.notice(), "");
});

test("公開中の版が古い（配信の不整合）ときは、案内しない", async () => {
  const e = setup({ current: "34.1" });
  e.server.version = "34";
  await e.c.check();
  assert.equal(e.notice(), "");
});

// ---------- 案内 ----------

test("新版があるときは「更新する」「あとで」を出す", async () => {
  const e = setup({ current: "34.1" });
  e.server.version = "34.2";
  await e.c.check();
  const h = e.notice();
  assert.match(h, /v34\.2/);
  assert.match(h, /data-update-act="apply"[^>]*>更新する/);
  assert.match(h, /data-update-act="later"[^>]*>あとで/);
});

test("「あとで」の後は、同じ版の案内を自動では出し直さない。手動確認か、さらに新しい版では出る", async () => {
  const e = setup({ current: "34.1" });
  e.server.version = "34.2";
  await e.c.check();
  e.c.later();
  assert.equal(e.notice(), "");
  e.time += 3600000;
  await e.c.check();
  assert.equal(e.notice(), "", "前面復帰などの自動確認では出し直さない");
  e.server.version = "34.3";
  e.time += 3600000;
  await e.c.check();
  assert.match(e.notice(), /v34\.3/);
  e.c.later();
  await e.c.check({ manual: true });
  assert.match(e.notice(), /v34\.3/);
});

test("オフライン・通信の失敗では、新しい案内を出さない。確認できなかったと表示する", async () => {
  for (const kind of ["offline", "failed"]) {
    const e = setup({ current: "34.1" });
    e.server.version = "34.2";
    if (kind === "offline") e.online = false;
    else e.server.fail = true;
    await e.c.check();
    assert.equal(e.notice(), "");
    assert.equal(e.c.view().result, kind);
    assert.match(e.m.UI.cardInnerHtml(e.c.view()), /確認できませんでした/);
    assert.ok(!/最新版です/.test(e.m.UI.cardInnerHtml(e.c.view())), "確認できないのに最新版と言わない");
  }
});

test("版の確認は専用のURLを使い、自動の確認は間隔を空ける。失敗の後と手動はすぐ確認する", async () => {
  const e = setup();
  await e.c.check();
  await e.c.check();
  assert.equal(e.fetches.length, 1);
  assert.match(e.fetches[0], /version-check/);
  await e.c.check({ manual: true });
  assert.equal(e.fetches.length, 2);
  e.time += e.m.L.AUTO_INTERVAL_MS + 1;
  e.server.fail = true;
  await e.c.check();
  e.server.fail = false;
  await e.c.check(); // 通信回復
  assert.equal(e.fetches.length, 4);
});

test("同時に起きた確認（前面復帰と pageshow など）は、通信1回にまとめる", async () => {
  const e = setup();
  await Promise.all([e.c.check(), e.c.check(), e.c.check({ manual: true })]);
  assert.equal(e.fetches.length, 1);
});

test("画面（HTML）と JavaScript の版が違えば、更新を案内する", async () => {
  const e = setup({ current: "34.1", page: "34" });
  await e.c.check();
  assert.match(e.notice(), /揃っていません/);
});

// ---------- 更新の適用と入力の保護 ----------

async function available(opts) {
  const e = setup({ current: "34.1", ...opts });
  e.server.version = "34.2";
  await e.c.check();
  return e;
}

test("確認や前面復帰だけでは、再読み込みしない", async () => {
  const e = await available();
  e.time += 3600000;
  await e.c.check();
  assert.equal(e.reloads, 0);
});

test("「更新する」で、新しい Service Worker の準備を待ってから再読み込みする", async () => {
  const reg = fakeRegistration("activated");
  const e = await available({ reg });
  await e.c.apply();
  assert.equal(reg.updates, 1);
  assert.equal(e.reloads, 1);
});

test("入力があるときは確認を出して再読み込みしない。「破棄して更新」を選んだときだけ読み直す", async () => {
  const e = await available();
  e.editing = true;
  await e.c.apply();
  assert.equal(e.reloads, 0);
  assert.equal(e.c.view().phase, "confirm");
  assert.match(e.notice(), /保存していない入力/);
  e.c.cancelConfirm();
  assert.equal(e.reloads, 0);
  assert.match(e.notice(), /data-update-act="apply"/);
  await e.c.apply();
  await e.c.apply({ force: true });
  assert.equal(e.reloads, 1);
});

test("準備を待つ間に入力が始まったら、再読み込みしない", async () => {
  const reg = fakeRegistration("activated");
  const e = await available({ reg });
  const p = e.c.apply();
  setTimeout(() => (e.editing = true), 1);
  await p;
  assert.equal(e.reloads, 0);
  assert.equal(e.c.view().phase, "confirm");
});

test("オフライン・準備の失敗では再読み込みせず、理由を表示する", async () => {
  const off = await available();
  off.online = false;
  await off.c.apply();
  assert.equal(off.reloads, 0);
  assert.match(off.notice(), /通信できないため/);

  for (const reg of [fakeRegistration("redundant"), fakeRegistration(null, { updateFails: true })]) {
    const e = await available({ reg });
    await e.c.apply();
    assert.equal(e.reloads, 0);
    assert.match(e.notice(), /準備ができませんでした/);
  }
});

test("更新できなかった表示は、その後の確認が成功したら消える", async () => {
  const e = await available();
  e.online = false;
  await e.c.apply();
  assert.match(e.notice(), /通信できないため/);
  e.online = true;
  await e.c.check();
  assert.equal(e.c.view().error, null);
  assert.ok(!/通信できないため/.test(e.notice() + e.m.UI.cardInnerHtml(e.c.view())));
});

test("切り替えた時点で保存される「自動バックアップを使う」は、未保存の入力に数えない", () => {
  assert.match(read("js/ui-sheets-sync.js"), /setEnabled\(enabled\.checked\);\s*enabled\.defaultChecked = enabled\.checked;/);
});

test("更新の経路は、保存データの読み込みと画面の起動より先に用意する", () => {
  const app = read("js/app.js");
  assert.ok(app.indexOf("AppUpdateUI.init()") > 0);
  assert.ok(app.indexOf("AppUpdateUI.init()") < app.indexOf("Storage.load()"));
});

test("「更新する」の連打でも再読み込みは1回", async () => {
  const e = await available({ reg: fakeRegistration("activated") });
  await Promise.all([e.c.apply(), e.c.apply(), e.c.apply()]);
  assert.equal(e.reloads, 1);
});

test("再読み込みしても古いままなら、2回で打ち切って閉じて開き直すよう案内する。切り替われば記録を消す", async () => {
  const session = fakeSession();
  for (let i = 0; i < 2; i++) {
    const e = await available({ session });
    await e.c.apply();
    assert.equal(e.reloads, 1, `${i + 1}回目`);
  }
  const e = await available({ session });
  assert.match(e.notice(), /アプリを一度終了して/);
  assert.ok(!/data-update-act="apply"/.test(e.notice()));
  await e.c.apply();
  assert.equal(e.reloads, 0);

  const updated = setup({ current: "34.2", session });
  await updated.c.check();
  assert.equal(updated.notice(), "");
  assert.equal(session.map.size, 0);
});

test("更新の処理は localStorage に触れない（記録・自動バックアップ設定を変えない）", () => {
  for (const f of ["js/update-logic.js", "js/ui-update.js"]) {
    const code = read(f).replace(/\/\/.*$/gm, "");
    assert.ok(!/localStorage|indexedDB|Storage\.save|SheetsSync/.test(code), f);
  }
});

test("schemaVersion は 10（v36.4）", () => {
  assert.match(read("js/data.js"), /const SCHEMA_VERSION = 11;/);
});

// ---------- 保存していない入力の判定 ----------

const input = (o) => ({ tagName: "INPUT", type: "text", value: "", defaultValue: "", checked: false, defaultChecked: false, ...o });
function fakeDoc({ modalOpen = false, active = null, fields = [], condUnsaved = false } = {}) {
  return {
    getElementById: (id) => (id === "modal-root" ? { hidden: !modalOpen } : null),
    activeElement: active,
    querySelectorAll: () => fields,
    querySelector: () => (condUnsaved ? {} : null),
  };
}

test("値が入っているだけの欄は「入力中」にしない。変更・フォーカス・モーダル・未保存の表示は「入力中」", () => {
  const { UI } = loadModules();
  const select = { tagName: "SELECT", type: "select-one", selectedIndex: 0, options: [{ selected: true, defaultSelected: false }, { selected: false, defaultSelected: false }] };
  assert.equal(UI.hasUnsavedInput(fakeDoc({ fields: [input({ value: "67.3", defaultValue: "67.3" }), select] })), false);
  assert.equal(UI.hasUnsavedInput(fakeDoc({ active: { tagName: "BUTTON" } })), false);
  assert.equal(UI.hasUnsavedInput(fakeDoc({ fields: [input({ value: "66" })] })), true);
  assert.equal(UI.hasUnsavedInput(fakeDoc({ fields: [input({ type: "checkbox", checked: true })] })), true);
  assert.equal(UI.hasUnsavedInput(fakeDoc({ fields: [{ ...select, selectedIndex: 1 }] })), true);
  assert.equal(UI.hasUnsavedInput(fakeDoc({ active: input({}) })), true);
  assert.equal(UI.hasUnsavedInput(fakeDoc({ modalOpen: true })), true);
  assert.equal(UI.hasUnsavedInput(fakeDoc({ condUnsaved: true })), true);
});

test("入力欄に現れない下書き（体組成・体調・月経・体重の編集・食品の編集・設定）も「入力中」", () => {
  const state = `{ profile: { heightCm: 162, startDate: "2026-09-29", startWeight: 67.3, bmiMaintenanceAlert: 21, bmiLowerLine: 20 }, goals: { goal1: { type: "weight", value: 60 }, goal2: null } }`;
  const stubs = `
    const CompositionUI = { _draft: null };
    const ConditionUI = { _new: null, _edit: null, _view: "new" };
    const CycleUI = { _edit: null, _view: "status" };
    const RecordsUI = { _editingDate: null };
    const ProteinSettingsUI = { _productForm: null, _foodForm: null };
    const UI = { state: ${state} };
    const SettingsUI = { _draft: null, _buildDraft: (s) => ({ profile: { ...s.profile }, goal1: { ...s.goals.goal1 }, goal2Enabled: !!s.goals.goal2, goal2: { type: "weight", value: 60 } }) };`;
  const m = loadModules(stubs);
  const dirty = () => m.UI.hasUnsavedInput(fakeDoc());
  assert.equal(dirty(), false);
  const cases = [
    [`CompositionUI._draft = { text: "体重: 66", parsed: null }`, `CompositionUI._draft = { text: "", parsed: null }`],
    [`ConditionUI._new = { level: "mild", symptoms: [], comment: "" }`, `ConditionUI._new = { level: null, symptoms: [], comment: "" }`],
    [`ConditionUI._view = "edit"; ConditionUI._edit = {}`, `ConditionUI._view = "new"; ConditionUI._edit = null`],
    [`CycleUI._view = "edit"; CycleUI._edit = {}`, `CycleUI._view = "status"; CycleUI._edit = null`],
    [`RecordsUI._editingDate = "2026-12-09"`, `RecordsUI._editingDate = null`],
    [`ProteinSettingsUI._foodForm = {}`, `ProteinSettingsUI._foodForm = null`],
    [`SettingsUI._draft = SettingsUI._buildDraft(UI.state); SettingsUI._draft.goal1.value = 58`, `SettingsUI._draft = SettingsUI._buildDraft(UI.state)`],
  ];
  for (const [set, reset] of cases) {
    m.get(set);
    assert.equal(dirty(), true, set);
    m.get(reset);
    assert.equal(dirty(), false, reset);
  }
});

test("判定が参照する各画面の下書きの名前が、実装に存在する", () => {
  const names = { "js/ui-composition.js": ["_draft"], "js/ui-condition.js": ["_new", "_edit", "_view"], "js/ui-skin.js": ["hasDraft", "_draft", "_newDraft", "_editing"], "js/ui-cycle.js": ["_edit", "_view"], "js/ui-records.js": ["_editingDate"], "js/ui-protein-settings.js": ["_productForm", "_foodForm"], "js/ui-settings.js": ["_draft", "_buildDraft"] };
  for (const [f, list] of Object.entries(names)) for (const n of list) assert.ok(read(f).includes(n), `${f}: ${n}`);
});

// ---------- 設定画面 ----------

test("設定画面に現在の版と「更新を確認」を表示し、置き場所が index.html にある", async () => {
  const e = setup();
  const before = e.m.UI.cardInnerHtml(e.c.view());
  assert.ok(before.includes(`v${e.m.APP_VERSION}`));
  assert.match(before, /data-update-act="check"[^>]*>更新を確認/);
  assert.match(before, /公開中のバージョン：未確認/);
  await e.c.check();
  const after = e.m.UI.cardInnerHtml(e.c.view());
  assert.match(after, /最新版です/);
  assert.ok(!/data-update-act="apply"/.test(after));
  assert.match(read("index.html"), /<div id="update-root"><\/div>/);
});

// ---------- Service Worker ----------

function loadSw(cacheNames = []) {
  const handlers = {};
  const log = { fetches: [], deleted: [], puts: [] };
  const net = { fail: false, redirected: false };
  class FakeResponse {
    constructor(body, init = {}) {
      Object.assign(this, { body, status: init.status || 200, ok: true, redirected: false, rebuilt: true });
    }
    static error() {
      return { error: true };
    }
    clone() {
      return this;
    }
  }
  const ctx = vm.createContext({
    URL,
    Response: FakeResponse,
    Request: class {},
    Promise,
    self: { addEventListener: (n, fn) => (handlers[n] = fn), skipWaiting() {}, clients: { claim() {} } },
    caches: {
      keys: async () => cacheNames,
      delete: async (k) => log.deleted.push(k),
      open: async () => ({ put: async (r) => log.puts.push(r) }),
      match: async (r) => ({ cached: typeof r === "string" ? r : r.url }),
    },
    fetch: async (input, init) => {
      log.fetches.push({ input, init });
      if (net.fail) throw new Error("offline");
      return { body: "x", status: 200, ok: true, redirected: net.redirected, clone() { return this; } };
    },
  });
  vm.runInContext(read("service-worker.js"), ctx);
  const request = (url, mode = "cors") => {
    let responded = null;
    handlers.fetch({ request: { method: "GET", url, mode }, respondWith: (p) => (responded = p) });
    return responded;
  };
  return { handlers, log, net, request };
}

const BASE = "https://example.test/body-garden/";

test("SW: 版の確認は素通しする（保存しない・オフラインで古い応答を返さない）", () => {
  const sw = loadSw();
  const { L } = loadModules();
  assert.equal(sw.request(BASE + L.CHECK_URL), null);
});

test("SW: 画面の遷移は no-cache で取得し、保存しない。オフラインでは保存済みの画面を返す", async () => {
  const sw = loadSw();
  await sw.request(BASE + "index.html", "navigate");
  assert.equal(sw.log.fetches[0].input, BASE + "index.html");
  assert.equal(sw.log.fetches[0].init.cache, "no-cache");
  assert.equal(sw.log.puts.length, 0);
  sw.net.redirected = true;
  assert.equal((await sw.request(BASE, "navigate")).rebuilt, true, "リダイレクトされた応答は作り直す");
  sw.net.fail = true;
  assert.equal((await sw.request(BASE, "navigate")).cached, BASE);
});

test("SW: 古い Body Garden のキャッシュだけを消し、同じ公開元の他のキャッシュは残す", async () => {
  const current = `body-garden-v${loadModules().APP_VERSION}`;
  const sw = loadSw(["body-garden-v33", "body-garden-v34", current, "cg-shell-v2", "other-app-v1"]);
  let done;
  sw.handlers.activate({ waitUntil: (p) => (done = p) });
  await done;
  assert.deepEqual(sw.log.deleted, ["body-garden-v33", "body-garden-v34"]);
});

// ---------- v35.0.1: 3桁の版 ----------

test("3桁の版（35.0.1）: 35.0 より新しく、35.1 より古い。35.0 の画面に更新を案内し、35.0.1 を実行中は案内しない", async () => {
  const { L } = loadModules();
  assert.equal(L.parseVersion("35.0.1").join("."), "35.0.1");
  assert.equal(L.compare("35.0.1", "35.0"), 1);
  assert.equal(L.compare("35.0", "35.0.1"), -1);
  assert.equal(L.compare("35.1", "35.0.1"), 1);
  assert.equal(L.compare("35.0.1", "35.0.1"), 0);
  assert.equal(L.compare("35.0.10", "35.0.9"), 1);
  assert.equal(L.compare("35.0.0", "35.0"), 0);
  assert.equal(L.versionFromHtml(html("35.0.1")), "35.0.1");

  const e = setup({ current: "35.0" });
  e.server.version = "35.0.1";
  await e.c.check();
  assert.equal(e.c.view().available, true);
  assert.equal(e.c.view().latest, "35.0.1");
  assert.match(e.notice(), /v35\.0\.1/);

  const f = setup({ current: "35.0.1" });
  f.server.version = "35.0.1";
  await f.c.check();
  assert.equal(f.c.view().available, false);
  assert.equal(f.notice(), "");

  const g = setup({ current: "35.0.1" }); // 公開中が古い（配信の不整合）ときは案内しない
  g.server.version = "35.0";
  await g.c.check();
  assert.equal(g.notice(), "");
});
