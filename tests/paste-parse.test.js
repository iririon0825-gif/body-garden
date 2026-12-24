// v36.5.1 貼り付け一括登録：解析（parseSkin・parsePlacenta）と、上限・分割（split・attachHeaders・remaining・carryPriorDates・advanceInfo・combineTallies）。
// 設計：body-garden-docs/v36.5.1-design.md §3-1・§3-2・§4-2・§5-2・§5-6・§6・§9。データはすべて架空（2031年・連番・「架空メモ」）。文章はテストの中で作る。
//
// 【C4 は未確認】 見本（v36.5.1-sample-paste-fictional）から作ったテストがあるが、これは旧ツールの解析仕様（コードの読み取り結果）と設計書から作った架空の文章であり、
//   本人が実際に貼っていた文章（C4）の確認の代わりではない。実際の書き方（見出しの有無・区切り・ラベルの書き方）は、本人の見本が届いたらここに足す。
// 解析は今の時刻を使わない純粋関数。時計が要るテスト（案・commit）は now を明示する（ImportLogic._now・makeSkinPlan の now は 2031/11/16。見本の日付のうち未来のものは使わない）。

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const H = require("./paste-helpers");
const { NOW, clone, FIELDS, setupPaste, SRC } = H;

const deq = (a, b) => assert.deepEqual(clone(a), clone(b));
function load() {
  const env = H.loadImportEnv();
  vm.runInContext(SRC, env.ctx, { filename: "paste-logic.js" });
  return env.get("PasteLogic");
}
const PL = load();
const skin = (text) => clone(PL.parseSkin(text));
const pla = (text) => clone(PL.parsePlacenta(text));
const rowsOf = (text) => {
  const r = skin(text);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.rows;
};
const one = (text) => {
  const rows = rowsOf(text);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  return rows[0];
};
const kinds = (row) => row.issues.map((i) => `${i.kind}:${i.key}:${i.raw}`);
const valuesStr = (row) => FIELDS.map((k) => row.values[k]).join("|");
// 11項目に連番 n..n+10 を入れた形A・形Bの行
const num = (n) => FIELDS.map((_, i) => (i === 1 ? 30 + n : 10 + i + n));
const lineA = (date, n, memo = "") => {
  const L = ["肌スコア", "肌年齢", "シミ", "シワ", "キメ", "水分", "くすみ", "毛穴", "弾力", "下顔ハリ", "上顔ハリ"];
  return `${date} ${L.map((l, i) => l + num(n)[i]).join(" ")}${memo ? ` メモ ${memo}` : ""}`;
};
const lineB = (date, n, memo) => `${date},${num(n).join(",")}${memo === undefined ? "" : "," + memo}`;
const HEADER = "日付,肌スコア,肌年齢,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ,メモ";
const dayN = (i) => {
  // 2031-01-01 から i 日目（実在する日付）
  const d = new Date(Date.UTC(2031, 0, 1 + i));
  return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
};

// ============ 形A ============

test("形A：1行・複数行（項目が次の行に続く）・空行をはさむ・メモの行", () => {
  const r = one("2031/11/01 肌スコア61 肌年齢31 シミ41 シワ42 キメ43\n水分44 くすみ45 毛穴46 弾力47 下顔ハリ48 上顔ハリ49\nメモ 架空メモ1");
  assert.equal(r.form, "A");
  assert.equal(r.cells, null);
  assert.equal(r.date, "2031-11-01");
  assert.equal(valuesStr(r), "61|31|41|42|43|44|45|46|47|48|49");
  assert.equal(r.memo, "架空メモ1");
  deq(r.issues, []);
  assert.equal(r.line, 1);
  assert.equal(r.endLine, 3);
  // 空行をはさんでも、日付の無い行は前の1件の続き
  const b = one("2031/11/02 肌スコア62 肌年齢32\n\n\nシミ41 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 下顔ハリ48 上顔ハリ49\n");
  assert.equal(valuesStr(b), "62|32|41|42|43|44|45|46|47|48|49");
  // 複数の件は rowId が文章の中の順番
  const rows = rowsOf(`${lineA("2031/11/01", 1)}\n\n${lineA("2031/11/02", 2)}\n${lineA("2031/11/03", 3)}`);
  deq(rows.map((x) => x.rowId), [0, 1, 2]);
  deq(rows.map((x) => x.date), ["2031-11-01", "2031-11-02", "2031-11-03"]);
});

test("形A：全角・区切りの各種・区切りなし・項目名と数値の間（空白・コロン・イコール・無し）", () => {
  const r = one("２０３１／１１／０１　肌スコア：６１、肌年齢＝31・シミ 41/シワ42,キメ 43　水分44くすみ45毛穴46弾力47下顔ハリ48上顔ハリ49");
  assert.equal(r.date, "2031-11-01");
  assert.equal(valuesStr(r), "61|31|41|42|43|44|45|46|47|48|49");
  deq(r.issues, []);
  // 区切りが無くても、次の項目名が続けば読む
  assert.equal(valuesStr(one("2031/11/01 肌スコア61肌年齢31シミ41")), "61|31|41||||||||");
  // 半角カタカナの項目名・メモの目印も読む（NFKC）
  const k = one("2031/11/01 ｼﾐ41 ｼﾜ42 ﾒﾓ 架空メモ");
  assert.equal(k.values.shimi, "41");
  assert.equal(k.values.shiwa, "42");
  assert.equal(k.memo, "架空メモ");
});

test("形A：項目名の別名（肌スコア・スコア・総合・総合スコア。下顔・上顔ハリ）。長い名前から照合し、ハリだけは項目にしない", () => {
  const t = (s) => one(`2031/11/01 ${s}`);
  for (const name of ["肌スコア", "スコア", "総合", "総合スコア"]) assert.equal(t(`${name}71`).values.total, "71", name);
  // 肌スコア71 を「スコア」と読み違えない（調査書 B4）。総合スコア64 を 総合 と 「スコア64」に割らない
  deq(t("肌スコア71").issues, []);
  deq(t("総合スコア64").issues, []);
  for (const name of ["下顔ハリ", "下ハリ", "下面ハリ", "下のハリ"]) assert.equal(t(`${name}48`).values.hariShita, "48", name);
  for (const name of ["上顔ハリ", "上ハリ", "上面ハリ", "上のハリ"]) assert.equal(t(`${name}49`).values.hariUe, "49", name);
  // 3つの別名は、ほかの項目に混ざらない
  const r = t("スコア62 下面ハリ48 上のハリ49");
  deq(FIELDS.map((k) => r.values[k]), ["62", "", "", "", "", "", "", "", "", "48", "49"]);
  // ハリだけでは上下が分からない：項目にせず、数字があるので読めない扱い（初期オフ）
  const h = t("ハリ50");
  assert.equal(h.values.hariShita, "");
  assert.equal(h.values.hariUe, "");
  deq(kinds(h), ["unknownText:null:ハリ50"]);
  deq(h.unreadText, ["ハリ50"]);
});

test("形A：単位・値なしの語・71/100・負の数・範囲外・項目名だけ・同じ項目が2つ", () => {
  const r = one("2031/11/01 肌スコア71点 肌年齢35歳 シミ40% シワ41才 キメ42.5");
  deq([r.values.total, r.values.skinAge, r.values.shimi, r.values.shiwa, r.values.kime], ["71", "35", "40", "41", "42.5"]);
  deq(r.issues, []);
  // 値なし：-・—・なし・未測定。0 にしない・問題にしない
  const n = one("2031/11/01 肌スコア- シミ— シワなし キメ未測定 水分44");
  deq([n.values.total, n.values.shimi, n.values.shiwa, n.values.kime, n.values.suibun], ["", "", "", "", "44"]);
  deq(n.issues, []);
  // 71/100 は71と読まない。シミ12/シワ13 の / は区切り
  const s = one("2031/11/01 肌スコア71/100 肌年齢31 シミ12/シワ13");
  assert.equal(s.values.total, "");
  deq(kinds(s), ["unread:total:71/100"]);
  assert.equal(s.values.shimi, "12");
  assert.equal(s.values.shiwa, "13");
  // 記号のあとに数字が続くものは、値なしにせず、読めない項目
  deq(kinds(one("2031/11/01 シミ-5")), ["unread:shimi:-5"]);
  deq(kinds(one("2031/11/01 シミ - 5")), ["unread:shimi:- 5"]);
  deq(kinds(one("2031/11/01 シミ-5 シワ-")), ["unread:shimi:-5"]);
  // 数字でない・範囲外・項目名だけ
  deq(kinds(one("2031/11/01 シミ4a")), ["unread:shimi:4a"]);
  deq(kinds(one("2031/11/01 シミ101")), ["unread:shimi:101"]);
  deq(kinds(one("2031/11/01 肌年齢9")), ["unread:skinAge:9"]);
  deq(kinds(one("2031/11/01 肌年齢81")), ["unread:skinAge:81"]);
  assert.equal(one("2031/11/01 肌年齢80 シミ0 シワ100").values.skinAge, "80");
  assert.equal(one("2031/11/01 シミ0").values.shimi, "0", "0 は値あり");
  deq(kinds(one("2031/11/01 水分 くすみ45")), ["unread:suibun:水分"]);
  // 同じ項目が同じ値なら1つ。違う値なら読めない（欄は空）
  const dup = one("2031/11/01 シミ41 シミ41.0 シワ42");
  assert.equal(dup.values.shimi, "41");
  deq(dup.issues, []);
  const dd = one("2031/11/01 シミ41 キメ43 シミ45");
  assert.equal(dd.values.shimi, "");
  deq(kinds(dd), ["unread:shimi:41 / 45"]);
  assert.equal(dd.values.kime, "43");
});

