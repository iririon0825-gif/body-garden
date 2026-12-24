// v36.5.1 実装レビュー（v36.5.1-impl-review.md）の指摘を直したときに足したテスト。必須1〜3・推奨1・4・5。
// すべて架空のデータ（2031年・連番・「架空メモ」）。実データ・本番の保存領域には触れない。

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const H = require("./paste-helpers");
const U = require("./paste-ui-helpers");

const { clone, FIELDS, SRC } = H;
const { setupUI, SKIN_LINE, SKIN_HEADER } = U;

function load() {
  const env = H.loadImportEnv();
  vm.runInContext(SRC, env.ctx, { filename: "paste-logic.js" });
  return env.get("PasteLogic");
}
const PL = load();
const skin = (text) => clone(PL.parseSkin(text));
const rowsOf = (text) => {
  const r = skin(text);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.rows;
};
const valuesStr = (row) => FIELDS.map((k) => row.values[k]).join("|");
const num = (n) => FIELDS.map((_, i) => (i === 1 ? 30 + n : 10 + i + n));
const lineA = (date, n, memo = "") => {
  const L = ["肌スコア", "肌年齢", "シミ", "シワ", "キメ", "水分", "くすみ", "毛穴", "弾力", "下顔ハリ", "上顔ハリ"];
  return `${date} ${L.map((l, i) => l + num(n)[i]).join(" ")}${memo ? ` メモ ${memo}` : ""}`;
};
const lineB = (date, n, memo) => `${date},${num(n).join(",")}${memo === undefined ? "" : "," + memo}`;
const HEADER = "日付,肌スコア,肌年齢,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ,メモ";
const quotedLine = (date, n, memo) => `"${date}",${num(n).join(",")}${memo === undefined ? "" : `,"${memo}"`}`;

// ============ 必須1：日付が引用符で囲まれた行 ============

test("必須1: 日付が引用符で囲まれた行は、前の形Aの記録のメモにならず、新しい1件になる", () => {
  const rows = rowsOf(`${lineA("2031/11/03", 1)}\n${quotedLine("2031/11/10", 2, "架空メモ2")}`);
  assert.equal(rows.length, 2, "2件と数える");
  assert.equal(rows[0].memo, "", "前の記録のメモに入らない");
  assert.equal(rows[0].date, "2031-11-03");
  assert.equal(rows[1].form, "B");
  assert.equal(rows[1].date, "2031-11-10");
  assert.equal(valuesStr(rows[1]), num(2).join("|"));
  assert.equal(rows[1].memo, "架空メモ2");
  assert.deepEqual(clone(rows[1].issues), []);
  assert.deepEqual(clone(rows[1].reasons), []);
  assert.deepEqual(clone(rows[0].issues), []);
});

test("必須1: 前が形B・前が無い・全列が引用符つき・メモなし・日付だけの行も、新しい1件", () => {
  const afterB = skin(`${lineB("2031/11/03", 1)}\n${quotedLine("2031/11/10", 2, "架空メモ2")}`);
  assert.equal(afterB.rows.length, 2);
  assert.equal(afterB.unread.length, 0, "読まなかった文字に回らない");
  assert.equal(afterB.rows[1].date, "2031-11-10");
  const alone = rowsOf(quotedLine("2031/11/10", 2, "架空メモ2"));
  assert.equal(alone.length, 1);
  assert.equal(alone[0].date, "2031-11-10");
  assert.equal(valuesStr(alone[0]), num(2).join("|"));
  // 全列が引用符つき
  const allQ = `"2031/11/10",${num(2).map((v) => `"${v}"`).join(",")},"架空メモ2"`;
  const q = rowsOf(`${lineA("2031/11/03", 1)}\n${allQ}`);
  assert.equal(q.length, 2);
  assert.equal(q[1].date, "2031-11-10");
  assert.equal(valuesStr(q[1]), num(2).join("|"));
  assert.equal(q[1].memo, "架空メモ2");
  assert.equal(q[0].memo, "");
  // メモなし
  const nm = rowsOf(`${lineA("2031/11/03", 1)}\n${quotedLine("2031/11/10", 2)}`);
  assert.equal(nm.length, 2);
  assert.equal(nm[1].memo, "");
  // 日付だけの引用符つきの行も、黙ってメモにしない（値が無いので追加できない行として残る）
  const dateOnly = rowsOf(`${lineA("2031/11/03", 1)}\n"2031/11/10"`);
  assert.equal(dateOnly.length, 2);
  assert.equal(dateOnly[0].memo, "");
  assert.equal(dateOnly[1].date, "2031-11-10");
  // 先頭の飾り（・）のあとでも同じ
  assert.equal(rowsOf(`${lineA("2031/11/03", 1)}\n・${quotedLine("2031/11/10", 2)}`).length, 2);
});

