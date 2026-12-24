// v36.5.1 貼り付け一括登録: 純粋関数（案・照合・取り消しの案・置き換え・Placenta の時刻・文章の読み直しとの突き合わせ）。
// 設計：body-garden-docs/v36.5.1-design.md §3-3・§3-5・§4-4・§5-1〜§5-6・§9。データはすべて架空（2031年・連番・「架空メモ」）。
// js/paste-logic.js は index.html に載せていないので、このテストが自分で読み込む（tests/import-helpers.js の FILES は変えない）。
// 文章の読み直しは、vm の中で差し替えた仮の解析（"STUB:" + JSON をそのまま返す）で行う（commit の突き合わせが、解析の結果と案の食い違いを断ることを、文章を作らずに確かめるため。本物の解析は tests/paste-parse.test.js）。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadImportEnv, NOW, NOW_ISO, baseState, skinRec, clone } = require("./import-helpers");

const SRC = fs.readFileSync(path.join(__dirname, "..", "js", "paste-logic.js"), "utf8");
const LATER = new Date(2031, 10, 16, 13, 0, 0); // 別の登録（createdAt が違う）
const LATER_ISO = LATER.toISOString();
const deq = (a, b) => assert.deepEqual(clone(a), clone(b));

// 仮の解析：文章の中の JSON をそのまま返す（本物の解析は js/paste-logic.js の parseSkin・parsePlacenta）
const STUB_PARSER = `
  PasteLogic.parseSkin = function (text) { return JSON.parse(text.slice(5)); };
  PasteLogic.parsePlacenta = function (text) { return JSON.parse(text.slice(5)); };
`;

function setup(mutate, { stub = true } = {}) {
  const env = loadImportEnv();
  vm.runInContext(SRC, env.ctx, { filename: "paste-logic.js" });
  if (stub) vm.runInContext(STUB_PARSER, env.ctx);
  const PL = env.get("PasteLogic");
  const state = baseState(env);
  state.placentaEntries = [];
  if (mutate) mutate(state);
  return { env, PL, state };
}

// ---------- 架空の行 ----------
const FIELDS = ["total", "skinAge", "shimi", "shiwa", "kime", "suibun", "kusumi", "keana", "danryoku", "hariShita", "hariUe"];
const vals = (n) => Object.fromEntries(FIELDS.map((k, i) => [k, String(i === 1 ? 30 + n : 10 + 5 * i + n)]));
// parsed：文章を読んだ結果が、画面の行と違うときだけ付ける（本人が直した値の「元」）
const srow = (rowId, date, n, o = {}) => ({ rowId, form: "A", date, values: vals(n), memo: `架空メモ${n}`, issues: [], editedKeys: [], action: "addNew", ...o });
const prow = (rowId, date, ampoules, o = {}) => ({ rowId, date, time: null, ampoules, memo: `架空メモ${rowId}`, problem: null, editedKeys: [], action: "addNew", ...o });
const PRODUCT = "架空剤";
const strip = (row) => {
  const { parsed, ...rest } = row;
  return rest;
};

// 仮の解析の結果（文章）。rows の parsed が、読み直しの結果を上書きする
function skinText(rows, parse = {}) {
  const parsedRows = rows.map((r) => {
    const p = r.parsed || {};
    return {
      rowId: r.rowId,
      form: r.form,
      cells: r.cells === undefined ? null : r.cells,
      date: r.date,
      values: { ...r.values },
      memo: r.memo,
      issues: (r.issues || []).map(({ kind, key, raw }) => ({ kind, key, raw })),
      ...p,
      ...(p.values ? { values: { ...r.values, ...p.values } } : {}),
    };
  });
  const cc = rows.find((r) => r.form === "B" && Array.isArray(r.cells));
  return "STUB:" + JSON.stringify({ ok: true, rows: parsedRows, columnCheckRow: cc ? { rowId: cc.rowId, cells: cc.cells } : null, headerOrderBad: false, chars: 100, ...parse });
}
function placentaText(rows, parse = {}) {
  const parsedRows = rows.map((r) => ({ rowId: r.rowId, date: r.date, time: r.time === undefined ? null : r.time, ampoules: r.ampoules, memo: r.memo, problem: r.problem, ...(r.parsed || {}) }));
  return "STUB:" + JSON.stringify({ ok: true, rows: parsedRows, chars: 100, ...parse });
}

const skinInput = (rows, o = {}) => ({ text: skinText(rows, o.parse), rows: rows.map(strip), columnCheck: o.columnCheck === undefined ? undefined : o.columnCheck, priorDates: o.priorDates, ...(o.extra || {}) });
const skinPlan = (t, rows, state = t.state, o = {}) => {
  const r = t.PL.makeSkinPlan(state, skinInput(rows, o), NOW, ["x"]);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.plan;
};
// 控えを "x" のままにした、形だけの案（形の検査・突き合わせの検査用）
const rawSkinPlan = (rows, o = {}) => ({ kind: "pasteSkin", baselines: ["x"], text: o.over && o.over.text !== undefined ? o.over.text : skinText(rows, o.parse), rows: rows.map(strip), columnCheck: o.columnCheck === undefined ? null : o.columnCheck, priorDates: o.priorDates || [], expect: "x", ...(o.over || {}) });
const placentaPlan = (t, rows, productName = PRODUCT, state = t.state, o = {}) => {
  const r = t.PL.makePlacentaPlan(state, { productName, text: placentaText(rows, o.parse), rows: rows.map(strip), priorDates: o.priorDates }, NOW, ["x"]);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.plan;
};
const rawPlacentaPlan = (rows, o = {}) => ({ kind: "pastePlacenta", baselines: ["x"], productName: "productName" in o ? o.productName : PRODUCT, text: o.over && o.over.text !== undefined ? o.over.text : placentaText(rows, o.parse), rows: rows.map(strip), priorDates: o.priorDates || [], expect: "x", ...(o.over || {}) });
const runSkin = (t, rows, state = t.state, o = {}) => t.PL._planPasteSkin(clone(state), skinPlan(t, rows, state, o), NOW);
const runPlacenta = (t, rows, productName = PRODUCT, state = t.state, o = {}) => t.PL._planPastePlacenta(clone(state), placentaPlan(t, rows, productName, state, o), NOW);
const applied = (state, res) => clone({ ...state, ...res.next });

// 画面の役目：置き換える相手を決め、消える項目と確認の文字を作って行に付ける（commit は、これを今の保存データから作り直して比べる）
function replaceFor(t, state, row, target, now = NOW) {
  const final = t.PL._skinFinal(row, now);
  const entry = target || state.skinEntries.find((e) => e.date === final.date) || state.skinEntries[0];
  return { ...row, action: "replace", target: clone(t.PL._ref(entry)), confirmed: t.PL.confirmationOf(entry, final), cleared: clone(t.PL.clearedKeys(entry, final)) };
}
const withExpect = (t, plan, state = t.state) => ({ ...plan, expect: t.PL.skinExpect(state, plan, NOW) });

// 既存の記録を足した状態を作る（貼り付けの追加を実際に適用する）
function withPasted(t, rows, now = NOW) {
  const plan = skinPlan(t, rows);
  const r = t.PL._planPasteSkin(clone(t.state), plan, now);
  assert.equal(r.ok, true, JSON.stringify(r));
  return applied(t.state, r);
}

// ============ 肌：追加 ============

test("肌の追加: addNew と skip。next は skinEntries だけ。記録は source import・override null・legacy なし・createdAt=updatedAt。base と plan は変わらない", () => {
  const t = setup();
  const rows = [srow(0, "2031-10-01", 1), srow(1, "2031-10-08", 2), srow(2, "2031-10-15", 3, { action: "skip" })];
  const plan = skinPlan(t, rows);
  const baseSnap = JSON.stringify(t.state);
  const planSnap = JSON.stringify(plan);
  const base = clone(t.state);
  const r = t.PL._planPasteSkin(base, plan, NOW);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(JSON.stringify(base), baseSnap, "base は書き換えない");
  assert.equal(JSON.stringify(plan), planSnap, "plan は書き換えない");
  deq(Object.keys(r.next), ["skinEntries"]);
  assert.equal(r.next.skinEntries.length, 4);
  deq(r.next.skinEntries.slice(0, 2), t.state.skinEntries);
  const [a, b] = r.next.skinEntries.slice(2);
  assert.equal(a.id, 3);
  assert.equal(b.id, 4);
  assert.equal(a.date, "2031-10-01");
  assert.equal(a.total, 11);
  assert.equal(a.skinAge, 31);
  assert.equal(a.hariUe, 61);
  assert.equal(a.memo, "架空メモ1");
  assert.equal(a.source, "import");
  assert.equal(a.override, null);
  assert.equal("legacy" in a, false);
  assert.equal(a.createdAt, NOW_ISO);
  assert.equal(a.updatedAt, NOW_ISO);
  assert.match(a.externalKey, /^skinlog:skin:p:2031-10-01:[^:]*:[0-9a-f]{16}:1$/);
  assert.equal(r.result.added, 2);
  assert.equal(r.result.replaced, 0);
  deq(r.result.skipped, { new: 1 });
  deq(r.result.counts, { skinBefore: 2, skinAfter: 4 });
  assert.equal(r.result.createdAt, NOW_ISO);
  // 件数の言い切り（§5-6）：登録した・追加しなかった・まだ登録していない（この区切りの中では 0）
  deq(r.result.tally, { rows: 3, registered: { added: 2, replaced: 0 }, notAdded: { total: 1, byReason: { new: 1 } }, notRegistered: 0 });
  // 照合は合格し、全体が Backup の検査を通る
  const after = applied(t.state, r);
  deq(t.PL.verifyPasteSkin(clone(t.state), after, clone(plan), NOW), []);
  assert.equal(t.env.Backup.selfCheck(t.env.Backup.serialize(after)).ok, true);
});

test("肌の追加: 値は文字から作る。空は null（0 にしない）、全角の数字も読み、小数も受ける", () => {
  const t = setup();
  const values = { total: "１２", skinAge: "33.5", shimi: "", shiwa: null, kime: "0", hariUe: undefined };
  const row = srow(0, "2031-10-01", 1, { values });
  const r = runSkin(t, [row]);
  assert.equal(r.ok, true, JSON.stringify(r));
  const rec = r.next.skinEntries[2];
  assert.equal(rec.total, 12);
  assert.equal(rec.skinAge, 33.5);
  assert.equal(rec.shimi, null);
  assert.equal(rec.shiwa, null);
  assert.equal(rec.kime, 0, "文字の 0 は 0");
  assert.equal(rec.hariUe, null);
  assert.equal(rec.suibun, null);
});

test("肌の区分: 登録済み・あとで直した・日付違い・同じ日・貼り付けの中・新規・直すまで追加できない", () => {
  const t = setup();
  // 貼り付けで足した1件の日付を、あとで 10-02 に直す
  const s1 = withPasted(t, [srow(0, "2031-10-01", 1)]);
  s1.skinEntries[2] = { ...s1.skinEntries[2], date: "2031-10-02", updatedAt: "2031-11-01T00:00:00.000Z" };
  const rows = [
    srow(0, "2031-09-03", 0, { values: { total: "61", skinAge: "33", shimi: "51", shiwa: "52", kime: "53", suibun: "54", kusumi: "55", keana: "56", danryoku: "57", hariShita: "58", hariUe: "59" }, memo: "架空メモ0" }), // 保存データと同じ
    srow(1, "2031-10-01", 1), // 目印の日付と内容が同じだが、今の記録は日付が違う
    srow(2, "2031-10-05", 1), // 内容が同じで、日付だけ違う記録がある
    srow(3, "2031-10-02", 9), // 同じ日の記録がある
    srow(4, "2031-10-20", 4),
    srow(5, "2031-10-20", 5), // 前の行と同じ日
    srow(6, "2031-12-01", 6), // 未来
    srow(7, "2031-10-02", 1), // 直した記録と日付も内容も同じ
  ];
  const cls = t.PL.classifySkin(s1, rows, NOW);
  deq(cls.map((c) => c.status), ["registered", "edited", "dateShifted", "sameDay", "new", "inPaste", "blocked", "registered"]);
  deq(cls[2].origDates, ["2031-10-01"]);
  assert.equal(cls[5].pasteWith, 4);
  deq(cls[0].counterparts.map((x) => x.id), [1]);
  deq(cls[3].counterparts.map((x) => x.id), [3]);
  assert.equal(cls[0].counterparts[0].createdAt, "2031-01-01T00:00:00.000Z");
  // 置き換えの選択肢は、同じ日の記録があるときだけ（あとで直した・日付違いは、同じ日の記録が無ければ追加か追加しないだけ）
  deq(cls.map((c) => c.allowed.includes("replace")), [false, false, false, true, false, false, false, false]);
});