test("形A：メモの目印（メモ・備考・メ:・行末の引用符・閉じない引用符・2つある）", () => {
  const m = (s) => one(`2031/11/01 肌スコア61 ${s}`);
  assert.equal(m("メモ 架空メモ1").memo, "架空メモ1");
  assert.equal(m("メモ：架空メモ1").memo, "架空メモ1");
  assert.equal(m("メモ: 架空メモ1").memo, "架空メモ1");
  assert.equal(m("メモ架空メモ1").memo, "架空メモ1");
  assert.equal(m("備考：架空メモ5").memo, "架空メモ5");
  assert.equal(m("備考:架空メモ5").memo, "架空メモ5");
  assert.equal(m("メ:架空メモ6").memo, "架空メモ6");
  assert.equal(m("モ：架空メモ6").memo, "架空メモ6");
  assert.equal(m("考:架空メモ6").memo, "架空メモ6");
  assert.equal(m('"架空メモ7"').memo, "架空メモ7");
  // 引用符の中の記号・空白はそのまま、行末まで（メモの中の「肌スコア99」は項目にならない）
  const q = m("メモ 肌スコア99 シミ12");
  assert.equal(q.memo, "肌スコア99 シミ12");
  assert.equal(q.values.total, "61");
  // 閉じていない引用符はメモにせず、読まなかった文字に出す
  const open = m('"架空メモ');
  assert.equal(open.memo, "");
  deq(open.unreadText, ['"架空メモ']);
  // 1件に2つ以上あれば、最初のものをメモにし、残りは読まなかった文字
  const two = one('2031/11/01 肌スコア61 メモ 架空メモ1\nメモ 架空メモ2');
  assert.equal(two.memo, "架空メモ1");
  deq(two.unreadText, ["メモ 架空メモ2"]);
  deq(kinds(two), ["unknownText:null:メモ 架空メモ2"]);
  // メモの次の行に続く文字はメモに入らず、読まなかった文字になる（数字があれば読めない扱い）
  const cont = one("2031/11/01 肌スコア61 メモ 架空メモ1\n続きの文字");
  assert.equal(cont.memo, "架空メモ1");
  deq(cont.unreadText, ["続きの文字"]);
  deq(cont.issues, []);
  // メモは元の文字のまま（全角・絵文字・全角の数字）
  assert.equal(m("メモ 全角１２３ＡＢＣ 😀").memo, "全角１２３ＡＢＣ 😀");
  assert.equal(m('"全角１２３"').memo, "全角１２３");
  // 区切りの直後ではない 1文字＋コロンは、メモにしない
  const notMemo = one("2031/11/01 肌スコア61 シミメ:12");
  assert.equal(notMemo.memo, "");
});

test("形A：知らない項目名＋数字は読めない扱い（初期オフの材料）、数字が無ければ表示だけ", () => {
  const u = one("2031/11/01 肌スコア61 うるおい15 テカリ強め");
  assert.equal(u.values.total, "61");
  deq(kinds(u), ["unknownText:null:うるおい15"]);
  deq(u.unreadText, ["うるおい15", "テカリ強め"]);
  // 項目名と数字が離れていても、数字のほうが読めない扱い
  deq(kinds(one("2031/11/01 うるおい 15")), ["unknownText:null:15"]);
});

test("形A：項目が書かれていない・なしは問題にしない。全項目が空なら値は全部空", () => {
  const r = one("2031/11/01 肌スコア61");
  assert.equal(valuesStr(r), "61||||||||||");
  deq(r.issues, []);
  deq(Object.keys(r.values), FIELDS);
  const e = one("2031/11/01 メモ 架空メモ");
  assert.equal(valuesStr(e), "||||||||||");
  assert.equal(e.memo, "架空メモ");
});

test("形A：日付の前の飾り（空白・・・-・*・日付:・測定日:）。形A・形B の判定", () => {
  for (const pre of ["", "  ", "・", "- ", "* ", "日付：", "日付 ", "測定日: ", "・ 日付："]) {
    const r = one(`${pre}2031/11/01 肌スコア61`);
    assert.equal(r.date, "2031-11-01", JSON.stringify(pre));
    assert.equal(r.values.total, "61");
  }
  // 日付のあとのカンマでも、項目名があれば形A
  const a = one("2031/11/01, 肌スコア61, 肌年齢31");
  assert.equal(a.form, "A");
  assert.equal(a.values.skinAge, "31");
});

// ============ 形B ============

test("形B：13列（メモあり）・12列（メモなし）・メモの中のカンマ・14列以上。11項目の並びが SKIN_FIELDS と同じ（項目ごとに違う値）", () => {
  const cells = FIELDS.map((_, i) => String(41 + 3 * i)); // 項目ごとに違う値
  const r = one(`2031/11/10,${cells.join(",")},架空メモ2`);
  assert.equal(r.form, "B");
  deq(r.cells, cells);
  FIELDS.forEach((k, i) => assert.equal(r.values[k], cells[i], k));
  assert.equal(r.memo, "架空メモ2");
  deq(r.reasons, []);
  deq(r.issues, []);
  // メモを省けば12列
  const n = one(`2031/11/10,${cells.join(",")}`);
  assert.equal(n.memo, "");
  deq(n.reasons, []);
  assert.equal(n.cells.length, 11);
  // 13列目以降はカンマごとメモ（メモの中のカンマで切らない）
  assert.equal(one(`2031/11/10,${cells.join(",")},架空メモ,続きの架空メモ`).memo, "架空メモ,続きの架空メモ");
  // メモ全体が引用符で囲まれていれば外す。中の "" は " にする
  assert.equal(one(`2031/11/10,${cells.join(",")},"架空メモ,カンマ入り"`).memo, "架空メモ,カンマ入り");
  assert.equal(one(`2031/11/10,${cells.join(",")},"架空""引用""メモ"`).memo, '架空"引用"メモ');
  // 末尾のカンマだけ：メモは空
  assert.equal(one(`2031/11/10,${cells.join(",")},`).memo, "");
  // 日付と同じ形（ハイフン・年月日）
  assert.equal(one(`2031-11-03,${cells.join(",")}`).date, "2031-11-03");
  assert.equal(one(`2031年11月3日,${cells.join(",")}`).date, "2031-11-03");
});

test("形B：全角カンマ・引用符つきの数値の列・全角数字。cells は引用符を外したあとの元の文字", () => {
  const r = one("2031/11/10，61，31，41，42，43，44，45，46，47，48，49，架空メモ");
  assert.equal(r.form, "B");
  assert.equal(r.values.total, "61");
  assert.equal(r.memo, "架空メモ");
  const q = one('2031/11/10,"61","31",41,42,43,44,45,46,47,"4,8",49');
  // 引用符の中のカンマでは列を分けない：「4,8」は数字でない
  assert.equal(q.cells.length, 11);
  assert.equal(q.cells[0], "61");
  assert.equal(q.cells[9], "4,8");
  deq(kinds(q), ["unread:hariShita:4,8"]);
  assert.equal(q.values.hariShita, "");
  // 全角数字の列。values は読んだあとの文字、cells は元の文字
  const f = one("2031/11/10,６１,31,41,42,43,44,45,46,47,48,49");
  assert.equal(f.values.total, "61");
  assert.equal(f.cells[0], "６１");
});

test("形B：空欄は空（0 にしない）で blankCell、数字でない・範囲外は unread。列のずれの疑いは memoDigits", () => {
  const blank = one("2031/11/04,64,34,,42,43,44,45,46,47,48,49,架空メモ4");
  assert.equal(blank.values.shimi, "");
  deq(kinds(blank), ["blankCell:shimi:"]);
  deq(blank.cells.slice(0, 3), ["64", "34", ""]);
  const bad = one("2031/11/05,65,35,4a,42,43,44,45,46,47,48,49,架空メモ5");
  assert.equal(bad.values.shimi, "");
  deq(kinds(bad), ["unread:shimi:4a"]);
  deq(kinds(one("2031/11/05,65,9,41,42,43,44,45,46,47,48,49")), ["unread:skinAge:9"]);
  deq(kinds(one("2031/11/05,101,35,41,42,43,44,45,46,47,48,49")), ["unread:total:101"]);
  // 途中の列が抜けて、末尾の列が空になる行
  const slip = one("2031/11/06,61,31,41,42,43,44,45,46,47,48,,架空メモ");
  deq(kinds(slip), ["blankCell:hariUe:"]);
  // 13列目以降が数字だけ
  const digits = one("2031/11/10,70,40,41,42,43,44,45,46,47,48,49,123");
  deq(kinds(digits), ["memoDigits:null:123"]);
  assert.equal(digits.memo, "123");
  // 形B の「-」「なし」は空欄ではない文字なので、読めない項目にする（値なしの語は形Aだけ）
  deq(kinds(one("2031/11/10,70,40,-,42,43,44,45,46,47,48,49")), ["unread:shimi:-"]);
});

test("形B：列が足りない行は cells:null・追加できない理由（columns）。日付＋10項目の11列も止める", () => {
  const short = one("2031/11/08,68,38,41,42,43,44,45,46,47,48");
  assert.equal(short.form, "B");
  assert.equal(short.cells, null);
  deq(short.reasons.map((x) => x.code), ["columns"]);
  assert.equal(short.date, "2031-11-08");
  assert.equal(valuesStr(short), "||||||||||");
  const one3 = one("2031/11/08,68,38");
  deq(one3.reasons.map((x) => x.code), ["columns"]);
});

test("形B：日付の列が無い・日付が先頭に無い行（K10）は、1件と数えて止める。前の行（形A・形B）に値も注意も混ざらない", () => {
  const noDate = "61,31,41,42,43,44,45,46,47,48,49,架空メモ6";
  const midDate = "41,42,43,44,45,2031/11/06,46,47,48,49,50,架空メモ7";
  // 形B の後ろ
  const afterB = rowsOf(`${lineB("2031/11/01", 1, "架空メモ1")}\n${noDate}\n${lineB("2031/11/02", 2)}`);
  assert.equal(afterB.length, 3);
  deq(afterB.map((r) => r.date), ["2031-11-01", "", "2031-11-02"]);
  assert.equal(afterB[1].cells, null);
  deq(afterB[1].reasons.map((x) => x.code), ["dateMissing"]);
  assert.equal(valuesStr(afterB[1]), "||||||||||");
  assert.equal(afterB[1].memo, "");
  deq(afterB[0].issues, []);
  assert.equal(afterB[0].memo, "架空メモ1");
  deq(afterB[2].issues, []);
  // 形A の後ろ：前の1件に値が混ざらない
  const afterA = rowsOf(`${lineA("2031/11/01", 1)}\n${noDate}\n${lineA("2031/11/02", 2)}`);
  assert.equal(afterA.length, 3);
  assert.equal(valuesStr(afterA[0]), num(1).join("|"));
  deq(afterA[0].issues, []);
  deq(afterA[0].unreadText, []);
  assert.equal(afterA[1].form, "B");
  // 途中に日付がある行：日付の欄は空。見つかった日付を出す。日付を補完しない
  const mid = rowsOf(`${lineB("2031/11/01", 1)}\n${midDate}`);
  assert.equal(mid[1].date, "");
  assert.equal(mid[1].foundDate, "2031/11/06");
  assert.equal(mid[1].cells, null);
  deq(mid[1].reasons.map((x) => x.code), ["dateMissing"]);
  assert.match(mid[1].reasons[0].message, /2031\/11\/06/);
  // 先頭の列が空でも（`,` で始まる）日付の列が無い行
  assert.equal(rowsOf(",31,41,42,43,44,45,46,47,48,49,50")[0].reasons[0].code, "dateMissing");
  // カンマが9個以下なら、日付の列が無い行とは数えない。形A の後ろでは前の1件の続きとして読み、数字は読めない扱い（初期オフ）にする
  const few = skin(`${lineA("2031/11/01", 1)}\n61,31,41`);
  assert.equal(few.rows.length, 1);
  deq(few.rows[0].issues.map((i) => i.kind + ":" + i.raw), ["unknownText:61", "unknownText:31", "unknownText:41"]);
  assert.equal(valuesStr(few.rows[0]), num(1).join("|"), "値は変わらない");
});

