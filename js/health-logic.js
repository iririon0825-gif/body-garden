// Body Garden — 健診・検査の記録の形と操作（v36.9.0）。画面と保存先には依存しない。
// - 本体の記録（bodyGarden.state）とは別のデータ。版番号も別（healthSchema）
// - 訂正・取消は消さない。変更前の全項目を history に残す
// - 原本の表記（raw*）は自動では書き換えない
// - 比較に使ってよい値の条件は isComparable の1か所だけ

const HealthLogic = {
  APP: "body-garden-health",
  SCHEMA: 3, // 2 = 予定・フォロー（v36.9.3）。3 = 結果に AI 照合の記録（verification、任意）を追加（v36.10.0）
  VERSIONS: [1, 2, 3], // 読める版
  // AI の照合の申告。pdf＝原本との照合、write＝表への書き込みの読み戻し。本人の確認とは別
  PDF_CHECKS: ["一致", "不一致", "未照合"],
  WRITE_CHECKS: ["一致", "不一致", "未確認"],
  VERIFY_KEYS: ["pdf", "write", "note", "checkedAt", "rev"],
  CONTENT: ["rawName", "rawValue", "rawUnit", "rawRefText", "rawJudgement", "state", "method"],
  FOLLOW_KINDS: ["定期健診", "再検査", "要受診"],
  FOLLOW_STATUS: ["未対応", "予約済", "受診済", "完了", "取りやめ"],
  DUE_SOURCES: ["", "医師指定", "施設指定", "本人"],
  EXAM_TYPES: ["定期健診", "人間ドック", "外来採血", "再検査", "その他"],
  EXAM_STATUS: ["予定", "受診済", "確認済"],
  VALUE_TYPES: ["num", "qual", "text"],
  VALUE_TYPE_LABELS: { num: "数値", qual: "定性（＋・−など）", text: "文章" },
  RESULT_STATES: ["測定", "未実施", "記載なし", "読取不能"],
  MAX_TEXT: 4000,
  MAX_LIST: 20000,

  // 項目の型：s=文字列、d=日付、n=数値か null、i=正の整数、t=日時、t?=日時か null、o=何でも（別に検査）
  FIELDS: {
    items: { itemId: "s", name: "s", category: "s", valueType: "s", defaultUnit: "s", hidden: "b", rev: "i", updatedAt: "t" },
    exams: { examId: "s", type: "s", date: "d", facility: "s", status: "s", originalRef: "s", note: "s", rev: "i", updatedAt: "t", voidedAt: "t?" },
    results: {
      resultId: "s", examId: "s", itemId: "s?", rawName: "s", rawValue: "s", rawUnit: "s", rawRefText: "s", rawJudgement: "s",
      valueType: "s", valueNum: "n", comparator: "s", refLow: "n", refHigh: "n", method: "s", state: "s",
      confirmedRev: "i?", confirmedAt: "t?", source: "o", rev: "i", updatedAt: "t", voidedAt: "t?",
    },
    followups: {
      followupId: "s", kind: "s", sourceExamId: "s?", targets: "s", instruction: "s", dueDate: "d?", dueSource: "s",
      reservedDate: "d?", status: "s", linkedExamId: "s?", note: "s", rev: "i", updatedAt: "t", voidedAt: "t?",
    },
    history: { id: "s", targetType: "s", targetId: "s", action: "s", before: "o", at: "t", reason: "s" },
  },
  ID_KEY: { items: "itemId", exams: "examId", results: "resultId", followups: "followupId" },
  SOURCE_FIELDS: ["importId", "recordId", "sourceRev", "fingerprint"],

  isPlain(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  },

  newId(prefix) {
    let r = "";
    while (r.length < 12) r += Math.random().toString(36).slice(2);
    return `${prefix}_${Date.now().toString(36)}_${r.slice(0, 12)}`;
  },

  isDate(v) {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const [y, m, d] = v.split("-").map(Number);
    const x = new Date(Date.UTC(y, m - 1, d));
    return x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === d;
  },

  emptyData(label, now) {
    const at = now.toISOString();
    return { app: this.APP, healthSchema: this.SCHEMA, profile: { profileId: this.newId("p"), label: String(label).trim(), createdAt: at }, items: [], exams: [], results: [], followups: [], history: [] };
  },

  _okType(v, t) {
    if (t.endsWith("?") && v === null) return true;
    const k = t[0];
    if (k === "s") return typeof v === "string" && v.length <= this.MAX_TEXT;
    if (k === "d") return this.isDate(v);
    if (k === "t") return typeof v === "string" && !isNaN(Date.parse(v));
    if (k === "i") return Number.isInteger(v) && v > 0;
    if (k === "n") return v === null || (typeof v === "number" && Number.isFinite(v));
    if (k === "b") return typeof v === "boolean";
    return true;
  },

  _checkVerification(r, where, errors) {
    const v = r.verification;
    const ok =
      this.isPlain(v) && Object.keys(v).length === this.VERIFY_KEYS.length && this.VERIFY_KEYS.every((k) => k in v) &&
      this.PDF_CHECKS.includes(v.pdf) && this.WRITE_CHECKS.includes(v.write) && this._okType(v.note, "s") && this._okType(v.checkedAt, "t") &&
      this._okType(v.rev, "i") && v.rev <= r.rev;
    if (!ok) errors.push(`${where} の照合の記録が不正です`);
  },

  _checkRecord(list, r, where, errors, schema) {
    const fields = this.FIELDS[list];
    if (!this.isPlain(r)) return errors.push(`${where} の形式が不正です`);
    // verification は版3の結果だけの任意の項目
    const verify = list === "results" && schema >= 3 && "verification" in r;
    if (verify) this._checkVerification(r, where, errors);
    for (const k of Object.keys(r)) if (!(k in fields) && !(verify && k === "verification")) errors.push(`${where} に知らない項目 ${k} があります`);
    for (const [k, t] of Object.entries(fields)) if (!(k in r) || !this._okType(r[k], t)) errors.push(`${where} の ${k} が不正です`);
    if (list === "exams" && (!this.EXAM_TYPES.includes(r.type) || !this.EXAM_STATUS.includes(r.status))) errors.push(`${where} の種類か状態が不正です`);
    if (list === "followups" && (!this.FOLLOW_KINDS.includes(r.kind) || !this.FOLLOW_STATUS.includes(r.status) || !this.DUE_SOURCES.includes(r.dueSource))) errors.push(`${where} の種類か状態が不正です`);
    if (list === "results") {
      if (!this.VALUE_TYPES.includes(r.valueType) || !this.RESULT_STATES.includes(r.state)) errors.push(`${where} の値の種類か状態が不正です`);
      if (r.source !== null && (!this.isPlain(r.source) || Object.keys(r.source).some((k) => !this.SOURCE_FIELDS.includes(k)))) errors.push(`${where} の取り込み元が不正です`);
    }
  },

  // 保存データとバックアップの検査。問題の一覧を返す（空なら合格）。知らない項目は受け付けない
  validate(data) {
    const errors = [];
    if (!this.isPlain(data) || data.app !== this.APP) return ["健診のデータではありません"];
    // 古い版は、その版と同じ厳しさで調べる（版1の followups、版2までの verification は不合格）
    if (!this.VERSIONS.includes(data.healthSchema)) return ["健診データの版が違います"];
    const schema = data.healthSchema;
    const lists = data.healthSchema === 1 ? ["items", "exams", "results", "history"] : ["items", "exams", "results", "followups", "history"];
    const top = ["app", "healthSchema", "profile", ...lists];
    for (const k of Object.keys(data)) if (!top.includes(k)) errors.push(`知らない項目 ${k} があります`);
    const p = data.profile;
    if (!this.isPlain(p) || !p.profileId || typeof p.profileId !== "string" || typeof p.label !== "string" || !p.label.trim() || Object.keys(p).some((k) => !["profileId", "label", "createdAt"].includes(k))) errors.push("利用者の情報が不正です");
    const ids = {};
    for (const list of lists) {
      if (!Array.isArray(data[list]) || data[list].length > this.MAX_LIST) {
        errors.push(`${list} の形式が不正です`);
        return errors;
      }
      const key = this.ID_KEY[list] || "id";
      ids[list] = new Set();
      data[list].forEach((r, i) => {
        this._checkRecord(list, r, `${list}[${i}]`, errors, schema);
        if (this.isPlain(r)) {
          if (ids[list].has(r[key])) errors.push(`${list} の番号が重複しています`);
          ids[list].add(r[key]);
        }
      });
    }
    if (errors.length) return errors;
    for (const r of data.results) {
      if (!ids.exams.has(r.examId)) errors.push("健診が見つからない結果があります");
      if (r.itemId !== null && !ids.items.has(r.itemId)) errors.push("項目が見つからない結果があります");
    }
    for (const f of data.followups || []) {
      if ([f.sourceExamId, f.linkedExamId].some((id) => id !== null && !ids.exams.has(id))) errors.push("健診が見つからない予定があります");
    }
    const listOf = { item: "items", exam: "exams", result: "results" };
    if (data.healthSchema !== 1) listOf.followup = "followups";
    data.history.forEach((h, i) => {
      const list = listOf[h.targetType];
      if (!list || !ids[list].has(h.targetId)) return errors.push(`history[${i}] の対象が見つかりません`);
      this._checkRecord(list, h.before, `history[${i}].before`, errors, schema);
    });
    return errors;
  },

  // ============ 操作（data を書き換える。保存は呼び出し側） ============

  _history(data, targetType, target, action, reason, now) {
    const key = this.ID_KEY[`${targetType}s`];
    data.history.push({ id: this.newId("h"), targetType, targetId: target[key], action, before: JSON.parse(JSON.stringify(target)), at: now.toISOString(), reason: String(reason || "").slice(0, this.MAX_TEXT) });
  },
  _bump(target, now) {
    target.rev += 1;
    target.updatedAt = now.toISOString();
  },
  _find(data, list, id) {
    const r = data[list].find((x) => x[this.ID_KEY[list]] === id);
    if (!r) throw new Error("記録が見つかりません");
    return r;
  },
  _text(v) {
    return String(v === undefined || v === null ? "" : v).trim();
  },

  // 「<0.1」などを、数値と不等号に分ける。読めなければ valueNum は null（原本の表記は残る）
  parseNumber(raw) {
    const s = this._text(raw).normalize("NFKC").replace(/,/g, "").replace(/≦|≤/g, "<=").replace(/≧|≥/g, ">=");
    const m = /^(<=|>=|<|>)?\s*(-?\d+(?:\.\d+)?)$/.exec(s);
    return m ? { valueNum: Number(m[2]), comparator: m[1] || "" } : { valueNum: null, comparator: "" };
  },
  numberOrNull(raw) {
    const p = this.parseNumber(raw);
    return p.comparator ? null : p.valueNum;
  },

  addItem(data, input, now) {
    const name = this._text(input.name);
    if (!name) throw new Error("項目名を入力してください");
    const item = { itemId: this.newId("i"), name, category: this._text(input.category), valueType: this.VALUE_TYPES.includes(input.valueType) ? input.valueType : "num", defaultUnit: this._text(input.defaultUnit), hidden: false, rev: 1, updatedAt: now.toISOString() };
    data.items.push(item);
    return item;
  },

  // 使っている項目は消さない。名前などの訂正と非表示だけ
  updateItem(data, itemId, patch, now, reason) {
    const item = this._find(data, "items", itemId);
    this._history(data, "item", item, "correct", reason, now);
    for (const k of ["name", "category", "defaultUnit"]) if (k in patch) item[k] = this._text(patch[k]);
    if (!item.name) throw new Error("項目名を入力してください");
    if ("hidden" in patch) item.hidden = !!patch.hidden;
    this._bump(item, now);
    return item;
  },

  _examFields(input) {
    const e = {
      type: this.EXAM_TYPES.includes(input.type) ? input.type : "その他",
      date: this._text(input.date),
      facility: this._text(input.facility),
      status: this.EXAM_STATUS.includes(input.status) ? input.status : "受診済",
      originalRef: this._text(input.originalRef),
      note: this._text(input.note),
    };
    if (!this.isDate(e.date)) throw new Error("健診の日付を入力してください");
    return e;
  },

  addExam(data, input, now) {
    const exam = Object.assign({ examId: this.newId("e") }, this._examFields(input), { rev: 1, updatedAt: now.toISOString(), voidedAt: null });
    data.exams.push(exam);
    return exam;
  },

  updateExam(data, examId, input, now, reason) {
    const exam = this._find(data, "exams", examId);
    const next = this._examFields(Object.assign({}, exam, input));
    this._history(data, "exam", exam, "correct", reason, now);
    const dateChanged = next.date !== exam.date;
    Object.assign(exam, next);
    this._bump(exam, now);
    // 健診日が変わったら、結果は見比べ直し
    if (dateChanged) {
      for (const r of data.results) if (r.examId === examId) this._recheck(data, r, now, "健診日の訂正");
    }
    return exam;
  },

  _resultFields(data, input) {
    const itemId = input.itemId ? this._find(data, "items", input.itemId).itemId : null;
    const r = {
      itemId,
      rawName: this._text(input.rawName) || (itemId ? this._find(data, "items", itemId).name : ""),
      rawValue: this._text(input.rawValue),
      rawUnit: this._text(input.rawUnit),
      rawRefText: this._text(input.rawRefText),
      rawJudgement: this._text(input.rawJudgement),
      valueType: this.VALUE_TYPES.includes(input.valueType) ? input.valueType : "num",
      valueNum: null,
      comparator: "",
      refLow: this.numberOrNull(input.refLow),
      refHigh: this.numberOrNull(input.refHigh),
      method: this._text(input.method),
      state: this.RESULT_STATES.includes(input.state) ? input.state : "測定",
    };
    if (!r.rawName) throw new Error("項目名を入力するか、項目を選んでください");
    if (r.state === "測定" && !r.rawValue) throw new Error("値を入力してください（測っていない場合は状態を変えてください）");
    if (r.valueType === "num" && r.state === "測定") Object.assign(r, this.parseNumber(r.rawValue));
    return r;
  },

  addResult(data, examId, input, now) {
    this._find(data, "exams", examId);
    const r = Object.assign({ resultId: this.newId("r"), examId }, this._resultFields(data, input), {
      confirmedRev: null, confirmedAt: null, source: null, rev: 1, updatedAt: now.toISOString(), voidedAt: null,
    });
    if (input.checked) Object.assign(r, { confirmedRev: 1, confirmedAt: now.toISOString() });
    data.results.push(r);
    return r;
  },

  // 内容が変わったら未確認に戻る。訂正画面で原本と照合した場合だけ、同時に確認済にする
  updateResult(data, resultId, input, now, reason) {
    const r = this._find(data, "results", resultId);
    const next = this._resultFields(data, input);
    this._history(data, "result", r, "correct", reason, now);
    // 内容が変わったら、AI の照合は一致も不一致も引き継がない（前の値は history に残る）
    if (this.CONTENT.some((k) => r[k] !== next[k])) delete r.verification;
    Object.assign(r, next);
    this._bump(r, now);
    Object.assign(r, input.checked ? { confirmedRev: r.rev, confirmedAt: now.toISOString() } : { confirmedRev: null, confirmedAt: null });
    return r;
  },

  setConfirmed(data, resultId, on, now, reason) {
    const r = this._find(data, "results", resultId);
    this._history(data, "result", r, on ? "confirm" : "unconfirm", reason, now);
    this._bump(r, now);
    Object.assign(r, on ? { confirmedRev: r.rev, confirmedAt: now.toISOString() } : { confirmedRev: null, confirmedAt: null });
    return r;
  },

  // 本人確認か AI の「一致」がある結果を、版を上げて未確認に戻す
  _recheck(data, r, now, reason) {
    if (this.isConfirmed(r)) return this.setConfirmed(data, r.resultId, false, now, reason);
    if (this._verifiedNow(r)) {
      this._history(data, "result", r, "recheck", reason, now);
      this._bump(r, now);
    }
  },

  // AI の照合結果を記録する。本人の確認（confirmed）は付けない
  setVerification(data, resultId, input, now) {
    const r = this._find(data, "results", resultId);
    if (r.voidedAt || this.isConfirmed(r)) throw new Error("この結果には照合の記録を付けられません");
    this._history(data, "result", r, "verify", "", now);
    this._bump(r, now);
    this.attachVerification(r, input, now);
    return r;
  },
  attachVerification(r, input, now) {
    r.verification = { pdf: input.pdf, write: input.write, note: this._text(input.note).slice(0, this.MAX_TEXT), checkedAt: now.toISOString(), rev: r.rev };
  },
  _verifiedNow(r) {
    const v = r.verification;
    return !!v && v.rev === r.rev && v.pdf === "一致" && v.write !== "不一致";
  },

  // 同じ健診で、同じ項目（測定法も同じ）に違う値がある結果の番号
  conflictIds(data, examId) {
    const norm = (v) => String(v || "").normalize("NFKC").replace(/\s+/g, "").toLowerCase();
    const live = data.results.filter((r) => r.examId === examId && !r.voidedAt);
    const out = new Set();
    // 原本の項目名が同じか、同じ登録項目に紐づくもの
    for (const keyOf of [(r) => `${norm(r.rawName)}|${norm(r.method)}`, (r) => (r.itemId ? `${r.itemId}|${norm(r.method)}` : null)]) {
      const map = new Map();
      for (const r of live) {
        const key = keyOf(r);
        if (key === null) continue;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(r);
      }
      for (const list of map.values()) {
        if (new Set(list.map((r) => `${r.state}|${norm(r.rawValue)}|${norm(r.rawUnit)}`)).size > 1) list.forEach((r) => out.add(r.resultId));
      }
    }
    return out;
  },

  // 結果の状態。順番に当てはめる：void → confirmed → check（要確認） → ai（本人未確認） → unconfirmed
  reviewState(data, r, conflicts) {
    const exam = data.exams.find((e) => e.examId === r.examId);
    if (r.voidedAt || !exam || exam.voidedAt) return "void";
    if (this.isConfirmed(r)) return "confirmed";
    const v = r.verification;
    // 不一致は、内容を直すか照合し直すまで残す
    if (r.state === "読取不能" || (v && (v.pdf === "不一致" || v.write === "不一致"))) return "check";
    if (exam.status !== "予定" && r.state === "測定" && this._verifiedNow(r) && !(conflicts || this.conflictIds(data, r.examId)).has(r.resultId)) return "ai";
    return "unconfirmed";
  },

  // 一括確定の対象（未確認の結果だけ）。同じ健診で同じ項目（測定法も同じ）に違う値があるものは、競合として外す
  bulkTargets(data, examId) {
    const out = { eligible: [], excluded: [] };
    const exam = data.exams.find((e) => e.examId === examId);
    if (!exam || exam.voidedAt) return out;
    const conflicts = this.conflictIds(data, examId);
    for (const r of data.results.filter((x) => x.examId === examId)) {
      if (!r.voidedAt && this.isConfirmed(r)) continue;
      const why = r.voidedAt ? "取消済み" : r.state === "読取不能" ? "読取不能" : this.reviewState(data, r, conflicts) === "check" ? "照合が不一致です" : conflicts.has(r.resultId) ? "同じ項目に違う値があります" : "";
      if (why) out.excluded.push({ result: r, why });
      else out.eligible.push(r);
    }
    return out;
  },

  // 選んだ結果をまとめて確認済にする。1件でも対象外があれば、何も変えない
  confirmMany(data, examId, resultIds, now) {
    const ok = new Set(this.bulkTargets(data, examId).eligible.map((r) => r.resultId));
    const ids = [...new Set(resultIds)];
    if (!ids.length) throw new Error("確定する結果を選んでください");
    if (ids.some((id) => !ok.has(id))) throw new Error("対象が変わりました。一覧を開き直してください");
    for (const id of ids) this.setConfirmed(data, id, true, now, "一括確定");
    return ids.length;
  },

  // 版1・2 → 3。検査に通ったデータだけを渡すこと。results と history は書き換えない
  upgrade(data) {
    if (data.healthSchema === this.SCHEMA) return data;
    return Object.assign({}, data, { healthSchema: this.SCHEMA, followups: data.followups || [] });
  },

  _followFields(data, input) {
    const date = (v) => (this._text(v) ? this._text(v) : null);
    const exam = (v) => (v ? this._find(data, "exams", v).examId : null);
    const f = {
      kind: this.FOLLOW_KINDS.includes(input.kind) ? input.kind : "再検査",
      sourceExamId: exam(input.sourceExamId),
      targets: this._text(input.targets),
      instruction: this._text(input.instruction),
      dueDate: date(input.dueDate),
      dueSource: this.DUE_SOURCES.includes(input.dueSource) ? input.dueSource : "",
      reservedDate: date(input.reservedDate),
      status: this.FOLLOW_STATUS.includes(input.status) ? input.status : "未対応",
      linkedExamId: exam(input.linkedExamId),
      note: this._text(input.note),
    };
    // 中身の無い予定は保存しない。期限や予約日は未定でもよい
    if (f.kind === "定期健診") {
      if (![f.dueDate, f.reservedDate, f.sourceExamId, f.targets, f.instruction].some(Boolean)) throw new Error("健診の予定は、予定日・予約日・元になった健診・対象の項目・指示のどれかを入力してください");
    } else if (![f.targets, f.instruction, f.sourceExamId].some(Boolean)) {
      throw new Error("再検査・要受診は、対象の項目・医師や施設の指示・元になった健診のどれかを入力してください");
    }
    if ([f.dueDate, f.reservedDate].some((d) => d !== null && !this.isDate(d))) throw new Error("日付の形が違います");
    if (f.dueDate && !f.dueSource) throw new Error("期限（予定日）を入れるときは、だれが決めた日かを選んでください");
    if (!f.dueDate) f.dueSource = "";
    if (f.status === "予約済" && !f.reservedDate) throw new Error("予約済にするときは、予約日を入力してください");
    if (f.linkedExamId && f.linkedExamId === f.sourceExamId) throw new Error("紐付ける結果には、元の健診とは別の健診を選んでください");
    return f;
  },

  addFollowup(data, input, now) {
    const f = Object.assign({ followupId: this.newId("f") }, this._followFields(data, input), { rev: 1, updatedAt: now.toISOString(), voidedAt: null });
    data.followups.push(f);
    return f;
  },

  updateFollowup(data, followupId, input, now, reason) {
    const f = this._find(data, "followups", followupId);
    const next = this._followFields(data, Object.assign({}, f, input));
    this._history(data, "followup", f, "correct", reason, now);
    Object.assign(f, next);
    this._bump(f, now);
    return f;
  },

  // list は "exams" か "results" か "followups"。取り消しと取り消しの解除。解除した結果は未確認に戻る
  setVoided(data, list, id, on, now, reason) {
    const r = this._find(data, list, id);
    this._history(data, { exams: "exam", results: "result", followups: "followup" }[list], r, on ? "void" : "unvoid", reason, now);
    r.voidedAt = on ? now.toISOString() : null;
    this._bump(r, now);
    if (list === "results") Object.assign(r, { confirmedRev: null, confirmedAt: null });
    if (list === "exams" && !on) {
      for (const x of data.results) if (x.examId === id) this._recheck(data, x, now, "健診の取消を解除");
    }
    return r;
  },

  // ============ 読み取り ============

  isConfirmed(r) {
    return r.confirmedRev !== null && r.confirmedRev === r.rev;
  },

  // 比較・グラフ・件数に使ってよい値（未確認と取り消しは使わない）
  isComparable(data, r) {
    const exam = data.exams.find((e) => e.examId === r.examId);
    return !!exam && !exam.voidedAt && exam.status !== "予定" && !r.voidedAt && r.state === "測定" && this.isConfirmed(r);
  },

  examsSorted(data) {
    return [...data.exams].sort((a, b) => b.date.localeCompare(a.date));
  },
  resultsOf(data, examId) {
    return data.results.filter((r) => r.examId === examId);
  },
  counts(data) {
    const c = { items: data.items.length, exams: data.exams.length, results: data.results.length, history: data.history.length };
    if (Array.isArray(data.followups)) c.followups = data.followups.length;
    return c;
  },
  period(data) {
    const dates = data.exams.map((e) => e.date).sort();
    return dates.length ? [dates[0], dates[dates.length - 1]] : null;
  },
};
