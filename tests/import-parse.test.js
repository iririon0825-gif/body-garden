// v36.5 過去データの移行: CSV の解析・区分・案（月経の planPast）。すべて架空のデータ。設計 §3・§9。

const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("./import-helpers");
const { loadImportEnv, NOW, skinRow, csv, SKIN_HEADER, CYCLE_HEADER, cyc, skinRec, baseState, clone } = H;

// vm の中で作った配列・オブジェクトは、プロトタイプが違うので、JSON を通して比べる
const deq = (a, b) => assert.deepEqual(clone(a), b);
const env = loadImportEnv();
const IL = env.IL;
const CL = env.CL;

const parseSkin = (rows, o) => IL.parseSkinCsv(csv(SKIN_HEADER, rows, o), NOW);
// 1行だけの肌 CSV を読み、その行の結果（row または問題）を返す
const one = (date, n, o) => {
  const r = parseSkin([skinRow(date, n, o)]);
  assert.equal(r.ok, true);
  return r.rows.length ? { row: r.rows[0] } : { problem: r.invalid[0].problem };
};
const parseCycle = (rows, o) => IL.parseCycleCsv(csv(CYCLE_HEADER, rows, o), NOW);

// ---------- CSV 共通 ----------

test("見出し3〜13は SKIN_FIELDS の順で、旧ツールの20列と一字一句同じ", () => {
  assert.equal(IL.skinHeader().join(","), SKIN_HEADER);
  assert.equal(IL.skinHeader().length, 20);
  assert.equal(IL.skinHeader().slice(2, 13).join(","), env.get("SKIN_FIELDS").map((f) => f.csv).join(","));
});

test("行番号: 見出しが1行目、途中の空行は数えない、引用符の中の改行は行を増やさない", () => {
  const rows = [skinRow("2031-06-05", 1, { memo: "架空\nメモ" }), "", skinRow("2031-06-06", 2)];
  const text = SKIN_HEADER + "\r\n" + rows.join("\r\n") + "\r\n";
  const r = IL.parseSkinCsv(text, NOW);
  assert.equal(r.ok, true);
  deq(r.rows.map((x) => x.line), [2, 3]);
  assert.equal(r.rows[0].memo, "架空\nメモ");
});

test("BOM の有無・CRLF/LF/混在・最後の改行の有無・CR だけの改行で、同じ行が読める", () => {
  const rows = [skinRow("2031-06-05", 1), skinRow("2031-06-06", 2)];
  const variants = [
    csv(SKIN_HEADER, rows),
    csv(SKIN_HEADER, rows, { bom: true }),
    csv(SKIN_HEADER, rows, { eol: "\n" }),
    csv(SKIN_HEADER, rows, { eol: "\r", trailing: false }),
    csv(SKIN_HEADER, rows, { trailing: false }),
    SKIN_HEADER + "\r\n" + rows[0] + "\n" + rows[1] + "\r\n",
  ];
  const keys = variants.map((v) => {
    const r = IL.parseSkinCsv(v, NOW);
    assert.equal(r.ok, true);
    return r.rows.map((x) => x.externalKey).join("|");
  });
  assert.equal(new Set(keys).size, 1);
});

test("引用符の中の , と \"\" と改行が読める。閉じていない引用符は全体を断る", () => {
  const r = parseSkin([skinRow("2031-06-05", 1, { memo: 'a,b "c"\nd' })]);
  assert.equal(r.rows[0].memo, 'a,b "c"\nd');
  const bad = IL.parseSkinCsv(SKIN_HEADER + '\r\n2031-06-05,summer,1,31,11,21,31,41,51,61,71,81,91,follicular,0,,,,,"開いたまま\r\n', NOW);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "BAD_QUOTE");
});

test("Shift_JIS は UTF-8 として読めず断る。UTF-8 は読める", () => {
  const sjis = Uint8Array.from([0x93, 0xfa, 0x95, 0x74, 0x2c, 0x8b, 0x4e]);
  const r = IL.decodeUtf8(sjis.buffer);
  assert.equal(r.ok, false);
  assert.equal(r.code, "NOT_UTF8");
  assert.equal(IL.decodeUtf8(Buffer.from("日付,季節", "utf8")).text, "日付,季節");
});