test("見出し行：正しい順は通る（肌スコアは別名も可・メモの列は省ける）。順が違う・足りない・多いときは headerOrderBad", () => {
  const ok = skin(`${HEADER}\n${lineB("2031/11/01", 1)}`);
  assert.equal(ok.headerOrderBad, false);
  assert.equal(ok.hasHeader, true);
  assert.equal(ok.rows.length, 1);
  assert.equal(ok.headers.length, 1);
  assert.equal(ok.headers[0].line, 1);
  deq(ok.columnCheckRow, { rowId: 0, cells: num(1).map(String) });
  assert.equal(skin(`日付,スコア,肌年齢,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ\n${lineB("2031/11/01", 1)}`).headerOrderBad, false);
  assert.equal(skin(`日付,総合スコア,肌年齢,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ,メモ\n${lineB("2031/11/01", 1)}`).headerOrderBad, false);
  // 順番の違う見出し
  const swapped = skin(`日付,肌年齢,肌スコア,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ,メモ\n${lineB("2031/11/01", 1)}`);
  assert.equal(swapped.headerOrderBad, true);
  assert.match(swapped.headerProblem, /見出しの順が違います/);
  assert.match(swapped.headerProblem, /2列目は「肌スコア」のはずが「肌年齢」/);
  assert.equal(swapped.headers[0].ok, false);
  // 一部だけ・足りない・多い
  assert.equal(skin(`日付,肌スコア,肌年齢,シミ\n${lineB("2031/11/01", 1)}`).headerOrderBad, true);
  assert.equal(skin(`日付,肌スコア,肌年齢,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ\n${lineB("2031/11/01", 1)}`).headerOrderBad, true);
  assert.equal(skin(`${HEADER},おまけ\n${lineB("2031/11/01", 1)}`).headerOrderBad, true);
  // 並べ替えない：見出しの順が違っても、行の値は列の位置のまま（SKIN_FIELDS の順）
  assert.equal(valuesStr(swapped.rows[0]), num(1).join("|"));
  // 見出しが途中にあっても、全文の検査で見つかる（行を終わらせる）
  const mid = skin(`${lineB("2031/11/01", 1)}\n日付,肌年齢,肌スコア,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ\n${lineB("2031/11/02", 2)}`);
  assert.equal(mid.headerOrderBad, true);
  assert.equal(mid.rows.length, 2);
  // 見出しが無い：hasHeader が false（案内を出す条件）
  const none = skin(lineB("2031/11/01", 1));
  assert.equal(none.hasHeader, false);
  assert.equal(none.headerOrderBad, false);
  assert.equal(none.columnCheckRow.rowId, 0);
});

test("見出し行の見分け：見出しでない文章（項目名を含むメモの行・数字のある行）を巻き込まない", () => {
  // 項目名が2つあっても、ほかの語が多い文章は見出しではない（形B を止めない）
  const prose = skin(`メモ 肌年齢とシミが気になる\n${lineB("2031/11/01", 1)}`);
  assert.equal(prose.headerOrderBad, false);
  assert.equal(prose.hasHeader, false);
  assert.equal(prose.unread.length, 1);
  assert.equal(skin(`シミ シワ 気になる\n${lineB("2031/11/01", 1)}`).headerOrderBad, false);
  // 数字がある行は見出しではない
  assert.equal(skin(`${lineA("2031/11/01", 1)}\n${lineB("2031/11/02", 2)}`).headerOrderBad, false);
  // 形A だけの文章に、順の違う見出しがあっても、形A の行は読める（形B が無いので影響なし）
  const a = skin(`日付,肌年齢,肌スコア\n${lineA("2031/11/01", 1)}`);
  assert.equal(a.rows.length, 1);
  assert.equal(a.columnCheckRow, null);
});

test("並びの確認の元：columnCheckRow は列が足りている先頭の形B の行（列不足・日付の列が無い行は飛ばす）", () => {
  const r = skin(`${lineA("2031/11/01", 1)}\n2031/11/02,1,2,3\n61,31,41,42,43,44,45,46,47,48,49,x\n${lineB("2031/11/03", 3)}\n${lineB("2031/11/04", 4)}`);
  deq(r.columnCheckRow, { rowId: 3, cells: num(3).map(String) });
  assert.equal(skin(lineA("2031/11/01", 1)).columnCheckRow, null);
});

// ============ 日付 ============

test("日付：各形・曜日と時刻（時刻は保存しない旨を知らせる）・実在しない日付・年なし・日の直後の数字", () => {
  for (const s of ["2031/11/3", "2031-11-03", "2031.11.3", "2031年11月3日", "２０３１年１１月３日", "2031/11/03"]) assert.equal(one(`${s} 肌スコア61`).date, "2031-11-03", s);
  // 曜日・時刻つき
  const w = one("2031/11/03(月) 肌スコア61");
  assert.equal(w.date, "2031-11-03");
  assert.equal(w.values.total, "61");
  const wt = one("2031/11/03 （月） 21:30 肌スコア61");
  assert.equal(wt.date, "2031-11-03");
  deq(wt.notes, [{ kind: "timeDropped", text: "21:30" }]);
  assert.equal(wt.values.total, "61");
  deq(one("2031/11/03 21時30分 肌スコア61").notes, [{ kind: "timeDropped", text: "21時30分" }]);
  deq(one("2031/11/03 肌スコア61").notes, []);
  // うるう日：2031 は無い、2032 はある
  assert.equal(one("2031/2/29 肌スコア61").date, "");
  assert.equal(one("2032/2/29 肌スコア61").date, "2032-02-29");
  assert.equal(one("2031/2/30 肌スコア61").date, "");
  assert.equal(one("2031/13/01 肌スコア61").date, "");
  assert.equal(one("1999/12/31 肌スコア61").date, "", "2000〜2100年だけ");
  // 実在しない日付は、新しい1件の始まりとして扱い、直すまで追加できない
  const bad = rowsOf(`${lineA("2031/11/01", 1)}\n2031/2/30 肌スコア99 メモ 架空メモ\n${lineA("2031/11/02", 2)}`);
  assert.equal(bad.length, 3);
  deq(bad[1].reasons.map((x) => x.code), ["date"]);
  assert.equal(bad[1].values.total, "99");
  assert.equal(bad[1].memo, "架空メモ");
  assert.equal(bad[0].values.total, "11");
  assert.equal(bad[0].memo, "");
  // 日の直後に数字が続けば読めない日付（12日と読まない）
  const long = one("2031/11/123 肌スコア61");
  assert.equal(long.date, "");
  deq(long.reasons.map((x) => x.code), ["date"]);
  assert.match(long.reasons[0].message, /2031\/11\/123/);
  // 年の無い日付：新しい1件の始まり。年は推測しない。前の1件に値が混ざらない
  const noYear = rowsOf(`${lineA("2031/11/01", 1)}\n11/14 肌スコア74\n11月15日 肌スコア75\n${lineA("2031/11/02", 2)}`);
  assert.equal(noYear.length, 4);
  deq(noYear.map((r) => r.date), ["2031-11-01", "", "", "2031-11-02"]);
  assert.match(noYear[1].reasons[0].message, /年がありません/);
  assert.equal(noYear[0].values.total, "11");
  assert.equal(noYear[1].values.total, "74");
  assert.equal(noYear[2].values.total, "75");
});

test("日付が行の途中にある行（K10）：前の1件の続きにせず、新しい1件。日付の欄は空・見つかった日付を出す。メモの中・行末の引用符の中の日付は数えない", () => {
  const rows = rowsOf(`${lineA("2031/11/01", 1)}\n肌スコア73 2031/11/13 肌年齢43 シミ41\n${lineA("2031/11/02", 2)}`);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].date, "");
  assert.equal(rows[1].foundDate, "2031/11/13");
  deq(rows[1].reasons.map((x) => x.code), ["dateMid"]);
  assert.match(rows[1].reasons[0].message, /日付を行の先頭に書いてください（見つかった日付：2031\/11\/13）/);
  assert.equal(rows[1].values.total, "73");
  assert.equal(rows[1].values.skinAge, "43");
  deq(rows[1].issues, [], "見つけた日付そのものは、読めない文字にしない");
  deq(rows[0].issues, []);
  assert.equal(valuesStr(rows[0]), num(1).join("|"));
  // メモ・備考より後ろの日付は数えない（続きの行でも新しい1件にならない）
  const memo = rowsOf(`${lineA("2031/11/01", 1)}\nメモ 2031/12/01 に再測定`);
  assert.equal(memo.length, 1);
  assert.equal(memo[0].memo, "2031/12/01 に再測定");
  const memo2 = rowsOf(`${lineA("2031/11/01", 1)}\n水分50 備考：2031/12/01 に再測定`);
  assert.equal(memo2.length, 1);
  assert.equal(memo2[0].memo, "2031/12/01 に再測定");
  const quoted = rowsOf(`${lineA("2031/11/01", 1)}\n水分16 "2031/12/01 に再測定"`);
  assert.equal(quoted.length, 1);
  assert.equal(quoted[0].memo, "2031/12/01 に再測定");
  assert.equal(quoted[0].values.suibun, "16");
  // 先頭の日付の行そのもののメモの中の日付でも、新しい1件は始まらない
  assert.equal(rowsOf("2031/11/01 肌スコア61 メモ 2031/11/05 の続き").length, 1);
  // 最初の日付より前の文字：読まなかった文字（黙って捨てない）
  const pre = skin(`測定結果です\n${lineA("2031/11/01", 1)}`);
  assert.equal(pre.rows.length, 1);
  deq(pre.unread, [{ line: 1, text: "測定結果です" }]);
});

test("日付の無い行：形A では前の1件の続き、形B の後ろでは読まなかった文字（unread）に出す。見出し行は続きにも読まなかった文字にもならない", () => {
  const r = skin(`${lineB("2031/11/01", 1)}\nあとから書き足した文字\n${lineA("2031/11/02", 2)}\n続きの文字`);
  assert.equal(r.rows.length, 2);
  deq(r.unread, [{ line: 2, text: "あとから書き足した文字" }]);
  deq(r.rows[1].unreadText, ["続きの文字"]);
  deq(r.rows[0].issues, []);
  // 見出しが間にあると、形A の続きにならない
  const h = skin(`${lineA("2031/11/01", 1)}\n${HEADER}\n水分99`);
  assert.equal(h.rows.length, 1);
  assert.equal(h.rows[0].values.suibun, String(num(1)[5]));
  deq(h.unread, [{ line: 3, text: "水分99" }]);
  assert.equal(h.headers.length, 1);
});

// ============ 文字 ============

