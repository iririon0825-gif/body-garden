// v36.5.1 担当C2：Placenta の入口・履歴の整合・取り消し。画面（PlacentaUI）と文章の部品（PasteUI）をつなぐ配線を確かめる。
// 日付・値・メモはすべて架空（2031年・「架空メモ」）。実データには触れない。設計：body-garden-docs/v36.5.1-design.md §2・§4-1・§5-4・§10。

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { setupUI, read, text, put } = require("./paste-ui-helpers");

const placentaOf = (x) => x.env.get("PlacentaUI");
const PLA = (x) => x.env.get("PlacentaLogic");
const clone = (v) => JSON.parse(JSON.stringify(v));

// 記録タブの Placenta の欄（#placenta-root）の代役と、PlacentaUI を読み込んだ環境
function setup() {
  const x = setupUI({ kind: "placenta" });
  const listeners = {};
  const rootEl = {
    innerHTML: "",
    scrolled: 0,
    addEventListener(ev, f) {
      (listeners[ev] = listeners[ev] || []).push(f);
    },
    querySelectorAll: () => [],
    querySelector: () => null,
    scrollIntoView() {
      this.scrolled++;
    },
  };
  const ui = x.ui;
  ui.modal = "";
  ui.showModal = (h) => (ui.modal = h);
  ui.hideModal = () => (ui.modal = "");
  const okButtons = {};
  x.env.ctx.document = {
    getElementById: (id) => (id === "placenta-root" ? rootEl : /^placenta-unimport-ok$/.test(id) ? (okButtons[id] = okButtons[id] || { addEventListener: (ev, f) => (okButtons[id].fn = f) }) : null),
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  vm.runInContext(read("js/ui-placenta.js"), x.env.ctx, { filename: "ui-placenta.js" });
  const PUI = placentaOf(x);
  PUI._today = () => "2031-11-16";
  PUI._now = () => x.PU._clock();
  x.pla = PUI;
  x.rootEl = rootEl;
  x.okButtons = okButtons;
  x.render = () => PUI.renderRecords(ui.state);
  x.shown = () => rootEl.innerHTML;
  x.shownText = () => text(rootEl.innerHTML);
  return x;
}

const KEY_C = (n) => `skinlog:pla:c:2031-11-0${n}:2:0000000000000000:1`;
const KEY_P = (n) => `skinlog:pla:p:2031-11-0${n}:2:0000000000000000:1`;
const rec = (id, date, key, createdAt, o = {}) => ({ id, date, time: null, productName: "ラエンネック", ampoules: 2, memo: "", source: key ? "import" : "app", externalKey: key, createdAt, updatedAt: createdAt, ...o });

// 文章で2件を登録して、その createdAt を返す
function pasteTwo(x) {
  x.PU.open("placenta");
  x.change({ pasteProduct: "" }, { value: "ラエンネック" }, "placenta");
  x.type("2031-11-10 21:30 2A 架空メモ1\n2031-11-11 1A 架空メモ2", "placenta");
  x.render();
  x.act("check", {}, "placenta");
  x.act("commit", {}, "placenta");
  assert.equal(x.s("placenta").stage, "result");
  const createdAt = x.s("placenta").result.res.createdAt;
  x.act("close", {}, "placenta"); // 結果を閉じる（入力画面へ）
  x.act("close", {}, "placenta"); // 貼り付け画面を出る
  assert.equal(x.PU.isActive("placenta"), false);
  return createdAt;
}

// ---------- importBatches：種別＋createdAt ----------

test("importBatches: 文章のまとまりにだけ kind:\"paste\" が付き、CSV は kind の無い4項目のまま。createdAt が同じでも分かれる", () => {
  const x = setup();
  const L = PLA(x);
  const C = "2031-11-12T03:00:00.000Z";
  const D = "2031-11-13T03:00:00.000Z";
  x.state.placentaEntries = [rec(1, "2031-11-01", KEY_C(1), C), rec(2, "2031-11-02", KEY_C(2), C), rec(3, "2031-11-03", KEY_P(3), C, { ampoules: 3 }), rec(4, "2031-11-04", KEY_P(4), D), rec(5, "2031-11-05", null, D)];
  const list = clone(L.importBatches(x.state));
  assert.deepEqual(list.length, 3);
  const csv = list.find((b) => !b.kind);
  assert.deepEqual(csv, { createdAt: C, count: 2, ampoules: 4, removable: 2 }, "CSV は4項目だけ");
  assert.deepEqual(list.filter((b) => b.kind === "paste").sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [
    { kind: "paste", createdAt: C, count: 1, ampoules: 3, removable: 1 },
    { kind: "paste", createdAt: D, count: 1, ampoules: 2, removable: 1 },
  ]);
  assert.deepEqual(list.map((b) => b.createdAt), [D, C, C], "新しい順");
  x.state.placentaEntries[3] = { ...x.state.placentaEntries[3], memo: "架空直し", updatedAt: "2031-11-14T00:00:00.000Z" };
  assert.equal(L.importBatches(x.state).find((b) => b.kind === "paste" && b.createdAt === D).removable, 0, "直した記録は取り消しの対象外");
});

test("importBatches: 文章の目印の先頭は PasteLogic と同じ。手入力の記録は入らない", () => {
  const x = setup();
  assert.equal(PLA(x).PASTE_PREFIX, x.env.get("PasteLogic").PLACENTA_PREFIX);
  x.state.placentaEntries = [rec(1, "2031-11-01", null, "2031-11-12T03:00:00.000Z")];
  assert.deepEqual(clone(PLA(x).importBatches(x.state)), []);
});

// ---------- 入口と、カードの差し替え ----------

test("入口：記録の欄に「文章でまとめて入力」。押すと貼り付けの画面に差し替わり、もどると記録の欄にもどる。文章は残る", () => {
  const x = setup();
  x.render();
  assert.match(x.shown(), /data-placenta-paste/);
  assert.match(x.shownText(), /文章でまとめて入力/);
  assert.doesNotMatch(x.shownText(), /途中があります/);
  assert.doesNotMatch(x.shown(), /data-paste-kind/);
  x.pla._openPaste(x.state);
  assert.equal(x.PU.isActive("placenta"), true);
  assert.match(x.shown(), /data-paste-kind="placenta"/);
  assert.doesNotMatch(x.shown(), /placenta-records/, "記録のカードは入力用のカードに差し替わる");
  assert.equal(x.rootEl.scrolled, 1);
  assert.match(x.shownText(), /薬剤名を選ぶと進めます/);
  x.type("2031-11-10 2A 架空メモ1", "placenta");
  x.act("close", {}, "placenta");
  assert.equal(x.PU.isActive("placenta"), false);
  assert.match(x.shown(), /placenta-records/);
  assert.match(x.shownText(), /文章でまとめて入力（途中があります）/);
  assert.equal(x.s("placenta").text, "2031-11-10 2A 架空メモ1", "文章はメモリに残る");
  x.pla._openPaste(x.state);
  assert.match(x.shown(), /2031-11-10 2A 架空メモ1/);
});

test("入口：保存できない状態では押せず、画面にも切り替わらない", () => {
  const x = setup();
  x.env.get("Storage").readOnly = true;
  x.render();
  assert.match(x.shown(), /data-placenta-paste disabled/);
  x.pla._openPaste(x.state);
  assert.equal(x.PU.isActive("placenta"), false);
  assert.doesNotMatch(x.shown(), /data-paste-kind/);
});

test("入口：途中の表示は Placenta の文章だけを見る（肌の途中では出ない）", () => {
  const x = setup();
  x.PU._st("skin").text = "2031-11-10, 70";
  assert.equal(x.PU.hasDraft(), true);
  assert.equal(x.PU.hasDraft("skin"), true);
  assert.equal(x.PU.hasDraft("placenta"), false);
  x.render();
  assert.doesNotMatch(x.shownText(), /途中があります/);
});

// ---------- 履歴：二重に出さない ----------

test("履歴：文章の分は PasteUI の履歴に1回だけ出て、CSV の履歴には出ない。CSV の取り消しは CSV だけを指す", () => {
  const x = setup();
  const created = pasteTwo(x);
  const C = "2031-11-12T03:00:00.000Z";
  x.state.placentaEntries = [...x.state.placentaEntries, rec(90, "2031-11-01", KEY_C(1), C), rec(91, "2031-11-02", KEY_C(2), C)];
  x.render();
  const t = x.shownText();
  assert.equal((x.shown().match(/data-paste-act="undo-open"/g) || []).length, 1, "文章の取り消しは1つ");
  assert.equal((x.shown().match(/data-placenta-unimport=/g) || []).length, 1, "CSV の取り消しは1つ");
  assert.equal((t.match(/に取り込んだ記録：/g) || []).length, 1, "CSV の履歴は CSV の分だけ");
  assert.match(t, /に取り込んだ記録：2件・4A/);
  assert.match(t, /に文章でまとめて入力 2件/);
  assert.match(x.shown(), new RegExp(`data-paste-key="${created}"`));
  assert.match(x.shown(), /data-unimport-kind="csv"/);
  // 文章の createdAt を指しても、ここ（CSV の取り消し）では何も消えない
  const before = JSON.stringify(x.state.placentaEntries);
  x.pla._confirmUnimport(x.state, created, "paste");
  assert.equal(x.ui.modal, "");
  assert.equal(JSON.stringify(x.state.placentaEntries), before);
  x.pla._confirmUnimport(x.state, created); // 種別を省くと CSV。その createdAt の CSV は無いので何も開かない
  assert.equal(x.ui.modal, "");
  x.pla._confirmUnimport(x.state, C);
  assert.match(x.ui.modal, /直していない2件だけが消えます/);
});

// ---------- 取り消し：履歴の欄から ----------

test("取り消し：履歴の欄から確認 → 取り消し → 閉じる。手入力・CSV・直した記録は残り、文章は消える。ずっと記録の欄にもどる", () => {
  const x = setup();
  const created = pasteTwo(x);
  const C = "2031-11-12T03:00:00.000Z";
  const csvRec = rec(90, "2031-11-01", KEY_C(1), C);
  const manual = rec(91, "2031-11-02", null, "2031-11-05T03:00:00.000Z", { ampoules: 4 });
  x.state.placentaEntries = [...x.state.placentaEntries, csvRec, manual];
  // 文章の1件を、あとで直す（既存の「直す」と同じ関数）
  const target = x.state.placentaEntries.find((e) => e.date === "2031-11-11");
  const r = PLA(x).edit(x.state, x.env.get("RecordLogic").sourceOf(target), { memo: "架空直し" }, new Date(2031, 10, 17, 9));
  assert.equal(r.ok, true);
  x.state.placentaEntries = x.env.get("PlacentaLogic").entries(x.state); // 並びだけ整える
  put(x.env, x.state); // 画面の内容と保存データをそろえる（別のタブの検出に引っかからないように）
  x.render();
  assert.match(x.shownText(), /に文章でまとめて入力 2件/);
  assert.equal(x.PU.isActive("placenta"), false);

  // 取り消しの確認を開くと、画面が貼り付け部品に切り替わる
  x.act("undo-open", { pasteKey: created }, "placenta");
  assert.equal(x.PU.isActive("placenta"), true);
  assert.equal(x.s("placenta").stage, "undoConfirm");
  assert.match(x.shownText(), /消える記録 1件・2A/);
  assert.match(x.shownText(), /直したので残す記録 1件・1A/);
  // やめる → 記録の欄にもどる（貼り付け画面にもどらない）
  x.act("undo-cancel", {}, "placenta");
  assert.equal(x.PU.isActive("placenta"), false);
  assert.match(x.shown(), /placenta-records/);
  assert.equal(x.state.placentaEntries.length, 4);

  x.act("undo-open", { pasteKey: created }, "placenta");
  x.act("undo-commit", {}, "placenta");
  assert.equal(x.s("placenta").stage, "undoResult", JSON.stringify(x.s("placenta").fail));
  assert.match(x.shownText(), /取り消しました/);
  assert.match(x.shownText(), /記録 4 → 3件/);
  assert.match(x.shownText(), /合計 9 → 7A/);
  x.act("close", {}, "placenta");
  assert.equal(x.PU.isActive("placenta"), false);
  assert.match(x.shown(), /placenta-records/);
  const rest = x.state.placentaEntries.map((e) => e.id + ":" + e.date).sort();
  assert.deepEqual(rest.length, 3);
  assert.ok(x.state.placentaEntries.some((e) => e.id === 90), "CSV の記録は残る");
  assert.ok(x.state.placentaEntries.some((e) => e.id === 91), "手入力の記録は残る");
  assert.ok(x.state.placentaEntries.some((e) => e.memo === "架空直し"), "直した記録は残る");
  assert.ok(!x.state.placentaEntries.some((e) => e.date === "2031-11-10"), "直していない文章の記録だけが消える");
  assert.match(x.shownText(), /残した記録 1件/);
});

test("取り消し：途中の文章は、履歴の欄から取り消しを開いて閉じても消えない", () => {
  const x = setup();
  const created = pasteTwo(x);
  x.type("2031-11-20 3A 架空メモ9", "placenta");
  x.render();
  x.act("undo-open", { pasteKey: created }, "placenta");
  x.act("undo-cancel", {}, "placenta");
  assert.equal(x.s("placenta").text, "2031-11-20 3A 架空メモ9");
  assert.equal(x.PU.isActive("placenta"), false);
  assert.match(x.shownText(), /途中があります/);
  assert.equal(x.PU.hasDraft("placenta"), true);
});

test("取り消し：失敗（別のタブなど）も、閉じると記録の欄にもどる。記録は変わらない", () => {
  const x = setup();
  const created = pasteTwo(x);
  x.render();
  x.act("undo-open", { pasteKey: created }, "placenta");
  x.env.get("Storage").readOnly = true;
  x.act("undo-commit", {}, "placenta");
  assert.equal(x.state.placentaEntries.length, 2, "保存できない状態では消えない");
  x.env.get("Storage").readOnly = false;
  x.act("close", {}, "placenta");
  assert.equal(x.PU.isActive("placenta"), false);
  assert.match(x.shown(), /placenta-records/);
  assert.equal(x.state.placentaEntries.length, 2);
});

// ---------- 既存の画面との整合 ----------

test("整合：文章の記録は、記録の一覧・「直す」「取消」・年ごとの集計の部品でほかの記録と同じに扱われる", () => {
  const x = setup();
  pasteTwo(x);
  x.render();
  const t = x.shownText();
  assert.match(t, /11\/11/);
  assert.match(t, /11\/10 21:30/);
  assert.equal((x.shown().match(/data-placenta-edit=/g) || []).length, 2);
  assert.equal((x.shown().match(/data-placenta-del=/g) || []).length, 2);
  // 直すと、文章の履歴では「残した記録」になる
  const e = x.state.placentaEntries.find((v) => v.date === "2031-11-10");
  const r = PLA(x).edit(x.state, x.env.get("RecordLogic").sourceOf(e), { time: "20:00" }, new Date(2031, 10, 17, 9));
  assert.equal(r.ok, true);
  x.render();
  assert.deepEqual(clone(x.env.get("PasteLogic").batches(x.state, "undoPastePlacenta").map((b) => [b.total, b.removable, b.kept])), [[2, 1, 1]]);
  // 削除は既存の道（作成時刻とIDで照合）。消すと、文章の履歴の件数も減る
  const d = x.state.placentaEntries.find((v) => v.date === "2031-11-11");
  assert.equal(PLA(x).remove(x.state, x.env.get("RecordLogic").sourceOf(d)).ok, true);
  assert.equal(PLA(x).importBatches(x.state)[0].count, 1);
});

test("整合：PasteUI が無い環境（既存の画面）でも記録の欄は今までどおり出る", () => {
  const x = setup();
  assert.ok(x.pla);
  // PasteUI を読み込まない別の文脈（既存のテストと同じ条件）
  const ctx2 = vm.createContext({ console: { log() {}, warn() {}, error() {} } });
  vm.runInContext(`function escapeHtml(s){return String(s);} var Storage = { readOnly: false }; var UI = { lineIcon(){return ""}, state: {} };
    var RecordLogic = { ymd(){return "2031-11-16"}, MEMO_MAX: 500, sourceOf(e){return e}, compare(){return 0}, list(s,k){return s[k]||[]} };
    var PlacentaLogic = { entries(){return []}, importBatches(){return []}, periodTotals(){return { rows: [{ label: "累計", count: 0, ampoules: 0 }], months: [], future: 0 }}, NAME_MAX: 500 }; var PLACENTA_MAX_AMPOULES = 99;
    var document = { getElementById(){ return { innerHTML: "", addEventListener(){}, querySelectorAll(){return []}, querySelector(){return null} }; } };`, ctx2);
  vm.runInContext(read("js/ui-placenta.js"), ctx2, { filename: "ui-placenta.js" });
  const html = vm.runInContext("PlacentaUI._recordsHtml({ placentaEntries: [] })", ctx2);
  assert.doesNotMatch(html, /data-placenta-paste/);
  assert.match(html, /過去の記録を取り込む/);
});

test("配線：ui-placenta.js は localStorage に触れず、PasteUI の口だけを使う", () => {
  const code = read("js/ui-placenta.js").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(code, /localStorage|\.setItem\(|\.removeItem\(|STORAGE_KEY|ImportLogic|PasteLogic/);
  assert.match(code, /PasteUI\.setHost/);
  assert.match(code, /PasteUI\.historyHtml/);
  const html = read("index.html");
  assert.match(html, /js\/placenta-logic\.js\?t=4/);
  assert.match(html, /js\/ui-paste\.js\?t=12/);
});

// ---------- 実ブラウザの確認で見つけた不具合の再発防止 ----------

test("登録を押したときに別のタブの保存などで読み取り専用になっていたら、何も起きないままにせず F1（READ_ONLY）を出す。記録は変わらない", () => {
  const x = setup();
  x.PU.open("placenta");
  x.change({ pasteProduct: "" }, { value: "ラエンネック" }, "placenta");
  x.type("2031-11-10 2A 架空メモ1", "placenta");
  x.render();
  x.act("check", {}, "placenta");
  assert.equal(x.s("placenta").stage, "confirm");
  x.env.get("Storage").readOnly = true;
  x.env.get("Storage").readOnlyReason = "staleTab";
  const before = x.rawNow();
  x.act("commit", {}, "placenta");
  assert.equal(x.s("placenta").stage, "fail");
  assert.equal(x.s("placenta").fail.code, "READ_ONLY");
  assert.match(x.shownText(), /別のタブで記録が変わったため|いまは変更を保存できません/);
  assert.equal(x.rawNow(), before);
  assert.equal(x.state.placentaEntries.length, 0);
  // 文章は残り、「記録にもどる」で貼り付け画面を出られる
  assert.equal(x.s("placenta").text, "2031-11-10 2A 架空メモ1");
});

test("取り消しを押したときに読み取り専用なら F1（READ_ONLY）を出し、何も消さない", () => {
  const x = setup();
  const created = pasteTwo(x);
  x.render();
  x.act("undo-open", { pasteKey: created }, "placenta");
  x.env.get("Storage").readOnly = true;
  const before = x.rawNow();
  x.act("undo-commit", {}, "placenta");
  assert.equal(x.s("placenta").stage, "fail");
  assert.equal(x.s("placenta").fail.code, "READ_ONLY");
  assert.equal(x.rawNow(), before);
  assert.equal(x.state.placentaEntries.length, 2);
});