test("必須1: 正しいメモ「\"2031/10/01 に測定\"」だけの行は、前の形Aの記録のメモのまま（新しい1件にならない）", () => {
  const rows = rowsOf(`${lineA("2031/11/03", 1)}\n"2031/10/01 に測定"`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].memo, "2031/10/01 に測定");
  // 行末の "…" の中の日付も、今までどおり数えない
  const inLine = rowsOf(`${lineA("2031/11/03", 1)} "2031/10/01 に測定"`);
  assert.equal(inLine.length, 1);
  assert.equal(inLine[0].memo, "2031/10/01 に測定");
  // 前が無い・前が形Bなら、読まなかった文字に出る（黙って捨てない）
  const alone = skin(`"2031/10/01 に測定"`);
  assert.equal(alone.ok, false);
  const afterB = skin(`${lineB("2031/11/03", 1)}\n"2031/10/01 に測定"`);
  assert.equal(afterB.rows.length, 1);
  assert.equal(afterB.unread.length, 1);
});

// 再確認で見つかった4つの形（日付と閉じる引用符のあいだに曜日・時刻がある、閉じる引用符が無い、閉じたあとがカンマでない）
const V = (n) => num(n).join(",");
const QUOTED_FORMS = {
  曜日つき: `"2031/11/10(月)",${V(2)},"架空"`,
  時刻つき: `"2031/11/10 21:30",${V(2)},"架空"`,
  行全体が引用符: `"2031/11/10,${V(2)},架空"`,
  閉じる引用符のあとがカンマでない: `"2031/11/10" 肌スコア12 シミ13 "架空"`,
};

test("必須1（再確認）: 日付のあとに曜日・時刻がある／行全体が引用符／閉じ引用符のあとがカンマでない行も、前の形Aのメモに入らず新しい1件になる", () => {
  for (const [name, line] of Object.entries(QUOTED_FORMS)) {
    for (const before of [lineA("2031/11/03", 1), lineB("2031/11/03", 1), null]) {
      const text = before === null ? line : `${before}\n${line}`;
      const r = skin(text);
      assert.equal(r.ok, true, name);
      const rows = r.rows;
      assert.equal(rows.length, before === null ? 1 : 2, `${name}: 1件と数える`);
      const last = rows[rows.length - 1];
      assert.equal(last.date, "2031-11-10", `${name}: 日付`);
      if (before !== null) {
        assert.equal(rows[0].memo, "", `${name}: 前の記録のメモに入らない`);
        assert.equal(rows[0].date, "2031-11-03");
        assert.deepEqual(clone(rows[0].issues), []);
      }
      assert.equal(r.unread.length, 0, `${name}: 読まなかった文字に回さない`);
      assert.ok(last.memo.includes("架空") || name === "閉じる引用符のあとがカンマでない", `${name}: メモ ${last.memo}`);
      assert.ok(!last.memo.includes('"') && !last.memo.includes(",12"), `${name}: メモに値や引用符が混ざらない：${last.memo}`);
    }
  }
});

