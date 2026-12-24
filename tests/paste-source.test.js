// v36.5.1 限定レビューの推奨2件（管理側の依頼。2026-12-24）：①まとめて1行に入った元の文章を確かめられる ②同じ日の行がほかにもあることを、先の行にも出す
// すべて架空のデータ（2031年・連番・「架空メモ」）。実データ・本番の保存領域には触れない。
const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("./paste-helpers");
const U = require("./paste-ui-helpers");

const { FIELDS, clone } = H;
const { setupUI, SKIN_LINE } = U;

const LABELS = ["肌スコア", "肌年齢", "シミ", "シワ", "キメ", "水分", "くすみ", "毛穴", "弾力", "下顔ハリ", "上顔ハリ"];
const num = (n) => FIELDS.map((_, i) => (i === 1 ? 30 + n : 10 + i + n));
const lineA = (date, n, memo = "") => `${date} ${LABELS.map((l, i) => l + num(n)[i]).join(" ")}${memo ? ` メモ ${memo}` : ""}`;

const box = (x, rowId) => {
  const part = x.html().split(`data-paste-rowbox="${rowId}"`)[1];
  assert.ok(part, `行 ${rowId} がある`);
  return part.split("data-paste-rowbox=")[0];
};
const source = (x, rowId) => {
  const m = /<p class="paste-raw paste-src">([\s\S]*?)<\/p>/.exec(box(x, rowId));
  return m ? m[1] : null;
};
const NOT_SAVED = /「追加しない」のままだと、どれも保存されません/;
const actions = (x) => clone(x.s().rows.map((r) => r.action));
const check = (x, rowId, on) => {
  x.change({ pasteSel: String(rowId) }, { checked: on, value: "addNew", type: "checkbox" });
  x.draw();
};
const pick = (x, rowId, value) => {
  x.change({ pasteSel: String(rowId) }, { value, type: "radio" });
  x.draw();
};
const saved = (x, date) => x.ui.state.skinEntries.filter((e) => e.date === date);

test("メモに見える行に続く値がある：元の文章がそのまま出て、追加しないと保存されないことが分かる", () => {
  const x = setupUI();
  x.check(`"2031/10/01 シミ12 に戻った"\nシワ20 キメ21\n水分22`);
  assert.deepEqual(actions(x), ["skip"]);
  assert.equal(source(x, 0), "&quot;2031/10/01 シミ12 に戻った&quot;\nシワ20 キメ21\n水分22");
  assert.match(U.text(box(x, 0)), NOT_SAVED);
  // 選び直すと、注意の文は消え、元の文章は残る。続きの行の値も保存される
  check(x, 0, true);
  assert.notEqual(source(x, 0), null);
  assert.doesNotMatch(U.text(box(x, 0)), NOT_SAVED);
  x.act("commit");
  assert.equal(x.s().stage, "result", JSON.stringify(x.s().fail));
  assert.equal(saved(x, "2031-10-01")[0].shiwa, 20);
  assert.equal(saved(x, "2031-10-01")[0].suibun, 22);
});

test("元の文章は、1行の「追加する」行には出さない。複数行の行は「追加しない」にしたときに出る", () => {
  const x = setupUI();
  x.check(`${lineA("2031/10/01", 1)}\n2031/10/02 肌スコア50\nメモ 架空の複数行メモ`);
  assert.deepEqual(actions(x), ["addNew", "addNew"]);
  assert.equal(source(x, 0), null);
  assert.equal(source(x, 1), null);
  check(x, 1, false);
  assert.equal(source(x, 1), "2031/10/02 肌スコア50\nメモ 架空の複数行メモ");
  assert.match(U.text(box(x, 1)), NOT_SAVED);
  x.act("commit");
  assert.equal(saved(x, "2031-10-02").length, 0);
  assert.equal(saved(x, "2031-10-01").length, 1);
});

