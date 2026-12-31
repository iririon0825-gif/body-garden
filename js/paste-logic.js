// Body Garden — 貼り付け一括登録（v36.5.1）の案・照合・取り消しの案。DOM と localStorage には触れない純粋関数だけ。
// 設計：body-garden-docs/v36.5.1-design.md（§3-3 区分、§3-5 置き換え、§4-4 Placenta の区分と時刻、§5-1 種類の表、§5-2 渡すもの、§5-3 照合、§5-4 取り消し、§5-6 件数）。
//
// 担当A の範囲：案（追加・置き換え）、区分、照合、取り消しの案、文章の読み直しとの突き合わせ（R1）。
// 担当B が足したもの（このファイルの末尾）：解析（parseSkin・parsePlacenta）、上限と分割（split・countChars・headerLines・attachHeaders・remaining・carryPriorDates・advanceInfo・combineTallies）。
// 区分の画面向けの整形は担当C（画面）が行う。
//
// ImportLogic.commit からの呼ばれ方（§5-1。commit は手順7〜9の try の中で PasteLogic を参照する）
//  案を作る関数：_planPasteSkin / _planPastePlacenta / _planUndoPasteSkin / _planUndoPastePlacenta (base, plan, now)
//    返り値：{ ok:true, next:{ 変える配列だけ }, result } | { ok:false, code, ... }。base・plan は書き換えない
//    plan に backupText は付かない（バックアップの証明は commit 自身が調べる）
//  照合の関数：verifyPasteSkin / verifyPastePlacenta / verifyUndoPasteSkin / verifyUndoPastePlacenta (before, after, plan, now)
//    返り値：問題の一覧（空なら合格）。before は commit が別に作る比較元、after は書く前の内容を読み直したもの
//  ImportLogic の canonical・_contentOf・_otherKeysProblems は、呼ぶときに使う（読み込み時には参照しない）。
//
// 解析の口（担当B が作った。ここに無い関数が見つからなければ、R1 の突き合わせは PLAN_INVALID で断る）
//  PasteLogic.parseSkin(text) → { ok:true, rows, columnCheckRow, headerOrderBad, chars } | { ok:false, message }
//    rows の1件：{ rowId（文章の中の順番）, form:"A"|"B", cells:[11個の文字]|null（形Bで列が足りていれば配列、ほかは null）,
//                 date:"YYYY-MM-DD"|""（読めなければ空）, values:{ 項目のキー: 文字 }, memo: 文字, issues:[{ kind, key, raw }] }
//    columnCheckRow：{ rowId, cells }|null（列が足りている先頭の形Bの行）。headerOrderBad：見出しの順が違う。chars：上限の数え方での文字数（付けた見出しは数えない）
//  PasteLogic.parsePlacenta(text) → { ok:true, rows, chars } | { ok:false, message }
//    rows の1件：{ rowId, date:"YYYY-MM-DD"|"", time:"HH:MM"|null, ampoules:整数|null, memo: 文字, problem: null|読めない理由の文字 }