test("列の入れ替え・不足・別の CSV・見出しだけ・空は、そのファイル全体を断る", () => {
  const cols = SKIN_HEADER.split(",");
  const swapped = [cols[1], cols[0], ...cols.slice(2)].join(",");
  assert.equal(IL.parseSkinCsv(swapped + "\r\n" + skinRow("2031-06-05", 1) + "\r\n", NOW).code, "BAD_HEADER");
  assert.equal(IL.parseSkinCsv(cols.slice(0, 19).join(",") + "\r\n", NOW).code, "BAD_HEADER");
  assert.equal(IL.parseSkinCsv(csv(CYCLE_HEADER, ["2031-05-02,2031-05-06,"]), NOW).code, "BAD_HEADER");
  assert.equal(IL.parseSkinCsv(SKIN_HEADER + "\r\n", NOW).code, "NO_ROWS");
  assert.equal(IL.parseSkinCsv("", NOW).code, "EMPTY");
  const short = skinRow("2031-06-05", 1).split(",").slice(0, 19).join(",");
  const r = IL.parseSkinCsv(csv(SKIN_HEADER, [skinRow("2031-06-04", 1), short]), NOW);
  assert.equal(r.ok, false);
  assert.equal(r.code, "COLUMN_COUNT");
  assert.match(r.message, /3行目/);
  assert.equal(IL.parseCycleCsv(csv(SKIN_HEADER, [skinRow("2031-06-05", 1)]), NOW).code, "BAD_HEADER");
});

test("大きさ（1MB）と行数（肌2,000・月経200）の上限。読む前に file.size で見る", async () => {
  const big = { size: IL.MAX_FILE_BYTES + 1, arrayBuffer: async () => assert.fail("読んではいけない") };
  assert.equal((await IL.readFile(big)).code, "TOO_LARGE");
  const ok = { size: 5, arrayBuffer: async () => Buffer.from("日付", "utf8") };
  assert.equal((await IL.readFile(ok)).text, "日付");
  const many = Array.from({ length: 2001 }, (_, i) => skinRow("2031-06-05", i));
  assert.equal(parseSkin(many).code, "TOO_MANY");
  assert.equal(parseSkin(many.slice(0, 2000)).ok, true);
  const cycles = Array.from({ length: 201 }, (_, i) => `2031-01-01,2031-01-02,`);
  assert.equal(parseCycle(cycles).code, "TOO_MANY");
});

// ---------- 肌の値 ----------

test("列17〜19（平均周期・実績周期長・黄体期長）が legacy の3つに入り、空欄は null（0 にしない）。真偽値は入れない", () => {
  const r = one("2031-06-05", 1, { avg: "28", len: "29", lut: "14", day: "", manual: "0" }).row;
  deq(r.legacy, { phase: "follicular", phaseOverride: 0, cycleDay: null, avgCycle: 28, cycleLength: 29, lutealLen: 14 });
  const blank = one("2031-06-05", 1).row;
  deq(blank.legacy, { phase: "follicular", phaseOverride: 0, cycleDay: null, avgCycle: null, cycleLength: null, lutealLen: null });
  const empty = one("2031-06-05", 1, { manual: "" }).row;
  assert.equal(empty.legacy.phaseOverride, null);
  for (const v of Object.values(r.legacy)) assert.notEqual(typeof v, "boolean");
});

test("取り込んだ肌の記録は、書き出し → 復元のあとも legacy の3つが残る", () => {
  const s = baseState(env, { skins: [], cycles: [] });
  const r = parseSkin([skinRow("2031-06-05", 1, { avg: "28", len: "29", lut: "14", manual: "1", day: "75", phase: "luteal-late" })]);
  const input = { skin: { rows: r.rows, invalid: [], picks: {} }, cycles: null };
  const pv = IL.preview(s, input, NOW);
  assert.equal(pv.canCommit, true);
  s.skinEntries = pv.records.map((x, i) => ({ id: i + 1, ...x }));
  const parsed = env.Backup.parse(env.Backup.serialize(s), null);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const e = parsed.state.skinEntries[0];
  deq(clone(e.legacy), { phase: "luteal-late", phaseOverride: 1, cycleDay: 75, avgCycle: 28, cycleLength: 29, lutealLen: 14 });
  assert.equal(e.override.cycleDay, null);
});

