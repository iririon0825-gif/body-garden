// Body Garden — プロテイン・オイコスの補給習慣の集計（純粋関数。DOM・localStorage には触れない。値は保存しない）
//
// 日の状態は3つ（DayMarkLogic.supplementStatus）：補給の記録あり／「補給なし」の記録あり／記録なし。
//  - 記録なしは未摂取とみなさず、分母に入れない。
//  - 「記録上の補給率」＝その品目の記録がある日 ÷（補給の記録がある日＋「補給なし」の日）。分母は品目で共通。
//    片方の品目だけを記録した日について、もう片方を「摂らなかった」とは扱わない（記録がない、というだけ）。
//  - 補給はホエイと食品。食事（meal）は数えない。
//  - このファイルのトップレベルには ProteinHabitLogic だけを置く。

const ProteinHabitLogic = {
  MIN_DAYS_FOR_RATE: 3, // 分母がこれ未満なら率を出さない
  OIKOS_ID: "food-oikos",

  _isSupplement(e) {
    return !!e && (e.sourceType === "whey" || e.sourceType === "food");
  },

  // 最初の補給の記録または「補給なし」の日。どちらも無ければ null
  firstDate(state) {
    let first = null;
    const add = (d) => {
      if (CycleLogic.isRealDate(d) && (first === null || d < first)) first = d; // 形の崩れた日付は使わない
    };
    for (const e of (state && state.proteinEntries) || []) if (this._isSupplement(e)) add(e.date);
    for (const m of (state && state.dayMarks) || []) if (m && m.type === "noProteinSupplement") add(m.date);
    return first;
  },

  // from〜to（"YYYY-MM-DD"）。from が null なら全期間。今日より先の日は数えない
  periodSummary(state, from, to, today) {
    const first = this.firstDate(state);
    const end = to && to < today ? to : today;
    const start = first === null ? null : !from || from < first ? first : from;
    const items = { whey: { days: 0, count: 0, rate: null }, oikos: { days: 0, count: 0, rate: null } };
    const out = { startDate: start, endDate: end, knownDays: 0, recordedDays: 0, noneDays: 0, unrecordedDays: 0, todayUnrecorded: false, items, other: { days: 0, count: 0 } };
    if (start === null || start > end) return out;

    const byDate = new Map();
    for (const e of (state && state.proteinEntries) || []) {
      if (!this._isSupplement(e) || e.date < start || e.date > end) continue;
      if (!byDate.has(e.date)) byDate.set(e.date, []);
      byDate.get(e.date).push(e);
    }

    for (let d = start; d <= end; d = TrendLogic.addDays(d, 1)) {
      const status = DayMarkLogic.supplementStatus(state, d);
      if (status === "recorded") {
        out.recordedDays += 1;
        const seen = new Set();
        for (const e of byDate.get(d) || []) {
          const key = e.sourceType === "whey" ? "whey" : e.sourceId === this.OIKOS_ID || e.foodId === this.OIKOS_ID ? "oikos" : "other";
          const item = key === "other" ? out.other : items[key];
          item.count += 1;
          if (!seen.has(key)) item.days += 1;
          seen.add(key);
        }
      } else if (status === "none") {
        out.noneDays += 1;
      } else if (d === today) {
        out.todayUnrecorded = true; // 1日が終わっていないので、記録なしの日数に入れない
      } else {
        out.unrecordedDays += 1;
      }
    }

    out.knownDays = out.recordedDays + out.noneDays;
    if (out.knownDays >= this.MIN_DAYS_FOR_RATE) {
      for (const item of [items.whey, items.oikos]) item.rate = (item.days / out.knownDays) * 100;
    }
    return out;
  },
};
