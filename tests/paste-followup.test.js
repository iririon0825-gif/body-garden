// v36.5.1 レビュー残件（管理側の依頼。2026-12-24）：①各行でメモの先頭を見られる ②日付で始まるメモは、最初は「追加しない」
// すべて架空のデータ（2031年・連番・「架空メモ」）。実データ・本番の保存領域には触れない。
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const H = require("./paste-helpers");
const U = require("./paste-ui-helpers");

const { clone, FIELDS, SRC } = H;
const { setupUI } = U;

function load() {
  const env = H.loadImportEnv();
  vm.runInContext(SRC, env.ctx, { filename: "paste-logic.js" });
  return env.get("PasteLogic");
}
const PL = load();
const rowsOf = (text) => {
  const r = clone(PL.parseSkin(text));
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.rows;
};
const LABELS = ["肌スコア", "肌年齢", "シミ", "シワ", "キメ", "水分", "くすみ", "毛穴", "弾力", "下顔ハリ", "上顔ハリ"];
const num = (n) => FIELDS.map((_, i) => (i === 1 ? 30 + n : 10 + i + n));
const lineA = (date, n, memo = "") => `${date} ${LABELS.map((l, i) => l + num(n)[i]).join(" ")}${memo ? ` メモ ${memo}` : ""}`;
const lineB = (date, n, memo) => `${date},${num(n).join(",")}${memo === undefined ? "" : "," + memo}`;

// 日付で始まるメモに見える行（引用符つき。項目名と数字があるので、新しい1件として読む）
const MEMO_LIKE = [`"2031/10/01 シミ12 に戻った"`, `"2031/10/01 シミ12" に戻った`, `"2031/10/01" シミ12 に戻った`];
const memoLike = MEMO_LIKE[0];
const actions = (x) => clone(x.s().rows.map((r) => r.action));
const statuses = (x) => clone(x.s().rows.map((r) => r._cls.status));

test("日付で始まるメモに見える行には印が付き、ふつうの記録の行には付かない", () => {
  for (const line of MEMO_LIKE) {
    const rows = rowsOf(line);
    assert.equal(rows.length, 1, line);
    assert.equal(rows[0].memoLike, true, line);
  }
  const normal = [
    lineA("2031/10/01", 1),
    lineB("2031/10/01", 1, "架空"),
    `"2031/10/01",${num(1).join(",")},"架空"`,
    `"2031/10/01(月)",${num(1).join(",")},"架空"`,
    `"2031/10/01 21:30",${num(1).join(",")},"架空"`,
    `"2031/10/01,${num(1).join(",")},架空"`,
    `"2031/10/01" 肌スコア12 シミ13 "架空"`,
  ];
  for (const line of normal) assert.ok(!rowsOf(line)[0].memoLike, line);
});

test("日付で始まるメモに見える行は、最初は「追加しない」で、理由が出る", () => {
  // 2つ目の形は、値が読めないので、もともと「直すまで追加できない」
  const expected = ["new", "blocked", "new"];
  for (const [i, line] of MEMO_LIKE.entries()) {
    const x = setupUI();
    x.check(line);
    assert.deepEqual(statuses(x), [expected[i]], line);
    assert.deepEqual(actions(x), ["skip"], line);
    assert.match(x.text(), /日付で始まるメモかもしれないため、最初は「追加しない」です/, line);
  }
  const y = setupUI();
  y.check(lineA("2031/10/01", 1));
  assert.deepEqual(actions(y), ["addNew"]);
  assert.doesNotMatch(y.text(), /日付で始まるメモかもしれない/);
});

test("同じ日の正規の記録が先：正規は「追加する」、メモに見える行は「追加しない」", () => {
  const x = setupUI();
  x.check(`${lineA("2031/10/01", 1)}\n${memoLike}`);
  assert.deepEqual(statuses(x), ["new", "inPaste"]);
  assert.deepEqual(actions(x), ["addNew", "skip"]);
});

test("同じ日の正規の記録が後：メモに見える行に日付を取られず、正規は「新規・追加する」のまま。登録されるのは正規の1件だけ", () => {
  const x = setupUI();
  const before = x.ui.state.skinEntries.length;
  x.check(`${memoLike}\n${lineA("2031/10/01", 1)}`);
  assert.deepEqual(statuses(x), ["new", "new"]);
  assert.deepEqual(actions(x), ["skip", "addNew"]);
  x.act("commit");
  assert.equal(x.s().stage, "result", JSON.stringify(x.s().fail));
  assert.equal(x.ui.state.skinEntries.length, before + 1);
  const added = x.ui.state.skinEntries.filter((e) => e.date === "2031-10-01");
  assert.equal(added.length, 1);
  assert.equal(added[0].total, num(1)[0], "正規の記録の値");
  assert.equal(added[0].shimi, num(1)[2]);
});