test("文字：CRLF・CR・LF・NBSP・全角空白・見えない文字（ゼロ幅・BOM・方向指定は除いて知らせる）", () => {
  const body = ["2031/11/01 肌スコア61 メモ 架空メモ1", "2031/11/02 肌スコア62 メモ 架空メモ2", "2031/11/03 肌スコア63"];
  for (const eol of ["\r\n", "\r", "\n"]) {
    const rows = rowsOf(body.join(eol));
    deq(rows.map((r) => r.values.total), ["61", "62", "63"]);
    deq(rows.map((r) => r.line), [1, 2, 3]);
  }
  // NBSP・全角空白
  const sp = one("2031/11/01\u00a0肌スコア61\u3000肌年齢31\u00a0メモ\u00a0架空メモ");
  assert.equal(sp.values.skinAge, "31");
  assert.equal(sp.memo, "架空メモ");
  // BOM・ゼロ幅・方向指定：除いて、除いたことを行に出す。メモにも残さない
  const inv = one("\ufeff2031/11/01 肌スコア61 メモ 架\u200b空\u202eメモ");
  assert.equal(inv.date, "2031-11-01");
  assert.equal(inv.memo, "架空メモ");
  deq(inv.notes, [{ kind: "invisible", count: 3 }]);
  // ほかの制御文字は除かない（メモのエラーとして plan 側が止める）
  assert.equal(one("2031/11/01 肌スコア61 メモ 架\u0001空").memo, "架\u0001空");
});

test("文字：メモは元の文字のまま（全角・絵文字・タグに見える文字）。500字・501字は解析では切らない（plan が検査する）。タブは空白に", () => {
  assert.equal(one("2031/11/01 肌スコア61 メモ 全角１２３ＡＢＣ😀🙂").memo, "全角１２３ＡＢＣ😀🙂");
  assert.equal(one("2031/11/01 肌スコア61 メモ <b>x</b> & <script>").memo, "<b>x</b> & <script>");
  assert.equal([...one(`2031/11/01 肌スコア61 メモ ${"あ".repeat(500)}`).memo].length, 500);
  assert.equal([...one(`2031/11/01 肌スコア61 メモ ${"あ".repeat(501)}`).memo].length, 501);
  assert.equal([...one(`2031/11/01 肌スコア61 メモ ${"😀".repeat(500)}`).memo].length, 500);
  // 形B のメモも元の文字のまま
  assert.equal(one("2031/11/01,61,31,41,42,43,44,45,46,47,48,49,全角１２３😀").memo, "全角１２３😀");
});

test("全体を断る：旧 CSV（20列の見出し・2列目が季節の行）・タブ区切り・空・長すぎる・日付の行が1つも無い", () => {
  const OLD = "日付,季節,肌スコア,肌年齢,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ,フェーズ,手動上書き,周期Day,平均周期,実績周期長,黄体期長,メモ";
  const a = skin(`${OLD}\n2031-06-05,summer,1,31,11,21,31,41,51,61,71,81,91,follicular,0,,,,,架空メモ1`);
  assert.equal(a.ok, false);
  assert.equal(a.code, "OLD_CSV");
  assert.match(a.message, /過去の記録を取り込む/);
  // 見出しが無くても、2列目が季節の値なら断る
  assert.equal(skin("2031-06-05,summer,1,31,11,21,31,41,51,61,71,81,91,follicular,0,,,,,x").code, "OLD_CSV");
  // タブ区切り
  const tab = skin(`2031/11/01\t${num(1).join("\t")}\t架空メモ`);
  assert.equal(tab.ok, false);
  assert.equal(tab.code, "TAB");
  assert.match(tab.message, /カンマで区切ってください/);
  assert.equal(skin("").ok, false);
  assert.equal(skin("   \n\n").code, "EMPTY");
  assert.equal(skin(null).ok, false);
  assert.equal(skin("x".repeat(500001)).code, "TOO_LONG");
  assert.equal(skin("日付がない文章だけ").code, "NO_ROWS");
  assert.equal(pla("x".repeat(500001)).code, "TOO_LONG");
  // Placenta の旧 CSV
  const p = pla("日付,本数(A),周期Day,フェーズ,メモ\n2031-06-05,2,,,架空メモ1");
  assert.equal(p.ok, false);
  assert.equal(p.code, "OLD_CSV");
});

// ============ Placenta ============

const pr = (text) => {
  const r = pla(text);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.rows;
};
const pone = (line) => pr(line)[0];

test("Placenta：本数（2A・２Ａ・2 a・2本・3アンプル）・メモ・曜日・全角・空行は数えない・rowId は行の順番", () => {
  const rows = pr("2031/11/05 2A 架空メモ3\n\n2031/11/02 3本\n2031年11月3日 １Ａ 架空メモ4\n2031/11/06 2 a\n2031/11/07 1アンプル,架空メモ\n2031/11/08(金) 2ａ");
  deq(rows.map((r) => r.rowId), [0, 1, 2, 3, 4, 5]);
  deq(rows.map((r) => r.ampoules), [2, 3, 1, 2, 1, 2]);
  deq(rows.map((r) => r.date), ["2031-11-05", "2031-11-02", "2031-11-03", "2031-11-06", "2031-11-07", "2031-11-08"]);
  deq(rows.map((r) => r.memo), ["架空メモ3", "", "架空メモ4", "", "架空メモ", ""]);
  deq(rows.map((r) => r.problem), [null, null, null, null, null, null]);
  deq(rows.map((r) => r.time), [null, null, null, null, null, null], "時刻が無ければ null（推測しない）");
  deq(rows.map((r) => r.line), [1, 3, 4, 5, 6, 7]);
  const ok = pla("2031/11/05 2A");
  assert.equal(ok.chars, 13);
  // メモは元の文字のまま（全角・絵文字）
  assert.equal(pone("2031/11/05 2A 全角１２３😀 ＡＢＣ").memo, "全角１２３😀 ＡＢＣ");
  // 日付の前の飾り
  assert.equal(pone("・ 2031/11/05 2A").date, "2031-11-05");
});

test("Placenta：本数の範囲と単位（0・1・99・100・小数・単位なし・本数が2つ・2A 前回は3A・10AM・単位が先・日付と本数の間の文字）", () => {
  assert.equal(pone("2031/11/05 1A").ampoules, 1);
  assert.equal(pone("2031/11/05 99A").ampoules, 99);
  const p = (s) => pone(`2031/11/05 ${s}`);
  assert.match(p("0A").problem, /本数は1以上/);
  assert.match(p("100A").problem, /本数は99まで/);
  assert.match(p("2.5A").problem, /整数/);
  assert.match(p("2 架空メモ7").problem, /本数が読めません/, "単位の無い数字は読まない");
  assert.match(p("A2").problem, /本数が読めません（元の文字：A2）/);
  assert.match(p("10AM").problem, /本数が読めません（元の文字：10AM）/, "10AM は本数と読まない");
  assert.match(p("肌 2A 架空メモ").problem, /本数が読めません（元の文字：肌）/);
  assert.match(p("架空メモ 2A").problem, /本数が読めません/);
  assert.match(p("").problem, /本数がありません/);
  // 本数が続けて並ぶときだけ「2つ」
  assert.match(p("2A 3A").problem, /本数が2つあります/);
  assert.match(p("2A,3本").problem, /本数が2つあります/);
  const later = p("2A 前回は3A");
  assert.equal(later.problem, null);
  assert.equal(later.ampoules, 2);
  assert.equal(later.memo, "前回は3A");
  // 問題のある行は、本数・メモを入れない（読めたことにしない）
  assert.equal(p("0A").ampoules, null);
  // 日付の直後に単位つきの数字がなければ読めない（行頭が数字だけ・年が無い・途中に日付）
  assert.match(pone("11/15 2A").problem, /年のない日付/);
  assert.equal(pone("11/15 2A").date, "");
  assert.match(pone("架空メモ 2031/11/14 2A").problem, /日付が行の途中にあります。行の先頭に書いてください（見つかった日付：2031\/11\/14）/);
  assert.match(pone("2A 架空メモ").problem, /日付が読めません/);
  assert.match(pone("2031/2/30 2A").problem, /日付が正しくありません/);
  assert.equal(pone("2031/2/30 2A").date, "");
  assert.match(pone("2031/11/123 2A").problem, /日付が正しくありません/);
  // 読めない行と進める行の混在
  const mix = pr("2031/11/01 2A\n2031/11/02 0A\n2031/11/03 3本");
  deq(mix.map((r) => r.problem === null), [true, false, true]);
  assert.equal(pla("2031/11/01 2A\n2031/11/02 0A").unreadableCount, 1);
});

test("Placenta の時刻（K7）：有効な時刻は保存（9:30→09:30・全角・21時30分・00:00・23:59）。無ければ null。無効は理由つきで止める（時刻だけ落とさない）", () => {
  const t = (s) => pone(`2031/11/04 ${s}`);
  for (const [s, want] of [["21:30 3A", "21:30"], ["9:30 3A", "09:30"], ["09:30 3A", "09:30"], ["２１：３０ ３Ａ", "21:30"], ["21時30分 3A", "21:30"], ["0:00 3A", "00:00"], ["00:00 3A", "00:00"], ["23:59 3A", "23:59"], ["9時5分 3A", "09:05"]]) {
    const r = t(s);
    assert.equal(r.problem, null, s);
    assert.equal(r.time, want, s);
    assert.equal(r.ampoules, 3, s);
  }
  assert.equal(t("3A").time, null, "時刻が無ければ null（今の時刻も 00:00 も入れない）");
  // 曜日のあとの時刻
  const w = pone("2031/11/05(金) 20:00 1アンプル 架空メモ5");
  assert.equal(w.time, "20:00");
  assert.equal(w.ampoules, 1);
  assert.equal(w.memo, "架空メモ5");
  // 無効：理由を出して止める。時刻だけを落として登録しない（time は null、ampoules も入れない）
  for (const [s, shown] of [["25:00 3A", "25:00"], ["24:00 3A", "24:00"], ["21:60 3A", "21:60"], ["21:30:15 3A", "21:30:15"], ["21時 3A", "21時"], ["午後9:30 3A", "午後9:30"], ["9:5 3A", "9:5"], ["21:30-22:00 3A", "21:30-22:00"], ["21時30 3A", "21時30"]]) {
    const r = t(s);
    assert.match(r.problem, new RegExp(`時刻が正しくありません：${shown.replace(/[-:]/g, "\\$&")}`), s);
    assert.equal(r.time, null, s);
    assert.equal(r.ampoules, null, s);
  }
  assert.match(t("21:30 22:00 3A").problem, /時刻が2つあります：21:30、22:00/);
  // 本数のあとの時刻は、投与の時刻とは決めない（本数は続けて並んでいないので「2つ」ではない）
  const afterAmp = t("21:30 3A 22:00 4A");
  assert.equal(afterAmp.problem, null);
  assert.equal(afterAmp.time, "21:30");
  assert.equal(afterAmp.memo, "22:00 4A");
  // 時刻が日付の直後に無い（本数の後ろ）：投与の時刻とは決めず、メモに元の文字のまま残して知らせる
  const later = t("3A 21:30 に投与");
  assert.equal(later.problem, null);
  assert.equal(later.time, null);
  assert.equal(later.memo, "21:30 に投与");
  deq(later.notes, [{ kind: "memoTime", text: "21:30" }]);
  const later2 = t("3A メモ 20時15分 と 9:05");
  deq(later2.notes, [{ kind: "memoTime", text: "20時15分" }, { kind: "memoTime", text: "9:05" }]);
  // 薬剤名は解析では扱わない（K6）：行にも結果にも productName は出ない
  assert.equal("productName" in pone("2031/11/04 3A"), false);
});

