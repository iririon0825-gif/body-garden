// Body Garden — 過去データの移行（v36.5）。肌 CSV・月経 CSV の解析・区分・案・照合・確定・取り消し・照合レポート。DOM には触れない。
// 設計：body-garden-docs/v36.5-design.md（§3 ファイル、§4 確定処理、§5 照合・取り消し、§5A データ保全）。
//
// 守ること（§4-1）
//  A 確定（commit）は開始から終了まで同期処理だけ。await・タイマー・コールバックを入れない
//  B 内容の検査はすべて書く前。書いたあとは文字列の一致だけを見る
//  C setItem の直前に、保存データが変わっていないことを確かめ直す
//  D 別のタブが書いた正しい内容には、書き戻さない
//  E state は読み直しの一致後に差し替え、そのあと Storage._notifySaved() を1回。失敗時は予約しない
//  F now は中で1回だけ取る（ImportLogic._now）
//  G 控え（preMigration・preRestore・corrupted）には触れない。容量不足は中止だけ
//  H Storage.save・RecordLogic.commit・Backup.applyRestore・Backup._restoreRaw・SheetsSync.cutLineage は呼ばない
//  I SheetsSync が未定義でも動く
// v36.5.1：commit の種類を表（COMMIT_KINDS）から引く。新しい4種（pasteSkin・pastePlacenta・undoPasteSkin・undoPastePlacenta）の持ち主は PasteLogic
//   （js/paste-logic.js。呼ぶときに手順7〜9の try の中で参照し、読み込み時には触れない）。手順の順番は変えない。設計：body-garden-docs/v36.5.1-design.md §5-1・§5-2。
// 範囲外の手動 Day の原値は legacy.cycleDay に保持し、分析には使わない（§5A (c)）。保存項目は増やさない（schema 10 のまま）。