test("肌スコア 0／100 は通り 101 は断る。肌年齢 9 は断り 10／80 は通り 81 は断る。小数・空欄も扱える", () => {
  assert.equal(one("2031-06-05", 1, { total: "0" }).row.values.total, 0);
  assert.equal(one("2031-06-05", 1, { total: "100" }).row.values.total, 100);
  assert.match(one("2031-06-05", 1, { total: "101" }).problem, /肌スコア.*範囲外/);
  assert.match(one("2031-06-05", 1, { skinAge: "9" }).problem, /肌年齢.*範囲外/);
  assert.equal(one("2031-06-05", 1, { skinAge: "10" }).row.values.skinAge, 10);
  assert.equal(one("2031-06-05", 1, { skinAge: "80" }).row.values.skinAge, 80);
  assert.match(one("2031-06-05", 1, { skinAge: "81" }).problem, /範囲外/);
  assert.equal(one("2031-06-05", 1, { shimi: "70.5" }).row.values.shimi, 70.5);
  assert.equal(one("2031-06-05", 1, { shimi: "" }).row.values.shimi, null);
});

test("測定値が11項目すべて空・NaN・負の数・数字でない値は、その行だけ断る（NaN を空欄に置き換えない）", () => {
  const allEmpty = { total: "", skinAge: "", shimi: "", shiwa: "", kime: "", suibun: "", kusumi: "", keana: "", danryoku: "", hariShita: "", hariUe: "" };
  assert.match(one("2031-06-05", 1, allEmpty).problem, /1つも入っていません/);
  assert.match(one("2031-06-05", 1, { total: "NaN" }).problem, /数字ではありません/);
  assert.match(one("2031-06-05", 1, { total: "-1" }).problem, /数字ではありません/);
  assert.match(one("2031-06-05", 1, { total: "7１" }).problem, /数字ではありません/);
  const r = parseSkin([skinRow("2031-06-05", 1, { kime: "x" }), skinRow("2031-06-06", 2)]);
  assert.equal(r.rows.length, 1);
  deq(r.invalid.map((x) => [x.line, x.date]), [[2, "2031-06-05"]]);
});

test("日付: 実在しない・形が違う・未来は断る", () => {
  assert.match(one("2031-02-30", 1).problem, /日付/);
  assert.match(one("2031/06/05", 1).problem, /日付/);
  assert.match(one("1999-12-31", 1).problem, /日付/);
  assert.match(one("2031-11-17", 1).problem, /未来/);
  assert.ok(one("2031-11-16", 1).row);
});

test("季節・フェーズ・手動の印・周期の数字の知らない値は、列ずれの疑いとして測定値ごと断る。日数は4桁まで", () => {
  assert.match(one("2031-06-05", 1, { season: "monsoon" }).problem, /季節/);
  assert.match(one("2031-06-05", 1, { phase: "peak" }).problem, /フェーズ/);
  assert.match(one("2031-06-05", 1, { phase: "" }).problem, /フェーズ/);
  assert.match(one("2031-06-05", 1, { manual: "2" }).problem, /手動上書き/);
  assert.equal(one("2031-06-05", 1, { manual: "1", day: "9999" }).row.cycleDay, 9999);
  assert.match(one("2031-06-05", 1, { manual: "1", day: "10000" }).problem, /周期Day/);
  assert.match(one("2031-06-05", 1, { avg: "-3" }).problem, /平均周期/);
  assert.match(one("2031-06-05", 1, { len: "2.5" }).problem, /実績周期長/);
  assert.match(one("2031-06-05", 1, { lut: "abc" }).problem, /黄体期長/);
  assert.equal(one("2031-06-05", 1, { season: "unknown", phase: "unknown" }).row.phase, "unknown");
});

test("メモ: 500字まで・501字は断る・先頭の = + - @ もただの文字・制御文字は断る・改行コードと tab は整える", () => {
  assert.equal(one("2031-06-05", 1, { memo: "あ".repeat(500) }).row.memo.length, 500);
  assert.match(one("2031-06-05", 1, { memo: "あ".repeat(501) }).problem, /メモ/);
  for (const m of ["=1+1", "+1", "-1", "@a"]) assert.equal(one("2031-06-05", 1, { memo: m }).row.memo, m);
  assert.match(one("2031-06-05", 1, { memo: "a\u0001b" }).problem, /メモ/);
  assert.equal(one("2031-06-05", 1, { memo: "a\tb" }).row.memo, "a b");
  assert.equal(one("2031-06-05", 1, { memo: "a\r\nb" }).row.memo, "a\nb");
});

