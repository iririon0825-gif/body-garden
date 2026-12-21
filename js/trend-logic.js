// Body Garden — 長い流れを見るための計算（純粋関数。DOM・localStorage には触れない。値は保存しない）
//
// 方針
//  - 記録のない日は 0 にせず、母数にも入れない。補間しない。
//  - 日付は端末のローカル日付の "YYYY-MM-DD"。
//  - state を書き換えない（読むだけ）。
//  - このファイルのトップレベルには TrendLogic だけを置く。

const TrendLogic = {
  AVG_DAYS: 7, // 移動平均の窓（当日を含む暦日）
  AVG_MIN_COUNT: 3, // 窓の中にこの件数以上の記録があるときだけ平均を出す

  _valid(v) {
    return typeof v === "number" && Number.isFinite(v);
  },
  addDays(iso, n) {
    const [y, m, d] = iso.split("-").map(Number);
    const p = (x) => String(x).padStart(2, "0");
    const t = new Date(y, m - 1, d + n);
    return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
  },

  // records のうち pick(record) が有効な数の日だけの Map（date → value）。1日1値（後のものが勝つ）
  valueMap(records, pick) {
    const map = new Map();
    for (const r of records || []) {
      if (!r || typeof r.date !== "string") continue;
      const v = pick(r);
      if (this._valid(v)) map.set(r.date, v);
    }
    return map;
  },
  weightMap(state) {
    return this.valueMap(state && state.dailyRecords, (r) => r.weight);
  },

  lastDateOf(map) {
    let last = null;
    for (const d of map.keys()) if (last === null || d > last) last = d;
    return last;
  },

  // [from, to] にある値（日付順とは限らない）
  valuesBetween(map, from, to) {
    const out = [];
    for (let d = from; d <= to; d = this.addDays(d, 1)) if (map.has(d)) out.push(map.get(d));
    return out;
  },
  mean(values) {
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  },
  median(values) {
    if (!values.length) return null;
    const a = values.slice().sort((x, y) => x - y);
    const mid = Math.floor(a.length / 2);
    return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
  },

  // days の各日の7日移動平均（足りない日・最後の実測日より後の日は null）。
  // 表示期間より前の記録も map に入っていれば計算に使う
  // today を渡すと、日付を打ち間違えた未来の記録があっても、今日より先は出さない
  movingAverage7(map, days, today) {
    let last = this.lastDateOf(map);
    if (today && last !== null && last > today) last = today;
    return days.map((d) => {
      if (last === null || d > last) return null;
      const values = this.valuesBetween(map, this.addDays(d, -(this.AVG_DAYS - 1)), d);
      return values.length >= this.AVG_MIN_COUNT ? this.mean(values) : null;
    });
  },

  // 直近7日（今日を含む）と、その前の7日。片方でも足りなければ diff は null
  recentWeekComparison(map, today) {
    const part = (to) => {
      const from = this.addDays(to, -(this.AVG_DAYS - 1));
      const values = this.valuesBetween(map, from, to);
      return { from, to, n: values.length, avg: values.length >= this.AVG_MIN_COUNT ? this.mean(values) : null };
    };
    const recent = part(today);
    const prev = part(this.addDays(today, -this.AVG_DAYS));
    return { recent, prev, diff: recent.avg != null && prev.avg != null ? recent.avg - prev.avg : null };
  },

  // date のころの「前後の流れ」。前後 half 日の記録に直線を当てて、date の位置の値を返す。
  // 傾き＝すべての2点の傾きの中央値、高さ＝傾きを引いた値の中央値（Theil–Sen 法）。
  // 下がり続ける体重でも記録の偏りでずれず、数日だけの上がり下がりにも引っ張られにくい。
  // 前後それぞれ minEachSide 件・合計（当日を含む）minTotal 件が無ければ null
  surroundingFlow(map, date, { half = 14, minTotal = 8, minEachSide = 3 } = {}) {
    const points = [];
    for (let k = -half; k <= half; k++) {
      const d = this.addDays(date, k);
      if (map.has(d)) points.push([k, map.get(d)]);
    }
    const before = points.filter(([k]) => k < 0).length;
    const after = points.filter(([k]) => k > 0).length;
    if (before < minEachSide || after < minEachSide || points.length < minTotal) return null;
    const slopes = [];
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) slopes.push((points[j][1] - points[i][1]) / (points[j][0] - points[i][0]));
    }
    const slope = this.median(slopes);
    return this.median(points.map(([k, v]) => v - slope * k));
  },
};
