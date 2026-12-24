// v36.5.1 貼り付け一括登録の確定（ImportLogic.commit の新しい4種）のテストの共通部品。すべて架空のデータ（2031年・連番・「架空メモ」）。
// 既定では、vm の中に仮の解析（"STUB:" + JSON をそのまま返す）を差し込む。commit の突き合わせ（解析の結果が案と食い違うとき）を、文章を作らずに自由に作れるようにするため、これは残す。
// 本物の解析（担当B）を使うテストは setupPaste({ stub: false }) で作る（tests/paste-parse.test.js）。

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const H = require("./import-helpers");

const SRC = fs.readFileSync(path.join(__dirname, "..", "js", "paste-logic.js"), "utf8");
const STUB_PARSER = `
  PasteLogic.parseSkin = function (text) { return JSON.parse(text.slice(5)); };
  PasteLogic.parsePlacenta = function (text) { return JSON.parse(text.slice(5)); };
`;
const CONTROL_KEYS = (k) => k.includes(".preMigration.") || k.includes(".preRestore") || k.includes(".corrupted.");

const FIELDS = ["total", "skinAge", "shimi", "shiwa", "kime", "suibun", "kusumi", "keana", "danryoku", "hariShita", "hariUe"];
const vals = (n) => Object.fromEntries(FIELDS.map((k, i) => [k, String(i === 1 ? 30 + n : 10 + 5 * i + n)]));
const srow = (rowId, date, n, o = {}) => ({ rowId, form: "A", date, values: vals(n), memo: `架空メモ${n}`, issues: [], editedKeys: [], action: "addNew", ...o });
const prow = (rowId, date, ampoules, o = {}) => ({ rowId, date, time: null, ampoules, memo: `架空メモ${rowId}`, problem: null, editedKeys: [], action: "addNew", ...o });
const strip = (row) => {
  const { parsed, ...rest } = row;
  return rest;
};

function skinText(rows, parse = {}) {
  const parsedRows = rows.map((r) => ({
    rowId: r.rowId,
    form: r.form,
    cells: r.cells === undefined ? null : r.cells,
    date: r.date,
    values: { ...r.values },
    memo: r.memo,
    issues: (r.issues || []).map(({ kind, key, raw }) => ({ kind, key, raw })),
    ...(r.parsed || {}),
  }));
  const cc = rows.find((r) => r.form === "B" && Array.isArray(r.cells));
  return "STUB:" + JSON.stringify({ ok: true, rows: parsedRows, columnCheckRow: cc ? { rowId: cc.rowId, cells: cc.cells } : null, headerOrderBad: false, chars: 100, ...parse });
}
function placentaText(rows, parse = {}) {
  const parsedRows = rows.map((r) => ({ rowId: r.rowId, date: r.date, time: r.time === undefined ? null : r.time, ampoules: r.ampoules, memo: r.memo, problem: r.problem, ...(r.parsed || {}) }));
  return "STUB:" + JSON.stringify({ ok: true, rows: parsedRows, chars: 100, ...parse });
}

// 控え4種を置いた保存データと、PasteLogic（仮の解析つき）を読み込んだ環境
function setupPaste({ mutate, ui, stub = true } = {}) {
  const env = H.loadImportEnv();
  vm.runInContext(SRC, env.ctx, { filename: "paste-logic.js" });
  if (stub) vm.runInContext(STUB_PARSER, env.ctx); // stub:false なら本物の解析（js/paste-logic.js の parseSkin・parsePlacenta）を使う
  const PL = env.get("PasteLogic");
  const s = H.baseState(env);
  s.placentaEntries = [];
  if (ui !== undefined) s.ui = ui;
  if (mutate) mutate(s);
  const raw = H.put(env, s);
  env.ls.map.set(`${env.STORAGE_KEY}.preMigration.v9`, "控え-移行前");
  env.ls.map.set(`${env.STORAGE_KEY}.preRestore`, "控え-復元前");
  env.ls.map.set(`${env.STORAGE_KEY}.preRestoreAt`, "2031-10-01T00:00:00.000Z");
  env.ls.map.set(`${env.STORAGE_KEY}.corrupted.1`, "控え-壊れ");
  const controls = () => JSON.stringify([...env.ls.map.entries()].filter(([k]) => CONTROL_KEYS(k)));
  const t = { env, PL, s, raw, controls, before: controls(), snap: JSON.stringify(s), backup: env.Backup.serialize(s) };
  t.reset = () => {
    env.ls.setCalls.length = 0;
    env.ls.getCalls.length = 0;
    env.ls.stateGets = 0;
    env.ls.stateSets = 0;
    env.saved = 0;
  };
  t.reset();
  return t;
}

module.exports = { ...H, SRC, STUB_PARSER, CONTROL_KEYS, FIELDS, vals, srow, prow, strip, skinText, placentaText, setupPaste };