test("メモに見える行の印は、commit が文章を読み直して確かめる（印を消した案は断る）", () => {
  const x = setupUI();
  x.check(`${memoLike}\n${lineA("2031/10/01", 1)}`);
  delete x.s().rows[0].memoLike;
  const before = x.rawNow();
  x.act("commit");
  assert.equal(x.rawNow(), before, "保存されない");
});

test("分けて登録するとき：追加しなかったメモに見える行の日付は、次の区切りへ引き継がない。追加すると決めた行は引き継ぐ", () => {
  const skipped = { date: "2031-10-01", memoLike: true, action: "skip" };
  const added = { date: "2031-10-02", memoLike: true, action: "addNew" };
  const normal = { date: "2031-10-03", action: "skip" };
  assert.deepEqual(clone(PL.carryPriorDates([], [skipped, added, normal])), ["2031-10-02", "2031-10-03"]);
});

test("確認の各行に、メモの先頭が出る（項目名つき・カンマ区切り）。長いメモは30字で切り、改行は空白にする。メモが無ければ出さない", () => {
  const long = "架空のとても長いメモ".repeat(5);
  const x = setupUI();
  x.check(`${lineA("2031/10/01", 1, "架空の短いメモ")}\n${lineA("2031/10/02", 2, long)}\n${lineA("2031/10/03", 3)}`);
  const boxes = x.html().split('data-paste-rowbox="').slice(1);
  assert.equal(boxes.length, 3);
  assert.match(U.text(boxes[0]), /メモ 架空の短いメモ/);
  assert.ok(U.text(boxes[1]).includes(`メモ ${long.slice(0, 30)}…`));
  assert.ok(!U.text(boxes[1]).includes(long.slice(0, 31)));
  assert.ok(!boxes[2].includes("paste-line"), "メモが無い行には、メモの行を出さない");

  x.s().rows[0].memo = "架空1行目\n架空2行目";
  x.draw();
  assert.match(U.text(x.html().split('data-paste-rowbox="')[1]), /メモ 架空1行目 架空2行目/);
});

test("珍しい書き方で前の記録のメモに入った行も、行の上で先頭が見える。文字はエスケープする", () => {
  const x = setupUI();
  x.check(`${lineA("2031/10/01", 1)}\n" 2031/10/08",${num(2).join(",")},"架空"`);
  assert.equal(x.s().rows.length, 1);
  assert.match(x.text(), /メモ 2031\/10\/08/, "混ざった内容が、行の上で分かる");
  const y = setupUI();
  y.check(lineA("2031/10/01", 1, "<b>架空</b>"));
  assert.ok(y.html().includes("&lt;b&gt;架空&lt;/b&gt;"));
  assert.ok(!y.html().includes("<b>架空</b>"));
});

test("登録済みの行の一覧にも、メモの先頭が出る", () => {
  const x = setupUI();
  x.check(lineA("2031/10/01", 1, "架空の登録済みメモ"));
  x.act("commit");
  x.act("close");
  x.check(lineA("2031/10/01", 1, "架空の登録済みメモ"));
  assert.deepEqual(statuses(x), ["registered"]);
  x.s().open.regs = true;
  x.draw();
  assert.match(x.text(), /肌スコア[\d.]+ メモ 架空の登録済みメモ/);
});

test("確認の行の日付欄は、1行の全幅を使う（375px・390px で年月日が切れないように）。肌スコア・肌年齢は次の行の2列。日付の入力は type=date のまま", () => {
  const css = U.read("css/style.css").replace(/\r\n/g, "\n");
  assert.match(css, /\n\.paste-head \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);[^}]*\}/);
  assert.match(css, /\n\.paste-head \.form-field:first-child \{ grid-column: 1 \/ -1; \}/);
  const x = setupUI();
  x.check(lineA("2031/10/01", 1));
  const head = x.html().split('class="skin-grid paste-head">')[1].split("</div>")[0];
  assert.match(head, /^<label class="form-field"><span>日付<\/span><input type="date" data-paste-f="date" data-paste-row="0" value="2031-10-01" max="\d{4}-\d{2}-\d{2}"/);
});

test("日付の直後で引用符が閉じてカンマが続くメモ（読まなかった文字が残る）も、最初は「追加しない」で、後ろの正規の記録は「追加する」のまま", () => {
  const line = `"2031/10/01", シミ12 に戻った`;
  assert.equal(rowsOf(line)[0].memoLike, true);
  const x = setupUI();
  x.check(`${line}\n${lineA("2031/10/01", 1)}`);
  assert.deepEqual(statuses(x), ["new", "new"]);
  assert.deepEqual(actions(x), ["skip", "addNew"]);
  // 同じ形でも、読まなかった文字が無い記録には印を付けない
  assert.ok(!rowsOf(`"2031/10/01",肌スコア12 シミ13`)[0].memoLike);
});