// ---------- 手動上書き ----------

test("手動上書き: Day 1〜60 とフェーズ5種は保存値のまま。Day 0／61 は計算に任せ原値は legacy に残る", () => {
  const ov = (o) => IL.overrideOf(one("2031-06-05", 1, { manual: "1", ...o }).row);
  deq(ov({ day: "10", phase: "luteal-late" }).override, { cycleDay: 10, phase: "luteal-late" });
  deq(ov({ day: "1", phase: "menstrual" }).override, { cycleDay: 1, phase: "menstrual" });
  deq(ov({ day: "60", phase: "ovulation" }).override, { cycleDay: 60, phase: "ovulation" });
  for (const d of ["0", "61", "9999"]) {
    const r = ov({ day: d, phase: "follicular" });
    deq(r.override, { cycleDay: null, phase: "follicular" });
    assert.equal(r.outOfRange, true);
    assert.equal(one("2031-06-05", 1, { manual: "1", day: d }).row.legacy.cycleDay, Number(d));
  }
  assert.equal(ov({ day: "1", phase: "follicular" }).outOfRange, false);
  assert.equal(ov({ day: "60" }).outOfRange, false);
});

test("手動上書き: フェーズ unknown は null・Day だけ使える／Day 空欄は { cycleDay: null, phase }／どちらも使えなければ null", () => {
  const ov = (o) => IL.overrideOf(one("2031-06-05", 1, { manual: "1", ...o }).row);
  deq(ov({ day: "12", phase: "unknown" }).override, { cycleDay: 12, phase: null });
  deq(ov({ day: "", phase: "luteal-early" }).override, { cycleDay: null, phase: "luteal-early" });
  const none = ov({ day: "", phase: "unknown" });
  assert.equal(none.override, null);
  assert.equal(none.empty, true);
  assert.equal(ov({ day: "75", phase: "unknown" }).override, null);
  // 手動でない行は null（legacy には残る）
  assert.equal(IL.overrideOf(one("2031-06-05", 1, { manual: "0", day: "75" }).row).override, null);
  assert.equal(one("2031-06-05", 1, { manual: "0", day: "75" }).row.legacy.cycleDay, 75);
  assert.equal(IL.overrideOf(one("2031-06-05", 1, { manual: "1", day: "10", phase: "follicular" }).row, "calc").override, null);
});

test("手動上書き: 計算との違いは、取り込み後の月経で計算する（月経を一緒に取り込むと変わる）", () => {
  const s = baseState(env, { skins: [], cycles: [] });
  const r = parseSkin([skinRow("2031-08-30", 5, { manual: "1", day: "10", phase: "follicular" })]);
  const skin = { rows: r.rows, invalid: [], picks: {} };
  // 月経が無い: 計算の Day は無い（月経の記録より前）
  const none = IL.preview(s, { skin, cycles: null }, NOW);
  assert.equal(none.skin.items[0].autoDay, null);
  // 月経も一緒に取り込む: 08/22 開始で Day 9
  const cy = parseCycle(["2031-08-22,2031-08-26,"]);
  const both = IL.preview(s, { skin, cycles: { rows: cy.rows, choices: {} } }, NOW);
  assert.equal(both.skin.items[0].autoDay, 9);
  assert.equal(both.skin.items[0].differs, true);
});

// ---------- 目印と区分 ----------

