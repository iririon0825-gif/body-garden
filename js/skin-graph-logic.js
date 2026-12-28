// Body Garden — 肌のグラフ・周期の集計（v36.6）。計算だけ。DOM・保存には触れない。
// 設計：body-garden-docs/v36.6-design.md §3〜§7
//
// 守ること
//  - 記録（skinEntries）は保存データそのもの。ここでは読むだけで、書き足さない。結果は新しいオブジェクトで返す
//  - 欠測は 0 にしない。n は「その項目に値がある記録の数」
//  - 周期Day・フェーズは SkinLogic.resolve()（手で直した値を優先、未来日は除外）の値だけを使う
//  - 周期の長さの推定は CycleLogic（直近3回の中央値）をそのまま使う

const SKIN_GRAPH_GAP_DAYS = 30; // これより空いたら線を切る（31日以上）

const SkinGraphLogic = {
  // 画面の分類（表示だけ。平均の計算には使わない）
  GROUPS: [
    ["色・ツヤ", ["shimi", "kusumi", "suibun"]],
    ["質感", ["kime", "keana", "shiwa"]],
    ["ハリ・弾力", ["danryoku", "hariUe", "hariShita"]],
  ],
  // 平均の定義（旧ツールと同じ。シミはどれにも入らない）
  COMPOSITES: {
    structure: ["shiwa", "kime", "danryoku", "keana"],
    surface: ["suibun", "kusumi"],
    hari: ["hariShita", "hariUe"],
  },
  METRICS: [
    ["total", "肌スコア"],
    ["structure", "構造"],
    ["surface", "表面"],
    ["hari", "ハリ"],
  ],
  // 4指標とは別の一覧（フェーズ別・重ね合わせで切り替える。v36.6.1）
  DETAIL: [
    ["shiwa", "シワ"],
    ["kime", "キメ"],
  ],
  // くわしい比較（v36.6.1）。kind が delta の項目は、前回との差で描く
  ANALYSES: [
    { id: "scatter", label: "水分×肌スコア" },
    { id: "part", label: "部位差", keys: ["hariUe", "hariShita"], kind: "value" },
    { id: "attack", label: "攻めと守り", keys: ["suibun", "total"], kind: "value" },
    { id: "progress", label: "進捗×変化", keys: ["total", "kime"], kind: "delta" },
    { id: "time", label: "時間×変化", keys: ["total", "suibun", "kime"], kind: "delta" },
    { id: "structure", label: "構造改善", keys: ["shiwa", "kime"], kind: "value" }, // 前回差にも切り替えられる
  ],
  PHASES: ["menstrual", "follicular", "ovulation", "luteal-early", "luteal-late"],
  PRESETS: [
    ["main", "総合・水分・キメ", ["total", "suibun", "kime"]],
    ["tex", "シミ・シワ・キメ", ["shimi", "shiwa", "kime"]],
    ["firm", "上顔・下顔ハリ", ["hariUe", "hariShita"]],
  ],
  RANGES: [
    ["3", "3か月"],
    ["6", "6か月"],
    ["12", "1年"],
    ["all", "全期間"],
  ],
  OVERLAY_COUNTS: [
    ["3", "直近3回"],
    ["6", "直近6回"],
    ["all", "すべて"],
  ],
  BIN_DAYS: 4,
  FEW: 2, // n がこれ以下なら「件数が少ない」

  // ============ 数の扱い ============

  isNum(v) {
    return typeof v === "number" && Number.isFinite(v);
  },
  round1(v) {
    const r = Math.round((v + Number.EPSILON) * 10) / 10;
    return r === 0 ? 0 : r; // -0 を出さない
  },
  signed(diff) {
    const d = this.round1(diff);
    if (d === 0) return "±0";
    return d > 0 ? `+${d}` : `−${Math.abs(d)}`;
  },
  mean(values) {
    const v = values.filter((x) => this.isNum(x));
    return { n: v.length, avg: v.length ? v.reduce((a, b) => a + b, 0) / v.length : null };
  },
  // 構造・表面・ハリは、値のある項目だけで平均し、記録ごとに小数1桁に丸める（旧と同じ）。全部が空なら null
  metric(entry, key) {
    const items = this.COMPOSITES[key];
    if (!items) return this.isNum(entry[key]) ? entry[key] : null;
    const m = this.mean(items.map((k) => entry[k]));
    return m.n ? this.round1(m.avg) : null;
  },

  // ============ 対象と前回差 ============

  // 分析の対象：未来の日付を除く。並びは日付、同じ日は id の順
  records(state, now = new Date()) {
    return SkinLogic.entries(state).filter((e) => !SkinLogic.isFuture(e.date, now));
  },
  latestPair(state, now = new Date()) {
    const list = this.records(state, now);
    return { last: list[list.length - 1] || null, prev: list[list.length - 2] || null, count: list.length };
  },
  // 両方に値があるときだけ差を返す
  diff(last, prev, key) {
    if (!last || !prev) return null;
    const a = this.metric(last, key);
    const b = this.metric(prev, key);
    return a === null || b === null ? null : this.round1(a - b);
  },

  // 全記録（未来日を除く）を日付順に並べた、直前の1件との差。絞り込みより前に計算する。
  // 最初の記録と、どちらかに値が無い項目は null（さらに前の記録へはさかのぼらない）
  changes(state, keys, now = new Date()) {
    const list = this.records(state, now);
    return list.map((e, i) => {
      const prev = i ? list[i - 1] : null;
      const row = { id: e.id, date: e.date, prevDate: prev ? prev.date : null, days: prev ? CycleLogic._diffDays(prev.date, e.date) : null };
      keys.forEach((k) => (row[k] = this.diff(e, prev, k)));
      return row;
    });
  },

  // ============ 期間と絞り込み ============

  // months か月前の同じ日付。その月に無ければ月末
  monthsBefore(today, months) {
    const [y, m, d] = today.split("-").map(Number);
    const total = y * 12 + (m - 1) - months;
    const yy = Math.floor(total / 12);
    const mm = total - yy * 12;
    const last = new Date(yy, mm + 1, 0).getDate();
    const p = (n) => String(n).padStart(2, "0");
    return `${yy}-${p(mm + 1)}-${p(Math.min(d, last))}`;
  },
  inRange(list, range, now = new Date()) {
    if (range === "all") return list;
    const from = this.monthsBefore(RecordLogic.ymd(now), Number(range));
    return list.filter((e) => e.date >= from);
  },
  // 期間で絞ってから、フェーズと季節で絞る。件数は期間内で数える
  filtered(state, now, { range = "6", phase = "", season = "" } = {}) {
    const all = this.records(state, now);
    const base = this.inRange(all, range, now);
    const rows = base.map((e) => {
      const r = SkinLogic.resolve(state, e, now);
      return { e, phase: r.phase, season: r.season };
    });
    const phaseCounts = {};
    const seasonCounts = {};
    rows.forEach((r) => {
      phaseCounts[r.phase] = (phaseCounts[r.phase] || 0) + 1;
      seasonCounts[r.season] = (seasonCounts[r.season] || 0) + 1;
    });
    const list = rows.filter((r) => (!phase || r.phase === phase) && (!season || r.season === season)).map((r) => r.e);
    return { list, inRange: base.length, total: all.length, phaseCounts, seasonCounts, filtering: !!(phase || season), firstDate: all.length ? all[0].date : null };
  },

  // 折れ線の点。x は最初の記録からの日数。y が null の点は線の切れ目
  series(list, key, firstDate) {
    const out = [];
    let prev = null;
    list.forEach((e) => {
      const x = CycleLogic._diffDays(firstDate, e.date);
      const y = this.metric(e, key);
      if (prev !== null && x - prev > SKIN_GRAPH_GAP_DAYS) out.push({ x: prev + (x - prev) / 2, y: null, date: null });
      out.push({ x, y, date: e.date });
      prev = x;
    });
    return out;
  },

  // 記録した月経の期間（開始日〜終了日。終了日が無い回は開始日〜今日。次の開始があればその前日まで）
  periodRanges(state, now = new Date()) {
    const today = RecordLogic.ymd(now);
    const list = CycleLogic.sorted(state).filter((e) => e && CycleLogic.isRealDate(e.startDate) && e.startDate <= today);
    return list.map((e, i) => {
      const next = list[i + 1];
      let to = e.endDate && CycleLogic.isRealDate(e.endDate) ? e.endDate : today;
      if (next && to >= next.startDate) to = CycleLogic._addDays(next.startDate, -1);
      return { from: e.startDate, to: to < e.startDate ? e.startDate : to };
    });
  },

  // 季節別（全記録。すべての年を合わせる）
  seasonSummary(state, now = new Date()) {
    const all = this.records(state, now);
    return ["spring", "summer", "autumn", "winter"].map((season) => {
      const list = all.filter((e) => SkinLogic.season(e.date) === season);
      return {
        season,
        count: list.length,
        total: this.mean(list.map((e) => this.metric(e, "total"))),
        structure: this.mean(list.map((e) => this.metric(e, "structure"))),
        surface: this.mean(list.map((e) => this.metric(e, "surface"))),
      };
    });
  },

  // ============ フェーズ別 ============

  phaseSummary(state, now = new Date()) {
    const all = this.records(state, now);
    const rows = all.map((e) => ({ e, r: SkinLogic.resolve(state, e, now) }));
    const stats = (list) => {
      const o = {};
      this.METRICS.concat(this.DETAIL).forEach(([k]) => (o[k] = this.mean(list.map((x) => this.metric(x.e, k)))));
      return o;
    };
    const phases = this.PHASES.map((phase) => {
      const list = rows.filter((x) => x.r.phase === phase);
      return { phase, count: list.length, stats: stats(list) };
    });
    const known = rows.filter((x) => this.PHASES.includes(x.r.phase));
    // 終了日が未記録の回を、月経期として数えた記録
    const openNotes = [];
    const byStart = new Map();
    known.forEach((x) => {
      if (x.r.phase !== "menstrual" || x.r.source !== "auto") return;
      const loc = SkinLogic.locate(state, x.e.date, now);
      if (!loc || loc.entry.endDate) return;
      byStart.set(loc.entry.startDate, (byStart.get(loc.entry.startDate) || 0) + 1);
    });
    byStart.forEach((count, startDate) => openNotes.push({ startDate, count }));
    return {
      phases,
      overall: stats(rows),
      total: rows.length,
      classified: known.length,
      unknown: rows.length - known.length,
      manual: known.filter((x) => x.r.source === "manual").length,
      estimated: known.filter((x) => x.r.source === "auto" && x.r.phase !== "menstrual" && x.r.auto.lengthSource === "estimated").length,
      openNotes,
    };
  },

  // ============ 周期の重ね合わせ ============

  overlay(state, now = new Date(), { metric = "total", count = "6", diff = false } = {}) {
    const max = CycleInsightLogic.CYCLE_MAX;
    const today = RecordLogic.ymd(now);
    const nowLoc = SkinLogic.locate(state, today, now);
    const currentId = nowLoc ? nowLoc.entry.id : null;
    const cycles = new Map();
    const excludedCycles = new Map(); // 長さが 20〜45日の外
    let noCycle = 0;
    let beyond = 0; // Day が 45 を超える記録
    let currentBeyond = 0; // そのうち今の周期の分
    let currentExcluded = 0; // 今の周期なのに、長さが範囲外で外した分
    this.records(state, now).forEach((e) => {
      const loc = SkinLogic.locate(state, e.date, now);
      const day = SkinLogic.resolve(state, e, now).day;
      if (!loc || day === null) {
        noCycle++;
        return;
      }
      const id = loc.entry.id;
      const length = loc.next ? CycleLogic._diffDays(loc.entry.startDate, loc.next.startDate) : null;
      if (length !== null && !SkinLogic.lengthInRange(length)) {
        excludedCycles.set(id, (excludedCycles.get(id) || 0) + 1);
        if (id === currentId) currentExcluded++;
        return;
      }
      if (day > max) {
        beyond++;
        if (id === currentId) currentBeyond++;
        return;
      }
      if (!cycles.has(id)) cycles.set(id, { id, start: loc.entry.startDate, length, isCurrent: id === currentId, records: [] });
      cycles.get(id).records.push({ day, date: e.date, id: e.id, value: this.metric(e, metric) });
    });

    // 条件に合わない周期を外したあとで、新しい順に数える
    const ordered = [...cycles.values()].sort((a, b) => a.start.localeCompare(b.start));
    const selected = count === "all" ? ordered : ordered.slice(-Number(count));

    const bins = new Map();
    selected.forEach((c) => {
      c.records.sort((a, b) => a.day - b.day || a.date.localeCompare(b.date) || a.id - b.id);
      c.records.forEach((r) => {
        if (r.value === null) return;
        const k = Math.floor((r.day - 1) / this.BIN_DAYS);
        if (!bins.has(k)) bins.set(k, { values: [], cycles: new Set() });
        bins.get(k).values.push(r.value);
        bins.get(k).cycles.add(c.id);
      });
    });
    const binOf = (day) => bins.get(Math.floor((day - 1) / this.BIN_DAYS));

    let omitted = 0;
    const series = selected.map((c) => ({
      id: c.id,
      start: c.start,
      isCurrent: c.isCurrent,
      count: c.records.length,
      points: c.records.map((r) => {
        if (r.value === null) return { x: r.day, y: null };
        if (!diff) return { x: r.day, y: r.value };
        const b = binOf(r.day);
        if (b.values.length < 2) {
          omitted++;
          return { x: r.day, y: null };
        }
        return { x: r.day, y: this.round1(r.value - this.mean(b.values).avg) };
      }),
    }));

    const keys = [...bins.keys()].sort((a, b) => a - b);
    const average = [];
    keys.forEach((k, i) => {
      if (i > 0 && k - keys[i - 1] > 1) average.push({ x: (keys[i - 1] + 1) * this.BIN_DAYS + 1, y: null });
      average.push({ x: k * this.BIN_DAYS + 2.5, y: this.round1(this.mean(bins.get(k).values).avg) });
    });
    const lastKey = keys.length ? keys[keys.length - 1] : -1;
    const binRows = [];
    for (let k = 0; k <= lastKey; k++) {
      const b = bins.get(k);
      binRows.push({ from: k * this.BIN_DAYS + 1, to: (k + 1) * this.BIN_DAYS, n: b ? b.values.length : 0, cycles: b ? b.cycles.size : 0, avg: b ? this.round1(this.mean(b.values).avg) : null });
    }

    const est = CycleLogic.estimateCycleLength(state);
    const lengths = selected.map((c) => (c.length !== null ? c.length : c.isCurrent && est !== null ? Math.round(est) : 0));
    const days = selected.flatMap((c) => c.records.map((r) => r.day));
    const xMax = Math.min(max, Math.max(7, ...lengths, ...days));
    // 最後の4日区分の中央が横軸の右端を超えるときは、右端に寄せる（点が消えないように）
    average.forEach((p) => (p.x = Math.min(p.x, xMax)));
    const current = selected.find((c) => c.isCurrent) || null;
    return {
      series,
      average,
      bins: binRows,
      xMax,
      cycleCount: selected.length,
      recordCount: selected.reduce((a, c) => a + c.records.length, 0),
      currentCount: current ? current.records.length : 0,
      valueCount: selected.reduce((a, c) => a + c.records.filter((r) => r.value !== null).length, 0), // 選んだ項目に値がある件数
      currentBeyond,
      currentExcluded,
      hasCurrentCycle: currentId !== null,
      fromStart: selected.length ? selected[0].start : null,
      toStart: selected.length ? selected[selected.length - 1].start : null,
      omitted,
      excludedCycles: excludedCycles.size,
      excludedRecords: [...excludedCycles.values()].reduce((a, b) => a + b, 0),
      beyond,
      noCycle,
    };
  },

  // 次の開始がある直近3回の、記録した月経の日数（開始日〜終了日）の中央値。そろわないときは null（帯を描かない）
  menstrualWidth(state) {
    const list = CycleLogic.sorted(state).filter((e) => e && CycleLogic.isRealDate(e.startDate));
    const closed = list.slice(0, -1).slice(-CycleLogic.CYCLES_FOR_ESTIMATE);
    if (closed.length < CycleLogic.CYCLES_FOR_ESTIMATE) return null;
    if (closed.some((e) => !e.endDate || !CycleLogic.isRealDate(e.endDate) || e.endDate < e.startDate)) return null;
    return Math.round(CycleLogic._median(closed.map((e) => CycleLogic._diffDays(e.startDate, e.endDate) + 1)));
  },

  // 重ね合わせの背景（推定の長さで描く目安）。L より後は塗らない
  overlayBands(state) {
    const est = CycleLogic.estimateCycleLength(state);
    if (est === null) return { bands: [], length: null, reason: "noEstimate", menstrual: null };
    const L = Math.round(est);
    if (!SkinLogic.lengthInRange(L)) return { bands: [], length: L, reason: "outOfRange", menstrual: null };
    const F = SkinLogic.FOLLICULAR_END;
    const O = SkinLogic.OVULATION_END;
    const E = SkinLogic.LUTEAL_LATE_START;
    const m = this.menstrualWidth(state);
    const bands = [];
    const add = (phase, from, to) => {
      if (from <= to) bands.push({ phase, from, to });
    };
    if (m !== null) {
      add("menstrual", 1, Math.min(m, L));
      add("follicular", m + 1, L - F);
    }
    add("ovulation", Math.max(L - F + 1, (m || 0) + 1), L - O);
    add("luteal-early", L - O + 1, L - E - 1);
    add("luteal-late", L - E, L);
    return { bands, length: L, reason: null, menstrual: m };
  },

  // ============ 周期のまとめ ============

  cycleSummary(state, now = new Date()) {
    const today = RecordLogic.ymd(now);
    const registered = CycleLogic.sorted(state).filter((e) => e && CycleLogic.isRealDate(e.startDate)).length;
    const completed = CycleLogic.completedCycles(state);
    const lens = completed.map((c) => c.lengthDays);
    const recent = lens.slice(-CycleLogic.CYCLES_FOR_ESTIMATE);
    const history = {
      registered,
      completed: lens.length,
      shortest: lens.length ? Math.min(...lens) : null,
      longest: lens.length ? Math.max(...lens) : null,
      recentCount: recent.length,
      recentAverage: recent.length ? this.round1(this.mean(recent).avg) : null,
      outOfRange: lens.filter((l) => !SkinLogic.lengthInRange(l)).length,
    };
    const loc = SkinLogic.locate(state, today, now);
    if (!loc) return { status: "none", history };
    const start = loc.entry.startDate;
    const base = { history, start, day: loc.day, futureStart: !!(loc.next && loc.next.startDate > today) };
    const est = CycleLogic.estimateCycleLength(state);
    if (est === null) return { status: "few", ...base };
    const L = Math.round(est);
    const nextDate = CycleLogic._addDays(start, L);
    const due = today < nextDate ? "" : today === nextDate ? "due" : "overdue";
    if (!SkinLogic.lengthInRange(L)) return { status: "outOfRange", ...base, length: L, nextDate, due, windows: [] };
    const win = (phase, from, to) => ({ phase, from, to, fromDate: CycleLogic._addDays(start, from - 1), toDate: CycleLogic._addDays(start, to - 1) });
    return {
      status: "ok",
      ...base,
      length: L,
      nextDate,
      due,
      windows: [
        win("ovulation", L - SkinLogic.FOLLICULAR_END + 1, L - SkinLogic.OVULATION_END),
        win("luteal-early", L - SkinLogic.OVULATION_END + 1, L - SkinLogic.LUTEAL_LATE_START - 1),
        win("luteal-late", L - SkinLogic.LUTEAL_LATE_START, L),
      ],
    };
  },
};
