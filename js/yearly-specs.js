// Body Garden — 年ごとの比較に出す指標の定義。適用先を増やすときはここに足す（画面と集計の部品は変えない）。
//
// プラセンタ：出来事の記録なので、記録を始めた月より後で記録がない月は「記録上0」。
// 実際に投与が無かったとは断定しないので、「記録0件」「記録上0A」と表現する。旧周期情報（legacyCycle）は使わない。

const PlacentaYearly = {
  _records(state, value) {
    return PlacentaLogic.entries(state)
      .filter((e) => Number.isInteger(e.ampoules) && e.ampoules >= 1 && e.ampoules <= PLACENTA_MAX_AMPOULES)
      .map((e) => ({ date: e.date, value: value(e), event: e.ampoules }));
  },
  group: {
    id: "placenta",
    title: "年ごとの比較",
    perEvent: { label: "1回平均", unit: "A" },
    measures: [
      {
        id: "ampoules",
        label: "本数（A）",
        column: "本数",
        axisLabel: "本数（A）",
        unit: "A",
        aggregate: "sum",
        emptyMonth: "zero",
        zeroBased: true,
        zeroText: "記録上0A",
        records: (state) => PlacentaYearly._records(state, (e) => e.ampoules),
      },
      {
        id: "count",
        label: "回数",
        column: "回数",
        axisLabel: "回数（回）",
        unit: "回",
        aggregate: "sum",
        emptyMonth: "zero",
        zeroBased: true,
        zeroText: "記録0件",
        records: (state) => PlacentaYearly._records(state, () => 1),
      },
    ],
  },
};

// 肌：測定の記録。同じ日の値は日の平均にして1日と数える。欠測は数えない。記録の無い月の値は作らず、前後の記録は破線でつなぐ（v36.6.2）
const skinYearlyMeasure = (key, label) => ({
  id: key,
  label,
  column: label,
  axisLabel: label,
  unit: "",
  aggregate: "mean",
  emptyMonth: "missing",
  minDays: 1,
  zeroBased: false,
  solidLabel: "実線：となりの月",
  gapLabel: "破線：間の月は記録なし",
  showDays: true,
  records: (state) => SkinLogic.entries(state).filter((e) => typeof e[key] === "number" && Number.isFinite(e[key])).map((e) => ({ date: e.date, value: e[key] })),
});

const SkinYearly = {
  group: {
    id: "skin",
    title: "肌の年ごとの比較",
    persist: false, // 指標の選択を端末に残さない
    lineOnly: true,
    keepSwitch: true,
    noteOneYear: true,
    measures: [skinYearlyMeasure("total", "肌スコア"), skinYearlyMeasure("shiwa", "シワ"), skinYearlyMeasure("kime", "キメ")],
  },
};
