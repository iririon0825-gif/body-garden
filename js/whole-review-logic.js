// Body Garden — 全期間レビューの集計（v36.8）。純粋関数。state を書き換えず、値を保存しない。
// 記録タブと体組成タブで同じものを使う。良し悪し・到達の安定・戻りは判定しない。

const WholeReviewLogic = {
  WINDOW_DAYS: 14, // 「最初の14日」「直近の14日」
  MIN_IN_WINDOW: 3,
  COMPOSITION_KEYS: ["bodyFatMass", "muscleMass", "visceralFat", "bodyFatPct"],
  MODE_LABELS: { reduction: "減量中", maintenancePrep: "維持準備中", maintenance: "維持モード" },

  _window(points) {
    if (!points.length) return null;
    const first = points[0].date;
    const last = points[points.length - 1].date;
    const headEnd = TrendLogic.addDays(first, this.WINDOW_DAYS - 1);
    const tailStart = TrendLogic.addDays(last, -(this.WINDOW_DAYS - 1));
    if (headEnd >= tailStart) return null; // 二つの期間が重なる間は出さない
    const head = points.filter((p) => p.date <= headEnd).map((p) => p.value);
    const tail = points.filter((p) => p.date >= tailStart).map((p) => p.value);
    if (head.length < this.MIN_IN_WINDOW || tail.length < this.MIN_IN_WINDOW) return null;
    return { head: TrendLogic.median(head), headCount: head.length, tail: TrendLogic.median(tail), tailCount: tail.length };
  },

  _localDate(timestamp) {
    const d = new Date(timestamp);
    return Number.isNaN(d.getTime()) ? null : HighlightLogic.ymd(d);
  },

  // 目標・モードの履歴。記録されたものだけ（過去の分は作らない）。古い順
  history(state) {
    const goals = state.goals || {};
    const rows = [];
    for (const h of goals.goalHistory || []) {
      if (!h) continue;
      const d = h.detail || {};
      const goalKey = h.goalKey || null;
      if (h.type === "achieved") {
        const record = (state.dailyRecords || []).find((r) => r && r.date === d.date);
        const targetKg = typeof d.targetWeightKg === "number" ? d.targetWeightKg : null;
        // 後で体重を直して、その日が目標を上回るようになった場合の注記（達成は消さない）
        const above = targetKg != null && record && typeof record.weight === "number" && record.weight > targetKg;
        rows.push({ kind: "achieved", date: d.date || this._localDate(h.timestamp), goalKey, targetKg, weight: typeof d.weight === "number" ? d.weight : null, above: !!above });
      } else if (h.type === "choiceMade") {
        rows.push({ kind: "choice", date: this._localDate(h.timestamp), goalKey, choice: d.choice });
      } else if (d.field === "target") {
        rows.push({ kind: "target", date: d.on, goalKey, from: d.from ? d.from.targetWeightKg : null, to: d.to ? d.to.targetWeightKg : null, added: !d.from, removed: !d.to });
      } else if (d.field === "mode") {
        rows.push({ kind: "mode", date: d.on, from: d.from, to: d.to });
      }
    }
    return rows.filter((r) => r.date).map((r, i) => ({ r, i })).sort((a, b) => (a.r.date < b.r.date ? -1 : a.r.date > b.r.date ? 1 : a.i - b.i)).map((x) => x.r);
  },

  // 記録した最後の変更と、いまの目標が違う（古い版で変えた場合など）
  unrecordedChange(state, goalKey) {
    const goals = state.goals || {};
    const last = (goals.goalHistory || []).filter((h) => h && h.goalKey === goalKey && h.detail && h.detail.field === "target").pop();
    if (!last) return false;
    const to = last.detail.to;
    const now = goals[goalKey];
    if (!to || !now) return !!to !== !!now;
    if (to.type === now.type && to.value === now.value) return false;
    return to.targetWeightKg !== Logic.targetKg(now, state.profile.heightCm);
  },

  // 維持モードを始めた日。記録が無ければ null（推測しない）
  maintenanceSince(state) {
    const goals = state.goals || {};
    if (goals.mode !== "maintenance") return null;
    const rows = this.history(state);
    const switched = rows.filter((r) => r.kind === "mode" && r.to === "maintenance").pop();
    if (switched) return switched.date;
    const chosen = rows.filter((r) => r.kind === "choice" && r.choice === "maintain").pop();
    return chosen ? chosen.date : null;
  },

  summarize(state, today) {
    const profile = state.profile || {};
    const goals = state.goals || {};
    const weights = HighlightLogic.weightPoints(state, "0000-01-01", today);
    const first = weights[0] || null;
    const latest = weights[weights.length - 1] || null;
    const startWeight = typeof profile.startWeight === "number" && profile.startWeight > 0 ? profile.startWeight : null;
    const composition = this.COMPOSITION_KEYS.map((key) => {
      const field = COMPOSITION_FIELDS.find((f) => f.key === key);
      const points = HighlightLogic.compositionPoints(state, key, "0000-01-01", today);
      return {
        key,
        label: field.label,
        unit: field.unit,
        decimals: field.decimals,
        count: points.length,
        first: points[0] || null,
        latest: points[points.length - 1] || null,
        medians: this._window(points),
      };
    });
    const goalRows = ["goal1", "goal2"]
      .filter((key) => goals[key])
      .map((key) => ({ key, targetKg: Logic.targetKg(goals[key], profile.heightCm), achievedAt: goals[key].achievedAt || null, unrecorded: this.unrecordedChange(state, key) }));
    const history = this.history(state);
    let no = 0;
    for (const r of history) if (r.kind === "target" && first && r.date >= first.date) r.no = ++no;
    return {
      today,
      startDate: HighlightLogic.isYmd(profile.startDate) ? profile.startDate : null,
      weight: {
        count: weights.length,
        first,
        latest,
        startWeight,
        changeKg: latest && startWeight != null ? Calc.changeKg(latest.value, startWeight) : null,
        changePct: latest && startWeight != null ? Calc.changePct(latest.value, startWeight) : null,
      },
      composition,
      goals: goalRows,
      mode: goals.mode,
      maintenanceSince: this.maintenanceSince(state),
      history,
      softMode: HighlightLogic.isSoftMode(state, latest ? latest.value : null),
    };
  },
};