test("肌の区分 × 選択: 表にある組だけが通る（replace は、同じ日の記録がある区分だけ）", () => {
  const t = setup();
  const s1 = withPasted(t, [srow(0, "2031-10-01", 1)]);
  s1.skinEntries[2] = { ...s1.skinEntries[2], date: "2031-10-02", createdAt: "2031-10-30T00:00:00.000Z", updatedAt: "2031-11-01T00:00:00.000Z" }; // 確定の時刻より前に作られた記録
  const registered = srow(0, "2031-09-26", 0, { values: { total: "62", skinAge: "33", shimi: "51", shiwa: "52", kime: "53", suibun: "54", kusumi: "55", keana: "56", danryoku: "57", hariShita: "58", hariUe: "59" }, memo: "架空メモ00" });
  // 区分ごとの「試す行」。inPaste だけは、前の行が要る
  const cases = {
    registered: [registered],
    blocked: [srow(0, "2031-12-01", 6)],
    new: [srow(0, "2031-10-10", 7)],
    sameDay: [srow(0, "2031-10-02", 9)],
    edited: [srow(0, "2031-10-01", 1)],
    dateShifted: [srow(0, "2031-10-05", 1)],
    inPaste: [srow(0, "2031-10-20", 4, { action: "addNew" }), srow(1, "2031-10-20", 5)],
  };
  const allowed = { registered: ["skip"], blocked: ["skip"], new: ["addNew", "skip"], sameDay: ["addAnother", "skip", "replace"], edited: ["addAnother", "skip"], dateShifted: ["addAnother", "skip"], inPaste: ["addAnother", "skip"] };
  for (const [status, rows] of Object.entries(cases)) {
    for (const action of ["addNew", "addAnother", "skip", "replace"]) {
      const last = rows[rows.length - 1];
      const tested = rows.map((r, i) => (i === rows.length - 1 ? (action === "replace" ? replaceFor(t, s1, last) : { ...r, action }) : r));
      const filler = srow(rows.length, "2031-10-25", 30); // 何か1件は追加する
      const all = [...tested, filler];
      const plan = withExpect(t, rawSkinPlan(all), s1);
      const res = t.PL._planPasteSkin(clone(s1), plan, NOW);
      const cls = t.PL.classifySkin(s1, all, NOW);
      assert.equal(cls[rows.length - 1].status, status, `${status} の行の区分`);
      if (allowed[status].includes(action)) assert.equal(res.ok, true, `${status}×${action}: ${JSON.stringify(res)}`);
      else assert.equal(res.code, "PLAN_INVALID", `${status}×${action}`);
    }
  }
});

test("肌: 置き換えでない行に target・confirmed・cleared が付いていたら断る。置き換えの行にそろっていなければ断る", () => {
  const t = setup();
  const good = [srow(0, "2031-09-03", 5, { action: "addAnother" })];
  assert.equal(runSkin(t, good).ok, true);
  for (const extra of [{ target: { id: 1, createdAt: "2031-01-01T00:00:00.000Z", updatedAt: "2031-01-01T00:00:00.000Z" } }, { confirmed: "x" }, { target: null }, { cleared: [] }]) {
    const plan = withExpect(t, rawSkinPlan([{ ...good[0], ...extra }]));
    assert.equal(t.PL._planPasteSkin(clone(t.state), plan, NOW).code, "PLAN_INVALID", JSON.stringify(extra));
    assert.equal(t.PL.makeSkinPlan(t.state, skinInput([{ ...good[0], ...extra }]), NOW, ["x"]).code, "PLAN_INVALID");
  }
  // replace なのに target・confirmed・cleared のどれかが無い・形が違う
  const rep = replaceFor(t, t.state, srow(0, "2031-09-03", 5));
  assert.equal(runSkin(t, [rep]).ok, true);
  for (const bad of [{ target: undefined }, { target: null }, { target: { id: "1", createdAt: "x", updatedAt: null } }, { target: { id: 1, createdAt: 5, updatedAt: null } }, { confirmed: undefined }, { confirmed: 5 }, { cleared: undefined }, { cleared: "memo" }, { cleared: [5] }]) {
    const plan = rawSkinPlan([{ ...rep, ...bad }]);
    assert.equal(t.PL._planPasteSkin(clone(t.state), plan, NOW).code, "PLAN_INVALID", JSON.stringify(bad));
  }
});

test("肌の読めなかった項目（issues）: 未解決の行は追加できない。skip の行は残っていてよい", () => {
  const t = setup();
  const issue = (resolution, key = "suibun", kind = "unread") => ({ kind, key, raw: "xx", resolution });
  const withIssue = (resolution, vals, key, kind) => srow(0, "2031-10-01", 1, { values: { ...vals }, issues: [issue(resolution, key, kind)] });
  const blank = { ...vals(1), suibun: "" };
  assert.equal(runSkin(t, [withIssue(null, blank)]).code, "PLAN_INVALID");
  assert.equal(runSkin(t, [withIssue("empty", blank)]).ok, true);
  assert.equal(runSkin(t, [withIssue("emptyAll", blank)]).ok, true);
  assert.equal(runSkin(t, [withIssue("edited", vals(1))]).ok, true, "有効な値がある edited");
  assert.equal(runSkin(t, [withIssue("edited", blank)]).code, "PLAN_INVALID", "値が空の edited");
  assert.equal(runSkin(t, [withIssue("empty", vals(1))]).code, "PLAN_INVALID", "値があるのに empty");
  assert.equal(runSkin(t, [withIssue("emptyAll", vals(1))]).code, "PLAN_INVALID", "値があるのに emptyAll");
  assert.equal(runSkin(t, [withIssue("edited", vals(1), null, "unknownText")]).code, "PLAN_INVALID", "key が null の edited");
  assert.equal(runSkin(t, [withIssue("empty", vals(1), null, "memoDigits")]).ok, true, "key が null の empty（そのままでよい）");
  // 未解決でも skip なら進める（ほかの行が追加される）
  assert.equal(runSkin(t, [withIssue(null, blank, "suibun", "unread"), { ...srow(1, "2031-10-08", 2) }].map((r, i) => (i === 0 ? { ...r, action: "skip" } : r))).ok, true);
  // issues の形が違う
  for (const bad of [{ kind: "zz", key: null, raw: "", resolution: null }, { kind: "unread", key: "nokey", raw: "", resolution: null }, { kind: "unread", key: "suibun", raw: "", resolution: "all" }, { kind: "unread", key: "suibun", raw: "" }, null]) {
    const plan = rawSkinPlan([{ ...srow(0, "2031-10-01", 1), issues: [bad] }], { over: { text: skinText([srow(0, "2031-10-01", 1)]) } });
    assert.equal(t.PL._planPasteSkin(clone(t.state), plan, NOW).code, "PLAN_INVALID", JSON.stringify(bad));
    assert.equal(t.PL.makeSkinPlan(t.state, { text: plan.text, rows: plan.rows }, NOW, ["x"]).code, "PLAN_INVALID");
  }
});

test("肌の直すまで追加できない行: 読めない値・範囲外・全部空・日付・メモ・形Bの列不足。値を null にして通さない", () => {
  const t = setup();
  const bad = {
    数字でない: srow(0, "2031-10-01", 1, { values: { ...vals(1), suibun: "1a" }, editedKeys: ["suibun"], parsed: { values: { suibun: "12" } } }),
    範囲外: srow(0, "2031-10-01", 1, { values: { ...vals(1), total: "101" } }),
    肌年齢の下限: srow(0, "2031-10-01", 1, { values: { ...vals(1), skinAge: "9" } }),
    負の数: srow(0, "2031-10-01", 1, { values: { ...vals(1), shimi: "-5" } }),
    単位つき: srow(0, "2031-10-01", 1, { values: { ...vals(1), shimi: "5点" } }),
    全部空: srow(0, "2031-10-01", 1, { values: {} }),
    未来: srow(0, "2031-11-17", 1),
    存在しない日: srow(0, "2031-02-30", 1),
    日付が空: srow(0, "", 1),
    メモ501字: srow(0, "2031-10-01", 1, { memo: "あ".repeat(501) }),
    メモに制御文字: srow(0, "2031-10-01", 1, { memo: "架空\u0001メモ" }),
    形Bの列不足: srow(0, "2031-10-01", 1, { form: "B", cells: null }),
  };
  for (const [name, row] of Object.entries(bad)) {
    const cls = t.PL.classifySkin(t.state, [row], NOW)[0];
    assert.equal(cls.status, "blocked", name + JSON.stringify(cls.final));
    assert.equal(runSkin(t, [row]).code, "PLAN_INVALID", `${name}: 追加は断る`);
    const ok = runSkin(t, [{ ...row, action: "skip" }, srow(1, "2031-10-08", 2)]);
    assert.equal(ok.ok, true, `${name}: skip は通る ${JSON.stringify(ok)}`);
    assert.equal(ok.next.skinEntries.length, 3);
  }
  // メモ500字ちょうどは通る。目印が256字を超える行は追加できない
  assert.equal(runSkin(t, [srow(0, "2031-10-01", 1, { memo: "あ".repeat(500) })]).ok, true);
  const long = Object.fromEntries(FIELDS.map((k, i) => [k, i === 1 ? "10.123456789012346" : "0.0123456789012345678"]));
  const longRow = srow(0, "2031-10-01", 1, { values: long });
  const c = t.PL.classifySkin(t.state, [longRow], NOW)[0];
  assert.equal(c.status, "blocked");
  assert.ok(c.final.problems.includes("keyLength"));
});

test("肌: 区分は編集のたびに作り直され、保存データが変われば STALE_PREVIEW（PLAN_INVALID ではない）", () => {
  const t = setup();
  const rows = [srow(0, "2031-10-01", 1)];
  const plan = skinPlan(t, rows);
  assert.equal(t.PL._planPasteSkin(clone(t.state), plan, NOW).ok, true);
  // 確認のあとで、同じ日の記録が増えた
  const changed = clone(t.state);
  changed.skinEntries.push(skinRec({ id: 3, date: "2031-10-01", total: 70, memo: "架空メモ別" }));
  const r = t.PL._planPasteSkin(changed, plan, NOW);
  assert.equal(r.code, "STALE_PREVIEW");
  assert.equal(r.against, "preview");
  // 確認のあとで、既存の記録が直された（相手の updatedAt が変わった）
  const s2 = clone(t.state);
  const rows2 = [srow(0, "2031-09-03", 9, { action: "addAnother" })];
  const plan2 = skinPlan(t, rows2, s2);
  s2.skinEntries[0] = { ...s2.skinEntries[0], updatedAt: "2031-02-02T00:00:00.000Z" };
  assert.equal(t.PL._planPasteSkin(s2, plan2, NOW).code, "STALE_PREVIEW");
  // 控えが無い・違う
  assert.equal(t.PL._planPasteSkin(clone(t.state), { ...plan, expect: undefined }, NOW).code, "PLAN_INVALID");
  assert.equal(t.PL._planPasteSkin(clone(t.state), { ...plan, expect: "{}" }, NOW).code, "STALE_PREVIEW");
  // 行の値を直して expect と食い違う（文章の読み直しは editedKeys と違うので、まず PLAN_INVALID。editedKeys を合わせても expect と合わない）
  const tamperedValues = { ...plan, rows: [{ ...rows[0], values: { ...rows[0].values, total: "12" } }] };
  assert.equal(t.PL._planPasteSkin(clone(t.state), tamperedValues, NOW).code, "PLAN_INVALID");
  const tampered = { ...plan, rows: [{ ...rows[0], values: { ...rows[0].values, total: "12" }, editedKeys: ["total"] }] };
  assert.equal(t.PL._planPasteSkin(clone(t.state), tampered, NOW).code, "STALE_PREVIEW");
  const tampered2 = { ...plan, rows: [{ ...rows[0], action: "skip" }, strip(srow(1, "2031-10-08", 2))], text: skinText([{ ...rows[0], action: "skip" }, srow(1, "2031-10-08", 2)]) };
  assert.equal(t.PL._planPasteSkin(clone(t.state), tampered2, NOW).code, "STALE_PREVIEW");
});

