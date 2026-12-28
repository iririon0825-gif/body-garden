// Body Garden — 肌の「ケア」（プラセンタ前後の肌）の計算（v36.6.2）。計算だけ。DOM・保存には触れない。
// 設計：body-garden-docs/v36.6-phase2-design.md §6
//
// 守ること
//  - 記録は読むだけ。結果は新しいオブジェクトで返す。欠測は 0 にしない
//  - 投与は日で数える（同じ日の複数の記録は1日）。未来の日付の投与・肌の記録は使わない
//  - 投与した日と同じ日の肌の記録は、打つ前か後かが分からないので、前後の比較に使わない（どの投与の日でも同じ）
//  - 前後の平均は、記録を並べた参考の値。原因や効果は扱わない

const CareLogic = {
  WINDOW: 14, // 前・後とも 1〜14日
  OVERLAP_DAYS: 28, // 投与の間隔がこれ以下なら、前後14日の範囲（両端を含む）が重なる
  PHASE_MIN: 3, // 投与した日のフェーズ別は、これ未満なら差を出さない

  // 投与からの日数の区分。same は投与した日（前後不明）
  BINS: [
    { id: "same", label: "同日・前後不明", from: 0, to: 0 },
    { id: "1-3", label: "1〜3日", from: 1, to: 3 },
    { id: "4-7", label: "4〜7日", from: 4, to: 7 },
    { id: "8-14", label: "8〜14日", from: 8, to: 14 },
    { id: "15-", label: "15日以上", from: 15, to: Infinity },
  ],

  _diff(from, to) {
    return CycleLogic._diffDays(from, to);
  },

  // 投与した日（古い順、重ねない、未来日と日付でない値を除く）
  injectionDays(state, now = new Date()) {
    const today = RecordLogic.ymd(now);
    const days = PlacentaLogic.entries(state)
      .map((e) => e.date)
      .filter((d) => RecordLogic.isRealDate(d) && d <= today);
    return [...new Set(days)].sort();
  },

  _avg(values) {
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  },

  // 項目ごとの前後の平均と差。前と後の両方に値がある組だけ。差は丸める前に計算する
  itemStat(pairs, key) {
    const both = pairs.filter((p) => SkinGraphLogic.isNum(p.before[key]) && SkinGraphLogic.isNum(p.after[key]));
    const before = this._avg(both.map((p) => p.before[key]));
    const after = this._avg(both.map((p) => p.after[key]));
    return { n: both.length, before, after, diff: both.length ? after - before : null };
  },

  // 投与した日ごとの組と、組にならなかった理由
  pairs(state, now = new Date()) {
    const today = RecordLogic.ymd(now);
    const days = this.injectionDays(state, now);
    const dosed = new Set(days);
    // 日付順（同じ日は id 順）。投与した日の記録は使わない
    const skin = SkinGraphLogic.records(state, now).filter((e) => !dosed.has(e.date));
    const pairs = [];
    const missing = { noBefore: 0, noAfter: 0, tooSoon: 0, noTotal: 0 };
    days.forEach((day) => {
      const befores = skin.filter((e) => {
        const n = this._diff(e.date, day);
        return n >= 1 && n <= this.WINDOW;
      });
      const afters = skin.filter((e) => {
        const n = this._diff(day, e.date);
        return n >= 1 && n <= this.WINDOW;
      });
      // 前はいちばん近い日（同じ日が複数なら id が最後）。後は最初の日（同じ日が複数なら id が最初）
      const before = befores[befores.length - 1];
      const after = afters[0];
      if (!before) missing.noBefore++;
      else if (!after) missing[this._diff(day, today) < this.WINDOW ? "tooSoon" : "noAfter"]++;
      else pairs.push({ day, before, after });
    });
    return { days, pairs, missing };
  },

  // 画面に出す集計。件数は、肌スコアが前後の両方にある組で数える
  summary(state, now = new Date()) {
    const { days, pairs, missing } = this.pairs(state, now);
    const scored = pairs.filter((p) => SkinGraphLogic.isNum(p.before.total) && SkinGraphLogic.isNum(p.after.total));
    missing.noTotal = pairs.length - scored.length;

    const uses = new Map(); // 記録 → 前・後に使った回数
    const use = (entry, side) => {
      if (!uses.has(entry.id)) uses.set(entry.id, { entry, before: 0, after: 0 });
      uses.get(entry.id)[side]++;
    };
    scored.forEach((p) => {
      use(p.before, "before");
      use(p.after, "after");
    });
    const used = [...uses.values()].sort((a, b) => RecordLogic.compare(a.entry, b.entry));

    const isOverlap = (p) => days.some((q) => q !== p.day && Math.abs(this._diff(p.day, q)) <= this.OVERLAP_DAYS);
    const overlap = scored.filter(isOverlap).length;
    // 別の投与を挟む組：前の記録から後の記録までの間の別の投与。前の記録が、別の投与の後14日以内の場合も数える
    const hasBetween = (p) =>
      days.some((q) => {
        if (q === p.day) return false;
        if (q > p.before.date && q < p.after.date) return true;
        const n = this._diff(q, p.before.date);
        return n >= 1 && n <= this.WINDOW;
      });
    // 別の投与を挟まない組（前後を比べられる組）。肌スコアが無い組も、項目別では数える
    const cleanScored = scored.filter((p) => !hasBetween(p));
    const cleanPairs = pairs.filter((p) => !hasBetween(p));
    const between = scored.length - cleanScored.length;

    const phaseOf = (p) => SkinLogic.auto(state, p.day, now).phase;
    const phasesOf = (all) =>
      [...SkinGraphLogic.PHASES, "unknown"]
        .map((phase) => {
          const list = all.filter((p) => phaseOf(p) === phase);
          const stat = this.itemStat(list, "total");
          return { phase, n: list.length, diff: list.length >= this.PHASE_MIN ? stat.diff : null };
        })
        .filter((x) => x.n);
    const itemsOf = (list) => SKIN_FIELDS.map((f) => ({ key: f.key, label: f.label, ...this.itemStat(list, f.key) }));

    return {
      dayCount: days.length,
      pairCount: scored.length,
      missing,
      total: this.itemStat(scored, "total"),
      items: itemsOf(pairs),
      clean: { pairCount: cleanScored.length, total: this.itemStat(cleanScored, "total"), items: itemsOf(cleanPairs), phases: phasesOf(cleanScored), days: cleanScored.map((p) => p.day), overlap: cleanScored.filter(isOverlap).length },
      rows: scored.map((p) => ({ day: p.day, before: p.before.date, after: p.after.date, between: hasBetween(p) })),
      used,
      usedCount: used.length,
      reusedCount: used.filter((u) => u.before + u.after >= 2).length,
      maxUse: used.reduce((m, u) => Math.max(m, u.before + u.after), 0),
      bothSidesCount: used.filter((u) => u.before && u.after).length,
      overlap,
      between,
      phases: phasesOf(scored),
    };
  },

  // 投与からの日数別の肌スコア。肌の記録を直近の投与からの日数で1回ずつ数える（使い回しなし）
  daysSince(state, now = new Date()) {
    const days = this.injectionDays(state, now);
    const bins = this.BINS.map((b) => ({ ...b, values: [] }));
    let beforeFirst = 0;
    let noValue = 0;
    SkinGraphLogic.records(state, now).forEach((e) => {
      let last = null;
      for (const d of days) {
        if (d > e.date) break;
        last = d;
      }
      if (!last) return void beforeFirst++;
      if (!SkinGraphLogic.isNum(e.total)) return void noValue++;
      const n = this._diff(last, e.date);
      bins.find((b) => n >= b.from && n <= b.to).values.push(e.total);
    });
    return { bins: bins.map((b) => ({ id: b.id, label: b.label, n: b.values.length, avg: this._avg(b.values) })), beforeFirst, noValue, dayCount: days.length };
  },
};