test("目印: 70 と 70.0 は同じ。同じ内容の2行は連番で別になる。256字を超えると断る", () => {
  const a = one("2031-06-05", 1, { total: "70" }).row.externalKey;
  const b = one("2031-06-05", 1, { total: "70.0" }).row.externalKey;
  assert.equal(a, b);
  const r = parseSkin([skinRow("2031-06-05", 1), skinRow("2031-06-05", 1)]);
  deq(r.rows.map((x) => x.externalKey.split(":").pop()), ["1", "2"]);
  assert.match(r.rows[0].externalKey, /^skinlog:skin:c:2031-06-05:/);
  const tiny = "0.0000123456789012345";
  const long = parseSkin([skinRow("2031-06-05", 1, { total: tiny, skinAge: "10.000012345678901234", shimi: tiny, shiwa: tiny, kime: tiny, suibun: tiny, kusumi: tiny, keana: tiny, danryoku: tiny, hariShita: tiny, hariUe: tiny })]);
  assert.equal(long.rows.length, 0);
  assert.match(long.invalid[0].problem, /目印が長すぎます/);
  assert.ok(r.rows.every((x) => x.externalKey.length <= 256 && /^[\x21-\x7e]+$/.test(x.externalKey)));
});

function importAll(state, skinRowsText) {
  const r = parseSkin(skinRowsText);
  const pv = IL.preview(state, { skin: { rows: r.rows, invalid: r.invalid, picks: {} }, cycles: null }, NOW);
  return { r, pv };
}

test("再実行で0件: 同じファイルは「取り込み済み」になり、追加するものが無い", () => {
  const s = baseState(env, { skins: [], cycles: [] });
  const rows = [skinRow("2031-06-05", 1), skinRow("2031-06-06", 2)];
  const first = importAll(s, rows);
  s.skinEntries = first.pv.records.map((x, i) => ({ id: i + 1, ...x }));
  const again = importAll(s, rows);
  deq(again.pv.skin.items.map((i) => i.status), ["imported", "imported"]);
  assert.equal(again.pv.canCommit, false);
  assert.equal(again.pv.counts.skin, 0);
});

test("日付だけ変えた CSV は「日付違いの同じ内容」。初期値は0件、選べば1件。元の日付が出る", () => {
  const s = baseState(env, { skins: [], cycles: [] });
  const first = importAll(s, [skinRow("2031-06-05", 1)]);
  s.skinEntries = first.pv.records.map((x, i) => ({ id: i + 1, ...x }));
  const r = parseSkin([skinRow("2031-06-07", 1)]);
  const key = r.rows[0].externalKey;
  const pv = IL.preview(s, { skin: { rows: r.rows, invalid: [], picks: {} }, cycles: null }, NOW);
  assert.equal(pv.skin.items[0].status, "dateShifted");
  deq(pv.skin.items[0].origDates, ["2031-06-05"]);
  assert.equal(pv.counts.skin, 0);
  const chosen = IL.preview(s, { skin: { rows: r.rows, invalid: [], picks: { [key]: { add: true } } }, cycles: null }, NOW);
  assert.equal(chosen.counts.skin, 1);
});

test("日付と値の両方を変えると「新規」。値だけ変えると「同じ日の記録がある」で初期値は追加しない", () => {
  const s = baseState(env, { skins: [], cycles: [] });
  const first = importAll(s, [skinRow("2031-06-05", 1)]);
  s.skinEntries = first.pv.records.map((x, i) => ({ id: i + 1, ...x }));
  const both = importAll(s, [skinRow("2031-06-07", 2)]);
  assert.equal(both.pv.skin.items[0].status, "new");
  const valueOnly = importAll(s, [skinRow("2031-06-05", 2)]);
  assert.equal(valueOnly.pv.skin.items[0].status, "sameDay");
  assert.equal(valueOnly.pv.counts.skin, 0);
  deq(valueOnly.pv.skin.items[0].sameDayTotals, [1]);
});

test("編集した記録でも、元の externalKey で「取り込み済み」と判定する。日付違いと同じ日の両方があれば両方の理由を出す", () => {
  const s = baseState(env, { skins: [], cycles: [] });
  const first = importAll(s, [skinRow("2031-06-05", 1)]);
  s.skinEntries = first.pv.records.map((x, i) => ({ id: i + 1, ...x, total: 99, date: "2031-06-09", updatedAt: "2031-11-20T00:00:00.000Z" }));
  const again = importAll(s, [skinRow("2031-06-05", 1)]);
  assert.equal(again.pv.skin.items[0].status, "imported");
  s.skinEntries.push(skinRec({ id: 9, date: "2031-06-07" }));
  const shifted = importAll(s, [skinRow("2031-06-07", 1)]);
  assert.equal(shifted.pv.skin.items[0].status, "dateShifted");
  assert.equal(shifted.pv.skin.items[0].sameDayAlso, true);
});