const PasteLogic = {
  SKIN_PREFIX: "skinlog:skin:p:",
  PLACENTA_PREFIX: "skinlog:pla:p:",
  KEY_MAX: 256, // js/backup.js の externalKey の上限（肌）。Placenta は PlacentaLogic.EXTERNAL_KEY_PATTERN（128字）
  MAX_ROWS: 100, // 一度に登録できる件数（K1）
  MAX_CHARS: 60000, // 一度に登録できる文字数（K1。付けた見出しは数えない）
  MAX_READ_CHARS: 500000, // これを超える文章は読まない（K1）
  KINDS: { pasteSkin: "pasteSkin", pastePlacenta: "pastePlacenta", undoPasteSkin: "undoPasteSkin", undoPastePlacenta: "undoPastePlacenta" },
  ACTIONS: ["addNew", "addAnother", "skip"], // Placenta。置き換えは作らない（K5）
  SKIN_ACTIONS: ["addNew", "addAnother", "skip", "replace"],
  ISSUE_KINDS: ["unread", "unknownText", "blankCell", "memoDigits"],
  ISSUE_RESOLUTIONS: [null, "edited", "empty", "emptyAll"],
  SKIN_EDITED_KEYS: ["date", "total", "skinAge", "shimi", "shiwa", "kime", "suibun", "kusumi", "keana", "danryoku", "hariShita", "hariUe", "memo"],

  // 区分ごとに通す選択（§5-2 の表）。肌の「あとで直した」「日付違い」は、同じ日の記録があるときだけ replace も通す（classifySkin が足す）
  ALLOWED: {
    registered: ["skip"],
    unreadable: ["skip"],
    blocked: ["skip"],
    new: ["addNew", "skip"],
    inPaste: ["addAnother", "skip"],
    sameDay: ["addAnother", "skip", "replace"],
    edited: ["addAnother", "skip"],
    dateShifted: ["addAnother", "skip"],
  },
  // Placenta は replace を、どの区分にも通さない（K5）
  ALLOWED_PLACENTA: {
    registered: ["skip"],
    unreadable: ["skip"],
    blocked: ["skip"],
    new: ["addNew", "skip"],
    inPaste: ["addAnother", "skip"],
    sameDay: ["addAnother", "skip"],
    edited: ["addAnother", "skip"],
  },

  // ============ 共通の部品 ============

  _fail(code, extra) {
    return { ok: false, code, ...extra };
  },
  _isObj(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  },
  _has(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
  },
  _canonical(v) {
    return ImportLogic.canonical(v);
  },
  _withoutId(rec) {
    const o = { ...rec };
    delete o.id;
    return o;
  },
  _ref(e) {
    return { id: e.id, createdAt: e.createdAt, updatedAt: e.updatedAt === undefined ? null : e.updatedAt };
  },
  _refs(list) {
    return list.map((e) => this._ref(e)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  },
  // 文字どうしで比べるための形：null・undefined は空文字
  _norm(v) {
    return v === undefined || v === null ? "" : String(v);
  },
  // 日付は、読めれば YYYY-MM-DD、読めなければ空文字にそろえる
  _normDate(d) {
    return typeof d === "string" && RecordLogic.isRealDate(d) ? d : "";
  },
  _sameSet(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (new Set(a).size !== a.length || new Set(b).size !== b.length) return false;
    return a.length === b.length && a.every((x) => b.includes(x));
  },
  // 目印の連番：同じ内容の中で、保存データにも今回の案にも無い最小の番号
  _takeKey(used, prefix, base) {
    let n = 1;
    while (used.has(`${prefix}${base}:${n}`)) n++;
    const key = `${prefix}${base}:${n}`;
    used.add(key);
    return key;
  },
  _usedKeys(list) {
    return new Set(list.map((e) => e.externalKey).filter((k) => typeof k === "string"));
  },
  _validPriorDates(v) {
    return Array.isArray(v) && v.every((d) => typeof d === "string" && RecordLogic.isRealDate(d));
  },

  // 行の共通の形（rowId・action・editedKeys）。返り値：null（問題なし）| 理由の文字
  _rowCommon(row, i, seen, actions) {
    if (!this._isObj(row)) return `${i + 1}行目の形式が正しくありません。`;
    if (!Number.isInteger(row.rowId) || row.rowId < 0 || seen.has(row.rowId)) return `${i + 1}行目の rowId が正しくありません。`;
    seen.add(row.rowId);
    if (typeof row.action !== "string") return `${i + 1}行目の選択が正しくありません。`;
    if (row.action === "replace" && !actions.includes("replace")) return `${i + 1}行目：置き換えは、この種類では受け付けません。`;
    if (!actions.includes(row.action)) return `${i + 1}行目の選択が正しくありません。`;
    if (typeof row.date !== "string") return `${i + 1}行目の日付の形式が正しくありません。`;
    if (row.memo !== undefined && row.memo !== null && typeof row.memo !== "string") return `${i + 1}行目のメモの形式が正しくありません。`;
    if (!Array.isArray(row.editedKeys) || row.editedKeys.some((k) => typeof k !== "string") || new Set(row.editedKeys).size !== row.editedKeys.length) return `${i + 1}行目の editedKeys の形式が正しくありません。`;
    return null;
  },

  // 案の最上位の形（肌・Placenta 共通）
  _planCommon(plan, kind) {
    if (!this._isObj(plan) || plan.kind !== kind) return "確定する内容の種類が正しくありません。";
    if (typeof plan.expect !== "string") return "確認した内容の控えがありません。";
    if (typeof plan.text !== "string") return "貼り付けた文章がありません。";
    if (plan.text.length > this.MAX_READ_CHARS) return "文章が長すぎます。";
    if (!Array.isArray(plan.rows) || !plan.rows.length) return "行がありません。";
    if (plan.rows.length > this.MAX_ROWS) return `一度に登録できるのは${this.MAX_ROWS}件までです。`;
    if (!this._validPriorDates(plan.priorDates)) return "前半の日付の一覧の形式が正しくありません。";
    return null;
  },

  // 解析した結果と、plan の行を比べる共通部分：件数・rowId。返り値：null | 理由
  _rowCountProblem(plan, parsed) {
    if (!this._isObj(parsed) || parsed.ok !== true || !Array.isArray(parsed.rows)) return "文章を読み直せませんでした。";
    const chars = Number.isInteger(parsed.chars) ? parsed.chars : plan.text.length;
    if (chars > this.MAX_CHARS) return `一度に登録できるのは${this.MAX_CHARS}字までです。`;
    if (parsed.rows.length !== plan.rows.length) return "文章を読み直した行の数が、確認した内容と違います。";
    return null;
  },

  // ============ 肌 ============

  _skinShape(plan) {
    const common = this._planCommon(plan, this.KINDS.pasteSkin);
    if (common) return common;
    const cc = plan.columnCheck;
    if (cc !== null && cc !== undefined && !(this._isObj(cc) && Number.isInteger(cc.rowId) && this._cells(cc.cells))) return "並びの確認の形式が正しくありません。";
    const seen = new Set();
    for (let i = 0; i < plan.rows.length; i++) {
      const row = plan.rows[i];
      const bad = this._rowCommon(row, i, seen, this.SKIN_ACTIONS);
      if (bad) return bad;
      if (row.form !== "A" && row.form !== "B") return `${i + 1}行目の形（form）が正しくありません。`;
      const src = row.measureSourceId;
      if (src !== undefined && src !== null && !(Number.isSafeInteger(src) && src > 0)) return `${i + 1}行目の測定元の指定が正しくありません。`;
      if (row.form === "A" && row.cells !== undefined && row.cells !== null) return `${i + 1}行目：形Aの行に cells は付けられません。`;
      if (row.form === "B" && row.cells !== undefined && row.cells !== null && !this._cells(row.cells)) return `${i + 1}行目の cells の形式が正しくありません。`;
      if (!this._isObj(row.values)) return `${i + 1}行目の値の形式が正しくありません。`;
      if (row.editedKeys.some((k) => !this.SKIN_EDITED_KEYS.includes(k))) return `${i + 1}行目の editedKeys に、直せない項目があります。`;
      if (!Array.isArray(row.issues)) return `${i + 1}行目の issues の形式が正しくありません。`;
      for (const it of row.issues) {
        const ok = this._isObj(it) && this.ISSUE_KINDS.includes(it.kind) && (it.key === null || SKIN_FIELDS.some((f) => f.key === it.key)) && typeof it.raw === "string" && this.ISSUE_RESOLUTIONS.includes(it.resolution === undefined ? "?" : it.resolution);
        if (!ok) return `${i + 1}行目の issues の形式が正しくありません。`;
      }
      if (row.action === "replace") {
        const t = row.target;
        const okTarget = this._isObj(t) && Number.isInteger(t.id) && typeof t.createdAt === "string" && (t.updatedAt === null || typeof t.updatedAt === "string");
        if (!okTarget) return `${i + 1}行目：置き換える相手（target）の形式が正しくありません。`;
        if (typeof row.confirmed !== "string") return `${i + 1}行目：置き換えの確認（confirmed）がありません。`;
        if (!Array.isArray(row.cleared) || row.cleared.some((k) => typeof k !== "string")) return `${i + 1}行目：消える項目の一覧（cleared）の形式が正しくありません。`;
      } else if (this._has(row, "target") || this._has(row, "confirmed") || this._has(row, "cleared")) {
        return `${i + 1}行目：置き換えの項目（target・confirmed・cleared）は、置き換えの行にだけ付けられます。`;
      }
    }
    return null;
  },
  _cells(c) {
    return Array.isArray(c) && c.length === 11 && c.every((x) => typeof x === "string");
  },

  // 最終の文字から値を作る。空（undefined・null・空文字）は null。空でない文字を数値にできなければ問題にする（null にしない）。
  // 返り値：{ ok, problems, date, values, memo }。values は、読めた欄は数値か null、読めない欄は元の文字
  _skinFinal(row, now) {
    const problems = [];
    const date = row.date;
    if (RecordLogic.checkDate(date, now)) problems.push("date");
    if (row.form === "B" && !this._cells(row.cells)) problems.push("columns"); // 形Bで列が足りない行（貼り直し）
    const values = {};
    for (const f of SKIN_FIELDS) {
      const raw = row.values[f.key];
      if (raw === undefined || raw === null || raw === "") {
        values[f.key] = null;
        continue;
      }
      const n = typeof raw === "string" || typeof raw === "number" ? SkinLogic.parseNumber(String(raw)) : NaN;
      if (Number.isNaN(n)) {
        values[f.key] = raw;
        problems.push(`value:${f.key}`);
        continue;
      }
      values[f.key] = n;
      if (SkinLogic._checkValue(f, n)) problems.push(`range:${f.key}`);
    }
    if (!SKIN_FIELDS.some((f) => values[f.key] !== null)) problems.push("empty");
    const memo = RecordLogic.normalizeMemo(row.memo);
    if (SkinLogic._memoError(memo)) problems.push("memo");
    const out = { ok: !problems.length, problems, date, values, memo };
    if (out.ok) {
      out.base = `${date}:${ImportLogic._contentOf({ values, memo })}`;
      if (`${this.SKIN_PREFIX}${out.base}:1`.length > this.KEY_MAX) {
        out.ok = false;
        problems.push("keyLength");
      }
    }
    return out;
  },

  _skinValuesOf(e) {
    const values = {};
    for (const f of SKIN_FIELDS) values[f.key] = e[f.key] === undefined ? null : e[f.key];
    return values;
  },

  // 保存データの肌の記録を、判定に使う形にする
  _existingSkin(state) {
    const list = RecordLogic.list(state, "skinEntries");
    const marked = [];
    const byDate = new Map();
    for (const e of list) {
      const m = typeof e.externalKey === "string" ? /^skinlog:skin:[cp]:(\d{4}-\d{2}-\d{2}):([^:]*:[0-9a-f]{16}):\d+$/.exec(e.externalKey) : null;
      if (m) {
        const memo = typeof e.memo === "string" ? e.memo : "";
        marked.push({ entry: e, kdate: m[1], kcontent: m[2], now: `${e.date}:${ImportLogic._contentOf({ values: this._skinValuesOf(e), memo })}` });
      }
      const arr = byDate.get(e.date) || [];
      arr.push(e);
      byDate.set(e.date, arr);
    }
    return { list, marked, byDate };
  },

  // 行ごとの区分（§3-3）。rows は _skinShape を通したもの。上から当てはめる
  //  registered 登録済み | blocked 直すまで追加できない | edited あとで直した記録がある | dateShifted 日付違いの同じ内容
  //  | sameDay 同じ日の記録がある | inPaste 貼り付けの中に同じ日がある（前の行、または前半 priorDates）| new 新規
  //  sameDays：同じ日の記録（置き換えの相手の候補）。allowed：通す選択（同じ日の記録があるときだけ replace を含む）
  classifySkin(state, rows, now, priorDates) {
    const ex = this._existingSkin(state);
    const prior = new Set(Array.isArray(priorDates) ? priorDates : []);
    const earlier = new Map(); // 前の行の日付（実在する日付）→ 最初の rowId
    return rows.map((row) => {
      const final = this._skinFinal(row, now);
      // 測定元は、貼り付けの行が持つ（画面で選んだもの。不明は null）
      final.measureSourceId = row.measureSourceId === undefined ? null : row.measureSourceId;
      const item = { rowId: row.rowId, status: null, final, counterparts: [], sameDays: [], origDates: [], pasteWith: null, priorDate: null };
      if (!final.ok) item.status = "blocked";
      else {
        const content = final.base.slice(final.date.length + 1);
        // 測定元が違う記録は、同じ内容でも別の測定。「不明」と分かる測定元も、同じとはみなさない
        const sameSource = (e) => SkinSources.idOf(e) === (final.measureSourceId === undefined ? null : final.measureSourceId);
        const same = ex.list.filter((e) => e.date === final.date && sameSource(e) && SKIN_FIELDS.every((f) => (e[f.key] === undefined ? null : e[f.key]) === final.values[f.key]) && (typeof e.memo === "string" ? e.memo : "") === final.memo);
        const edited = ex.marked.filter((m) => sameSource(m.entry) && m.kdate === final.date && m.kcontent === content && m.now !== `${m.kdate}:${m.kcontent}`);
        const shifted = ex.marked.filter((m) => sameSource(m.entry) && m.kcontent === content && m.kdate !== final.date);
        const sameDays = ex.byDate.get(final.date) || [];
        item.sameDays = this._refs(sameDays);
        if (same.length) {
          item.status = "registered";
          item.counterparts = this._refs(same);
        } else if (edited.length) {
          item.status = "edited";
          item.counterparts = this._refs(edited.map((m) => m.entry));
        } else if (shifted.length) {
          item.status = "dateShifted";
          item.counterparts = this._refs(shifted.map((m) => m.entry));
          item.origDates = [...new Set(shifted.map((m) => m.kdate))].sort();
        } else if (sameDays.length) {
          item.status = "sameDay";
          item.counterparts = item.sameDays;
        } else if (earlier.has(final.date)) {
          item.status = "inPaste";
          item.pasteWith = earlier.get(final.date);
        } else if (prior.has(final.date)) {
          item.status = "inPaste";
          item.priorDate = final.date;
        } else item.status = "new";
      }
      item.allowed = this.ALLOWED[item.status].filter((a) => a !== "replace" || item.status === "sameDay");
      if ((item.status === "edited" || item.status === "dateShifted") && item.sameDays.length) item.allowed.push("replace");
      // 日付で始まるメモかもしれない行は、その日を先に取らない（後ろの正規の記録を「貼り付けの中に同じ日」にしない）
      if (row.memoLike !== true && RecordLogic.isRealDate(row.date) && !earlier.has(row.date)) earlier.set(row.date, row.rowId);
      return item;
    });
  },

  // plan.expect に入れる文字列：行ごとの区分・選択・最終の内容・issues・相手の記録（§5-2）と、columnCheck・priorDates
  skinExpect(state, plan, now) {
    const cls = this.classifySkin(state, plan.rows, now, plan.priorDates);
    return this._canonical({
      kind: plan.kind,
      columnCheck: plan.columnCheck === undefined ? null : plan.columnCheck,
      priorDates: Array.isArray(plan.priorDates) ? plan.priorDates.slice().sort() : [],
      rows: plan.rows.map((row, i) => ({
        rowId: row.rowId,
        form: row.form,
        cells: Array.isArray(row.cells) ? row.cells : null,
        status: cls[i].status,
        action: row.action,
        date: cls[i].final.date,
        values: cls[i].final.values,
        memo: cls[i].final.memo,
        measureSourceId: cls[i].final.measureSourceId,
        problems: cls[i].final.problems,
        editedKeys: row.editedKeys.slice().sort(),
        issues: row.issues,
        counterparts: cls[i].counterparts,
        sameDays: cls[i].sameDays,
        origDates: cls[i].origDates,
        pasteWith: cls[i].pasteWith,
        priorDate: cls[i].priorDate,
        target: row.target === undefined ? null : row.target,
        cleared: Array.isArray(row.cleared) ? row.cleared.slice().sort() : null,
        confirmed: row.confirmed === undefined ? null : row.confirmed,
      })),
    });
  },

  // 画面で押せるようになったときの案を作る。
  // input: { text, rows, columnCheck, priorDates, backupText（置き換えがあるときだけ） }。返り値：{ ok:true, classes, plan } | { ok:false, code, message }
  makeSkinPlan(state, input, now, baselines) {
    const plan = { kind: this.KINDS.pasteSkin, baselines, text: input.text, rows: input.rows, columnCheck: input.columnCheck === undefined ? null : input.columnCheck, priorDates: input.priorDates === undefined ? [] : input.priorDates, expect: "" };
    const bad = this._skinShape({ ...plan, expect: "x" });
    if (bad) return this._fail("PLAN_INVALID", { message: bad });
    plan.expect = this.skinExpect(state, plan, now);
    if (this._has(input, "backupText") && input.backupText !== undefined) plan.backupText = input.backupText;
    return { ok: true, classes: this.classifySkin(state, plan.rows, now, plan.priorDates), plan };
  },

  // ---------- 文章の読み直しとの突き合わせ（R1。§5-2） ----------
  // 画面の申告（形・問題の有無・行の数）を信じず、同じ純粋関数で text を読み直して plan の行と比べる。返り値：null（一致）| 理由の文字
  _reparseSkin(plan) {
    if (typeof plan.text !== "string") return "貼り付けた文章がありません。";
    if (plan.text.length > this.MAX_READ_CHARS) return "文章が長すぎます。";
    if (typeof this.parseSkin !== "function") return "文章を読み直す関数がありません。";
    let parsed;
    try {
      parsed = this.parseSkin(plan.text);
    } catch (_) {
      return "文章を読み直せませんでした。";
    }
    try {
      return this._compareSkin(plan, parsed);
    } catch (_) {
      return "文章を読み直した結果の形式が正しくありません。";
    }
  },
  _compareSkin(plan, parsed) {
    const head = this._rowCountProblem(plan, parsed);
    if (head) return head;
    const cellsOf = (c) => (Array.isArray(c) ? c.map((x) => String(x)) : null);
    const tripleOf = (list) => list.map((it) => ({ kind: it.kind, key: it.key === undefined ? null : it.key, raw: it.raw }));
    for (let i = 0; i < plan.rows.length; i++) {
      const r = plan.rows[i];
      const p = parsed.rows[i];
      if (p.rowId !== r.rowId) return `${i + 1}行目：行の順番が、文章と違います。`;
      if (p.form !== r.form) return `${i + 1}行目：形（A・B）が、文章と違います。`;
      if ((p.memoLike === true) !== (r.memoLike === true)) return `${i + 1}行目：日付で始まるメモの印が、文章と違います。`;
      if (this._canonical(cellsOf(p.cells)) !== this._canonical(cellsOf(r.cells))) return `${i + 1}行目：形Bの列が、文章と違います。`;
      if (this._canonical(tripleOf(p.issues)) !== this._canonical(tripleOf(r.issues))) return `${i + 1}行目：読めなかった項目の記録が、文章と違います。`;
      const diff = [];
      if (this._normDate(p.date) !== this._normDate(r.date)) diff.push("date");
      for (const f of SKIN_FIELDS) if (this._norm(p.values[f.key]) !== this._norm(r.values[f.key])) diff.push(f.key);
      if (RecordLogic.normalizeMemo(this._norm(p.memo)) !== RecordLogic.normalizeMemo(this._norm(r.memo))) diff.push("memo");
      if (!this._sameSet(diff, r.editedKeys)) return `${i + 1}行目：直した項目の記録（editedKeys）が、文章との違いと合いません。`;
    }
    const liveB = plan.rows.filter((r) => r.action !== "skip" && r.form === "B");
    if (liveB.length && parsed.headerOrderBad === true) return "見出しの順が違うので、形Bの行は追加できません。";
    const want = parsed.columnCheckRow === undefined ? null : parsed.columnCheckRow;
    const got = plan.columnCheck === undefined ? null : plan.columnCheck;
    if (got !== null) {
      if (!this._isObj(want) || got.rowId !== want.rowId || this._canonical(cellsOf(got.cells)) !== this._canonical(cellsOf(want.cells))) return "並びの確認が、文章の先頭の形Bの行と合いません。";
    } else if (liveB.length) return "形Bの行には、並びの確認が要ります。";
    return null;
  },

  // ---------- 置き換え（K3・K4） ----------

  // 置き換えで消える項目（今の記録に値があり、新しい側が空になる項目）。順番は SKIN_FIELDS の順、最後にメモ。0 は「値あり」
  clearedKeys(entry, final) {
    const out = [];
    for (const f of SKIN_FIELDS) {
      const cur = entry[f.key];
      if (cur !== undefined && cur !== null && final.values[f.key] === null) out.push(f.key);
    }
    if (typeof entry.memo === "string" && entry.memo !== "" && final.memo === "") out.push("memo");
    return out;
  },
  // 置き換えの確認に結びつける文字：今の記録の全体と、新しい値
  confirmationOf(entry, final) {
    const after = { date: final.date, values: final.values, memo: final.memo };
    if (final.measureSourceId !== null && final.measureSourceId !== undefined) after.measureSourceId = final.measureSourceId;
    return this._canonical({ before: entry, after });
  },
  _matchesTarget(e, t) {
    return this._isObj(e) && e.id === t.id && e.createdAt === t.createdAt && this._ref(e).updatedAt === t.updatedAt;
  },
  // 置き換えたあとの記録。変わるのは 11項目・メモ・updatedAt だけ（id・date・createdAt・source・externalKey・legacy・override は変えない）
  _replacedRecord(entry, final, nowIso) {
    const rec = { ...entry };
    for (const f of SKIN_FIELDS) rec[f.key] = final.values[f.key];
    rec.memo = final.memo;
    // 値を置き換えるので、測定元も必ず今回のものにする（不明なら消す）。前の測定元を残さない
    if (final.measureSourceId === null || final.measureSourceId === undefined) delete rec.measureSourceId;
    else rec.measureSourceId = final.measureSourceId;
    rec.updatedAt = nowIso;
    return rec;
  },

  // skip でない行の、選択と issues・置き換えの検査（§5-2）。返り値：null | 理由
  //  ctx：{ list（今の肌の記録）, nowIso, registeredIds（登録済みの行の相手）, usedTargets（置き換えの相手に選ばれた id） }
  _skinSelection(row, cls, i, ctx) {
    if (!cls.allowed.includes(row.action)) return `${i + 1}行目：この区分（${cls.status}）では「${row.action}」を選べません。`;
    if (row.action === "skip") return null;
    for (const it of row.issues) {
      if (it.resolution === null) return `${i + 1}行目：読めなかった項目が、まだ解決されていません。`;
      const v = it.key === null ? undefined : cls.final.values[it.key];
      if (it.resolution === "edited" && (it.key === null || typeof v !== "number")) return `${i + 1}行目：直したことになっている項目に、有効な値がありません。`;
      if ((it.resolution === "empty" || it.resolution === "emptyAll") && it.key !== null && v !== null) return `${i + 1}行目：空にするはずの項目に値があります。`;
    }
    if (row.action !== "replace") return null;
    if (row.issues.some((it) => it.resolution === "emptyAll")) return `${i + 1}行目：置き換えでは、読めなかった項目をまとめて認めることはできません。`;
    const hits = ctx.list.filter((e) => this._matchesTarget(e, row.target));
    if (hits.length !== 1) return `${i + 1}行目：置き換える相手の記録が、今の保存データに1件だけ見つかりません。`;
    const entry = hits[0];
    if (entry.date !== cls.final.date) return `${i + 1}行目：置き換える相手の日付が、この行の日付と違います。`;
    if (entry.createdAt === ctx.nowIso) return `${i + 1}行目：置き換える相手の作成時刻が、確定の時刻と同じです。`;
    if (ctx.registeredIds.has(entry.id)) return `${i + 1}行目：この記録は、貼り付けの別の行と同じ内容なので、置き換えの相手にできません。`;
    if (ctx.usedTargets.has(entry.id)) return `${i + 1}行目：この記録は、別の行の置き換えの相手に選ばれています。`;
    ctx.usedTargets.add(entry.id);
    if (row.confirmed !== this.confirmationOf(entry, cls.final)) return `${i + 1}行目：置き換えの確認が、今の記録と新しい値に合いません。`;
    if (!this._sameSet(row.cleared, this.clearedKeys(entry, cls.final))) return `${i + 1}行目：消える項目の確認が、今の記録と新しい値に合いません。`;
    return null;
  },
  _selectionCtx(list, cls, nowIso) {
    const registeredIds = new Set();
    cls.forEach((c) => {
      if (c.status === "registered") c.counterparts.forEach((r) => registeredIds.add(r.id));
    });
    return { list, nowIso, registeredIds, usedTargets: new Set() };
  },

  _skinRecord(final, key, nowIso) {
    const rec = { date: final.date };
    for (const f of SKIN_FIELDS) rec[f.key] = final.values[f.key];
    Object.assign(rec, { memo: final.memo, override: null, source: "import", externalKey: key, createdAt: nowIso, updatedAt: nowIso });
    if (final.measureSourceId !== null && final.measureSourceId !== undefined) rec.measureSourceId = final.measureSourceId;
    return rec;
  },

  // 件数の言い切りのための数え方（§5-6）。この区切りの中では、行は「登録した」か「追加しなかった」のどちらか。まだ登録していない行は、区切りの外（画面）が数える
  _tally(plan, cls, added, replaced) {
    const skipped = {};
    plan.rows.forEach((row, i) => {
      if (row.action === "skip") skipped[cls[i].status] = (skipped[cls[i].status] || 0) + 1;
    });
    const total = Object.keys(skipped).reduce((n, k) => n + skipped[k], 0);
    return { skipped, tally: { rows: plan.rows.length, registered: { added, replaced }, notAdded: { total, byReason: { ...skipped } }, notRegistered: 0 } };
  },

  // 追加・置き換えの案（§5-1）。返り値：{ ok:true, next:{ skinEntries }, result } | { ok:false, code, ... }
  _planPasteSkin(base, plan, now) {
    const shape = this._skinShape(plan);
    if (shape) return this._fail("PLAN_INVALID", { message: shape });
    const reread = this._reparseSkin(plan);
    if (reread) return this._fail("PLAN_INVALID", { message: reread });
    const cls = this.classifySkin(base, plan.rows, now, plan.priorDates);
    if (this.skinExpect(base, plan, now) !== plan.expect) return this._fail("STALE_PREVIEW", { against: "preview" });
    const nowIso = now.toISOString();
    const skinBefore = Array.isArray(base.skinEntries) ? base.skinEntries : [];
    const ctx = this._selectionCtx(RecordLogic.list(base, "skinEntries"), cls, nowIso);
    if (plan.rows.some((r) => r.measureSourceId !== undefined && r.measureSourceId !== null && !SkinSources.byId(base, r.measureSourceId))) {
      return this._fail("PLAN_INVALID", { message: "選んだ測定元が見つかりません。選び直してください。" });
    }
    for (let i = 0; i < plan.rows.length; i++) {
      const bad = this._skinSelection(plan.rows[i], cls[i], i, ctx);
      if (bad) return this._fail("PLAN_INVALID", { message: bad });
    }
    const list = skinBefore.slice();
    const used = this._usedKeys(RecordLogic.list(base, "skinEntries"));
    const idBase = nextSequentialId(skinBefore);
    const added = [];
    const replaced = [];
    for (let i = 0; i < plan.rows.length; i++) {
      const row = plan.rows[i];
      const c = cls[i];
      if (row.action === "skip") continue;
      if (row.action === "replace") {
        const at = list.findIndex((e) => this._matchesTarget(e, row.target));
        const entry = list[at];
        const rec = this._replacedRecord(entry, c.final, nowIso);
        list[at] = rec; // 新しいオブジェクトに差し替える（base の記録は書き換えない）
        replaced.push({ rowId: row.rowId, id: entry.id, date: entry.date, before: { ...this._skinValuesOf(entry), memo: typeof entry.memo === "string" ? entry.memo : "" }, after: { ...this._skinValuesOf(rec), memo: rec.memo }, cleared: this.clearedKeys(entry, c.final) });
        continue;
      }
      const key = this._takeKey(used, this.SKIN_PREFIX, c.final.base);
      const built = SkinLogic._build({ date: c.final.date, ...c.final.values, memo: c.final.memo, override: null, measureSourceId: c.final.measureSourceId }, now, "import", key);
      if (!built.ok) return this._fail("PLAN_INVALID", { message: `rowId ${row.rowId}: ${built.message}` });
      added.push({ id: idBase + added.length, ...built.record });
    }
    if (!added.length && !replaced.length) return this._fail("PLAN_INVALID", { message: "追加するものがありません。" });
    const skins = [...list, ...added];
    const t = this._tally(plan, cls, added.length, replaced.length);
    const result = {
      ok: true,
      added: added.length,
      replaced: replaced.length,
      replacedRows: replaced,
      skipped: t.skipped,
      tally: t.tally,
      rows: plan.rows.map((row, i) => ({ rowId: row.rowId, status: cls[i].status, action: row.action })),
      counts: { skinBefore: skinBefore.length, skinAfter: skins.length },
      verified: true,
      createdAt: nowIso,
    };
    return { ok: true, next: { skinEntries: skins }, result };
  },

  // 照合（§5-3）。確認画面の最終の文字と本人の選択から作り直し、書く前の内容と比べる。返り値：問題の一覧（空なら合格）
  verifyPasteSkin(before, after, plan, now) {
    if (!this._isObj(after) || !this._isObj(before)) return ["notObject"];
    if (this._skinShape(plan)) return ["plan"];
    if (this._reparseSkin(plan)) return ["reparse"];
    const problems = [];
    const nowIso = now.toISOString();
    const cls = this.classifySkin(before, plan.rows, now, plan.priorDates);
    const bSkin = Array.isArray(before.skinEntries) ? before.skinEntries : [];
    const aSkin = Array.isArray(after.skinEntries) ? after.skinEntries : [];
    const ctx = this._selectionCtx(RecordLogic.list(before, "skinEntries"), cls, nowIso);
    const used = this._usedKeys(RecordLogic.list(before, "skinEntries"));
    const prefix = bSkin.slice(); // 前の並びのまま、置き換えだけを差し替えた期待
    const replacedAt = new Map(); // 位置 → rowId
    const expected = [];
    plan.rows.forEach((row, i) => {
      if (row.action === "skip") return;
      if (this._skinSelection(row, cls[i], i, ctx)) return problems.push(`select:${row.rowId}`);
      if (row.action === "replace") {
        const at = prefix.findIndex((e) => this._matchesTarget(e, row.target));
        if (at < 0) return problems.push(`replaceTarget:${row.rowId}`);
        const rec = this._replacedRecord(prefix[at], cls[i].final, nowIso);
        // 空になった項目が cleared と同じか（書く内容の側から数え直す）
        const got = aSkin[at];
        if (this._isObj(got) && !this._sameSet(row.cleared, this.clearedKeys(prefix[at], { values: this._skinValuesOf(got), memo: typeof got.memo === "string" ? got.memo : "" }))) problems.push(`replaceCleared:${row.rowId}`);
        prefix[at] = rec;
        replacedAt.set(at, row.rowId);
        return;
      }
      expected.push({ rowId: row.rowId, rec: this._skinRecord(cls[i].final, this._takeKey(used, this.SKIN_PREFIX, cls[i].final.base), nowIso) });
    });
    if (!expected.length && !replacedAt.size) problems.push("noChanges");
    if (aSkin.length !== bSkin.length + expected.length) problems.push("skinCount");
    else {
      prefix.forEach((e, i) => {
        if (this._canonical(aSkin[i]) === this._canonical(e)) return;
        problems.push(replacedAt.has(i) ? `skinReplace:${replacedAt.get(i)}` : "skinExisting");
      });
      const tail = aSkin.slice(bSkin.length);
      const ids = new Set(bSkin.map((e) => e && e.id));
      expected.forEach(({ rowId, rec }, i) => {
        const got = tail[i];
        if (!this._isObj(got)) return problems.push(`skinMissing:${rowId}`);
        if (!Number.isInteger(got.id) || ids.has(got.id)) problems.push(`skinId:${rowId}`);
        ids.add(got.id);
        if (this._canonical(this._withoutId(got)) !== this._canonical(rec)) problems.push(`skinValue:${rowId}`);
      });
    }
    problems.push(...ImportLogic._otherKeysProblems(before, after, ["skinEntries"]));
    return problems;
  },

  // ============ Placenta（同じ日の選択は2択。置き換えの経路は作らない：K5） ============

  _placentaShape(plan) {
    const common = this._planCommon(plan, this.KINDS.pastePlacenta);
    if (common) return common;
    // 薬剤名が無いと PlacentaLogic._build が既定の「ラエンネック」を入れる。黙って入らないよう、ここで断る（K6）
    if (typeof plan.productName !== "string" || PlacentaLogic._checkName(PlacentaLogic._name(plan.productName))) return "薬剤名が指定されていません。";
    if (this._has(plan, "columnCheck")) return "Placenta の案に columnCheck は付けられません。";
    const seen = new Set();
    for (let i = 0; i < plan.rows.length; i++) {
      const row = plan.rows[i];
      const bad = this._rowCommon(row, i, seen, this.ACTIONS);
      if (bad) return bad;
      for (const k of ["form", "cells", "issues", "target", "confirmed", "cleared"]) {
        if (this._has(row, k)) return `${i + 1}行目：Placenta の行に「${k}」は付けられません。`;
      }
      if (row.editedKeys.length) return `${i + 1}行目：Placenta の確認画面には編集欄が無いので、editedKeys は空でなければなりません。`;
      if (row.problem !== null && typeof row.problem !== "string") return `${i + 1}行目の problem の形式が正しくありません。`;
      if (row.time !== null && typeof row.time !== "string") return `${i + 1}行目の時刻の形式が正しくありません。`;
    }
    return null;
  },

  _placentaFinal(row, now) {
    const problems = [];
    if (RecordLogic.checkDate(row.date, now)) problems.push("date");
    if (PlacentaLogic._checkAmpoules(row.ampoules)) problems.push("ampoules");
    if (RecordLogic.checkTime(row.time === undefined ? null : row.time)) problems.push("time"); // 無効な時刻は、時刻だけ落として通さない（K7）
    const memo = RecordLogic.normalizeMemo(row.memo);
    if (RecordLogic.checkMemo(memo)) problems.push("memo");
    const out = { ok: !problems.length, problems, date: row.date, time: row.time === undefined ? null : row.time, ampoules: row.ampoules, memo };
    if (out.ok) {
      out.hash = PlacentaLogic._hash(memo);
      out.base = `${row.date}:${row.ampoules}:${out.hash}`; // 目印に時刻は入れない（K7）
      if (!PlacentaLogic.EXTERNAL_KEY_PATTERN.test(`${this.PLACENTA_PREFIX}${out.base}:1`)) {
        out.ok = false;
        problems.push("keyLength");
      }
    }
    return out;
  },

  _existingPlacenta(state) {
    const list = RecordLogic.list(state, "placentaEntries");
    const marked = [];
    const byDate = new Map();
    for (const e of list) {
      const m = typeof e.externalKey === "string" ? /^skinlog:pla:[cp]:(\d{4}-\d{2}-\d{2}):(\d+):([0-9a-f]{16}):\d+$/.exec(e.externalKey) : null;
      if (m) marked.push({ entry: e, kbase: `${m[1]}:${m[2]}:${m[3]}`, now: `${e.date}:${e.ampoules}:${PlacentaLogic._hash(typeof e.memo === "string" ? e.memo : "")}` });
      const arr = byDate.get(e.date) || [];
      arr.push(e);
      byDate.set(e.date, arr);
    }
    return { list, marked, byDate };
  },

  // 行ごとの区分（§4-4）：registered | unreadable 読めない行 | blocked | edited | sameDay（薬剤名だけ・時刻だけ違う記録もここ）| inPaste | new
  //  登録済みは、日付・時刻・本数・メモ・薬剤名がすべて同じ（時刻はどちらも空なら同じ）。同じ日かどうかは日付だけで決める（K7）
  //  details：相手の薬剤名・時刻・本数（行に出す）。timeNote：時刻のほかは同じ記録の相手（"existingNoTime"|"rowNoTime"|"differs"）
  classifyPlacenta(state, plan, now) {
    const ex = this._existingPlacenta(state);
    const name = PlacentaLogic._name(plan.productName);
    const prior = new Set(Array.isArray(plan.priorDates) ? plan.priorDates : []);
    const earlier = new Map();
    return plan.rows.map((row) => {
      const final = this._placentaFinal(row, now);
      const item = { rowId: row.rowId, status: null, final, counterparts: [], details: [], timeNotes: [], pasteWith: null, priorDate: null };
      if (row.problem !== null) item.status = "unreadable";
      else if (!final.ok) item.status = "blocked";
      else {
        const memoOf = (e) => (typeof e.memo === "string" ? e.memo : "");
        const timeOf = (e) => (e.time === undefined || e.time === "" ? null : e.time);
        const sameButTime = ex.list.filter((e) => e.date === final.date && e.ampoules === final.ampoules && memoOf(e) === final.memo && e.productName === name);
        const same = sameButTime.filter((e) => timeOf(e) === final.time);
        const edited = ex.marked.filter((m) => m.kbase === final.base && m.now !== m.kbase);
        const sameDays = ex.byDate.get(final.date) || [];
        if (same.length) {
          item.status = "registered";
          item.counterparts = this._refs(same);
        } else if (edited.length) {
          item.status = "edited";
          item.counterparts = this._refs(edited.map((m) => m.entry));
        } else if (sameDays.length) {
          item.status = "sameDay";
          item.counterparts = this._refs(sameDays);
          item.details = sameDays.map((e) => ({ id: e.id, productName: e.productName, time: timeOf(e), ampoules: e.ampoules })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
          item.timeNotes = sameButTime.map((e) => ({ id: e.id, kind: timeOf(e) === null ? "existingNoTime" : final.time === null ? "rowNoTime" : "differs", time: timeOf(e) })).sort((a, b) => (a.id < b.id ? -1 : 1));
        } else if (earlier.has(final.date)) {
          item.status = "inPaste";
          item.pasteWith = earlier.get(final.date);
        } else if (prior.has(final.date)) {
          item.status = "inPaste";
          item.priorDate = final.date;
        } else item.status = "new";
      }
      item.allowed = this.ALLOWED_PLACENTA[item.status].slice();
      if (RecordLogic.isRealDate(row.date) && !earlier.has(row.date)) earlier.set(row.date, row.rowId);
      return item;
    });
  },

  placentaExpect(state, plan, now) {
    const cls = this.classifyPlacenta(state, plan, now);
    return this._canonical({
      kind: plan.kind,
      productName: PlacentaLogic._name(plan.productName),
      priorDates: Array.isArray(plan.priorDates) ? plan.priorDates.slice().sort() : [],
      rows: plan.rows.map((row, i) => ({
        rowId: row.rowId,
        status: cls[i].status,
        action: row.action,
        date: cls[i].final.date,
        time: cls[i].final.time,
        ampoules: cls[i].final.ampoules,
        memo: cls[i].final.memo,
        problem: row.problem,
        problems: cls[i].final.problems,
        counterparts: cls[i].counterparts,
        pasteWith: cls[i].pasteWith,
        priorDate: cls[i].priorDate,
      })),
    });
  },

  // input: { productName, text, rows, priorDates }。返り値：{ ok:true, classes, plan } | { ok:false, code, message }
  makePlacentaPlan(state, input, now, baselines) {
    const plan = { kind: this.KINDS.pastePlacenta, baselines, productName: input.productName, text: input.text, rows: input.rows, priorDates: input.priorDates === undefined ? [] : input.priorDates, expect: "" };
    const bad = this._placentaShape({ ...plan, expect: "x" });
    if (bad) return this._fail("PLAN_INVALID", { message: bad });
    plan.expect = this.placentaExpect(state, plan, now);
    return { ok: true, classes: this.classifyPlacenta(state, plan, now), plan };
  },

  // 文章の読み直しとの突き合わせ（Placenta）。確認画面に編集欄が無いので、行はすべて文章の読み直しと同じでなければならない
  _reparsePlacenta(plan) {
    if (typeof plan.text !== "string") return "貼り付けた文章がありません。";
    if (plan.text.length > this.MAX_READ_CHARS) return "文章が長すぎます。";
    if (typeof this.parsePlacenta !== "function") return "文章を読み直す関数がありません。";
    let parsed;
    try {
      parsed = this.parsePlacenta(plan.text);
    } catch (_) {
      return "文章を読み直せませんでした。";
    }
    try {
      return this._comparePlacenta(plan, parsed);
    } catch (_) {
      return "文章を読み直した結果の形式が正しくありません。";
    }
  },
  _comparePlacenta(plan, parsed) {
    const head = this._rowCountProblem(plan, parsed);
    if (head) return head;
    for (let i = 0; i < plan.rows.length; i++) {
      const r = plan.rows[i];
      const p = parsed.rows[i];
      if (p.rowId !== r.rowId) return `${i + 1}行目：行の順番が、文章と違います。`;
      if (this._normDate(p.date) !== this._normDate(r.date)) return `${i + 1}行目：日付が、文章と違います。`;
      if (this._norm(p.time) !== this._norm(r.time)) return `${i + 1}行目：時刻が、文章と違います。`;
      if (this._canonical(p.ampoules === undefined ? null : p.ampoules) !== this._canonical(r.ampoules === undefined ? null : r.ampoules)) return `${i + 1}行目：本数が、文章と違います。`;
      if (RecordLogic.normalizeMemo(this._norm(p.memo)) !== RecordLogic.normalizeMemo(this._norm(r.memo))) return `${i + 1}行目：メモが、文章と違います。`;
      if ((p.problem === undefined ? null : p.problem) !== r.problem) return `${i + 1}行目：読めない理由が、文章と違います。`;
    }
    return null;
  },

  _placentaRecord(final, name, key, nowIso) {
    return { date: final.date, time: final.time, productName: name, ampoules: final.ampoules, memo: final.memo, source: "import", externalKey: key, createdAt: nowIso, updatedAt: nowIso };
  },

  _placentaSum(list) {
    return list.reduce((n, e) => n + (e && Number.isInteger(e.ampoules) ? e.ampoules : 0), 0);
  },

  _planPastePlacenta(base, plan, now) {
    const shape = this._placentaShape(plan);
    if (shape) return this._fail("PLAN_INVALID", { message: shape });
    const reread = this._reparsePlacenta(plan);
    if (reread) return this._fail("PLAN_INVALID", { message: reread });
    const cls = this.classifyPlacenta(base, plan, now);
    if (this.placentaExpect(base, plan, now) !== plan.expect) return this._fail("STALE_PREVIEW", { against: "preview" });
    for (let i = 0; i < plan.rows.length; i++) {
      if (!cls[i].allowed.includes(plan.rows[i].action)) return this._fail("PLAN_INVALID", { message: `${i + 1}行目：この区分（${cls[i].status}）では「${plan.rows[i].action}」を選べません。` });
    }
    const nowIso = now.toISOString();
    const name = PlacentaLogic._name(plan.productName);
    const before = Array.isArray(base.placentaEntries) ? base.placentaEntries : [];
    const used = this._usedKeys(RecordLogic.list(base, "placentaEntries"));
    const idBase = nextSequentialId(before);
    const added = [];
    for (let i = 0; i < plan.rows.length; i++) {
      const row = plan.rows[i];
      if (row.action === "skip") continue;
      const key = this._takeKey(used, this.PLACENTA_PREFIX, cls[i].final.base);
      const built = PlacentaLogic._build({ date: row.date, time: cls[i].final.time, productName: name, ampoules: row.ampoules, memo: cls[i].final.memo }, now, "import", key);
      if (!built.ok) return this._fail("PLAN_INVALID", { message: `rowId ${row.rowId}: ${built.message}` });
      added.push({ id: idBase + added.length, ...built.record });
    }
    if (!added.length) return this._fail("PLAN_INVALID", { message: "追加するものがありません。" });
    const list = [...before, ...added];
    const t = this._tally(plan, cls, added.length, 0);
    const result = {
      ok: true,
      added: added.length,
      replaced: 0,
      skipped: t.skipped,
      tally: t.tally,
      rows: plan.rows.map((row, i) => ({ rowId: row.rowId, status: cls[i].status, action: row.action })),
      counts: { before: RecordLogic.list(base, "placentaEntries").length, after: RecordLogic.list({ placentaEntries: list }, "placentaEntries").length },
      ampoules: { before: this._placentaSum(RecordLogic.list(base, "placentaEntries")), after: this._placentaSum(RecordLogic.list({ placentaEntries: list }, "placentaEntries")) },
      verified: true,
      createdAt: nowIso,
    };
    return { ok: true, next: { placentaEntries: list }, result };
  },

  verifyPastePlacenta(before, after, plan, now) {
    if (!this._isObj(after) || !this._isObj(before)) return ["notObject"];
    if (this._placentaShape(plan)) return ["plan"];
    if (this._reparsePlacenta(plan)) return ["reparse"];
    const problems = [];
    const nowIso = now.toISOString();
    const name = PlacentaLogic._name(plan.productName);
    const cls = this.classifyPlacenta(before, plan, now);
    const bList = Array.isArray(before.placentaEntries) ? before.placentaEntries : [];
    const aList = Array.isArray(after.placentaEntries) ? after.placentaEntries : [];
    const used = this._usedKeys(RecordLogic.list(before, "placentaEntries"));
    const expected = [];
    plan.rows.forEach((row, i) => {
      if (row.action === "skip") return;
      if (!cls[i].allowed.includes(row.action)) return problems.push(`select:${row.rowId}`);
      expected.push({ rowId: row.rowId, ampoules: row.ampoules, rec: this._placentaRecord(cls[i].final, name, this._takeKey(used, this.PLACENTA_PREFIX, cls[i].final.base), nowIso) });
    });
    if (!expected.length) problems.push("noAdds");
    if (aList.length !== bList.length + expected.length) problems.push("placentaCount");
    else {
      // 今ある記録は、1件残らず前と同じ（置き換えの条件は無い）
      if (this._canonical(aList.slice(0, bList.length)) !== this._canonical(bList)) problems.push("placentaExisting");
      const tail = aList.slice(bList.length);
      const ids = new Set(bList.map((e) => e && e.id));
      expected.forEach(({ rowId, rec }, i) => {
        const got = tail[i];
        if (!this._isObj(got)) return problems.push(`placentaMissing:${rowId}`);
        if (!Number.isInteger(got.id) || ids.has(got.id)) problems.push(`placentaId:${rowId}`);
        ids.add(got.id);
        if (this._canonical(this._withoutId(got)) !== this._canonical(rec)) problems.push(`placentaValue:${rowId}`);
      });
      const grow = this._placentaSum(RecordLogic.list(after, "placentaEntries")) - this._placentaSum(RecordLogic.list(before, "placentaEntries"));
      if (grow !== expected.reduce((n, x) => n + x.ampoules, 0)) problems.push("placentaTotal");
    }
    problems.push(...ImportLogic._otherKeysProblems(before, after, ["placentaEntries"]));
    return problems;
  },

  // ============ 取り消し（§5-4）。貼り付けで足した記録だけを消す ============
  // まとまり：目印の先頭（p:）と createdAt が同じ記録。消すのは updatedAt === createdAt のものだけ（時刻の有無や値は見ない）。
  // 直した記録・置き換えられた記録・手入力・CSV（c:）の記録は残す。置き換えは取り消しても戻らない。

  _undoSpecs: {
    undoPasteSkin: { key: "skinEntries", prefix: "skinlog:skin:p:", own: "skin" },
    undoPastePlacenta: { key: "placentaEntries", prefix: "skinlog:pla:p:", own: "placenta" },
  },
  _spec(kind) {
    return typeof kind === "string" && this._has(this._undoSpecs, kind) ? this._undoSpecs[kind] : null;
  },

  _batch(state, spec, createdAt) {
    const all = RecordLogic.list(state, spec.key).filter((e) => e.source === "import" && typeof e.externalKey === "string" && e.externalKey.startsWith(spec.prefix) && e.createdAt === createdAt);
    return { all, remove: all.filter((e) => e.updatedAt === e.createdAt), keep: all.filter((e) => e.updatedAt !== e.createdAt) };
  },

  // 取り消しの履歴（新しい順）。kind は "undoPasteSkin" | "undoPastePlacenta"
  batches(state, kind) {
    const spec = this._spec(kind);
    if (!spec) return [];
    const stamps = new Set();
    for (const e of RecordLogic.list(state, spec.key)) if (e.source === "import" && typeof e.externalKey === "string" && e.externalKey.startsWith(spec.prefix)) stamps.add(e.createdAt);
    return [...stamps]
      .sort((a, b) => String(b).localeCompare(String(a)))
      .map((createdAt) => {
        const b = this._batch(state, spec, createdAt);
        return { createdAt, total: b.all.length, removable: b.remove.length, kept: b.keep.length };
      });
  },

  // 取り消しの確認（保存しない）。返り値：{ createdAt, remove, keep, kept:[{date}], expected:{ remove, keep } }
  undoPreview(state, kind, createdAt) {
    const spec = this._spec(kind);
    if (!spec) return null;
    const b = this._batch(state, spec, createdAt);
    return {
      createdAt,
      remove: b.remove.length,
      keep: b.keep.length,
      kept: b.keep.map((e) => ({ date: e.date })).sort((x, y) => String(x.date).localeCompare(String(y.date))),
      expected: { remove: b.remove.length, keep: b.keep.length },
    };
  },
  makeUndoPlan(state, kind, createdAt, baselines) {
    const pv = this.undoPreview(state, kind, createdAt);
    if (!pv) return this._fail("PLAN_INVALID", { message: "取り消しの種類が正しくありません。" });
    return { ok: true, preview: pv, plan: { kind, baselines, createdAt, expected: pv.expected } };
  },

  _planUndo(kind, base, plan, now) {
    const spec = this._spec(kind);
    if (!spec || !this._isObj(plan) || plan.kind !== kind) return this._fail("PLAN_INVALID", { message: "取り消す内容の種類が正しくありません。" });
    const e = plan.expected;
    if (typeof plan.createdAt !== "string" || !this._isObj(e) || !Number.isInteger(e.remove) || !Number.isInteger(e.keep)) return this._fail("PLAN_INVALID", { message: "取り消す内容を確かめられませんでした。" });
    const b = this._batch(base, spec, plan.createdAt);
    if (b.remove.length !== e.remove || b.keep.length !== e.keep) return this._fail("STALE_PREVIEW", { against: "preview" });
    if (!b.remove.length) return this._fail("PLAN_INVALID", { message: "消せる記録がありません。" });
    const before = Array.isArray(base[spec.key]) ? base[spec.key] : [];
    const list = before.filter((x) => !b.remove.includes(x));
    const result = {
      ok: true,
      removed: b.remove.length,
      kept: b.keep.map((x) => ({ date: x.date })).sort((x, y) => String(x.date).localeCompare(String(y.date))),
      counts: { before: before.length, after: list.length },
      verified: true,
    };
    return { ok: true, next: { [spec.key]: list }, result };
  },
  _planUndoPasteSkin(base, plan, now) {
    return this._planUndo("undoPasteSkin", base, plan, now);
  },
  _planUndoPastePlacenta(base, plan, now) {
    return this._planUndo("undoPastePlacenta", base, plan, now);
  },

  // 照合：対象だけが無くなり、ほかは同じ（消える記録は、before と plan.createdAt から作り直す）
  _verifyUndo(kind, before, after, plan) {
    const spec = this._spec(kind);
    if (!spec || !this._isObj(plan) || plan.kind !== kind || typeof plan.createdAt !== "string") return ["plan"];
    if (!this._isObj(after) || !this._isObj(before)) return ["notObject"];
    const problems = [];
    const ids = new Set(this._batch(before, spec, plan.createdAt).remove.map((e) => e.id));
    const rest = Array.isArray(before[spec.key]) ? before[spec.key].filter((e) => !(e && ids.has(e.id))) : [];
    if (!ids.size) problems.push("nothingToRemove");
    if (this._canonical(after[spec.key]) !== this._canonical(rest)) problems.push(`${spec.own}Remaining`);
    problems.push(...ImportLogic._otherKeysProblems(before, after, [spec.key]));
    return problems;
  },
  verifyUndoPasteSkin(before, after, plan, now) {
    return this._verifyUndo("undoPasteSkin", before, after, plan);
  },
  verifyUndoPastePlacenta(before, after, plan, now) {
    return this._verifyUndo("undoPastePlacenta", before, after, plan);
  },

  // ============ 解析（担当B。設計 §3-1・§3-2・§4-2）。DOM にも localStorage にも触れない同期の純粋関数 ============
  // 日付・項目名・数値だけ NFKC で読み（1文字ずつ。元の位置との対応を持つ）、メモは元の文字のまま切り出す。解析は今の時刻を使わない（未来日は plan 側が調べる）。
  // 行（rows の1件）には、commit が突き合わせる項目（rowId・form・cells・date・values・memo・issues）のほかに、画面のための次の項目を付ける：
  //   line（文章の中の行番号。1から）、endLine、raw（元の文字）、rawDate（日付として読んだ元の文字）、foundDate（行の途中で見つけた日付）、
  //   notes:[{kind,text|count}]（時刻を保存しない・見えない文字を除いた・メモの中の時刻）、unreadText:[文字]（読まなかった文字）、reasons:[{code,message}]（直すまで追加できない理由）
  // Placenta の行は rowId・date・time・ampoules・memo・problem のほかに line・raw・notes。
  _INVISIBLE: /[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,
  OLD_CSV_MESSAGE: "旧ツールの CSV は、設定の「過去の記録を取り込む」から選んでください。",

  _lines(text) {
    const out = [];
    const re = /\r\n|\r|\n/g;
    let s = 0;
    let m;
    while ((m = re.exec(text))) {
      out.push({ t: text.slice(s, m.index), s, e: m.index + m[0].length });
      s = m.index + m[0].length;
    }
    out.push({ t: text.slice(s), s, e: text.length });
    return out;
  },

  // 1文字（コードポイント）ずつ NFKC にかけ、各文字がもとの文字のどこから来たかを持つ。メモは元の位置から切り出す
  _nfkc(line) {
    let n = "";
    const map = [];
    const end = [];
    let i = 0;
    for (const ch of line) {
      const s = ch.normalize("NFKC");
      const e = i + ch.length;
      for (let k = 0; k < s.length; k++) {
        n += s[k];
        map.push(i);
        end.push(e);
      }
      i = e;
    }
    return { n, map, end, o: line };
  },
  _slice(nm, a, b) {
    if (b <= a || a >= nm.map.length) return "";
    return nm.o.slice(nm.map[a], nm.end[Math.min(b, nm.end.length) - 1]);
  },

  _textGuard(text) {
    if (typeof text !== "string") return { ok: false, code: "NO_TEXT", message: "文章がありません。" };
    if (text.length > this.MAX_READ_CHARS) return { ok: false, code: "TOO_LONG", message: `文章が長すぎます（${this.MAX_READ_CHARS}字までしか読みません）。分けて貼ってください。` };
    if (text.trim() === "") return { ok: false, code: "EMPTY", message: "文章がありません。" };
    return null;
  },

  // ---------- 項目名 ----------
  // SKIN_FIELDS の label を使い、別の一覧を作らない。足す別名は肌スコアと上下のハリだけ（§3-1）。長い名前から照合する
  _labelList() {
    if (this._labelCache) return this._labelCache;
    const extra = { total: ["スコア", "総合", "総合スコア"], hariShita: ["下ハリ", "下面ハリ", "下のハリ"], hariUe: ["上ハリ", "上面ハリ", "上のハリ"] };
    const list = [];
    for (const f of SKIN_FIELDS) {
      list.push({ text: f.label, key: f.key });
      for (const a of extra[f.key] || []) list.push({ text: a, key: f.key });
    }
    this._labelCache = list.sort((a, b) => b.text.length - a.text.length);
    return this._labelCache;
  },
  // 「ハリ」だけは項目として読まないが、形A・形Bの見分けでは項目名の仲間として扱う
  _hasLabelWord(s) {
    return this._labelList().some((l) => s.includes(l.text)) || s.includes("ハリ");
  },

  // ---------- 日付 ----------
  _prefixLen(n) {
    return /^(?:[\s・*•\-])*(?:(?:日付|測定日)[ \t]*:?[ \t]*)?/.exec(n)[0].length;
  },
  // 年のある日付。読めれば kind:"full"（iso つき）。形は日付でも、実在しない・日の直後に数字が続くものは kind:"bad"
  _dateAt(n, p) {
    const s = n.slice(p);
    let m = /^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})(?!\d)/.exec(s) || /^(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(s);
    if (m) {
      const iso = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
      const ok = RecordLogic.isRealDate(iso);
      return { kind: ok ? "full" : "bad", iso: ok ? iso : "", len: m[0].length, text: m[0] };
    }
    m = /^\d{4}[\/\-.]\d{1,2}[\/\-.]\d+/.exec(s) || /^\d{4}年\d{1,2}月\d+日/.exec(s);
    return m ? { kind: "bad", iso: "", len: m[0].length, text: m[0] } : null;
  },
  // 日付が引用符で囲まれた行の始まり：行頭（飾りのあと）が " で、すぐあとに日付がある行。次のどれかなら、前の記録のメモに飲み込まず、新しい1件にする（必須1）
  //  ・日付の直後が閉じる " で、そのあとがカンマか行末
  //  ・組になる " が行末より前にある（日付と閉じる " のあいだに曜日・時刻がある、閉じたあとにカンマ以外が続く、など）
  //  ・カンマが10個以上ある（閉じる " が無い行全体の引用符も含む）
  //  ・日付のあとに「項目名＋数字」がある
  // どれでもない "2031/10/01 に測定" のような、日付のあとに普通の文字が続くだけの引用符は、メモなので始まりにしない（前の記録のメモのまま）
  _quotedDateAt(n, p) {
    if (n[p] !== '"') return null;
    const d = this._dateAt(n, p + 1) || this._noYearAt(n, p + 1);
    if (!d) return null;
    const rest = n.slice(p + 1 + d.len);
    if (/^"[ \t]*(?:,|$)/.test(rest)) return { ...d, quoted: true, memoLike: "ifUnread" }; // "日付", シミ12 に戻った（読まなかった文字が残るときだけ）
    const close = n.indexOf('"', p + 1);
    const end = n.replace(/\s+$/, "").length;
    const pairBeforeEnd = close >= 0 && close < end - 1;
    const manyCommas = n.split(",").length - 1 >= 10;
    const labelDigits = this._labelList().some((l) => {
      const i = rest.indexOf(l.text);
      return i >= 0 && /^[ \t]*[:=]?[ \t]*\d/.test(rest.slice(i + l.text.length));
    });
    if (!(pairBeforeEnd || manyCommas || labelDigits)) return null;
    // 日付の直後で引用符が閉じず、カンマも少ない行は、日付で始まるメモかもしれない（画面の初期値を「追加しない」にする）。
    // 直後で閉じていても、読まなかった文字が残る行は同じ扱い（"ifUnread"。読んだあとで決める）
    return { ...d, quoted: true, memoLike: manyCommas ? false : rest[0] === '"' ? "ifUnread" : true };
  },
  // 年の無い日付。年は推測しない
  _noYearAt(n, p) {
    const s = n.slice(p);
    const m = /^(\d{1,2})[\/\-.](\d{1,2})(?!\d)/.exec(s) || /^(\d{1,2})月(\d{1,2})日/.exec(s);
    return m ? { kind: "noYear", iso: "", len: m[0].length, text: m[0] } : null;
  },
  // 行の途中にある日付。メモ・備考より後ろと、行末の "…" の中は数えない
  // memoCut：形A・形Bの行では、メモ・備考の目印より後ろ（と行末の "…" の中）を数えない。Placenta の行にはメモの目印が無いので、行全体を見る
  _findMid(n, memoCut = true) {
    let cut = n.length;
    if (memoCut) {
      const mm = /(^|[\s,、・\/\d])(?:メモ|備考)/.exec(n);
      if (mm) cut = mm.index + mm[1].length;
      const t = n.replace(/\s+$/, "");
      if (t.endsWith('"')) {
        const fq = n.indexOf('"');
        if (fq >= 0 && fq < t.length - 1) cut = Math.min(cut, fq);
      }
    }
    const s = n.slice(0, cut);
    const re = /(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})(?!\d)|(\d{4})年(\d{1,2})月(\d{1,2})日/g;
    let m;
    while ((m = re.exec(s))) {
      if (m.index > 0 && /\d/.test(s[m.index - 1])) continue;
      return { index: m.index, len: m[0].length, text: m[0] };
    }
    return null;
  },

  // ---------- カンマ区切りの列（引用符つき） ----------
  // from から max 列まで切る。引用符で囲まれた列は、中のカンマでは分けない。返り値 { cols:[{ia,ib,quoted}], rest }：rest は次の列（メモ）の先頭の位置か null
  _cols(nm, from, max) {
    const n = nm.n;
    const cols = [];
    let i = from;
    while (true) {
      while (n[i] === " " || n[i] === "\t") i++;
      let quoted = false;
      let ia = i;
      let ib;
      let b;
      if (n[i] === '"') {
        let j = i + 1;
        let found = -1;
        while (j < n.length) {
          if (n[j] === '"') {
            if (n[j + 1] === '"') {
              j += 2;
              continue;
            }
            found = j;
            break;
          }
          j++;
        }
        if (found >= 0) {
          let k = found + 1;
          while (n[k] === " " || n[k] === "\t") k++;
          if (k >= n.length || n[k] === ",") {
            quoted = true;
            ia = i + 1;
            ib = found;
            b = k;
          }
        }
      }
      if (!quoted) {
        let j = i;
        while (j < n.length && n[j] !== ",") j++;
        ia = i;
        ib = j;
        b = j;
      }
      cols.push({ ia, ib, quoted });
      if (b >= n.length) return { cols, rest: null };
      i = b + 1;
      if (cols.length === max) return { cols, rest: i };
    }
  },

  // ---------- 見出し行（形B） ----------
  // 見出しの形か。カンマが10個以上ある行（日付＋11項目の見出しの長さ）は、項目名を含む列が2つ以上あれば、語の割合を問わず見出しとする
  // （書き方が違う・単位つきの見出しを、見出しと認めずに通さないため。順の検査は、完全に同じかどうかで別にする）。カンマの少ない文章は、語の7割以上が項目名か 日付・メモ のときだけ
  _isHeaderShape(n, lab, lik, total) {
    if (n.split(",").length - 1 >= 10) {
      const hit = n.split(",").filter((c) => this._hasLabelWord(c)).length;
      if (hit >= 2) return true;
    }
    return lab >= 2 && lik >= total * 0.7;
  },

  // 項目名が2つ以上並び、数字が無い行。見出しではない文章を巻き込まないよう、語のほとんどが項目名か 日付・メモ のときだけ見出しとみなす
  _headerOf(nm) {
    const n = nm.n;
    if (/\d/.test(n)) return null;
    // 行頭が メモ・備考 で、そのあとがカンマでない行は、メモの文章。項目名が並んでいても見出しにしない（推奨1）
    if (/^[\s・*•\-]*(?:メモ|備考)(?![ \t]*,)/.test(n)) return null;
    const tokens = n.split(/[\s,、・\/"]+/).filter((t) => t !== "");
    if (tokens.length < 2) return null;
    const words = new Set(this._labelList().map((l) => l.text));
    const heads = new Set(["日付", "測定日", "メモ", "備考"]);
    const lab = tokens.filter((t) => words.has(t)).length;
    const lik = tokens.filter((t) => words.has(t) || heads.has(t)).length;
    if (!this._isHeaderShape(n, lab, lik, tokens.length)) return null;
    const cells = n.split(",").map((c) => c.trim().replace(/^"(.*)"$/, "$1").trim());
    const want = ["日付", ...SKIN_FIELDS.map((f) => f.label), "メモ"];
    const totals = ["肌スコア", "スコア", "総合", "総合スコア"];
    const diffs = [];
    for (let i = 0; i < Math.max(cells.length, want.length); i++) {
      const w = want[i];
      const g = cells[i];
      if (g === undefined) {
        if (i === want.length - 1) continue; // メモの列は無くてもよい
        diffs.push(`${i + 1}列目が足りません（「${w}」）`);
      } else if (w === undefined) diffs.push(`${i + 1}列目が多すぎます（「${g}」）`);
      // 別名（下ハリ・上ハリなど）は、その項目の列でだけ認める。列の入れ替えは今までどおり止める
      else if (!(i === 1 ? totals.includes(g) : g === w || this._labelList().some((l) => l.text === g && SKIN_FIELDS[i - 1] && l.key === SKIN_FIELDS[i - 1].key))) diffs.push(`${i + 1}列目は「${w}」のはずが「${g}」です`);
    }
    const ok = diffs.length === 0;
    const problem = ok ? null : `見出しの順が違います。${want.slice(0, -1).join("、")}の順に直してください（メモの列は省けます）。（${diffs.slice(0, 4).join("、")}${diffs.length > 4 ? "…" : ""}）自動では並べ替えません。`;
    return { ok, problem, cells };
  },

  // 全文の見出し行（元の文字のまま。同じものは1つ。見つかった順）
  headerLines(text) {
    if (typeof text !== "string") return [];
    const out = [];
    for (const r of this._lines(text)) {
      const line = r.t.replace(this._INVISIBLE, "");
      if (line.trim() !== "" && this._headerOf(this._nfkc(line)) && !out.includes(r.t.trim())) out.push(r.t.trim());
    }
    return out;
  },

  // 上限の数え方での文字数。先頭にある見出し行・空行（分けたときに付ける見出しを含む）は数えない
  countChars(kind, text) {
    if (typeof text !== "string") return 0;
    if (kind !== "skin") return text.length;
    let lead = 0;
    for (const r of this._lines(text)) {
      const line = r.t.replace(this._INVISIBLE, "");
      if (line.trim() === "" || this._headerOf(this._nfkc(line))) lead = r.e;
      else break;
    }
    return text.length - lead;
  },

  _classifySkin(nm) {
    const n = nm.n;
    if (this._headerOf(nm)) return { kind: "header" };
    const pre = this._prefixLen(n);
    const d = this._dateAt(n, pre);
    if (d) return { kind: "start", pre, d };
    // 日付が "…" で囲まれた行（"2031/11/10",12,…）：新しい1件の始まり。前の記録のメモにも、読まなかった文字にもしない（必須1）
    const qd = this._quotedDateAt(n, pre);
    if (qd) return { kind: "start", pre: pre + 1, d: qd };
    if (this._isHeadless(n)) return { kind: "headless" };
    const y = this._noYearAt(n, pre);
    if (y) return { kind: "start", pre, d: y };
    const mid = this._findMid(n);
    if (mid) return { kind: "mid", pre, mid };
    return { kind: "other" };
  },
  // 日付の列が無いカンマ区切りの行（項目名が無く、先頭の列が数字か空で、カンマが10個以上。K10）
  _isHeadless(n) {
    const body = n.slice(this._prefixLen(n));
    const cols = body.split(",");
    if (cols.length - 1 < 10) return false;
    if (!/^[\d.]*$/.test(cols[0].replace(/"/g, "").trim())) return false;
    return !cols.slice(0, 12).some((c) => this._hasLabelWord(c));
  },

  _emptyValues() {
    const v = {};
    for (const f of SKIN_FIELDS) v[f.key] = "";
    return v;
  },

  // ---------- 形A：項目名つきの文章 ----------
  // st: { events, memo, taken }。1件が複数行にまたがるので、行ごとにこれを呼ぶ
  _unk(st, nm, a, b) {
    const raw = this._slice(nm, a, b).trim();
    if (raw !== "") st.events.push({ t: "unk", raw, norm: nm.n.slice(a, b) });
  },
  _scanA(nm, from, st) {
    const n = nm.n;
    const isSep = (k) => /[\s,、・\/]/.test(n[k]);
    const labelAt = (k) => this._labelList().find((l) => n.startsWith(l.text, k)) || null;
    const memoAt = (k) => n.startsWith("メモ", k) || n.startsWith("備考", k);
    const startsHere = (k) => labelAt(k) !== null || memoAt(k);
    const boundary = (k) => k >= n.length || isSep(k) || startsHere(k);
    const skipSp = (k) => {
      while (k < n.length && (n[k] === " " || n[k] === "\t")) k++;
      return k;
    };
    const takeMemo = (j) => {
      j = skipSp(j);
      if (n[j] === ":") j = skipSp(j + 1);
      st.memo = this._slice(nm, j, n.length).trim();
      st.taken = true;
    };
    let i = from;
    while (i < n.length) {
      if (isSep(i)) {
        i++;
        continue;
      }
      // メモのあとの行は、メモに入れない（読まなかった文字として出す）
      if (st.taken) {
        this._unk(st, nm, i, n.length);
        break;
      }
      if (memoAt(i)) {
        takeMemo(i + 2);
        break;
      }
      if (/[メモ備考]/.test(n[i]) && n[i + 1] === ":" && (i === from || isSep(i - 1))) {
        takeMemo(i + 1);
        break;
      }
      if (n[i] === '"' && n.indexOf('"', from) === i) {
        const last = n.lastIndexOf('"');
        if (last > i && n.slice(last + 1).trim() === "") {
          st.memo = this._slice(nm, i + 1, last).trim();
          st.taken = true;
          // 続きの行（from が 0）が日付で始まる引用符の行：" 2031/10/08",… のような別の記録がメモに入った可能性がある
          if (from === 0 && /^(?:[^\p{L}\p{N}]|日付|測定日)*(?:\d{4}[\/\-.年]\s*\d{1,2}[\/\-.月]\s*\d|\d{1,2}\/\d{1,2}(?!\d)|\d{1,2}月\d{1,2}日)/u.test(n.slice(i + 1, last))) st.dateMemo = true;
          break;
        }
      }
      const lab = labelAt(i);
      if (lab) {
        const k = i + lab.text.length;
        const labelRaw = this._slice(nm, i, k);
        let q = skipSp(k);
        if (n[q] === ":" || n[q] === "=") q = skipSp(q + 1);
        const ev = { t: "occ", key: lab.key, status: "bad", text: "", raw: labelRaw };
        const rest = n.slice(q);
        const num = /^\d+(?:\.\d+)?/.exec(rest);
        let end = k;
        if (/^[-−—–‐]/.test(rest)) {
          // 「-」だけは値なし。記号のあとに数字が続くものは、読めない項目
          const r = skipSp(q + 1);
          const dm = /^\d+(?:\.\d+)?/.exec(n.slice(r));
          if (dm) {
            end = r + dm[0].length;
            ev.raw = this._slice(nm, q, end);
          } else {
            end = q + 1;
            ev.status = "null";
            ev.raw = "-";
          }
        } else if (rest.startsWith("なし") || rest.startsWith("未測定")) {
          const w = rest.startsWith("なし") ? 2 : 3;
          end = q + w;
          if (boundary(end)) {
            ev.status = "null";
            ev.raw = this._slice(nm, q, end);
          } else {
            while (end < n.length && !isSep(end)) end++;
            ev.raw = this._slice(nm, q, end);
          }
        } else if (num) {
          end = q + num[0].length;
          const unit = /^(?:点|%|歳|才)/.exec(n.slice(end));
          if (unit) end += unit[0].length;
          if (n[end] === "/" && /\d/.test(n[end + 1] || "")) {
            // 71/100 は、71 と読まない（区切りより先に判定する）
            end += 1 + /^\d+(?:\.\d+)?/.exec(n.slice(end + 1))[0].length;
            ev.raw = this._slice(nm, q, end);
          } else if (!boundary(end)) {
            while (end < n.length && !isSep(end)) end++;
            ev.raw = this._slice(nm, q, end);
          } else {
            const f = SKIN_FIELDS.find((x) => x.key === lab.key);
            const v = Number(num[0]);
            ev.raw = this._slice(nm, q, end);
            if (v >= f.min && v <= f.max) {
              ev.status = "num";
              ev.text = num[0];
            }
          }
        } else {
          // 項目名だけで値が無い
          end = k;
        }
        st.events.push(ev);
        i = end;
        continue;
      }
      // 知らない文字。区切りか、数字のあとの項目名・メモまで
      let j = i + 1;
      while (j < n.length) {
        if (isSep(j)) break;
        if (/[\d点%歳才]/.test(n[j - 1]) && startsHere(j)) break;
        j++;
      }
      this._unk(st, nm, i, j);
      i = j;
    }
  },
  _resolveA(events) {
    const values = this._emptyValues();
    const issues = [];
    const unreadText = [];
    const byKey = new Map();
    for (const ev of events) {
      if (ev.t !== "occ") continue;
      if (!byKey.has(ev.key)) byKey.set(ev.key, []);
      byKey.get(ev.key).push(ev);
    }
    const done = new Set();
    for (const ev of events) {
      if (ev.t === "unk") {
        unreadText.push(ev.raw);
        if (/\d/.test(ev.norm)) issues.push({ kind: "unknownText", key: null, raw: ev.raw });
        continue;
      }
      if (done.has(ev.key)) continue;
      done.add(ev.key);
      const occ = byKey.get(ev.key);
      const distinct = new Set(occ.map((o) => (o.status === "null" ? "" : o.status === "num" ? String(Number(o.text)) : "!" + o.raw)));
      if (!occ.some((o) => o.status === "bad") && distinct.size === 1) {
        if (occ[0].status === "num") values[ev.key] = occ[0].text;
        continue;
      }
      // 読めない・同じ項目に違う値が2つ：欄は空にして、読めなかった項目として残す
      issues.push({ kind: "unread", key: ev.key, raw: [...new Set(occ.map((o) => o.raw))].join(" / ") });
    }
    return { values, issues, unreadText };
  },

  _skinReasons(d) {
    if (d.kind === "full") return [];
    const why = d.kind === "noYear" ? `日付を直してください（年がありません：${d.text}。年は推測しません）。` : `日付を直してください（読めない日付：${d.text}）。`;
    return [{ code: "date", message: why }];
  },

  // 見出しのつもりの行で、列が大きく違うものは、ここでは見出しとして扱う（_headerOf）。ここは1件の始まりの行から1件の行を作る
  _openSkinEntry(L, c, rowId) {
    const nm = L.nm;
    const n = nm.n;
    const E = { form: "A", line: L.idx + 1, endLine: L.idx + 1, rawLines: [L.t], removed: L.removed, st: null, oldCsv: false };
    const row = { rowId, form: "A", cells: null, date: "", values: this._emptyValues(), memo: "", issues: [], line: E.line, endLine: E.line, raw: L.t, rawDate: "", foundDate: "", notes: [], unreadText: [], reasons: [] };
    E.row = row;
    E.memoLike = c.d && c.d.memoLike;
    if (c.kind === "headless") {
      const mid = this._findMid(n);
      row.form = "B";
      E.form = "B";
      row.foundDate = mid ? this._slice(nm, mid.index, mid.index + mid.len) : "";
      row.reasons.push({ code: "dateMissing", message: `日付の列がありません。日付を先頭に足して、貼り直してください。${row.foundDate ? `（行の途中に日付があります：${row.foundDate}）` : ""}` });
      return E;
    }
    if (c.kind === "mid") {
      // 日付が行の途中：前の1件の続きにせず、この行から新しい1件にする。日付の欄は空
      const found = this._slice(nm, c.mid.index, c.mid.index + c.mid.len);
      row.foundDate = found;
      row.reasons.push({ code: "dateMid", message: `日付を行の先頭に書いてください（見つかった日付：${found}）。` });
      const blank = n.slice(0, c.mid.index) + " ".repeat(c.mid.len) + n.slice(c.mid.index + c.mid.len);
      E.st = { events: [], memo: null, taken: false };
      this._scanA({ ...nm, n: blank }, c.pre, E.st);
      return E;
    }
    const d = c.d;
    let p = c.pre + d.len;
    row.date = d.iso;
    row.rawDate = this._slice(nm, c.pre, c.pre + d.len);
    let openQuote = false;
    if (d.quoted) {
      // 引用符つきの日付：日付のあとの曜日・時刻を読み飛ばし（時刻は保存しないので知らせる）、閉じる " があればそこまで進める
      const ext = /^([ \t]*(?:\([月火水木金土日](?:曜日?)?\)|[月火水木金土日]曜日?))?([ \t]*\d{1,2}(?::\d{2}(?::\d{2})?|時\d{0,2}分?)(?!\d))?[ \t]*("?)/.exec(n.slice(p));
      if (ext[2]) {
        const a = p + ext[0].indexOf(ext[2].trim());
        row.notes.push({ kind: "timeDropped", text: this._slice(nm, a, a + ext[2].trim().length) });
      }
      openQuote = ext[3] === "";
      p += ext[0].length;
    }
    row.reasons.push(...this._skinReasons(d));
    const cm = /^[ \t]*,/.exec(n.slice(p));
    let cols = null;
    if (cm) {
      cols = this._cols(nm, p + cm[0].length, 11);
      if (!cols.cols.some((cc) => this._hasLabelWord(n.slice(cc.ia, cc.ib)))) {
        // 形B
        row.form = "B";
        E.form = "B";
        if (/^(?:spring|summer|autumn|winter|unknown)$/i.test(n.slice(cols.cols[0].ia, cols.cols[0].ib).trim())) E.oldCsv = true;
      }
    }
    if (E.form === "B") {
      if (cols.cols.length < 11) {
        row.reasons.push({ code: "columns", message: `列が足りません（日付と11項目の12列が要ります。この行は${cols.cols.length + 1}列）。貼り直してください。` });
        return E;
      }
      const cells = [];
      cols.cols.forEach((cc, idx) => {
        const f = SKIN_FIELDS[idx];
        let o = this._slice(nm, cc.ia, cc.ib);
        let t = n.slice(cc.ia, cc.ib);
        if (cc.quoted) {
          o = o.replace(/""/g, '"');
          t = t.replace(/""/g, '"');
        }
        o = o.trim();
        t = t.trim();
        cells.push(o);
        if (t === "") {
          row.issues.push({ kind: "blankCell", key: f.key, raw: "" });
          return;
        }
        const v = SkinLogic.parseNumber(t);
        if (Number.isNaN(v) || v < f.min || v > f.max) row.issues.push({ kind: "unread", key: f.key, raw: o });
        else row.values[f.key] = t;
      });
      row.cells = cells;
      if (cols.rest !== null) {
        let memo = this._slice(nm, cols.rest, n.length).trim();
        if (memo.length >= 2 && memo.startsWith('"') && memo.endsWith('"')) memo = memo.slice(1, -1).replace(/""/g, '"');
        else if (openQuote && memo.endsWith('"') && !memo.startsWith('"')) memo = memo.slice(0, -1).trim(); // 行全体が引用符の行（閉じる " が行末にだけある）
        row.memo = memo;
        const mn = memo.normalize("NFKC").trim();
        if (/^[\d\s.,]+$/.test(mn) && /\d/.test(mn)) row.issues.push({ kind: "memoDigits", key: null, raw: memo });
      }
      return E;
    }
    // 形A：日付（と曜日・時刻）のあとから項目を読む。時刻は保存しない（肌の記録に時刻の欄が無い）
    let q = p;
    const wd = /^[ \t]*(?:\([月火水木金土日](?:曜日?)?\)|[月火水木金土日]曜日?)/.exec(n.slice(q));
    if (wd) q += wd[0].length;
    const tm = /^[ \t]*(\d{1,2}(?::\d{2}(?::\d{2})?|時\d{0,2}分?))(?!\d)/.exec(n.slice(q));
    if (tm) {
      const a = q + tm[0].indexOf(tm[1]);
      row.notes.push({ kind: "timeDropped", text: this._slice(nm, a, a + tm[1].length) });
      q += tm[0].length;
    }
    E.st = { events: [], memo: null, taken: false };
    this._scanA(nm, q, E.st);
    return E;
  },

  // 肌の文章を読む。返り値 { ok:true, rows, columnCheckRow, headerOrderBad, chars, headers, headerProblem, hasHeader, unread } | { ok:false, code, message }
  parseSkin(text) {
    const bad = this._textGuard(text);
    if (bad) return bad;
    const info = this._lines(text).map((r, idx) => {
      const line = r.t.replace(this._INVISIBLE, "");
      return { idx, t: r.t, line, removed: r.t.length - line.length, nm: this._nfkc(line), blank: line.trim() === "" };
    });
    const headers = [];
    const unread = [];
    const entries = [];
    let cur = null;
    for (const L of info) {
      if (L.blank) continue;
      if ((L.line.match(/\t/g) || []).length >= 10) return { ok: false, code: "TAB", message: "タブで区切られています。カンマで区切ってください。" };
      if (/^[\s・*\-]*日付\s*,\s*季節\s*,/.test(L.nm.n)) return { ok: false, code: "OLD_CSV", message: this.OLD_CSV_MESSAGE };
      const c = this._classifySkin(L.nm);
      if (c.kind === "header") {
        const h = this._headerOf(L.nm);
        headers.push({ line: L.idx + 1, text: L.t.trim(), ok: h.ok, problem: h.problem });
        cur = null; // 見出しは、前の1件の続きにも、読まなかった文字にもしない
        continue;
      }
      if (c.kind === "start" || c.kind === "headless" || c.kind === "mid") {
        const E = this._openSkinEntry(L, c, entries.length);
        if (E.oldCsv) return { ok: false, code: "OLD_CSV", message: this.OLD_CSV_MESSAGE };
        entries.push(E);
        cur = E;
        continue;
      }
      if (cur && cur.form === "A" && cur.st) {
        // 日付の無い行：形Aでは前の1件の続き
        cur.endLine = L.idx + 1;
        cur.row.endLine = L.idx + 1;
        cur.rawLines.push(L.t);
        cur.removed += L.removed;
        this._scanA(L.nm, 0, cur.st);
      } else unread.push({ line: L.idx + 1, text: L.t.trim() }); // 最初の日付より前・形Bの後ろ・日付の列が無い行の後ろ
    }
    const rows = entries.map((E) => {
      const row = E.row;
      if (E.st) {
        const r = this._resolveA(E.st.events);
        row.values = r.values;
        row.issues = r.issues;
        row.unreadText = r.unreadText;
        row.memo = E.st.memo === null ? "" : E.st.memo;
        if (E.st.dateMemo) row.memoDate = true; // 初期値と注意の表示にだけ使う。区分・保存の内容は変えない
      }
      // 印は、当てはまる行にだけ付ける
      if (E.memoLike === true || (E.memoLike === "ifUnread" && row.unreadText.length)) row.memoLike = true;
      row.raw = E.rawLines.join("\n");
      if (E.removed) row.notes.push({ kind: "invisible", count: E.removed });
      return row;
    });
    if (!rows.length) return { ok: false, code: "NO_ROWS", message: "読める記録が1件もありません。日付を行の先頭に書いてください。", headers, unread };
    const cc = rows.find((r) => r.form === "B" && Array.isArray(r.cells));
    const badHeader = headers.find((h) => !h.ok);
    return {
      ok: true,
      rows,
      columnCheckRow: cc ? { rowId: cc.rowId, cells: cc.cells.slice() } : null,
      headerOrderBad: !!badHeader,
      chars: this.countChars("skin", text),
      headers,
      headerProblem: badHeader ? badHeader.problem : null,
      hasHeader: headers.length > 0,
      unread,
    };
  },

  // ---------- Placenta：1行1件 ----------
  // 日付（曜日）→ 時刻（K7）→ 本数（数字A・数字本・数字アンプル）→ メモ。薬剤名は貼り付け画面で別に選ぶので、ここでは扱わない（K6）
  _timeAt(n, q) {
    const sp = /^[ \t]*/.exec(n.slice(q))[0].length;
    const t = n.slice(q + sp);
    if (!/^(?:午前|午後)?\d+[:時]/.test(t)) return null;
    const w = t.search(/\s/);
    const tokLen = w < 0 ? t.length : w;
    const tok = t.slice(0, tokLen);
    const m = /^(\d{1,2}):(\d{2})$/.exec(tok) || /^(\d{1,2})時(\d{1,2})分$/.exec(tok);
    const start = q + sp;
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return { ok: false, a: start, b: start + tokLen };
    return { ok: true, time: `${m[1].padStart(2, "0")}:${m[2].padStart(2, "0")}`, a: start, b: start + tokLen };
  },
  _placentaRow(nm, idx, rowId, removed) {
    const n = nm.n;
    const row = { rowId, date: "", time: null, ampoules: null, memo: "", problem: null, line: idx + 1, raw: nm.o, notes: [] };
    if (removed) row.notes.push({ kind: "invisible", count: removed });
    const stop = (msg) => {
      row.problem = msg;
      return row;
    };
    const pre = this._prefixLen(n);
    let d = this._dateAt(n, pre) || this._noYearAt(n, pre);
    if (!d) {
      const mid = this._findMid(n, false);
      if (mid) return stop(`日付が行の途中にあります。行の先頭に書いてください（見つかった日付：${this._slice(nm, mid.index, mid.index + mid.len)}）。`);
      return stop("日付が読めません。行の先頭に「2031/11/05」のように書いてください。");
    }
    const dateRaw = this._slice(nm, pre, pre + d.len);
    if (d.kind === "noYear") return stop(`年のない日付は読めません：${dateRaw}。年から書いてください。`);
    if (d.kind === "bad") return stop(`日付が正しくありません：${dateRaw}`);
    row.date = d.iso;
    let q = pre + d.len;
    const wd = /^[ \t]*(?:\([月火水木金土日](?:曜日?)?\)|[月火水木金土日]曜日?)/.exec(n.slice(q));
    if (wd) q += wd[0].length;
    // 時刻（日付・曜日の直後だけ）。「数字:数字」で始まるのに HH:MM と読めないものは、すべて理由を出して止める
    const t1 = this._timeAt(n, q);
    if (t1) {
      if (!t1.ok) return stop(`時刻が正しくありません：${this._slice(nm, t1.a, t1.b)}`);
      const t2 = this._timeAt(n, t1.b);
      if (t2) return stop(`時刻が2つあります：${this._slice(nm, t1.a, t1.b)}、${this._slice(nm, t2.a, t2.b)}`);
      row.time = t1.time;
      q = t1.b;
    }
    // 本数（直後だけ）
    const sp = /^[ \t]*/.exec(n.slice(q))[0].length;
    const t = n.slice(q + sp);
    const amp = /^(\d+(?:\.\d+)?)[ \t]*(?:アンプル|[Aa]|本)/.exec(t);
    const after = amp ? q + sp + amp[0].length : -1;
    const okEnd = (k) => k >= n.length || /[\s,、]/.test(n[k]);
    if (!amp || !okEnd(after)) {
      const w = t.search(/\s/);
      const first = this._slice(nm, q + sp, q + sp + (w < 0 ? t.length : w));
      return stop(first === "" ? "本数がありません。日付の直後に「2A」のように書いてください。" : `本数が読めません（元の文字：${first}）。日付の直後に「2A」「3本」のように、単位をつけて書いてください。`);
    }
    if (amp[1].includes(".")) return stop(`本数は整数で入力してください（元の文字：${amp[1]}）。`);
    const count = Number(amp[1]);
    if (count < 1) return stop("本数は1以上で入力してください。");
    if (count > PLACENTA_MAX_AMPOULES) return stop(`本数は${PLACENTA_MAX_AMPOULES}までで入力してください。`);
    // 本数が続けて並ぶときだけ「2つ」とする（2A 前回は3A は、メモが「前回は3A」）
    let r = after;
    while (r < n.length && /[\s,、]/.test(n[r])) r++;
    const second = /^(\d+(?:\.\d+)?)[ \t]*(?:アンプル|[Aa]|本)/.exec(n.slice(r));
    if (second && okEnd(r + second[0].length)) return stop("本数が2つあります。1行に1件ずつ書いてください。");
    row.ampoules = count;
    row.memo = this._slice(nm, r, n.length).trim();
    // 本数より後ろの時刻は、投与の時刻とは決めない（メモに残し、知らせる）
    const mt = n.slice(r).match(/\d{1,2}:\d{2}(?::\d{2})?|\d{1,2}時\d{1,2}分?/g);
    if (mt) for (const x of mt) row.notes.push({ kind: "memoTime", text: x });
    return row;
  },

  // Placenta の文章を読む。返り値 { ok:true, rows, chars, unreadableCount } | { ok:false, code, message }
  parsePlacenta(text) {
    const bad = this._textGuard(text);
    if (bad) return bad;
    const rows = [];
    let first = true;
    for (const r of this._lines(text).map((x, idx) => ({ ...x, idx }))) {
      const line = r.t.replace(this._INVISIBLE, "");
      if (line.trim() === "") continue;
      const nm = this._nfkc(line);
      if (first && /^日付\s*,\s*本数/.test(nm.n)) return { ok: false, code: "OLD_CSV", message: this.OLD_CSV_MESSAGE };
      first = false;
      rows.push(this._placentaRow(nm, r.idx, rows.length, r.t.length - line.length));
    }
    if (!rows.length) return { ok: false, code: "NO_ROWS", message: "読める行が1件もありません。" };
    return { ok: true, rows, chars: text.length, unreadableCount: rows.filter((x) => x.problem !== null).length };
  },

  // ============ 上限と分割（K1・§6） ============
  // 分ける前に全文を読んで形式を検査し（旧 CSV・見出しの順・読めない行・件数・文字数）、収まらなければ1件の切れ目で分ける。何も捨てない。
  // kind："skin" | "placenta"。返り値：
  //   { ok:true, kind, needsSplit, whole:{ rows, unreadable, chars, headerOrderBad, headerProblem, hasHeader, headerCount, unread }, headers:[見出し行],
  //     chunks:[{ index, text（見出しを付けたもの。画面の解析と commit の plan.text に使う）, body（見出しを付けない元の文字）, rows, chars, firstRow }] }
  //   | { ok:false, code, message }（旧 CSV・タブ・長すぎる・1件だけで文字数の上限を超える・分けた結果が合わない）
  split(kind, text) {
    if (kind !== "skin" && kind !== "placenta") return { ok: false, code: "KIND", message: "種類が正しくありません。" };
    const skin = kind === "skin";
    const parsed = skin ? this.parseSkin(text) : this.parsePlacenta(text);
    if (!parsed.ok) return { ok: false, code: parsed.code || "UNREADABLE", message: parsed.message };
    const headers = skin ? this.headerLines(text) : [];
    const rowsN = parsed.rows.length;
    const whole = {
      rows: rowsN,
      unreadable: parsed.rows.filter((r) => (skin ? r.reasons.length > 0 : r.problem !== null)).length,
      chars: parsed.chars,
      headerOrderBad: skin ? parsed.headerOrderBad : false,
      headerProblem: skin ? parsed.headerProblem : null,
      hasHeader: skin ? parsed.hasHeader : false,
      headerCount: headers.length,
      unread: skin ? parsed.unread.length : 0,
    };
    if (rowsN <= this.MAX_ROWS && parsed.chars <= this.MAX_CHARS) {
      return { ok: true, kind, needsSplit: false, whole, headers, chunks: [{ index: 0, text, body: text, rows: rowsN, chars: parsed.chars, firstRow: 0 }] };
    }
    // 行の範囲：各行は、自分の始まりの行から次の行の始まりの手前まで（続きの行・読まなかった行は前の行に付く）。先頭の行の前の文字は最初の区切りに入れる
    const lines = this._lines(text);
    const starts = parsed.rows.map((r) => r.line - 1);
    let lead = 0;
    if (skin) {
      while (lead < starts[0]) {
        const line = lines[lead].t.replace(this._INVISIBLE, "");
        if (line.trim() === "" || this._headerOf(this._nfkc(line))) lead++;
        else break;
      }
    } else lead = 0;
    const segs = parsed.rows.map((_, i) => {
      const a = i === 0 ? lead : starts[i];
      const b = i + 1 < rowsN ? starts[i + 1] : lines.length;
      const part = lines.slice(a, b).map((x) => x.t);
      return { part, len: part.reduce((n, s) => n + s.length, 0) + part.length - 1 };
    });
    const groups = [];
    let g = null;
    for (let i = 0; i < rowsN; i++) {
      if (segs[i].len > this.MAX_CHARS) return { ok: false, code: "ROW_TOO_LONG", message: `${i + 1}件目だけで${this.MAX_CHARS}字を超えています。文章を短くしてください。` };
      if (g && (g.rows >= this.MAX_ROWS || g.len + 1 + segs[i].len > this.MAX_CHARS)) {
        groups.push(g);
        g = null;
      }
      if (!g) g = { first: i, rows: 0, len: -1, parts: [] };
      g.rows++;
      g.len += 1 + segs[i].len;
      g.parts.push(...segs[i].part);
    }
    if (g) groups.push(g);
    const chunks = groups.map((x, index) => {
      const body = x.parts.join("\n");
      return { index, text: this.attachHeaders(headers, body), body, rows: x.rows, chars: body.length, firstRow: x.first };
    });
    // 安全のため、分けた区切りを読み直して、件数・文字数・日付・見出しの検査が全文と同じことを確かめる
    let at = 0;
    for (const c of chunks) {
      const re = skin ? this.parseSkin(c.text) : this.parsePlacenta(c.text);
      const same = re.ok && re.rows.length === c.rows && re.chars === c.chars && c.chars <= this.MAX_CHARS && c.rows <= this.MAX_ROWS && (!skin || re.headerOrderBad === parsed.headerOrderBad) &&
        re.rows.every((r, k) => r.date === parsed.rows[at + k].date && (skin ? r.form === parsed.rows[at + k].form : r.problem === parsed.rows[at + k].problem));
      if (!same) return { ok: false, code: "SPLIT_MISMATCH", message: "文章を分けた結果が、全体と合いませんでした。文章を分けて貼り直してください。" };
      at += c.rows;
    }
    if (at !== rowsN) return { ok: false, code: "SPLIT_MISMATCH", message: "文章を分けた結果が、全体と合いませんでした。文章を分けて貼り直してください。" };
    return { ok: true, kind, needsSplit: true, whole, headers, chunks };
  },

  // 見出し行（全文で見つけたもの）を、文章の先頭に付ける。区切りの text と、「残りの文章をコピー」の両方がこの関数を使う（P1）
  attachHeaders(headers, body) {
    if (!Array.isArray(headers) || !headers.length) return body;
    return headers.join("\n") + "\n" + body;
  },

  // 区切り i 以降（まだ終わっていない区切りのすべて）の文章と行数。見出しは全文のものを付ける。split の返り値を渡す
  remaining(sp, i) {
    if (!sp || !sp.ok || !Number.isInteger(i) || i < 0 || i >= sp.chunks.length) return { text: "", rows: 0, chunks: 0 };
    const list = sp.chunks.slice(i);
    if (!sp.needsSplit) return { text: list[0].text, rows: list[0].rows, chunks: 1 };
    return { text: this.attachHeaders(sp.headers, list.map((c) => c.body).join("\n")), rows: list.reduce((n, c) => n + c.rows, 0), chunks: list.length };
  },

  // 次の区切りへ引き継ぐ日付（L4・P2）。前半の行の編集後の日付。追加しなかった行も含む。実在する日付だけ。登録した区切りも、追加なしで進めた区切りも同じ
  carryPriorDates(prior, rows) {
    const set = new Set((Array.isArray(prior) ? prior : []).filter((d) => RecordLogic.isRealDate(d)));
    for (const r of Array.isArray(rows) ? rows : []) {
      // 追加しなかった「日付で始まるメモかもしれない行」の日付は引き継がない
      if (this._isObj(r) && !(r.memoLike === true && r.action === "skip") && RecordLogic.isRealDate(r.date)) set.add(r.date);
    }
    return [...set].sort();
  },

  // 追加も置き換えも無い区切りを、commit を呼ばずに先へ進められるか（§6 の4）。rows は画面の行（action つき）、cls は classifySkin / classifyPlacenta の結果
  // 返り値：{ canAdvance, rows, byReason, tally }。置き換えを選んだ行（確認の済み・未済を問わず）が1つでもあれば canAdvance は false。tally は _tally と同じ形（登録0）
  advanceInfo(rows, cls) {
    const list = Array.isArray(rows) ? rows : [];
    const allSkip = list.length > 0 && list.every((r) => this._isObj(r) && r.action === "skip");
    const byReason = {};
    list.forEach((r, i) => {
      if (cls && cls[i] && r && r.action === "skip") byReason[cls[i].status] = (byReason[cls[i].status] || 0) + 1;
    });
    const total = Object.keys(byReason).reduce((n, k) => n + byReason[k], 0);
    return { canAdvance: allSkip, rows: list.length, byReason, tally: { rows: list.length, registered: { added: 0, replaced: 0 }, notAdded: { total, byReason: { ...byReason } }, notRegistered: 0 } };
  },

  // 全体の件数の言い切り（§5-6）：全体 ＝ 登録した ＋ 追加しなかった ＋ まだ登録していない。tallies は終えた区切りの tally（commit の result.tally か advanceInfo().tally）
  // 返り値：{ rows, registered:{added,replaced}, notAdded:{total,byReason}, notRegistered, balanced }。balanced が false なら、登録の前に止める
  combineTallies(totalRows, tallies, pendingRows) {
    const out = { rows: totalRows, registered: { added: 0, replaced: 0 }, notAdded: { total: 0, byReason: {} }, notRegistered: pendingRows, balanced: false };
    let done = 0;
    for (const t of Array.isArray(tallies) ? tallies : []) {
      if (!this._isObj(t) || !this._isObj(t.registered) || !this._isObj(t.notAdded)) return out;
      out.registered.added += t.registered.added;
      out.registered.replaced += t.registered.replaced;
      out.notAdded.total += t.notAdded.total;
      for (const k of Object.keys(t.notAdded.byReason || {})) out.notAdded.byReason[k] = (out.notAdded.byReason[k] || 0) + t.notAdded.byReason[k];
      done += t.rows;
    }
    out.balanced = Number.isInteger(totalRows) && Number.isInteger(pendingRows) && out.registered.added + out.registered.replaced + out.notAdded.total + pendingRows === totalRows && done + pendingRows === totalRows;
    return out;
  },
};
