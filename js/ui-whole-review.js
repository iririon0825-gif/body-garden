// Body Garden — 全期間レビューの表示（v36.8、読むだけ）。記録タブと体組成タブで共通。計算は whole-review-logic.js。
// idPrefix はグラフの id を画面ごとに分けるためのもの。表示する文字列は escapeHtml を通す。

const WholeReviewUI = {
  GOAL_LABELS: { goal1: "Goal 1", goal2: "Goal 2" },

  _n(v, d) {
    return v == null || !Number.isFinite(v) ? "—" : Number(v).toFixed(d);
  },
  _diff(v, d, unit) {
    if (v == null || !Number.isFinite(v)) return "—";
    const n = Number(v.toFixed(d));
    return `${n > 0 ? "+" : n < 0 ? "−" : "±"}${Math.abs(n).toFixed(d)}${unit}`;
  },
  _date(iso) {
    return `${Number(iso.slice(0, 4))}/${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
  },

  _summaryHtml(s) {
    const w = s.weight;
    if (!w.latest) return `<section class="card"><p class="card-title">全期間のまとめ</p><p class="hl-sub">体重を記録すると表示されます。</p></section>`;
    const since = s.startDate ? `利用開始 ${this._date(s.startDate)}　` : "";
    const change = w.startWeight == null ? "開始体重が未設定です" : `開始体重 ${this._n(w.startWeight, 2)}kg との差 ${this._diff(w.changeKg, 2, "kg")}（${this._diff(w.changePct, 1, "%")}）`;
    return `
      <section class="card">
        <p class="card-title">全期間のまとめ</p>
        <p class="hl-sub">${since}体重の記録 ${w.count}日（${this._date(w.first.date)}〜${this._date(w.latest.date)}）</p>
        <p class="hl-big">最新 ${this._n(w.latest.value, 2)}kg<small>${this._date(w.latest.date)}</small></p>
        <p class="hl-line">${escapeHtml(change)}</p>
        ${s.softMode ? `<p class="hl-note">${escapeHtml(HighlightLogic.SOFT_NOTE)}</p>` : ""}
      </section>`;
  },

  _weightChartHtml(s, p) {
    const unrecorded = s.goals.filter((g) => g.unrecorded).map((g) => this.GOAL_LABELS[g.key]);
    return `
      <section class="card comp-trend-card">
        <p class="card-title">体重の全期間グラフ</p>
        <div class="chart-tools" id="${p}-weight-tools"></div>
        <div class="chart-wrap chart-wrap-lg">
          <canvas id="${p}-weight" height="240"></canvas>
          <p class="chart-empty-msg" id="${p}-weight-empty">体重を記録するとグラフが表示されます</p>
        </div>
        <div class="chart-legend" id="${p}-weight-legend"></div>
        <div class="chart-extra" id="${p}-weight-extra"></div>
        <p class="hl-sub">横軸は最初の体重の記録から。目標の線は現在の目標です。番号の縦線は、記録された目標の変更日です。</p>
        ${unrecorded.length ? `<p class="hl-note">${escapeHtml(unrecorded.join("・"))}：記録のない変更があります（日付は分かりません）。</p>` : ""}
      </section>`;
  },

  _compositionHtml(s, p) {
    return s.composition
      .map((c) => {
        const unit = c.unit === "%" ? "%" : c.unit;
        const diffUnit = c.unit === "%" ? "ポイント" : c.unit;
        const lines = [];
        if (c.first) {
          lines.push(`<p class="hl-line">最初 ${this._n(c.first.value, c.decimals)}${escapeHtml(unit)}（${this._date(c.first.date)}）→ 最新 ${this._n(c.latest.value, c.decimals)}${escapeHtml(unit)}（${this._date(c.latest.date)}）　差 ${this._diff(c.latest.value - c.first.value, c.decimals, diffUnit)}</p>`);
          const m = c.medians;
          lines.push(
            m
              ? `<p class="hl-sub">中央値：最初の14日 ${this._n(m.head, c.decimals)}${escapeHtml(unit)}（${m.headCount}件）／直近の14日 ${this._n(m.tail, c.decimals)}${escapeHtml(unit)}（${m.tailCount}件）</p>`
              : `<p class="hl-sub">14日ごとの中央値は、それぞれ3件以上の記録がそろうと表示します。</p>`
          );
        }
        return `
          <section class="card comp-trend-card">
            <p class="card-title">${escapeHtml(c.label)}の全期間<small>　測定 ${c.count}件</small></p>
            ${lines.join("")}
            <div class="chart-tools" id="${p}-${c.key}-tools"></div>
            <div class="chart-wrap comp-trend-wrap">
              <canvas id="${p}-${c.key}"></canvas>
              <p class="chart-empty-msg" id="${p}-${c.key}-empty">記録するとグラフが表示されます</p>
            </div>
            <div class="chart-extra" id="${p}-${c.key}-extra"></div>
          </section>`;
      })
      .join("") + `<p class="hl-sub">体組成計の値は、水分や測定の時間で動きます。</p>`;
  },

  _rowText(r) {
    const goal = this.GOAL_LABELS[r.goalKey] || "目標";
    const kg = (v) => `${this._n(v, 2)}kg`;
    if (r.kind === "achieved") {
      const target = r.targetKg == null ? "当時の目標は未記録" : `当時の目標 ${kg(r.targetKg)}`;
      return `${goal} 達成（${target}${r.weight == null ? "" : `、体重 ${kg(r.weight)}`}）${r.above ? "。この日の体重の記録は、後で目標より上に直されています" : ""}`;
    }
    if (r.kind === "choice") return `${goal} のあと「${r.choice === "maintain" ? "現在の体重を維持する" : "次の目標へ進む"}」を選択`;
    if (r.kind === "target") {
      if (r.added) return `${goal} を追加（${kg(r.to)}）`;
      if (r.removed) return `${goal} を削除（${kg(r.from)}）`;
      return `${goal} の目標を ${kg(r.from)} から ${kg(r.to)} に変更`;
    }
    return `モードを ${WholeReviewLogic.MODE_LABELS[r.from] || r.from} から ${WholeReviewLogic.MODE_LABELS[r.to] || r.to} に切り替え`;
  },

  _historyHtml(s) {
    const now = s.goals.map((g) => `<p class="hl-line">${this.GOAL_LABELS[g.key]}：${this._n(g.targetKg, 2)}kg　${g.achievedAt ? `達成 ${this._date(g.achievedAt)}` : "未達成"}</p>`).join("");
    const mode = `<p class="hl-line">いまのモード：${escapeHtml(WholeReviewLogic.MODE_LABELS[s.mode] || "—")}${s.mode === "maintenance" ? `（開始日 ${s.maintenanceSince ? this._date(s.maintenanceSince) : "未記録"}）` : ""}</p>`;
    const rows = s.history
      .slice()
      .reverse()
      .map((r) => `<li>${r.no ? `${r.no}　` : ""}${this._date(r.date)}　${escapeHtml(this._rowText(r))}</li>`)
      .join("");
    return `
      <section class="card">
        <p class="card-title">目標の履歴</p>
        ${now}${mode}
        ${rows ? `<ul class="care-marks">${rows}</ul>` : `<p class="hl-sub">記録された履歴はまだありません。</p>`}
      </section>`;
  },

  html(state, idPrefix, today) {
    const s = WholeReviewLogic.summarize(state, today);
    return this._summaryHtml(s) + this._weightChartHtml(s, idPrefix) + this._compositionHtml(s, idPrefix) + this._historyHtml(s);
  },

  // html を画面に入れたあとで呼ぶ
  drawCharts(state, idPrefix, today) {
    if (typeof Charts === "undefined") return;
    const s = WholeReviewLogic.summarize(state, today);
    const marks = s.history.filter((r) => r.no).map((r) => ({ date: r.date, no: r.no }));
    Charts.renderWeightChart(`${idPrefix}-weight`, state, "all", { marks });
    WholeReviewLogic.COMPOSITION_KEYS.forEach((key) => Charts.renderCompositionTrendChart(`${idPrefix}-${key}`, state, key, "all"));
  },
};
