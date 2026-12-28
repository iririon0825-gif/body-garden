// Body Garden — プラセンタの記録（placentaEntries）。DOM には触れない。画面は v36.1。
//
// 方針（v36.0 の D6・D7）
//  - 量はアンプル数（A）。注射（マンジャロ）の記録・在庫・用量（mg）とは完全に別で、読まないし書かない
//  - 製剤名の初期値は「ラエンネック」。本数の初期選択は前回の値で、履歴が無ければ選んでもらう
//  - 取り込んだ記録は externalKey で二重登録を防ぐ。回数券・費用は持たない（後から任意の項目で結び付ける）

const PlacentaLogic = {
  KEY: "placentaEntries",
  EXTERNAL_KEY_PATTERN: /^[A-Za-z0-9:._-]{1,128}$/,
  NAME_MAX: 500,

  _checkName(name) {
    // 長さはバックアップの検証と同じ数え方（length）。ここを通した名前は、復元でも通る
    const ok = typeof name === "string" && name !== "" && name.length <= this.NAME_MAX && !/[\u0000-\u001f\u007f]/.test(name);
    return ok ? null : RecordLogic.fail("INVALID_NAME", "製剤名を入力してください。");
  },
  _checkAmpoules(n) {
    return Number.isInteger(n) && n >= 1 && n <= PLACENTA_MAX_AMPOULES ? null : RecordLogic.fail("AMPOULES_REQUIRED", `本数（A）を1〜${PLACENTA_MAX_AMPOULES}の整数で指定してください。`);
  },
  _name(value) {
    return typeof value === "string" ? value.trim() : value;
  },

  entries(state) {
    return RecordLogic.list(state, this.KEY).sort((a, b) => RecordLogic.compare(a, b));
  },

  // 追加の集計（v36.6.2）。未来の日付は除く。回数は記録の件数、本数は A の合計
  _sum(list) {
    return { count: list.length, ampoules: list.reduce((s, e) => s + (Number.isInteger(e.ampoules) ? e.ampoules : 0), 0) };
  },
  periodTotals(state, now = new Date()) {
    const today = RecordLogic.ymd(now);
    const [y, m, d] = today.split("-").map(Number);
    const ago = (n) => RecordLogic.ymd(new Date(y, m - 1, d - n));
    const lastMonth = RecordLogic.ymd(new Date(y, m - 2, 1)).slice(0, 7);
    const all = this.entries(state).filter((e) => RecordLogic.isRealDate(e.date));
    const list = all.filter((e) => e.date <= today);
    const rows = [
      { id: "month", label: "今月", ...this._sum(list.filter((e) => e.date.slice(0, 7) === today.slice(0, 7))) },
      { id: "lastMonth", label: "先月", ...this._sum(list.filter((e) => e.date.slice(0, 7) === lastMonth)) },
      { id: "d7", label: "直近7日", ...this._sum(list.filter((e) => e.date >= ago(6))) },
      { id: "d30", label: "直近30日", ...this._sum(list.filter((e) => e.date >= ago(29))) },
      { id: "all", label: "累計", ...this._sum(list) },
    ];
    // 最初の記録の月から今月まで。記録の無い月も0件として並べる（新しい順）
    const months = [];
    if (list.length) {
      let [my, mm] = list[0].date.split("-").map(Number);
      for (;;) {
        const key = `${my}-${String(mm).padStart(2, "0")}`;
        if (key > today.slice(0, 7)) break;
        months.push({ month: key, ...this._sum(list.filter((e) => e.date.slice(0, 7) === key)) });
        mm++;
        if (mm > 12) {
          mm = 1;
          my++;
        }
      }
    }
    return { rows, months: months.reverse(), future: all.length - list.length };
  },

  // 入力画面の初期値
  defaults(state) {
    const list = this.entries(state);
    const last = list[list.length - 1];
    return { productName: PLACENTA_DEFAULT_PRODUCT_NAME, ampoules: last ? last.ampoules : null };
  },

  // 日付・時刻・製剤名・本数が同じ記録
  _sameAs(list, e) {
    return list.find((x) => x.date === e.date && (x.time || null) === e.time && x.productName === e.productName && x.ampoules === e.ampoules) || null;
  },

  _build(input, now, source, externalKey) {
    const i = input || {};
    const record = {
      date: i.date,
      time: RecordLogic.normalizeTime(i.time),
      productName: this._name(i.productName === undefined ? PLACENTA_DEFAULT_PRODUCT_NAME : i.productName),
      ampoules: i.ampoules,
      memo: RecordLogic.normalizeMemo(i.memo),
      source,
      externalKey,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    // 旧ツールの周期の情報（v36.1.2）。取り込んだ記録だけが持つ参考値で、周期の計算には使わない
    if (source === "import" && i.legacyCycle) record.legacyCycle = { day: i.legacyCycle.day, phase: i.legacyCycle.phase };
    const error = RecordLogic.checkDate(record.date, now) || RecordLogic.checkTime(record.time) || this._checkName(record.productName) || this._checkAmpoules(record.ampoules) || RecordLogic.checkMemo(record.memo);
    return error ? error : { ok: true, record };
  },

  // 同じ内容の記録があるときは DUPLICATE を返す。本人が確認して残す場合だけ input.allowDuplicate=true
  add(state, input, now = new Date()) {
    return RecordLogic.commit(state, () => {
      const built = this._build(input, now, "app", null);
      if (!built.ok) return built;
      const list = Array.isArray(state[this.KEY]) ? state[this.KEY] : [];
      if (!(input && input.allowDuplicate === true) && this._sameAs(RecordLogic.list(state, this.KEY), built.record)) {
        return RecordLogic.fail("DUPLICATE", "同じ日時・製剤名・本数の記録があります。");
      }
      const entry = { id: nextSequentialId(list), ...built.record };
      state[this.KEY] = [...list, entry];
      return { ok: true, entry };
    });
  },

  // source（app/import）と externalKey は変えない。修正で別の記録と同じ内容になる場合は DUPLICATE（patch.allowDuplicate で残せる）
  edit(state, source, patch, now = new Date()) {
    return RecordLogic.commit(state, () => {
      const found = RecordLogic.find(state, this.KEY, source);
      if (!found.ok) return found;
      const cur = found.entry;
      const p = patch || {};
      const changes = {};
      const take = (key, value, check) => {
        if (!(key in p) || value === cur[key]) return null;
        const error = check(value);
        if (!error) changes[key] = value;
        return error;
      };
      const error =
        take("date", p.date, (v) => RecordLogic.checkDate(v, now)) ||
        take("time", RecordLogic.normalizeTime(p.time), (v) => RecordLogic.checkTime(v)) ||
        take("productName", this._name(p.productName), (v) => this._checkName(v)) ||
        take("ampoules", p.ampoules, (v) => this._checkAmpoules(v)) ||
        take("memo", RecordLogic.normalizeMemo(p.memo), (v) => RecordLogic.checkMemo(v));
      if (error) return error;
      if (!Object.keys(changes).length) return { ok: true, entry: cur, unchanged: true };
      const entry = { ...cur, ...changes, updatedAt: now.toISOString() };
      const identityChanged = ["date", "time", "productName", "ampoules"].some((k) => k in changes);
      const others = RecordLogic.list(state, this.KEY).filter((e) => e !== cur);
      if (identityChanged && p.allowDuplicate !== true && this._sameAs(others, { ...entry, time: entry.time || null })) {
        return RecordLogic.fail("DUPLICATE", "同じ日時・製剤名・本数の記録があります。");
      }
      state[this.KEY] = state[this.KEY].map((e) => (e === cur ? entry : e));
      return { ok: true, entry };
    });
  },

  remove(state, source) {
    return RecordLogic.commit(state, () => {
      const found = RecordLogic.find(state, this.KEY, source);
      if (!found.ok) return found;
      state[this.KEY] = state[this.KEY].filter((e) => e !== found.entry);
      return { ok: true, entry: found.entry };
    });
  },

  // 過去の記録の取り込み。rows: {date, time, productName, ampoules, memo, externalKey}
  //  - 1件でも不正なら何も追加しない
  //  - externalKey が登録済みの行は飛ばす（同じファイルを何度取り込んでも増えない）
  //  - 同じ日時・製剤名・本数の記録がある行は、二重の疑いとして飛ばして返す。本人が確認した場合だけ includePossibleDuplicates
  importEntries(state, rows, now = new Date(), { includePossibleDuplicates = false } = {}) {
    return RecordLogic.commit(state, () => {
      if (!Array.isArray(rows)) return RecordLogic.fail("INVALID_ROWS", "取り込む内容の形式が正しくありません。");
      const list = Array.isArray(state[this.KEY]) ? state[this.KEY] : [];
      const existing = RecordLogic.list(state, this.KEY);
      const registered = new Set(existing.map((e) => e.externalKey).filter((k) => typeof k === "string"));
      const inBatch = new Set();
      const errors = [];
      const records = [];
      const skipped = [];
      const possibleDuplicates = [];
      rows.forEach((row, index) => {
        const key = row && row.externalKey;
        if (typeof key !== "string" || !this.EXTERNAL_KEY_PATTERN.test(key)) return errors.push({ index, code: "INVALID_EXTERNAL_KEY" });
        if (inBatch.has(key)) return errors.push({ index, code: "DUPLICATE_EXTERNAL_KEY" });
        inBatch.add(key);
        const built = this._build(row, now, "import", key);
        if (!built.ok) return errors.push({ index, code: built.code });
        if (registered.has(key)) return skipped.push(index);
        if (!includePossibleDuplicates && this._sameAs(existing, built.record)) return possibleDuplicates.push(index);
        records.push(built.record);
      });
      if (errors.length) return { ...RecordLogic.fail("INVALID_ROWS", "取り込む内容に問題があるため、何も追加していません。"), errors };
      const base = nextSequentialId(list);
      const added = records.map((r, i) => ({ id: base + i, ...r }));
      if (added.length) state[this.KEY] = [...list, ...added];
      return { ok: true, added: added.length, skipped, possibleDuplicates, unchanged: added.length === 0 };
    });
  },

  // ============ 旧「素肌美チェック記録」の CSV 取り込み（v36.1.2） ============
  // CSV の列は 日付,本数(A),周期Day,フェーズ,メモ。薬剤名と時刻は無いので、薬剤名は本人が選び、時刻は空のままにする。
  // 日付は直さない。触れるのは placentaEntries だけ（月経の記録は読みも書きもしない）
  IMPORT_PREFIX: "skinlog:pla:",
  CSV_HEADER: "日付,本数(A),周期Day,フェーズ,メモ",

  // 引用符つきの項目（中の改行・""）に対応する。壊れていたら null
  _csvRows(text) {
    const s = String(text).replace(/^\ufeff/, "");
    const rows = [];
    let row = [];
    let field = "";
    let quoted = false;
    let closed = false;
    const endField = () => {
      row.push(field);
      field = "";
      closed = false;
    };
    const endRow = () => {
      endField();
      if (!(row.length === 1 && row[0] === "")) rows.push(row);
      row = [];
    };
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (quoted) {
        if (c !== '"') field += c;
        else if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else if (c === ",") endField();
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && s[i + 1] === "\n") i++;
        endRow();
      } else if (closed) return null;
      else if (c === '"') {
        if (field !== "") return null;
        quoted = true;
      } else field += c;
    }
    if (quoted) return null;
    if (field !== "" || row.length || closed) endRow();
    return rows;
  },

  // CSV に id は無いので、内容（日付・本数・メモ）と、同じ内容の中の順番から二重登録を防ぐキーを作る
  _hash(text) {
    const fnv = (seed) => {
      let h = seed >>> 0;
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
      return h.toString(16).padStart(8, "0");
    };
    return fnv(0x811c9dc5) + fnv(0x01000193);
  },

  // 形式が違う・途中で切れている場合は、全体を断る（一部だけを読まない）
  parseCsv(text) {
    const bad = (message) => RecordLogic.fail("INVALID_CSV", message);
    const table = this._csvRows(text);
    if (!table || !table.length) return bad("CSVを読み取れませんでした。途中で切れていないか確認してください。");
    if (table[0].join(",") !== this.CSV_HEADER) return bad(`対応していない形式です。1行目が「${this.CSV_HEADER}」のCSVを選んでください。`);
    if (table.length === 1) return bad("記録が1件もありません。");
    const seen = new Map();
    const rows = [];
    for (let i = 1; i < table.length; i++) {
      if (table[i].length !== 5) return bad(`${i}件目の項目の数が合いません。途中で切れていないか確認してください。`);
      const [date, countText, cycleDayText, phase, rawMemo] = table[i];
      const memo = RecordLogic.normalizeMemo(rawMemo);
      const base = `${date}:${countText}:${this._hash(memo)}`;
      const n = (seen.get(base) || 0) + 1;
      seen.set(base, n);
      rows.push({
        line: i,
        date,
        countText,
        ampoules: /^\d{1,4}$/.test(countText) ? Number(countText) : null,
        cycleDayText,
        phase,
        memo,
        externalKey: `${this.IMPORT_PREFIX}c:${base}:${n}`,
      });
    }
    return { ok: true, rows };
  },

  _csvProblem(row, now) {
    if (!RecordLogic.isRealDate(row.date)) return "日付が実在しないか、形が違います";
    if (row.date > RecordLogic.ymd(now)) return "未来の日付です";
    if (row.countText === "0") return "本数が0です";
    if (this._checkAmpoules(row.ampoules)) return `本数が1〜${PLACENTA_MAX_AMPOULES}の整数ではありません`;
    if (!/^\d{0,3}$/.test(row.cycleDayText) || !/^[A-Za-z-]{0,32}$/.test(row.phase)) return "周期の情報の形が違います";
    if (RecordLogic.checkMemo(row.memo)) return "メモが長すぎるか、使えない文字があります";
    return null;
  },

  // 行ごとの区分: imported（取り込み済み）| invalid（取り込めない）| sameDay（同じ日の記録がある）| new
  classify(state, rows, now = new Date()) {
    const list = this.entries(state);
    const keys = new Set(list.map((e) => e.externalKey).filter((k) => typeof k === "string"));
    const dates = new Set(list.map((e) => e.date));
    return rows.map((row) => {
      if (keys.has(row.externalKey)) return { row, status: "imported" };
      const problem = this._csvProblem(row, now);
      if (problem) return { row, status: "invalid", problem };
      return { row, status: dates.has(row.date) ? "sameDay" : "new" };
    });
  },

  totals(state) {
    const list = this.entries(state);
    return { count: list.length, ampoules: list.reduce((sum, e) => sum + (Number.isInteger(e.ampoules) ? e.ampoules : 0), 0) };
  },

  // CSV そのものの集計（旧ツールの画面と見比べる）。記録の無い月も0で並べる
  csvSummary(rows) {
    const dated = rows.filter((r) => RecordLogic.isRealDate(r.date)).sort((a, b) => a.date.localeCompare(b.date));
    const sum = (list) => list.reduce((n, r) => n + (Number.isInteger(r.ampoules) ? r.ampoules : 0), 0);
    const months = [];
    if (dated.length) {
      let [y, m] = dated[0].date.split("-").map(Number);
      const last = dated[dated.length - 1].date.slice(0, 7);
      for (let month = ""; month !== last; m === 12 ? (y++, (m = 1)) : m++) {
        month = `${y}-${String(m).padStart(2, "0")}`;
        const list = dated.filter((r) => r.date.slice(0, 7) === month);
        months.push({ month, count: list.length, ampoules: sum(list) });
      }
    }
    return {
      count: rows.length,
      ampoules: sum(rows),
      from: dated.length ? dated[0].date : null,
      to: dated.length ? dated[dated.length - 1].date : null,
      months,
      cycleKnown: rows.filter((r) => r.cycleDayText !== "").length,
    };
  },

  // selected: 画面で選んだ行 [{ key, status }]。表示したあとで区分が変わっていたら、何も追加しない
  importCsvRows(state, rows, { productName, selected = [] } = {}, now = new Date()) {
    const name = this._name(productName);
    const nameError = this._checkName(name);
    if (nameError) return nameError;
    const wanted = new Map(selected.map((x) => [x.key, x.status]));
    const picked = this.classify(state, rows, now).filter((c) => wanted.has(c.row.externalKey));
    const stale = !picked.length || picked.length !== wanted.size || picked.some((c) => c.status !== wanted.get(c.row.externalKey) || (c.status !== "new" && c.status !== "sameDay"));
    if (stale) return RecordLogic.fail("STALE_PREVIEW", "表示したあとで内容が変わりました。もう一度、内容を確認してください。");
    const before = this.totals(state);
    const expected = { count: picked.length, ampoules: picked.reduce((n, c) => n + c.row.ampoules, 0) };
    const result = this.importEntries(
      state,
      picked.map(({ row }) => ({
        date: row.date,
        time: null,
        productName: name,
        ampoules: row.ampoules,
        memo: row.memo,
        externalKey: row.externalKey,
        legacyCycle: { day: row.cycleDayText === "" ? null : Number(row.cycleDayText), phase: row.phase },
      })),
      now,
      { includePossibleDuplicates: true } // 同じ日の行は、画面で本人が選んだものだけが来る
    );
    if (!result.ok) return result;
    const after = this.totals(state);
    const matched = result.added === expected.count && after.count - before.count === expected.count && after.ampoules - before.ampoules === expected.ampoules;
    return { ok: true, before, after, expected, added: result.added, matched };
  },

  _isCsvImported(e) {
    return e.source === "import" && typeof e.externalKey === "string" && e.externalKey.startsWith(this.IMPORT_PREFIX);
  },

  // 文章でまとめて入力（v36.5.1。js/paste-logic.js の PLACENTA_PREFIX と同じ値）。目印は IMPORT_PREFIX の続きなので、CSV の履歴と同じ道を通る
  PASTE_PREFIX: "skinlog:pla:p:",
  _isPasteImported(e) {
    return this._isCsvImported(e) && e.externalKey.startsWith(this.PASTE_PREFIX);
  },

  // 1回の取り込みは「種別＋createdAt」が同じ。直した記録（updatedAt が違う）は取り消しの対象にしない
  // 文章のまとまりにだけ kind: "paste" を付ける（CSV は kind の無い4項目のまま）。文章の分の取り消しは PasteLogic / ImportLogic.commit が行い、removeImportBatch には渡さない
  importBatches(state) {
    const batches = new Map();
    this.entries(state)
      .filter((e) => this._isCsvImported(e))
      .forEach((e) => {
        const paste = this._isPasteImported(e);
        const id = `${paste ? "paste" : "csv"}\u0000${e.createdAt}`;
        const b = batches.get(id) || (paste ? { kind: "paste", createdAt: e.createdAt, count: 0, ampoules: 0, removable: 0 } : { createdAt: e.createdAt, count: 0, ampoules: 0, removable: 0 });
        b.count++;
        b.ampoules += e.ampoules;
        if (e.updatedAt === e.createdAt) b.removable++;
        batches.set(id, b);
      });
    return [...batches.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  },

  removeImportBatch(state, createdAt, expectedCount) {
    return RecordLogic.commit(state, () => {
      const targets = new Set(this.entries(state).filter((e) => this._isCsvImported(e) && e.createdAt === createdAt && e.updatedAt === createdAt));
      if (!targets.size || targets.size !== expectedCount) return RecordLogic.fail("STALE_SOURCE", "表示したあとで記録が変わりました。もう一度、確認してください。");
      state[this.KEY] = state[this.KEY].filter((e) => !targets.has(e));
      return { ok: true, removed: targets.size };
    });
  },
};