test("追加する肌の記録の形: source が import、createdAt と updatedAt が同じ、legacy つき、id は最大値の次から", () => {
  const s = baseState(env);
  const { pv } = importAll(s, [skinRow("2031-06-05", 1)]);
  const rec = pv.records[0];
  assert.equal(rec.source, "import");
  assert.equal(rec.createdAt, rec.updatedAt);
  assert.equal(rec.createdAt, NOW.toISOString());
  assert.ok(rec.legacy);
  assert.equal(rec.externalKey.startsWith("skinlog:skin:c:"), true);
});

// ---------- 月経 CSV ----------

test("月経の検査: 未来日・終了日が前・実在しない日は1行でも全体を断り、行と理由を出す", () => {
  for (const [row, re] of [
    ["2031-11-17,2031-11-18,", /未来/],
    ["2031-05-06,2031-05-02,", /開始日より前/],
    ["2031-02-30,2031-03-02,", /実在しない/],
    ["2031-05-02,2031-13-01,", /実在しない/],
  ]) {
    const r = parseCycle(["2031-04-01,2031-04-05,", row]);
    assert.equal(r.ok, false, row);
    assert.equal(r.code, "ROW_ERRORS");
    assert.equal(r.rowErrors.length, 1);
    assert.equal(r.rowErrors[0].line, 3);
    assert.match(r.rowErrors[0].reason, re);
  }
});

test("月経: 1日の回・隣り合う回は通り、1日重なる回・開始日の重複は断る", () => {
  assert.equal(parseCycle(["2031-05-02,2031-05-02,"]).ok, true);
  assert.equal(parseCycle(["2031-05-02,2031-05-06,", "2031-05-07,2031-05-09,"]).ok, true);
  const overlap = parseCycle(["2031-05-02,2031-05-06,", "2031-05-06,2031-05-09,"]);
  assert.equal(overlap.ok, false);
  assert.match(overlap.rowErrors[0].reason, /重なって/);
  const dup = parseCycle(["2031-05-02,2031-05-06,", "2031-05-02,2031-05-04,"]);
  assert.equal(dup.ok, false);
  assert.match(dup.rowErrors[0].reason, /重複/);
});

test("月経: 別の開始日は7日差まで・8日差は断る・開始日と同じ／終了日より後／未来は断る", () => {
  assert.equal(parseCycle(["2031-05-10,2031-05-14,2031-05-03"]).ok, true);
  assert.equal(parseCycle(["2031-05-10,2031-05-20,2031-05-17"]).ok, true);
  assert.equal(parseCycle(["2031-05-10,2031-05-20,2031-05-18"]).ok, false);
  assert.equal(parseCycle(["2031-05-10,2031-05-14,2031-05-02"]).ok, false);
  assert.equal(parseCycle(["2031-05-10,2031-05-14,2031-05-10"]).ok, false);
  assert.equal(parseCycle(["2031-05-10,2031-05-14,2031-05-15"]).ok, false);
  assert.equal(parseCycle(["2031-11-14,2031-11-16,2031-11-17"]).ok, false);
  assert.equal(parseCycle(["2031-05-10,2031-05-14,2031-05-0"]).ok, false);
});

test("月経の注意（止めない）: 15日以上の回、開始日の間隔が19／20／45／46日", () => {
  const w = (rows) => parseCycle(rows).warnings;
  deq(w(["2031-05-01,2031-05-14,"]), []);
  deq(w(["2031-05-01,2031-05-15,"]).map((x) => [x.kind, x.days]), [["long", 15]]);
  const gaps = (n) => w(["2031-05-01,2031-05-05,", `${CL._addDays("2031-05-01", n)},${CL._addDays("2031-05-01", n + 4)},`]).filter((x) => x.kind === "gap");
  assert.equal(gaps(19).length, 1);
  assert.equal(gaps(20).length, 0);
  assert.equal(gaps(45).length, 0);
  assert.equal(gaps(46).length, 1);
});

