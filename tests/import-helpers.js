// v36.5 過去データの移行テストの共通部品。すべて架空のデータ（2031年・連番のスコア・「架空メモ」）。実データには触れない。
// 設計：body-garden-docs/v36.5-design.md §9、付録の架空データ（今日＝2031/11/16）。

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { FakeStorage, sampleState, clone } = require("./helpers");

const JS_DIR = path.join(__dirname, "..", "js");
const TODAY = "2031-11-16";
const NOW = new Date(2031, 10, 16, 12, 0, 0);
const NOW_ISO = NOW.toISOString();
const FILES = ["data.js", "calc.js", "storage.js", "logic.js", "protein-logic.js", "stock-logic.js", "injection-logic.js", "body-composition-logic.js", "condition-logic.js", "cycle-logic.js", "highlight-logic.js", "record-logic.js", "day-mark-logic.js", "trend-logic.js", "cycle-insight-logic.js", "protein-habit-logic.js", "bowel-logic.js", "placenta-logic.js", "skin-logic.js", "skin-graph-logic.js", "csv-logic.js", "backup.js", "sheets-sync.js", "import-logic.js"];

// n回目の書き込みで例外、n回目の読み込みだけ違う値・例外、合計の文字数に上限、を足した偽の保存領域
class ImportStorage extends FakeStorage {
  constructor() {
    super();
    this.getCalls = [];
    this.removeCalls = [];
    this.setHook = null; // (key, value, count) => "throw" | "skip" | undefined。count は STORAGE_KEY への何回目の書き込みか（1から）
    this.getHook = null; // (key, count, real) => { value } | { throw: true } | undefined。count は STORAGE_KEY への何回目の読み込みか
    this.limit = null; // 全キーの文字数の合計の上限
    this.stateGets = 0;
    this.stateSets = 0;
  }
  getItem(k) {
    this.getCalls.push(k);
    const real = super.getItem(k);
    if (k === "bodyGarden.state") {
      this.stateGets++;
      if (this.getHook) {
        const h = this.getHook(k, this.stateGets, real);
        if (h && h.throw) throw new Error("read failed (fake)");
        if (h && "value" in h) return h.value;
      }
    }
    return real;
  }
  setItem(k, v) {
    if (k === "bodyGarden.state") {
      this.stateSets++;
      const h = this.setHook ? this.setHook(k, String(v), this.stateSets) : undefined;
      if (h === "throw") {
        this.setCalls.push(k);
        const e = new Error("QuotaExceededError (fake)");
        e.name = "QuotaExceededError";
        throw e;
      }
      if (h === "skip") {
        this.setCalls.push(k); // 例外にならないのに、書かれない
        return;
      }
    }
    if (this.limit !== null) {
      let total = 0;
      for (const [key, val] of this.map) if (key !== k) total += key.length + val.length;
      if (total + k.length + String(v).length > this.limit) {
        this.setCalls.push(k);
        const e = new Error("quota (fake)");
        e.name = "QuotaExceededError";
        throw e;
      }
    }
    super.setItem(k, v);
  }
  removeItem(k) {
    this.removeCalls.push(k);
    super.removeItem(k);
  }
  clear() {
    this.removeCalls.push("*");
    this.map.clear();
  }
}

function loadImportEnv({ withSync = false } = {}) {
  const ls = new ImportStorage();
  const ctx = vm.createContext({ localStorage: ls, console: { log() {}, warn() {}, error() {} }, TextEncoder, TextDecoder, Date, JSON, Math });
  for (const f of FILES) {
    if (f === "sheets-sync.js" && !withSync) continue;
    vm.runInContext(fs.readFileSync(path.join(JS_DIR, f), "utf8"), ctx, { filename: f });
  }
  const get = (expr) => vm.runInContext(expr, ctx);
  // 実際の時計では未来日として断られるので、今日を 2031/11/16 にそろえる
  ctx.todayISODate = () => TODAY;
  const env = { ls, ctx, get, Backup: get("Backup"), Storage: get("Storage"), STORAGE_KEY: get("STORAGE_KEY"), IL: get("ImportLogic"), CL: get("CycleLogic"), SL: get("SkinLogic") };
  env.Backup._today = () => TODAY;
  env.IL._now = () => NOW;
  env.saved = 0;
  env.Storage.onSaved = () => env.saved++;
  return env;
}

const AT = "2031-01-01T00:00:00.000Z";
const cyc = (id, startDate, endDate, o = {}) => ({ id, startDate, endDate, comment: "", createdAt: AT, updatedAt: AT, ...o });
const skinRec = (o = {}) => ({
  id: 1, date: "2031-09-03", total: 61, skinAge: 33, shimi: 51, shiwa: 52, kime: 53, suibun: 54, kusumi: 55, keana: 56, danryoku: 57, hariShita: 58, hariUe: 59,
  memo: "架空メモ0", override: null, source: "app", externalKey: null, createdAt: AT, updatedAt: AT, ...o,
});