const ImportLogic = {
  SKIN_PREFIX: "skinlog:skin:c:",
  MAX_FILE_BYTES: 1024 * 1024,
  MAX_SKIN_ROWS: 2000,
  MAX_CYCLE_ROWS: 200,
  KEY_MAX: 256,
  DAY_MAX: 9999, // 周期Day の列は 4桁まで
  SEASONS: ["spring", "summer", "autumn", "winter", "unknown"],
  PHASES: ["menstrual", "follicular", "ovulation", "luteal-early", "luteal-late", "unknown"],
  CYCLE_HEADER: ["開始日", "終了日", "別の開始日"],
  ALT_MAX_DIFF: 7,
  LONG_PERIOD_DAYS: 15,
  STORAGE_LIMIT_CHARS: 5000000,
  RESULT_CODES: ["READ_ONLY", "SYNC_BUSY", "UNKNOWN_STATE", "STATE_MISMATCH", "STALE_PREVIEW", "PLAN_INVALID", "VERIFY_FAILED", "STALE_TAB", "NOT_WRITTEN", "ROLLED_BACK"],

  // 確定処理の中で取る時刻（テストで差し替える）
  _now() {
    return new Date();
  },

  skinHeader() {
    return ["日付", "季節", ...SKIN_FIELDS.map((f) => f.csv), "フェーズ", "手動上書き", "周期Day", "平均周期", "実績周期長", "黄体期長", "メモ"];
  },

  // ============ 比較（キー順と ui を除く） ============

  // キー順を固定した JSON。規則は SheetsSync.canonicalJSON と同じ（テストで同じ結果を固定する）
  canonical(value) {
    if (value === null || typeof value !== "object") {
      const s = JSON.stringify(value);
      return s === undefined ? "null" : s;
    }
    if (Array.isArray(value)) {
      return "[" + value.map((v) => (v === undefined || typeof v === "function" ? "null" : this.canonical(v))).join(",") + "]";
    }
    const parts = [];
    for (const k of Object.keys(value).sort()) {
      const v = value[k];
      if (v === undefined || typeof v === "function") continue;
      parts.push(JSON.stringify(k) + ":" + this.canonical(v));
    }
    return "{" + parts.join(",") + "}";
  },
  _isObj(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  },
  // ui を除いた内容の canonical。オブジェクトでなければ null
  canonicalState(obj) {
    if (!this._isObj(obj)) return null;
    const o = { ...obj };
    delete o.ui;
    return this.canonical(o);
  },
  canonicalRaw(raw) {
    if (typeof raw !== "string" || raw === "") return null;
    try {
      return this.canonicalState(JSON.parse(raw));
    } catch (_) {
      return null;
    }
  },
  sameContent(rawA, rawB) {
    const a = this.canonicalRaw(rawA);
    return a !== null && a === this.canonicalRaw(rawB);
  },
  // 保存データの文字列から、版が読める「正しい JSON」か
  _validRaw(raw) {
    if (typeof raw !== "string" || raw === "") return null;
    try {
      const o = JSON.parse(raw);
      return this._isObj(o) && Number.isInteger(o.schemaVersion) ? o : null;
    } catch (_) {
      return null;
    }
  },

  // ============ ファイルの読み込み ============

  decodeUtf8(buffer) {
    if (typeof TextDecoder !== "function") return { ok: false, code: "NO_DECODER", message: "この環境ではファイルを読めません。" };
    try {
      return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(buffer) };
    } catch (_) {
      return { ok: false, code: "NOT_UTF8", message: "文字コードが UTF-8 ではありません。旧ツールから書き出したファイルを、そのまま選んでください。" };
    }
  },
  // file: File 相当（size・arrayBuffer()）。読む前に大きさを見る
  async readFile(file) {
    if (!file || typeof file.size !== "number") return { ok: false, code: "NO_FILE", message: "ファイルを選んでください。" };
    if (file.size > this.MAX_FILE_BYTES) return { ok: false, code: "TOO_LARGE", message: "ファイルが大きすぎます（上限1MB）。" };
    let buf;
    try {
      buf = await file.arrayBuffer();
    } catch (_) {
      return { ok: false, code: "READ_FAILED", message: "ファイルを読み込めませんでした。" };
    }
    return this.decodeUtf8(buf);
  },

  // ============ CSV の共通の検査 ============

  // 行番号は _csvRows が返す行の順番（見出し＝1行目。空行は数えない）
  _table(text, header, maxRows, what) {
    const fail = (code, message) => ({ ok: false, code, message });
    if (typeof text !== "string" || text.length > this.MAX_FILE_BYTES) return fail("TOO_LARGE", "ファイルが大きすぎます（上限1MB）。");
    const table = PlacentaLogic._csvRows(text);
    if (!table) return fail("BAD_QUOTE", "CSVを読み取れませんでした。引用符が閉じていないか、途中で切れています。");
    if (!table.length) return fail("EMPTY", "ファイルが空です。");
    const same = table[0].length === header.length && table[0].every((c, i) => c === header[i]);
    if (!same) return fail("BAD_HEADER", `見出しが違います。旧ツールの${what}を選んでください。`);
    if (table.length === 1) return fail("NO_ROWS", "記録が1件もありません。");
    if (table.length - 1 > maxRows) return fail("TOO_MANY", `行が多すぎます（上限${maxRows}件）。`);
    for (let i = 1; i < table.length; i++) {
      if (table[i].length !== header.length) return fail("COLUMN_COUNT", `${i + 1}行目の列の数が合いません。途中で切れていないか、列がずれていないか確認してください。`);
    }
    return { ok: true, table };
  },

  // ============ 肌 CSV ============

  _numberText(text) {
    return /^\d+(\.\d+)?$/.test(text);
  },

  // 1行を検査する。返り値: { row } | { problem }
  _skinRow(c, line, now) {
    const date = c[0];
    const dateError = RecordLogic.checkDate(date, now);
    if (dateError) return { problem: dateError.code === "FUTURE_DATE" ? "未来の日付です" : "日付が実在しないか、形が違います" };
    if (!this.SEASONS.includes(c[1])) return { problem: "季節の値が違います（列ずれの疑い）" };
    if (!this.PHASES.includes(c[13])) return { problem: "フェーズの値が違います（列ずれの疑い）" };
    if (!["", "0", "1"].includes(c[14])) return { problem: "手動上書きの値が違います（列ずれの疑い）" };
    for (let i = 15; i <= 18; i++) {
      if (!/^(\d{1,4})?$/.test(c[i])) return { problem: `${this.skinHeader()[i]}の形が違います（列ずれの疑い）` };
    }
    const values = {};
    SKIN_FIELDS.forEach((f, i) => {
      const t = c[2 + i];
      if (t === "") return (values[f.key] = null);
      if (!this._numberText(t)) return (values[f.key] = NaN);
      values[f.key] = Number(t);
    });
    for (const f of SKIN_FIELDS) {
      const v = values[f.key];
      if (Number.isNaN(v)) return { problem: `${f.label}が数字ではありません` };
      if (v !== null && (!Number.isFinite(v) || v < f.min || v > f.max)) return { problem: `${f.label}が範囲外です（${f.min}〜${f.max}）` };
    }
    if (!SKIN_FIELDS.some((f) => values[f.key] !== null)) return { problem: "測定値が1つも入っていません" };
    const memo = RecordLogic.normalizeMemo(c[19]);
    if (SkinLogic._memoError(memo)) return { problem: "メモが長すぎるか、使えない文字があります" };
    const num = (t) => (t === "" ? null : Number(t));
    const cycleDay = num(c[15]);
    return {
      row: {
        line,
        date,
        raw: c.slice(),
        values,
        memo,
        manual: c[14] === "1",
        phase: c[13],
        cycleDay,
        legacy: { phase: c[13], phaseOverride: num(c[14]), cycleDay, avgCycle: num(c[16]), cycleLength: num(c[17]), lutealLen: num(c[18]) },
      },
    };
  },

  // 目印の「日付と連番を除いた部分」（11項目とメモのハッシュ）
  _contentOf(row) {
    return `${SKIN_FIELDS.map((f) => (row.values[f.key] === null ? "" : String(Number(row.values[f.key])))).join(",")}:${PlacentaLogic._hash(row.memo)}`;
  },

  // 返り値: { ok:true, rows（取り込める行）, invalid:[{line,date,problem}], total } | { ok:false, code, message }
  parseSkinCsv(text, now = new Date()) {
    const t = this._table(text, this.skinHeader(), this.MAX_SKIN_ROWS, "肌 CSV");
    if (!t.ok) return t;
    const rows = [];
    const invalid = [];
    const seen = new Map();
    for (let i = 1; i < t.table.length; i++) {
      const line = i + 1;
      const r = this._skinRow(t.table[i], line, now);
      if (r.problem) {
        invalid.push({ line, date: this._plain(t.table[i][0]), problem: r.problem });
        continue;
      }
      const row = r.row;
      row.content = this._contentOf(row);
      const base = `${row.date}:${row.content}`;
      const n = (seen.get(base) || 0) + 1;
      seen.set(base, n);
      row.externalKey = `${this.SKIN_PREFIX}${base}:${n}`;
      if (row.externalKey.length > this.KEY_MAX) {
        seen.set(base, n - 1);
        invalid.push({ line, date: row.date, problem: "目印が長すぎます（値の桁数が多すぎます）" });
        continue;
      }
      rows.push(row);
    }
    return { ok: true, rows, invalid, total: t.table.length - 1 };
  },

  // 画面・レポートに出す文字から、制御文字と改行を除く
  _plain(s) {
    return String(s === undefined || s === null ? "" : s).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, "").slice(0, 200);
  },

  // 肌 CSV 自体の集計（旧ツールの画面と見比べる）
  skinSummary(rows, invalid = []) {
    const dated = rows.concat(invalid.filter((r) => RecordLogic.isRealDate(r.date))).map((r) => r.date).sort();
    const months = new Map();
    for (const d of dated) months.set(d.slice(0, 7), (months.get(d.slice(0, 7)) || 0) + 1);
    return { total: rows.length + invalid.length, from: dated[0] || null, to: dated[dated.length - 1] || null, months: [...months.entries()].map(([month, count]) => ({ month, count })) };
  },

  // ---------- 区分 ----------

  _existingSkinKeys(state) {
    const list = RecordLogic.list(state, "skinEntries");
    const keys = new Set();
    const byContent = new Map();
    const byDate = new Map();
    for (const e of list) {
      if (typeof e.externalKey === "string") keys.add(e.externalKey);
      const m = typeof e.externalKey === "string" ? /^skinlog:skin:c:(\d{4}-\d{2}-\d{2}):([^:]*:[0-9a-f]{16}):\d+$/.exec(e.externalKey) : null;
      if (m) {
        const arr = byContent.get(m[2]) || [];
        arr.push({ date: m[1], entry: e });
        byContent.set(m[2], arr);
      }
      const arr = byDate.get(e.date) || [];
      arr.push(e);
      byDate.set(e.date, arr);
    }
    return { keys, byContent, byDate };
  },

  // 行ごとの区分（上から判定）: imported | dateShifted | sameDay | new。取り込めない行は parseSkinCsv の invalid
  classifySkin(state, rows) {
    const ex = this._existingSkinKeys(state);
    return rows.map((row) => {
      if (ex.keys.has(row.externalKey)) return { row, status: "imported" };
      const sameDays = ex.byDate.get(row.date) || [];
      const shifted = (ex.byContent.get(row.content) || []).filter((x) => x.date !== row.date);
      if (shifted.length) return { row, status: "dateShifted", origDates: shifted.map((x) => x.date), sameDayAlso: sameDays.length > 0, sameDayTotals: sameDays.map((e) => e.total) };
      if (sameDays.length) return { row, status: "sameDay", sameDayTotals: sameDays.map((e) => e.total) };
      return { row, status: "new" };
    });
  },

  // 手動上書き（列15が1）の扱い。mode: "keep"（保存値のまま）| "calc"（計算に任せる）
  // 返り値: { override: null|{cycleDay, phase}, outOfRange: bool, empty: bool（手動だが使える値が無い） }
  overrideOf(row, mode = "keep") {
    if (!row.manual) return { override: null, outOfRange: false, empty: false };
    const day = row.cycleDay;
    const outOfRange = day !== null && !(day >= 1 && day <= SKIN_OVERRIDE_DAY_MAX);
    const ovDay = day !== null && !outOfRange ? day : null;
    const ovPhase = SKIN_OVERRIDE_PHASES.includes(row.phase) ? row.phase : null;
    const empty = ovDay === null && ovPhase === null;
    if (mode === "calc" || empty) return { override: null, outOfRange, empty };
    return { override: { cycleDay: ovDay, phase: ovPhase }, outOfRange, empty };
  },

  // ============ 月経 CSV ============

  // 返り値: { ok:true, rows:[{line,start,end,alt}], warnings } | { ok:false, code, message, rowErrors? }
  parseCycleCsv(text, now = new Date()) {
    const t = this._table(text, this.CYCLE_HEADER, this.MAX_CYCLE_ROWS, "月経 CSV");
    if (!t.ok) return t;
    const rows = t.table.slice(1).map((c, i) => ({ line: i + 2, start: c[0], end: c[1], alt: c[2] }));
    const rowErrors = this.validateCycleRows(rows, now);
    if (rowErrors.length) {
      return { ok: false, code: "ROW_ERRORS", message: "月経 CSV に取り込めない行があります。1行でも不正なら、月経は全体を取り込みません（1回欠けると周期が2倍に見えるため）。", rowErrors };
    }
    return { ok: true, rows, warnings: this.cycleWarnings(rows) };
  },

  // 返り値: [{ line, date, reason }]。空なら全行が正しい。ファイルの中の開始日の重複・期間の重なりも調べる
  validateCycleRows(rows, now = new Date()) {
    const errors = [];
    const today = RecordLogic.ymd(now);
    const add = (r, reason) => errors.push({ line: r.line, date: this._plain(r.start), reason });
    if (!Array.isArray(rows) || !rows.length) return [{ line: 0, date: "", reason: "月経の行がありません" }];
    const good = [];
    for (const r of rows) {
      if (!r || typeof r !== "object") {
        errors.push({ line: 0, date: "", reason: "行の形式が正しくありません" });
        continue;
      }
      if (!RecordLogic.isRealDate(r.start)) add(r, "開始日が実在しないか、形が違います");
      else if (r.start > today) add(r, "開始日が未来の日付です");
      else if (!RecordLogic.isRealDate(r.end)) add(r, "終了日が実在しないか、形が違います");
      else if (r.end > today) add(r, "終了日が未来の日付です");
      else if (r.end < r.start) add(r, "終了日が開始日より前です");
      else if (typeof r.alt !== "string") add(r, "別の開始日の形が違います");
      else if (r.alt !== "") {
        if (!RecordLogic.isRealDate(r.alt)) add(r, "別の開始日が実在しないか、形が違います");
        else if (r.alt === r.start) add(r, "別の開始日が開始日と同じです");
        else if (Math.abs(CycleLogic._diffDays(r.start, r.alt)) > this.ALT_MAX_DIFF) add(r, `別の開始日が開始日から${this.ALT_MAX_DIFF}日より離れています`);
        else if (r.alt > r.end) add(r, "別の開始日が終了日より後です");
        else if (r.alt > today) add(r, "別の開始日が未来の日付です");
        else good.push(r);
      } else good.push(r);
    }
    const starts = new Map();
    for (const r of good) {
      if (starts.has(r.start)) add(r, "開始日がファイルの中で重複しています");
      else starts.set(r.start, r);
    }
    const sorted = [...starts.values()].sort((a, b) => (a.start < b.start ? -1 : 1));
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].start <= sorted[i - 1].end) add(sorted[i], "期間がファイルの中の別の回と重なっています");
    }
    return errors.sort((a, b) => a.line - b.line);
  },

  // 注意だけ（止めない）: 15日以上の回、前後の開始日の間隔が20日未満・45日超
  cycleWarnings(rows) {
    const out = [];
    const sorted = rows.slice().sort((a, b) => (a.start < b.start ? -1 : 1));
    for (const r of sorted) {
      const days = CycleLogic._diffDays(r.start, r.end) + 1;
      if (days >= this.LONG_PERIOD_DAYS) out.push({ kind: "long", line: r.line, date: r.start, days });
    }
    for (let i = 1; i < sorted.length; i++) {
      const gap = CycleLogic._diffDays(sorted[i - 1].start, sorted[i].start);
      if (gap < CycleInsightLogic.CYCLE_MIN || gap > CycleInsightLogic.CYCLE_MAX) out.push({ kind: "gap", line: sorted[i].line, date: sorted[i].start, from: sorted[i - 1].start, days: gap });
    }
    return out;
  },

  // 区分（上から判定）: imported | overlapsOpen | endDiff | overlap | altStart | new
  classifyCycles(state, rows, now = new Date()) {
    const list = CycleLogic.list(state).filter((e) => e && typeof e === "object");
    return rows.map((row) => {
      const starts = row.alt ? [row.start, row.alt] : [row.start];
      if (list.some((e) => starts.includes(e.startDate) && e.endDate === row.end)) return { row, status: "imported" };
      const open = list.find((e) => e.endDate == null && CycleLogic._overlaps(row.start, row.end, e.startDate, null, now));
      if (open) return { row, status: "overlapsOpen", conflict: open };
      const target = list.find((e) => starts.includes(e.startDate) && e.endDate != null);
      if (target) return { row, status: "endDiff", target: { id: target.id, startDate: target.startDate, endDate: target.endDate } };
      const hit = list.find((e) => CycleLogic._overlaps(row.start, row.end, e.startDate, e.endDate, now));
      if (hit) return { row, status: "overlap", conflict: hit };
      return { row, status: row.alt ? "altStart" : "new" };
    });
  },

  CYCLE_CHOICES: { endDiff: ["keep", "fix"], altStart: ["healthcare", "legacy", "none"] },

  // 直近3つの完了周期の開始日と、周期の長さの推定。前後で変わるなら、次の予定日の目安が変わる
  estimateOf(list) {
    const s = { cycleEntries: list };
    const completed = CycleLogic.completedCycles(s).slice(-CycleLogic.CYCLES_FOR_ESTIMATE);
    return { length: CycleLogic.estimateCycleLength(s), starts: completed.map((c) => c.entry.startDate) };
  },
  estimateChange(beforeList, afterList) {
    const a = this.estimateOf(beforeList);
    const b = this.estimateOf(afterList);
    return { changed: a.length !== b.length || a.starts.join(",") !== b.starts.join(","), before: a, after: b };
  },

  // ============ 確認（保存しない）。確定処理も、同じ関数で区分をやり直す ============
  // input: { skin: { rows, picks }|null, cycles: { rows, choices }|null }
  //   picks[externalKey] = { add?: bool（同じ日・日付違いの行だけ）, override?: "keep"|"calc" }
  //   choices[line] = "keep"|"fix"（終了日が違う）／"healthcare"|"legacy"|"none"（開始日が違う）
  // 返り値: { ok:true, skin, cycles, afterCycles, records, ... } | { ok:false, code:"PLAN_INVALID", message, rowErrors }
  preview(state, input, now = new Date()) {
    const out = { ok: true, skin: null, cycles: null, pending: 0, blocked: [], afterCycles: null, records: [], cycleAdds: [], fixes: [], counts: { skin: 0, cycles: 0, fixes: 0 }, outOfRange: [], differs: [], signature: "" };
    const beforeCycles = CycleLogic.list(state).slice();
    let afterCycles = beforeCycles;
    const sig = { skin: {}, cycles: {}, differs: [] };

    // ---- 月経 ----
    if (input.cycles) {
      const rows = input.cycles.rows;
      const errs = this.validateCycleRows(rows, now);
      if (errs.length) return { ok: false, code: "PLAN_INVALID", message: "月経 CSV に取り込めない行があります。", rowErrors: errs };
      const choices = input.cycles.choices || {};
      const items = this.classifyCycles(state, rows, now).map((it) => {
        const choice = choices[it.row.line];
        const allowed = this.CYCLE_CHOICES[it.status];
        const picked = allowed && allowed.includes(choice) ? choice : null;
        let act = null; // { kind:"add"|"fix", ... }
        if (it.status === "new") act = { kind: "add", startDate: it.row.start, endDate: it.row.end };
        else if (it.status === "altStart") {
          if (picked === "healthcare") act = { kind: "add", startDate: it.row.start, endDate: it.row.end };
          else if (picked === "legacy") act = { kind: "add", startDate: it.row.alt, endDate: it.row.end };
        } else if (it.status === "endDiff" && picked === "fix") {
          act = { kind: "fix", id: it.target.id, startDate: it.target.startDate, endDate: it.target.endDate, newEndDate: it.row.end };
        }
        if (allowed && !picked) out.pending++;
        return { ...it, choice: picked, act, blocked: null };
      });
      // planPast。重なって通らない行は、理由を付けて外し、残りで作り直す（ほかの行の選択は残す）
      let active = items.filter((it) => it.act);
      let plan;
      for (;;) {
        const adds = active.filter((it) => it.act.kind === "add");
        const fixes = active.filter((it) => it.act.kind === "fix");
        plan = CycleLogic.planPast(beforeCycles, { adds: adds.map((it) => it.act), endFixes: fixes.map((it) => it.act) }, now);
        if (plan.ok) break;
        const bad = plan.kind === "add" ? adds[plan.index] : plan.kind === "fix" ? fixes[plan.index] : null;
        if (!bad) return { ok: false, code: "PLAN_INVALID", message: plan.message, rowErrors: [] };
        bad.blocked = plan.message;
        out.blocked.push({ line: bad.row.line, message: plan.message });
        active = active.filter((it) => it !== bad);
      }
      afterCycles = plan.list;
      out.cycleAdds = active.filter((it) => it.act.kind === "add").map((it) => ({ line: it.row.line, startDate: it.act.startDate, endDate: it.act.endDate }));
      out.fixes = plan.fixed.map((f, i) => ({ ...f, line: active.filter((it) => it.act.kind === "fix")[i].row.line }));
      out.counts.cycles = out.cycleAdds.length;
      out.counts.fixes = out.fixes.length;
      out.cycles = { items, summary: this.cycleSummary(rows, state, items), warnings: this.cycleWarnings(rows) };
      for (const it of items) sig.cycles[it.row.line] = `${it.status}${it.target ? `#${it.target.id}@${it.target.startDate}~${it.target.endDate}` : ""}`;
    }
    out.afterCycles = afterCycles;
    out.estimate = this.estimateChange(beforeCycles, afterCycles);

    // ---- 肌 ----
    if (input.skin) {
      const picks = input.skin.picks || {};
      const afterState = { cycleEntries: afterCycles };
      const items = this.classifySkin(state, input.skin.rows).map((it) => {
        const pick = picks[it.row.externalKey] || {};
        const willAdd = it.status === "new" || ((it.status === "sameDay" || it.status === "dateShifted") && pick.add === true);
        const mode = pick.override === "calc" ? "calc" : "keep";
        const ov = this.overrideOf(it.row, "keep");
        let differs = false;
        let autoDay = null;
        if (it.row.manual) {
          const auto = SkinLogic.auto(afterState, it.row.date, now);
          autoDay = auto.day;
          if (ov.override) differs = (ov.override.cycleDay !== null && ov.override.cycleDay !== auto.day) || (ov.override.phase !== null && ov.override.phase !== auto.phase);
        }
        return { ...it, willAdd, mode, differs: willAdd && differs, outOfRange: ov.outOfRange, emptyOverride: ov.empty, autoDay };
      });
      const records = [];
      const added = [];
      for (const it of items) {
        sig.skin[it.row.externalKey] = it.status;
        if (!it.willAdd) continue;
        const o = this.overrideOf(it.row, it.mode);
        const built = SkinLogic._build({ date: it.row.date, ...it.row.values, memo: it.row.memo, override: o.override, legacy: it.row.legacy }, now, "import", it.row.externalKey);
        if (!built.ok) return { ok: false, code: "PLAN_INVALID", message: `肌 ${it.row.line}行目: ${built.message}`, rowErrors: [{ line: it.row.line, date: it.row.date, reason: built.message }] };
        records.push(built.record);
        added.push(it);
        if (it.differs) sig.differs.push(it.row.externalKey);
      }
      out.records = records;
      out.added = added;
      out.counts.skin = records.length;
      out.outOfRange = items.filter((it) => it.outOfRange).map((it) => ({ line: it.row.line, date: it.row.date, raw: this._plain(it.row.raw[15]), autoDay: it.autoDay, status: it.status, willAdd: it.willAdd }));
      out.differs = items.filter((it) => it.differs);
      out.skin = { items, invalid: input.skin.invalid || [], summary: this.skinSummary(input.skin.rows, input.skin.invalid || []) };
    }

    out.signature = this.canonical(sig);
    const total = out.counts.skin + out.counts.cycles + out.counts.fixes;
    out.total = total;
    out.canCommit = out.pending === 0 && out.blocked.length === 0 && total > 0;
    out.disabledReason = out.pending > 0 ? `あと${out.pending}件選んでください` : out.blocked.length ? "重なる回があります" : total === 0 ? "追加するものがありません" : null;
    return out;
  },

  cycleSummary(rows, state, items) {
    const counts = {};
    for (const it of items) counts[it.status] = (counts[it.status] || 0) + 1;
    return { total: rows.length, counts, before: CycleLogic.list(state).length };
  },

  // 確認画面で押せるようになったときの案（確定処理へ渡す）。baselines: [バックアップ時, 確認画面の作成時]
  makePlan(state, input, now, baselines, options = {}) {
    const pv = this.preview(state, input, now);
    if (!pv.ok) return pv;
    return { ok: true, preview: pv, plan: { kind: "import", baselines, skin: input.skin || null, cycles: input.cycles || null, expect: pv.signature, ...options } };
  },

  // ============ 容量の見込み（§4-6） ============
  // usage: BackupUI.storageUsage の結果。stateLen/newStateLen: 保存データの文字数（今・取り込み後）。copyLen: 「復元前の控え」の文字数（あれば、その差だけ要る）
  capacityEstimate({ usage, stateLen, newStateLen, copyLen = 0, limit = this.STORAGE_LIMIT_CHARS }) {
    const grow = Math.max(0, newStateLen - stateLen);
    const restore = copyLen > 0 ? Math.max(0, newStateLen - copyLen) : newStateLen;
    const need = (usage ? usage.total : 0) + grow + restore;
    return { grow, restore, need, over: need > limit, limit };
  },

  // ============ 確定（取り込み・取り消し共通）。同期処理だけ ============

  _fail(code, extra) {
    return { ok: false, code, ...extra };
  },
  _setReadOnly(reason) {
    Storage.readOnly = true;
    Storage.readOnlyReason = reason;
  },
  _isQuota(e) {
    return !!e && (e.name === "QuotaExceededError" || e.code === 22 || /quota/i.test(String(e.message || "")));
  },

  // 確定の種類の表（v36.5.1 §5-1）。持ち主は owner（null は ImportLogic 自身。関数は呼ぶときに名前で引く）
  //  keys：書き換えてよい最上位のキー（許可キー）。backup："first" は基準の1つ目が常にバックアップ時、"twoBaselines" は基準が2つのときだけ
  //  verify：新しい4種だけ。commit が直接呼ぶ照合の関数の名前（案を作る処理が返す verify は使わない）
  COMMIT_KINDS: {
    import: { owner: null, plan: "_planImport", verify: null, keys: ["cycleEntries", "skinEntries"], backup: "first", paste: false },
    undo: { owner: null, plan: "_planUndo", verify: null, keys: ["cycleEntries", "skinEntries"], backup: "none", paste: false },
    pasteSkin: { owner: () => PasteLogic, plan: "_planPasteSkin", verify: "verifyPasteSkin", keys: ["skinEntries"], backup: "twoBaselines", paste: true, changed: true },
    pastePlacenta: { owner: () => PasteLogic, plan: "_planPastePlacenta", verify: "verifyPastePlacenta", keys: ["placentaEntries"], backup: "none", paste: true, changed: true },
    undoPasteSkin: { owner: () => PasteLogic, plan: "_planUndoPasteSkin", verify: "verifyUndoPasteSkin", keys: ["skinEntries"], backup: "none", paste: true, changed: false },
    undoPastePlacenta: { owner: () => PasteLogic, plan: "_planUndoPastePlacenta", verify: "verifyUndoPastePlacenta", keys: ["placentaEntries"], backup: "none", paste: true, changed: false },
  },

  commit(state, plan) {
    // F: 時刻は中で1回だけ
    const now = this._now();
    const nowIso = now.toISOString();
    // 種類は、表が自分で持つキーだけ（constructor・["import"] なども断る）
    const spec = !!plan && typeof plan.kind === "string" && Object.prototype.hasOwnProperty.call(this.COMMIT_KINDS, plan.kind) ? this.COMMIT_KINDS[plan.kind] : null;
    if (!spec || !Array.isArray(plan.baselines)) return this._fail("PLAN_INVALID", { message: "確定する内容の形式が正しくありません。" });

    // 1
    if (Storage.readOnly) return this._fail("READ_ONLY");
    // 2
    if (typeof SheetsSync !== "undefined" && SheetsSync && SheetsSync._inFlight) return this._fail("SYNC_BUSY");
    // 3
    let prevRaw;
    try {
      prevRaw = localStorage.getItem(STORAGE_KEY);
    } catch (_) {
      return this._unknown(null);
    }
    const stored = this._validRaw(prevRaw);
    if (!stored) return this._unknown(null); // 手順3で止まったときの控えは、画面の内容（state）
    // 4
    if (stored.schemaVersion > SCHEMA_VERSION) {
      this._setReadOnly("newerSchema");
      return this._fail("READ_ONLY");
    }
    if (stored.schemaVersion < SCHEMA_VERSION) return this._mismatch();
    // 5
    if (this.canonicalRaw(prevRaw) !== this.canonicalState(state)) return this._mismatch();
    // 6（バックアップ時を先に見る）
    for (let i = 0; i < plan.baselines.length; i++) {
      const backupSide = i === 0 && (spec.backup === "first" || (spec.backup === "twoBaselines" && plan.baselines.length === 2));
      if (!this.sameContent(prevRaw, plan.baselines[i])) return this._fail("STALE_PREVIEW", { against: backupSide ? "backup" : "preview" });
    }
    if (!plan.baselines.length) return this._fail("PLAN_INVALID", { message: "基準になる保存内容がありません。" });

    // 7〜9: 内容の検査と、返り値の組み立て（書く前にすべて終える）
    let built;
    let json;
    let verified;
    let next;
    try {
      const base = JSON.parse(JSON.stringify(state));
      const owner = spec.owner ? spec.owner() : this;
      let own = null; // 新しい4種だけ：比較元・plan の写し（案を作る処理には渡さない）
      if (spec.paste) {
        own = this._pastePrepare(spec, plan, state, prevRaw);
        if (own.fail) return own.fail;
        // 案を作る処理に渡すのは base・plan の写し（backupText なし）・now だけ
        built = owner[spec.plan](base, own.planForPlan, now, nowIso);
      } else {
        built = owner[spec.plan](base, plan, now, nowIso);
      }
      if (!built.ok) return built;
      let keys;
      if (spec.paste) {
        // 7の5：バックアップの証明は commit 自身が調べる（PasteLogic には prevRaw も backupText も渡さない）
        const proof = this._backupProof(spec, plan, own, prevRaw);
        if (proof) return proof;
        next = built.next;
        keys = spec.keys.slice().sort().join(",");
        if (!this._isObj(next) || Object.keys(next).sort().join(",") !== keys || !spec.keys.every((k) => Array.isArray(next[k]))) {
          return this._fail("PLAN_INVALID", { message: "書き換える項目が、許されたものと一致しません。" });
        }
      } else {
        next = { cycleEntries: built.cycles, skinEntries: built.skins };
      }
      // 8
      const nextState = { ...base, ...next };
      json = JSON.stringify({ schemaVersion: nextState.schemaVersion, ...nextState });
      // 9
      verified = JSON.parse(json);
      const problems = spec.paste ? this._pasteProblems(spec, owner, own, json, now) : built.verify(verified);
      if (problems.length) return this._fail("VERIFY_FAILED", { problems });
      const check = Backup.selfCheck(Backup.serialize(verified));
      if (!check.ok) return this._fail("VERIFY_FAILED", { problems: ["selfCheck"], message: check.message });
    } catch (e) {
      return this._fail("VERIFY_FAILED", { problems: ["exception"] });
    }

    // 10: 書く直前に、保存データが変わっていないか確かめ直す
    let cur;
    try {
      cur = localStorage.getItem(STORAGE_KEY);
    } catch (_) {
      return this._unknown(prevRaw);
    }
    if (cur !== prevRaw) {
      if (this._validRaw(cur)) return this._staleTab();
      return this._unknown(prevRaw);
    }

    // 11
    let writeError = null;
    try {
      localStorage.setItem(STORAGE_KEY, json);
    } catch (e) {
      writeError = e;
    }

    // 12
    let back;
    try {
      back = localStorage.getItem(STORAGE_KEY);
    } catch (_) {
      return this._unknown(prevRaw);
    }
    if (back !== json) {
      if (back === prevRaw) return this._fail("NOT_WRITTEN", { quota: this._isQuota(writeError) });
      if (this._validRaw(back)) return this._staleTab();
      // 空・無い・壊れている・版が読めない: 前の内容を書き戻して確かめる
      try {
        localStorage.setItem(STORAGE_KEY, prevRaw);
        if (localStorage.getItem(STORAGE_KEY) === prevRaw) return this._fail("ROLLED_BACK");
      } catch (_) {
        // 下へ
      }
      return this._unknown(prevRaw);
    }

    // 13（next にあるキーだけ差し替える）
    for (const k of Object.keys(next)) state[k] = verified[k];
    Storage._notifySaved();
    return built.result;
  },

  // ---------- 新しい4種（v36.5.1）の、commit 自身の検査 ----------

  // 比較元：prevRaw から別に作る。ui だけは保存データと state で違うことがあるので、state.ui の写しに置き換える（無ければキーも外す）
  _comparisonOf(prevRaw, state) {
    const cmp = JSON.parse(prevRaw);
    if (this._isObj(state) && Object.prototype.hasOwnProperty.call(state, "ui")) cmp.ui = JSON.parse(JSON.stringify(state.ui));
    else delete cmp.ui;
    return cmp;
  },

  // 手順7の最初：plan の写しと比較元を作る（案を作る処理を呼ぶ前）。返り値：{ fail } | { planForPlan, planForVerify, planCopy, cmp, hasReplace, hasBackupText, backupText }
  _pastePrepare(spec, plan, state, prevRaw) {
    const hasBackupText = Object.prototype.hasOwnProperty.call(plan, "backupText");
    const backupText = hasBackupText ? plan.backupText : undefined;
    const rest = {};
    for (const k of Object.keys(plan)) if (k !== "backupText") rest[k] = plan[k]; // 最大5MBの写しを避ける
    const snap = JSON.stringify(rest);
    const planForPlan = JSON.parse(snap);
    const planForVerify = JSON.parse(snap);
    const planCopy = JSON.parse(snap);
    const n = plan.baselines.length;
    if (spec.backup === "twoBaselines" ? n < 1 || n > 2 : n !== 1) return { fail: this._fail("PLAN_INVALID", { message: "基準になる保存内容の数が正しくありません。" }) };
    const hasReplace = plan.kind === "pasteSkin" && Array.isArray(planCopy.rows) && planCopy.rows.some((r) => this._isObj(r) && r.action === "replace");
    return { planForPlan, planForVerify, planCopy, cmp: this._comparisonOf(prevRaw, state), hasReplace, hasBackupText, backupText };
  },

  // 7の5：置き換えがあるのに、照合済みのバックアップの証明が無ければ断る（BACKUP_REQUIRED）。画面からの「照合済み」は受け取らず、ファイルの文字から調べ直す
  _backupProof(spec, plan, own, prevRaw) {
    if (spec.backup !== "twoBaselines") return null;
    if (own.hasReplace) {
      let ok = false;
      if (plan.baselines.length === 2 && typeof own.backupText === "string") {
        const chk = this.checkBackupFile(own.backupText, prevRaw);
        ok = !!chk && chk.ok === true && chk.same === true;
      }
      if (!ok) return this._fail("PLAN_INVALID", { reason: "BACKUP_REQUIRED", message: "置き換えの前に、直前のバックアップの照合が必要です。" });
      return null;
    }
    // 置き換えが無いのに、基準が2つある・backupText がある
    if (plan.baselines.length !== 1 || own.hasBackupText) return this._fail("PLAN_INVALID", { reason: "BACKUP_UNEXPECTED", message: "置き換えが無いのに、バックアップの証明が付いています。" });
    return null;
  },

  // 手順9（新しい4種）：表にある照合の関数を commit が直接呼ぶ。対象外のキーの検査と、変わった既存記録の検査も commit 自身が行う
  _pasteProblems(spec, owner, own, json, now) {
    const problems = [];
    const cmp = own.cmp;
    const after = JSON.parse(json);
    problems.push(...this._otherKeysProblems(cmp, after, spec.keys));
    if (spec.changed) problems.push(...this._changedProblems(cmp, after, spec.keys[0], own.planCopy));
    const cmp2 = this._comparisonOf(JSON.stringify(cmp), cmp); // 照合の関数に渡す写し（commit 自身の検査の元は変えさせない）
    const verdict = owner[spec.verify](cmp2, JSON.parse(json), own.planForVerify, now);
    if (!Array.isArray(verdict)) problems.push("verifyResult");
    else problems.push(...verdict);
    return problems;
  },

  // 変わった既存記録の集合が、置き換えの target の集合と完全に同じか（追加だけなら空集合）。位置ごとに canonical で比べる
  _changedProblems(cmp, after, key, planCopy) {
    const problems = [];
    const before = Array.isArray(cmp[key]) ? cmp[key] : [];
    const out = Array.isArray(after[key]) ? after[key] : [];
    if (out.length < before.length) problems.push(`shorter:${key}`);
    const changed = [];
    for (let i = 0; i < Math.min(before.length, out.length); i++) {
      if (this.canonical(before[i]) === this.canonical(out[i])) continue;
      const a = before[i];
      const b = out[i];
      if (!this._isObj(a) || !this._isObj(b) || a.id !== b.id) problems.push(`reordered:${key}:${i}`);
      else changed.push(a.id);
    }
    const targets = [];
    if (key === "skinEntries" && this._isObj(planCopy) && Array.isArray(planCopy.rows)) {
      for (const r of planCopy.rows) if (this._isObj(r) && r.action === "replace") targets.push(this._isObj(r.target) ? r.target.id : undefined);
    }
    const norm = (list) => list.map((x) => this.canonical(x)).sort().join("|");
    if (norm(changed) !== norm(targets)) problems.push(`changed:${key}`);
    return problems;
  },

  _unknown(prevRaw) {
    this._setReadOnly("importFailedUnknown");
    return this._fail("UNKNOWN_STATE", { prevRaw });
  },
  _mismatch() {
    this._setReadOnly("stateMismatch");
    return this._fail("STATE_MISMATCH");
  },
  _staleTab() {
    this._setReadOnly("staleTab");
    return this._fail("STALE_TAB");
  },

  // ---------- 取り込みの案（7） ----------
  // 返り値: { ok:true, cycles, skins, verify(parsedAfter)→[問題], result } | { ok:false, code, ... }
  _planImport(base, plan, now, nowIso) {
    const pv = this.preview(base, { skin: plan.skin, cycles: plan.cycles }, now);
    if (!pv.ok) return this._fail("PLAN_INVALID", { message: pv.message, rowErrors: pv.rowErrors });
    if (typeof plan.expect !== "string") return this._fail("PLAN_INVALID", { message: "確認した内容の控えがありません。" });
    if (pv.pending > 0) return this._fail("PLAN_INVALID", { message: "選んでいない回があります。", pending: pv.pending });
    if (pv.blocked.length) return this._fail("PLAN_INVALID", { message: "選んだ結果で期間が重なる回があります。", blocked: pv.blocked });
    if (pv.signature !== plan.expect) return this._fail("STALE_PREVIEW", { against: "preview" });
    if (pv.total === 0) return this._fail("PLAN_INVALID", { message: "追加するものがありません。" });

    const skinBefore = Array.isArray(base.skinEntries) ? base.skinEntries : [];
    const idBase = nextSequentialId(skinBefore);
    const skins = [...skinBefore, ...pv.records.map((r, i) => ({ id: idBase + i, ...r }))];
    const cycles = pv.afterCycles;
    const before = { cycleEntries: CycleLogic.list(base).slice(), skinEntries: skinBefore.slice() };
    // 照合の元になる値は、CSV の文字と本人の選択から作り直す（組み立てた記録は使わない）
    const exp = {
      skin: (pv.added || []).map((it) => ({ row: it.row, mode: it.mode })),
      cycleAdds: this._expectedAdds(base, plan, now),
      // 終了日の修正の期待値は、planPast の出力ではなく、CSV の行と本人の選択から作り直す
      fixes: this._expectedFixes(base, plan, now),
    };
    const outOfRangeDays = (pv.added || []).filter((it) => it.outOfRange).map((it) => ({ line: it.row.line, date: it.row.date, raw: this._plain(it.row.raw[15]), autoDay: it.autoDay }));
    const result = {
      ok: true,
      outOfRangeDays,
      counts: { skinBefore: skinBefore.length, skinAfter: skins.length, cycleBefore: before.cycleEntries.length, cycleAfter: cycles.length },
      added: { skin: pv.records.length, cycles: pv.cycleAdds.length },
      fixed: pv.fixes.map((f) => ({ startDate: f.startDate, before: f.before, after: f.after })),
      verified: true,
      createdAt: nowIso,
    };
    return { ok: true, cycles, skins, result, verify: (after) => this.verifyImport(base, after, exp, nowIso) };
  },

  _expectedAdds(base, plan, now) {
    if (!plan.cycles) return [];
    const choices = plan.cycles.choices || {};
    const out = [];
    for (const it of this.classifyCycles(base, plan.cycles.rows, now)) {
      const c = choices[it.row.line];
      if (it.status === "new" || (it.status === "altStart" && c === "healthcare")) out.push({ startDate: it.row.start, endDate: it.row.end });
      else if (it.status === "altStart" && c === "legacy") out.push({ startDate: it.row.alt, endDate: it.row.end });
    }
    return out;
  },
  _expectedFixes(base, plan, now) {
    if (!plan.cycles) return [];
    const choices = plan.cycles.choices || {};
    return this.classifyCycles(base, plan.cycles.rows, now)
      .filter((it) => it.status === "endDiff" && choices[it.row.line] === "fix")
      .map((it) => ({ id: it.target.id, before: it.target.endDate, after: it.row.end }));
  },

  // ---------- 照合（9）。CSV から作り直した値と本人の選択を元に、書く前の案を確かめる。返り値: 問題の一覧（空なら合格） ----------
  _expectedSkinRecord(row, mode, nowIso) {
    const c = row.raw;
    const num = (t) => (t === "" ? null : Number(t));
    const rec = { date: c[0], memo: RecordLogic.normalizeMemo(c[19]), source: "import", externalKey: row.externalKey, createdAt: nowIso, updatedAt: nowIso };
    SKIN_FIELDS.forEach((f, i) => (rec[f.key] = num(c[2 + i])));
    let override = null;
    if (c[14] === "1" && mode !== "calc") {
      const day = num(c[15]);
      const dayOk = day !== null && day >= 1 && day <= SKIN_OVERRIDE_DAY_MAX;
      const phase = SKIN_OVERRIDE_PHASES.includes(c[13]) ? c[13] : null;
      override = !dayOk && phase === null ? null : { cycleDay: dayOk ? day : null, phase };
    }
    rec.override = override;
    rec.legacy = { phase: c[13], phaseOverride: num(c[14]), cycleDay: num(c[15]), avgCycle: num(c[16]), cycleLength: num(c[17]), lutealLen: num(c[18]) };
    return rec;
  },

  _withoutId(rec) {
    const o = { ...rec };
    delete o.id;
    return o;
  },

  _otherKeysProblems(before, after, skip) {
    const problems = [];
    const a = Object.keys(before).sort().join(",");
    const b = Object.keys(after).sort().join(",");
    if (a !== b) problems.push("topKeys");
    for (const k of Object.keys(before)) {
      if (skip.includes(k)) continue;
      if (this.canonical(before[k]) !== this.canonical(after[k])) problems.push(`other:${k}`);
    }
    return problems;
  },

  verifyImport(before, after, exp, nowIso) {
    const problems = [];
    if (!this._isObj(after)) return ["notObject"];
    const bSkin = Array.isArray(before.skinEntries) ? before.skinEntries : [];
    const aSkin = Array.isArray(after.skinEntries) ? after.skinEntries : [];
    const bCyc = CycleLogic.list(before);
    const aCyc = Array.isArray(after.cycleEntries) ? after.cycleEntries : [];

    // 肌の追加
    if (aSkin.length !== bSkin.length + exp.skin.length) problems.push("skinCount");
    else {
      if (this.canonical(aSkin.slice(0, bSkin.length)) !== this.canonical(bSkin)) problems.push("skinExisting");
      const tail = aSkin.slice(bSkin.length);
      const ids = new Set(bSkin.map((e) => e && e.id));
      exp.skin.forEach(({ row, mode }, i) => {
        const rec = tail.find((r) => r && r.externalKey === row.externalKey);
        if (!rec || tail[i] !== rec) return problems.push(`skinMissing:${row.line}`);
        if (!Number.isInteger(rec.id) || ids.has(rec.id)) problems.push(`skinId:${row.line}`);
        ids.add(rec.id);
        if (this.canonical(this._withoutId(rec)) !== this.canonical(this._expectedSkinRecord(row, mode, nowIso))) problems.push(`skinValue:${row.line}`);
      });
      // 範囲外の手動 Day（今回追加した行のうち）。件数、legacy.cycleDay が CSV の値、legacy.phaseOverride が 1、override に Day が入っていない
      const expectedOut = exp.skin.filter(({ row }) => row.manual && row.cycleDay !== null && !(row.cycleDay >= 1 && row.cycleDay <= SKIN_OVERRIDE_DAY_MAX));
      const foundOut = tail.filter((r) => r && r.legacy && r.legacy.phaseOverride === 1 && r.legacy.cycleDay !== null && !(r.legacy.cycleDay >= 1 && r.legacy.cycleDay <= SKIN_OVERRIDE_DAY_MAX));
      if (expectedOut.length !== foundOut.length) problems.push("outOfRangeCount");
      for (const { row } of expectedOut) {
        const rec = tail.find((r) => r && r.externalKey === row.externalKey);
        if (!rec || !rec.legacy || rec.legacy.cycleDay !== Number(row.raw[15]) || rec.legacy.phaseOverride !== 1 || (rec.override && rec.override.cycleDay !== null && rec.override.cycleDay !== undefined)) problems.push(`outOfRange:${row.line}`);
      }
    }

    // 月経
    if (aCyc.length !== bCyc.length + exp.cycleAdds.length) problems.push("cycleCount");
    else {
      const fixById = new Map(exp.fixes.map((f) => [f.id, f]));
      bCyc.forEach((e, i) => {
        const a = aCyc[i];
        const fix = fixById.get(e.id);
        if (!fix) {
          if (this.canonical(a) !== this.canonical(e)) problems.push(`cycleExisting:${e.id}`);
          return;
        }
        const strip = (x) => {
          const o = { ...x };
          delete o.endDate;
          delete o.updatedAt;
          return this.canonical(o);
        };
        if (!a || strip(a) !== strip(e) || a.endDate !== fix.after || a.updatedAt !== nowIso || e.endDate !== fix.before) problems.push(`cycleFix:${e.id}`);
      });
      const maxId = bCyc.reduce((m, e) => Math.max(m, typeof e.id === "number" ? e.id : 0), 0);
      const tail = aCyc.slice(bCyc.length);
      exp.cycleAdds.forEach((a, i) => {
        const rec = tail[i];
        const want = { startDate: a.startDate, endDate: a.endDate, comment: "", source: "import", createdAt: nowIso, updatedAt: nowIso };
        if (!rec || !Number.isInteger(rec.id) || rec.id <= maxId || this.canonical(this._withoutId(rec)) !== this.canonical(want)) problems.push(`cycleAdd:${i}`);
      });
      if (new Set(aCyc.map((e) => e && e.id)).size !== aCyc.length) problems.push("cycleIds");
    }

    // その他: 最上位キーの集合が同じ。2つのキー以外は canonical が同じ（Placenta・ui を含む）
    problems.push(...this._otherKeysProblems(before, after, ["skinEntries", "cycleEntries"]));
    return problems;
  },

  // ---------- 取り消しの案（7） ----------
  _isImportedSkin(e) {
    return !!e && e.source === "import" && typeof e.externalKey === "string" && e.externalKey.startsWith(this.SKIN_PREFIX);
  },
  _isImportedCycle(e) {
    return !!e && e.source === "import";
  },
  // createdAt が同じ取り込みのまとまり。removable は updatedAt が createdAt のまま（直していない）記録
  _batchOf(state, createdAt) {
    const skin = RecordLogic.list(state, "skinEntries").filter((e) => this._isImportedSkin(e) && e.createdAt === createdAt);
    const cycles = CycleLogic.list(state).filter((e) => e && this._isImportedCycle(e) && e.createdAt === createdAt);
    const split = (list) => ({ all: list, remove: list.filter((e) => e.updatedAt === e.createdAt), keep: list.filter((e) => e.updatedAt !== e.createdAt) });
    return { skin: split(skin), cycles: split(cycles) };
  },

  _outOfRangeEntry(state, e, now) {
    const l = e.legacy;
    if (!l || l.phaseOverride !== 1 || !Number.isInteger(l.cycleDay) || (l.cycleDay >= 1 && l.cycleDay <= SKIN_OVERRIDE_DAY_MAX)) return null;
    const m = /^skinlog:skin:c:(\d{4}-\d{2}-\d{2}):/.exec(e.externalKey || "");
    const auto = SkinLogic.auto(state, e.date, now);
    const manual = e.override && e.override.cycleDay !== null && e.override.cycleDay !== undefined ? e.override.cycleDay : null;
    return { line: null, date: e.date, originalDate: m && m[1] !== e.date ? m[1] : null, raw: l.cycleDay, autoDay: auto.day === undefined ? null : auto.day, manualDay: manual };
  },

  // 履歴用: 取り込みごとの件数と、範囲外の手動 Day の一覧（legacy から作る）
  outOfRangeDays(state, createdAt, now = new Date()) {
    return this._batchOf(state, createdAt).skin.all.map((e) => this._outOfRangeEntry(state, e, now)).filter(Boolean);
  },
  // 取り込み履歴（新しい順）。終了日を直しただけの既存の回は数えない（source が無い）
  history(state, now = new Date()) {
    const stamps = new Set();
    for (const e of RecordLogic.list(state, "skinEntries")) if (this._isImportedSkin(e)) stamps.add(e.createdAt);
    for (const e of CycleLogic.list(state)) if (e && this._isImportedCycle(e)) stamps.add(e.createdAt);
    return [...stamps]
      .sort((a, b) => String(b).localeCompare(String(a)))
      .map((createdAt) => {
        const b = this._batchOf(state, createdAt);
        return {
          createdAt,
          skin: { total: b.skin.all.length, removable: b.skin.remove.length, kept: b.skin.keep.length },
          cycles: { total: b.cycles.all.length, removable: b.cycles.remove.length, kept: b.cycles.keep.length },
          outOfRange: this.outOfRangeDays(state, createdAt, now),
        };
      });
  },

  // 取り消しの確認（保存しない）。返り値: { createdAt, remove:{skin,cycles}, keep:{skin,cycles}, kept:[{kind,date}], outOfRange（消える記録の）, estimate, expected }
  undoPreview(state, createdAt, now = new Date()) {
    const b = this._batchOf(state, createdAt);
    const afterCycles = CycleLogic.list(state).filter((e) => !b.cycles.remove.includes(e));
    const kept = [
      ...b.skin.keep.map((e) => ({ kind: "skin", date: e.date })),
      ...b.cycles.keep.map((e) => ({ kind: "cycle", date: e.startDate })),
    ].sort((x, y) => String(x.date).localeCompare(String(y.date)));
    return {
      createdAt,
      remove: { skin: b.skin.remove.length, cycles: b.cycles.remove.length },
      keep: { skin: b.skin.keep.length, cycles: b.cycles.keep.length },
      kept,
      outOfRange: b.skin.remove.map((e) => this._outOfRangeEntry(state, e, now)).filter(Boolean),
      estimate: this.estimateChange(CycleLogic.list(state), afterCycles),
      expected: { skin: b.skin.remove.length, cycles: b.cycles.remove.length, keptSkin: b.skin.keep.length, keptCycles: b.cycles.keep.length },
    };
  },
  makeUndoPlan(state, createdAt, baselines, now = new Date()) {
    const pv = this.undoPreview(state, createdAt, now);
    return { preview: pv, plan: { kind: "undo", baselines, createdAt, expected: pv.expected } };
  },

  _planUndo(base, plan, now) {
    if (typeof plan.createdAt !== "string" || !this._isObj(plan.expected)) return this._fail("PLAN_INVALID", { message: "取り消す内容を確かめられませんでした。" });
    const b = this._batchOf(base, plan.createdAt);
    const e = plan.expected;
    if (b.skin.remove.length !== e.skin || b.cycles.remove.length !== e.cycles || b.skin.keep.length !== e.keptSkin || b.cycles.keep.length !== e.keptCycles) {
      return this._fail("STALE_PREVIEW", { against: "preview" });
    }
    if (!b.skin.remove.length && !b.cycles.remove.length) return this._fail("PLAN_INVALID", { message: "消せる記録がありません。" });
    const skinBefore = RecordLogic.list(base, "skinEntries");
    const cycBefore = CycleLogic.list(base);
    const skins = (Array.isArray(base.skinEntries) ? base.skinEntries : []).filter((x) => !b.skin.remove.includes(x));
    const cycles = (Array.isArray(base.cycleEntries) ? base.cycleEntries : []).filter((x) => !b.cycles.remove.includes(x));
    // 取り消す前の月経で計算した Day
    const removedOutOfRange = b.skin.remove.map((x) => this._outOfRangeEntry(base, x, now)).filter(Boolean).map((x) => ({ date: x.date, originalDate: x.originalDate, raw: x.raw, autoDay: x.autoDay, manualDay: x.manualDay }));
    const result = {
      ok: true,
      removed: { skin: b.skin.remove.length, cycles: b.cycles.remove.length },
      kept: [...b.skin.keep.map((x) => ({ kind: "skin", date: x.date })), ...b.cycles.keep.map((x) => ({ kind: "cycle", date: x.startDate }))].sort((x, y) => String(x.date).localeCompare(String(y.date))),
      removedOutOfRange,
      counts: { skinBefore: skinBefore.length, skinAfter: skins.length, cycleBefore: cycBefore.length, cycleAfter: cycles.length },
      verified: true,
    };
    const removedSkinIds = new Set(b.skin.remove.map((x) => x.id));
    const removedCycIds = new Set(b.cycles.remove.map((x) => x.id));
    return {
      ok: true,
      cycles,
      skins,
      result,
      verify: (after) => this.verifyUndo(base, after, { skin: removedSkinIds, cycles: removedCycIds }),
    };
  },

  // 照合: 対象だけが無くなり、ほかは同じ
  verifyUndo(before, after, removed) {
    const problems = [];
    if (!this._isObj(after)) return ["notObject"];
    const rawSkin = Array.isArray(before.skinEntries) ? before.skinEntries.filter((e) => !(e && removed.skin.has(e.id))) : [];
    const rawCyc = Array.isArray(before.cycleEntries) ? before.cycleEntries.filter((e) => !(e && removed.cycles.has(e.id))) : [];
    if (this.canonical(after.skinEntries) !== this.canonical(rawSkin)) problems.push("skinRemaining");
    if (this.canonical(after.cycleEntries) !== this.canonical(rawCyc)) problems.push("cycleRemaining");
    problems.push(...this._otherKeysProblems(before, after, ["skinEntries", "cycleEntries"]));
    return problems;
  },

  // ============ ①のバックアップの確認 ============
  // text: 選び直したファイルの文字。storedRaw: 今の保存データ。返り値: { ok:true, same:bool } | { ok:false, message }
  // 内容の一致は、ファイルに書かれている変換前の state と保存データを canonical で比べる（parse は内容を整えるため）
  checkBackupFile(text, storedRaw) {
    const r = Backup.parse(text, null);
    if (!r.ok) return { ok: false, code: r.code, message: r.message, details: r.details || [] };
    let env;
    try {
      env = JSON.parse(text);
    } catch (_) {
      return { ok: false, code: "NOT_JSON", message: "JSONとして読み込めませんでした。", details: [] };
    }
    const same = this.canonicalRaw(JSON.stringify(env.state)) === this.canonicalRaw(storedRaw) && this.canonicalRaw(storedRaw) !== null;
    return { ok: true, same };
  },

  // ============ 照合レポート（§5A (c)）。文字を作るだけの純粋関数 ============
  // opts: { kind: "result"|"history"|"undo", exportedAt: Date, importedAt: ISO|null, csv: { skin, cycles }|null, verification: "match"|null,
  //         items: [{ line, date, originalDate, raw, autoDay, manualDay }] }
  REPORT_KINDS: { result: "取り込み結果", history: "取り込み履歴", undo: "取り消しの結果" },
  reportStamp(d) {
    const p = (n) => String(n).padStart(2, "0");
    return { date: `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`, time: `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}` };
  },
  reportFileName(kind, d) {
    const s = this.reportStamp(d);
    return `body-garden-import-report-${kind}-${s.date}-${s.time}.txt`;
  },
  _localText(d) {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  },
  buildReport(opts) {
    const o = opts || {};
    const kind = this.REPORT_KINDS[o.kind] ? o.kind : "result";
    const none = "記録なし";
    const items = Array.isArray(o.items) ? o.items : [];
    const csv = o.csv || null;
    const lines = [];
    lines.push("Body Garden 照合レポート（範囲外の手動 Day）");
    lines.push(`種別：${this.REPORT_KINDS[kind]}${kind === "undo" ? "（取り消し済み）" : ""}`);
    lines.push(`書き出した日時：${this._localText(o.exportedAt instanceof Date ? o.exportedAt : new Date())}`);
    if (o.importedAt) {
      const d = new Date(o.importedAt);
      lines.push(`取り込んだ日時：${Number.isFinite(d.getTime()) ? this._localText(d) : this._plain(o.importedAt)}`);
    }
    lines.push(`肌 CSV の行数：${csv && Number.isInteger(csv.skin) ? `${csv.skin}件` : none}`);
    lines.push(`月経 CSV の行数：${csv && Number.isInteger(csv.cycles) ? `${csv.cycles}件` : none}`);
    lines.push(`照合の結果：${o.verification === "match" ? "すべて一致" : none}`);
    lines.push(`範囲外の手動 Day：${items.length}件（元の値は legacy に残しています）`);
    lines.push(kind === "history" ? "計算の Day は、書き出した時点の月経の記録による値です。" : kind === "undo" ? "計算の Day は、取り消す前の月経の記録による値です。" : "計算の Day は、取り込み後の月経の記録による値です。");
    lines.push("");
    items.forEach((it, i) => {
      const day = it.autoDay === null || it.autoDay === undefined ? "計算なし" : String(this._plain(it.autoDay));
      const treat = it.manualDay !== null && it.manualDay !== undefined ? `取り込んだあとに、本人が Day を入力（${this._plain(it.manualDay)}）` : "Day は計算に任せた";
      const orig = it.originalDate && it.originalDate !== it.date ? `｜元の日付 ${this._plain(it.originalDate)}` : "";
      lines.push(`${i + 1}. 行 ${it.line === null || it.line === undefined ? none : this._plain(it.line)}｜日付 ${this._plain(it.date)}${orig}｜原値 ${this._plain(it.raw)}｜計算の Day ${day}｜${treat}`);
    });
    return lines.join("\r\n") + "\r\n";
  },
  // 書き出す中身（UTF-8・BOM あり）
  reportFileContent(text) {
    return "\ufeff" + text;
  },
};