test("月経の区分: 取り込み済み（開始日が S または A・終了日が E）／終了日が違う／開始日が違う／月経中と重なる／ほかと重なる／新規", () => {
  const s = baseState(env);
  s.cycleEntries.push(cyc(5, "2031-06-10", "2031-06-14"));
  const rows = parseCycle(["2031-10-17,2031-10-21,", "2031-09-19,2031-09-23,", "2031-07-25,2031-07-29,2031-07-24", "2031-11-10,2031-11-15,", "2031-08-25,2031-08-28,", "2031-05-02,2031-05-06,", "2031-06-09,2031-06-14,2031-06-10"]);
  assert.equal(rows.ok, true, JSON.stringify(rows));
  const items = IL.classifyCycles(s, rows.rows, NOW);
  deq(items.map((x) => x.status), ["imported", "endDiff", "altStart", "overlapsOpen", "overlap", "new", "imported"]);
  assert.equal(items[1].target.endDate, "2031-09-25");
});

// ---------- planPast ----------

const list0 = () => [cyc(1, "2031-08-22", "2031-08-26"), cyc(2, "2031-09-19", "2031-09-25"), cyc(3, "2031-11-14", null)];

test("planPast: 渡した配列を変えず、新しい配列を返す。追加は import の印・id は最大値の次から・createdAt と updatedAt が同じ", () => {
  const list = list0();
  const frozen = JSON.stringify(list);
  const r = CL.planPast(list, { adds: [{ startDate: "2031-05-02", endDate: "2031-05-06" }, { startDate: "2031-06-27", endDate: "2031-07-01" }] }, NOW);
  assert.equal(r.ok, true);
  assert.equal(JSON.stringify(list), frozen);
  assert.notEqual(r.list, list);
  assert.equal(r.list.length, 5);
  deq(r.added.map((e) => e.id), [4, 5]);
  deq(clone(r.added[0]), { id: 4, startDate: "2031-05-02", endDate: "2031-05-06", comment: "", source: "import", createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() });
});

test("planPast: 終了日の修正は終了日と updatedAt だけを変え、source を付けない。表示時と違えば断る", () => {
  const list = list0();
  const r = CL.planPast(list, { endFixes: [{ id: 2, startDate: "2031-09-19", endDate: "2031-09-25", newEndDate: "2031-09-23" }] }, NOW);
  assert.equal(r.ok, true);
  const fixed = r.list.find((e) => e.id === 2);
  deq(clone(fixed), { ...clone(list[1]), endDate: "2031-09-23", updatedAt: NOW.toISOString() });
  assert.equal("source" in fixed, false);
  assert.equal(list[1].endDate, "2031-09-25");
  for (const bad of [{ id: 2, startDate: "2031-09-18", endDate: "2031-09-25" }, { id: 2, startDate: "2031-09-19", endDate: "2031-09-24" }]) {
    assert.equal(CL.planPast(list, { endFixes: [{ ...bad, newEndDate: "2031-09-23" }] }, NOW).code, "STALE_SOURCE");
  }
});

test("planPast: 月経中の回は直せない。直す終了日が実在しない・未来・開始日より前なら断る。変わらない修正も断る", () => {
  const list = list0();
  const fix = (o) => CL.planPast(list, { endFixes: [{ id: 2, startDate: "2031-09-19", endDate: "2031-09-25", ...o }] }, NOW);
  assert.equal(CL.planPast(list, { endFixes: [{ id: 3, startDate: "2031-11-14", endDate: null, newEndDate: "2031-11-15" }] }, NOW).code, "OPEN_ENTRY");
  assert.equal(fix({ newEndDate: "2031-09-31" }).code, "INVALID_DATE");
  assert.equal(fix({ newEndDate: "2031-11-17" }).code, "FUTURE_DATE");
  assert.equal(fix({ newEndDate: "2031-09-18" }).code, "END_BEFORE_START");
  assert.equal(fix({ newEndDate: "2031-09-25" }).code, "NO_CHANGE");
  assert.equal(CL.planPast(list, { endFixes: [{ id: 99, startDate: "x", endDate: "y", newEndDate: "2031-09-23" }] }, NOW).code, "NOT_FOUND");
});

