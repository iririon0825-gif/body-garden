// Body Garden — 排便の記録（bowelEntries）。DOM には触れない。
//
// 方針（v36.0 の D2〜D4）
//  - 1日に複数件。種類は「あり(normal)・硬便(hard)・下痢(diarrhea)」、残便感は出来事ごと（未入力は null）
//  - 体調の「下痢」「便秘」（conditionEntries）とは独立。読まないし、合算しない
//  - 編集は、知らない項目を残したまま、変えた項目だけを検証して上書きする

const BowelLogic = {
  KEY: "bowelEntries",

  _checkKind(kind) {
    return BOWEL_KINDS.includes(kind) ? null : RecordLogic.fail("KIND_REQUIRED", "「あり／硬便／下痢」のどれかを選んでください。");
  },
  _checkResidual(residual) {
    return residual === null || typeof residual === "boolean" ? null : RecordLogic.fail("INVALID_RESIDUAL", "残便感の指定が正しくありません。");
  },

  entriesForDate(state, date) {
    return RecordLogic.list(state, this.KEY).filter((e) => e.date === date).sort((a, b) => RecordLogic.compare(a, b));
  },

  // "present"（あり）| "none"（排便なしの宣言）| "unrecorded"（未入力）。実績を宣言より優先する
  status(state, date) {
    if (this.entriesForDate(state, date).length) return "present";
    return DayMarkLogic.find(state, date, "noBowel") ? "none" : "unrecorded";
  },

  // 前回の排便（今日以前で最も新しい記録の日）からの日数。当日は 0。記録が無ければ null（宣言は数えない）
  sinceLast(state, now = new Date()) {
    const today = RecordLogic.ymd(now);
    const dates = RecordLogic.list(state, this.KEY).map((e) => e.date).filter((d) => RecordLogic.isRealDate(d) && d <= today).sort();
    if (!dates.length) return null;
    const date = dates[dates.length - 1];
    const utc = (s) => {
      const [y, m, d] = s.split("-").map(Number);
      return Date.UTC(y, m - 1, d);
    };
    return { date, days: Math.round((utc(today) - utc(date)) / 86400000) };
  },

  add(state, input, now = new Date()) {
    return RecordLogic.commit(state, () => {
      const i = input || {};
      const time = RecordLogic.normalizeTime(i.time);
      const memo = RecordLogic.normalizeMemo(i.memo);
      const residual = i.residual === undefined ? null : i.residual;
      const error = RecordLogic.checkDate(i.date, now) || RecordLogic.checkTime(time) || this._checkKind(i.kind) || this._checkResidual(residual) || RecordLogic.checkMemo(memo);
      if (error) return error;
      const list = Array.isArray(state[this.KEY]) ? state[this.KEY] : [];
      const entry = { id: nextSequentialId(list), date: i.date, time, kind: i.kind, residual, memo, createdAt: now.toISOString(), updatedAt: now.toISOString() };
      state[this.KEY] = [...list, entry];
      return { ok: true, entry };
    });
  },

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
        take("kind", p.kind, (v) => this._checkKind(v)) ||
        take("residual", p.residual === undefined ? null : p.residual, (v) => this._checkResidual(v)) ||
        take("memo", RecordLogic.normalizeMemo(p.memo), (v) => RecordLogic.checkMemo(v));
      if (error) return error;
      if (!Object.keys(changes).length) return { ok: true, entry: cur, unchanged: true };
      const entry = { ...cur, ...changes, updatedAt: now.toISOString() };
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
};
