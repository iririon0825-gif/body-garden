// v36.5.1 限定レビュー（0f48580..e8bcc46）の推奨1〜4と軽微1（2026-12-24 管理側の依頼）
// すべて架空のデータ（2031年・連番・「架空メモ」）。実データ・本番の保存領域には触れない。
const test = require("node:test");
const assert = require("node:assert/strict");
const U = require("./paste-ui-helpers");

const { setupUI } = U;

const LABELS = ["肌スコア", "肌年齢", "シミ", "シワ", "キメ", "水分", "くすみ", "毛穴", "弾力", "下顔ハリ", "上顔ハリ"];
const num = (n) => LABELS.map((_, i) => (i === 1 ? 30 + n : 10 + i + n));
const lineA = (date, n, memo = "") => `${date} ${LABELS.map((l, i) => l + num(n)[i]).join(" ")}${memo ? ` メモ ${memo}` : ""}`;
const csv = (n) => num(n).join(",");
const stray = (dateCell) => `${dateCell},${csv(2)},"架空"`;
const WARN = /メモに、日付で始まる行が入っています/;
const AUTO = /確認が必要で、最初は「追加しない」の行：(\d+)件/;

const text = (x) => U.text(x.html());
const autoCount = (x) => {
  const m = AUTO.exec(text(x));
  return m ? Number(m[1]) : 0;
};
const box = (x, rowId) => x.html().split(`data-paste-rowbox="${rowId}"`)[0].split("<div ").pop() + x.html().split(`data-paste-rowbox="${rowId}"`)[1].split("data-paste-rowbox=")[0];
const actions = (x) => x.s().rows.map((r) => r.action).join();
const check = (x, rowId, on) => {
  x.change({ pasteSel: String(rowId) }, { checked: on, value: "addNew", type: "checkbox" });
  x.draw();
};
const two = () => `${lineA("2031/10/05", 1)}\n${stray('" 2031/10/08"')}\n${lineA("2031/10/06", 3)}`;

// ---------- 推奨1：自動で「追加しない」になった記録 ----------

test("確認画面の先頭に件数が出て、当てはまる行に警告が付く。選び直すと件数から外れる", () => {
  const x = setupUI();
  x.check(two());
  assert.equal(actions(x), "skip,addNew");
  assert.equal(autoCount(x), 1);
  assert.match(box(x, 0), /paste-warn/);
  assert.match(U.text(box(x, 0)), /確認が必要・追加しない/);
  assert.doesNotMatch(box(x, 1), /paste-warn/);
  check(x, 0, true);
  assert.equal(autoCount(x), 0);
  assert.doesNotMatch(U.text(box(x, 0)), /確認が必要・追加しない/);
  check(x, 0, false); // 本人が外した行は、自動の件数に数えない
  assert.equal(autoCount(x), 0);
  assert.doesNotMatch(U.text(box(x, 0)), /確認が必要・追加しない/);
});

test("結果画面：自動のままの行は、理由と日付が出る。本人が外した行は「追加しないを選んだ」", () => {
  const x = setupUI();
  x.check(two());
  x.act("commit");
  assert.equal(x.s().stage, "result", JSON.stringify(x.s().fail));
  assert.match(text(x), /確認が必要だった1件は、保存していません（2031\/10\/0?5）/);
  assert.match(text(x), /確認が必要で、最初の「追加しない」のまま1/);
  assert.doesNotMatch(text(x), /追加しないを選んだ/);

  const y = setupUI();
  y.check(`${lineA("2031/10/05", 1)}\n${lineA("2031/10/06", 3)}`);
  check(y, 0, false);
  y.act("commit");
  assert.match(text(y), /追加しないを選んだ1/);
  assert.doesNotMatch(text(y), /確認が必要/);

  const z = setupUI(); // 一度チェックして外した行は、本人の選択
  z.check(two());
  check(z, 0, true);
  check(z, 0, false);
  z.act("commit");
  assert.match(text(z), /追加しないを選んだ1/);
  assert.doesNotMatch(text(z), /確認が必要/);
});

test("分けて登録するとき：区切りごとの件数と、最後の結果の理由・日付が合う", () => {
  const ymd = (i) => new Date(Date.UTC(2031, 0, 1 + i)).toISOString().slice(0, 10);
  const lines = Array.from({ length: 101 }, (_, i) => lineA(ymd(i), i % 20));
  lines[0] = `${lines[0]}\n"架空の感想"`; // 通常のメモ
  lines[100] = lineA(ymd(100), 5, "架空の最後"); // ほかの行と同じ内容にしない（日付違いの扱いになるため）
  lines[1] = `${lines[1]}\n${stray('" 2031/10/08"')}`;
  const x = setupUI();
  x.type(lines.join("\n"));
  x.draw();
  x.act("check");
  x.act("start-chunks");
  x.draw();
  assert.equal(autoCount(x), 1);
  x.act("commit");
  x.draw();
  x.act("next-chunk");
  x.draw();
  assert.equal(x.s().i, 1);
  assert.equal(autoCount(x), 0);
  x.act("commit");
  assert.equal(x.s().stage, "result", JSON.stringify(x.s().fail));
  assert.match(text(x), /確認が必要だった1件は、保存していません（2031\/0?1\/0?2）/);
});