test("肌: 案の形の検査（種類・行・rowId・form・cells・editedKeys・値の形・件数）。登録済みの再貼り付けは追加するものが無い", () => {
  const t = setup();
  const ok = skinPlan(t, [srow(0, "2031-10-01", 1)]);
  const P = (o) => t.PL._planPasteSkin(clone(t.state), { ...ok, ...o }, NOW);
  assert.equal(P({}).ok, true);
  assert.equal(P({ kind: "pastePlacenta" }).code, "PLAN_INVALID");
  assert.equal(P({ kind: "constructor" }).code, "PLAN_INVALID");
  assert.equal(P({ rows: [] }).code, "PLAN_INVALID");
  assert.equal(P({ rows: "x" }).code, "PLAN_INVALID");
  assert.equal(P({ rows: [null] }).code, "PLAN_INVALID");
  assert.equal(P({ text: undefined }).code, "PLAN_INVALID", "文章が無い");
  assert.equal(P({ priorDates: undefined }).code, "PLAN_INVALID");
  assert.equal(P({ priorDates: ["2031-02-30"] }).code, "PLAN_INVALID");
  assert.equal(P({ priorDates: ["x"] }).code, "PLAN_INVALID");
  assert.equal(P({ columnCheck: { rowId: 0, cells: [] } }).code, "PLAN_INVALID");
  assert.equal(P({ rows: [srow(0, "2031-10-01", 1), srow(0, "2031-10-08", 2)] }).code, "PLAN_INVALID", "rowId の重複");
  assert.equal(P({ rows: [srow(-1, "2031-10-01", 1)] }).code, "PLAN_INVALID");
  assert.equal(P({ rows: [srow(0, "2031-10-01", 1, { action: "zz" })] }).code, "PLAN_INVALID");
  assert.equal(P({ rows: [srow(0, "2031-10-01", 1, { action: undefined })] }).code, "PLAN_INVALID");
  assert.equal(P({ rows: [srow(0, "2031-10-01", 1, { editedKeys: ["total", "id"] })] }).code, "PLAN_INVALID", "直せない項目");
  assert.equal(P({ rows: [srow(0, "2031-10-01", 1, { editedKeys: ["total", "total"] })] }).code, "PLAN_INVALID", "editedKeys の重複");
  assert.equal(P({ rows: [srow(0, "2031-10-01", 1, { editedKeys: "total" })] }).code, "PLAN_INVALID");
  assert.equal(P({ rows: [srow(0, "2031-10-01", 1, { values: null })] }).code, "PLAN_INVALID");
  assert.equal(P({ rows: [srow(0, "2031-10-01", 1, { memo: 5 })] }).code, "PLAN_INVALID");
  assert.equal(P({ rows: [srow(0, "2031-10-01", 1, { form: "C" })] }).code, "PLAN_INVALID");
  assert.equal(P({ rows: [srow(0, "2031-10-01", 1, { form: undefined })] }).code, "PLAN_INVALID");
  assert.equal(P({ rows: [srow(0, "2031-10-01", 1, { cells: FIELDS.map(String) })] }).code, "PLAN_INVALID", "形Aに cells");
  assert.equal(P({ rows: [srow(0, "2031-10-01", 1, { form: "B", cells: ["1"] })] }).code, "PLAN_INVALID", "cells が11個でない");
  // 件数の上限（100件）と、文章の長さ
  const many = (n) => Array.from({ length: n }, (_, i) => srow(i, "2031-10-01", 1, { action: "skip" }));
  assert.equal(t.PL.makeSkinPlan(t.state, skinInput(many(100)), NOW, ["x"]).ok, true);
  assert.equal(t.PL.makeSkinPlan(t.state, skinInput(many(101)), NOW, ["x"]).code, "PLAN_INVALID");
  assert.equal(P({ text: "STUB:" + "x".repeat(500000) }).code, "PLAN_INVALID");
  // 直せるキーは通る（editedKeys は文章との違いと同じ集合）
  const edited = skinPlan(t, [srow(0, "2031-10-01", 1, { values: { ...vals(1), total: "12" }, memo: "直した", date: "2031-10-02", editedKeys: ["total", "memo", "date"], parsed: { date: "2031-10-01", values: { total: "11" }, memo: "架空メモ1" } })]);
  assert.equal(t.PL._planPasteSkin(clone(t.state), edited, NOW).ok, true);
  // 同じ文章の再登録は、すべて登録済みになり、追加するものが無い
  const s1 = withPasted(t, [srow(0, "2031-10-01", 1), srow(1, "2031-10-08", 2)]);
  const again = [srow(0, "2031-10-01", 1, { action: "skip" }), srow(1, "2031-10-08", 2, { action: "skip" })];
  deq(t.PL.classifySkin(s1, again, NOW).map((c) => c.status), ["registered", "registered"]);
  const r = t.PL._planPasteSkin(clone(s1), skinPlan(t, again, s1), NOW);
  assert.equal(r.code, "PLAN_INVALID");
  assert.match(r.message, /追加するものがありません/);
  assert.equal(t.PL._planPasteSkin(clone(s1), skinPlan(t, again.map((x) => ({ ...x, action: "addNew" })), s1), NOW).code, "PLAN_INVALID");
});

test("肌の目印: 連番は空いている最小の番号。同じ内容の2件目（貼り付けの中・直した記録）は :2", () => {
  const t = setup();
  const s1 = withPasted(t, [srow(0, "2031-10-01", 1)]);
  const key1 = s1.skinEntries[2].externalKey;
  assert.match(key1, /:1$/);
  // 直した記録（日付が違う）と同じ目印の行 → addAnother で :2
  s1.skinEntries[2] = { ...s1.skinEntries[2], date: "2031-10-02", updatedAt: "2031-11-01T00:00:00.000Z" };
  const r = t.PL._planPasteSkin(clone(s1), skinPlan(t, [srow(0, "2031-10-01", 1, { action: "addAnother" })], s1), NOW);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.next.skinEntries[3].externalKey, key1.replace(/:1$/, ":2"));
  // 貼り付けの中の同じ日の2件（同じ内容）
  const r2 = runSkin(t, [srow(0, "2031-10-20", 4), srow(1, "2031-10-20", 4, { action: "addAnother" })]);
  assert.equal(r2.ok, true, JSON.stringify(r2));
  const [a, b] = r2.next.skinEntries.slice(2);
  assert.equal(b.externalKey, a.externalKey.replace(/:1$/, ":2"));
  assert.equal(new Set(r2.next.skinEntries.map((e) => e.externalKey).filter(Boolean)).size, 2);
  // CSV（c:）で入れた記録と、日付も内容も同じ行は登録済み（二重にならない）
  const c = clone(t.state);
  const csvRec = { ...skinRec({ id: 3, date: "2031-10-03", ...Object.fromEntries(FIELDS.map((k) => [k, Number(vals(1)[k])])), memo: "架空メモ1" }), source: "import", externalKey: "skinlog:skin:c:2031-10-03:x:0000000000000000:1", legacy: { phase: "unknown" } };
  c.skinEntries.push(csvRec);
  deq(t.PL.classifySkin(c, [srow(0, "2031-10-03", 1)], NOW).map((x) => x.status), ["registered"]);
});

test("前半の日付（priorDates）: 保存データに無くても、前半で扱った日と同じ日は「貼り付けの中に同じ日がある」。追加しないが初期値の区分", () => {
  const t = setup();
  const rows = [srow(0, "2031-10-01", 1), srow(1, "2031-10-08", 2)];
  deq(t.PL.classifySkin(t.state, rows, NOW).map((c) => c.status), ["new", "new"]);
  const cls = t.PL.classifySkin(t.state, rows, NOW, ["2031-10-01"]);
  deq(cls.map((c) => c.status), ["inPaste", "new"]);
  assert.equal(cls[0].priorDate, "2031-10-01");
  assert.equal(cls[0].pasteWith, null);
  deq(cls[0].allowed, ["addAnother", "skip"]);
  // 案：priorDates が違えば expect が違う（STALE_PREVIEW）。addNew は通らず、addAnother は通る
  const plan = skinPlan(t, [srow(0, "2031-10-01", 1, { action: "addAnother" })], t.state, { priorDates: ["2031-10-01"] });
  assert.equal(t.PL._planPasteSkin(clone(t.state), plan, NOW).ok, true);
  assert.equal(t.PL._planPasteSkin(clone(t.state), { ...plan, priorDates: [] }, NOW).code, "STALE_PREVIEW");
  const asNew = skinPlan(t, [srow(0, "2031-10-01", 1)], t.state, { priorDates: ["2031-10-01"] });
  assert.equal(t.PL._planPasteSkin(clone(t.state), asNew, NOW).code, "PLAN_INVALID");
  // 前の行が前半と同じ日でも、保存データに同じ日があれば「同じ日の記録がある」が先
  deq(t.PL.classifySkin(t.state, [srow(0, "2031-09-03", 9)], NOW, ["2031-09-03"]).map((c) => c.status), ["sameDay"]);
  // Placenta も同じ
  const pcls = t.PL.classifyPlacenta(t.state, { productName: PRODUCT, rows: [prow(0, "2031-10-01", 2)], priorDates: ["2031-10-01"] }, NOW);
  assert.equal(pcls[0].status, "inPaste");
  assert.equal(pcls[0].priorDate, "2031-10-01");
});

test("肌の照合: 値・null→0・件数・既存の記録・id・目印・source・override・作成時刻・ほかのキーを1つずつ壊した案を止める", () => {
  const t = setup();
  const plan = skinPlan(t, [srow(0, "2031-10-01", 1), srow(1, "2031-10-08", 2)]);
  const r = t.PL._planPasteSkin(clone(t.state), plan, NOW);
  assert.equal(r.ok, true);
  const good = applied(t.state, r);
  const V = (after) => t.PL.verifyPasteSkin(clone(t.state), clone(after), clone(plan), NOW);
  deq(V(good), []);
  const mut = (f) => {
    const a = clone(good);
    f(a);
    return V(a);
  };
  assert.ok(mut((a) => (a.skinEntries[2].total += 1)).includes("skinValue:0"));
  assert.ok(mut((a) => (a.skinEntries[2].hariUe = 0)).includes("skinValue:0"));
  assert.ok(mut((a) => (a.skinEntries[2].suibun = null)).includes("skinValue:0"));
  assert.ok(mut((a) => (a.skinEntries[3].memo = "")).includes("skinValue:1"));
  assert.ok(mut((a) => (a.skinEntries[2].date = "2031-10-02")).includes("skinValue:0"));
  assert.ok(mut((a) => (a.skinEntries[2].externalKey = "skinlog:skin:p:x")).includes("skinValue:0"));
  assert.ok(mut((a) => (a.skinEntries[2].source = "app")).includes("skinValue:0"));
  assert.ok(mut((a) => (a.skinEntries[2].override = { cycleDay: 3, phase: null })).includes("skinValue:0"));
  assert.ok(mut((a) => (a.skinEntries[2].legacy = { phase: "x" })).includes("skinValue:0"));
  assert.ok(mut((a) => (a.skinEntries[2].createdAt = "2031-01-01T00:00:00.000Z")).includes("skinValue:0"));
  assert.ok(mut((a) => (a.skinEntries[2].updatedAt = "2031-01-01T00:00:00.000Z")).includes("skinValue:0"));
  assert.ok(mut((a) => a.skinEntries.pop()).includes("skinCount"));
  assert.ok(mut((a) => a.skinEntries.push({ ...a.skinEntries[3], id: 9 })).includes("skinCount"));
  assert.ok(mut((a) => (a.skinEntries[3].id = a.skinEntries[2].id)).includes("skinId:1"));
  assert.ok(mut((a) => (a.skinEntries[2].id = 1)).includes("skinId:0"));
  assert.ok(mut((a) => (a.skinEntries[0].total = 99)).includes("skinExisting"), "既存の記録を直した案");
  assert.ok(mut((a) => a.skinEntries.reverse()).length > 0);
  assert.ok(mut((a) => ((a.skinEntries[0].legacy = { phase: "x" }), delete a.skinEntries[0].memo)).includes("skinExisting"));
  assert.ok(mut((a) => (a.cycleEntries[0].endDate = "2031-08-30")).includes("other:cycleEntries"));
  assert.ok(mut((a) => a.placentaEntries.push({ id: 1 })).includes("other:placentaEntries"));
  assert.ok(mut((a) => (a.profile.startDate = "2031-01-01")).includes("other:profile"));
  assert.ok(mut((a) => (a.extraKey = 1)).includes("topKeys"));
  assert.ok(mut((a) => delete a.dayMarks).includes("topKeys"));
  assert.ok(V({ ...good, skinEntries: "x" }).length > 0);
  deq(t.PL.verifyPasteSkin(clone(t.state), null, clone(plan), NOW), ["notObject"]);
  // 照合の関数は、選択が区分に合わない plan を、書く前の内容が正しく見えても通さない
  const badPlan = { ...clone(plan), rows: [{ ...clone(plan.rows[0]), values: { ...plan.rows[0].values, total: "1a" } }] };
  assert.ok(t.PL.verifyPasteSkin(clone(t.state), clone(good), badPlan, NOW).length > 0);
  deq(t.PL.verifyPasteSkin(clone(t.state), clone(good), { kind: "pasteSkin" }, NOW), ["plan"]);
});

// ============ 肌：置き換え（K3） ============

// 置き換える相手を含む状態：09-03 の記録（メモあり・手で直した Day・旧ツールの原値つき）
function replaceState(t) {
  const s = clone(t.state);
  s.skinEntries[0] = { ...s.skinEntries[0], override: { cycleDay: 5, phase: "follicular" }, legacy: { phase: "follicular", phaseOverride: 1, cycleDay: 5 }, source: "import", externalKey: "skinlog:skin:c:2031-09-03:x:0000000000000000:1", memo: "架空メモ旧" };
  s.skinEntries[1] = { ...s.skinEntries[1], hariUe: 0 }; // 0 は「値あり」
  return s;
}

test("肌の置き換え: 変わるのは11項目・メモ・updatedAt だけ。id・date・createdAt・source・externalKey・legacy・override は変わらない。位置も同じ", () => {
  const t = setup();
  const s = replaceState(t);
  const before = clone(s);
  // 今の記録は水分が 54・メモ「架空メモ旧」。新しい行は水分もメモも空 → 消える
  const row = srow(0, "2031-09-03", 7, { values: { ...vals(7), suibun: "" }, memo: "" });
  const rep = replaceFor(t, s, row);
  deq(rep.cleared.slice().sort(), ["memo", "suibun"]);
  const plan = skinPlan(t, [rep, srow(1, "2031-10-08", 2)], s);
  const base = clone(s);
  const r = t.PL._planPasteSkin(base, plan, NOW);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(JSON.stringify(base), JSON.stringify(before), "base は書き換えない");
  assert.equal(r.next.skinEntries.length, 3);
  const [old0, old1, added] = r.next.skinEntries;
  deq(old1, before.skinEntries[1]);
  assert.equal(added.id, 3);
  assert.equal(added.source, "import");
  assert.equal(old0.id, 1);
  const changedKeys = Object.keys(old0).filter((k) => JSON.stringify(old0[k]) !== JSON.stringify(before.skinEntries[0][k])).sort();
  deq(changedKeys, [...FIELDS, "memo", "updatedAt"].filter((k) => JSON.stringify(old0[k]) !== JSON.stringify(before.skinEntries[0][k])).sort());
  for (const k of ["id", "date", "createdAt", "source", "externalKey", "legacy", "override"]) assert.equal(JSON.stringify(old0[k]), JSON.stringify(before.skinEntries[0][k]), k);
  assert.equal(old0.updatedAt, NOW_ISO);
  assert.equal(old0.suibun, null);
  assert.equal(old0.memo, "");
  assert.equal(old0.total, 17);
  assert.equal(r.result.replaced, 1);
  assert.equal(r.result.added, 1);
  deq(r.result.replacedRows[0].cleared.slice().sort(), ["memo", "suibun"]);
  assert.equal(r.result.replacedRows[0].before.suibun, 54);
  assert.equal(r.result.replacedRows[0].before.memo, "架空メモ旧");
  assert.equal(r.result.replacedRows[0].after.suibun, null);
  deq(r.result.tally, { rows: 2, registered: { added: 1, replaced: 1 }, notAdded: { total: 0, byReason: {} }, notRegistered: 0 });
  deq(r.result.counts, { skinBefore: 2, skinAfter: 3 });
  // 照合は合格し、全体が Backup の検査を通る
  const after = applied(s, r);
  deq(t.PL.verifyPasteSkin(clone(s), after, clone(plan), NOW), []);
  assert.equal(t.env.Backup.selfCheck(t.env.Backup.serialize(after)).ok, true);
});

