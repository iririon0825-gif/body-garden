// v36.5.1：見出し順の検査で、下顔ハリ・上顔ハリの別名を、対応する列に限って認める（旧ツールの見出しは「下ハリ・上ハリ」。2026-12-24 管理側の依頼）
// すべて架空のデータ（2031年・列ごとに違う値・「架空メモ」）。実データ・本番の保存領域には触れない。
const test = require("node:test");
const assert = require("node:assert/strict");
const U = require("./paste-ui-helpers");

const { setupUI } = U;

const HEAD = ["日付", "総合", "肌年齢", "シミ", "シワ", "キメ", "水分", "くすみ", "毛穴", "弾力", "下ハリ", "上ハリ"];
const KEYS = ["total", "skinAge", "shimi", "shiwa", "kime", "suibun", "kusumi", "keana", "danryoku", "hariShita", "hariUe"];
const VALUES = [61, 42, 13, 14, 15, 16, 17, 18, 19, 20, 21];
const LOWER = ["下顔ハリ", "下ハリ", "下面ハリ", "下のハリ"];
const UPPER = ["上顔ハリ", "上ハリ", "上面ハリ", "上のハリ"];

const head = (change = {}) => HEAD.map((c, i) => (i in change ? change[i] : c)).join(",");
const row = (date, add = 0) => `${date},${VALUES.map((v) => v + add).join(",")}`;
const columnOk = (x) => {
  x.change({ pasteCol: "1" }, { checked: true, type: "checkbox" });
  x.draw();
};
const register = (text) => {
  const x = setupUI();
  x.check(text);
  assert.equal(x.s().parsed.headerOrderBad, false, x.s().parsed.headerProblem);
  columnOk(x);
  x.act("commit");
  assert.equal(x.s().stage, "result", JSON.stringify(x.s().fail));
  return x;
};
const saved = (x, date) => x.ui.state.skinEntries.filter((e) => e.date === date);
const assertValues = (x, date, add) => {
  const list = saved(x, date);
  assert.equal(list.length, 1, date);
  assert.deepEqual(KEYS.map((k) => list[0][k]), VALUES.map((v) => v + add), date);
};

test("旧ツールの見出し（下ハリ・上ハリ、12列、メモなし）：複数行の11項目が、それぞれ対応する項目に入る", () => {
  const x = register([head(), row("2031/10/15"), row("2031/10/16", 1), row("2031/10/17", 2)].join("\n"));
  assertValues(x, "2031-10-15", 0);
  assertValues(x, "2031-10-16", 1);
  assertValues(x, "2031-10-17", 2);
  assert.equal(saved(x, "2031-10-15")[0].memo || "", "");
});

test("メモ列あり（見出しにもメモ）と、見出しに無いメモ列：どちらも登録でき、値はずれない", () => {
  for (const h of [`${head()},メモ`, head()]) {
    const x = register(`${h}\n${row("2031/10/15")},架空メモ\n${row("2031/10/16", 1)}`);
    assertValues(x, "2031-10-15", 0);
    assertValues(x, "2031-10-16", 1);
    assert.equal(saved(x, "2031-10-15")[0].memo, "架空メモ");
  }
});

test("下顔ハリ・上顔ハリの別名は、それぞれの列で認める", () => {
  for (const [col, names] of [[10, LOWER], [11, UPPER]]) {
    for (const name of names) {
      const x = setupUI();
      x.check(`${head({ [col]: name })}\n${row("2031/10/15")}`);
      assert.equal(x.s().parsed.headerOrderBad, false, `${name}：${x.s().parsed.headerProblem}`);
    }
  }
});

test("別名でも、列が違えば止まる。ほかの項目の入れ替えも止まり、何も登録されない", () => {
  const bad = [
    ["上下の入れ替え（旧ツールの表記）", head({ 10: "上ハリ", 11: "下ハリ" })],
    ["上下の入れ替え（正式な表記）", head({ 10: "上顔ハリ", 11: "下顔ハリ" })],
    ["下の別名が上の列", head({ 11: "下のハリ" })],
    ["上の別名が下の列", head({ 10: "上面ハリ" })],
    ["ハリの別名がほかの列", head({ 9: "下ハリ", 10: "弾力" })],
    ["キメと水分の入れ替え", head({ 5: "水分", 6: "キメ" })],
    ["総合と肌年齢の入れ替え", head({ 1: "肌年齢", 2: "総合" })],
    ["ハリだけ", head({ 10: "ハリ" })],
  ];
  for (const [name, h] of bad) {
    const x = setupUI();
    const before = x.ui.state.skinEntries.length;
    x.check(`${h}\n${row("2031/10/15")}`);
    assert.equal(x.s().parsed.headerOrderBad, true, name);
    assert.equal(x.s().rows.map((r) => r.action).join(), "skip", name);
    x.act("commit");
    assert.equal(x.ui.state.skinEntries.length, before, name);
  }
});

test("旧ツールの見出しでも、日付の無い行は登録されない", () => {
  const count = setupUI().ui.state.skinEntries.length;
  const x = register(`${head()}\n${row("2031/10/15")}\n${VALUES.join(",")}`);
  assertValues(x, "2031-10-15", 0);
  assert.equal(x.ui.state.skinEntries.length, count + 1, "日付の無い行は増えない");
  const only = setupUI();
  const before = only.ui.state.skinEntries.length;
  only.check(`${head()}\n${VALUES.join(",")}`);
  columnOk(only);
  only.act("commit");
  assert.equal(only.ui.state.skinEntries.length, before);
});
