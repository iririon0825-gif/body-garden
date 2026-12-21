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