test("肌の置き換え: 置き換えだけの案も通る（追加が無くてもよい）。0 は「値あり」なので、空になれば消える項目に出る", () => {
  const t = setup();
  const s = replaceState(t);
  // 02番目（09-26）の上顔ハリは 0。新しい行は上顔ハリが空 → 消える
  const row = srow(0, "2031-09-26", 5, { values: { ...vals(5), hariUe: "" } });
  const final = t.PL._skinFinal(row, NOW);
  deq(t.PL.clearedKeys(s.skinEntries[1], final), ["hariUe", "memo"].filter((k) => k === "hariUe" || (final.memo === "" && s.skinEntries[1].memo !== "")));
  assert.ok(t.PL.clearedKeys(s.skinEntries[1], final).includes("hariUe"));
  const rep = replaceFor(t, s, row);
  const r = runSkin(t, [rep], s);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.result.added, 0);
  assert.equal(r.result.replaced, 1);
  assert.equal(r.next.skinEntries[1].hariUe, null);
  // 今も空だった項目は、消える項目に出ない
  assert.equal(t.PL.clearedKeys({ ...s.skinEntries[1], shimi: null }, { values: { ...final.values, shimi: null }, memo: "x" }).includes("shimi"), false);
});

test("肌の置き換え: 確認（confirmed）・消える項目（cleared）・相手（target）の検査。足りなくても多くても断り、順番だけ違うのは通る", () => {
  const t = setup();
  const s = replaceState(t);
  const row = srow(0, "2031-09-03", 7, { values: { ...vals(7), suibun: "" }, memo: "" });
  const rep = replaceFor(t, s, row);
  const filler = srow(1, "2031-10-08", 2);
  const P = (r, state = s) => t.PL._planPasteSkin(clone(state), withExpect(t, rawSkinPlan([r, filler]), state), NOW);
  assert.equal(P(rep).ok, true);
  assert.equal(P({ ...rep, cleared: rep.cleared.slice().reverse() }).ok, true, "順番だけ違う cleared");
  assert.equal(P({ ...rep, cleared: ["memo"] }).code, "PLAN_INVALID", "足りない");
  assert.equal(P({ ...rep, cleared: [...rep.cleared, "shimi"] }).code, "PLAN_INVALID", "多い");
  assert.equal(P({ ...rep, cleared: ["memo", "kime"] }).code, "PLAN_INVALID", "別の項目");
  assert.equal(P({ ...rep, cleared: [...rep.cleared, rep.cleared[0]] }).code, "PLAN_INVALID", "重複");
  assert.equal(P({ ...rep, cleared: [] }).code, "PLAN_INVALID");
  assert.equal(P({ ...rep, confirmed: rep.confirmed + " " }).code, "PLAN_INVALID");
  assert.equal(P({ ...rep, confirmed: "" }).code, "PLAN_INVALID");
  // 確認したあとで、新しい値を変えると外れる（確認は最終の値に結びつく）
  const changedValue = { ...rep, values: { ...rep.values, total: "55" }, editedKeys: ["total"], parsed: undefined };
  assert.equal(t.PL._planPasteSkin(clone(s), withExpect(t, rawSkinPlan([{ ...changedValue, parsed: { values: { total: "17" } } }, filler]), s), NOW).code, "PLAN_INVALID");
  // 確認したあとで、今の記録が変わると外れる（STALE_PREVIEW。区分が変わった扱い）
  const s2 = clone(s);
  s2.skinEntries[0] = { ...s2.skinEntries[0], total: 60, updatedAt: "2031-11-01T00:00:00.000Z" };
  assert.equal(t.PL._planPasteSkin(clone(s2), withExpect(t, rawSkinPlan([rep, filler]), s), NOW).code, "STALE_PREVIEW");
  // 相手：別の日の記録・存在しない記録・createdAt や updatedAt が違う記録
  const other = replaceFor(t, s, row, s.skinEntries[1]);
  assert.equal(P(other).code, "PLAN_INVALID", "別の日の記録を target にし、正しい confirmed を付けても断る");
  assert.equal(P({ ...rep, target: { ...rep.target, id: 99 } }).code, "PLAN_INVALID");
  assert.equal(P({ ...rep, target: { ...rep.target, createdAt: "2031-01-02T00:00:00.000Z" } }).code, "PLAN_INVALID");
  assert.equal(P({ ...rep, target: { ...rep.target, updatedAt: "2031-01-02T00:00:00.000Z" } }).code, "PLAN_INVALID");
  // 今の保存データに同じ id・createdAt・updatedAt が2件ある → ちょうど1件でないので断る
  const dup = clone(s);
  dup.skinEntries.push({ ...dup.skinEntries[0] });
  assert.equal(P(rep, dup).code === "STALE_PREVIEW" || P(rep, dup).code === "PLAN_INVALID", true);
  const dupPlan = withExpect(t, rawSkinPlan([rep, filler]), dup);
  assert.equal(t.PL._planPasteSkin(clone(dup), dupPlan, NOW).code, "PLAN_INVALID", "相手が2件ある");
});

test("肌の置き換え: 同じ相手に2行は不可。登録済みの行の相手は選べない。作成時刻が確定の時刻と同じ記録は置き換えない。emptyAll は置き換えに使えない", () => {
  const t = setup();
  const s = replaceState(t);
  const a = srow(0, "2031-09-03", 7);
  const b = srow(1, "2031-09-03", 8);
  assert.equal(runSkin(t, [replaceFor(t, s, a), replaceFor(t, s, b)], s).code, "PLAN_INVALID", "同じ相手に2行");
  // 2行目は「貼り付けの中に同じ日がある」ではなく、同じ日の記録があるので置き換えを選べる区分だが、相手は1行だけ
  assert.equal(runSkin(t, [replaceFor(t, s, a), { ...b, action: "addAnother" }], s).ok, true);
  // 登録済みの行（09-26 の記録と同じ内容）の相手は、別の行でも置き換えられない：同じ日のもう1件を作る
  const s2 = clone(s);
  s2.skinEntries.push(skinRec({ id: 3, date: "2031-09-26", total: 70, memo: "架空メモ別" }));
  const same = srow(0, "2031-09-26", 0, { values: Object.fromEntries(FIELDS.map((k, i) => [k, String(i === 0 ? 62 : i === 10 ? 0 : [33, 51, 52, 53, 54, 55, 56, 57, 58][i - 1])])), memo: "架空メモ00" }); // replaceState で上顔ハリを 0 にしてある
  deq(t.PL.classifySkin(s2, [same], NOW).map((c) => c.status), ["registered"]);
  const diff = srow(1, "2031-09-26", 9);
  const clsX = t.PL.classifySkin(s2, [same, diff], NOW);
  assert.equal(clsX[1].status, "sameDay");
  const repRegistered = replaceFor(t, s2, diff, s2.skinEntries[1]); // 登録済みの行が指す記録（id 2）
  assert.equal(runSkin(t, [{ ...same, action: "skip" }, repRegistered], s2).code, "PLAN_INVALID");
  const repOther = replaceFor(t, s2, diff, s2.skinEntries[2]); // 別の記録（id 3）なら通る
  assert.equal(runSkin(t, [{ ...same, action: "skip" }, repOther], s2).ok, true);
  // 作成時刻が確定の時刻と同じ記録は、置き換えない（編集済みと見分けられなくなる）
  const s3 = clone(s);
  s3.skinEntries[0] = { ...s3.skinEntries[0], createdAt: NOW_ISO, updatedAt: NOW_ISO };
  assert.equal(runSkin(t, [replaceFor(t, s3, a)], s3).code, "PLAN_INVALID");
  // emptyAll は、追加なら通るが、置き換えには使えない。項目ごとに「空にする」を認めれば通る
  const blank = { ...vals(7), suibun: "" };
  const unread = (resolution) => ({ kind: "unread", key: "suibun", raw: "xx", resolution });
  const withIssue = (resolution, action) => srow(0, "2031-09-03", 7, { values: blank, issues: [unread(resolution)], action });
  assert.equal(runSkin(t, [withIssue("emptyAll", "addAnother")], s).ok, true);
  assert.equal(runSkin(t, [replaceFor(t, s, withIssue("emptyAll"))], s).code, "PLAN_INVALID");
  assert.equal(runSkin(t, [replaceFor(t, s, withIssue(null))], s).code, "PLAN_INVALID", "未解決のまま");
  assert.equal(runSkin(t, [replaceFor(t, s, withIssue("empty"))], s).ok, true);
});

test("肌の置き換え: あとで直した・日付違いの行は、同じ日の記録があるときだけ置き換えを選べる。相手は同じ日の記録", () => {
  const t = setup();
  let s = withPasted(t, [srow(0, "2031-10-01", 1)]); // id 3（09-03・09-26 のほかに 10-01）
  s.skinEntries[2] = { ...s.skinEntries[2], date: "2031-10-02", updatedAt: "2031-11-01T00:00:00.000Z" };
  s.skinEntries.push(skinRec({ id: 4, date: "2031-10-01", total: 41, memo: "架空メモ手入力" })); // 10-01 に別の記録
  const edited = srow(0, "2031-10-01", 1); // 目印は直した記録と同じ（あとで直した）。同じ日の記録（id 4）もある
  const cls = t.PL.classifySkin(s, [edited], NOW)[0];
  assert.equal(cls.status, "edited");
  assert.ok(cls.allowed.includes("replace"));
  deq(cls.sameDays.map((x) => x.id), [4]);
  const rep = replaceFor(t, s, edited, s.skinEntries[3]);
  assert.equal(runSkin(t, [rep], s).ok, true);
  // 直した記録（id 3、10-02）は日付が違うので相手にできない
  assert.equal(runSkin(t, [replaceFor(t, s, edited, s.skinEntries[2])], s).code, "PLAN_INVALID");
  // 日付違いの行：内容が同じ別の日の記録があり、同じ日の記録（id 4）もある
  const shifted = srow(0, "2031-10-01", 1, { memo: "架空メモ1" });
  s.skinEntries[3] = { ...s.skinEntries[3], date: "2031-10-05" }; // id 4 を動かして、10-01 に同じ日の記録が無い状態にする
  const cls2 = t.PL.classifySkin(s, [shifted], NOW)[0];
  assert.equal(cls2.status, "edited");
  assert.equal(cls2.allowed.includes("replace"), false, "同じ日の記録が無ければ、置き換えは選べない");
});

test("肌の置き換え: 照合は、変えてはいけないものが変わった案・別の記録が変わった案・並べ替えた案を止める", () => {
  const t = setup();
  const s = replaceState(t);
  const row = srow(0, "2031-09-03", 7, { values: { ...vals(7), suibun: "" }, memo: "" });
  const rep = replaceFor(t, s, row);
  const plan = skinPlan(t, [rep, srow(1, "2031-10-08", 2)], s);
  const r = t.PL._planPasteSkin(clone(s), plan, NOW);
  const good = applied(s, r);
  const V = (after) => t.PL.verifyPasteSkin(clone(s), clone(after), clone(plan), NOW);
  deq(V(good), []);
  const mut = (f) => {
    const a = clone(good);
    f(a);
    return V(a);
  };
  for (const k of ["legacy", "override", "externalKey", "createdAt", "source", "date"]) {
    assert.ok(mut((a) => (a.skinEntries[0][k] = "x")).includes("skinReplace:0"), k);
  }
  assert.ok(mut((a) => (a.skinEntries[0].total = 99)).includes("skinReplace:0"));
  assert.ok(mut((a) => (a.skinEntries[0].updatedAt = "2031-01-01T00:00:00.000Z")).includes("skinReplace:0"));
  assert.ok(mut((a) => (a.skinEntries[0].suibun = 54)).length > 0, "消えるはずの項目が残った案");
  assert.ok(mut((a) => (a.skinEntries[0].id = 9)).length > 0);
  assert.ok(mut((a) => (a.skinEntries[1].total = 1)).includes("skinExisting"), "別の記録が変わった案");
  assert.ok(mut((a) => a.skinEntries.splice(1, 1)).length > 0, "別の記録が消えた案");
  assert.ok(mut((a) => a.skinEntries.reverse()).length > 0);
  // 置き換える行が、追加として書かれた案（相手が前のまま）
  const asAdd = clone(s);
  asAdd.skinEntries.push({ ...clone(r.next.skinEntries[0]), id: 3 });
  assert.ok(V(asAdd).length > 0);
});

// ============ Placenta：追加（同じ日は2択。置き換えは作らない：K5） ============

