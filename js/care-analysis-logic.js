// Body Garden — ケア履歴と肌の記録を並べる計算（v36.7.5）。読むだけで、保存しない。DOM には触れない。
// 画面は ui-care-analysis.js。
//
// 守ること
//  - 渡される state の肌の記録は、測定元で絞った写し（SkinSources.scoped）。ここでは測定元を混ぜ直さない
//  - 商品の効果や良し悪しは判定しない。実測値・期間・件数だけを返す
//  - 欠測は 0 にしない。同じ日の記録は、その日の平均にしてから数える

const CareAnalysis = {
  WINDOW: 90, // 開始日の前と後の日数（開始当日は除く）
  MIN_DAYS: 3, // 前後それぞれ、値のある測定日がこの日数以上で比べる
  MARK_TYPES: ["start", "change", "pause", "resume", "stop"], // ルーティン（予定）の変更
  ACTUAL_TYPES: ["skip", "used"], // 実際の使用の記録

  // 同じ商品・日・種類の出来事（朝と夜の2件など）は、1つにまとめる
  _grouped(state, types) {
    const map = new Map();
    CareHistory.events(state)
      .filter((e) => types.includes(e.type))
      .sort((a, b) => CareHistory._order(a, b))
      .forEach((e) => {
        const item = CareHistory.itemById(state, e.itemId);
        if (!item) return;
        const date = e.date || null;
        const key = `${date}|${e.itemId}|${e.type}`;
        if (!map.has(key)) map.set(key, { item, type: e.type, date, slots: [] });
        const row = map.get(key);
        if (e.slot && !row.slots.includes(e.slot)) row.slots.push(e.slot);
      });
    return [...map.values()];
  },

  // グラフの目印。from〜to の日付ごとにまとめる（同じ日の変更は1つの目印）
  markers(state, from, to) {
    const inside = (r) => r.date !== null && r.date >= from && r.date <= to;
    const changes = this._grouped(state, this.MARK_TYPES);
    const groups = [];
    changes.filter(inside).forEach((r) => {
      let g = groups[groups.length - 1];
      if (!g || g.date !== r.date) groups.push((g = { date: r.date, changes: [] }));
      g.changes.push(r);
    });
    return {
      groups,
      actual: this._grouped(state, this.ACTUAL_TYPES).filter(inside),
      outside: changes.filter((r) => r.date !== null && !inside(r)).length,
      unknown: changes.filter((r) => r.date === null),
    };
  },

  // 比べられる起点（開始の記録）。新しい順で、開始日不明は最後
  starts(state) {
    return this._grouped(state, ["start"]).sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  },

  // その期間の値。測定日ごとに平均してから、日の平均を平均する
  period(state, key, from, to, now = new Date()) {
    const days = new Map();
    let records = 0;
    SkinGraphLogic.records(state, now).forEach((e) => {
      if (e.date < from || e.date > to) return;
      const v = SkinGraphLogic.metric(e, key);
      if (v === null) return;
      records++;
      if (!days.has(e.date)) days.set(e.date, []);
      days.get(e.date).push(v);
    });
    const avg = SkinGraphLogic.mean([...days.values()].map((v) => SkinGraphLogic.mean(v).avg)).avg;
    return { from, to, days: days.size, records, avg };
  },

  // 開始日の前後の参考比較。keys は見る指標
  // status: "unknownStart"（開始日不明）／"future"（開始前）／"ok"
  compare(state, start, keys, now = new Date()) {
    if (!start || !start.date) return { status: "unknownStart" };
    const today = RecordLogic.ymd(now);
    const date = start.date;
    if (date > today) return { status: "future" };
    const before = [CycleLogic._addDays(date, -this.WINDOW), CycleLogic._addDays(date, -1)];
    const after = [CycleLogic._addDays(date, 1), CycleLogic._addDays(date, this.WINDOW)];
    const rows = keys.map((key) => {
      const b = this.period(state, key, before[0], before[1], now);
      const a = this.period(state, key, after[0], after[1], now);
      const ready = b.days >= this.MIN_DAYS && a.days >= this.MIN_DAYS;
      return { key, before: b, after: a, ready, diff: ready ? SkinGraphLogic.round1(SkinGraphLogic.round1(a.avg) - SkinGraphLogic.round1(b.avg)) : null };
    });
    // 期間内のほかの変更（同じ商品の変更・中断も含む。起点の開始そのものは除く）
    const others = this._grouped(state, this.MARK_TYPES).filter(
      (r) => r.date !== null && r.date >= before[0] && r.date <= after[1] && !(r.item.id === start.item.id && r.date === date && r.type === "start")
    );
    // 開始日が分からない商品の変更は、期間に入るか分からないので別に数える
    const actual = this._grouped(state, this.ACTUAL_TYPES).filter((r) => r.item.id === start.item.id && r.date >= after[0] && r.date <= after[1]);
    return {
      status: "ok",
      date,
      before,
      after,
      afterRunning: today < after[1],
      rows,
      others,
      skipped: actual.filter((r) => r.type === "skip").length,
      extra: actual.filter((r) => r.type === "used").length,
    };
  },

  // 次に見るグラフの案内。観察指標を登録した、表示中の商品だけ。指標は推測しない
  coach(state, now = new Date()) {
    const today = RecordLogic.ymd(now);
    const from = CycleLogic._addDays(today, -(this.WINDOW - 1));
    const list = SkinGraphLogic.records(state, now);
    return CareHistory.activeItems(state)
      .map((item) => {
        const known = SKIN_FIELDS.map((f) => f.key);
        const keys = (Array.isArray(item.watchKeys) ? item.watchKeys : []).filter((k) => known.includes(k));
        const metrics = keys.map((key) => {
          const recent = this.period(state, key, from, today, now);
          const have = list.filter((e) => SkinGraphLogic.metric(e, key) !== null);
          const last = have[have.length - 1] || null;
          return { key, recent, latest: last ? { date: last.date, value: SkinGraphLogic.metric(last, key) } : null };
        });
        const start = this.starts(state).find((s) => s.item.id === item.id && s.date && s.date <= today) || null;
        return { item, metrics, start, from, to: today };
      })
      .filter((x) => x.metrics.length);
  },
};
