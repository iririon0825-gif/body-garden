// v36.5.1：引用符で囲まれた「日付で始まる行」が前の記録のメモに入るとき、確認なしに保存しない（2026-12-24 管理側の依頼）
// すべて架空のデータ（2031年・連番・「架空メモ」）。実データ・本番の保存領域には触れない。
const test = require("node:test");
const assert = require("node:assert/strict");
const U = require("./paste-ui-helpers");

const { setupUI } = U;

const LABELS = ["肌スコア", "肌年齢", "シミ", "シワ", "キメ", "水分", "くすみ", "毛穴", "弾力", "下顔ハリ", "上顔ハリ"];
const num = (n) => LABELS.map((_, i) => (i === 1 ? 30 + n : 10 + i + n));
const lineA = (date, n, memo = "") => `${date} ${LABELS.map((l, i) => l + num(n)[i]).join(" ")}${memo ? ` メモ ${memo}` : ""}`;
const csv = (n) => num(n).join(",");
const STRAY = [
  `" 2031/10/08",${csv(2)},"架空"`, // 引用符のあとの空白
  `""2031/10/08"",${csv(2)},"架空"`, // 二重の引用符
  `"　2031/10/08",${csv(2)},"架空"`, // 全角の空白
];
const WARN = /メモに、日付で始まる行が入っています/;

const actions = (x) => x.s().rows.map((r) => r.action).join();
const saved = (x, date) => x.ui.state.skinEntries.filter((e) => e.date === date);
const check = (x, rowId, on) => {
  x.change({ pasteSel: String(rowId) }, { checked: on, value: "addNew", type: "checkbox" });
  x.draw();
};

test("前の記録のメモに入る3つの形：最初は「追加しない」で、注意と元の文章が出る。そのまま登録しても保存されない", () => {
  for (const stray of STRAY) {
    const x = setupUI();
    const before = x.ui.state.skinEntries.length;
    x.check(`${lineA("2031/10/05", 1)}\n${stray}`);
    assert.equal(actions(x), "skip", stray);
    assert.match(U.text(x.html()), WARN, stray);
    assert.match(x.html(), /<p class="paste-raw paste-src">[\s\S]*2031\/10\/08/, "元の文章に、その行が出る");
    x.act("commit");
    assert.equal(x.ui.state.skinEntries.length, before, stray);
  }
});

test("本人が確かめて「追加する」にすると、画面のメモのとおりに保存される", () => {
  const x = setupUI();
  x.check(`${lineA("2031/10/05", 1)}\n${STRAY[0]}`);
  const shown = x.s().rows[0].memo;
  check(x, 0, true);
  x.act("commit");
  assert.equal(x.s().stage, "result", JSON.stringify(x.s().fail));
  assert.equal(saved(x, "2031-10-05")[0].memo, shown);
  assert.equal(saved(x, "2031-10-08").length, 0, "別の日の記録は作らない");
});

test("メモを直してから追加することもできる", () => {
  const x = setupUI();
  x.check(`${lineA("2031/10/05", 1)}\n${STRAY[0]}`);
  x.field(0, "memo", "架空メモ");
  x.draw();
  check(x, 0, true);
  x.act("commit");
  assert.equal(x.s().stage, "result", JSON.stringify(x.s().fail));
  assert.equal(saved(x, "2031-10-05")[0].memo, "架空メモ");
});

test("複数の記録では、当てはまる記録だけが「追加しない」になる", () => {
  const x = setupUI();
  x.check([lineA("2031/10/04", 3), lineA("2031/10/05", 1), STRAY[0], lineA("2031/10/06", 4)].join("\n"));
  assert.equal(actions(x), "addNew,skip,addNew");
});

test("通常のメモは今までどおり：複数行のメモ、同じ行の日付入りメモ、日付の無い引用符のメモ、メモの行の日付", () => {
  const cases = [
    lineA("2031/10/05", 1, "架空メモ"),
    `${lineA("2031/10/05", 1)}\nメモ 架空の感想`,
    `${lineA("2031/10/05", 1)}\n"架空の感想"`,
    lineA("2031/10/05", 1, "2031/09/01から化粧水を変えた"),
    lineA("2031/10/05", 1, `"2031/09/01から"`),
    `${lineA("2031/10/05", 1)}\nメモ 2031/09/01から変えた`,
  ];
  for (const text of cases) {
    const x = setupUI();
    x.check(text);
    assert.equal(actions(x), "addNew", text);
    assert.doesNotMatch(U.text(x.html()), WARN, text);
  }
});

test("メモの列が無い行と、カンマ区切りの記録の後ろの行は、今までどおりの扱い", () => {
  const x = setupUI();
  x.check(`${lineA("2031/10/05", 1)}\n" 2031/10/08",${csv(2)}`);
  assert.equal(actions(x), "addNew,skip");
  assert.equal(x.s().rows[0].memo, "");
  const y = setupUI();
  y.check(`2031/10/05,${csv(1)},\n${STRAY[0]}`);
  assert.equal(y.s().rows.length, 1);
  assert.equal(y.s().rows[0].memo, "");
  assert.doesNotMatch(U.text(y.html()), WARN);
});
