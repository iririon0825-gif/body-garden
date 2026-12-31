// v36.7.1: 右上の「＋記録する」。9項目が既存の画面・入力を開き、開くだけでは何も記録しないことを確かめる。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

function load() {
  const log = [];
  const rec = (name) => (...args) => log.push([name, ...args.filter((a) => typeof a === "string" || a === null)]);
  const el = (selector) => ({ scrollIntoView: () => log.push(["scroll", selector]), focus: () => log.push(["focus", selector]) });
  const sandbox = {
    console,
    window: { scrollTo: rec("scrollTo") },
    document: { getElementById: (id) => el("#" + id), querySelector: el, querySelectorAll: () => [] },
    UI: { state: { marker: 1 }, showModal: (html) => (sandbox.modal = html), hideModal: rec("hideModal"), switchScreen: rec("screen") },
    RecordsUI: { _editingDate: "2030-01-01", _error: "x" },
    HighlightUI: { showDaily: rec("daily") },
    ConditionUI: { _openDetailFromHome: rec("condition") },
    BowelUI: { _open: { add: false } },
    ProteinHomeUI: { _openTodayListModal: rec("protein") },
    SkinUI: { open: rec("skin") },
    CareUI: { open: rec("care") },
    PlacentaUI: { _openSheet: (state, entry) => log.push(["placenta", state.marker, entry]) },
  };
  vm.createContext(sandbox);
  vm.runInContext(read("js/ui-record-menu.js") + "\nglobalThis.RecordMenu = RecordMenu;", sandbox);
  return { sandbox, log, menu: sandbox.RecordMenu };
}

test("一覧は11項目と「閉じる」。並びは依頼の順", () => {
  const { sandbox, menu } = load();
  menu.open();
  const labels = [...sandbox.modal.matchAll(/data-record-go="[a-z]+">([^<]+)</g)].map((m) => m[1]);
  assert.deepStrictEqual(labels, ["体重", "体組成", "体調", "Protein", "肌", "ケア", "注射", "Placenta", "月経", "排便", "健診"]);
  assert.ok(sandbox.modal.includes('data-modal-action="close-generic"'));
});

const CASES = {
  weight: [["hideModal"], ["daily"], ["screen", "records"], ["scrollTo"], ["focus", "#weight-value"]],
  composition: [["hideModal"], ["screen", "composition"], ["scrollTo"]],
  condition: [["hideModal"], ["daily"], ["condition"]],
  protein: [["hideModal"], ["screen", "home"], ["scroll", ".protein-card"], ["protein"]],
  skin: [["hideModal"], ["skin", "input"]],
  care: [["hideModal"], ["care"]],
  injection: [["hideModal"], ["screen", "injection"], ["scrollTo"]],
  placenta: [["hideModal"], ["screen", "home"], ["scroll", ".placenta-card"], ["placenta", 1, null]],
  cycle: [["hideModal"], ["daily"], ["screen", "records"], ["scroll", "#cycle-root"]],
  bowel: [["hideModal"], ["daily"], ["screen", "records"], ["scroll", "#bowel-section"]],
};
for (const [key, expected] of Object.entries(CASES)) {
  test(`移動先: ${key}`, () => {
    const { log, menu } = load();
    menu.go(key);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(log)), expected);
  });
}

test("体重は、過去の日の修正中でも今日の入力に戻す。知らない項目は何もしない", () => {
  const { sandbox, log, menu } = load();
  menu.go("weight");
  assert.strictEqual(sandbox.RecordsUI._editingDate, null);
  log.length = 0;
  menu.go("unknown");
  assert.strictEqual(log.length, 0);
});

test("排便は、入力欄を開いた状態にする", () => {
  const { sandbox, menu } = load();
  menu.go("bowel");
  assert.strictEqual(sandbox.BowelUI._open.add, true);
});

test("保存・月経・投与の処理は呼ばない。index.html に1回だけ登録し、ボタンは初期化まで隠す", () => {
  const src = read("js/ui-record-menu.js");
  assert.ok(!/Storage\.|localStorage|CycleLogic|InjectionLogic|InjectionUI|\.save\(/.test(src));
  const html = read("index.html");
  assert.strictEqual((html.match(/js\/ui-record-menu\.js\?t=\d+/g) || []).length, 1);
  assert.ok(/id="record-menu-btn"[^>]*hidden/.test(html));
  assert.ok(read("js/app.js").includes("RecordMenu.init()"));
  assert.ok(read("js/ui-bowel.js").includes('id="bowel-section"'));
});

test("HOME体重カード: 増減の表示は独立した行。承認済みの追加は、この2規則だけ", () => {
  const block = read("css/style.css").replace(/\r\n/g, "\n").match(/\/\* v36\.7\.1\+[\s\S]*?\/\* v36\.7\.1- \*\//)[0];
  const selectors = [...block.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/^\s*(\[data-screen[^{]+?)\s*\{/gm)].map((m) => m[1]);
  assert.deepStrictEqual(selectors, [
    '[data-screen="home"][data-bg] .hero-stat-card > .hero-weight-row',
    '[data-screen="home"][data-bg] .hero-stat-card .hero-change-badge',
  ]);
  assert.match(block, /@media \(max-width: 699px\)/);
  assert.match(block, /position: static; order: -1;/);
});
