// Body Garden — 健診の経年の画面（v36.9.2）。組み立ては health-trend.js。読むだけで保存しない

const HealthTrendUI = {
  scope: "checkup", // checkup | all
  sub: "table", // table | graph | findings
  group: null,
  _charts: [],

  AI_KEY: "bgHealth.meta.showAiChecked", // この端末の表示の設定。利用者の番号と組で持ち、健診データには入れない
  AI_LABEL: "AI照合・本人未確認",

  showAi(data) {
    try {
      return localStorage.getItem(this.AI_KEY) === data.profile.profileId;
    } catch (_) {
      return false;
    }
  },
  setAi(data, on) {
    try {
      localStorage.setItem(this.AI_KEY, on ? data.profile.profileId : "");
    } catch (_) {
      // 覚えられないときはオフのまま
    }
  },

  reset() {
    Object.assign(this, { scope: "checkup", sub: "table", group: null });
    this.destroy();
  },

  destroy() {
    this._charts.forEach((c) => c.destroy());
    this._charts = [];
  },

  _btn(name, value, label, active) {
    return `<button type="button" class="cond-tab${active ? " is-active" : ""}" data-h="${name}" data-v="${value}" aria-pressed="${active}">${label}</button>`;
  },

  _head(e) {
    return `${escapeHtml(e.date)}<span class="cond-note">${escapeHtml([e.facility, e.type].filter(Boolean).join("・"))}</span>`;
  },

  html(data) {
    const view = HealthTrend.columns(data, this.scope);
    const ai = this.showAi(data);
    const states = view.columns.flatMap((e) => {
      const conflicts = HealthLogic.conflictIds(data, e.examId);
      return HealthLogic.resultsOf(data, e.examId).map((r) => HealthLogic.reviewState(data, r, conflicts));
    });
    const count = (s) => states.filter((x) => x === s).length;
    const waiting = count("unconfirmed") + count("check") + (ai ? 0 : count("ai"));
    const notes = [
      waiting ? `未確認の結果が${waiting}件あります。原本と照合するまで、値は比べません。` : "",
      this.scope === "checkup" && view.hidden ? `外来採血・再検査など${view.hidden}件は表示していません。` : "",
      view.voided ? `取り消した健診${view.voided}件は含みません。` : "",
      ai && count("ai") ? `「${this.AI_LABEL}」の値は、AI が原本と照合したという申告をそのまま出しています。本人の確認ではありません。` : "",
    ].filter(Boolean);
    const top = `<section class="card">
        <div class="cond-tabs" role="group" aria-label="含める健診">${this._btn("tscope", "checkup", "健診のみ", this.scope === "checkup")}${this._btn("tscope", "all", "外来検査を含む", this.scope === "all")}</div>
        <div class="cond-tabs" role="group" aria-label="経年の表示">${this._btn("tsub", "table", "表", this.sub === "table")}${this._btn("tsub", "graph", "グラフ", this.sub === "graph")}${this._btn("tsub", "findings", "所見", this.sub === "findings")}</div>
        ${count("ai") || ai ? `<label class="care-check"><input type="checkbox" id="h-show-ai"${ai ? " checked" : ""}> AI照合（本人未確認）の値も表示する</label>` : ""}
        ${notes.map((t) => `<p class="cond-note">${t}</p>`).join("")}
      </section>`;
    if (!view.columns.length) return `${top}<section class="card"><p class="cond-note">並べられる健診がまだありません。</p></section>`;
    if (this.sub === "findings") return top + this.findingsHtml(data, view.columns);
    const rows = HealthTrend.rows(data, view.columns, ai);
    if (!rows.length) return `${top}<section class="card"><p class="cond-note">結果がまだありません。</p></section>`;
    return top + (this.sub === "graph" ? this.graphHtml(view.columns, rows) : this.tableHtml(view.columns, rows));
  },

  _cellHtml(cell) {
    if (cell.kind === "none") return `<span class="cond-note">未検査</span>`;
    if (cell.kind === "unconfirmed") return `<span class="cond-note">未確認</span>`;
    if (cell.kind === "voided") return `<span class="cond-note">取消</span>`;
    const list = cell.results.map((r) => {
      const sub = [HealthTrend.refText(r) ? `基準 ${HealthTrend.refText(r)}` : "", r.rawJudgement ? `判定 ${r.rawJudgement}` : "", r.method ? `測定法 ${r.method}` : ""].filter(Boolean).join("・");
      return `<b>${escapeHtml(HealthTrend.valueText(r))}</b>${cell.kind === "ai" ? `<span class="cond-note health-ai">${this.AI_LABEL}</span>` : ""}${sub ? `<span class="cond-note">${escapeHtml(sub)}</span>` : ""}`;
    });
    return list.join("") + (cell.waiting ? `<span class="cond-note">ほかに未確認あり</span>` : "");
  },

  tableHtml(columns, rows) {
    let last = null;
    const body = rows.map((row) => {
      const group = row.group === last ? "" : `<tr class="health-group"><th scope="rowgroup" colspan="${columns.length + 1}"><span>${HealthTrend.GROUPS.find((g) => g.key === row.group).label}</span></th></tr>`;
      last = row.group;
      return `${group}<tr><th scope="row">${escapeHtml(row.name)}${row.condition ? `<span class="cond-note">${row.condition}条件は不明</span>` : ""}${row.mixedUnits ? `<span class="form-error">単位が違う回があります</span>` : ""}</th>${row.cells.map((c) => `<td>${this._cellHtml(c)}</td>`).join("")}</tr>`;
    });
    const kinds = ["採血", "採尿"].filter((k) => rows.some((r) => r.condition === k));
    const condition = kinds.length
      ? `<p class="cond-note">「${kinds.map((k) => `${k}条件は不明`).join("」「")}」の項目は、空腹時か食後かなどの条件を記録していません。並んだ値の差は、同じ条件での変化とは限りません。</p>`
      : "";
    return `<section class="card">
        ${condition}
        <p class="cond-note">左が古い回です。表は横に動かせます。基準値は、その回の原本の表記です。分類は項目名から分けています（項目の分類に「脂質」などと入れると、そちらを使います）。</p>
        <div class="health-table-wrap" tabindex="0"><table class="health-table">
          <thead><tr><th scope="col">項目</th>${columns.map((e) => `<th scope="col">${this._head(e)}</th>`).join("")}</tr></thead>
          <tbody>${body.join("")}</tbody>
        </table></div>
      </section>`;
  },

  // グラフの一覧（画面と描画で同じ順）
  _plots(columns, rows) {
    const out = [];
    for (const row of rows.filter((r) => r.group === this.group)) {
      const s = HealthTrend.series(columns, row);
      s.series.forEach((one) => out.push({ row, one, excluded: s.excluded, split: s.series.length > 1 }));
    }
    return out;
  },

  graphHtml(columns, rows) {
    const groups = HealthTrend.GROUPS.filter((g) => rows.some((r) => r.group === g.key && HealthTrend.series(columns, r).series.length));
    if (!groups.length) return `<section class="card"><p class="cond-note">グラフにできる確認済の数値がまだありません。</p></section>`;
    if (!groups.some((g) => g.key === this.group)) this.group = groups[0].key;
    const label = groups.find((g) => g.key === this.group).label;
    const cards = this._plots(columns, rows).map((p, i) => {
      const unit = p.one.unit || "単位の記載なし";
      const list = p.one.points
        .filter(Boolean)
        .map((pt) => `<li>${escapeHtml([pt.exam.date, pt.exam.facility, HealthTrend.valueText(pt.result), pt.ai ? this.AI_LABEL : "", HealthTrend.refText(pt.result) ? `基準 ${HealthTrend.refText(pt.result)}` : ""].filter(Boolean).join("・"))}</li>`);
      return `<section class="card">
          <p class="card-title">${escapeHtml(label)}の経年</p>
          <p class="care-slot">${escapeHtml(p.row.name)}（${escapeHtml([unit, p.one.method].filter(Boolean).join("・"))}）</p>
          ${p.row.condition ? `<p class="cond-note">${p.row.condition}条件（空腹時・食後など）を記録していないため、同じ条件の値かは確認できません。点線は値を日付順に結んだだけで、同じ条件での変化を示すものではありません。</p>` : ""}
          ${p.split ? `<p class="cond-note">単位か測定法が違う値があるため、グラフを分けています。</p>` : ""}
          <div class="health-chart"><canvas id="h-chart-${i}" role="img" aria-label="${escapeHtml(p.row.name)}の経年グラフ。値は下の一覧にあります"></canvas></div>
          ${p.one.points.some((pt) => pt && pt.ai) ? `<p class="cond-note">白抜きの点は「${this.AI_LABEL}」の値です。</p>` : ""}
          <ul class="health-points cond-note">${list.join("")}</ul>
          ${p.excluded ? `<p class="cond-note">「&lt;0.1」などの値と数値でない値は、点にしていません（表にあります）。</p>` : ""}
          ${p.one.extra ? `<p class="cond-note">同じ回に複数ある値は、最初の1つを点にしています。</p>` : ""}
        </section>`;
    });
    return `<section class="card">
        <div class="cond-tabs health-groups" role="group" aria-label="観察の目的">${groups.map((g) => this._btn("tgroup", g.key, g.label, g.key === this.group)).join("")}</div>
        <p class="cond-note">検査のない回は線をつなぎません。横の間隔は、日付の長さとは関係ありません。良し悪しは判定しません。</p>
      </section>${cards.join("")}`;
  },

  findingsHtml(data, columns) {
    const list = HealthTrend.findings(data, columns, this.showAi(data)).map(
      (x) => `<li class="care-row health-result"><div><b>${this._head(x.exam)}</b>
          ${x.note ? `<span class="cond-note health-pre">${escapeHtml(x.note)}</span>` : ""}
          ${x.results.map((r) => `<span class="cond-note health-pre">${escapeHtml(`${r.rawName}: ${HealthTrend.valueText(r)}${r.rawJudgement ? `（判定 ${r.rawJudgement}）` : ""}`)}</span>`).join("")}
          ${x.aiResults.map((r) => `<span class="cond-note health-pre">${escapeHtml(`${r.rawName}: ${HealthTrend.valueText(r)}（${this.AI_LABEL}）`)}</span>`).join("")}
          ${x.waiting ? `<span class="cond-note">未確認の所見が${x.waiting}件あります。</span>` : ""}</div></li>`
    );
    return `<section class="card"><p class="cond-note">文章と定性の結果、健診のメモです。新しい順に並びます。</p>
        ${list.length ? `<ul class="care-list">${list.join("")}</ul>` : `<p class="cond-note">所見はまだありません。</p>`}</section>`;
  },

  draw(data) {
    this.destroy();
    if (this.sub !== "graph" || typeof Chart === "undefined") return;
    const view = HealthTrend.columns(data, this.scope);
    if (!view.columns.length) return;
    // ほかの画面のグラフが全体設定の色を変えるので、軸の色はここで指定する
    const ink = "#5b5270", grid = "rgba(80, 70, 120, 0.14)";
    this._plots(view.columns, HealthTrend.rows(data, view.columns, this.showAi(data))).forEach((p, i) => {
      const canvas = document.getElementById(`h-chart-${i}`);
      if (!canvas) return;
      this._charts.push(
        new Chart(canvas, {
          type: "line",
          data: {
            labels: view.columns.map((e) => e.date),
            datasets: [{ label: p.row.name, data: p.one.points.map((pt) => (pt ? pt.y : null)), borderColor: "#6f5aa8", backgroundColor: "#6f5aa8", pointBackgroundColor: p.one.points.map((pt) => (pt && pt.ai ? "#ffffff" : "#6f5aa8")), pointBorderWidth: 2, pointRadius: 5, spanGaps: false, tension: 0, borderDash: p.row.condition ? [5, 5] : [] }],
          },
          options: {
            animation: false,
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
              x: { ticks: { color: ink, maxRotation: 45 }, grid: { color: grid }, offset: true },
              y: { grace: "10%", ticks: { color: ink }, grid: { color: grid }, title: { display: !!p.one.unit, text: p.one.unit, color: ink } },
            },
          },
        })
      );
    });
  },

  // HealthUI の操作から呼ぶ。扱った場合は true
  action(name, value) {
    if (name === "tscope") this.scope = value;
    else if (name === "tsub") this.sub = value;
    else if (name === "tgroup") this.group = value;
    else return false;
    return true;
  },
};