test("必須1（再確認）: 曜日・時刻つき・行全体が引用符の行は、値が正しい列に入る。形Aの形は、項目名つきで読む", () => {
  for (const name of ["曜日つき", "時刻つき", "行全体が引用符"]) {
    const r = rowsOf(`${lineA("2031/11/03", 1)}\n${QUOTED_FORMS[name]}`);
    assert.equal(r[1].form, "B", name);
    assert.equal(valuesStr(r[1]), num(2).join("|"), name);
    assert.equal(r[1].memo, "架空", name);
    assert.deepEqual(clone(r[1].issues), [], name);
  }
  const t = rowsOf(`${lineA("2031/11/03", 1)}\n${QUOTED_FORMS["時刻つき"]}`)[1];
  assert.deepEqual(clone(t.notes.map((x) => x.kind + ":" + x.text)), ["timeDropped:21:30"], "時刻は保存せず、行に知らせる");
  const a = rowsOf(`${lineA("2031/11/03", 1)}\n${QUOTED_FORMS["閉じる引用符のあとがカンマでない"]}`);
  assert.equal(a[1].form, "A");
  assert.equal(a[1].values.total, "12");
  assert.equal(a[1].values.shimi, "13");
  assert.equal(a[1].memo, "架空");
  assert.equal(a[0].memo, "");
});

test("必須1（再確認）: 日付のあとに普通の文字が続く正しいメモは、これまでどおり前の形Aのメモのまま", () => {
  for (const memo of ["2031/10/01 に測定", "2031/10/01, 架空の測定", "2031/10/01 21:30 に測定", "2031/10/01(月) に測定"]) {
    const rows = rowsOf(`${lineA("2031/11/03", 1)}\n"${memo}"`);
    assert.equal(rows.length, 1, memo);
    assert.equal(rows[0].memo, memo, memo);
  }
});

test("必須1（再確認・画面）: 曜日つきの引用符つき行は、確認画面でも1件として数える", () => {
  const x = setupUI();
  x.check(`${lineA("2031/11/03", 1)}\n${QUOTED_FORMS["曜日つき"]}`);
  assert.equal(x.s().parsed.rows.length, 2);
  assert.equal(x.s().rows[0].memo, "");
});

test("必須1（画面）: 引用符つきの日付の行は、確認画面でも1件として数え、前の記録のメモに入らない", () => {
  const x = setupUI();
  x.check(`${lineA("2031/11/03", 1)}\n${quotedLine("2031/11/10", 2, "架空メモ2")}`);
  assert.equal(x.s().stage, "confirm");
  assert.equal(x.s().parsed.rows.length, 2);
  assert.equal(x.s().rows[0].memo, "");
  assert.equal(x.s().rows[1].memo, "架空メモ2");
});

// ============ 必須2・推奨1：見出し ============

const SWAPPED = [
  "日付,総合,年齢,しみ,しわ,水分,きめ,くすみ,毛穴,弾力,下ハリ,上ハリ", // 水分とキメが逆（別名・別の書き方）
  "日付,肌スコア(点),肌年齢(歳),シワ(点),シミ(点),キメ(点),水分(点),くすみ(点),毛穴(点),弾力(点),下顔ハリ(点),上顔ハリ(点)", // 単位つき（シミとシワが逆）
  "測定日,スコア,年齢,しみ,しわ,うるおい,きめ,くすみ,毛穴,弾力,下ハリ,上ハリ,メモ",
  "日付,総合,年齢,しみ,しわ,水分,きめ,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ", // 水分とキメが逆
];