test("Placenta：見えない文字は除いて知らせる。メモは元の位置から切り出す", () => {
  const r = pone("\ufeff2031/11/04 3A 架\u200b空メモ");
  assert.equal(r.memo, "架空メモ");
  deq(r.notes, [{ kind: "invisible", count: 2 }]);
  assert.equal(pla("2031/11/04 3A").ok, true);
  assert.equal(pla("").ok, false);
  assert.equal(pla("   \n  ").code, "EMPTY");
});

// ============ 見本（架空）から：C4 の確認の代わりではない ============

test("見本（架空・README の期待）：形B 見出しつき 12件。見出しの有無で columnCheckRow は同じ。形A 15件。Placenta 19行", () => {
  const B = [
    "2031/11/01,61,31,41,42,43,44,45,46,47,48,49,架空メモ1",
    "2031/11/02,62,32,41,42,43,44,45,46,47,48,49",
    '2031-11-03,63,33,41,42,43,44,45,46,47,48,49,"架空メモ,カンマ入り"',
    "2031/11/04,64,34,,42,43,44,45,46,47,48,49,架空メモ4",
    "2031/11/05,65,35,4a,42,43,44,45,46,47,48,49,架空メモ5",
    "61,31,41,42,43,44,45,46,47,48,49,架空メモ6",
    "41,42,43,44,45,2031/11/06,46,47,48,49,50,架空メモ7",
    "2031/11/07,66,36,41,42,43,44,45,46,47,48,49,架空メモ8",
    "2031/11/07,67,37,41,42,43,44,45,46,47,48,49,架空メモ9",
    "2031/11/08,68,38,41,42,43,44,45,46,47,48",
    "2031/11/09,69,39,41,42,43,44,45,46,47,48,49,架空メモ,続きの架空メモ",
    "2031/11/10,70,40,41,42,43,44,45,46,47,48,49,123",
  ];
  const withH = skin([HEADER, ...B].join("\n"));
  const noH = skin(B.join("\n"));
  for (const r of [withH, noH]) {
    assert.equal(r.ok, true);
    assert.equal(r.rows.length, 12);
    assert.equal(r.headerOrderBad, false);
    deq(r.columnCheckRow, { rowId: 0, cells: ["61", "31", "41", "42", "43", "44", "45", "46", "47", "48", "49"] });
    deq(r.rows.map((x) => x.reasons.map((y) => y.code).join()), ["", "", "", "", "", "dateMissing", "dateMissing", "", "", "columns", "", ""]);
    deq(r.rows.map((x) => x.issues.map((i) => i.kind).join()), ["", "", "", "blankCell", "unread", "", "", "", "", "", "", "memoDigits"]);
    deq(r.rows.map((x) => x.date), ["2031-11-01", "2031-11-02", "2031-11-03", "2031-11-04", "2031-11-05", "", "", "2031-11-07", "2031-11-07", "2031-11-08", "2031-11-09", "2031-11-10"]);
    assert.equal(r.rows[10].memo, "架空メモ,続きの架空メモ");
    assert.equal(r.rows[2].memo, "架空メモ,カンマ入り");
  }
  assert.equal(withH.hasHeader, true);
  assert.equal(noH.hasHeader, false);
  assert.equal(withH.rows[0].line, 2);
  assert.equal(noH.rows[0].line, 1);
  // 見出しの有無で、文字数の数え方（見出しを数えない）だけが変わる
  assert.equal(withH.chars, noH.chars);

  const A = [
    "2031/11/01 肌スコア61 肌年齢31 シミ41 シワ42 キメ43",
    "水分44 くすみ45 毛穴46 弾力47 下顔ハリ48 上顔ハリ49",
    "メモ 架空メモ1",
    "2031/11/02 スコア62 肌年齢32 シミ41 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 下面ハリ48 上のハリ49",
    "2031/11/03 総合63 肌年齢33 シミ41 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 下のハリ48 上面ハリ49",
    "2031/11/04 総合スコア64 肌年齢34 シミ41 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 下ハリ48 上ハリ49",
    "2031/11/05 肌スコア65 肌年齢35 シミ41 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 下顔ハリ48 上顔ハリ49 備考：架空メモ5",
    "2031/11/06 肌スコア66 肌年齢36 シミ41 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 下顔ハリ48 上顔ハリ49 メ:架空メモ6",
    '2031/11/07 肌スコア67 肌年齢37 シミ41 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 下顔ハリ48 上顔ハリ49 "架空メモ7"',
    "2031/11/08 肌スコア68 肌年齢38 シミ41 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 ハリ50",
    "2031年11月09日 肌スコア６９ 肌年齢３９ シミ41 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 下顔ハリ48 上顔ハリ49",
    "2031/11/10 肌スコア70 肌年齢40 シミ- シワなし キメ43 水分44 くすみ45 毛穴46 弾力47 下顔ハリ48 上顔ハリ49",
    "2031/11/11 肌スコア71/100 肌年齢41 シミ41 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 下顔ハリ48 上顔ハリ49",
    "2031/11/12 肌スコア72 肌年齢42 シミ-5 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 下顔ハリ48 上顔ハリ49",
    "肌スコア73 2031/11/13 肌年齢43 シミ41 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 下顔ハリ48 上顔ハリ49",
    "11/14 肌スコア74 肌年齢44 シミ41 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 下顔ハリ48 上顔ハリ49",
    "2031/11/01 肌スコア75 肌年齢45 シミ41 シワ42 キメ43 水分44 くすみ45 毛穴46 弾力47 下顔ハリ48 上顔ハリ49 メモ 架空メモ15",
  ];
  const a = skin(A.join("\n"));
  assert.equal(a.ok, true);
  assert.equal(a.rows.length, 15);
  deq(a.rows.map((x) => x.values.total), ["61", "62", "63", "64", "65", "66", "67", "68", "69", "70", "", "72", "73", "74", "75"]);
  deq(a.rows.map((x) => x.memo), ["架空メモ1", "", "", "", "架空メモ5", "架空メモ6", "架空メモ7", "", "", "", "", "", "", "", "架空メモ15"]);
  deq(a.rows.map((x) => x.issues.map((i) => `${i.kind}:${i.key}`).join()), ["", "", "", "", "", "", "", "unknownText:null", "", "", "unread:total", "unread:shimi", "", "", ""]);
  deq(a.rows.map((x) => x.reasons.map((y) => y.code).join()), ["", "", "", "", "", "", "", "", "", "", "", "", "dateMid", "date", ""]);
  deq(a.rows.slice(1, 4).map((x) => `${x.values.hariShita}/${x.values.hariUe}`), ["48/49", "48/49", "48/49"]);
  assert.equal(a.rows[7].values.hariShita, "");
  assert.equal(a.rows[9].values.shimi, "");
  assert.equal(a.rows[9].values.shiwa, "");
  deq(a.rows[9].issues, []);
  assert.equal(a.rows[0].endLine, 3);

  const P = [
    "2031/11/01 2A 架空メモ1", "2031/11/02 3本", "2031年11月3日 １Ａ 架空メモ3", "2031/11/04 21:30 3A 架空メモ4", "2031/11/05(金) 20:00 1アンプル 架空メモ5", "2031/11/06 A2 架空メモ6",
    "2031/11/07 2 架空メモ7", "2031/11/08 2A 3A", "2031/11/09 2A 前回は3A", "2031/11/10 0A", "2031/11/11 100A", "2031/11/12 2.5A", "2031/11/13 10AM", "架空メモ 2031/11/14 2A",
    "11/15 2A", "2031/11/16 肌 2A 架空メモ", "2031/11/17 1A 架空メモ17", "2031/11/17 2A 架空メモ18", "2031/11/18 2a 架空メモ19",
  ];
  const p = pla(P.join("\n"));
  assert.equal(p.rows.length, 19);
  deq(p.rows.map((x) => x.problem === null), [true, true, true, true, true, false, false, false, true, false, false, false, false, false, false, false, true, true, true]);
  deq(p.rows.map((x) => x.time), ["", "", "", "21:30", "20:00"].concat(Array(14).fill("")).map((v) => (v === "" ? null : v)));
  assert.equal(p.rows[8].memo, "前回は3A");
  assert.equal(p.unreadableCount, 10);
});

// ============ 上限と分割（K1・§6） ============

const skinLines = (n, from = 0) => Array.from({ length: n }, (_, i) => lineA(dayN(from + i), (i % 50) + 1, `架空メモ${from + i}`));

test("上限の数え方：countChars は先頭の見出し行・空行を数えない。付けた見出しは件数・rowId・文字数に影響しない", () => {
  const body = skinLines(3).join("\n");
  assert.equal(PL.countChars("skin", body), body.length);
  assert.equal(PL.countChars("skin", `${HEADER}\n${body}`), body.length);
  assert.equal(PL.countChars("skin", `\n${HEADER}\n\n${HEADER}\n${body}`), body.length);
  assert.equal(PL.countChars("placenta", `${HEADER}\n${body}`), `${HEADER}\n${body}`.length, "Placenta は見出しを数えない扱いではない");
  // 本文の途中にある見出しは数える
  const mid = `${lineB("2031/11/01", 1)}\n${HEADER}\n${lineB("2031/11/02", 2)}`;
  assert.equal(PL.countChars("skin", mid), mid.length);
  const withH = PL.attachHeaders([HEADER], body);
  assert.equal(PL.countChars("skin", withH), body.length);
  const a = skin(body);
  const b = skin(withH);
  assert.equal(b.chars, a.chars);
  assert.equal(b.rows.length, a.rows.length);
  deq(b.rows.map((r) => r.rowId), a.rows.map((r) => r.rowId));
  deq(b.unread, []);
  assert.equal(PL.attachHeaders([], body), body);
  assert.equal(PL.attachHeaders(undefined, body), body);
  // 見出しを付けても、読んだ値は変わらない（本文の行番号だけが後ろへ動く）
  deq(b.rows.map((r) => r.values), a.rows.map((r) => r.values));
});

test("headerLines：全文の見出し行を、見つけた順に、同じものは1つにまとめる", () => {
  const t = `${HEADER}\n${lineB("2031/11/01", 1)}\n日付,肌年齢,肌スコア,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ\n${HEADER}\n${lineA("2031/11/02", 2)}`;
  deq(PL.headerLines(t), [HEADER, "日付,肌年齢,肌スコア,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ"]);
  deq(PL.headerLines(lineA("2031/11/01", 1)), []);
  deq(PL.headerLines(null), []);
});

