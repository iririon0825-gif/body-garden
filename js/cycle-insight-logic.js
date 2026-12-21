// Body Garden — 周期ごとの体重の振り返り（純粋関数。DOM・localStorage には触れない。値は保存しない）
//
// 「これまでの周期の同じ時期に、体重は前後の流れと比べてどうだったか」を、記録した値だけから計算する。
//  - 前後の流れ＝前後14日の体重に当てはめた線の、その日の値。減量などの長い流れを差し引くために使う。
//  - 使うのは、記録した月経の開始日から分かる「完了した周期」だけ（推定フェーズは使わない）。
//  - 今日の体重は評価しない。先の変化も言わない。医療的な判断はしない。
//  - 正しく言えないときは言わない。記録が足りない周期は比べず、周期の結果や2つの見方がそろわなければ向きを出さない。
//    「上下なし」も言わない（実際の上がり下がりを見落とすことがあるため、向きを出せないときと同じ扱いにする）。
//  - 表示のたびに計算するので、記録の追加・修正・削除はそのまま反映される。
//  - 使うもの：CycleLogic（読むだけ）・TrendLogic。このファイルのトップレベルには CycleInsightLogic だけを置く。

const CycleInsightLogic = {
  MIN_CYCLES: 3, // 比べられる完了周期の最少
  MAX_CYCLES: 6, // 新しい順にここまで使う
  CYCLE_MIN: 20, // 周期日数がこの範囲の外のものは比べない（記録の抜けがあると同じ Day の比較にならない）
  CYCLE_MAX: 45,
  WINDOW_HALF: 2, // 今日の周期 Day の前後
  MIN_DAYS_IN_WINDOW: 3, // 1周期の窓の中で、差が出せる体重がこの件数以上
  AROUND_DAYS: 14, // 比較期間＝窓とその前後この日数
  MIN_COVERAGE: 0.8, // 比較期間のうち体重がある日の割合がこれ以上
  MAX_GAP_DAYS: 3, // 比較期間の中で体重が続けて無い日数の上限
  DIRECTION_KG: 0.4, // すべての周期の差がこれ以上で同じ向きのときだけ「高め」「低め」
  CONFIRM_KG: 0.3, // 2つ目の見方（前後14日の中央値との差）でも、これ以上で同じ向き

  eligibleCycles(state) {
    return CycleLogic.completedCycles(state)
      .filter((c) => c && CycleLogic.isRealDate(c.entry.startDate) && c.lengthDays >= this.CYCLE_MIN && c.lengthDays <= this.CYCLE_MAX)
      .slice(-this.MAX_CYCLES)
      .reverse();
  },

  // 比較期間の記録が足りているか
  _isCovered(weights, from, to) {
    let total = 0;
    let found = 0;
    let gap = 0;
    let longest = 0;
    for (let d = from; d <= to; d = TrendLogic.addDays(d, 1)) {
      total += 1;
      if (weights.has(d)) {
        found += 1;
        gap = 0;
      } else {
        gap += 1;
        longest = Math.max(longest, gap);
      }
    }
    return found / total >= this.MIN_COVERAGE && longest <= this.MAX_GAP_DAYS;
  },

  // 1周期の窓の中の実測（体重と、前後の流れとの差）。比較期間の記録が足りない周期は null
  _cycleWindow(weights, cycle, fromDay, toDay) {
    const lastDay = Math.min(toDay, cycle.lengthDays);
    const start = cycle.entry.startDate;
    const around = this.AROUND_DAYS;
    if (!this._isCovered(weights, TrendLogic.addDays(start, fromDay - 1 - around), TrendLogic.addDays(start, lastDay - 1 + around))) return null;
    const points = [];
    for (let day = fromDay; day <= lastDay; day++) {
      const date = TrendLogic.addDays(start, day - 1);
      if (!weights.has(date)) continue;
      const flow = TrendLogic.surroundingFlow(weights, date);
      if (flow == null) continue;
      const middle = TrendLogic.median(TrendLogic.valuesBetween(weights, TrendLogic.addDays(date, -around), TrendLogic.addDays(date, around)));
      points.push({ date, weight: weights.get(date), diff: weights.get(date) - flow, confirm: weights.get(date) - middle });
    }
    if (points.length < this.MIN_DAYS_IN_WINDOW) return null;
    return {
      startDate: start,
      from: points[0].date,
      to: points[points.length - 1].date,
      records: points.length,
      avgWeight: TrendLogic.mean(points.map((p) => p.weight)),
      diffKg: TrendLogic.mean(points.map((p) => p.diff)),
      confirmKg: TrendLogic.mean(points.map((p) => p.confirm)),
      minWeight: Math.min(...points.map((p) => p.weight)),
      maxWeight: Math.max(...points.map((p) => p.weight)),
    };
  },

  // 戻り値: null（月経の記録が無い・周期 Day が出せない）または
  //   { kind, day, fromDay, toDay, eligible, used: [周期ごとの値], diffKg, minKg, maxKg }
  //   kind: "fewCycles"（比べられる完了周期が3未満）| "noWindow"（この Day まである周期が3未満）
  //       | "fewWeights"（比較に使える記録がある周期が3未満）| "higher" | "lower" | "unclear"（条件がそろわず言えない）
  weightComment(state, now = new Date()) {
    const summary = CycleLogic.homeSummary(state, now);
    if (summary.status === "none" || summary.day == null) return null;
    const day = summary.day;
    const fromDay = Math.max(1, day - this.WINDOW_HALF);
    const toDay = day + this.WINDOW_HALF;
    const cycles = this.eligibleCycles(state);
    const out = { kind: "fewCycles", day, fromDay, toDay, eligible: cycles.length, used: [], diffKg: null, minKg: null, maxKg: null };
    if (cycles.length < this.MIN_CYCLES) return out;

    const reaching = cycles.filter((c) => c.lengthDays >= day);
    if (reaching.length < this.MIN_CYCLES) return { ...out, kind: "noWindow" };

    const weights = TrendLogic.weightMap(state);
    out.used = reaching.map((c) => this._cycleWindow(weights, c, fromDay, toDay)).filter(Boolean);
    if (out.used.length < this.MIN_CYCLES) return { ...out, kind: "fewWeights" };

    const diffs = out.used.map((u) => u.diffKg);
    out.diffKg = TrendLogic.median(diffs);
    out.minKg = Math.min(...diffs);
    out.maxKg = Math.max(...diffs);
    // 0.1kg 刻みの体重で「ちょうど」の値が 0.2999… にならないよう、丸めてから比べる
    const r = (v) => Math.round(v * 1000) / 1000;
    // 開始の曜日がすべて同じだと、同じ Day がいつも同じ曜日になり、週のリズム（週末や注射の間隔）と区別できない
    const weekdays = new Set(out.used.map((u) => ((CycleLogic._diffDays("2001-01-01", u.startDate) % 7) + 7) % 7));
    const all = (test) => weekdays.size > 1 && out.used.every(test);
    if (all((u) => r(u.diffKg) >= this.DIRECTION_KG && r(u.confirmKg) >= this.CONFIRM_KG)) out.kind = "higher";
    else if (all((u) => r(u.diffKg) <= -this.DIRECTION_KG && r(u.confirmKg) <= -this.CONFIRM_KG)) out.kind = "lower";
    else out.kind = "unclear";
    return out;
  },
};
