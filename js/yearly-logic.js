// Body Garden — 年×月の集計（純粋関数。DOM・localStorage には触れない。値は保存しない）
//
// 月の状態 status
//   value   … 記録がある
//   zero    … 記録を始めた月より後で、記録がない（出来事の記録。「記録上0」であって、実際に無かったとは限らない）
//   before  … 記録を始める前の月
//   missing … 測定の記録がない、または日数が足りない（平均の指標）
//   future  … まだ来ていない月
// partial は今月（途中）。future には付かない。
//
// 指標の定義 measure
//   { aggregate: "sum"|"mean", emptyMonth: "zero"|"missing", minDays?, zeroBased?, records(state) -> [{date, value, event?}] }
//   event は「1回平均」に使う1件ごとの量

const YearlyLogic = {
  MAX_YEARS: 3,
  COLOR_SLOTS: 4,
  COLOR_BASE_YEAR: 2026,
  MONTHS: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],

  isDate(s) {
    if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const [y, m, d] = s.split("-").map(Number);
    if (y < 2000 || y > 2100) return false; // 記録の検証と同じ範囲
    const at = new Date(Date.UTC(y, m - 1, d));
    return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
  },

  _sum(list) {
    return list.reduce((n, v) => n + v, 0);
  },

  // 記録のある年だけを持つ。今日より後の記録・形の崩れた記録は使わない。記録が無ければ null
  build(measure, state, today) {
    const records = (measure.records(state) || []).filter((r) => r && this.isDate(r.date) && r.date <= today && Number.isFinite(r.value));
    if (!records.length) return null;
    const byMonth = new Map();
    for (const r of records) {
      const ym = r.date.slice(0, 7);
      if (!byMonth.has(ym)) byMonth.set(ym, []);
      byMonth.get(ym).push(r);
    }
    const startMonth = [...byMonth.keys()].sort()[0];
    const currentMonth = today.slice(0, 7);
    const years = [...new Set([...byMonth.keys()].map((ym) => Number(ym.slice(0, 4))))].sort((a, b) => a - b);
    const cells = {};
    for (const y of years) {
      cells[y] = this.MONTHS.map((m) => {
        const ym = `${y}-${String(m).padStart(2, "0")}`;
        return this._cell(measure, byMonth.get(ym) || [], ym, startMonth, currentMonth);
      });
    }
    return { years, cells, startMonth, today };
  },

  _cell(measure, list, ym, startMonth, currentMonth) {
    if (ym > currentMonth) return { status: "future", partial: false, n: 0 };
    const partial = ym === currentMonth;
    if (ym < startMonth) return { status: "before", partial, n: 0 };
    if (measure.aggregate === "mean") {
      // 同じ日の複数の値は、先にその日の平均にする
      const days = new Map();
      for (const r of list) {
        if (!days.has(r.date)) days.set(r.date, []);
        days.get(r.date).push(r.value);
      }
      if (days.size < (measure.minDays || 1)) return { status: "missing", few: days.size > 0, partial, n: days.size };
      const value = this._sum([...days.values()].map((v) => this._sum(v) / v.length)) / days.size;
      return { status: "value", value, partial, n: days.size };
    }
    if (!list.length && measure.emptyMonth !== "zero") return { status: "missing", partial, n: 0 };
    const value = this._sum(list.map((r) => r.value));
    const events = this._sum(list.map((r) => (Number.isFinite(r.event) ? r.event : 0)));
    return { status: value === 0 ? "zero" : "value", value, partial, n: list.length, events };
  },

  has(cell) {
    return !!cell && (cell.status === "value" || cell.status === "zero");
  },
  // 値がある月（今月を含む）
  coveredMonths(model, year) {
    return this.MONTHS.filter((m) => this.has(model.cells[year][m - 1]));
  },
  // 折れ線。点にするのは記録のある月だけ（記録のない月の0は点にしない。値の補完・推測もしない）
  //   solid   … となりの月どうし
  //   gap     … 記録のない月をまたいで、前後の記録をつなぐ線（破線）
  //   partial … 今月（途中）へ向かう線（点線）
  // empty は、記録がなく「記録上0」の月。線はこれから先の月へは延ばさない
  lineSeries(model, year) {
    const points = [];
    const empty = [];
    for (const m of this.MONTHS) {
      const cell = model.cells[year][m - 1];
      if (!this.has(cell)) continue;
      if (cell.n > 0) points.push({ month: m, value: cell.value, partial: cell.partial });
      else empty.push(m);
    }
    const segments = points.slice(1).map((to, i) => {
      const from = points[i];
      return { from, to, style: to.month - from.month > 1 ? "gap" : to.partial ? "partial" : "solid" };
    });
    return { points, segments, empty };
  },

  // 平均に入れる月：終わった月のうち、値（記録上0を含む）がある月
  completedMonths(model, year) {
    return this.coveredMonths(model, year).filter((m) => !model.cells[year][m - 1].partial);
  },

  summary(measure, model, year) {
    const at = (m) => model.cells[year][m - 1];
    const covered = this.coveredMonths(model, year);
    const completed = this.completedMonths(model, year);
    const done = completed.map((m) => at(m).value);
    const count = this._sum(covered.map((m) => at(m).n));
    const events = this._sum(covered.map((m) => at(m).events || 0));
    return {
      covered,
      completed,
      partialMonth: covered.find((m) => at(m).partial) || null,
      total: measure.aggregate === "sum" ? this._sum(covered.map((m) => at(m).value)) : null,
      average: done.length ? this._sum(done) / done.length : null,
      min: done.length ? Math.min(...done) : null,
      max: done.length ? Math.max(...done) : null,
      count,
      perEvent: measure.aggregate === "sum" && count ? events / count : null,
    };
  },

  // 選んだ年すべてで、終わっていて値がある月だけを集計する（期間の違う合計を並べて比べないため）
  sameMonths(measure, model, years) {
    const months = this.MONTHS.filter((m) => years.every((y) => this.completedMonths(model, y).includes(m)));
    const values = {};
    if (months.length) {
      for (const y of years) {
        const total = this._sum(months.map((m) => model.cells[y][m - 1].value));
        values[y] = measure.aggregate === "sum" ? total : total / months.length;
      }
    }
    return { months, values };
  },

  // 当年と前年のうち記録のある年。どちらも無ければ、記録のある一番新しい年
  defaultYears(model) {
    const y = Number(model.today.slice(0, 4));
    const found = [y - 1, y].filter((v) => model.years.includes(v));
    return found.length ? found : model.years.slice(-1);
  },
  pickYears(model, chosen) {
    const kept = (chosen || []).filter((y) => model.years.includes(y)).sort((a, b) => a - b);
    return kept.length ? kept.slice(-this.MAX_YEARS) : this.defaultYears(model);
  },
  toggleYear(selected, year) {
    if (selected.includes(year)) {
      return selected.length === 1 ? { ok: false, reason: "min", years: selected } : { ok: true, years: selected.filter((y) => y !== year) };
    }
    if (selected.length >= this.MAX_YEARS) return { ok: false, reason: "max", years: selected };
    return { ok: true, years: [...selected, year].sort((a, b) => a - b) };
  },

  // 色は年に固定する。4年離れた年を同時に選んで重なるときは、古い方を空いている色にする
  baseSlot(year) {
    const n = this.COLOR_SLOTS;
    return (((year - this.COLOR_BASE_YEAR) % n) + n) % n;
  },
  colorSlots(selected) {
    const slots = {};
    const used = new Set();
    for (const y of [...selected].sort((a, b) => b - a)) {
      let s = this.baseSlot(y);
      if (used.has(s)) s = [...Array(this.COLOR_SLOTS).keys()].find((i) => !used.has(i));
      slots[y] = s;
      used.add(s);
    }
    return slots;
  },

  _niceStep(raw) {
    const base = Math.pow(10, Math.floor(Math.log10(raw)));
    return [1, 2, 5, 10].map((k) => k * base).find((v) => v >= raw - 1e-9);
  },

  // 記録のある全部の年から決める。年を出し入れしても目盛りは変わらない
  axis(measure, model) {
    const all = model.years.flatMap((y) => model.cells[y].filter((c) => this.has(c)).map((c) => c.value));
    if (measure.zeroBased === false) {
      const min = all.length ? Math.min(...all) : 0;
      const max = all.length ? Math.max(...all) : 1;
      const step = this._niceStep(Math.max(max - min, 1) / 3);
      const low = Math.floor((min - step / 4) / step) * step;
      return { min: min >= 0 ? Math.max(0, low) : low, max: Math.ceil((max + step / 4) / step) * step, step };
    }
    const max = Math.max(0, ...all) || 1;
    const step = Math.max(measure.aggregate === "sum" ? 1 : 0.1, this._niceStep(max / 3));
    return { min: 0, max: Math.ceil(max / step - 1e-9) * step, step };
  },

  // "1〜4月" / "1・3・4月" / ""
  monthsLabel(months) {
    if (!months.length) return "";
    const contiguous = months.every((m, i) => i === 0 || m === months[i - 1] + 1);
    if (contiguous && months.length > 1) return `${months[0]}〜${months[months.length - 1]}月`;
    return `${months.join("・")}月`;
  },
};