test("Placenta の追加: addNew と skip。時刻なしは null・source import・legacyCycle なし。今ある記録は変わらず、合計本数が増える", () => {
  const t = setup((s) => {
    s.placentaEntries = [{ id: 1, date: "2031-09-01", time: "21:30", productName: "別の架空剤", ampoules: 2, memo: "架空メモa", source: "app", externalKey: null, createdAt: "2031-09-01T00:00:00.000Z", updatedAt: "2031-09-01T00:00:00.000Z" }];
  });
  const rows = [prow(0, "2031-10-01", 2), prow(1, "2031-10-08", 3, { memo: "" }), prow(2, "2031-10-15", 4, { action: "skip" })];
  const plan = placentaPlan(t, rows);
  const planSnap = JSON.stringify(plan);
  const base = clone(t.state);
  const snap = JSON.stringify(base);
  const r = t.PL._planPastePlacenta(base, plan, NOW);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(JSON.stringify(base), snap);
  assert.equal(JSON.stringify(plan), planSnap);
  deq(Object.keys(r.next), ["placentaEntries"]);
  assert.equal(r.next.placentaEntries.length, 3);
  deq(r.next.placentaEntries[0], t.state.placentaEntries[0]);
  const a = r.next.placentaEntries[1];
  assert.equal(a.id, 2);
  assert.equal(a.time, null);
  assert.equal(a.productName, PRODUCT);
  assert.equal(a.ampoules, 2);
  assert.equal(a.source, "import");
  assert.equal("legacyCycle" in a, false);
  assert.equal(a.createdAt, NOW_ISO);
  assert.equal(a.updatedAt, NOW_ISO);
  assert.match(a.externalKey, /^skinlog:pla:p:2031-10-01:2:[0-9a-f]{16}:1$/);
  assert.equal(t.env.get("PlacentaLogic").EXTERNAL_KEY_PATTERN.test(a.externalKey), true);
  deq(r.result.counts, { before: 1, after: 3 });
  deq(r.result.ampoules, { before: 2, after: 7 });
  deq(r.result.skipped, { new: 1 });
  deq(r.result.tally, { rows: 3, registered: { added: 2, replaced: 0 }, notAdded: { total: 1, byReason: { new: 1 } }, notRegistered: 0 });
  const after = applied(t.state, r);
  deq(t.PL.verifyPastePlacenta(clone(t.state), after, clone(plan), NOW), []);
  assert.equal(t.env.Backup.selfCheck(t.env.Backup.serialize(after)).ok, true);
});

test("Placenta の薬剤名: 文字列でない・空・空白だけなら断り、既定の「ラエンネック」を入れない", () => {
  const t = setup();
  const rows = [prow(0, "2031-10-01", 2)];
  for (const name of [undefined, null, "", "   ", 5, {}, "あ".repeat(501)]) {
    const plan = rawPlacentaPlan(rows, { productName: name });
    assert.equal(t.PL._planPastePlacenta(clone(t.state), plan, NOW).code, "PLAN_INVALID", String(name));
    assert.equal(t.PL.makePlacentaPlan(t.state, { productName: name, text: plan.text, rows: plan.rows }, NOW, ["x"]).code, "PLAN_INVALID");
  }
  const r = runPlacenta(t, rows, "  架空剤  ");
  assert.equal(r.ok, true);
  assert.equal(r.next.placentaEntries[0].productName, "架空剤");
  assert.ok(!r.next.placentaEntries.some((e) => e.productName === "ラエンネック"));
});

test("Placenta の区分: 登録済み（時刻も同じ）・薬剤名だけ違う同じ日・あとで直した・読めない行・直すまで追加できない・貼り付けの中・新規", () => {
  const entry = (id, o = {}) => ({ id, date: "2031-09-10", time: "21:30", productName: PRODUCT, ampoules: 2, memo: "架空メモ1", source: "app", externalKey: null, createdAt: "2031-09-10T00:00:00.000Z", updatedAt: "2031-09-10T00:00:00.000Z", ...o });
  const t = setup((s) => {
    s.placentaEntries = [entry(1), entry(2, { date: "2031-09-20", productName: "別の架空剤", memo: "" })];
  });
  const base = [prow(0, "2031-09-10", 2, { memo: "架空メモ1", time: "21:30" })];
  // 貼り付けで足して、あとで本数を直す
  const s1 = clone(t.state);
  const added = runPlacenta(t, [prow(0, "2031-10-01", 3, { memo: "" })]);
  s1.placentaEntries = added.next.placentaEntries.map((e) => (e.id === 3 ? { ...e, ampoules: 4, updatedAt: "2031-11-01T00:00:00.000Z" } : e));
  const rows = [
    base[0], // 登録済み（時刻も同じ）
    prow(1, "2031-09-20", 2, { memo: "", time: "21:30" }), // 薬剤名だけ違う同じ日
    prow(2, "2031-10-01", 3, { memo: "" }), // 直した記録の目印と同じ
    prow(3, "2031-10-10", null, { problem: "本数が読めません" }),
    prow(4, "2031-10-11", 0),
    prow(5, "2031-10-12", 100),
    prow(6, "2031-10-13", 2.5),
    prow(7, "2031-11-17", 2),
    prow(8, "2031-10-14", 2, { memo: "あ".repeat(501) }),
    prow(9, "2031-10-20", 2),
    prow(10, "2031-10-20", 3),
    prow(11, "2031-10-25", 1),
  ].map((r) => ({ ...r, action: "skip" }));
  const plan = { kind: "pastePlacenta", baselines: ["x"], productName: PRODUCT, rows, expect: "x" };
  const cls = t.PL.classifyPlacenta(s1, plan, NOW);
  deq(cls.map((c) => c.status), ["registered", "sameDay", "edited", "unreadable", "blocked", "blocked", "blocked", "blocked", "blocked", "new", "inPaste", "new"]);
  assert.equal(cls[0].counterparts[0].id, 1);
  assert.equal(cls[10].pasteWith, 9);
  // 薬剤名を変えると、登録済みだった行は同じ日になり、同じ日だった行は登録済みになる
  const other = t.PL.classifyPlacenta(s1, { ...plan, productName: "別の架空剤" }, NOW).map((c) => c.status);
  assert.equal(other[0], "sameDay");
  assert.equal(other[1], "registered");
  // 相手の薬剤名と時刻を行に出す
  deq(cls[1].details, [{ id: 2, productName: "別の架空剤", time: "21:30", ampoules: 2 }]);
});

test("Placenta の区分 × 選択: 同じ日は2択だけ。replace は、どの区分でも、正しい target・confirmed があっても断る", () => {
  const entry = (id, o = {}) => ({ id, date: "2031-09-10", time: null, productName: PRODUCT, ampoules: 2, memo: "架空メモ1", source: "app", externalKey: null, createdAt: "2031-09-10T00:00:00.000Z", updatedAt: "2031-09-10T00:00:00.000Z", ...o });
  const t = setup((s) => (s.placentaEntries = [entry(1), entry(2, { date: "2031-09-20", memo: "" })]));
  const s1 = clone(t.state);
  const cases = {
    registered: [prow(0, "2031-09-10", 2, { memo: "架空メモ1" })],
    unreadable: [prow(0, "2031-10-10", null, { problem: "x" })],
    blocked: [prow(0, "2031-10-11", 0)],
    new: [prow(0, "2031-10-10", 2)],
    sameDay: [prow(0, "2031-09-20", 5)],
    inPaste: [prow(0, "2031-10-20", 2), prow(1, "2031-10-20", 3)],
  };
  const allowed = { registered: ["skip"], unreadable: ["skip"], blocked: ["skip"], new: ["addNew", "skip"], sameDay: ["addAnother", "skip"], inPaste: ["addAnother", "skip"] };
  const mk = (all) => {
    const plan = rawPlacentaPlan(all);
    plan.expect = t.PL.placentaExpect(s1, { ...plan, rows: all.map((r) => ({ ...r, action: r.action === "replace" ? "skip" : r.action })) }, NOW);
    return plan;
  };
  for (const [status, rows] of Object.entries(cases)) {
    for (const action of ["addNew", "addAnother", "skip", "replace"]) {
      const tested = rows.map((r, i) => (i === rows.length - 1 ? { ...r, action } : r));
      const all = [...tested, prow(rows.length, "2031-10-25", 3)];
      const res = t.PL._planPastePlacenta(clone(s1), mk(all), NOW);
      if (action === "replace") assert.equal(res.code, "PLAN_INVALID", `${status}×replace`);
      else if (allowed[status].includes(action)) assert.equal(res.ok, true, `${status}×${action}: ${JSON.stringify(res)}`);
      else assert.equal(res.code, "PLAN_INVALID", `${status}×${action}`);
    }
  }
  // 正しい target・confirmed を付けても断る。skip・追加の行に付けても断る。form・cells・issues・cleared も断る
  const same = prow(0, "2031-09-20", 5, { action: "replace", target: { id: 2, createdAt: entry(2).createdAt, updatedAt: entry(2).updatedAt }, confirmed: "x", cleared: [] });
  const make = (row) => t.PL._planPastePlacenta(clone(s1), mk([row, prow(1, "2031-10-25", 3)]), NOW);
  assert.equal(make(same).code, "PLAN_INVALID");
  for (const extra of [{ target: null }, { confirmed: null }, { cleared: [] }, { form: "A" }, { cells: [] }, { issues: [] }]) {
    assert.equal(make({ ...prow(0, "2031-09-20", 5, { action: "addAnother" }), ...extra }).code, "PLAN_INVALID", JSON.stringify(extra));
    assert.equal(make({ ...prow(0, "2031-09-20", 5, { action: "skip" }), ...extra }).code, "PLAN_INVALID", JSON.stringify(extra));
  }
  // editedKeys が空でない・problem の形・time の形・columnCheck
  assert.equal(make(prow(0, "2031-10-10", 2, { editedKeys: ["ampoules"] })).code, "PLAN_INVALID");
  assert.equal(make(prow(0, "2031-10-10", 2, { problem: 5 })).code, "PLAN_INVALID");
  assert.equal(make({ ...prow(0, "2031-10-10", 2), problem: undefined }).code, "PLAN_INVALID");
  assert.equal(make({ ...prow(0, "2031-10-10", 2), time: 5 }).code, "PLAN_INVALID");
  const withCheck = { ...placentaPlan(t, [prow(0, "2031-10-10", 2)], PRODUCT, s1), columnCheck: null };
  assert.equal(t.PL._planPastePlacenta(clone(s1), withCheck, NOW).code, "PLAN_INVALID");
  // 文字・形・件数
  assert.equal(t.PL.makePlacentaPlan(s1, { productName: PRODUCT, text: placentaText([]), rows: [] }, NOW, ["x"]).code, "PLAN_INVALID");
  assert.equal(t.PL.makePlacentaPlan(s1, { productName: PRODUCT, rows: [prow(0, "2031-10-10", 2)] }, NOW, ["x"]).code, "PLAN_INVALID", "文章が無い");
  const many = Array.from({ length: 101 }, (_, i) => prow(i, "2031-10-10", 2, { action: "skip" }));
  assert.equal(t.PL.makePlacentaPlan(s1, { productName: PRODUCT, text: placentaText(many), rows: many }, NOW, ["x"]).code, "PLAN_INVALID");
});

test("Placenta: 「別に追加」しても今ある記録は1文字も変わらない。同じ日の記録がある行の追加。STALE_PREVIEW", () => {
  const rec = { id: 1, date: "2031-09-10", time: "08:00", productName: "別の架空剤", ampoules: 2, memo: "架空メモ1", source: "app", externalKey: null, createdAt: "2031-09-10T00:00:00.000Z", updatedAt: "2031-09-10T00:00:00.000Z" };
  const t = setup((s) => (s.placentaEntries = [rec]));
  const row = prow(0, "2031-09-10", 2, { memo: "架空メモ1", action: "addAnother" }); // 薬剤名だけ違う
  const plan = placentaPlan(t, [row]);
  const r = t.PL._planPastePlacenta(clone(t.state), plan, NOW);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(JSON.stringify(r.next.placentaEntries[0]), JSON.stringify(rec));
  assert.equal(r.next.placentaEntries[1].productName, PRODUCT);
  // 確認のあとで記録が増えた
  const changed = clone(t.state);
  changed.placentaEntries.push({ ...rec, id: 2, productName: PRODUCT });
  assert.equal(t.PL._planPastePlacenta(changed, plan, NOW).code, "STALE_PREVIEW");
  // 薬剤名を変えると expect が違う
  assert.equal(t.PL._planPastePlacenta(clone(t.state), { ...plan, productName: "別の架空剤" }, NOW).code, "STALE_PREVIEW");
});