test("分割：100件・101件、6万字・6万1字、50万字超、1件だけで6万字超。1件の切れ目で分かれ、何も捨てない", () => {
  // 件数
  const s100 = PL.split("skin", skinLines(100).join("\n"));
  assert.equal(s100.ok, true);
  assert.equal(s100.needsSplit, false);
  assert.equal(s100.chunks.length, 1);
  assert.equal(s100.whole.rows, 100);
  const text101 = skinLines(101).join("\n");
  const s101 = PL.split("skin", text101);
  assert.equal(s101.ok, true);
  assert.equal(s101.needsSplit, true);
  deq(s101.chunks.map((c) => c.rows), [100, 1]);
  deq(s101.chunks.map((c) => c.firstRow), [0, 100]);
  assert.equal(s101.whole.rows, 101);
  // 分けた各区切りは、読み直すと件数・文字数が合い、行の日付が全文と同じ順になる
  const whole = skin(text101).rows.map((r) => r.date);
  const got = s101.chunks.flatMap((c) => skin(c.text).rows.map((r) => r.date));
  deq(got, whole);
  deq(s101.chunks.map((c) => skin(c.text).rows[0].rowId), [0, 0], "rowId は区切りごとに文章の中の順番");
  // どの行も、全文のどれかの区切りにだけ入る
  assert.equal(s101.chunks.reduce((n, c) => n + c.rows, 0), 101);
  // 文字数：メモの長さで調整して、ちょうど 60000 字と 60001 字
  const sized = (target) => {
    // 100件未満の件数で、最後の行のメモで長さを合わせる
    const rows = skinLines(50);
    let t = rows.join("\n");
    const pad = target - t.length;
    rows[49] = rows[49] + "あ".repeat(pad);
    t = rows.join("\n");
    assert.equal(t.length, target);
    return t;
  };
  // メモの最大は plan 側（500字）で検査する。解析・分割は長さだけを数える
  const filler = (target) => {
    const rows = skinLines(60);
    const each = Math.floor((target - rows.join("\n").length) / 60);
    const out = rows.map((r) => r + "あ".repeat(each));
    let t = out.join("\n");
    out[59] += "あ".repeat(target - t.length);
    t = out.join("\n");
    assert.equal(t.length, target);
    return t;
  };
  assert.equal(PL.split("skin", filler(60000)).needsSplit, false);
  assert.equal(PL.split("skin", filler(60000)).whole.chars, 60000);
  const over = PL.split("skin", filler(60001));
  assert.equal(over.ok, true);
  assert.equal(over.needsSplit, true);
  assert.ok(over.chunks.length >= 2);
  for (const c of over.chunks) {
    assert.ok(c.chars <= 60000, `${c.chars}`);
    assert.equal(PL.countChars("skin", c.text), c.chars);
    assert.equal(skin(c.text).chars, c.chars);
  }
  assert.equal(over.chunks.reduce((n, c) => n + c.rows, 0), 60);
  void sized;
  // 50万字を超える文章は読まない（分割もしない）
  const huge = PL.split("skin", "x".repeat(500001));
  assert.equal(huge.ok, false);
  assert.equal(huge.code, "TOO_LONG");
  assert.equal(PL.split("skin", "x".repeat(500000) + "\n").ok, false, "50万字ちょうどは読む（日付が無いので別の理由で断る）");
  assert.equal(PL.split("skin", "x".repeat(500000)).code, "NO_ROWS");
  // 1件だけで6万字を超える：分けられないので、文章を直してもらう
  const big = PL.split("skin", `${lineA("2031/11/01", 1)} ${"あ".repeat(60001)}\n${lineA("2031/11/02", 2)}`);
  assert.equal(big.ok, false);
  assert.equal(big.code, "ROW_TOO_LONG");
  assert.match(big.message, /1件目だけで60000字を超えています/);
  // 旧 CSV・タブは、分ける前に全体を断る
  assert.equal(PL.split("skin", "日付,季節,肌スコア,肌年齢,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ,フェーズ,手動上書き,周期Day,平均周期,実績周期長,黄体期長,メモ\n2031-06-05,summer,1,31,11,21,31,41,51,61,71,81,91,follicular,0,,,,,x").code, "OLD_CSV");
  assert.equal(PL.split("bad", "x").ok, false);
});

test("分割：全文の検査（N1）：件数・読めない行・見出しの順を、分ける前に出す", () => {
  const t = [...skinLines(124), "61,31,41,42,43,44,45,46,47,48,49,x", "2031/2/30 肌スコア1"].join("\n");
  const s = PL.split("skin", t);
  assert.equal(s.ok, true);
  assert.equal(s.whole.rows, 126);
  assert.equal(s.whole.unreadable, 2);
  assert.equal(s.whole.headerOrderBad, false);
  assert.equal(s.whole.hasHeader, false);
  assert.equal(s.whole.headerCount, 0);
  assert.equal(s.needsSplit, true);
  deq(s.chunks.map((c) => c.rows), [100, 26]);
  // Placenta
  const pt = Array.from({ length: 124 }, (_, i) => `${dayN(i)} 2A 架空メモ${i}`).concat(["2031/11/01 0A", "x"]);
  const ps = PL.split("placenta", pt.join("\n"));
  assert.equal(ps.ok, true);
  assert.equal(ps.whole.rows, 126);
  assert.equal(ps.whole.unreadable, 2);
  deq(ps.chunks.map((c) => c.rows), [100, 26]);
  deq(ps.headers, []);
  deq(ps.chunks.flatMap((c) => pla(c.text).rows.map((r) => r.ampoules)), pla(pt.join("\n")).rows.map((r) => r.ampoules));
  for (const c of ps.chunks) assert.equal(c.text, c.body, "Placenta は見出しを付けない");
});

test("分割：順の違う見出し（N1・P1）：見出しが100件目より後ろにあっても、分けたすべての区切りで形B を止める。形A は進める", () => {
  const BAD = "日付,肌年齢,肌スコア,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ,メモ";
  const rows = [];
  for (let i = 0; i < 100; i++) rows.push(lineB(dayN(i), (i % 40) + 1));
  rows.push(lineA(dayN(100), 5)); // 形A
  rows.push(BAD); // 100件目より後ろ
  for (let i = 101; i < 150; i++) rows.push(lineB(dayN(i), (i % 40) + 1));
  rows.push(lineA(dayN(150), 7));
  rows.push(lineA(dayN(151), 8));
  const text = rows.join("\n");
  const whole = skin(text);
  assert.equal(whole.headerOrderBad, true);
  const s = PL.split("skin", text);
  assert.equal(s.ok, true);
  assert.equal(s.needsSplit, true);
  assert.equal(s.whole.headerOrderBad, true);
  deq(s.headers, [BAD]);
  assert.ok(s.chunks.length >= 2);
  for (const c of s.chunks) {
    const r = skin(c.text);
    assert.equal(r.headerOrderBad, true, "どの区切りでも見出しの順の検査が働く");
    assert.ok(c.text.startsWith(BAD + "\n"));
    assert.equal(c.chars, c.body.length, "付けた見出しは文字数に数えない");
  }
  // 形A の行は読める（commit の突き合わせでも、形A は進められる）：形A が入っている区切りで確かめる
  assert.ok(s.chunks.some((c) => skin(c.text).rows.some((x) => x.form === "A")));
  assert.equal(s.chunks.reduce((n, c) => n + c.rows, 0), whole.rows.length);
  // 残りをコピー：見出しを付け、貼り直すと形B が止まる（3つ以上に分けても範囲は残り全部）
  const rem = PL.remaining(s, 1);
  assert.equal(rem.rows, whole.rows.length - s.chunks[0].rows);
  assert.ok(rem.text.startsWith(BAD + "\n"));
  assert.equal(skin(rem.text).headerOrderBad, true);
  assert.equal(skin(rem.text).rows.length, rem.rows);
  assert.equal(PL.remaining(s, 0).rows, whole.rows.length);
  // 正しい順の見出しなら、貼り直しも並びの確認の対象として進める
  const good = PL.split("skin", [HEADER, ...skinLines(0), ...Array.from({ length: 130 }, (_, i) => lineB(dayN(i), (i % 40) + 1))].join("\n"));
  assert.equal(good.ok, true);
  assert.equal(good.whole.headerOrderBad, false);
  assert.equal(good.whole.hasHeader, true);
  deq(good.chunks.map((c) => c.rows), [100, 30]);
  for (const c of good.chunks) {
    const r = skin(c.text);
    assert.equal(r.headerOrderBad, false);
    assert.equal(r.hasHeader, true);
    assert.ok(r.columnCheckRow);
  }
  assert.equal(skin(PL.remaining(good, 1).text).hasHeader, true);
});

test("分割：先頭に見出しがある文章は、その見出しを重ねて付けない。見出しが3つ以上の区切りにも付く。先頭の読まなかった文字は最初の区切りに残る", () => {
  const text = [HEADER, "測定結果の前書き", ...Array.from({ length: 250 }, (_, i) => lineB(dayN(i), (i % 40) + 1))].join("\n");
  const s = PL.split("skin", text);
  assert.equal(s.ok, true);
  deq(s.chunks.map((c) => c.rows), [100, 100, 50]);
  deq(s.headers, [HEADER]);
  assert.equal(s.chunks[0].text.split(HEADER).length - 1, 1, "見出しは1つ");
  assert.ok(s.chunks[0].body.startsWith("測定結果の前書き"));
  deq(skin(s.chunks[0].text).unread, [{ line: 2, text: "測定結果の前書き" }]);
  deq(skin(s.chunks[1].text).unread, []);
  for (const c of s.chunks) assert.ok(c.text.startsWith(HEADER + "\n"));
  const rem = PL.remaining(s, 1);
  assert.equal(rem.rows, 150);
  assert.equal(rem.chunks, 2);
  assert.equal(skin(rem.text).rows.length, 150);
  // 分けていない貼り付けは、元の文章のまま（見出しを付け足さない）
  const small = PL.split("skin", `${HEADER}\n${lineB("2031/11/01", 1)}`);
  assert.equal(small.needsSplit, false);
  assert.equal(small.chunks[0].text, `${HEADER}\n${lineB("2031/11/01", 1)}`);
  assert.equal(PL.remaining(small, 0).text, small.chunks[0].text);
  assert.equal(PL.remaining(small, 1).rows, 0);
  assert.equal(PL.remaining(null, 0).text, "");
});

test("分割：続きの行・読まなかった行は前の行に付き、区切りの先頭は必ず1件の始まり。形A の複数行の件が区切りをまたがない", () => {
  const rows = [];
  for (let i = 0; i < 101; i++) rows.push(`${dayN(i)} 肌スコア${(i % 50) + 1} 肌年齢31`, "シミ41 シワ42", `メモ 架空メモ${i}`, "続きの文字");
  const s = PL.split("skin", rows.join("\n"));
  assert.equal(s.ok, true);
  deq(s.chunks.map((c) => c.rows), [100, 1]);
  const last = skin(s.chunks[1].text);
  assert.equal(last.rows.length, 1);
  assert.equal(last.rows[0].memo, "架空メモ100");
  assert.equal(last.rows[0].values.shimi, "41");
  deq(last.rows[0].unreadText, ["続きの文字"]);
  const first = skin(s.chunks[0].text);
  assert.equal(first.rows.length, 100);
  deq(first.rows[99].unreadText, ["続きの文字"]);
});