test("必須2: 項目名の書き方が違う・順が違う見出し（カンマが多い行）も見出しと認め、順が違えば形Bを止める", () => {
  for (const head of SWAPPED) {
    const r = skin(`${head}\n${lineB("2031/11/10", 1)}`);
    assert.equal(r.ok, true, head);
    assert.equal(r.hasHeader, true, `見出しと認める：${head}`);
    assert.equal(r.headerOrderBad, true, `順の違いを止める：${head}`);
    assert.equal(r.unread.length, 0, "読まなかった文字に回さない");
    assert.match(r.headerProblem, /見出しの順が違います/);
  }
  // 自動では並べ替えない：行の値は列の位置のまま
  const r = skin(`${SWAPPED[0]}\n${lineB("2031/11/10", 1)}`);
  assert.equal(valuesStr(r.rows[0]), num(1).join("|"));
});

test("必須2: 見出しが形Aの行より前・途中・上限で分けたときも、順の違う見出しが働く", () => {
  const r = skin(`${lineA("2031/11/01", 1)}\n${SWAPPED[0]}\n${lineB("2031/11/10", 2)}`);
  assert.equal(r.headerOrderBad, true);
  assert.equal(r.hasHeader, true);
  const sp = PL.split("skin", [SWAPPED[0], ...Array.from({ length: 120 }, (_, i) => lineB(`2031/${1 + Math.floor(i / 28)}/${1 + (i % 28)}`, (i % 40) + 1))].join("\n"));
  assert.equal(sp.ok, true);
  assert.equal(sp.needsSplit, true);
  assert.equal(sp.whole.headerOrderBad, true);
  for (const c of sp.chunks) assert.equal(skin(c.text).headerOrderBad, true, "どの区切りでも止まる");
});

test("必須2: 数字のある行・カンマの少ない文章・形Aの行は、見出しにしない", () => {
  assert.equal(skin(`${lineA("2031/11/01", 1)}\n${lineB("2031/11/02", 2)}`).hasHeader, false);
  // カンマが少ない行は、項目名が2つあっても（数字が無くても）今までの7割の条件のまま
  assert.equal(skin(`シミ シワ 気になる\n${lineB("2031/11/01", 1)}`).hasHeader, false);
  assert.equal(skin(`シミ,シワ,気になる\n${lineB("2031/11/01", 1)}`).hasHeader, false);
  // 項目名を含む列が1つしかない、カンマの多い行は見出しにしない
  assert.equal(skin(`日付,あ,い,う,え,お,か,き,く,け,こ,さ\n${lineB("2031/11/01", 1)}`).hasHeader, false);
});

test("必須2（画面と commit）: 順の違う見出しでは、形Bを確認画面でも commit でも追加できない", () => {
  for (const head of SWAPPED) {
    const x = setupUI();
    x.check(`${head}\n${SKIN_LINE("2031-11-10", 1)}`);
    assert.equal(x.s().stage, "confirm", head);
    assert.equal(x.s().parsed.headerOrderBad, true, head);
    assert.deepEqual(Array.from(x.s().rows.map((r) => r.action)), ["skip"]);
    assert.match(x.text(), /見出しの順が違います/);
    assert.doesNotMatch(x.text(), /見出しが無いので/, "見出しが無いという事実と違う案内を出さない");
    assert.match(x.html(), /data-paste-act="commit"[^>]* disabled/);
    // 画面を欺いて追加にしても、commit が断る（setItem は0回）
    const before = x.rawNow();
    const s = x.s();
    s.rows[0].action = "addNew";
    x.act("commit");
    assert.equal(x.rawNow(), before, "保存されない");
    assert.equal(x.env.ls.stateSets, 0);
  }
});