// 付録の架空データ: 月経 08/22・09/19(〜09/25)・10/17・11/14(月経中)。肌は 09/03 と 09/26
function baseState(env, { skins, cycles } = {}) {
  const s = clone(sampleState(env));
  s.cycleEntries = cycles || [cyc(1, "2031-08-22", "2031-08-26"), cyc(2, "2031-09-19", "2031-09-25"), cyc(3, "2031-10-17", "2031-10-21"), cyc(4, "2031-11-14", null)];
  s.skinEntries = skins || [skinRec({ id: 1, date: "2031-09-03" }), skinRec({ id: 2, date: "2031-09-26", total: 62, memo: "架空メモ00" })];
  return s;
}
const put = (env, s) => {
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  return env.ls.map.get(env.STORAGE_KEY);
};
const stored = (env) => JSON.parse(env.ls.map.get(env.STORAGE_KEY));

// ---------- CSV の生成 ----------
const SKIN_HEADER = "日付,季節,肌スコア,肌年齢,シミ,シワ,キメ,水分,くすみ,毛穴,弾力,下顔ハリ,上顔ハリ,フェーズ,手動上書き,周期Day,平均周期,実績周期長,黄体期長,メモ";
const q = (v) => (/[",\r\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

// n: 連番。列は上書きできる
function skinRow(date, n, o = {}) {
  const base = {
    season: "summer", total: String(n), skinAge: String(30 + n), shimi: String(10 + n), shiwa: String(20 + n), kime: String(30 + n), suibun: String(40 + n), kusumi: String(50 + n),
    keana: String(60 + n), danryoku: String(70 + n), hariShita: String(80 + n), hariUe: String(90 + n),
    phase: "follicular", manual: "0", day: "", avg: "", len: "", lut: "", memo: `架空メモ${n}`,
  };
  const r = { ...base, ...o };
  return [date, r.season, r.total, r.skinAge, r.shimi, r.shiwa, r.kime, r.suibun, r.kusumi, r.keana, r.danryoku, r.hariShita, r.hariUe, r.phase, r.manual, r.day, r.avg, r.len, r.lut, r.memo].map(q).join(",");
}
const csv = (header, rows, { eol = "\r\n", bom = false, trailing = true } = {}) => (bom ? "\ufeff" : "") + [header, ...rows].join(eol) + (trailing ? eol : "");

// 付録の肌 CSV（9件）: 新規7・同じ日1(09/26)・取り込めない1(09/12 の水分)
function appendixSkinRows() {
  return [
    skinRow("2031-06-05", 1),
    skinRow("2031-06-19", 2, { avg: "28", len: "28", lut: "14" }),
    skinRow("2031-07-03", 3),
    skinRow("2031-07-17", 4),
    skinRow("2031-08-30", 5, { manual: "1", day: "10", phase: "follicular" }),
    skinRow("2031-09-12", 6, { suibun: "abc" }),
    skinRow("2031-09-26", 7),
    skinRow("2031-10-12", 8, { manual: "1", day: "75", phase: "luteal-late", season: "autumn" }),
    skinRow("2031-11-10", 9, { season: "autumn" }),
  ];
}
const appendixSkinCsv = (o) => csv(SKIN_HEADER, appendixSkinRows(), o);

const CYCLE_HEADER = "開始日,終了日,別の開始日";
const appendixCycleRows = () => ["2031-05-02,2031-05-06,", "2031-05-30,2031-06-03,2031-05-31", "2031-06-27,2031-07-01,", "2031-07-25,2031-07-29,2031-07-24", "2031-08-22,2031-08-26,", "2031-09-19,2031-09-23,", "2031-10-17,2031-10-21,"];
const appendixCycleCsv = (o) => csv(CYCLE_HEADER, appendixCycleRows(), o);

// 付録の選択: 終了日＝ヘルスケア、2回目＝旧ツール、4回目＝ヘルスケア
const APPENDIX_CHOICES = { 3: "healthcare", 5: "healthcare", 7: "fix" };
// 行番号（見出し＝1）: 2回目＝3行目、4回目＝5行目、6回目＝7行目
const appendixChoices = () => ({ 3: "legacy", 5: "healthcare", 7: "fix" });

// 解析済みの入力（確認画面と同じ形）
function appendixInput(env, { skin = true, cycles = true, picks = {}, choices = appendixChoices() } = {}) {
  const input = { skin: null, cycles: null };
  if (skin) {
    const r = env.IL.parseSkinCsv(appendixSkinCsv(), NOW);
    input.skin = { rows: r.rows, invalid: r.invalid, picks };
  }
  if (cycles) {
    const r = env.IL.parseCycleCsv(appendixCycleCsv(), NOW);
    input.cycles = { rows: r.rows, choices };
  }
  return input;
}

// 取り込みの案。baselines は、今の保存内容（バックアップ時・確認時）
function importPlan(env, state, input, { baselines } = {}) {
  const raw = env.ls.map.get(env.STORAGE_KEY);
  const made = env.IL.makePlan(state, input, NOW, baselines || [raw, raw]);
  if (!made.ok) throw new Error("plan failed: " + JSON.stringify(made));
  return made;
}

module.exports = { ImportStorage, loadImportEnv, TODAY, NOW, NOW_ISO, AT, cyc, skinRec, baseState, put, stored, SKIN_HEADER, CYCLE_HEADER, skinRow, csv, q, appendixSkinRows, appendixSkinCsv, appendixCycleRows, appendixCycleCsv, appendixChoices, appendixInput, importPlan, clone, sampleState };
