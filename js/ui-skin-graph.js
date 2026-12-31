// Body Garden — 肌の画面の「グラフ」（推移・くわしい比較・周期・周期のまとめ・年・ケア。v36.6〜v36.6.2）
// 計算は skin-graph-logic.js・care-logic.js。ここは表示と切り替えだけ。
//
// - 保存しない。切り替えや絞り込みは、この画面の中だけで持つ
// - グラフの部品（Chart.js）の全体設定（Chart.defaults）は書き換えない。画面を離れる・描き直すときに破棄する
// - 表示する文字列はすべて escapeHtml を通す

const SKIN_GRAPH_COLORS = ["#4d4270", "#c8507f", "#3f7fc0", "#a46c17"];
const SKIN_GRAPH_SHAPES = ["circle", "rect", "triangle", "rectRot"];
const SKIN_BAND_COLORS = {
  menstrual: "rgba(224, 120, 160, 0.22)",
  follicular: "rgba(110, 180, 140, 0.16)",
  ovulation: "rgba(230, 185, 80, 0.22)",
  "luteal-early": "rgba(140, 130, 200, 0.14)",
  "luteal-late": "rgba(105, 95, 180, 0.24)",
};
// 測定元（診断の種類・機器）は記録していない。比較の欄に必ず添える
const SKIN_SOURCE_NOTE = "測定元（診断の種類や機器）は不明です（記録していません）。測り方が違う記録が混ざっている場合、値は比べられません。";
const SKIN_ANALYSIS_PURPOSE = {
  scatter: "うるおいと肌スコアは一緒に動いている？",
  part: "上顔と下顔のハリは違う？",
  attack: "うるおいと肌スコアはどう動いた？",
  progress: "前回からどう変わった？",
  time: "時期によって動きは違う？",
  structure: "表面の項目はどう動いた？",
};
const SKIN_PHASE_SHORT = { menstrual: "月経", follicular: "卵胞", ovulation: "排卵", "luteal-early": "黄体前", "luteal-late": "黄体後" };

// 横軸が数値のグラフの背景帯（月経の期間・フェーズの目安）
const skinBandsPlugin = {
  id: "skinBands",
  beforeDatasetsDraw(chart, _args, opts) {
    const bands = (opts && opts.bands) || [];
    const { ctx, chartArea, scales } = chart;
    bands.forEach((b) => {
      const left = Math.max(chartArea.left, scales.x.getPixelForValue(b.from));
      const right = Math.min(chartArea.right, scales.x.getPixelForValue(b.to));
      if (right <= left) return;
      ctx.save();
      ctx.fillStyle = b.color;
      ctx.fillRect(left, chartArea.top, right - left, chartArea.bottom - chartArea.top);
      ctx.restore();
    });
  },
};