test("priorDates の引き継ぎ（L4・P2）：編集後の日付・追加しなかった行も含む・実在する日付だけ・重複なし・順に並べる", () => {
  deq(PL.carryPriorDates([], [{ date: "2031-10-02" }, { date: "2031-10-01" }, { date: "" }, { date: "2031/10/03" }, { date: "2031-02-30" }, null]), ["2031-10-01", "2031-10-02"]);
  deq(PL.carryPriorDates(["2031-09-01", "x", "2031-10-01"], [{ date: "2031-10-01" }, { date: "2031-09-15" }]), ["2031-09-01", "2031-09-15", "2031-10-01"]);
  deq(PL.carryPriorDates(undefined, undefined), []);
  deq(PL.carryPriorDates("x", [{ date: "2031-10-01" }]), ["2031-10-01"]);
});

test("追加も置き換えも無い区切り（§6 の4）：全行 skip のときだけ先へ進める。件数は理由別。置き換えを選んだ行があれば進めない", () => {
  const t = setupPaste({ stub: false, mutate: (s) => (s.skinEntries = []) });
  const rows = [
    { rowId: 0, action: "skip" },
    { rowId: 1, action: "skip" },
    { rowId: 2, action: "skip" },
  ];
  const cls = [{ status: "registered" }, { status: "registered" }, { status: "blocked" }];
  const a = t.PL.advanceInfo(rows, cls);
  assert.equal(a.canAdvance, true);
  assert.equal(a.rows, 3);
  deq(a.byReason, { registered: 2, blocked: 1 });
  deq(a.tally, { rows: 3, registered: { added: 0, replaced: 0 }, notAdded: { total: 3, byReason: { registered: 2, blocked: 1 } }, notRegistered: 0 });
  assert.equal(t.PL.advanceInfo([...rows.slice(0, 2), { rowId: 2, action: "addNew" }], cls).canAdvance, false);
  assert.equal(t.PL.advanceInfo([...rows.slice(0, 2), { rowId: 2, action: "replace" }], cls).canAdvance, false, "置き換えを選んだ行があれば進めない");
  assert.equal(t.PL.advanceInfo([], []).canAdvance, false);
  assert.equal(t.PL.advanceInfo(null, null).canAdvance, false);
});

test("件数の言い切り（§5-6）：全体 ＝ 登録した ＋ 追加しなかった ＋ まだ登録していない。合わなければ balanced が false", () => {
  const t1 = { rows: 100, registered: { added: 90, replaced: 2 }, notAdded: { total: 8, byReason: { registered: 5, blocked: 3 } }, notRegistered: 0 };
  const t2 = { rows: 24, registered: { added: 20, replaced: 0 }, notAdded: { total: 4, byReason: { registered: 1, sameDay: 3 } }, notRegistered: 0 };
  const done = PL.combineTallies(124, [t1, t2], 0);
  assert.equal(done.balanced, true);
  deq(done.registered, { added: 110, replaced: 2 });
  deq(done.notAdded, { total: 12, byReason: { registered: 6, blocked: 3, sameDay: 3 } });
  const mid = PL.combineTallies(124, [t1], 24);
  assert.equal(mid.balanced, true);
  assert.equal(mid.notRegistered, 24);
  assert.equal(PL.combineTallies(124, [t1], 23).balanced, false, "まだ登録していない件数が合わない");
  assert.equal(PL.combineTallies(125, [t1, t2], 0).balanced, false);
  assert.equal(PL.combineTallies(124, [{ ...t1, rows: 99 }, t2], 0).balanced, false, "区切りの行数と合計が合わない");
  assert.equal(PL.combineTallies(124, [{ rows: 1 }], 0).balanced, false);
  assert.equal(PL.combineTallies(124, [], 124).balanced, true);
  assert.equal(PL.combineTallies(124, [], "x").balanced, false);
});

// ============ 解析 → 案 → commit（本物の解析を使う） ============

const SAMPLE_NOW = NOW; // 2031-11-16 12:00

// 解析した行から、画面が作る案の行を作る（選択だけを決める）
function planRows(parsed, pick = () => ({})) {
  return parsed.rows.map((r) => ({
    rowId: r.rowId,
    form: r.form,
    cells: r.cells,
    date: r.date,
    values: { ...r.values },
    memo: r.memo,
    issues: r.issues.map(({ kind, key, raw }) => ({ kind, key, raw, resolution: null })),
    editedKeys: [],
    action: r.reasons.length ? "skip" : "addNew",
    ...pick(r),
  }));
}
function skinPlanOf(t, text, o = {}) {
  const parsed = PL_(t).parseSkin(text);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const rows = planRows(clone(parsed), o.pick);
  const r = t.PL.makeSkinPlan(t.s, { text, rows, columnCheck: o.columnCheck === undefined ? parsed.columnCheckRow : o.columnCheck, priorDates: o.priorDates }, SAMPLE_NOW, [t.raw]);
  assert.equal(r.ok, true, JSON.stringify(r));
  return { plan: r.plan, classes: r.classes, parsed };
}
const PL_ = (t) => t.PL;

test("解析 → 案 → commit（肌・形A）：本物の解析で読んだ文章が、確認画面の内容と一致して保存される。もう一度貼ると登録済み", () => {
  const t = setupPaste({ stub: false });
  const text = [lineA("2031/10/01", 1, "架空メモ1"), lineA("2031/10/08", 2), "2031/10/15 肌スコア63 肌年齢33 シミ41 水分-", "メモ 架空メモ3"].join("\n");
  const { plan, classes } = skinPlanOf(t, text);
  deq(classes.map((c) => c.status), ["new", "new", "new"]);
  const r = t.env.IL.commit(t.s, plan);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(t.env.ls.stateSets, 1);
  assert.equal(r.added, 3);
  const saved = H.stored(t.env).skinEntries.slice(2);
  deq(saved.map((e) => e.date), ["2031-10-01", "2031-10-08", "2031-10-15"]);
  assert.equal(saved[0].total, 11);
  assert.equal(saved[0].hariUe, 21);
  assert.equal(saved[0].memo, "架空メモ1");
  assert.equal(saved[2].suibun, null, "なし は空（0 にしない）");
  assert.equal(saved[2].memo, "架空メモ3");
  assert.ok(saved.every((e) => e.source === "import" && e.externalKey.startsWith("skinlog:skin:p:")));
  // 同じ文章をもう一度貼ると、すべて登録済み
  const again = H.setupPaste;
  void again;
  t.s.skinEntries = H.stored(t.env).skinEntries;
  const raw2 = t.env.ls.map.get(t.env.STORAGE_KEY);
  const t2raw = t.raw;
  t.raw = raw2;
  const second = skinPlanOf(t, text);
  deq(second.classes.map((c) => c.status), ["registered", "registered", "registered"]);
  void t2raw;
});

test("解析 → 案 → commit（肌・形B）：並びの確認が要る。確認の無い案・見出しの順が違う案・別の行を確認した案・列を偽った案は断られる", () => {
  const t = setupPaste({ stub: false });
  const text = [HEADER, lineB("2031/10/01", 1, "架空メモ1"), lineB("2031/10/08", 2)].join("\n");
  const ok = skinPlanOf(t, text);
  assert.equal(ok.parsed.columnCheckRow.rowId, 0);
  const noCheck = t.PL.makeSkinPlan(t.s, { text, rows: planRows(clone(ok.parsed)), columnCheck: null, priorDates: [] }, SAMPLE_NOW, [t.raw]);
  assert.equal(noCheck.ok, true);
  const refused = t.env.IL.commit(t.s, noCheck.plan);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "PLAN_INVALID");
  assert.equal(t.env.ls.stateSets, 0);
  // 形B を形A と偽る
  const fake = skinPlanOf(t, text, { pick: (r) => ({ form: "A", cells: null }), columnCheck: null });
  assert.equal(t.env.IL.commit(t.s, fake.plan).code, "PLAN_INVALID");
  // 並びの確認は、元の11個の文字に結びつく：文章を貼り直して値が変わった（別の文章の確認を持ち越した）案は断られる
  const stale = skinPlanOf(t, text, { columnCheck: { rowId: 0, cells: num(9).map(String) } });
  assert.equal(t.env.IL.commit(t.s, stale.plan).code, "PLAN_INVALID");
  // 解析は同じ文章に同じ結果を返す（今の時刻を使わない）
  deq(skin(text), skin(text));
  // 別の行を確認した（先頭の1件ではない）
  const other = skinPlanOf(t, text, { columnCheck: { rowId: 1, cells: ok.parsed.rows[1].cells } });
  assert.equal(t.env.IL.commit(t.s, other.plan).code, "PLAN_INVALID");
  assert.equal(t.env.ls.stateSets, 0);
  // 通る案
  const good = t.env.IL.commit(t.s, ok.plan);
  assert.equal(good.ok, true, JSON.stringify(good));
  const saved = H.stored(t.env).skinEntries.slice(2);
  deq(saved.map((e) => e.date), ["2031-10-01", "2031-10-08"]);
  // 11項目の並びが SKIN_FIELDS と同じ
  deq(FIELDS.map((k) => saved[0][k]), num(1));
  assert.equal(saved[0].memo, "架空メモ1");
  // 順の違う見出しがあると、形B の行は commit も断る
  const t2 = setupPaste({ stub: false });
  const bad = [`日付,肌年齢,肌スコア,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ,メモ`, lineB("2031/10/01", 1)].join("\n");
  const badPlan = skinPlanOf(t2, bad);
  const rb = t2.env.IL.commit(t2.s, badPlan.plan);
  assert.equal(rb.code, "PLAN_INVALID");
  assert.match(rb.message, /見出しの順が違う/);
  assert.equal(t2.env.ls.stateSets, 0);
  // その行を「追加しない」にすれば（形B が1件も残らない）形A の行は進められる
  const mixed = [bad, lineA("2031/10/08", 2)].join("\n");
  const mp = skinPlanOf(t2, mixed, { pick: (r) => (r.form === "B" ? { action: "skip" } : {}), columnCheck: null });
  assert.equal(t2.env.IL.commit(t2.s, mp.plan).ok, true);
});