// ---------- 推奨2：案内どおりに直せる ----------

test("案内は「日付の前後の引用符をすべて消す」。そのとおりにすると、どの形も別の記録になり、メモの引用符は残ってよい", () => {
  const cells = ['" 2031/10/08"', '""2031/10/08""', '"　2031/10/08"', '" 2031/10/08(水)"', '"・2031/10/08"', '"日付 2031/10/08"', '"" 2031/10/08""'];
  for (const cell of cells) {
    const x = setupUI();
    x.check(`${lineA("2031/10/05", 1)}\n${stray(cell)}`);
    assert.match(text(x), /日付の前後の引用符（"）をすべて消して/, cell);
    assert.match(text(x), /メモを囲む引用符は、そのままでかまいません/, cell);
    assert.match(text(x), /日付のすぐ後ろに曜日などがあれば、それも消してください/, cell);
    const fixed = cell.replace(/"/g, "").replace("(水)", "");
    x.check(`${lineA("2031/10/05", 1)}\n${stray(fixed)}`);
    assert.equal(x.s().rows.map((r) => r.date).join(), "2031-10-05,2031-10-08", cell);
    assert.equal(x.s().rows[0].memo, "", cell);
    assert.equal(x.s().rows[1].memo, "架空", cell);
    assert.doesNotMatch(text(x), WARN, cell);
  }
});

// ---------- 推奨3：判定漏れ ----------

test("日付の前に飾り・かっこ・「日付」「測定日」があっても、注意なしに前の記録へ保存しない", () => {
  const cells = ['"・2031/10/08"', '"日付 2031/10/08"', '"測定日:2031/10/08"', '"- 2031/10/08"', '"* 2031/10/08"', '"「2031/10/08」"', '"(2031/10/08)"', '"■日付：2031年10月8日"'];
  for (const cell of cells) {
    const x = setupUI();
    const before = x.ui.state.skinEntries.length;
    x.check(`${lineA("2031/10/05", 1)}\n${stray(cell)}`);
    assert.equal(actions(x), "skip", cell);
    assert.match(text(x), WARN, cell);
    x.act("commit");
    assert.equal(x.ui.state.skinEntries.length, before, cell);
  }
});

test("通常の引用符つきメモは「追加する」のまま", () => {
  for (const memo of ['"架空の感想"', '"架空 2031/10/01 から"', '"化粧水を変えた"', '"日付は忘れた"', '"・架空の箇条書き"', '"3.5時間寝た"']) {
    const x = setupUI();
    x.check(`${lineA("2031/10/05", 1)}\n${memo}`);
    assert.equal(actions(x), "addNew", memo);
    assert.equal(autoCount(x), 0, memo);
    assert.doesNotMatch(text(x), WARN, memo);
  }
});

// ---------- 推奨4：読まなかった文字 ----------

test("読まなかった文字があるときは、保存されないことを確認画面の先頭で知らせる（件数の数え方は変えない）", () => {
  const x = setupUI();
  x.check(`2031/10/05,${csv(1)},\n${stray('" 2031/10/08"')}`);
  assert.match(text(x), /読まなかった文字が1件あります。この文字は保存されません/);
  assert.match(text(x), /1件：新規1/);
  const y = setupUI();
  y.check(lineA("2031/10/05", 1));
  assert.doesNotMatch(text(y), /読まなかった文字が\d+件あります/);
});

// ---------- 軽微1：直したあとの注意 ----------

test("メモを直したあとは「その行はメモとして保存します」を出さない。元に戻すと出る", () => {
  const x = setupUI();
  x.check(`${lineA("2031/10/05", 1)}\n${stray('" 2031/10/08"')}`);
  const orig = x.s().rows[0].memo;
  x.field(0, "memo", "架空メモ");
  x.draw();
  assert.doesNotMatch(text(x), /その行はメモとして保存します/);
  assert.doesNotMatch(text(x), WARN);
  assert.match(text(x), /メモを直しました。追加すると、直したあとのメモを保存します/);
  assert.equal(actions(x), "skip");
  assert.equal(autoCount(x), 1);
  x.field(0, "memo", orig);
  x.draw();
  assert.match(text(x), WARN);
});

test("貼り付け画面のファイル欄は、取り込み画面と同じ「ファイルを選ぶ」ボタンの形", () => {
  const read = (f) => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", f), "utf8");
  assert.match(read("js/ui-paste.js"), /class="btn-secondary import-pick-file">[^\n]*data-paste-file="backup"/);
  assert.match(read("css/style.css"), /\.import-pick-file \.import-file \{ position: absolute;/);
});