test("元の文章はエスケープする", () => {
  const x = setupUI();
  x.check(`2031/10/01 肌スコア50\nメモ <img src=x>`);
  check(x, 0, false);
  assert.ok(!x.html().includes("<img"));
  assert.ok(source(x, 0).includes("&lt;img src=x&gt;"));
});

test("引用符の無い日付始まりの行が先、正規の記録が後：両方に同じ日の表示と元の文章が出る。初期値は変えず、本人が選び直して正規だけを保存できる", () => {
  const x = setupUI();
  const before = x.ui.state.skinEntries.length;
  x.check(`2031/10/01 シミ12 に戻った\n${lineA("2031/10/01", 1)}`);
  assert.deepEqual(actions(x), ["addNew", "skip"], "今までの初期値のまま");
  assert.match(U.text(box(x, 0)), /後ろの行にも、同じ日があります/);
  assert.match(U.text(box(x, 0)), /読まなかった文字があります。メモの行かもしれません/);
  assert.match(U.text(box(x, 1)), /前の行に、同じ日があります/);
  assert.equal(source(x, 0), "2031/10/01 シミ12 に戻った");
  assert.equal(source(x, 1), lineA("2031/10/01", 1));
  assert.doesNotMatch(U.text(x.html()), /同じ日の記録が2件以上になります/);
  // 両方を追加にすると、2件になることを知らせる
  pick(x, 1, "addAnother");
  assert.match(U.text(box(x, 0)), /このまま登録すると、同じ日の記録が2件以上になります/);
  assert.match(U.text(box(x, 1)), /このまま登録すると、同じ日の記録が2件以上になります/);
  // 先の行を外す
  check(x, 0, false);
  assert.deepEqual(actions(x), ["skip", "addAnother"]);
  assert.doesNotMatch(U.text(x.html()), /同じ日の記録が2件以上になります/);
  x.act("commit");
  assert.equal(x.s().stage, "result", JSON.stringify(x.s().fail));
  assert.equal(x.ui.state.skinEntries.length, before + 1);
  assert.equal(saved(x, "2031-10-01")[0].total, num(1)[0]);
});

test("引用符つきのメモらしい行が先、正規が後：両方に同じ日の表示。日付を直すと表示は消える", () => {
  const x = setupUI();
  x.check(`"2031/10/01 シミ12 に戻った"\n${lineA("2031/10/01", 1)}`);
  assert.deepEqual(actions(x), ["skip", "addNew"]);
  assert.match(U.text(box(x, 0)), /後ろの行にも、同じ日があります/);
  assert.match(U.text(box(x, 1)), /前の行にも、同じ日があります/);
  assert.notEqual(source(x, 1), null);
  x.field(0, "date", "2031-10-09");
  x.draw();
  assert.doesNotMatch(U.text(x.html()), /同じ日があります/);
});

test("日付が違う行には、同じ日の表示を出さない", () => {
  const x = setupUI();
  x.check(`${lineA("2031/10/01", 1)}\n${lineA("2031/10/02", 2)}`);
  assert.doesNotMatch(U.text(x.html()), /同じ日があります/);
  assert.equal(source(x, 0), null);
});

test("分けて登録するとき：後ろの区切りに同じ日があれば、先の区切りの行に出る", () => {
  const ymd = (i) => {
    const d = new Date(2031, 0, 1 + i);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const lines = Array.from({ length: 100 }, (_, i) => SKIN_LINE(ymd(i), i % 20));
  lines.push(SKIN_LINE(ymd(0), 1));
  const x = setupUI();
  x.type(lines.join("\n"));
  x.draw();
  x.act("check");
  x.act("start-chunks");
  x.draw();
  assert.equal(x.s().rows.length, 100);
  assert.match(U.text(box(x, 0)), /残りの区切りにも、同じ日があります/);
  assert.doesNotMatch(U.text(box(x, 1)), /同じ日があります/);
  assert.notEqual(source(x, 0), null);
});