test("解析 → 案 → commit：読めなかった項目・列の足りない行・日付の列が無い行・年なしの日付は、直す・認めるまで追加できない。黙って空にする案は断られる", () => {
  const t = setupPaste({ stub: false });
  const text = [lineB("2031/10/01", 1), "2031/10/02,1,2,3", "61,31,41,42,43,44,45,46,47,48,49,x", "10/03 肌スコア5", "2031/10/04 肌スコア66 シミ4a"].join("\n");
  const { plan, classes, parsed } = skinPlanOf(t, text, { pick: (r) => ({ action: "skip" }) });
  deq(classes.map((c) => c.status), ["new", "blocked", "blocked", "blocked", "new"]);
  deq(classes.map((c) => c.allowed.join("+")), ["addNew+skip", "skip", "skip", "skip", "addNew+skip"]);
  // 未解決の issues がある行を追加にすると断られる
  const withIssue = skinPlanOf(t, text, { pick: (r) => (r.rowId === 4 ? { action: "addNew" } : { action: "skip" }) });
  assert.equal(t.env.IL.commit(t.s, withIssue.plan).code, "PLAN_INVALID");
  // issues を空にして「読めなかった」ことを隠した案は、文章の読み直しと合わず断られる
  const hidden = skinPlanOf(t, text, { pick: (r) => (r.rowId === 4 ? { action: "addNew", issues: [] } : { action: "skip" }) });
  assert.equal(t.env.IL.commit(t.s, hidden.plan).code, "PLAN_INVALID");
  // 項目ごとに認めた（empty）案は通る。シミは空のまま保存（0 にならない）
  const accepted = skinPlanOf(t, text, { pick: (r) => (r.rowId === 4 ? { action: "addNew", issues: r.issues.map(({ kind, key, raw }) => ({ kind, key, raw, resolution: "empty" })) } : { action: "skip" }) });
  const res = t.env.IL.commit(t.s, accepted.plan);
  assert.equal(res.ok, true, JSON.stringify(res));
  const e = H.stored(t.env).skinEntries.slice(2);
  assert.equal(e.length, 1);
  assert.equal(e[0].date, "2031-10-04");
  assert.equal(e[0].shimi, null);
  assert.equal(e[0].total, 66);
  void plan;
  void parsed;
});

test("解析 → 案 → commit：値を本人が直すと editedKeys に入れる必要がある（入れない案は断られる）。直した値は保存される", () => {
  const t = setupPaste({ stub: false });
  const text = lineA("2031/10/01", 1, "架空メモ1");
  const a = skinPlanOf(t, text, { pick: (r) => ({ values: { ...r.values, total: "50" } }) });
  assert.equal(t.env.IL.commit(t.s, a.plan).code, "PLAN_INVALID", "editedKeys が無い");
  const b = skinPlanOf(t, text, { pick: (r) => ({ values: { ...r.values, total: "50" }, editedKeys: ["total"] }) });
  const rb = t.env.IL.commit(t.s, b.plan);
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal(H.stored(t.env).skinEntries[2].total, 50);
});

test("解析 → 案 → commit（Placenta）：時刻つき・なしが保存される。読めない行は追加できない。薬剤名は1つ。もう一度貼ると登録済み", () => {
  const t = setupPaste({ stub: false });
  const text = ["2031/10/01 2A 架空メモ1", "2031/10/02 21:30 3A", "2031/10/03(金) 9:05 1本 架空メモ3", "2031/10/04 0A", "2031/10/05 25:00 2A", "2031/10/06 2A 3A"].join("\n");
  const parsed = clone(t.PL.parsePlacenta(text));
  assert.equal(parsed.ok, true);
  const rows = parsed.rows.map((r) => ({ rowId: r.rowId, date: r.date, time: r.time, ampoules: r.ampoules, memo: r.memo, problem: r.problem, editedKeys: [], action: r.problem === null ? "addNew" : "skip" }));
  const made = t.PL.makePlacentaPlan(t.s, { productName: "架空剤", text, rows, priorDates: [] }, SAMPLE_NOW, [t.raw]);
  assert.equal(made.ok, true, JSON.stringify(made));
  deq(made.classes.map((c) => c.status), ["new", "new", "new", "unreadable", "unreadable", "unreadable"]);
  const res = t.env.IL.commit(t.s, made.plan);
  assert.equal(res.ok, true, JSON.stringify(res));
  const list = H.stored(t.env).placentaEntries;
  deq(list.map((e) => [e.date, e.time, e.ampoules, e.memo, e.productName]), [["2031-10-01", null, 2, "架空メモ1", "架空剤"], ["2031-10-02", "21:30", 3, "", "架空剤"], ["2031-10-03", "09:05", 1, "架空メモ3", "架空剤"]]);
  assert.equal(res.tally.rows, 6);
  assert.equal(res.tally.notAdded.byReason.unreadable, 3);
  // 時刻を偽る・読めない行を読めたことにする案は断られる
  const t2 = setupPaste({ stub: false });
  const bad = rows.map((r) => (r.rowId === 1 ? { ...r, time: null } : r.rowId === 4 ? { ...r, problem: null, time: "00:00", action: "addNew" } : r));
  const m2 = t2.PL.makePlacentaPlan(t2.s, { productName: "架空剤", text, rows: bad, priorDates: [] }, SAMPLE_NOW, [t2.raw]);
  assert.equal(m2.ok, true);
  assert.equal(t2.env.IL.commit(t2.s, m2.plan).code, "PLAN_INVALID");
  assert.equal(t2.env.ls.stateSets, 0);
});

test("分けて登録：前半は commit・後半は priorDates を引き継いで commit。前半で「追加しない」にした日と同じ日は、後半で「貼り付けの中に同じ日がある」", () => {
  const t = setupPaste({ stub: false, mutate: (s) => (s.skinEntries = []) });
  // 2031-01-01 から101日（すべて 2031-11-16 以前）。101件目（最後）の日付は、1件目と同じ日にしておく
  const lines = skinLines(100);
  lines.push(lineA(dayN(0), 9, "架空メモ同じ日"));
  const sp = PL.split("skin", lines.join("\n"));
  assert.equal(sp.ok, true);
  deq(sp.chunks.map((c) => c.rows), [100, 1]);
  // 前半：先頭の1件を「追加しない」にして、残り99件を登録
  const first = skinPlanOf(t, sp.chunks[0].text, { pick: (r) => (r.rowId === 0 ? { action: "skip" } : {}) });
  assert.equal(first.plan.rows.length, 100);
  const r1 = t.env.IL.commit(t.s, first.plan);
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(r1.added, 99);
  assert.equal(r1.tally.rows, 100);
  assert.equal(t.env.ls.stateSets, 1);
  // 引き継ぐ日付：追加しなかった行も含む
  const prior = t.PL.carryPriorDates([], first.plan.rows);
  assert.equal(prior.length, 100);
  assert.ok(prior.includes("2031-01-01"));
  // 後半：1件目と同じ日。保存データには無い（追加しなかった）ので、priorDates 無しでは「新規」に見える
  t.s.skinEntries = H.stored(t.env).skinEntries;
  t.raw = t.env.ls.map.get(t.env.STORAGE_KEY);
  const noPrior = skinPlanOf(t, sp.chunks[1].text);
  deq(noPrior.classes.map((c) => c.status), ["new"]);
  const withPrior = skinPlanOf(t, sp.chunks[1].text, { priorDates: prior, pick: () => ({ action: "skip" }) });
  deq(withPrior.classes.map((c) => c.status), ["inPaste"]);
  assert.equal(withPrior.classes[0].priorDate, "2031-01-01");
  deq(withPrior.classes[0].allowed, ["addAnother", "skip"]);
  // 追加も置き換えも無い区切りは、commit を呼ばずに先へ進める。件数は合う
  const adv = t.PL.advanceInfo(withPrior.plan.rows, withPrior.classes);
  assert.equal(adv.canAdvance, true);
  const total = t.PL.combineTallies(101, [r1.tally, adv.tally], 0);
  assert.equal(total.balanced, true);
  deq(total.registered, { added: 99, replaced: 0 });
  assert.equal(total.notAdded.total, 2);
  // commit に priorDates 付きの案を渡す場合も通る（本人が別に追加を選んだとき）
  const another = skinPlanOf(t, sp.chunks[1].text, { priorDates: prior, pick: () => ({ action: "addAnother" }) });
  const r2 = t.env.IL.commit(t.s, another.plan);
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(r2.added, 1);
  assert.equal(t.env.ls.stateSets, 2, "区切りごとに1回だけ書く");
});

test("分けて登録した結果は、同じ内容を100件ずつ手で分けて登録した結果と同じ（見出しつきでも）", () => {
  const lines = Array.from({ length: 150 }, (_, i) => lineB(dayN(i), (i % 40) + 1, `架空メモ${i}`));
  const text = [HEADER, ...lines].join("\n");
  const run = (chunkTexts) => {
    const t = setupPaste({ stub: false, mutate: (s) => (s.skinEntries = []) });
    let prior = [];
    for (const ct of chunkTexts) {
      const { plan } = skinPlanOf(t, ct, { priorDates: prior });
      const r = t.env.IL.commit(t.s, plan);
      assert.equal(r.ok, true, JSON.stringify(r));
      prior = t.PL.carryPriorDates(prior, plan.rows);
      t.s.skinEntries = H.stored(t.env).skinEntries;
      t.raw = t.env.ls.map.get(t.env.STORAGE_KEY);
    }
    return H.stored(t.env).skinEntries.map(({ id, createdAt, updatedAt, externalKey, ...rest }) => ({ ...rest, key: externalKey.replace(/:\d+$/, "") }));
  };
  const sp = PL.split("skin", text);
  assert.equal(sp.ok, true);
  deq(sp.chunks.map((c) => c.rows), [100, 50]);
  const viaSplit = run(sp.chunks.map((c) => c.text));
  // 手で分けた場合（見出しを自分で付ける）
  const viaHand = run([[HEADER, ...lines.slice(0, 100)].join("\n"), [HEADER, ...lines.slice(100)].join("\n")]);
  deq(viaSplit, viaHand);
  assert.equal(viaSplit.length, 150);
  assert.equal(viaSplit[0].memo, "架空メモ0");
});

test("commit は文章の読み直しを使う：区切りの text から見出しを外した案は、順の違う見出しの検査が働かず通ってしまうので、分割の text（見出しつき）を渡すことが要る", () => {
  // 後半だけを渡された commit でも、見出しが付いていれば全文と同じ結果になる
  const BAD = "日付,肌年齢,肌スコア,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ,メモ";
  const rows = [BAD, ...Array.from({ length: 130 }, (_, i) => lineB(dayN(i), (i % 40) + 1))];
  const sp = PL.split("skin", rows.join("\n"));
  assert.equal(sp.ok, true);
  assert.equal(sp.chunks.length, 2);
  const t = setupPaste({ stub: false, mutate: (s) => (s.skinEntries = []) });
  const second = skinPlanOf(t, sp.chunks[1].text);
  const refused = t.env.IL.commit(t.s, second.plan);
  assert.equal(refused.code, "PLAN_INVALID");
  assert.match(refused.message, /見出しの順が違う/);
  // 見出しを外した後半は、見出しの検査が働かない（だから、画面は必ず split の text を使う）
  const stripped = skinPlanOf(t, sp.chunks[1].body);
  assert.equal(skin(sp.chunks[1].body).headerOrderBad, false);
  void stripped;
});
