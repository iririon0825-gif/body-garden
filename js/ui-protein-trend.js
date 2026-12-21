// Body Garden — 補給習慣（記録タブ：読み取り専用）
// プロテイン・オイコスを補給した日数と回数を主に表示し、たんぱく質の量（g）と目標は「詳細」に置く。
// 保存はしない・HOMEには追加しない。表示期間と「詳細」の開閉は画面を開いている間だけ覚える。
// 週刊・月刊のたんぱく質カードも habitHtml を使う（同じ言い方にする）

const ProteinTrendUI = {
  _range: "30",
  _detailOpen: false,

  render(state) {
    const el = document.getElementById("protein-trend-root");
    if (!el) return;
    el.innerHTML = this._cardHtml(state);
    this._bind(state);
    // 閉じている間はグラフを作らない（大きさが0のまま描くことになる）
    if (this._detailOpen) this._drawChart(state);
  },

  _drawChart(state) {
    if (typeof Charts !== "undefined") Charts.renderProteinTrendChart("chart-protein-trend", state, this._range);
  },

  _period(today) {
    if (this._range === "all") return { from: null, to: today };
    return { from: TrendLogic.addDays(today, -(Number(this._range) - 1)), to: today };
  },

  _cardHtml(state) {
    const t = this._range;
    const rangeTabs = [["7", "7日"], ["30", "30日"], ["all", "全期間"]]
      .map(([v, label]) => `<button type="button" data-protein-trend-range="${v}" class="${t === v ? "is-active" : ""}">${label}</button>`)
      .join("");
    const today = todayISODate();
    const period = this._period(today);
    return `
      <section class="card comp-trend-card habit-card">
        <p class="card-title">${UI.lineIcon("protein")}補給習慣</p>
        <div class="graph-head comp-trend-head">
          <span class="comp-trend-period-label">表示期間</span>
          <div class="chart-range-tabs" role="group" aria-label="表示期間">${rangeTabs}</div>
        </div>
        ${this.habitHtml(state, period.from, period.to, today)}
        <details class="habit-detail" data-habit-detail${this._detailOpen ? " open" : ""}>
          <summary>詳細：たんぱく質の量（g）と目標</summary>
          ${this._goalHtml(state, period.from, period.to)}
          <div class="chart-wrap comp-trend-wrap">
            <canvas id="chart-protein-trend"></canvas>
            <p class="chart-empty-msg" id="chart-protein-trend-empty">たんぱく質を記録するとグラフが表示されます</p>
          </div>
          <p class="comp-trend-note">量は食事の記録を含みます。目標線は現在設定している目標量です。</p>
        </details>
      </section>`;
  },

  // 補給の日数・回数・記録上の補給率。from が null なら全期間
  habitHtml(state, from, to, today) {
    const s = ProteinHabitLogic.periodSummary(state, from, to, today);
    if (ProteinHabitLogic.firstDate(state) === null) return `<p class="habit-note">プロテイン・オイコスを記録すると、補給の日数と回数が表示されます。</p>`;

    const states = [];
    if (s.noneDays) states.push(`「補給なし」を記録 ${s.noneDays}日`);
    if (s.unrecordedDays) states.push(`記録なし ${s.unrecordedDays}日`);
    if (s.todayUnrecorded) states.push("今日：まだ記録なし");
    const statesLine = `<p class="habit-states">補給の記録あり ${s.recordedDays}日${states.length ? `　${states.join("　")}` : ""}</p>`;
    if (s.knownDays === 0) {
      return `<p class="habit-note">この期間は、補給の記録も「補給なし」の記録もありません。</p>${states.length ? `<p class="habit-states">${states.join("　")}</p>` : ""}`;
    }

    const row = (name, item) => {
      const rate = item.rate == null ? "—" : `${Math.round(item.rate)}%`;
      const basis = item.rate == null ? "" : `（${item.days}/${s.knownDays}日）`;
      return `<div class="habit-row">
          <span class="habit-name">${name}</span>
          <span class="habit-sub">${item.days}日・${item.count}回</span>
          <span class="habit-rate"><b>${rate}</b><small>記録上の補給率${basis}</small></span>
        </div>`;
    };
    const rows = [row("プロテイン", s.items.whey)];
    const hasOikos = s.items.oikos.count > 0 || (state.registeredFoods || []).some((f) => f && f.id === ProteinHabitLogic.OIKOS_ID && f.status === "active");
    if (hasOikos) rows.push(row("オイコス", s.items.oikos));
    if (s.other.count) {
      rows.push(`<div class="habit-row"><span class="habit-name">その他の補給食品</span><span class="habit-sub">${s.other.days}日・${s.other.count}回</span></div>`);
    }
    const explain =
      s.knownDays < ProteinHabitLogic.MIN_DAYS_FOR_RATE
        ? `記録上の補給率は、補給の記録か「補給なし」がある日が${ProteinHabitLogic.MIN_DAYS_FOR_RATE}日以上になると表示します。`
        : `記録上の補給率＝その品目を記録した日 ÷ 補給の記録か「補給なし」がある日（${s.knownDays}日）。片方だけを記録した日は、もう片方を摂らなかったという意味ではありません。記録なしの日は数えていません。`;
    return `${rows.join("")}${statesLine}<p class="habit-note">${explain}</p>`;
  },

  // 目標に届いた日数（これまでの判定のまま。食事の記録を含む合計）
  _goalHtml(state, from, to) {
    const p = HighlightLogic._proteinSummary(state, from || "2000-01-01", to);
    if (!p.recordedDays) return "";
    if (p.target == null) return `<p class="habit-note">記録日 ${p.recordedDays}日。目標量が未設定のため、到達日数は出していません。</p>`;
    return `<p class="habit-note">記録日 ${p.recordedDays}日中、現在の目標${Number(p.target)}gに届いた日は ${p.achievedDays}日です。</p>`;
  },

  _bind(state) {
    document.querySelectorAll("[data-protein-trend-range]").forEach((b) =>
      b.addEventListener("click", () => {
        this._range = b.dataset.proteinTrendRange;
        this.render(state);
      })
    );
    document.querySelectorAll("[data-habit-detail]").forEach((d) =>
      d.addEventListener("toggle", () => {
        if (d.open === this._detailOpen) return;
        this._detailOpen = d.open;
        if (d.open) this._drawChart(state);
      })
    );
  },
};