const SkinGraphUI = {
  sub: "trend", // "trend" | "compare" | "cycle" | "summary" | "year" | "care"
  analysis: "scatter", // くわしい比較の内容
  structMode: "", // 構造改善の表示（""=値 / "d"=前回差）
  phaseSet: "", // フェーズ別の指標（""=4指標 / "detail"=シワ・キメ）
  preset: "main",
  range: "6",
  axis: "date",
  phase: "",
  season: "",
  metric: "total",
  count: "6",
  phaseDiff: "",
  overlayDiff: "",
  compareKey: "total", // 今の周期との比較で見る項目
  sameSource: false, // 「同じ測定元の記録」と本人が確認したか。保存しないので、アプリを開き直すと元に戻る
  sourceKey: "", // 分析する測定元（SkinSources の鍵）。""＝最新の記録の測定元。保存しない
  _scope: { selected: "unknown", keys: ["unknown"], merged: false },
  _viewState: null, // 選んだ測定元の記録だけにした写し（描いた内容と操作でそろえる）
  _openSections: {},
  _charts: [],
  _pending: [], // 次の bind で描くグラフ

  destroy() {
    this._charts.forEach((c) => c.destroy());
    this._charts = [];
  },

  // ============ 部品 ============

  _ymdLabel(date) {
    const [y, m, d] = date.split("-").map(Number);
    return `${y}/${m}/${d}`;
  },
  _short(date) {
    const [y, m, d] = date.split("-").map(Number);
    return `${String(y).slice(2)}/${m}/${d}`;
  },
  _md(date) {
    const [, m, d] = date.split("-").map(Number);
    return `${m}/${d}`;
  },
  _val(v) {
    return v === null || v === undefined ? "—" : String(SkinGraphLogic.round1(v));
  },
  // 平均の表示。n は必ず添える。2件以下は「少ない」
  _stat(s) {
    if (!s || !s.n) return "記録なし";
    return `${SkinGraphLogic.round1(s.avg)}（${s.n}件${s.n <= SkinGraphLogic.FEW ? "・少ない" : ""}）`;
  },
  _seg(key, options, current, label) {
    const buttons = options
      .map(([v, text]) => `<button type="button" class="cond-tab${v === current ? " is-active" : ""}" data-sg="${key}" data-value="${escapeHtml(v)}" aria-pressed="${v === current}">${escapeHtml(text)}</button>`)
      .join("");
    return `<div class="skin-seg" role="group" aria-label="${escapeHtml(label)}">${buttons}</div>`;
  },
  // fallback：このグラフが描けないときに開く表（グラフの id）
  _more(key, summary, body, fallback) {
    return `<details class="bowel-details skin-more" data-sg-open="${key}"${fallback ? ` data-sg-fallback="${fallback}"` : ""}${this._openSections[key] ? " open" : ""}><summary>${escapeHtml(summary)}</summary>${body}</details>`;
  },
  _table(head, rows) {
    return `<table class="skin-table"><thead><tr>${head.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${rows
      .map((r) => `<tr>${r.map((c) => `<td>${this._cellHtml(c)}</td>`).join("")}</tr>`)
      .join("")}</tbody></table>`;
  },
  // 件数は2行目に。{ main, sub } は、値の下に小さい補足を添える
  _cellHtml(c) {
    if (c && typeof c === "object") return `${escapeHtml(c.main)}<small>${escapeHtml(c.sub)}</small>`;
    return escapeHtml(c).replace(/（([^（）]*件[^（）]*)）/, "<small>（$1）</small>");
  },
  // title は観察目的、sub はグラフの名前（v36.7.0）
  _card(title, body, sub, id) {
    return `<section class="card skin-graph-card"${id ? ` id="${id}"` : ""}>${title ? `<p class="card-title">${escapeHtml(title)}</p>` : ""}${sub ? `<p class="skin-card-sub">${escapeHtml(sub)}</p>` : ""}${body}</section>`;
  },
  _note(text) {
    return `<p class="cond-note">${escapeHtml(text)}</p>`;
  },
  _canvas(id, label) {
    return `<div class="skin-chart"><canvas id="${id}" role="img" aria-label="${escapeHtml(label)}"></canvas><p class="cond-note" id="${id}-msg" hidden></p></div>`;
  },

  // ============ 画面 ============

  html(state, now) {
    this._pending = [];
    this._today = RecordLogic.ymd(now);
    const top = this.sub === "cycle" || this.sub === "summary" ? "cycle" : this.sub === "year" || this.sub === "care" ? this.sub : "trend";
    const tabs = this._seg("sub", [["trend", "推移"], ["cycle", "周期"], ["year", "年"], ["care", "ケア"]], top, "グラフの種類");
    const all = SkinGraphLogic.records(state, now);
    if (!all.length) return `${tabs}${this._card("", this._note("グラフにできる記録がありません。"))}`;
    const picker = this._sourceScope(state, all);
    state = this._viewState; // ここから先の集計とグラフは、選んだ測定元の記録だけを使う
    const body = this.sub === "care" ? this._careHistory(state, now) + this._care(state, now) : this.sub === "year" ? this._year(state) : this.sub === "compare" ? this._compare(state, now) : this.sub === "cycle" ? this._cycle(state, now) : this.sub === "summary" ? this._summary(state, now) : this._trend(state, now);
    return tabs + picker + body;
  },

  // どの測定元の記録を分析するかを決め、切り替えと注意書きを返す。違う測定元は一緒にしない。
  // 「不明」を分かる測定元に含めるのは、本人が確認したときだけ（保存しない）
  _sourceScope(state, records) {
    const U = SkinSources.UNKNOWN;
    const keys = SkinSources.keys(state, records);
    const selected = keys.includes(this.sourceKey) ? this.sourceKey : keys[0];
    const merged = this.sameSource && selected !== U && keys.includes(U);
    this._scope = { selected, keys, merged };
    this._viewState = SkinSources.scoped(state, selected, merged);
    const label = SkinSources.labelOfKey(state, selected);
    const buttons = keys.length > 1 ? `<p class="skin-group-title">測定元</p>${this._seg("sourceKey", keys.map((k) => [k, SkinSources.labelOfKey(state, k)]), selected, "測定元")}` : "";
    if (selected === U) return buttons + this._note(keys.length > 1 ? "測定元が不明の記録だけを表示しています。測り方が違う記録が混ざっている場合、値は比べられません。" : SKIN_SOURCE_NOTE);
    let extra = "";
    if (keys.includes(U)) {
      extra = merged
        ? `<button type="button" class="btn-text" data-sg="sameSource" data-value="">不明の記録を含めるのをやめる</button>`
        : `<button type="button" class="btn-text" data-sg="sameSource" data-value="yes">不明の記録も同じ測定元として含める（保存しません）</button>`;
    }
    const note = merged ? `測定元「${label}」と不明の記録を、同じ測定元として表示しています。` : `測定元「${label}」の記録だけを表示しています。違う測定元の値は比べません。`;
    return buttons + this._note(note) + extra;
  },

  _filterState(state, now) {
    return SkinGraphLogic.filtered(state, now, { range: this.range, phase: this.phase, season: this.season });
  },
  _emptyText(f) {
    return f.filtering ? "この条件の記録はありません。" : "この期間の記録はありません。";
  },
  _clearButton(f) {
    return f.filtering ? `<button type="button" class="btn-secondary skin-wide" data-sg="clear" data-value="1">条件を外す</button>` : "";
  },

  _latestCard(state, now) {
    const { last, prev, count } = SkinGraphLogic.latestPair(state, now);
    const diff = (key, unit = "") => {
      const d = SkinGraphLogic.diff(last, prev, key);
      return d === null ? "" : `<small>前回より ${SkinGraphLogic.signed(d)}${unit}</small>`;
    };
    const small = (key, label) => `<div><small>${label}</small><b>${escapeHtml(this._val(last[key]))}</b>${diff(key)}</div>`;
    return this._card(
      `最新 ${this._ymdLabel(last.date)}`,
      `<div class="skin-hero"><div><small>肌スコア</small><b>${escapeHtml(this._val(last.total))}</b>${diff("total")}</div>
        <div><small>肌年齢</small><b>${escapeHtml(this._val(last.skinAge))}</b>${diff("skinAge", "歳")}</div></div>
       <div class="skin-stats">${small("suibun", "水分")}${small("kime", "キメ")}<div><small>記録</small><b>${count}件</b></div></div>
       ${prev ? this._note(`前回は ${this._ymdLabel(prev.date)} の記録です。`) : ""}`
    );
  },

  // 今回の注目ポイント。該当が無ければ、枠そのものを出さない
  _pointsCard(state, now) {
    const { date, points } = SkinGraphLogic.attentionPoints(state, now);
    if (!points.length) return "";
    const toggle = (value, text) => `<button type="button" class="btn-secondary skin-wide" data-sg="sameSource" data-value="${value}">${text}</button>`;
    const unknown = this._scope.selected === SkinSources.UNKNOWN;
    if (unknown && !this.sameSource) {
      return this._card(
        "今回の注目ポイント",
        `${this._note("測定元が確認できないため、前回との差や最高・最低などは、自動では取り上げていません。推移のグラフは、そのまま見られます。")}
         ${this._note("これまでの肌の記録が、すべて同じ診断・同じ機器のものなら、下のボタンで表示できます。この確認は保存しません。")}
         ${toggle("yes", "同じ測定元の記録として見る")}`
      );
    }
    const items = points
      .map((p) => {
        const unit = p.key === "skinAge" ? "歳" : "";
        const diff = p.diff === null ? "直前の記録に値がありません" : `前回より ${SkinGraphLogic.signed(p.diff)}${unit}（${p.days}日あき）`;
        return `<li><p class="skin-point-head"><span>${escapeHtml(p.label)}</span><b>${escapeHtml(this._val(p.value))}${unit}</b></p>
          <p class="cond-note">${escapeHtml(diff)}</p>${p.reasons.map((r) => `<p class="cond-note">理由：${escapeHtml(r)}</p>`).join("")}
          <button type="button" class="btn-text" data-sg-go="${p.go}" data-key="${p.key}">${p.go === "cycle" ? "周期の比較を見る" : "推移のグラフを見る"}</button></li>`;
      })
      .join("");
    return this._card("今回の注目ポイント", `<ul class="skin-points">${items}</ul>${this._note("数値の差や記録上の位置だけで選んでいます。良し悪しや異常の判定ではありません。")}${unknown ? `${this._note("「同じ測定元の記録」という確認にもとづいて表示しています。")}${toggle("", "取り上げるのをやめる")}` : ""}`, `${this._ymdLabel(date)} の記録から、最大${SkinGraphLogic.POINT_MAX}件`);
  },

  _trend(state, now) {
    const f = this._filterState(state, now);
    const preset = SkinGraphLogic.PRESETS.find((p) => p[0] === this.preset);
    const field = preset ? null : SKIN_FIELDS.find((x) => x.key === this.preset);
    const chosen = preset || (field ? null : SkinGraphLogic.PRESETS[0]);
    const keys = chosen ? chosen[2] : [field.key];
    const name = chosen ? chosen[1] : field.label;
    const purpose = SkinGraphLogic.PURPOSES[chosen ? chosen[0] : field.key];
    const unit = SkinGraphLogic.unitOf(keys[0]); // 組は0〜100の点だけ。肌年齢は1項目でだけ出る
    const label = (k) => SkinLogic.fieldOf(k).label;
    const valued = keys.map((k) => f.list.filter((e) => SkinGraphLogic.isNum(e[k])).length);
    const hasValue = valued.some((n) => n > 0);
    let chart;
    if (!f.list.length) chart = `${this._note(this._emptyText(f))}${this._clearButton(f)}`;
    else if (!hasValue) chart = this._note(`対象の記録${f.list.length}件に、選んだ項目の値がありません。ほかの項目を選ぶと見られます。`);
    else {
      chart = this._canvas("skin-chart-trend", `肌の推移（${name}）`);
      if (valued.some((n) => n < f.list.length)) chart += this._note(`対象の記録${f.list.length}件のうち、値がある件数：${keys.map((k, i) => `${label(k)} ${valued[i]}件`).join("／")}`);
      const care = typeof CareAnalysisUI !== "undefined" ? CareAnalysisUI.marks(state, f.firstDate, f.list[0].date, f.list[f.list.length - 1].date) : null;
      if (care) chart += CareAnalysisUI.legend(this, care);
      this._pending.push({ id: "skin-chart-trend", draw: () => this._drawTrend(state, now, f, keys, care) });
    }
    const last = f.list[f.list.length - 1];
    let comment = "";
    if (chosen && last) comment = this._note(`${this._ymdLabel(last.date)}　${keys.map((k) => `${label(k)} ${this._val(last[k])}`).join("　")}`);
    else if (field && hasValue) comment = this._singleStats(state, now, f, field);
    const options = (list, current) => list.map(([v, t]) => `<option value="${v}"${v === current ? " selected" : ""}>${escapeHtml(t)}</option>`).join("");
    const phaseList = [["", "すべて"]].concat([...SkinGraphLogic.PHASES, "unknown"].map((p) => [p, `${SKIN_PHASE_LABELS[p]} ${f.phaseCounts[p] || 0}件`]));
    const seasonList = [["", "すべて"]].concat(Object.entries(SkinLogic.SEASON_LABELS).map(([k, t]) => [k, `${t} ${f.seasonCounts[k] || 0}件`]));
    const itemList = [["", "1項目を選ぶ…"]].concat(SKIN_FIELDS.map((x) => [x.key, x.label]));
    const filter = `<div class="skin-grid skin-grid-2">
        <label class="form-field"><span>フェーズ</span><select data-sg-select="phase">${options(phaseList, this.phase)}</select></label>
        <label class="form-field"><span>季節</span><select data-sg-select="season">${options(seasonList, this.season)}</select></label>
      </div>
      ${this._seg("axis", [["date", "日付"], ["day", "最初の記録からの日数"]], this.axis, "横軸")}
      ${this._note("件数は、選んでいる期間内の数です。絞り込み中は、点だけを出します。")}`;
    const rows = [...f.list].reverse().slice(0, 8).map((e) => [this._short(e.date), ...keys.map((k) => this._val(e[k]))]);
    const season = SkinGraphLogic.seasonSummary(state, now).map((s) => [SkinLogic.SEASON_LABELS[s.season], `${s.count}件`, this._stat(s.total), this._stat(s.structure), this._stat(s.surface)]);
    return (
      this._latestCard(state, now) +
      this._pointsCard(state, now) +
      this._card(
        purpose,
        `${this._seg("range", SkinGraphLogic.RANGES, this.range, "期間")}
         ${this._seg("preset", SkinGraphLogic.PRESETS.map((p) => [p[0], p[1]]), this.preset, "項目の組")}
         <label class="form-field skin-analysis"><span>1項目ずつ見る</span><select data-sg-select="preset">${options(itemList, field ? field.key : "")}</select></label>
         ${chart}
         ${comment}
         ${this._more("filter", `絞り込みと横軸（いま ${f.list.length}件／全${f.total}件）`, filter)}
         ${this._more("table", "数値の表", `${this._table(["日付", ...keys.map(label)], rows)}${this._note("新しい順に8件です。続きは「一覧」で見られます。")}`, "skin-chart-trend")}
         ${this._more("season", "季節別のまとめ", `${this._table(["季節", "記録", "肌スコア", "構造", "表面"], season)}${this._note("全期間の記録を、すべての年を合わせて平均しています。冬は12〜2月です。")}`)}
         ${this._more("help", "グラフの見方", this._note("淡い桜色の帯は、記録した月経の期間です（終了日が無い回は今日まで）。項目ごとに点の形も変えています。30日を超えて空いた所と、値が空の所は、線で結びません。未来の日付の記録は入れません。") )}`,
        `推移｜${name}（${unit}）・${this._conditionText(f.list.length)}`,
        "sg-trend-card"
      ) +
      `<button type="button" class="btn-secondary skin-wide" data-sg="sub" data-value="compare">くわしい比較</button>`
    );
  },

  // 1項目の短いまとめ。前回は「直前の記録」で、値が無ければさかのぼらない
  _singleStats(state, now, f, field) {
    const key = field.key;
    const unit = key === "skinAge" ? "歳" : "";
    const have = f.list.filter((e) => SkinGraphLogic.isNum(e[key]));
    const latest = have[have.length - 1];
    const all = SkinGraphLogic.records(state, now);
    const i = all.findIndex((e) => e.id === latest.id);
    const d = SkinGraphLogic.diff(latest, i > 0 ? all[i - 1] : null, key);
    const avg = SkinGraphLogic.mean(have.map((e) => e[key]));
    return `<div class="skin-stats"><div><small>最新 ${this._short(latest.date)}</small><b>${escapeHtml(this._val(latest[key]))}${unit}</b></div>
      <div><small>前回より</small><b>${d === null ? "—" : `${SkinGraphLogic.signed(d)}${unit}`}</b></div>
      <div><small>期間の平均</small><b>${escapeHtml(this._val(avg.avg))}${unit}</b></div></div>
      ${this._note(`値がある記録 ${avg.n}件${avg.n <= SkinGraphLogic.FEW ? "（少ない）" : ""}`)}`;
  },

  _periodBands(state, now, first) {
    return SkinGraphLogic.periodRanges(state, now).map((p) => ({
      from: CycleLogic._diffDays(first, p.from) - 0.5,
      to: CycleLogic._diffDays(first, p.to) + 0.5,
      color: SKIN_BAND_COLORS.menstrual,
    }));
  },

  _conditionText(count) {
    const range = SkinGraphLogic.RANGES.find((r) => r[0] === this.range)[1];
    const phase = this.phase ? SKIN_PHASE_LABELS[this.phase] : "すべて";
    const season = this.season ? SkinLogic.SEASON_LABELS[this.season] : "すべて";
    return `期間 ${range}／フェーズ ${phase}・季節 ${season}／${count}件`;
  },

  _compare(state, now) {
    const analysis = SkinGraphLogic.ANALYSES.find((a) => a.id === this.analysis) || SkinGraphLogic.ANALYSES[0];
    const options = SkinGraphLogic.ANALYSES.map((a) => `<option value="${a.id}"${a.id === analysis.id ? " selected" : ""}>${escapeHtml(a.label)}</option>`).join("");
    const head =
      `<button type="button" class="btn-text skin-sub-back" data-sg="sub" data-value="trend">‹ 推移にもどる</button>` +
      `<label class="form-field skin-analysis"><span>くらべる内容</span><select data-sg-select="analysis">${options}</select></label>`;
    return head + (analysis.id === "scatter" ? this._scatter(state, now) : this._lines(state, now, analysis));
  },

  // 部位差・攻めと守り・進捗×変化・時間×変化・構造改善。横は最初の記録からの日数
  _lines(state, now, analysis) {
    const f = this._filterState(state, now);
    const switchable = analysis.id === "structure";
    const delta = analysis.kind === "delta" || (switchable && this.structMode === "d");
    const keys = analysis.keys;
    const label = (k) => SkinLogic.fieldOf(k).label;
    // 前回差は全記録で計算してから、条件に合う記録（後の記録で選ぶ）だけを残す
    let rows = f.list;
    if (delta) {
      const ids = new Set(f.list.map((e) => e.id));
      rows = SkinGraphLogic.changes(state, keys, now).filter((c) => ids.has(c.id));
    }
    const valued = keys.map((k) => rows.filter((r) => SkinGraphLogic.isNum(r[k])).length);
    const counts = keys.map((k, i) => `${label(k)} ${valued[i]}件${valued[i] && valued[i] <= SkinGraphLogic.FEW ? "（少ない）" : ""}`).join("／");
    let body;
    if (!f.list.length) body = `${this._note(this._emptyText(f))}${this._clearButton(f)}`;
    else if (!valued.some((n) => n > 0)) body = this._note(delta ? "前回との差を出せる記録がありません。" : `対象の記録${f.list.length}件に、この内容の項目の値がありません。`) + this._clearButton(f);
    else {
      body = this._canvas("skin-chart-lines", `${analysis.label}${delta ? "（前回との差）" : ""}。横は最初の記録からの日数`);
      if (delta) body += this._note(`差を出せた件数：${counts}`);
      else if (valued.some((n) => n < f.list.length)) body += this._note(`対象の記録${f.list.length}件のうち、値がある件数：${counts}`);
      const bands = analysis.id === "time" ? this._periodBands(state, now, f.firstDate) : [];
      this._pending.push({ id: "skin-chart-lines", draw: () => this._drawLines(f, rows, keys, delta, bands) });
      const phaseColumn = analysis.id === "time";
      const byId = new Map(f.list.map((e) => [e.id, e]));
      const table = [...rows].reverse().map((r) => {
        const date = delta ? { main: this._short(r.date), sub: r.prevDate ? `前回 ${this._short(r.prevDate)}・${r.days}日` : "前の記録なし" } : this._short(r.date);
        const values = keys.map((k) => (delta ? (r[k] === null ? "—" : SkinGraphLogic.signed(r[k])) : this._val(r[k])));
        if (!phaseColumn) return [date, ...values];
        return [date, ...values, SKIN_PHASE_SHORT[SkinLogic.resolve(state, byId.get(r.id), now).phase] || "不明"];
      });
      const tableHead = ["日付", ...keys.map((k) => (delta ? `${label(k)}の差` : label(k))), ...(phaseColumn ? ["フェーズ"] : [])];
      body += this._more("linesTable", "数値の表", `${this._table(tableHead, table)}${this._note("新しい順に並べています。")}`, "skin-chart-lines");
    }
    const notes = ["横は、最初の記録からの日数です。期間と条件は「推移」で変えられます。30日を超えて空いた所と、値が空の所は、線で結びません。"];
    if (delta) notes.push("差は、全部の記録を日付順に並べた直前の1件との差です。条件は後の記録で選ぶので、前の記録は条件の外のことがあります。最初の記録は差がありません。");
    if (f.filtering) notes.push("絞り込み中は、点だけを出します。");
    if (analysis.id === "time") notes.push("淡い桜色の帯は、記録した月経の期間です。");
    return this._card(
      SKIN_ANALYSIS_PURPOSE[analysis.id],
      `${switchable ? this._seg("structMode", [["", "値"], ["d", "前回差"]], this.structMode, "表示のしかた") : ""}
       ${this._note(this._conditionText(f.list.length))}
       ${body}
       ${notes.map((n) => this._note(n)).join("")}`,
      `${analysis.label}｜指標 ${keys.map(label).join("・")}（0〜100点${delta ? "の差" : ""}）`
    );
  },

  // 年ごとの比較（部品は ui-yearly.js。肌の指定は yearly-specs.js の SkinYearly）
  _year(state) {
    const html = typeof YearlyUI !== "undefined" ? YearlyUI.html(SkinYearly.group, state, this._today) : "";
    return this._card("年ごとに見ると、どう違う？", html || this._note("年ごとに比べられる記録がありません。"), "指標ごとの月平均。比べる年は、下で選びます。");
  },

  // ケア履歴からの案内と前後比較（v36.7.5。表示は ui-care-analysis.js）
  _careHistory(state, now) {
    return typeof CareAnalysisUI !== "undefined" ? CareAnalysisUI.coachCard(this, state, now) + CareAnalysisUI.compareCard(this, state, now) : "";
  },

  // ケア：プラセンタ前後の肌（参考）。計算は care-logic.js
  _care(state, now) {
    const s = CareLogic.summary(state, now);
    const title = "プラセンタ前後の肌（参考）";
    if (!s.dayCount) return this._card("投与の前後で、肌の値はどう並ぶ？", this._note("プラセンタの記録がありません。"), title);
    const few = (n) => (n && n <= SkinGraphLogic.FEW ? "（少ない）" : "");
    const num = (v) => (v === null ? "—" : String(SkinGraphLogic.round1(v)));
    const signed = (v) => (v === null ? "—" : SkinGraphLogic.signed(v));
    const m = s.missing;
    const reasons = [
      [m.noBefore, "前の14日に、比べられる肌の記録が無い"],
      [m.noAfter, "後の14日に、比べられる肌の記録が無い"],
      [m.tooSoon, "投与から14日たっていない"],
      [m.noTotal, "肌スコアが前後の両方にそろわない"],
    ]
      .filter(([n]) => n)
      .map(([n, t]) => `${t} ${n}日`)
      .join("／");

    let body = this._note("投与の前後14日の肌の記録を並べた平均です。1回ごとの投与の効果は、この表からは判定できません。");
    body += this._note("投与した日と同じ日の肌の記録は、打つ前か後か分からないので比べていません。");
    if (!s.pairCount) {
      body += this._note(m.noTotal ? "肌スコアを前後で比べられる投与はまだありません。" : "前後の両方に、比べられる肌の記録がある投与はまだありません。");
      if (reasons) body += this._note(`投与した日 ${s.dayCount}日の内訳：${reasons}`);
    } else {
      // 別の投与を挟まない組の数で表示を分ける（全部 / 一部 / なし）。同じ日の扱いは変えない
      const clean = s.clean.pairCount;
      const mode = clean === s.pairCount ? "all" : clean ? "part" : "none";
      const stats = (t) => `<div class="skin-stats"><div><small>投与の前</small><b>${num(t.before)}</b></div><div><small>投与の後</small><b>${num(t.after)}</b></div><div><small>差</small><b>${signed(t.diff)}</b></div></div>`;
      const itemTable = (items) => this._table(["項目", "前", "後", "差"], items.map((i) => [{ main: i.label, sub: `${i.n}組${few(i.n)}` }, num(i.before), num(i.after), signed(i.diff)]));
      const phaseTable = (phases) => this._table(["フェーズ", "組", "肌スコアの差"], phases.map((p) => [SKIN_PHASE_LABELS[p.phase], `${p.n}組`, p.diff === null ? "記録が少ない" : signed(p.diff)]));
      const itemNote = this._note("組数は項目ごとに違います。肌スコアが無い組も、値のある項目は入れています。");
      const phaseNote = this._note(`${CareLogic.PHASE_MIN}組未満の区分は、差を出しません。`);
      const counts =
        this._note(`使った肌の記録 ${s.usedCount}件（うち2回以上 ${s.reusedCount}件／最も多い記録は ${s.maxUse}回／前と後の両方 ${s.bothSidesCount}件）`) +
        this._note(`期間が別の投与と重なる組 ${s.overlap}組`) +
        this._note(`間に別の投与がある組 ${s.between}組`) +
        this._note("同じ記録は、使った回数だけ平均に入ります。差は、丸める前の値で計算しています。");
      const excluded = reasons ? this._note(`肌スコアの比較に入らなかった日：${reasons}`) : "";
      // 同じ記録を複数の組で使うと、組の数は独立した比較の回数ではない
      const notIndependent = s.reusedCount ? this._note("同じ肌の記録を複数の組で使っているため、組の数は、別々に比べた回数ではありません。") : "";

      if (mode === "all") {
        body += stats(s.total);
        body += this._note(`肌スコアの平均。比べた組 ${s.pairCount}組${few(s.pairCount)}（投与した日 ${s.dayCount}日のうち）`);
        body += counts + excluded;
      } else if (mode === "part") {
        body += `<p class="skin-care-head">別の投与を挟まない組</p>${stats(s.clean.total)}`;
        body += this._note(`肌スコアの平均。比べた組 ${s.pairCount}組のうち、別の投与を挟まない ${clean}組${few(clean)}です。対象の投与日：${[...s.clean.days].reverse().map((d) => this._short(d)).join("、")}`);
        body += this._note(`挟まない組どうしでは、同じ肌の記録を使い回しません。${s.clean.overlap ? `ただし ${s.clean.overlap}組は、前後14日の期間が別の投与と重なります。` : ""}この差も、投与の効果を示すものではありません。`);
        body += `<p class="skin-care-head">全部の組（別の投与を挟む組を含む）</p>${stats(s.total)}`;
        body += this._note(`肌スコアの平均。${s.pairCount}組${few(s.pairCount)}（投与した日 ${s.dayCount}日のうち）。うち ${s.between}組は別の投与を挟んでいるため、この差は投与の前後の違いとしては読めません。`);
        body += notIndependent + counts + excluded;
      } else {
        body += this._note(`比べた組 ${s.pairCount}組は、すべて別の投与を挟んでいます（前の記録が別の投与の後の場合を含みます）。投与の前後の違いとしては読めないため、前後の差はここに出しません。`);
        body += this._note("肌の記録は、下の「投与からの日数別」で見られます。");
        body += excluded;
      }

      if (mode === "none") {
        body += this._more(
          "careReference",
          "参考の数値（別の投与を挟む組）",
          this._note("投与の前後の違いを示す数字ではありません。肌スコアの平均です。") +
            stats(s.total) +
            this._note(`比べた組 ${s.pairCount}組${few(s.pairCount)}（投与した日 ${s.dayCount}日のうち）`) +
            notIndependent +
            counts +
            `<p class="skin-care-head">項目別の差</p>${itemTable(s.items)}${itemNote}` +
            `<p class="skin-care-head">投与した日のフェーズ別</p>${phaseTable(s.phases)}${phaseNote}`
        );
      }
      const usedRows = [...s.used].reverse().map((u) => [this._short(u.entry.date), `${u.before}回`, `${u.after}回`]);
      body += this._more("careUsed", "使った肌の記録", this._table(["日付", "前に使った", "後に使った"], usedRows));
      if (s.between) {
        const pairRows = [...s.rows].reverse().map((r) => [this._short(r.day), this._short(r.before), this._short(r.after), r.between ? "挟む" : "なし"]);
        body += this._more("carePairs", "組ごとの内訳", this._table(["投与日", "前の記録", "後の記録", "別の投与"], pairRows));
      }
      if (mode === "all") {
        body += this._more("careItems", "項目別の差", `${itemTable(s.items)}${itemNote}`);
        body += this._more("carePhase", "投与した日のフェーズ別", `${phaseTable(s.phases)}${phaseNote}`);
      } else if (mode === "part") {
        body += this._more("careItems", "項目別の差", `<p class="skin-care-head">別の投与を挟まない組</p>${itemTable(s.clean.items)}<p class="skin-care-head">全部の組</p>${itemTable(s.items)}${itemNote}`);
        body += this._more("carePhase", "投与した日のフェーズ別", `<p class="skin-care-head">別の投与を挟まない組</p>${phaseTable(s.clean.phases)}<p class="skin-care-head">全部の組</p>${phaseTable(s.phases)}${phaseNote}`);
      }
    }
    const rules = [
      "投与した日の前14日以内でいちばん近い記録と、後14日以内の最初の記録を1組にします。同じ日に投与の記録が複数あっても1日と数えます。",
      "期間が重なる組は、投与の間隔が28日以下の別の投与がある組です。",
      "間に別の投与がある組は、前の記録から後の記録までの間、または前の記録の前14日以内に、別の投与がある組です。",
      "「別の投与を挟む組」は、間に別の投与がある組です。すべての組がそうなら、前後の差は主な表示に出しません。",
      "肌は周期や季節でも変わります。投与の間隔が短いと、前後の違いを投与ごとに分けることはできません。",
    ];
    body += this._more("careRules", "比べ方", rules.map((t) => this._note(t)).join(""));

    const d = CareLogic.daysSince(state, now);
    const binRows = d.bins.map((b) => [b.label, b.n ? `${b.n}件${few(b.n)}` : "記録なし", num(b.avg)]);
    let since = this._table(["直近の投与から", "記録", "肌スコア"], binRows);
    since += this._note("肌の記録を、直近の投与からの日数で1回ずつ数えた平均です。別々の記録の平均なので、線では結びません。");
    if (d.beforeFirst) since += this._note(`最初の投与より前の記録 ${d.beforeFirst}件は入れていません。`);
    if (d.noValue) since += this._note(`肌スコアが無い記録 ${d.noValue}件は入れていません。`);
    return this._card("投与の前後で、肌の値はどう並ぶ？", body, title) + this._card("投与からの日数別", since);
  },

  _scatter(state, now) {
    const f = this._filterState(state, now);
    const points = f.list.filter((e) => SkinGraphLogic.isNum(e.suibun) && SkinGraphLogic.isNum(e.total));
    if (points.length) this._pending.push({ id: "skin-chart-scatter", draw: () => this._drawScatter(points) });
    let body;
    if (points.length) {
      const rows = [...points].reverse().map((e) => [this._short(e.date), this._val(e.suibun), this._val(e.total)]);
      body = `${this._canvas("skin-chart-scatter", "水分と肌スコアの散布図")}
        ${points.length < f.list.length ? this._note(`対象の記録${f.list.length}件のうち、水分と肌スコアの両方があるのは${points.length}件です。`) : ""}
        ${this._more("scatterTable", "数値の表（水分と肌スコア）", `${this._table(["日付", "水分", "肌スコア"], rows)}${this._note("グラフの点と同じ記録を、新しい順に並べています。")}`, "skin-chart-scatter")}`;
    } else if (f.list.length) body = this._note(`対象の記録${f.list.length}件に、水分と肌スコアの両方がある記録はありません。`) + this._clearButton(f);
    else body = `${this._note(this._emptyText(f))}${this._clearButton(f)}`;
    return this._card(
      SKIN_ANALYSIS_PURPOSE.scatter,
      `${this._note(this._conditionText(points.length))}
       ${body}
       ${this._note("横は水分、縦は肌スコアです。期間と条件は「推移」で変えられます。")}`,
      "水分×肌スコア｜指標 水分・肌スコア（0〜100点）"
    );
  },

  _cycle(state, now) {
    const today = RecordLogic.ymd(now);
    const auto = SkinLogic.auto(state, today, now);
    const position = auto.day === null ? "月経の記録がありません。" : `今日は Day ${auto.day}・${SKIN_PHASE_LABELS[auto.phase]}（記録からの計算・推定を含みます）`;
    const summary = SkinGraphLogic.phaseSummary(state, now);
    const head = this._card(
      "",
      `${this._note(position)}<button type="button" class="btn-secondary skin-wide" data-sg="sub" data-value="summary">周期のまとめ</button>
       ${this._note("周期Day・フェーズは月経の記録から、表示のたびに計算します。月経の記録を直すと変わります。")}`
    );
    return head + this._currentCard(state, now) + this._phaseCard(summary) + this._overlayCard(state, now, summary);
  },

  // 今の周期の実測と、今の周期を除いた同じ時期の平均。未測定は空欄
  _currentCard(state, now) {
    const field = SKIN_FIELDS.find((x) => x.key === this.compareKey) || SKIN_FIELDS[0];
    const c = SkinGraphLogic.currentCycleCompare(state, now, field.key);
    const title = "今の周期は、いつもの同じ時期と違う？";
    const sub = `今の周期と過去の平均｜${field.label}（${SkinGraphLogic.unitOf(field.key)}）`;
    if (c.status === "noCycle") return this._card(title, this._note("月経の記録がないため、周期の比較は出しません。推移などのほかのグラフは、そのまま見られます。"), sub, "sg-cycle-compare");
    const select = `<label class="form-field skin-analysis"><span>項目</span><select data-sg-select="compareKey">${SKIN_FIELDS.map((x) => `<option value="${x.key}"${x.key === field.key ? " selected" : ""}>${escapeHtml(x.label)}</option>`).join("")}</select></label>`;
    const stat = (s) => (s.n ? `${SkinGraphLogic.round1(s.avg)}（${s.n}件）` : "");
    const past = (p) => (p.past.n ? { main: `${SkinGraphLogic.round1(p.past.avg)}`, sub: `${p.past.n}件${p.pastCycles ? `・${p.pastCycles}周期` : ""}` } : "");
    const rows = c.phases.map((p) => [
      SKIN_PHASE_LABELS[p.phase],
      p.current.n && p.estimated ? { main: `${SkinGraphLogic.round1(p.current.avg)}`, sub: `${p.current.n}件・推定の区分` } : stat(p.current),
      past(p),
      p.diff !== null ? SkinGraphLogic.signed(p.diff) : p.short ? "記録不足" : "",
    ]);
    const records = [...c.records].reverse().map((r) => [
      this._short(r.date),
      r.day === null ? "" : `${r.day}`,
      `${SKIN_PHASE_LABELS[r.phase] || "不明"}${r.estimated ? "（推定）" : r.manual ? "（手で直した値）" : ""}`,
      r.value === null ? "" : `${r.value}`,
    ]);
    return this._card(
      title,
      `${select}
       ${this._scope.selected === SkinSources.UNKNOWN ? this._note(SKIN_SOURCE_NOTE) : ""}
       ${this._note(`今の周期：${this._ymdLabel(c.start)} 開始`)}
       ${this._table(["時期", "今の周期", "過去の平均", "差"], rows)}
       ${records.length ? this._table(["日付", "Day", "区分", "実測値"], records) : this._note("今の周期の肌の記録はまだありません。")}
       ${this._note(`過去の平均に、今の周期は入れていません。過去の記録が${SkinGraphLogic.POINT_MIN_PAST}件未満の時期は、差を出しません。測っていない所は空欄です。`)}`,
      sub,
      "sg-cycle-compare"
    );
  },

  _phaseCard(s) {
    if (!s.classified) return this._card("周期の時期で違いはある？", this._note(`区分できる記録がありません（区分が不明 ${s.unknown}件）。`), "フェーズ別の肌");
    const diff = this.phaseDiff === "d";
    const detail = this.phaseSet === "detail";
    const items = detail ? SkinGraphLogic.DETAIL : SkinGraphLogic.METRICS;
    const hasValue = s.phases.some((p) => items.some(([k]) => p.stats[k].n));
    if (hasValue) this._pending.push({ id: "skin-chart-phase", draw: () => this._drawPhase(s, diff, items) });
    const lines = [s.phases.map((p) => `${SKIN_PHASE_LABELS[p.phase]} ${p.count}件${p.count && p.count <= SkinGraphLogic.FEW ? "（少ない）" : ""}`).join("／")];
    if (s.estimated) lines.push(`うち推定の長さで区分 ${s.estimated}件（後で区分が変わることがあります）。`);
    if (s.manual) lines.push(`うち手で直した値で区分 ${s.manual}件。`);
    if (s.unknown) lines.push(`区分が不明の${s.unknown}件は、フェーズ別には入れていません。`);
    s.openNotes.forEach((n) => lines.push(`終了日が未記録のため、${this._md(n.startDate)} 以降は月経期として数えています（${n.count}件）。`));
    if (diff) {
      const base = items.map(([k, t]) => `${t} ${this._stat(s.overall[k])}`).join("／");
      lines.push(`差の基準（全記録の平均）：${base}${s.unknown ? `。区分が不明の${s.unknown}件を含みます` : ""}。`);
    }
    const rows = s.phases.map((p) => [`${SKIN_PHASE_LABELS[p.phase]} ${p.count}件`, ...items.map(([k]) => this._stat(p.stats[k]))]);
    const how = detail ? "値のある記録だけで平均します。" : "構造はシワ・キメ・弾力・毛穴、表面は水分・くすみ、ハリは上顔・下顔の平均です。シミはどの平均にも入りません。値のある項目だけで平均します。";
    return this._card(
      "周期の時期で違いはある？",
      `${this._seg("phaseSet", [["", "4つの指標"], ["detail", "シワ・キメ"]], this.phaseSet, "指標")}
       ${this._seg("phaseDiff", [["", "平均"], ["d", "全期間の平均との差"]], this.phaseDiff, "表示のしかた")}
       ${hasValue ? this._canvas("skin-chart-phase", "フェーズ別の平均") : this._note(`区分できる記録に、${items.map((m) => m[1]).join("・")}の値がありません。`)}
       ${lines.map((l) => this._note(l)).join("")}
       ${this._more("phaseTable", "数値の表と平均の求め方", `${this._table(["フェーズ", ...items.map((m) => m[1])], rows)}${this._note(how)}`, "skin-chart-phase")}`,
      `フェーズ別の肌｜${items.map((m) => m[1]).join("・")}（0〜100点）・全記録の平均（今の周期を含む）`
    );
  },

  _overlayCard(state, now, summary) {
    const diff = this.overlayDiff === "d";
    const o = SkinGraphLogic.overlay(state, now, { metric: this.metric, count: this.count, diff });
    const bands = SkinGraphLogic.overlayBands(state);
    if (!o.cycleCount && !summary.classified && !o.excludedCycles && !o.beyond) return "";
    const metrics = SkinGraphLogic.METRICS.concat(SkinGraphLogic.DETAIL);
    const metricLabel = metrics.find((m) => m[0] === this.metric)[1];
    const drawable = o.cycleCount && o.valueCount;
    if (drawable) this._pending.push({ id: "skin-chart-overlay", draw: () => this._drawOverlay(o, bands, diff) });
    const lines = [];
    if (o.cycleCount) {
      lines.push(`対象：${o.cycleCount}周期（開始 ${this._ymdLabel(o.fromStart)}〜${this._ymdLabel(o.toStart)}）・${o.recordCount}件（今の周期 ${o.currentCount}件）`);
      const want = this.count === "all" ? 0 : Number(this.count);
      if (want && o.cycleCount < want) lines.push(`条件に合う周期は、いま${o.cycleCount}回です。`);
    }
    if (drawable && o.valueCount < o.recordCount) lines.push(`${o.recordCount}件のうち、${metricLabel}の値があるのは${o.valueCount}件です。値のない記録は、点にも平均にも入れていません。`);
    if (o.hasCurrentCycle && !o.currentCount) {
      if (o.currentBeyond) lines.push(`今の周期の記録${o.currentBeyond}件は Day 45 より後のため、グラフの範囲外です。`);
      else if (o.currentExcluded) lines.push(`今の周期の記録${o.currentExcluded}件は、周期の長さが20〜45日の外のため入れていません。`);
      else lines.push("今の周期の記録はまだありません。");
    }
    if (o.excludedCycles) lines.push(`長さが20〜45日の外の周期${o.excludedCycles}回（${o.excludedRecords}件）は入れていません。記録は変えていません。`);
    if (o.beyond) lines.push(`Day 45 より後の${o.beyond}件は、グラフに入れていません。`);
    if (o.noCycle) lines.push(`周期Dayが分からない${o.noCycle}件は、入れていません。`);
    if (diff && o.omitted) lines.push(`件数が足りない区分の${o.omitted}件は、点を出していません。`);
    // 背景の説明は、グラフを出すときだけ
    if (drawable) {
      if (bands.reason === "noEstimate") lines.push("周期の長さを推定できないため、背景の帯は描いていません。");
      else if (bands.reason === "outOfRange") lines.push("推定の長さが20〜45日の外のため、背景の帯は描いていません。");
      else {
        lines.push(`背景は、推定の長さ${bands.length}日で描いた目安です（周期ごとの長さは違います）。`);
        if (bands.menstrual === null) lines.push("月経の日数がそろわないため、月経期と卵胞期の帯は描いていません。");
        else lines.push(`月経期の帯は、直近3回の日数の中央値（${bands.menstrual}日）で描いた目安です。各周期の実際の期間ではありません。`);
      }
    }
    const binRows = o.bins.map((b) => [`${b.from}〜${b.to}日目`, b.n ? `${b.n}件・${b.cycles}周期` : "記録なし", b.n ? this._val(b.avg) : "—"]);
    let chart = this._note("重ねられる周期の記録がありません。");
    if (drawable) chart = this._canvas("skin-chart-overlay", "周期の重ね合わせ。横は周期Day");
    else if (o.cycleCount) chart = this._note(`対象の記録${o.recordCount}件に、${metricLabel}の値がないため、グラフは出せません。ほかの項目を選ぶと見られます。`);
    return this._card(
      "周期ごとの動きは似ている？",
      `${this._seg("metric", metrics, this.metric, "項目")}
       ${this._seg("overlayDiff", [["", "値"], ["d", "4日ごとの平均との差"]], this.overlayDiff, "表示のしかた")}
       ${chart}
       ${lines.map((l) => this._note(l)).join("")}
       ${binRows.length ? this._more("bins", "平均に使った件数と平均値", this._table(["周期 Day", "件数・周期数", `${metricLabel}の平均`], binRows), "skin-chart-overlay") : ""}
       ${this._more("count", `重ねる周期の数（いま ${SkinGraphLogic.OVERLAY_COUNTS.find((c) => c[0] === this.count)[1]}）`, `${this._seg("count", SkinGraphLogic.OVERLAY_COUNTS, this.count, "重ねる周期の数")}${this._note("長さが条件に合い、記録のある周期を、新しい順に数えます。")}`)}
       ${this._more("rules", "区分と平均の決まり", this._note("背景の色は、左から月経期・卵胞期・排卵期（目安）・黄体前期・黄体後期です。測定が毎日ではないため、平均は Day 1〜4、5〜8 のように4日ごとにまとめています。記録のない区分は点を出さず、0にはしません。"))}`,
      `周期の重ね合わせ｜${metricLabel}（0〜100点${diff ? "の差" : ""}）・横は周期Day`
    );
  },

  _summary(state, now) {
    const s = SkinGraphLogic.cycleSummary(state, now);
    const back = `<button type="button" class="btn-text skin-sub-back" data-sg="sub" data-value="cycle">‹ 周期にもどる</button>`;
    const h = s.history;
    const history = [];
    if (h.completed) history.push(["最短", `${h.shortest}日`], ["最長", `${h.longest}日`], [`直近${h.recentCount}回の平均`, `${h.recentAverage}日`]);
    history.push(["登録した月経", `${h.registered}回`]);
    let body = "";
    if (s.status === "none") body = this._note("月経の記録がありません。");
    else if (s.status === "few") body = this._note(`今の周期は Day ${s.day} です。推定には、終わった周期が3回必要です。`);
    else {
      const due = s.due === "due" ? "今日が予定日です。" : s.due === "overdue" ? "予定日を過ぎています。" : "";
      body = `<div class="skin-stats"><div><small>周期の長さ（推定）</small><b>${s.length}日</b></div><div><small>次回の予定（推定）</small><b>${escapeHtml(this._md(s.nextDate))}</b></div></div>
        ${due ? this._note(due) : ""}
        ${
          s.status === "outOfRange"
            ? this._note("推定の長さが20〜45日の範囲外のため、排卵期・黄体期の目安は出しません。")
            : this._table(["目安", "期間", "Day"], s.windows.map((w) => [SKIN_PHASE_LABELS[w.phase], `${this._md(w.fromDate)}〜${this._md(w.toDate)}`, `${w.from}〜${w.to}`]))
        }`;
    }
    if (s.futureStart) body += this._note("次の開始日が未来の日付で記録されています。月経の記録を確認してください。");
    return (
      back +
      this._card(
        "周期のまとめ",
        `${body}
         ${this._more("history", "これまでの周期", `${this._table(["", "日数・回数"], history)}${h.outOfRange ? this._note(`20〜45日の外の周期 ${h.outOfRange}回を含みます。`) : ""}`)}
         ${this._more("numbers", "この画面の数字", this._note("長さは直近3回の中央値です（HOME の月経カードと同じ）。予定や期間は推定で、排卵日を示すものではありません。開始日・終了日を直すときは、記録タブの月経カードから。"))}`
      )
    );
  },

  // ============ 操作 ============

  bind(root, state, rerender) {
    root.querySelectorAll("[data-sg]").forEach((b) =>
      b.addEventListener("click", () => {
        const key = b.dataset.sg;
        if (key === "clear") {
          this.phase = "";
          this.season = "";
        } else if (key === "sameSource") this.sameSource = b.dataset.value === "yes";
        else if (key === "sourceKey") {
          this.sourceKey = b.dataset.value;
          this.sameSource = false; // 確認は、測定元を切り替えるたびにやり直す
        }
        else this[key] = b.dataset.value;
        rerender();
      })
    );
    root.querySelectorAll("[data-sg-select]").forEach((s) =>
      s.addEventListener("change", () => {
        this[s.dataset.sgSelect] = s.value;
        rerender();
      })
    );
    root.querySelectorAll("[data-sg-go]").forEach((b) =>
      b.addEventListener("click", () => {
        const { sgGo, key } = b.dataset;
        if (sgGo === "cycle") {
          this.sub = "cycle";
          this.compareKey = key;
        } else {
          this.sub = "trend";
          this.preset = key;
          this.range = "all";
          this.phase = "";
          this.season = "";
        }
        rerender();
        const target = document.getElementById(sgGo === "cycle" ? "sg-cycle-compare" : "sg-trend-card");
        if (target && target.scrollIntoView) target.scrollIntoView({ block: "start" });
      })
    );
    if (typeof CareAnalysisUI !== "undefined") CareAnalysisUI.bind(this, root, rerender);
    root.querySelectorAll("[data-sg-open]").forEach((d) => d.addEventListener("toggle", () => (this._openSections[d.dataset.sgOpen] = d.open)));
    this._root = root;
    const yearly = this.sub === "year" && root.querySelector ? root.querySelector('[data-yearly="skin"]') : null;
    if (yearly) YearlyUI.bind(yearly, SkinYearly.group, this._viewState || state, this._today);
    const draws = this._pending;
    this._pending = [];
    draws.forEach(({ id, draw }) => {
      try {
        draw();
      } catch (e) {
        console.error("[BodyGarden] 肌のグラフを表示できません", e);
        this._fail(id, "draw");
      }
    });
  },

  // グラフが出せないとき：理由と次の操作を示し、数値の表を開く
  _fail(id, reason) {
    const canvas = document.getElementById(id);
    if (canvas) {
      canvas.hidden = true;
      if (canvas.style) canvas.style.display = "none";
      if (canvas.parentNode && canvas.parentNode.classList) canvas.parentNode.classList.add("is-failed");
    }
    const msg = document.getElementById(`${id}-msg`);
    if (msg) {
      msg.textContent =
        reason === "load"
          ? "グラフの部品を読み込めませんでした。通信できる状態で、アプリを閉じて開き直してください。数値は下の表で見られます。"
          : "グラフを描けませんでした。アプリを閉じて開き直しても出ないときは、下の表で数値を見てください。";
      msg.hidden = false;
    }
    if (this._root) this._root.querySelectorAll(`[data-sg-fallback="${id}"]`).forEach((d) => (d.open = true));
  },

  // ============ グラフ ============

  _chart(id, config) {
    const canvas = document.getElementById(id);
    if (!canvas) return;
    if (typeof Chart === "undefined") return this._fail(id, "load");
    try {
      this._charts.push(new Chart(canvas.getContext("2d"), config));
    } catch (e) {
      console.error("[BodyGarden] 肌のグラフを表示できません", e);
      const broken = Chart.getChart && Chart.getChart(canvas); // 作りかけが残らないように
      if (broken) broken.destroy();
      this._fail(id, "draw");
    }
  },

  _options({ x, y, bands = [], tooltip, legendFilter, care = null }) {
    const color = "#5d5676";
    const grid = "rgba(80, 70, 120, 0.1)";
    const axis = (a) => ({ type: "linear", grid: { color: grid }, ...a, ticks: { color, font: { size: 10 }, maxRotation: 0, ...(a.ticks || {}) }, ...(a.title ? { title: { color, ...a.title } } : {}) });
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      clip: 8, // 端の点が半分に切れないように、描画範囲の外へ少しだけはみ出してよい
      interaction: { mode: "nearest", intersect: false },
      plugins: {
        legend: { position: "bottom", labels: { color, usePointStyle: true, boxWidth: 8, font: { size: 11 }, ...(legendFilter ? { filter: legendFilter } : {}) } },
        tooltip: { callbacks: tooltip },
        skinBands: { bands },
        ...(care ? { careMarks: { marks: care.marks, actual: care.actual } } : {}),
      },
      scales: { x: axis(x), y: axis(y) },
    };
  },

  _yRange(values, symmetric) {
    const v = values.filter((n) => SkinGraphLogic.isNum(n));
    if (!v.length) return {};
    if (symmetric) {
      const m = Math.max(2, Math.ceil(Math.max(...v.map(Math.abs)) + 1));
      return { min: -m, max: m };
    }
    return { min: Math.floor((Math.min(...v) - 3) / 5) * 5, max: Math.ceil((Math.max(...v) + 3) / 5) * 5 };
  },

  _drawTrend(state, now, f, keys, care = null) {
    const first = f.firstDate;
    const series = keys.map((k) => SkinGraphLogic.series(f.list, k, first));
    const xs = series.flat().filter((p) => p.date).map((p) => p.x);
    let lo = Math.min(...xs);
    let hi = Math.max(...xs);
    if (lo === hi) {
      lo -= 1;
      hi += 1;
    }
    const dateAt = (x) => CycleLogic._addDays(first, Math.round(x));
    const bands = this._periodBands(state, now, first);
    const byDay = this.axis === "day";
    this._chart("skin-chart-trend", {
      type: "line",
      plugins: care ? [skinBandsPlugin, careMarksPlugin] : [skinBandsPlugin],
      data: {
        datasets: keys.map((k, i) => ({
          label: SkinLogic.fieldOf(k).label,
          data: series[i],
          borderColor: SKIN_GRAPH_COLORS[i],
          backgroundColor: SKIN_GRAPH_COLORS[i],
          pointStyle: SKIN_GRAPH_SHAPES[i],
          pointRadius: f.list.length > 30 ? 2 : 3.5,
          borderWidth: 2,
          showLine: !f.filtering,
        })),
      },
      options: this._options({
        care,
        x: { min: lo - 0.5, max: hi + 0.5, ticks: { maxTicksLimit: 5, includeBounds: false, callback: (v) => (byDay ? `${Math.round(v)}日` : this._short(dateAt(v))) } },
        y: this._yRange(series.flat().map((p) => p.y)),
        bands,
        tooltip: {
          title: (items) => (items.length && items[0].raw.date ? this._ymdLabel(items[0].raw.date) : ""),
          label: (item) => `${item.dataset.label} ${item.raw.y}`,
        },
      }),
    });
  },

  _drawLines(f, rows, keys, delta, bands) {
    const first = f.firstDate;
    const series = keys.map((k) => SkinGraphLogic.series(rows, k, first));
    const xs = rows.map((r) => CycleLogic._diffDays(first, r.date));
    let lo = Math.min(...xs);
    let hi = Math.max(...xs);
    if (lo === hi) {
      lo -= 1;
      hi += 1;
    }
    // 差のグラフは、0の線を濃くする
    const zero = { grid: { color: (c) => (c.tick && c.tick.value === 0 ? "rgba(80, 70, 120, 0.55)" : "rgba(80, 70, 120, 0.1)") } };
    this._chart("skin-chart-lines", {
      type: "line",
      plugins: [skinBandsPlugin],
      data: {
        datasets: keys.map((k, i) => ({
          label: `${SkinLogic.fieldOf(k).label}${delta ? "の差" : ""}`,
          data: series[i],
          borderColor: SKIN_GRAPH_COLORS[i],
          backgroundColor: SKIN_GRAPH_COLORS[i],
          pointStyle: SKIN_GRAPH_SHAPES[i],
          pointRadius: rows.length > 30 ? 2 : 3.5,
          borderWidth: 2,
          showLine: !f.filtering,
        })),
      },
      options: this._options({
        x: { min: lo - 0.5, max: hi + 0.5, ticks: { maxTicksLimit: 5, includeBounds: false, callback: (v) => `${Math.round(v)}日` } },
        y: { ...this._yRange(series.flat().map((p) => p.y), delta), ...(delta ? zero : {}) },
        bands,
        tooltip: {
          title: (items) => (items.length && items[0].raw.date ? this._ymdLabel(items[0].raw.date) : ""),
          label: (item) => `${item.dataset.label} ${delta ? SkinGraphLogic.signed(item.raw.y) : item.raw.y}`,
        },
      }),
    });
  },

  _drawScatter(points) {
    const data = points.map((e) => ({ x: e.suibun, y: e.total, date: e.date }));
    this._chart("skin-chart-scatter", {
      type: "scatter",
      data: { datasets: [{ label: "記録", data, backgroundColor: SKIN_GRAPH_COLORS[1], pointRadius: 4 }] },
      options: {
        ...this._options({
          x: { ...this._yRange(data.map((p) => p.x)), title: { display: true, text: "水分" } },
          y: { ...this._yRange(data.map((p) => p.y)), title: { display: true, text: "肌スコア" } },
          tooltip: { label: (item) => `${this._ymdLabel(item.raw.date)}　水分 ${item.raw.x}・肌スコア ${item.raw.y}` },
          legendFilter: () => false,
        }),
      },
    });
  },

  _drawPhase(s, diff, items) {
    const values = items.map(([k]) =>
      s.phases.map((p, i) => {
        const avg = p.stats[k].avg;
        const base = s.overall[k].avg;
        const y = avg === null || (diff && base === null) ? null : SkinGraphLogic.round1(diff ? avg - base : avg);
        return { x: i + 0.5, y, n: p.stats[k].n };
      })
    );
    this._chart("skin-chart-phase", {
      type: "line",
      plugins: [skinBandsPlugin],
      data: {
        datasets: items.map(([, label], i) => ({
          label,
          data: values[i],
          borderColor: SKIN_GRAPH_COLORS[i],
          backgroundColor: SKIN_GRAPH_COLORS[i],
          pointStyle: SKIN_GRAPH_SHAPES[i],
          pointRadius: 4,
          borderWidth: 2,
        })),
      },
      options: this._options({
        x: {
          min: 0,
          max: 5,
          afterBuildTicks: (axis) => (axis.ticks = [0.5, 1.5, 2.5, 3.5, 4.5].map((value) => ({ value }))),
          ticks: { autoSkip: false, callback: (v) => SKIN_PHASE_SHORT[SkinGraphLogic.PHASES[Math.floor(v)]] },
        },
        y: this._yRange(values.flat().map((p) => p.y), diff),
        bands: SkinGraphLogic.PHASES.map((p, i) => ({ from: i, to: i + 1, color: SKIN_BAND_COLORS[p] })),
        tooltip: {
          title: (items) => (items.length ? SKIN_PHASE_LABELS[SkinGraphLogic.PHASES[items[0].dataIndex]] : ""),
          label: (item) => `${item.dataset.label} ${item.raw.y}（${item.raw.n}件）`,
        },
      }),
    });
  },

  _drawOverlay(o, bands, diff) {
    let firstPast = true;
    const datasets = o.series.map((c) => {
      const past = !c.isCurrent;
      const hide = past && !firstPast;
      if (past) firstPast = false;
      return {
        label: c.isCurrent ? "今の周期" : "過去の周期",
        skinHideLegend: hide,
        start: c.start,
        data: c.points,
        borderColor: c.isCurrent ? SKIN_GRAPH_COLORS[1] : "rgba(128, 118, 162, 0.55)",
        backgroundColor: c.isCurrent ? SKIN_GRAPH_COLORS[1] : "rgba(128, 118, 162, 0.55)",
        pointStyle: c.isCurrent ? "rectRot" : "circle",
        pointRadius: c.isCurrent ? 4.5 : 2.5,
        borderWidth: c.isCurrent ? 2 : 1.2,
      };
    });
    if (!diff) {
      datasets.push({
        label: "平均（4日ごと）",
        data: o.average,
        borderColor: SKIN_GRAPH_COLORS[0],
        backgroundColor: SKIN_GRAPH_COLORS[0],
        pointStyle: "rect",
        pointRadius: 2.5,
        borderWidth: 3.5,
      });
    }
    const xMax = o.xMax;
    this._chart("skin-chart-overlay", {
      type: "line",
      plugins: [skinBandsPlugin],
      data: { datasets },
      options: this._options({
        x: { min: 0.5, max: xMax + 0.5, ticks: { stepSize: 7, includeBounds: false, callback: (v) => `${Math.round(v)}` }, afterBuildTicks: (axis) => (axis.ticks = [1, 7, 14, 21, 28, 35, 42].filter((v) => v <= xMax).map((value) => ({ value }))), title: { display: true, text: "周期 Day" } },
        y: this._yRange(datasets.flatMap((d) => d.data.map((p) => p.y)), diff),
        bands: bands.bands.map((b) => ({ from: b.from - 0.5, to: b.to + 0.5, color: SKIN_BAND_COLORS[b.phase] })),
        tooltip: {
          title: (items) => (items.length ? `Day ${Math.round(items[0].raw.x)}` : ""),
          label: (item) => `${item.dataset.start ? `${this._md(item.dataset.start)}開始` : item.dataset.label}　${item.raw.y}`,
        },
        legendFilter: (item, data) => !data.datasets[item.datasetIndex].skinHideLegend,
      }),
    });
  },
};
