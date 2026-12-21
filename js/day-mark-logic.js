// Body Garden — 「排便なし」「補給なし」の宣言（dayMarks）と、その日の状態。DOM には触れない。
//
// 方針（v36.0 の D1・D2・D5）
//  - 宣言は記録とは別に持つ。実績がある日は宣言を残したまま無効にし、実績をすべて取り消せば再び有効になる
//    （状態は保存せず毎回計算するので、記録の追加・削除の側は宣言に触れない）
//  - 宣言できるのは当日だけ（押した時点の日付）。過去の日は推測で埋めない
//  - 実績がある日は、宣言を付ける・取り消す操作をしない
//  - 補給の実績はホエイと食品。食事（meal）は数えない

const DayMarkLogic = {
  hasActual(state, date, type) {
    if (type === "noBowel") return RecordLogic.list(state, "bowelEntries").some((e) => e.date === date);
    if (type === "noProteinSupplement") return RecordLogic.list(state, "proteinEntries").some((e) => e.date === date && (e.sourceType === "whey" || e.sourceType === "food"));
    return false;
  },

  find(state, date, type) {
    return RecordLogic.list(state, "dayMarks").find((m) => m.date === date && m.type === type) || null;
  },

  // 宣言があり、実績が無い
  isEffective(state, mark) {
    return !!mark && !this.hasActual(state, mark.date, mark.type);
  },

  // 補給の状態: "recorded"（記録あり）| "none"（未摂取の宣言）| "unrecorded"（未記録）
  supplementStatus(state, date) {
    if (this.hasActual(state, date, "noProteinSupplement")) return "recorded";
    return this.find(state, date, "noProteinSupplement") ? "none" : "unrecorded";
  },

  _hasRecord() {
    return RecordLogic.fail("HAS_RECORD", "この日は記録があるため、「なし」の操作はできません。");
  },

  declare(state, type, now = new Date()) {
    return RecordLogic.commit(state, () => {
      if (!DAY_MARK_TYPES.includes(type)) return RecordLogic.fail("INVALID_TYPE", "この種類の宣言はできません。");
      const date = RecordLogic.ymd(now);
      if (this.hasActual(state, date, type)) return this._hasRecord();
      const existing = this.find(state, date, type);
      if (existing) return { ok: true, mark: existing, unchanged: true }; // 二度押しで増やさない
      const marks = Array.isArray(state.dayMarks) ? state.dayMarks : [];
      const mark = { id: nextSequentialId(marks), date, type, createdAt: now.toISOString() };
      state.dayMarks = [...marks, mark];
      return { ok: true, mark };
    });
  },

  // source は宣言の id と createdAt
  withdraw(state, source) {
    return RecordLogic.commit(state, () => {
      const found = RecordLogic.find(state, "dayMarks", { ...source, updatedAt: null });
      if (!found.ok) return found;
      const mark = found.entry;
      if (this.hasActual(state, mark.date, mark.type)) return this._hasRecord();
      state.dayMarks = state.dayMarks.filter((m) => m !== mark);
      return { ok: true, mark };
    });
  },
};