test("planPast: 直した期間が、既存の回・ほかの直した回・月経中の回と重なれば全体が失敗する", () => {
  const list = [cyc(1, "2031-08-01", "2031-08-05"), cyc(2, "2031-08-10", "2031-08-12"), cyc(3, "2031-11-14", null)];
  const r1 = CL.planPast(list, { endFixes: [{ id: 1, startDate: "2031-08-01", endDate: "2031-08-05", newEndDate: "2031-08-10" }] }, NOW);
  assert.equal(r1.code, "OVERLAP");
  assert.equal(r1.kind, "fix");
  // 直した回どうし
  const r2 = CL.planPast(list, { endFixes: [{ id: 1, startDate: "2031-08-01", endDate: "2031-08-05", newEndDate: "2031-08-11" }, { id: 2, startDate: "2031-08-10", endDate: "2031-08-12", newEndDate: "2031-08-13" }] }, NOW);
  assert.equal(r2.code, "OVERLAP");
  // 月経中の回（今日までとみなす）
  const r3 = CL.planPast([cyc(1, "2031-11-01", "2031-11-05"), cyc(2, "2031-11-14", null)], { endFixes: [{ id: 1, startDate: "2031-11-01", endDate: "2031-11-05", newEndDate: "2031-11-15" }] }, NOW);
  assert.equal(r3.code, "OVERLAP");
  // 重ならない直しは通る
  assert.equal(CL.planPast(list, { endFixes: [{ id: 1, startDate: "2031-08-01", endDate: "2031-08-05", newEndDate: "2031-08-09" }] }, NOW).ok, true);
});

test("planPast: 追加は、直したあとの既存の回と先に追加した回の両方と比べる。翌日から次が始まる場合は重なりではない", () => {
  const list = list0();
  assert.equal(CL.planPast(list, { adds: [{ startDate: "2031-08-26", endDate: "2031-08-28" }] }, NOW).code, "OVERLAP");
  assert.equal(CL.planPast(list, { adds: [{ startDate: "2031-08-27", endDate: "2031-08-29" }] }, NOW).ok, true);
  assert.equal(CL.planPast(list, { adds: [{ startDate: "2031-05-02", endDate: "2031-05-06" }, { startDate: "2031-05-06", endDate: "2031-05-08" }] }, NOW).code, "OVERLAP");
  assert.equal(CL.planPast(list, { adds: [{ startDate: "2031-05-02", endDate: "2031-05-06" }, { startDate: "2031-05-07", endDate: "2031-05-08" }] }, NOW).ok, true);
  // 直したあとの既存の回と比べる（直す前なら重なるが、直したあとは空く）
  const fixed = CL.planPast(list, { endFixes: [{ id: 2, startDate: "2031-09-19", endDate: "2031-09-25", newEndDate: "2031-09-21" }], adds: [{ startDate: "2031-09-22", endDate: "2031-09-24" }] }, NOW);
  assert.equal(fixed.ok, true);
  // 月経中（今日まで）と重なる追加
  assert.equal(CL.planPast(list, { adds: [{ startDate: "2031-11-10", endDate: "2031-11-15" }] }, NOW).code, "OVERLAP");
});

test("planPast: 日付・前後関係が不正なら全体が失敗し、1件も追加しない。失敗した入力の位置を返す", () => {
  const list = list0();
  for (const [a, code] of [
    [{ startDate: "2031-05-06", endDate: "2031-05-02" }, "END_BEFORE_START"],
    [{ startDate: "2031-11-17", endDate: "2031-11-18" }, "FUTURE_DATE"],
    [{ startDate: "2031-02-30", endDate: "2031-03-01" }, "INVALID_DATE"],
    [{ startDate: "2031-05-02", endDate: null }, "INVALID_DATE"],
  ]) {
    const r = CL.planPast(list, { adds: [{ startDate: "2031-04-01", endDate: "2031-04-03" }, a] }, NOW);
    assert.equal(r.ok, false);
    assert.equal(r.code, code);
    assert.equal(r.kind, "add");
    assert.equal(r.index, 1);
    assert.equal(r.list, undefined);
  }
});

test("元の期間と重ならない日付へ直した月経の行は「新規」になる（例外として明記されている）", () => {
  const s = baseState(env, { cycles: [cyc(1, "2031-08-22", "2031-08-26")] });
  const rows = parseCycle(["2031-08-29,2031-09-02,"]);
  assert.equal(IL.classifyCycles(s, rows.rows, NOW)[0].status, "new");
});
