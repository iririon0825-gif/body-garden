// v36.5.1 まとめて入力の画面（PasteUI）テストの共通部品。偽の画面（innerHTML と、押した操作・入力）で動かす。すべて架空のデータ（2031年・「架空メモ」）。
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const H = require("./paste-helpers");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const SKIN_LINE = (date, n) => `${date}, ${70 + n}, ${30 + n}, ${10 + n}, ${11 + n}, ${12 + n}, ${13 + n}, ${14 + n}, ${15 + n}, ${16 + n}, ${17 + n}, ${18 + n}, 架空メモ${n}`;
const SKIN_HEADER = "日付, 肌スコア, 肌年齢, シミ, シワ, キメ, 水分, くすみ, 毛穴, 弾力, 下顔ハリ, 上顔ハリ, メモ";

function setupUI({ kind = "skin", mutate, stateMutate } = {}) {
  const t = H.setupPaste({ stub: false, mutate: mutate || stateMutate });
  const env = t.env;
  const state = env.get ? t.s : t.s;
  const root = { innerHTML: "", fields: [], listeners: {}, addEventListener(ev, f) { (this.listeners[ev] = this.listeners[ev] || []).push(f); }, querySelectorAll() { return this.fields; }, querySelector() { return null; } };
  const f3 = { innerHTML: "", addEventListener() {}, id: "import-f3-screen" };
  const exported = [];
  const ui = { state, lineIcon: () => "" };
  env.ctx.document = { getElementById: (id) => (id === "import-f3-screen" ? f3 : null), querySelectorAll: () => [], querySelector: () => null, createElement: () => f3, body: { insertBefore() {} } };
  env.ctx.UI = ui;
  env.ctx.navigator = { userAgent: "test", platform: "x", maxTouchPoints: 0 };
  env.ctx.location = { origin: "http://localhost", reload() { env.reloads = (env.reloads || 0) + 1; } };
  env.ctx.banners = [];
  env.ctx.exportedBackups = exported;
  vm.runInContext(
    `function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
     var BackupUI = { storageUsage: () => ({ state: 1000, preMigration: 0, preRestore: 0, corrupted: 0, otherBodyGarden: 0, otherApps: 0, total: 1000 }), showBanner(k){ banners.push(k); }, showReadOnlyBannerIfNeeded(){} };
     var __exportMode = "ok";
     Backup.exportFile = async (s) => { if (__exportMode === "throw") throw new Error("x"); if (__exportMode === "cancel") return { ok: true, cancelled: true }; exportedBackups.push(Backup.serialize(s)); return { ok: true }; };
     var SkinUI = { renderScreen() { __rendered(); }, closePaste() { __closed++; } };
     var __closed = 0; function __rendered(){}`,
    env.ctx
  );
  vm.runInContext(read("js/ui-import.js"), env.ctx, { filename: "ui-import.js" });
  vm.runInContext(read("js/ui-paste.js"), env.ctx, { filename: "ui-paste.js" });
  const PU = env.get("PasteUI");
  const IU = env.get("ImportUI");
  IU._clock = () => H.NOW;
  PU._clock = () => H.NOW;
  const x = { ...t, env, state, root, f3, ui, PU, IU, exported, kind };
  // 画面の描き直しは、いまの html を root に入れる
  PU.setHost("skin", { rerender() { root.innerHTML = PU.html("skin", ui.state); }, close() { x.closed = (x.closed || 0) + 1; PU._ss.skin = null; } });
  PU.setHost("placenta", { rerender() { root.innerHTML = PU.html("placenta", ui.state); }, close() { x.closed = (x.closed || 0) + 1; PU._ss.placenta = null; } });
  PU.bind("skin", root);
  x.mode = (m) => vm.runInContext(`__exportMode = ${JSON.stringify(m)}`, env.ctx);
  x.html = () => root.innerHTML;
  x.text = () => text(root.innerHTML);
  x.s = (k = kind) => PU._st(k);
  x.draw = (k = kind) => { root.innerHTML = PU.html(k, ui.state); };
  x.act = (act, dataset = {}, k = kind) => PU._act(k, act, { dataset });
  x.type = (value, k = kind) => { const s = PU._st(k); s.text = value; };
  x.field = (rowId, key, value, k = kind) => PU._onFieldInput(k, rowId, key, value);
  x.change = (dataset, extra = {}, k = kind) => PU._onChange(k, { dataset, value: extra.value, checked: extra.checked, type: extra.type });
  x.check = (txt, k = kind) => { x.type(txt, k); x.draw(k); x.act("check", {}, k); x.draw(k); };
  x.backupText = () => env.Backup.serialize(ui.state);
  x.rawNow = () => env.ls.map.get(env.STORAGE_KEY);
  return x;
}

module.exports = { ...H, setupUI, read, text, SKIN_LINE, SKIN_HEADER };