test("推奨1: 項目名だけの「メモ …」の行は、見出しにならず、前の記録のメモになる", () => {
  const r = skin(`${lineA("2031/11/03", 1)}\nメモ シミ、シワ`);
  assert.equal(r.hasHeader, false);
  assert.equal(r.headerOrderBad, false);
  assert.equal(r.headers.length, 0);
  assert.equal(r.rows[0].memo, "シミ、シワ");
  // 備考・全角コロン・間に文字
  assert.equal(skin(`${lineA("2031/11/03", 1)}\n備考：シミ シワ`).rows[0].memo, "シミ シワ");
  assert.equal(skin(`${lineA("2031/11/03", 1)}\nメモ: 水分 くすみ`).hasHeader, false);
  // 続きの行が、読まなかった文字に落ちない（メモの次の行は、今までどおり読まなかった文字）
  const three = skin("2031/11/03 肌スコア11 シミ12\nメモ シミ、シワ\n水分15");
  assert.equal(three.rows.length, 1);
  assert.equal(three.rows[0].memo, "シミ、シワ");
  assert.equal(three.hasHeader, false);
  assert.equal(three.headerOrderBad, false);
  // メモの列を持つ本物の見出し（日付で始まる）は、今までどおり見出し
  assert.equal(skin(`${HEADER}\n${lineB("2031/11/01", 1)}`).hasHeader, true);
});

test("推奨1: 項目名だけのメモの行は、文字数の数え方・見出しの一覧にも入らない", () => {
  const text = `${lineA("2031/11/03", 1)}\nメモ シミ、シワ`;
  assert.deepEqual(clone(PL.headerLines(text)), []);
  assert.equal(PL.countChars("skin", text), text.length);
  assert.equal(PL.countChars("skin", `メモ シミ、シワ\n${lineA("2031/11/03", 1)}`), `メモ シミ、シワ\n${lineA("2031/11/03", 1)}`.length);
});

// ============ 必須3：分けた途中の失敗画面で閉じる ============

