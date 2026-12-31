// v35.2: HOME 下段の配置（案A）・アクセントの帯と点・触らないもの（背景・Hero・人物・花瓶・花飾り）・変更範囲・版番号の整合
// 実行時に git は参照しない。「触らない」ものは、v35.1（2c610a4）時点の SHA-256 を定数で持って照合する。
// 注意：v35.3 で injection-logic.js などに触れるときは、そのバージョンの承認に合わせて、この照合の定数を意図して更新する。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { loadEnv } = require("./helpers");
const { extractUntouched } = require("./css-guard-helper");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const lf = (s) => s.replace(/\r\n/g, "\n");
const sha = (s) => crypto.createHash("sha256").update(lf(s)).digest("hex");
// v36.7.1（承認済み）: 目印で囲んだ HOME体重カードの追加は、「触らない CSS」の照合から除く（中身は v36-7-1 のテストで固定）
const approved = (s) => lf(s).replace(/\n\/\* v36\.7\.1\+[\s\S]*?\/\* v36\.7\.1- \*\/\n/g, "");
const css = approved(read("css/style.css"));

// ---------- 配置（案A）：CSS のみ ----------

// v36.1: 下段は行を共有しない左右の独立した列（旧 V1/V2 の grid は廃止。本人承認済み）
test("HOME 下段は左右の独立した列。左＝体調・注射・Goal、右＝Protein・プラセンタ・月経（v36.6）。左の最後は肌の記録", () => {
  assert.doesNotMatch(css, /grid-area: (?:con|inj|pro|goal|cyc)\b|\.home-lower\[data-layout/);
  assert.match(css, /\.home-lower \{ display: flex; align-items: flex-start;/);
  assert.match(css, /\.home-col \{[^}]*flex-direction: column;/);
  const ui = read("js/ui.js");
  assert.doesNotMatch(ui, /home-grid-2col|lowerLayout/);
  const order = ['class="home-lower"', "card condition-card", "card injection-card", "_goalStatusCardHtml()}", "card protein-card", "card placenta-card", "_skinHomeCardHtml()}", "card cycle-home-card"].map((x) => ui.indexOf(x));
  assert.ok(order.every((v, n) => v > 0 && (n === 0 || v > order[n - 1])), order.join(","));
  assert.equal(ui.split('<div class="home-col">').length - 1, 2);
});


// ---------- アクセント：左の細い帯（inset の影）と見出しの点だけ ----------

test("アクセントの色の割り当て（紫の基調は維持）。左の色の帯は使わず、点は見出しの ::before", () => {
  const want = {
    "condition-card": "#488368",
    "injection-card": "#7060d0",
    "goal-status-card": "#3f7fc0",
    "protein-card": "#a46c17",
  };
  for (const [cls, color] of Object.entries(want)) assert.match(css, new RegExp(`\\.home-lower \\.${cls} \\{ --acc: ${color}; \\}`), cls);
  assert.match(css, /\.home-lower \.cycle-home-card,\n\.cycle-card \{ --acc: #c8507f; \}/);
  // v36.1.1 で HOME、v36.3 で記録タブの月経カードの左の色線を撤去。記録タブの月経カードは淡い桜色
  assert.doesNotMatch(css, /inset 4px 0 0/);
  assert.match(css, /\[data-screen="records"\] \.cycle-card \{ background: #fcecf1; --text-lo: #665f5a; \}/);
  assert.match(css, /\.home-lower \.card-title::before,\n\.cycle-card \.card-title::before \{[^}]*background: var\(--acc\)/);
  // カードそのものの ::before（帯）は作らない
  assert.doesNotMatch(css, /\.(?:protein-card|goal-status-card|injection-card|condition-card|cycle-home-card|cycle-card)::before/);
});

test("タップ領域: 月経カードの主ボタン・Undo・小さなリンク・日付の入力は 44px 以上", () => {
  for (const sel of ["cycle-home-btn", "done-undo", "cycle-home-link"]) assert.match(css, new RegExp(`\\.${sel}\\s*\\{[^}]*min-height:\\s*44px`), sel);
  assert.match(css, /\.cycle-home-date input\s*\{[^}]*min-height:\s*44px/);
});

test("適用先は HOME 下段の6カードと、記録タブの月経カード（.cycle-card）だけ。ほかのタブ・カードに広げない", () => {
  const block = css.slice(css.indexOf("v35.2：HOME 下段の月経カード"));
  const selectors = [...block.matchAll(/--acc:/g)].length;
  assert.equal(selectors, 7, "割り当ては7つ（体調・注射・Goal・Protein・月経・v36.1 のプラセンタ・v36.6 の肌）");
  assert.doesNotMatch(block, /\[data-screen="(?:records|injection|composition|settings)"\][^{]*\{[^}]*--acc/);
  assert.doesNotMatch(block, /\.hero|\.home-bg|\.injection-vase|--hp-panel/, "背景・Hero・花瓶・パネル色には触れない");
});

test("文字色・カード背景は変えない。帯・点だけが色を持つ（アクセントの色を文字に使わない）", () => {
  const block = css.slice(css.indexOf("v35.2：HOME 下段の月経カード"));
  for (const m of block.matchAll(/([^{}\n]+)\{([^{}]*)\}/g)) {
    const body = m[2];
    const uses = body.match(/[^-]color:\s*var\(--acc\)/);
    assert.equal(uses, null, `文字色に --acc を使わない: ${m[1].trim()}`);
  }
});

// ---------- 触らないもの ----------

test("触らない CSS（背景・Hero・人物・花瓶・体調の花飾り・--hp-panel・夜景のカード配色・main/body:has）は、v35.1（2c610a4）のまま", () => {
  const rules = extractUntouched(approved(read("css/style.css")));
  assert.equal(rules.length, 114);
  assert.equal(sha(rules.join("\n")), "c22d915bdd441ef87507da7131847f4c7ce62acabccf73bcc70d1a82c52c09ba");
});

const PROTECTED = {
  "js/stock-logic.js": "60a8a50c793e2e594397e6a00fffc2f7706f649224a61ced6f81d0767a796e6b",
  "js/injection-logic.js": "107efc42910dadc5ddcefaeca775dc7f9b9252d93a92dc5313bfc5281ba08442",
  "js/storage.js": "d8dd1ce789092819bc0af7c5fe929969ce1e15e0b8f68e5b8a54585e04f3baa9", // v36.4（schema 10。MIGRATIONS[9]・同じ版の補完を移行後にも通す。レビュー反映）
  "js/backup.js": "4e2d91c5a01147f530a8349e19da7ed5fedcf4564a9472f73522fed7cf1247c7", // v36.5（cycleEntries[].source の検証を足しただけ。v36.4: skinEntries の検証・件数欄・復元の確認。schema 10）
  "js/data.js": "7c370881a74846802cc54612066253d8324c265fb85be740858de6155f0a0cf1", // v36.4（schema 10・skinEntries・肌の定数）
  "js/sheets-sync.js": "cf4c60ef06e96652e34af7e6545e264bd0268aefc9a456b2d3706f0e35883c35", // v35.4（同期の上書き保護。承認済み）
  "js/ui-sheets-sync.js": "e9b4ce1cc5742dd792e9f1832c9422995a90d5578146b59e56b2b5743e9a09e6", // v36.4（比較画面に肌の記録の行）
  "js/ui-injection.js": "ccb2b7d51582d47421d120e2472b51a5eb6edd0595a841579789baf12b398cff",
  "js/ui-cycle.js": "10b5ae4c6b0d8394ee6d7c94d8fa8c6329602795d8853e4825c82aea8e442890",
  "js/protein-logic.js": "4f9ad3246b652f4d4e581aa26500581be59f9bb6a8eedcd1bfc5afd5fd371c06",
  "js/calc.js": "5e3548a98504445af6157276be0f2df5d5869ab3ef049ae1088b3ae68e58e0d0",
  "js/ui-stock.js": "ee6128e0a09dbccbbfd879da8657ba5e710c44b52c8399a1780084a4aed30941",
  "apps-script/Code.gs": "f688425ca4912741ed1a8f4eeb002ec3dc456058b0d68ccd5754b4014578f9f0", // v35.4（同期の上書き保護。承認済み）
  "apps-script/appsscript.json": "ce8f72650e7b380e214c1d9df1b6d1cca5840030bf6eaea992a9723f7c51099e",
};

test("変更範囲の外は v35.1 のまま: Apps Script・保存・バックアップ・同期・注射・在庫・Protein のロジック・記録タブの月経（差分0）", () => {
  // v35.3（承認済み）: injection-logic.js と ui-injection.js は、目印（v35.3+ 〜 v35.3-）で囲んだ追加だけ。
  //   取り除くと v35.1 と完全に同じ（ui-injection.js は、履歴の行に差し込んだ ${revert} も取り除く）
  const added = (f) =>
    f === "js/injection-logic.js" || f === "js/ui-injection.js"
      ? lf(read(f)).replace(/^[ \t]*\/\/ v35\.3\+\n[\s\S]*?^[ \t]*\/\/ v35\.3-\n/gm, "").replace("${revert}", "")
      : f === "js/storage.js" || f === "js/backup.js"
        ? lf(read(f)).replace(/^[ \t]*\/\/ v35\.4\+\n[\s\S]*?^[ \t]*\/\/ v35\.4-\n/gm, "") // v35.4（承認済み）: 目印で囲んだ追加だけ
        : read(f);
  for (const [f, h] of Object.entries(PROTECTED)) assert.equal(sha(added(f)), h, `${f} は変更しない`);
  assert.deepEqual(fs.readdirSync(path.join(ROOT, "apps-script")).sort(), ["Code.gs", "appsscript.json"]);
});

test("schema は 10（v36.4）、バックアップ形式は 1 のまま。新しい localStorage キー・保存項目を足さない", () => {
  const env = loadEnv();
  assert.equal(env.get("SCHEMA_VERSION"), 10);
  assert.match(read("js/backup.js"), /FORMAT(?:_VERSION)?\s*[:=]\s*1\b/);
  for (const f of ["js/done-logic.js", "js/ui-done.js", "js/ui-cycle-home.js"]) {
    const code = lf(read(f)).split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|STORAGE_KEY|\.setItem\(/, `${f} は直接保存しない（保存は既存の Storage.save だけ）`);
  }
  // 月経カードが書くのは cycleEntries だけ
  const code = lf(read("js/ui-cycle-home.js"));
  const writes = [...code.matchAll(/state\.(\w+)\s*=[^=]/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(writes)], [], "state の項目への代入はしない（変更は CycleLogic 経由）");
});

// ---------- 版番号の整合・読み込み ----------

test("版番号: index.html の app-version・APP_VERSION・CACHE_VERSION が 36.7.2 で揃う。新しい JS は index.html に ?t= 付きで1回だけ登録される", () => {
  const html = read("index.html");
  assert.match(html, /<meta name="app-version" content="36\.7\.2"/);
  assert.match(read("js/update-logic.js"), /const APP_VERSION = "36\.7\.2";/);
  assert.match(read("service-worker.js"), /const CACHE_VERSION = "body-garden-v36\.7\.2";/);
  for (const f of ["done-logic", "ui-done", "ui-cycle-home", "ui-injection-done"]) assert.equal([...html.matchAll(new RegExp(`js/${f}\\.js\\?t=\\d+`, "g"))].length, 1, f);
  // 読み込み順：どれも実行時に参照するだけ（読み込み時に呼ばない）ので、app.js より前に揃っていればよい
  const pos = (f) => html.indexOf(`js/${f}.js`);
  for (const f of ["done-logic", "ui-done", "ui-cycle-home", "cycle-logic"]) assert.ok(pos(f) > 0 && pos(f) < pos("app"), f);
});