test("Placenta の目印の連番と、直した記録・CSV の記録との重複", () => {
  const t = setup();
  const s1 = clone(t.state);
  const first = runPlacenta(t, [prow(0, "2031-10-01", 2)]);
  s1.placentaEntries = first.next.placentaEntries.map((e) => ({ ...e, ampoules: 3, updatedAt: "2031-11-01T00:00:00.000Z" }));
  const r = runPlacenta(t, [prow(0, "2031-10-01", 2, { action: "addAnother" })], PRODUCT, s1);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.next.placentaEntries[1].externalKey, /:2$/);
  // CSV（c:）で入れた記録の目印と、日付・本数・メモが同じなら、薬剤名が違っても「同じ日」。同じ薬剤名なら登録済み
  const hash = t.env.get("PlacentaLogic")._hash("架空メモ0");
  const c = clone(t.state);
  c.placentaEntries = [{ id: 1, date: "2031-10-03", time: null, productName: PRODUCT, ampoules: 2, memo: "架空メモ0", source: "import", externalKey: `skinlog:pla:c:2031-10-03:2:${hash}:1`, createdAt: "2031-01-01T00:00:00.000Z", updatedAt: "2031-01-01T00:00:00.000Z", legacyCycle: { day: null, phase: "" } }];
  deq(t.PL.classifyPlacenta(c, { productName: PRODUCT, rows: [prow(0, "2031-10-03", 2, { memo: "架空メモ0" })] }, NOW).map((x) => x.status), ["registered"]);
  deq(t.PL.classifyPlacenta(c, { productName: "別の架空剤", rows: [prow(0, "2031-10-03", 2, { memo: "架空メモ0" })] }, NOW).map((x) => x.status), ["sameDay"]);
  // CSV の記録を後で直した（本数が違う）→ 目印の内容と同じ行は「あとで直した記録がある」
  c.placentaEntries[0] = { ...c.placentaEntries[0], ampoules: 5, updatedAt: "2031-11-02T00:00:00.000Z" };
  deq(t.PL.classifyPlacenta(c, { productName: "別の架空剤", rows: [prow(0, "2031-10-03", 2, { memo: "架空メモ0" })] }, NOW).map((x) => x.status), ["edited"]);
});

// ============ Placenta：時刻（K7） ============

test("Placenta の時刻: 有効な時刻は保存し、無ければ null（今の時刻も 00:00 も入れない）。目印に時刻は入らない", () => {
  const t = setup();
  const rows = [prow(0, "2031-10-01", 2, { time: "21:30" }), prow(1, "2031-10-02", 3, { time: "09:30" }), prow(2, "2031-10-03", 1, { time: "00:00" }), prow(3, "2031-10-04", 1, { time: "23:59" }), prow(4, "2031-10-05", 2)];
  const r = runPlacenta(t, rows);
  assert.equal(r.ok, true, JSON.stringify(r));
  deq(r.next.placentaEntries.map((e) => e.time), ["21:30", "09:30", "00:00", "23:59", null]);
  assert.ok(r.next.placentaEntries.every((e) => !e.externalKey.includes("21:30") && !e.externalKey.includes(":30:") && e.externalKey.length < 80));
  // 同じ日・本数・メモで時刻だけ違う2件は、連番で分かれる（addAnother）
  const r2 = runPlacenta(t, [prow(0, "2031-10-01", 2, { time: "08:00", memo: "架空メモ" }), prow(1, "2031-10-01", 2, { time: "21:30", memo: "架空メモ", action: "addAnother" })]);
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.match(r2.next.placentaEntries[0].externalKey, /:1$/);
  assert.match(r2.next.placentaEntries[1].externalKey, /:2$/);
  assert.equal(r2.next.placentaEntries[0].externalKey.replace(/:\d+$/, ""), r2.next.placentaEntries[1].externalKey.replace(/:\d+$/, ""));
  // 照合は時刻も比べる
  const plan = placentaPlan(t, [prow(0, "2031-10-01", 2, { time: "21:30" })]);
  const good = applied(t.state, t.PL._planPastePlacenta(clone(t.state), plan, NOW));
  deq(t.PL.verifyPastePlacenta(clone(t.state), good, clone(plan), NOW), []);
  const bad = clone(good);
  bad.placentaEntries[0].time = null;
  assert.ok(t.PL.verifyPastePlacenta(clone(t.state), bad, clone(plan), NOW).includes("placentaValue:0"));
  bad.placentaEntries[0].time = "21:31";
  assert.ok(t.PL.verifyPastePlacenta(clone(t.state), bad, clone(plan), NOW).includes("placentaValue:0"));
});

test("Placenta の時刻: 無効な時刻の行は、時刻だけ落として登録しない。理由つきの読めない行（skip）か、直接渡せば断る", () => {
  const t = setup();
  // 解析が「時刻が正しくありません」と読めない行にした行は、skip だけ
  for (const time of ["25:00", "24:00", "21:60"]) {
    const row = prow(0, "2031-10-01", 2, { time: null, problem: `時刻が正しくありません：${time}` });
    assert.equal(t.PL.classifyPlacenta(t.state, { productName: PRODUCT, rows: [row] }, NOW)[0].status, "unreadable");
    assert.equal(runPlacenta(t, [row]).code, "PLAN_INVALID", "追加は断る");
    assert.equal(runPlacenta(t, [{ ...row, action: "skip" }, prow(1, "2031-10-08", 3)]).ok, true, "ほかの行は進められる");
  }
  // 無効な時刻のまま、problem なしで直接渡した案は、区分が「直すまで追加できない」。読み直しとも合わない
  for (const time of ["25:00", "24:00", "21:60", "9:30", "21:30:00", "午後9:30", "", "21:30-22:00"]) {
    const row = prow(0, "2031-10-01", 2, { time });
    assert.equal(t.PL.classifyPlacenta(t.state, { productName: PRODUCT, rows: [row] }, NOW)[0].status, time === "" ? "blocked" : "blocked", time);
    assert.equal(runPlacenta(t, [row]).code, "PLAN_INVALID", time);
    // 解析の結果が違う（読み直しは時刻なし）のに、時刻つきの案を渡す
    const lie = prow(0, "2031-10-01", 2, { time: "21:30", parsed: { time: null } });
    assert.equal(t.PL._planPastePlacenta(clone(t.state), withPlacentaExpect(t, rawPlacentaPlan([lie])), NOW).code, "PLAN_INVALID");
  }
});
const withPlacentaExpect = (t, plan, state = t.state) => ({ ...plan, expect: t.PL.placentaExpect(state, plan, NOW) });

test("Placenta の時刻と同じ日（§4-4 の表）: 時刻のほかが同じでも、時刻が違えば登録済みにしない。同じ日の記録がある（初期値は追加しない）", () => {
  const rec = (time) => ({ id: 1, date: "2031-09-10", time, productName: PRODUCT, ampoules: 2, memo: "架空メモ1", source: "app", externalKey: null, createdAt: "2031-09-10T00:00:00.000Z", updatedAt: "2031-09-10T00:00:00.000Z" });
  const row = (time, o = {}) => prow(0, "2031-09-10", 2, { memo: "架空メモ1", time, ...o });
  const status = (existing, time) => {
    const t = setup((s) => (s.placentaEntries = existing === undefined ? [] : [rec(existing)]));
    const c = t.PL.classifyPlacenta(t.state, { productName: PRODUCT, rows: [row(time)] }, NOW)[0];
    return { status: c.status, notes: c.timeNotes.map((n) => n.kind), allowed: c.allowed, details: c.details };
  };
  assert.equal(status(null, null).status, "registered");
  assert.equal(status("21:30", "21:30").status, "registered");
  const a = status(null, "21:30");
  assert.equal(a.status, "sameDay");
  deq(a.notes, ["existingNoTime"]);
  const b = status("21:30", null);
  assert.equal(b.status, "sameDay");
  deq(b.notes, ["rowNoTime"]);
  const c = status("09:30", "21:30");
  assert.equal(c.status, "sameDay");
  deq(c.notes, ["differs"]);
  deq(c.details, [{ id: 1, productName: PRODUCT, time: "09:30", ampoules: 2 }]);
  for (const x of [a, b, c]) deq(x.allowed, ["addAnother", "skip"]);
  // 登録済みの再貼り付けは追加できない。時刻だけ違う行は、初期値の「追加しない」のまま、本人が選べば追加できる
  const t = setup((s) => (s.placentaEntries = [rec("21:30")]));
  assert.equal(runPlacenta(t, [row("21:30", { action: "addAnother" })]).code, "PLAN_INVALID", "登録済み");
  assert.equal(runPlacenta(t, [row("08:00")]).code, "PLAN_INVALID", "addNew は通らない（新規ではない）");
  const added = runPlacenta(t, [row("08:00", { action: "addAnother" })]);
  assert.equal(added.ok, true, JSON.stringify(added));
  deq(added.next.placentaEntries.map((e) => e.time), ["21:30", "08:00"]);
  // 今ある時刻なしの記録に、時刻を書き足さない
  const none = setup((s) => (s.placentaEntries = [rec(null)]));
  const r = runPlacenta(none, [row("21:30", { action: "addAnother" })]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.next.placentaEntries[0].time, null);
  deq(r.next.placentaEntries[0], none.state.placentaEntries[0]);
  // 貼り付けの中の時刻違いの同じ日は、2件目が「貼り付けの中に同じ日がある」（初期値は追加しない）
  const inPaste = setup();
  deq(inPaste.PL.classifyPlacenta(inPaste.state, { productName: PRODUCT, rows: [row("08:00"), row("21:30", { rowId: 1 })] }, NOW).map((x) => x.status), ["new", "inPaste"]);
});

test("Placenta の時刻: 時刻だけ直した記録は「同じ日の記録がある」。取り消しは時刻を見ず、時刻だけ直した記録は残る", () => {
  const t = setup();
  const r0 = runPlacenta(t, [prow(0, "2031-10-01", 2, { time: "08:00" }), prow(1, "2031-10-08", 3, { time: "21:30" }), prow(2, "2031-10-15", 4)]);
  const s1 = applied(t.state, r0);
  // 10-08 の時刻だけを直した（updatedAt が変わる）
  s1.placentaEntries = s1.placentaEntries.map((e) => (e.date === "2031-10-08" ? { ...e, time: "22:00", updatedAt: "2031-11-05T00:00:00.000Z" } : e));
  const again = [prow(0, "2031-10-08", 3, { time: "21:30" })];
  const c = t.PL.classifyPlacenta(s1, { productName: PRODUCT, rows: again.map((r) => ({ ...r, memo: "架空メモ1" })) }, NOW)[0];
  assert.equal(c.status, "sameDay", "時刻だけ直した記録は『あとで直した』にならない");
  const pv = t.PL.undoPreview(s1, "undoPastePlacenta", NOW_ISO);
  deq(pv.expected, { remove: 2, keep: 1 });
  deq(pv.kept, [{ date: "2031-10-08" }]);
  const made = t.PL.makeUndoPlan(s1, "undoPastePlacenta", NOW_ISO, ["x"]);
  const undo = t.PL._planUndoPastePlacenta(clone(s1), made.plan, NOW);
  assert.equal(undo.ok, true);
  deq(undo.next.placentaEntries.map((e) => e.date), ["2031-10-08"]);
  assert.equal(undo.next.placentaEntries[0].time, "22:00");
  // 時刻つき・時刻なしの、直していない記録は、どちらも消える
  assert.equal(t.PL.undoPreview(applied(t.state, r0), "undoPastePlacenta", NOW_ISO).remove, 3);
});

test("Placenta の照合: 今ある記録・追加した記録・合計本数・ほかのキーを1つずつ壊した案を止める", () => {
  const t = setup((s) => {
    s.placentaEntries = [{ id: 1, date: "2031-09-01", time: null, productName: "別の架空剤", ampoules: 2, memo: "架空メモa", source: "app", externalKey: null, createdAt: "2031-09-01T00:00:00.000Z", updatedAt: "2031-09-01T00:00:00.000Z" }];
  });
  const plan = placentaPlan(t, [prow(0, "2031-10-01", 2), prow(1, "2031-10-08", 3)]);
  const r = t.PL._planPastePlacenta(clone(t.state), plan, NOW);
  const good = applied(t.state, r);
  const V = (after) => t.PL.verifyPastePlacenta(clone(t.state), clone(after), clone(plan), NOW);
  deq(V(good), []);
  const mut = (f) => {
    const a = clone(good);
    f(a);
    return V(a);
  };
  assert.ok(mut((a) => (a.placentaEntries[0].ampoules = 3)).includes("placentaExisting"), "今ある記録を1つ変えた案");
  assert.ok(mut((a) => (a.placentaEntries[0].memo = "")).includes("placentaExisting"));
  assert.ok(mut((a) => (a.placentaEntries[0].productName = PRODUCT)).includes("placentaExisting"));
  assert.ok(mut((a) => (a.placentaEntries[0].updatedAt = NOW_ISO)).includes("placentaExisting"));
  assert.ok(mut((a) => (a.placentaEntries[0].time = "21:30")).includes("placentaExisting"), "今ある記録に時刻を書き足した案");
  assert.ok(mut((a) => (a.placentaEntries[1].ampoules = 3)).includes("placentaValue:0"));
  assert.ok(mut((a) => (a.placentaEntries[1].productName = "ラエンネック")).includes("placentaValue:0"));
  assert.ok(mut((a) => (a.placentaEntries[1].time = "21:30")).includes("placentaValue:0"));
  assert.ok(mut((a) => (a.placentaEntries[2].memo = "")).includes("placentaValue:1"));
  assert.ok(mut((a) => (a.placentaEntries[2].legacyCycle = { day: 1, phase: "" })).includes("placentaValue:1"));
  assert.ok(mut((a) => a.placentaEntries.pop()).includes("placentaCount"));
  assert.ok(mut((a) => a.placentaEntries.push({ ...a.placentaEntries[2], id: 9 })).includes("placentaCount"));
  assert.ok(mut((a) => (a.placentaEntries[2].id = 2)).includes("placentaId:1"));
  assert.ok(mut((a) => (a.skinEntries[0].total = 1)).includes("other:skinEntries"));
  assert.ok(mut((a) => (a.cycleEntries = [])).includes("other:cycleEntries"));
  assert.ok(mut((a) => (a.injections = [])).includes("other:injections"));
  assert.ok(mut((a) => (a.extra = 1)).includes("topKeys"));
  deq(t.PL.verifyPastePlacenta(clone(t.state), clone(good), { kind: "pastePlacenta", productName: "" }, NOW), ["plan"]);
  deq(t.PL.verifyPastePlacenta(clone(t.state), undefined, clone(plan), NOW), ["notObject"]);
});