const ymd = (i) => {
  const d = new Date(2031, 0, 1 + i);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const manyLines = (n, mod = 20) => Array.from({ length: n }, (_, i) => SKIN_LINE(ymd(i), i % mod));
const colOn = (x) => x.change({ pasteCol: "1" }, { checked: true, type: "checkbox" });

// 124件を貼り、はじめの100件を登録し、残り24件の確認画面まで進める
function secondChunk() {
  const x = setupUI();
  x.type([SKIN_HEADER, ...manyLines(124)].join("\n"));
  x.draw();
  x.act("check");
  x.act("start-chunks");
  colOn(x);
  x.act("commit");
  assert.equal(x.s().stage, "result");
  assert.equal(x.s().tallies.length, 1);
  x.act("next-chunk");
  colOn(x);
  x.draw();
  assert.equal(x.s().stage, "confirm");
  return x;
}

function assertCloseConfirmFlow(x) {
  const keep = x.s().text;
  assert.ok(keep.length > 0);
  assert.equal(x.s().stage, "fail");
  x.draw();
  const before = x.html();
  x.act("close"); // 1回目：何も起きないのではなく、確認が出る
  x.draw();
  assert.notEqual(x.html(), before, "1回目で画面が変わる");
  assert.match(x.text(), /残り24件は、まだ登録していません/);
  assert.match(x.text(), /残りの文章をコピー/);
  assert.match(x.text(), /もどって続ける/);
  assert.match(x.text(), /このまま閉じる/);
  assert.equal(x.closed || 0, 0, "確認の間は閉じない");
  assert.equal(x.s().text, keep, "文章は残る");
  assert.equal(x.PU.hasDraft(), true);
  // 確認が出ている間にもう一度「記録にもどる」を押しても、確認なしでは閉じない（確認の中のボタンだけが閉じる）
  x.act("close");
  x.draw();
  assert.equal(x.closed || 0, 0, "2回押しても確認なしでは閉じない");
  assert.equal(x.s().text, keep);
  // もどって続ける → 失敗の画面にもどる。文章は残る
  x.act("close-cancel");
  x.draw();
  assert.equal(x.s().closeConfirm, false);
  assert.doesNotMatch(x.text(), /もどって続ける/);
  assert.equal(x.s().stage, "fail");
  assert.equal(x.s().text, keep);
  // もう一度閉じようとする → このまま閉じる で初めて消える
  x.act("close");
  x.draw();
  assert.match(x.text(), /残り24件は、まだ登録していません/);
  x.act("close-anyway");
  assert.equal(x.closed, 1);
  assert.equal(x.PU.hasDraft(), false);
}

test("必須3: 分けた途中の READ_ONLY の失敗画面で「記録にもどる」を押すと、1回目で確認が出る。もどって続けられ、このまま閉じるまで文章が残る", () => {
  const x = secondChunk();
  x.env.Storage.readOnly = true; // 別のタブの保存などで、このタブが読み取り専用になった
  x.act("commit");
  assert.equal(x.s().fail.code, "READ_ONLY");
  assert.match(x.PU.html("skin", x.state), /data-paste-act="close"/);
  assertCloseConfirmFlow(x);
});

test("必須3: 分けた途中の VERIFY_FAILED の失敗画面でも、同じ確認が出る", () => {
  const x = secondChunk();
  x.PU._after("skin", { ok: false, code: "VERIFY_FAILED" });
  assert.equal(x.s().fail.code, "VERIFY_FAILED");
  assertCloseConfirmFlow(x);
});

test("必須3: 分けていない貼り付けの失敗画面では、確認なしで閉じる（残りの文章が無いので）", () => {
  const x = setupUI();
  x.check(SKIN_LINE("2031-11-10", 1));
  x.PU._after("skin", { ok: false, code: "VERIFY_FAILED" });
  assert.equal(x.s().stage, "fail");
  x.act("close");
  assert.equal(x.closed, 1);
});

// ============ 推奨4：取り消しの画面と、入力途中の文章 ============

// 登録して取り消しの入口を用意し、貼り付け欄に新しい文章を入れた状態にする
function undoWithDraft() {
  const x = setupUI();
  x.check(SKIN_LINE("2031-11-10", 1));
  colOn(x);
  x.act("commit");
  const createdAt = x.s().result.res.createdAt;
  x.act("close-anyway");
  x.PU.open("skin"); // 肌の貼り付け画面を開いている（履歴は貼り付け画面の下にある）
  x.type(SKIN_LINE("2031-11-12", 2)); // 入力途中の文章
  return { x, createdAt };
}

test("推奨4: 取り消しの確認・結果の画面でも、貼り付けた文章があれば更新の前に確認が出る", () => {
  const { x, createdAt } = undoWithDraft();
  assert.equal(x.PU.hasDraft("skin"), true);
  x.PU.openUndo("skin", createdAt);
  assert.equal(x.s().stage, "undoConfirm");
  assert.equal(x.PU.hasDraft("skin"), true, "取り消しの確認の間も、文章を守る");
  x.act("undo-commit");
  assert.equal(x.s().stage, "undoResult");
  assert.equal(x.PU.hasDraft("skin"), true, "取り消しの結果の間も、文章を守る");
  x.act("close");
  assert.equal(x.s().stage, "input");
  assert.equal(x.s().text, SKIN_LINE("2031-11-12", 2));
});

test("推奨4: 文章が無ければ、取り消しの画面では今までどおり確認は要らない", () => {
  const x = setupUI();
  x.check(SKIN_LINE("2031-11-10", 1));
  colOn(x);
  x.act("commit");
  const createdAt = x.s().result.res.createdAt;
  x.act("close-anyway");
  x.PU.openUndo("skin", createdAt);
  assert.equal(x.PU.hasDraft("skin"), false);
});

test("推奨4: 肌の取り消しが F1（READ_ONLY・VERIFY_FAILED）で止まっても、「記録にもどる」で貼り付け欄の文章は消えない", () => {
  for (const mode of ["READ_ONLY", "VERIFY_FAILED"]) {
    const { x, createdAt } = undoWithDraft();
    const closedBefore = x.closed || 0;
    x.PU.openUndo("skin", createdAt);
    if (mode === "READ_ONLY") {
      x.env.Storage.readOnly = true;
      x.act("undo-commit");
    } else {
      // 取り消しの照合が合わなかった F1（VERIFY_FAILED）を、取り消しの失敗として作る
      const s = x.s();
      s.fail = { kind: "undo", undo: true, code: "VERIFY_FAILED", exported: false, f2: false };
      s.stage = "fail";
    }
    assert.equal(x.s().stage, "fail", mode);
    assert.equal(x.s().fail.undo, true);
    x.draw();
    assert.match(x.text(), /記録にもどる/);
    x.act("close");
    assert.equal(x.closed || 0, closedBefore, `${mode}: 状態ごと捨てない（貼り付け画面も閉じない）`);
    assert.equal(x.s().text, SKIN_LINE("2031-11-12", 2), `${mode}: 文章が残る`);
    assert.equal(x.s().stage, "input");
    assert.equal(x.s().undo, null);
    assert.equal(x.s().fail, null);
    assert.equal(x.PU.hasDraft("skin"), true);
  }
});

// ============ 推奨5：2回目の区切りで文章を直すと、前の値と前半の件数が消える ============

// 1つ目の区切りで置き換え（前の値が出る）→ 残りへ進む → 確認画面
function replacedThenSecondChunk() {
  const x = setupUI();
  const e = x.state.skinEntries[0];
  x.type([SKIN_HEADER, `${e.date} 肌スコア 75 肌年齢 35`, ...manyLines(123)].join("\n"));
  x.draw();
  x.act("check");
  assert.equal(x.s().stage, "overLimit");
  x.act("start-chunks");
  colOn(x);
  x.draw();
  x.change({ pasteSel: "0" }, { value: "replace", type: "radio" });
  x.draw();
  x.act("replace-open", { pasteRow: "0" });
  x.change({ pasteAck: "clear" }, { checked: true, type: "checkbox" });
  x.change({ pasteAck: "replace" }, { checked: true, type: "checkbox" });
  x.act("replace-done");
  x.PU._checkBackup("skin", x.backupText());
  x.act("commit");
  assert.equal(x.s().stage, "result", x.text());
  assert.equal(x.s().prevValues.length, 1);
  x.act("next-chunk");
  colOn(x);
  x.draw();
  assert.equal(x.s().stage, "confirm");
  return x;
}

test("推奨5: 置き換えた記録の前の値がある／終えた区切りがあるときに「文章を直す」を押すと、1回確かめてから消える", () => {
  const x = replacedThenSecondChunk();
  assert.equal(x.s().tallies.length, 1);
  x.act("edit-text");
  assert.equal(x.s().stage, "confirm", "1回目は戻らない");
  assert.equal(x.s().prevValues.length, 1, "前の値は残る");
  assert.equal(x.s().tallies.length, 1, "前半の件数も残る");
  assert.match(x.s().notice, /前の値/);
  assert.match(x.s().notice, /もう一度押してください/);
  x.draw();
  assert.match(x.text(), /前の値/);
  x.act("edit-text"); // 2回目：確かめたので戻る
  assert.equal(x.s().stage, "input");
});

test("推奨5: 終えた区切りも前の値も無いときは、今までどおり確認なしで文章に戻る", () => {
  const x = setupUI();
  x.check(SKIN_LINE("2031-11-10", 1));
  colOn(x);
  assert.equal(x.s().tallies.length, 0);
  x.act("edit-text");
  assert.equal(x.s().stage, "input");
});

test("推奨5: 区切りを1つ登録しただけでも（前の値が無くても）、文章を直すと件数の表示が消えるので1回確かめる", () => {
  const x = secondChunk();
  x.act("edit-text");
  assert.equal(x.s().stage, "confirm");
  assert.equal(x.s().tallies.length, 1);
  assert.match(x.s().notice, /もう一度押してください/);
  x.act("edit-text");
  assert.equal(x.s().stage, "input");
});