// ============ 文章の読み直しとの突き合わせ（R1） ============

test("読み直し（肌）: 行を落とした案・形を偽った案・cells・issues・editedKeys が合わない案・見出しの順・並びの確認を断る", () => {
  const t = setup();
  const P = (plan) => t.PL._planPasteSkin(clone(t.state), plan, NOW);
  const good = [srow(0, "2031-10-01", 1), srow(1, "2031-10-08", 2)];
  assert.equal(P(withExpect(t, rawSkinPlan(good))).ok, true);
  // 行の数・順番・rowId：同じ日の1件目を落とした案（2件目が「新規」に見える）
  assert.equal(P(withExpect(t, rawSkinPlan([good[1]], { parse: undefined, over: { text: skinText(good) } }))).code, "PLAN_INVALID", "行を落とした");
  assert.equal(P(withExpect(t, rawSkinPlan(good, { over: { text: skinText([good[0]]) } }))).code, "PLAN_INVALID", "行が多い");
  assert.equal(P(withExpect(t, rawSkinPlan([srow(5, "2031-10-01", 1), srow(6, "2031-10-08", 2)], { over: { text: skinText(good) } }))).code, "PLAN_INVALID", "rowId が違う");
  assert.equal(P(withExpect(t, rawSkinPlan([good[1], good[0]], { over: { text: skinText(good) } }))).code, "PLAN_INVALID", "順番が違う");
  // form・cells：形Bを形Aと偽って並びの確認を避ける
  const cells = FIELDS.map((k) => vals(1)[k]);
  const b = srow(0, "2031-10-01", 1, { form: "B", cells });
  assert.equal(P(withExpect(t, rawSkinPlan([b], { columnCheck: { rowId: 0, cells } }))).ok, true, "形B＋並びの確認");
  assert.equal(P(withExpect(t, rawSkinPlan([{ ...b, form: "A", cells: undefined }], { over: { text: skinText([b]) } }))).code, "PLAN_INVALID", "形Bを形Aと偽る");
  assert.equal(P(withExpect(t, rawSkinPlan([{ ...b, cells: cells.map((c, i) => (i === 0 ? "99" : c)) }], { columnCheck: { rowId: 0, cells }, over: { text: skinText([b]) } }))).code, "PLAN_INVALID", "cells が違う");
  // issues：読めなかった項目を黙って空にした案（issues を空にする）・読めなかった項目を増やした案
  const unread = { kind: "unread", key: "suibun", raw: "xx", resolution: null };
  const hidden = srow(0, "2031-10-01", 1, { values: { ...vals(1), suibun: "" }, issues: [] });
  assert.equal(P(withExpect(t, rawSkinPlan([hidden], { over: { text: skinText([{ ...hidden, issues: [unread] }]) } }))).code, "PLAN_INVALID", "issues を空にした");
  const resolved = srow(0, "2031-10-01", 1, { values: { ...vals(1), suibun: "" }, issues: [{ ...unread, resolution: "empty" }] });
  assert.equal(P(withExpect(t, rawSkinPlan([resolved]))).ok, true, "resolution は読み直しと比べない");
  assert.equal(P(withExpect(t, rawSkinPlan([resolved], { over: { text: skinText([{ ...resolved, issues: [{ ...unread, raw: "yy" }] }]) } }))).code, "PLAN_INVALID", "raw が違う");
  assert.equal(P(withExpect(t, rawSkinPlan([resolved], { over: { text: skinText([{ ...resolved, issues: [{ ...unread, key: "kime" }] }]) } }))).code, "PLAN_INVALID", "key が違う");
  // editedKeys：直していないのに値が変わった案・直したと言うのに違いが無い案
  const moved = srow(0, "2031-10-01", 1, { values: { ...vals(1), total: "55" }, parsed: { values: { total: "11" } } });
  assert.equal(P(withExpect(t, rawSkinPlan([moved]))).code, "PLAN_INVALID", "editedKeys に無い値の違い");
  assert.equal(P(withExpect(t, rawSkinPlan([{ ...moved, editedKeys: ["total"] }]))).ok, true);
  assert.equal(P(withExpect(t, rawSkinPlan([{ ...moved, editedKeys: ["total", "memo"] }]))).code, "PLAN_INVALID", "違いの無い項目を直したと言う");
  assert.equal(P(withExpect(t, rawSkinPlan([{ ...moved, editedKeys: ["skinAge"] }]))).code, "PLAN_INVALID", "別の項目");
  const moveDate = srow(0, "2031-10-02", 1, { parsed: { date: "2031-10-01" } });
  assert.equal(P(withExpect(t, rawSkinPlan([moveDate]))).code, "PLAN_INVALID");
  assert.equal(P(withExpect(t, rawSkinPlan([{ ...moveDate, editedKeys: ["date"] }]))).ok, true);
  const moveMemo = srow(0, "2031-10-01", 1, { memo: "直した", parsed: { memo: "架空メモ1" } });
  assert.equal(P(withExpect(t, rawSkinPlan([moveMemo]))).code, "PLAN_INVALID");
  assert.equal(P(withExpect(t, rawSkinPlan([{ ...moveMemo, editedKeys: ["memo"] }]))).ok, true);
  // null と空文字は同じ。直していない行（読めない日付を含む）は違いにならない
  assert.equal(P(withExpect(t, rawSkinPlan([srow(0, "2031-10-01", 1, { values: { ...vals(1), shimi: null }, parsed: { values: { shimi: "" } }, issues: [] })]))).ok, true);
  const unreadDate = srow(0, "", 1, { action: "skip" });
  assert.equal(P(withExpect(t, rawSkinPlan([unreadDate, srow(1, "2031-10-08", 2)]))).ok, true);
  // 見出しの順が違う：形Bの行は断る。形Aの行は進められる。skip の形Bは問題にならない
  const header = { parse: { headerOrderBad: true } };
  assert.equal(P(withExpect(t, rawSkinPlan([b], { columnCheck: { rowId: 0, cells }, ...header }))).code, "PLAN_INVALID");
  assert.equal(P(withExpect(t, rawSkinPlan([srow(0, "2031-10-01", 1), srow(1, "2031-10-08", 2)], header))).ok, true, "形Aは進める");
  assert.equal(P(withExpect(t, rawSkinPlan([{ ...b, action: "skip" }, srow(1, "2031-10-08", 2)], { columnCheck: { rowId: 0, cells }, ...header }))).ok, true, "skip の形B");
  // 並びの確認：形Bに無い・rowId が違う・cells が違う・先頭でない・形Bが無いのに付いている
  assert.equal(P(withExpect(t, rawSkinPlan([b]))).code, "PLAN_INVALID", "並びの確認が無い");
  assert.equal(P(withExpect(t, rawSkinPlan([b], { columnCheck: { rowId: 3, cells } }))).code, "PLAN_INVALID", "rowId が違う");
  assert.equal(P(withExpect(t, rawSkinPlan([b], { columnCheck: { rowId: 0, cells: cells.map((c, i) => (i === 2 ? "1" : c)) } }))).code, "PLAN_INVALID", "cells が違う");
  const b2 = srow(1, "2031-10-08", 2, { form: "B", cells: FIELDS.map((k) => vals(2)[k]) });
  assert.equal(P(withExpect(t, rawSkinPlan([b, b2], { columnCheck: { rowId: 1, cells: b2.cells }, over: { text: skinText([b, b2]) } }))).code, "PLAN_INVALID", "先頭の1件でない");
  assert.equal(P(withExpect(t, rawSkinPlan([b, b2], { columnCheck: { rowId: 0, cells } }))).ok, true);
  assert.equal(P(withExpect(t, rawSkinPlan([srow(0, "2031-10-01", 1)], { columnCheck: { rowId: 0, cells } }))).code, "PLAN_INVALID", "形Bが無いのに付いている");
  // 列が足りている先頭の形Bが、行の中に無い（cells なしの形B）
  assert.equal(P(withExpect(t, rawSkinPlan([srow(0, "2031-10-01", 1, { form: "B", cells: null })], { columnCheck: { rowId: 0, cells } }))).code, "PLAN_INVALID");
});

test("読み直し: 解析が無い・解析が失敗・形が違う・文字数の上限は断る。照合の関数も同じ", () => {
  const t = setup();
  const rows = [srow(0, "2031-10-01", 1)];
  const plan = skinPlan(t, rows);
  assert.equal(t.PL._planPasteSkin(clone(t.state), plan, NOW).ok, true);
  const good = applied(t.state, t.PL._planPasteSkin(clone(t.state), plan, NOW));
  const set = (code) => vm.runInContext(code, t.env.ctx);
  // 文字数（解析が数えた文字数）
  const withChars = (n) => ({ ...plan, text: skinText(rows, { chars: n }) });
  assert.equal(t.PL._planPasteSkin(clone(t.state), withChars(60000), NOW).ok, true);
  assert.equal(t.PL._planPasteSkin(clone(t.state), withChars(60001), NOW).code, "PLAN_INVALID");
  assert.ok(t.PL.verifyPasteSkin(clone(t.state), clone(good), withChars(60001), NOW).includes("reparse"));
  // 解析が ok でない・形が違う・例外
  for (const body of ['({ ok: false, message: "x" })', "({ ok: true })", "({ ok: true, rows: 5 })", "null", "undefined", "(() => { throw new Error('x'); })()"]) {
    set(`PasteLogic.parseSkin = function () { return ${body}; };`);
    assert.equal(t.PL._planPasteSkin(clone(t.state), plan, NOW).code, "PLAN_INVALID", body);
    assert.ok(t.PL.verifyPasteSkin(clone(t.state), clone(good), plan, NOW).length > 0, body);
  }
  // 解析が未実装なら、断る
  set("delete PasteLogic.parseSkin;");
  assert.equal(t.PL._planPasteSkin(clone(t.state), plan, NOW).code, "PLAN_INVALID");
  assert.deepEqual([...t.PL.verifyPasteSkin(clone(t.state), clone(good), plan, NOW)], ["reparse"]);
  set("delete PasteLogic.parsePlacenta;");
  const pplan = placentaPlan(t, [prow(0, "2031-10-01", 2)]);
  assert.equal(t.PL._planPastePlacenta(clone(t.state), pplan, NOW).code, "PLAN_INVALID");
  assert.deepEqual([...t.PL.verifyPastePlacenta(clone(t.state), applied(t.state, runPlacenta(setup(), [prow(0, "2031-10-01", 2)])), pplan, NOW)], ["reparse"]);
});

test("読み直し（Placenta）: 行を落とした案・problem を消した案・値や時刻が文章と違う案を断る。editedKeys に本数を入れた案も断る", () => {
  const t = setup();
  const P = (plan) => t.PL._planPastePlacenta(clone(t.state), withPlacentaExpect(t, plan), NOW);
  const good = [prow(0, "2031-10-01", 2, { time: "21:30" }), prow(1, "2031-10-08", 3)];
  assert.equal(P(rawPlacentaPlan(good)).ok, true);
  assert.equal(P(rawPlacentaPlan([good[1]], { over: { text: placentaText(good) } })).code, "PLAN_INVALID", "行を落とした");
  assert.equal(P(rawPlacentaPlan([good[0], good[1], prow(2, "2031-10-15", 1)], { over: { text: placentaText(good) } })).code, "PLAN_INVALID", "行が多い");
  // 読めない行を落とした案（problem を null にして読めた行にする）
  const unreadable = prow(0, "2031-10-01", 2, { time: null, parsed: { problem: "時刻が正しくありません：25:00" } });
  assert.equal(P(rawPlacentaPlan([unreadable])).code, "PLAN_INVALID", "problem を消した");
  assert.equal(P(rawPlacentaPlan([{ ...unreadable, problem: "時刻が正しくありません：25:00", action: "skip" }, good[1]])).ok, true);
  assert.equal(P(rawPlacentaPlan([{ ...unreadable, problem: "別の理由", action: "skip" }, good[1]], { over: { text: placentaText([unreadable]) } })).code, "PLAN_INVALID", "理由が違う");
  // 値・時刻・日付・メモが文章と違う
  for (const parsed of [{ ampoules: 3 }, { time: "21:31" }, { time: null }, { date: "2031-10-02" }, { memo: "別のメモ" }]) {
    assert.equal(P(rawPlacentaPlan([prow(0, "2031-10-01", 2, { time: "21:30", parsed })])).code, "PLAN_INVALID", JSON.stringify(parsed));
  }
  // 時刻の null と空文字は同じ
  assert.equal(P(rawPlacentaPlan([prow(0, "2031-10-01", 2, { time: null, parsed: { time: "" } })])).ok, true);
  // editedKeys が空でなければ断る（確認画面に編集欄が無い）。本数を入れた案
  assert.equal(P(rawPlacentaPlan([prow(0, "2031-10-01", 2, { editedKeys: ["ampoules"], parsed: { ampoules: 1 } })])).code, "PLAN_INVALID");
  // 文字数・解析の失敗
  assert.equal(P(rawPlacentaPlan(good, { parse: { chars: 60001 } })).code, "PLAN_INVALID");
  assert.equal(P(rawPlacentaPlan(good, { parse: { ok: false } })).code, "PLAN_INVALID");
});

// ============ 取り消し ============

test("肌の取り消し: 貼り付けで足した記録（updatedAt=createdAt）だけを消す。直した記録・置き換えた記録・手入力・CSV・別の登録は残す", () => {
  const t = setup((s) => {
    s.skinEntries.push({ ...skinRec({ id: 3, date: "2031-10-03" }), source: "import", externalKey: `skinlog:skin:c:2031-10-03:x:0000000000000000:1`, createdAt: NOW_ISO, updatedAt: NOW_ISO, legacy: { phase: "unknown" } }); // CSV（c:）。createdAt が同じでも消さない
  });
  let s1 = withPasted(t, [srow(0, "2031-10-01", 1), srow(1, "2031-10-08", 2), srow(2, "2031-10-15", 3)]);
  // 別の登録
  const planB = t.PL.makeSkinPlan(s1, skinInput([srow(0, "2031-10-20", 4)]), LATER, ["x"]).plan;
  s1 = applied(s1, t.PL._planPasteSkin(clone(s1), planB, LATER));
  // あとで直した1件
  s1.skinEntries = s1.skinEntries.map((e) => (e.date === "2031-10-08" ? { ...e, total: 99, updatedAt: "2031-11-05T00:00:00.000Z" } : e));
  deq(t.PL.batches(s1, "undoPasteSkin").map((b) => [b.createdAt, b.total, b.removable, b.kept]), [[LATER_ISO, 1, 1, 0], [NOW_ISO, 3, 2, 1]]);
  const pv = t.PL.undoPreview(s1, "undoPasteSkin", NOW_ISO);
  deq(pv.expected, { remove: 2, keep: 1 });
  deq(pv.kept, [{ date: "2031-10-08" }]);
  const made = t.PL.makeUndoPlan(s1, "undoPasteSkin", NOW_ISO, ["x"]);
  assert.equal(made.ok, true);
  deq(made.plan, { kind: "undoPasteSkin", baselines: ["x"], createdAt: NOW_ISO, expected: { remove: 2, keep: 1 } });
  const base = clone(s1);
  const snap = JSON.stringify(base);
  const r = t.PL._planUndoPasteSkin(base, clone(made.plan), NOW);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(JSON.stringify(base), snap);
  deq(Object.keys(r.next), ["skinEntries"]);
  deq(r.result.removed, 2);
  deq(r.result.kept, [{ date: "2031-10-08" }]);
  deq(r.result.counts, { before: 7, after: 5 });
  const left = r.next.skinEntries.map((e) => e.date).sort();
  deq(left, ["2031-09-03", "2031-09-26", "2031-10-03", "2031-10-08", "2031-10-20"]);
  const after = applied(s1, r);
  deq(t.PL.verifyUndoPasteSkin(clone(s1), after, clone(made.plan), NOW), []);
  assert.equal(t.env.Backup.selfCheck(t.env.Backup.serialize(after)).ok, true);
  // 照合は、壊した案を止める
  const mut = (f) => {
    const a = clone(after);
    f(a);
    return t.PL.verifyUndoPasteSkin(clone(s1), a, clone(made.plan), NOW);
  };
  assert.ok(mut((a) => a.skinEntries.pop()).includes("skinRemaining"), "余分に消した案");
  assert.ok(mut((a) => a.skinEntries.push(clone(s1.skinEntries.find((e) => e.date === "2031-10-01")))).includes("skinRemaining"), "消し忘れた案");
  assert.ok(mut((a) => (a.skinEntries[0].total = 1)).includes("skinRemaining"));
  assert.ok(mut((a) => (a.placentaEntries = [{ id: 1 }])).includes("other:placentaEntries"));
  assert.ok(mut((a) => (a.cycleEntries = [])).includes("other:cycleEntries"));
  deq(t.PL.verifyUndoPasteSkin(clone(s1), after, { kind: "undoPasteSkin" }, NOW), ["plan"]);
  deq(t.PL.verifyUndoPasteSkin(clone(s1), after, { ...clone(made.plan), kind: "undoPastePlacenta" }, NOW), ["plan"]);
});

test("肌の取り消し: 置き換えられた記録は残り、置き換えは戻らない（履歴に出る件数にも数えない）", () => {
  const t = setup();
  const s0 = withPasted(t, [srow(0, "2031-10-01", 1), srow(1, "2031-10-08", 2)]);
  // 10-08 の記録を、あとの登録（LATER）で置き換える
  const plan = t.PL.makeSkinPlan(s0, skinInput([replaceFor(t, s0, srow(0, "2031-10-08", 9))]), LATER, ["x"]);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const rep = t.PL._planPasteSkin(clone(s0), plan.plan, LATER);
  assert.equal(rep.ok, true, JSON.stringify(rep));
  const s1 = applied(s0, rep);
  // 置き換えだけの登録は、新しい履歴を作らない（createdAt は元のまま）
  deq(t.PL.batches(s1, "undoPasteSkin").map((b) => [b.createdAt, b.total, b.removable, b.kept]), [[NOW_ISO, 2, 1, 1]]);
  const made = t.PL.makeUndoPlan(s1, "undoPasteSkin", NOW_ISO, ["x"]);
  deq(made.plan.expected, { remove: 1, keep: 1 });
  const undo = t.PL._planUndoPasteSkin(clone(s1), made.plan, NOW);
  deq(undo.next.skinEntries.map((e) => [e.date, e.total]), [["2031-09-03", 61], ["2031-09-26", 62], ["2031-10-08", 19]]);
});

test("取り消しの案の検査: 数え直して違えば STALE_PREVIEW。消せる記録が無い・形が違う・種類が違えば PLAN_INVALID", () => {
  const t = setup();
  const s1 = withPasted(t, [srow(0, "2031-10-01", 1), srow(1, "2031-10-08", 2)]);
  const plan = (o) => ({ kind: "undoPasteSkin", baselines: ["x"], createdAt: NOW_ISO, expected: { remove: 2, keep: 0 }, ...o });
  const P = (p) => t.PL._planUndoPasteSkin(clone(s1), p, NOW);
  assert.equal(P(plan()).ok, true);
  assert.equal(P(plan({ expected: { remove: 1, keep: 0 } })).code, "STALE_PREVIEW");
  assert.equal(P(plan({ expected: { remove: 2, keep: 1 } })).code, "STALE_PREVIEW");
  assert.equal(P(plan({ createdAt: LATER_ISO, expected: { remove: 0, keep: 0 } })).code, "PLAN_INVALID", "消せる記録が無い");
  assert.equal(P(plan({ expected: null })).code, "PLAN_INVALID");
  assert.equal(P(plan({ expected: { remove: "2", keep: 0 } })).code, "PLAN_INVALID");
  assert.equal(P(plan({ createdAt: 5 })).code, "PLAN_INVALID");
  assert.equal(P(plan({ kind: "undo" })).code, "PLAN_INVALID");
  assert.equal(P(plan({ kind: "constructor" })).code, "PLAN_INVALID");
  assert.equal(t.PL._planUndoPastePlacenta(clone(s1), plan(), NOW).code, "PLAN_INVALID");
  assert.equal(t.PL.makeUndoPlan(s1, "undo", NOW_ISO, ["x"]).code, "PLAN_INVALID");
  assert.equal(t.PL.makeUndoPlan(s1, "constructor", NOW_ISO, ["x"]).code, "PLAN_INVALID");
  deq(t.PL.batches(s1, "constructor"), []);
  // 全部直された登録は、消せる記録が無い
  const edited = clone(s1);
  edited.skinEntries = edited.skinEntries.map((e) => (e.createdAt === NOW_ISO ? { ...e, updatedAt: "2031-11-05T00:00:00.000Z" } : e));
  assert.equal(t.PL._planUndoPasteSkin(clone(edited), plan({ expected: { remove: 0, keep: 2 } }), NOW).code, "PLAN_INVALID");
});

test("Placenta の取り消し: 文章の記録（p:）だけ。CSV（c:）・手入力・直した記録・肌の記録は残す", () => {
  const hash = "0000000000000000";
  const t = setup((s) => {
    s.placentaEntries = [
      { id: 1, date: "2031-09-01", time: null, productName: PRODUCT, ampoules: 2, memo: "", source: "app", externalKey: null, createdAt: NOW_ISO, updatedAt: NOW_ISO },
      { id: 2, date: "2031-09-02", time: null, productName: PRODUCT, ampoules: 2, memo: "", source: "import", externalKey: `skinlog:pla:c:2031-09-02:2:${hash}:1`, createdAt: NOW_ISO, updatedAt: NOW_ISO, legacyCycle: { day: null, phase: "" } },
    ];
  });
  const r0 = runPlacenta(t, [prow(0, "2031-10-01", 2), prow(1, "2031-10-08", 3), prow(2, "2031-10-15", 4)]);
  const s1 = applied(t.state, r0);
  s1.placentaEntries = s1.placentaEntries.map((e) => (e.date === "2031-10-08" ? { ...e, memo: "直した", updatedAt: "2031-11-05T00:00:00.000Z" } : e));
  deq(t.PL.batches(s1, "undoPastePlacenta").map((b) => [b.createdAt, b.total, b.removable, b.kept]), [[NOW_ISO, 3, 2, 1]]);
  deq(t.PL.batches(s1, "undoPasteSkin"), []);
  const made = t.PL.makeUndoPlan(s1, "undoPastePlacenta", NOW_ISO, ["x"]);
  deq(made.plan.expected, { remove: 2, keep: 1 });
  const r = t.PL._planUndoPastePlacenta(clone(s1), clone(made.plan), NOW);
  assert.equal(r.ok, true, JSON.stringify(r));
  deq(Object.keys(r.next), ["placentaEntries"]);
  deq(r.next.placentaEntries.map((e) => e.id), [1, 2, 4]);
  deq(r.result.kept, [{ date: "2031-10-08" }]);
  const after = applied(s1, r);
  deq(t.PL.verifyUndoPastePlacenta(clone(s1), after, clone(made.plan), NOW), []);
  assert.ok(t.PL.verifyUndoPastePlacenta(clone(s1), { ...clone(after), placentaEntries: clone(after.placentaEntries).slice(1) }, clone(made.plan), NOW).includes("placentaRemaining"));
  assert.ok(t.PL.verifyUndoPastePlacenta(clone(s1), { ...clone(after), skinEntries: [] }, clone(made.plan), NOW).includes("other:skinEntries"));
  // 肌の取り消しの案に、Placenta の登録の createdAt を渡しても、何も消えない
  assert.equal(t.PL._planUndoPasteSkin(clone(s1), { kind: "undoPasteSkin", baselines: ["x"], createdAt: NOW_ISO, expected: { remove: 0, keep: 0 } }, NOW).code, "PLAN_INVALID");
});

test("追加→取り消しで元の状態に戻る（肌・Placenta）。再び貼ると新しい登録として入る", () => {
  const t = setup();
  const s1 = withPasted(t, [srow(0, "2031-10-01", 1), srow(1, "2031-10-08", 2)]);
  const r = t.PL._planPasteSkin(clone(s1), skinPlan(t, [srow(0, "2031-10-15", 3)], s1), LATER);
  const s2 = applied(s1, r);
  const undo = t.PL._planUndoPasteSkin(clone(s2), t.PL.makeUndoPlan(s2, "undoPasteSkin", LATER_ISO, ["x"]).plan, NOW);
  deq(applied(s2, undo), s1);
  const p1 = applied(t.state, runPlacenta(t, [prow(0, "2031-10-01", 2, { time: "21:30" })]));
  const undoP = t.PL._planUndoPastePlacenta(clone(p1), t.PL.makeUndoPlan(p1, "undoPastePlacenta", NOW_ISO, ["x"]).plan, NOW);
  deq(applied(p1, undoP), t.state);
});

// ============ 守り：純粋関数・既存ファイル ============

test("paste-logic.js は DOM・localStorage・時計・非同期に触れない。保存領域の読み書きは0回", () => {
  const code = SRC.replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /localStorage|sessionStorage|document\.|window\.|\bsetItem\b|\bremoveItem\b|\.clear\(\)|Storage\.save|RecordLogic\.commit\(|\bawait\b|\basync\b|setTimeout|setInterval|\bPromise\b|new Date\(\)|Date\.now|console\./);
  assert.doesNotMatch(code, /preMigration|preRestore|\.corrupted\./);
  assert.doesNotMatch(code, /module\.exports/, "既存の *-logic.js と同じく、グローバルの const だけ");
  const t = setup();
  const getsBefore = t.env.ls.getCalls.length;
  runSkin(t, [srow(0, "2031-10-01", 1)]);
  runPlacenta(t, [prow(0, "2031-10-01", 2, { time: "21:30" })]);
  runSkin(t, [replaceFor(t, t.state, srow(0, "2031-09-03", 5))]);
  t.PL.batches(t.state, "undoPasteSkin");
  assert.equal(t.env.ls.setCalls.length, 0);
  assert.equal(t.env.ls.removeCalls.length, 0);
  assert.equal(t.env.ls.getCalls.length, getsBefore);
});

test("読み込み時に ImportLogic・PasteLogic の相手を参照しない（import-logic.js は paste-logic.js 無しで読める）", () => {
  const env = loadImportEnv(); // paste-logic.js は読み込まない
  assert.equal(env.get("typeof PasteLogic"), "undefined");
  assert.equal(env.get("typeof ImportLogic"), "object");
  assert.deepEqual(Object.keys(env.IL.COMMIT_KINDS), ["import", "undo", "pasteSkin", "pastePlacenta", "undoPasteSkin", "undoPastePlacenta"]);
});
