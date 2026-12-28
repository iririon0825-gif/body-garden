// Body Garden — 年ごとの比較（1〜12月の単一グラフ・表・年別の内訳）。指標の定義（yearly-specs.js）を受け取って描く共通部品。
//
// - 記録（state）は読むだけ。変更も保存もしない
// - 端末に残すのは表示の好み（指標とグラフの形）だけ。記録とは別のキーで、同期・バックアップには含めない
// - 選んだ年・タップした月・開いた内訳は、画面を開いている間だけ覚える
// - group.persist === false の群は、指標も端末に残さない（肌。v36.6.1）

const YearlyUI = {
  PREF_KEY: "bodyGarden.viewPrefs",
  // 色覚の違いと背景との対比を確かめた4色（ラベンダー・セージ・ローズ・ゴールド）。折れ線は点の形も変える
  COLORS: ["#6a55b5", "#16a088", "#aa3a58", "#b98300"],
  SURFACE: "#fbf9fb",
  INK: "#4f4a45", // 目盛り・注釈の文字
  // 折れ線の種類。凡例の見本も同じ値を使う
  STROKES: {
    solid: 'stroke-width="2"',
    gap: 'stroke-width="1.6" stroke-dasharray="7 4"',
    partial: 'stroke-width="2.4" stroke-dasharray="0.1 5" stroke-linecap="round"',
  },
  W: 320,
  H: 196,
  L: 30,
  R: 4,
  T: 20,
  B: 22,

  _views: {},

  _view(id) {
    if (!this._views[id]) this._views[id] = { years: null, month: null, open: new Set(), msg: "" };
    return this._views[id];
  },

  // ============ 表示の好み ============
  _readPrefs() {
    try {
      const all = JSON.parse(localStorage.getItem(this.PREF_KEY));
      return all && typeof all === "object" && !Array.isArray(all) ? all : {};
    } catch (e) {
      return {};
    }
  },
  pref(id) {
    const p = (this._readPrefs().yearly || {})[id];
    return p && typeof p === "object" ? p : {};
  },
  savePref(id, patch, persist = true) {
    if (persist) try {
      const all = this._readPrefs();
      const yearly = all.yearly && typeof all.yearly === "object" ? all.yearly : {};
      localStorage.setItem(this.PREF_KEY, JSON.stringify({ ...all, yearly: { ...yearly, [id]: { ...yearly[id], ...patch } } }));
    } catch (e) {
      // 残せなくても表示は続ける（次に開いたときは初期値）
    }
    this._memoryPref[id] = { ...this._memoryPref[id], ...patch };
  },
  _memoryPref: {},

  // ============ 組み立て ============

  _model(group, state, today) {
    const pref = { ...(group.persist === false ? {} : this.pref(group.id)), ...this._memoryPref[group.id] };
    const measure = group.measures.find((m) => m.id === pref.measure) || group.measures[0];
    const model = YearlyLogic.build(measure, state, today);
    if (!model) {
      // 選んだ指標だけ記録が無いときは、指標の切り替えを残す（ほかの指標へ戻れるように）
      const other = group.keepSwitch && group.measures.some((m) => m !== measure && YearlyLogic.build(m, state, today));
      return other ? { group, measure, model: null } : null;
    }
    const view = this._view(group.id);
    const years = YearlyLogic.pickYears(model, view.years);
    return {
      group,
      measure,
      model,
      view,
      years,
      slots: YearlyLogic.colorSlots(years),
      type: measure.zeroBased === false || pref.type === "line" ? "line" : "bar",
      month: view.month || Number(today.slice(5, 7)),
      // 内訳の表は、指標を全部並べる
      models: group.measures.map((m) => ({ measure: m, model: m === measure ? model : YearlyLogic.build(m, state, today) })),
    };
  },

  // 記録が無ければ何も出さない。表示に失敗しても、周りの画面は出す
  html(group, state, today) {
    try {
      this._view(group.id).msg = "";
      const c = this._model(group, state, today);
      return c ? `<div class="yearly" data-yearly="${escapeHtml(group.id)}">${this._inner(c)}</div>` : "";
    } catch (e) {
      console.error("[BodyGarden] 年ごとの比較を表示できません", e);
      return `<p class="cond-note">年ごとの比較の表示でエラーが起きました。</p>`;
    }
  },

  _num(v) {
    return String(Math.round(v * 10) / 10);
  },
  _avg(v) {
    return v.toFixed(1);
  },

  // 集計した値の文字。合計の指標の0は、月の表示と同じ「記録上0A」「記録0件」
  valueText(measure, value, digits) {
    if (measure.aggregate === "sum" && value === 0 && measure.zeroText) return measure.zeroText;
    return `${digits}${measure.unit}`;
  },

  cellText(measure, cell) {
    if (cell.status === "future") return "これから";
    if (cell.status === "before") return "記録開始前";
    const tail = cell.partial ? "（途中）" : "";
    if (cell.status === "missing") return `${cell.few ? "記録が少ない" : "記録なし"}${tail}`;
    if (cell.status === "zero") return `${measure.zeroText || `0${measure.unit}`}${tail}`;
    const v = measure.aggregate === "mean" ? this._avg(cell.value) : this._num(cell.value);
    return `${v}${measure.unit}${tail}`;
  },

  // 測定した日数の添え書き（showDays の指標だけ）。2日以下は「少ない」
  _days(measure, n) {
    return measure.showDays && n ? `${n}日${n <= 2 ? "・少ない" : ""}` : "";
  },
  _daysSuffix(measure, n) {
    const days = this._days(measure, n);
    return days ? `（${days}）` : "";
  },

  _shape(slot, cx, cy, r, hollow) {
    const color = this.COLORS[slot];
    const paint = hollow ? `fill="${this.SURFACE}" stroke="${color}" stroke-width="2"` : `fill="${color}" stroke="${this.SURFACE}" stroke-width="1.5"`;
    const n = (v) => Math.round(v * 100) / 100;
    if (slot === 0) return `<circle cx="${n(cx)}" cy="${n(cy)}" r="${r}" ${paint}/>`;
    if (slot === 1) return `<rect x="${n(cx - r)}" y="${n(cy - r)}" width="${2 * r}" height="${2 * r}" ${paint}/>`;
    if (slot === 2) return `<path d="M${n(cx)} ${n(cy - r - 1)}L${n(cx + r + 1)} ${n(cy + r)}H${n(cx - r - 1)}Z" ${paint}/>`;
    return `<path d="M${n(cx)} ${n(cy - r - 1)}L${n(cx + r + 1)} ${n(cy)}L${n(cx)} ${n(cy + r + 1)}L${n(cx - r - 1)} ${n(cy)}Z" ${paint}/>`;
  },
  _swatch(slot) {
    return `<svg class="yearly-swatch" viewBox="0 0 12 12" aria-hidden="true">${this._shape(slot, 6, 6, 4.5)}</svg>`;
  },

  _group() {
    return (this.W - this.L - this.R) / 12;
  },

  _chart(c) {
    const { W, H, L, R, T, B } = this;
    const g = this._group();
    const ph = H - T - B;
    const base = T + ph;
    const axis = YearlyLogic.axis(c.measure, c.model);
    const n = (v) => Math.round(v * 100) / 100;
    const Y = (v) => base - ((v - axis.min) / (axis.max - axis.min)) * ph;
    const X = (m) => L + g * (m - 0.5);
    const at = (y, m) => c.model.cells[y][m - 1];
    const years = c.years;
    const gap = 1.5;
    const bw = Math.min(9, (g - 4 - gap * (years.length - 1)) / years.length);
    const left = (m, i) => X(m) - (bw * years.length + gap * (years.length - 1)) / 2 + i * (bw + gap);
    // 記録開始前・記録なしは、年の位置に灰色の短い線（これからの月は何も描かない）
    const blank = (m, i) => `<line data-blank x1="${n(left(m, i) + 0.5)}" x2="${n(left(m, i) + bw - 0.5)}" y1="${base - 6}" y2="${base - 6}" stroke="#9a938d" stroke-width="1.5"/>`;

    let s = `<svg class="yearly-chart" viewBox="0 0 ${W} ${H}" role="group" aria-label="${escapeHtml(`${c.group.title}（${c.measure.axisLabel}）。数値は下の表と内訳にあります`)}">`;
    s += `<rect data-y-hl x="${n(L + g * (c.month - 1))}" y="${T}" width="${n(g)}" height="${ph}" rx="4" fill="#ece7f5"/>`;
    const ticks = Math.round((axis.max - axis.min) / axis.step);
    for (let i = 0; i <= ticks; i++) {
      const v = axis.min + axis.step * i;
      s += `<line x1="${L}" x2="${W - R}" y1="${n(Y(v))}" y2="${n(Y(v))}" stroke="#e1dae8" stroke-width="1"/>`;
      s += `<text x="${L - 4}" y="${n(Y(v) + 3)}" text-anchor="end" font-size="11" fill="${this.INK}">${this._num(v)}</text>`;
    }
    if (c.measure.unit) s += `<text x="2" y="11" font-size="11" fill="${this.INK}">（${escapeHtml(c.measure.unit)}）</text>`;
    for (const m of YearlyLogic.MONTHS) s += `<text x="${n(X(m))}" y="${H - 7}" text-anchor="middle" font-size="11" fill="#3a3532">${m}${m === 12 ? "月" : ""}</text>`;

    years.forEach((y, i) => {
      const slot = c.slots[y];
      const color = this.COLORS[slot];
      if (c.type === "bar") {
        for (const m of YearlyLogic.MONTHS) {
          const cell = at(y, m);
          const x = left(m, i);
          if (cell.status === "value") {
            const h = Math.max(2, base - Y(cell.value));
            const r = Math.min(3, bw / 2, h);
            const d = `M${n(x)} ${base}V${n(base - h + r)}Q${n(x)} ${n(base - h)} ${n(x + r)} ${n(base - h)}H${n(x + bw - r)}Q${n(x + bw)} ${n(base - h)} ${n(x + bw)} ${n(base - h + r)}V${base}Z`;
            s += cell.partial ? `<path data-bar="partial" d="${d}" fill="${color}" fill-opacity=".28" stroke="${color}" stroke-width="1.2"/>` : `<path data-bar="value" d="${d}" fill="${color}"/>`;
          } else if (cell.status === "zero") {
            s += `<rect data-bar="zero" x="${n(x)}" y="${base - 2.5}" width="${n(bw)}" height="2.5" fill="${color}"${cell.partial ? ` fill-opacity=".4"` : ""}/>`;
          } else if (cell.status !== "future") {
            s += blank(m, i);
          }
        }
        return;
      }
      const series = YearlyLogic.lineSeries(c.model, y);
      for (const m of YearlyLogic.MONTHS) {
        const cell = at(y, m);
        if (!YearlyLogic.has(cell) && cell.status !== "future") s += blank(m, i);
      }
      // 記録のない月の「記録上0」は、点にせず下端の短い線で示す
      for (const m of series.empty) s += `<rect data-bar="zero" x="${n(left(m, i))}" y="${base - 2.5}" width="${n(bw)}" height="2.5" fill="${color}"${at(y, m).partial ? ` fill-opacity=".4"` : ""}/>`;
      for (const seg of series.segments) {
        if (seg.style === "gap" && c.measure.gapLine === false) continue; // 記録の無い月をまたぐ線は引かない
        s += `<line data-seg="${seg.style}" x1="${n(X(seg.from.month))}" y1="${n(Y(seg.from.value))}" x2="${n(X(seg.to.month))}" y2="${n(Y(seg.to.value))}" stroke="${color}" ${this.STROKES[seg.style]}/>`;
      }
      for (const p of series.points) s += `<g data-point="${p.partial ? "partial" : "value"}">${this._shape(slot, X(p.month), Y(p.value), 3.2, p.partial)}</g>`;
    });

    for (const m of YearlyLogic.MONTHS) {
      s += `<rect data-y-month="${m}" x="${n(L + g * (m - 1))}" y="0" width="${n(g)}" height="${H}" fill="transparent" tabindex="0" role="button" aria-label="${m}月の値を表示"/>`;
    }
    return `${s}</svg>`;
  },

  _readout(c) {
    const items = [...c.years]
      .reverse()
      .map((y) => {
        const cell = c.model.cells[y][c.month - 1];
        const days = cell.status === "value" ? this._daysSuffix(c.measure, cell.n) : "";
        return `<span>${this._swatch(c.slots[y])}${y}年 ${escapeHtml(this.cellText(c.measure, cell) + days)}</span>`;
      })
      .join("");
    return `<b>${c.month}月</b> ${items}`;
  },

  // 見本は年の色ではなく中立の色で描く
  _sample(kind) {
    const ink = this.INK;
    const line = (style) => `<line x1="2" y1="6" x2="26" y2="6" stroke="${ink}" ${this.STROKES[style]}/>`;
    const shapes = {
      solid: line("solid"),
      gap: line("gap"),
      partial: line("partial"),
      pale: `<rect x="9" y="1" width="10" height="10" fill="${ink}" fill-opacity=".28" stroke="${ink}" stroke-width="1.2"/>`,
      stub: `<rect x="9" y="8" width="10" height="2.5" fill="${ink}"/>`,
    };
    return `<svg viewBox="0 0 28 12" aria-hidden="true">${shapes[kind]}</svg>`;
  },

  // 主表示の凡例は短く。詳しい説明は _info（ⓘ の中）
  _key(c) {
    const zero = c.measure.zeroText || `0${c.measure.unit}`;
    const items =
      c.type === "bar"
        ? [["pale", "薄い棒：集計途中"], ...(c.measure.aggregate === "sum" ? [["stub", `色の短い線：${zero}`]] : [])]
        : c.measure.gapLine === false
          ? [["solid", "実線：となりの月"], ["partial", "点線：集計途中"]]
          : [["solid", "実線：実測"], ["gap", "破線：記録なし"], ["partial", "点線：集計途中"]];
    return `<ul class="yearly-key" aria-label="グラフの見方">${items.map(([kind, label]) => `<li>${this._sample(kind)}<span>${escapeHtml(label)}</span></li>`).join("")}</ul>`;
  },

  _info(c) {
    const mean = c.measure.aggregate === "mean";
    const marks = mean
      ? "下の灰色の短い線は、記録開始前か記録のない月です。何もない月は、これからです。"
      : "下の短い線は、色が記録0件の月、灰色が記録開始前です。何もない月は、これからです。";
    const graph = [
      ...(c.type === "bar" ? [] : c.measure.gapLine === false ? ["記録のない月をまたぐ線は引きません。"] : ["破線は前後の記録をつないだ線で、間の値は推測していません。", "今月の直前が記録なしのときは、今月への線も破線です。"]),
      marks,
      ...(mean ? [] : ["記録0件は、投与がなかったと確定するものではありません。"]),
    ];
    const [startYear, startMonth] = c.model.startMonth.split("-").map(Number);
    const totals = mean
      ? [`年平均は、終わった月の月平均の平均です。${c.measure.minDays > 1 ? `記録が${c.measure.minDays}日未満の月と、` : ""}今月は入れません。`]
      : [`月平均は、終わった月の平均です。記録0件の月も0${c.measure.unit}として含みます。`, ...(c.group.perEvent ? ["1回平均は、本数÷記録件数です（今月を含む）。"] : [])];
    if (c.measure.showDays) totals.push("日数は、測定した日の数です。同じ日に複数の記録があるときは、その日の値を平均して1日と数えます。2日以下は「少ない」と示します。");
    if (c.years.includes(startYear)) totals.push(`記録開始の${startYear}年${startMonth}月は、途中からでも1か月と数えます。`);
    if (c.years.length > 1) totals.push("年で期間が違うときは「同じ月どうし」で比べてください。");
    const list = (lines) => lines.map((t) => `<li>${escapeHtml(t)}</li>`).join("");
    return `<details class="yearly-info" data-y-info${c.view.info ? " open" : ""}>
        <summary><span aria-hidden="true">ⓘ</span> グラフと集計の説明</summary>
        <p>グラフ</p><ul>${list(graph)}</ul>
        <p>集計</p><ul>${list(totals)}</ul>
      </details>`;
  },

  _same(c) {
    if (c.years.length < 2) return "";
    const same = YearlyLogic.sameMonths(c.measure, c.model, c.years);
    if (!same.months.length) return `<p class="yearly-same">選んだ年で比べられる同じ月がありません。</p>`;
    const mean = c.measure.aggregate === "mean";
    const values = [...c.years]
      .reverse()
      .map((y) => {
        const days = same.months.reduce((a, m) => a + c.model.cells[y][m - 1].n, 0);
        return `<span>${this._swatch(c.slots[y])}${y}年 ${escapeHtml(this.valueText(c.measure, same.values[y], mean ? this._avg(same.values[y]) : this._num(same.values[y])) + this._daysSuffix(c.measure, days))}</span>`;
      })
      .join("");
    return `<div class="yearly-same"><p><b>同じ月どうし（${YearlyLogic.monthsLabel(same.months)}）の${mean ? "平均" : "合計"}</b></p><p>${values}</p></div>`;
  },

  _summary(c) {
    const mean = c.measure.aggregate === "mean";
    const unit = escapeHtml(c.measure.unit);
    const per = c.group.perEvent;
    const rows = [...c.years].reverse().map((y) => {
      const s = YearlyLogic.summary(c.measure, c.model, y);
      const head = `<th scope="row">${this._swatch(c.slots[y])}${y}年<small>${YearlyLogic.monthsLabel(s.covered) || "—"}</small>${s.partialMonth ? `<small>${s.partialMonth}月は途中</small>` : ""}</th>`;
      // 日数は、平均に入れた（終わった）月だけを数える
      const days = this._days(c.measure, s.completed.reduce((a, m) => a + c.model.cells[y][m - 1].n, 0));
      const basis = `<small>${s.completed.length}か月</small>${s.completed.length ? `<small>${YearlyLogic.monthsLabel(s.completed)}</small>` : ""}${days ? `<small>測定${days}</small>` : ""}`;
      const average = `<td>${s.average === null ? "—" : escapeHtml(this.valueText(c.measure, s.average, this._avg(s.average)))}${basis}</td>`;
      if (mean) {
        return `<tr>${head}${average}<td>${s.min === null ? "—" : `${this._avg(s.min)}〜${this._avg(s.max)}`}</td></tr>`;
      }
      const each = per ? `<td>${s.perEvent === null ? "—" : `${this._avg(s.perEvent)}${escapeHtml(per.unit)}`}<small>記録${s.count}件</small></td>` : "";
      return `<tr>${head}<td>${this._num(s.total)}${unit}</td>${average}${each}</tr>`;
    });
    const columns = mean ? ["年", "年平均", "月平均の幅"] : ["年", "合計", "月平均", ...(per ? [per.label] : [])];
    return `<table class="yearly-table"><thead><tr>${columns.map((t) => `<th scope="col">${t}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
  },

  // これから・記録開始前が続く月は1行にまとめて、縦に伸びないようにする
  _monthRows(c, year) {
    const rows = [];
    // その指標に、この年の記録が無いことがある（開始前・これからは、集計の部品と同じ決め方にする）
    const at = (mm, m) => {
      if (!mm.model) return { status: "missing", partial: false, n: 0 };
      if (mm.model.cells[year]) return mm.model.cells[year][m - 1];
      return YearlyLogic._cell(mm.measure, [], `${year}-${String(m).padStart(2, "0")}`, mm.model.startMonth, mm.model.today.slice(0, 7));
    };
    const selected = c.models.find((mm) => mm.measure === c.measure);
    // 全部の指標が「これから」か「記録開始前」でそろう月だけをまとめる
    const shared = (m) => {
      const s = at(selected, m).status;
      return (s === "future" || s === "before") && c.models.every((mm) => at(mm, m).status === s) ? s : null;
    };
    const dayColumn = c.measure.aggregate === "mean" && !c.measure.showDays;
    let m = 1;
    while (m <= 12) {
      const cell = at(selected, m);
      const status = shared(m);
      if (status) {
        let end = m;
        while (end < 12 && shared(end + 1) === status) end++;
        const label = end > m ? `${m}〜${end}月` : `${m}月`;
        const span = c.models.length + (dayColumn ? 1 : 0);
        rows.push(`<tr><th scope="row">${label}</th><td colspan="${span}" class="yearly-dim">${this.cellText(selected.measure, cell)}</td></tr>`);
        m = end + 1;
        continue;
      }
      const values = c.models.map((mm) => {
        const v = at(mm, m);
        const days = v.status === "value" ? this._days(mm.measure, v.n) : "";
        return `<td>${escapeHtml(this.cellText(mm.measure, { ...v, partial: false }))}${days ? `<small>${days}</small>` : ""}</td>`;
      });
      const days = dayColumn ? `<td>${cell.n || 0}日</td>` : "";
      rows.push(`<tr><th scope="row">${m}月${cell.partial ? "（途中）" : ""}</th>${values.join("")}${days}</tr>`);
      m++;
    }
    return rows.join("");
  },

  _details(c) {
    const heads = ["月", ...c.models.map((mm) => mm.measure.column || mm.measure.label), ...(c.measure.aggregate === "mean" && !c.measure.showDays ? ["記録した日"] : [])];
    return [...c.years]
      .reverse()
      .map(
        (y) => `<details class="yearly-detail" data-y-detail="${y}"${c.view.open.has(y) ? " open" : ""}>
          <summary>${y}年の月ごとの内訳</summary>
          <table class="yearly-table"><thead><tr>${heads.map((t) => `<th scope="col">${escapeHtml(t)}</th>`).join("")}</tr></thead><tbody>${this._monthRows(c, y)}</tbody></table>
        </details>`
      )
      .join("");
  },

  _inner(c) {
    const button = (attr, value, label, pressed, disabled) =>
      `<button type="button" ${attr}="${escapeHtml(value)}" aria-pressed="${pressed}"${disabled ? " disabled" : ""}>${escapeHtml(label)}</button>`;
    const measures = c.group.measures.length > 1 ? c.group.measures.map((m) => button("data-y-measure", m.id, m.label, m === c.measure)).join("") : "";
    const title = `<p class="yearly-title" role="heading" aria-level="3">${escapeHtml(c.group.title)}</p>`;
    if (!c.model) {
      return `${title}<div class="yearly-controls"><div class="yearly-seg" role="group" aria-label="指標">${measures}</div></div>
      <p class="yearly-note">${escapeHtml(c.measure.label)}の記録がありません。</p>`;
    }
    const noBar = c.measure.zeroBased === false;
    const types = button("data-y-type", "bar", "縦棒", c.type === "bar", noBar) + button("data-y-type", "line", "折れ線", c.type === "line");
    const chips = [...c.model.years]
      .reverse()
      .map((y) => {
        const on = c.years.includes(y);
        const slot = on ? c.slots[y] : YearlyLogic.baseSlot(y);
        return `<button type="button" class="yearly-chip" data-y-year="${y}" aria-pressed="${on}"><span class="yearly-check" aria-hidden="true">${on ? "✓" : "＋"}</span>${this._swatch(slot)}${y}年</button>`;
      })
      .join("");
    return `
      ${title}
      <div class="yearly-controls">
        ${measures ? `<div class="yearly-seg" role="group" aria-label="指標">${measures}</div>` : ""}
        ${c.group.lineOnly ? "" : `<div class="yearly-seg" role="group" aria-label="グラフの形">${types}</div>`}
      </div>
      <div class="yearly-chips" role="group" aria-label="比べる年（${YearlyLogic.MAX_YEARS}年まで）">${chips}</div>
      ${c.group.noteOneYear && c.model.years.length === 1 ? `<p class="yearly-note">比べる年がまだありません。</p>` : ""}${c.view.msg ? `<p class="yearly-msg" role="status">${escapeHtml(c.view.msg)}</p>` : ""}
      ${this._chart(c)}
      <p class="yearly-readout" data-y-readout aria-live="polite">${this._readout(c)}</p>
      ${this._key(c)}
      ${this._same(c)}
      ${this._summary(c)}
      ${this._info(c)}
      ${this._details(c)}`;
  },

  // ============ 操作 ============

  // box は data-yearly の要素。表示の切り替えは、この中だけを描き直す
  bind(box, group, state, today) {
    if (!box || !box.querySelectorAll) return;
    const view = this._view(group.id);
    const each = (sel, fn) => box.querySelectorAll(sel).forEach(fn);
    const redraw = (focus) => {
      const c = this._model(group, state, today);
      if (!c) return;
      box.innerHTML = this._inner(c);
      this.bind(box, group, state, today);
      const el = focus && box.querySelector(focus);
      if (el && el.focus) el.focus({ preventScroll: true });
    };

    each("[data-y-measure]", (b) =>
      b.addEventListener("click", () => {
        view.msg = "";
        this.savePref(group.id, { measure: b.dataset.yMeasure }, group.persist !== false);
        redraw(`[data-y-measure="${b.dataset.yMeasure}"]`);
      })
    );
    each("[data-y-type]", (b) =>
      b.addEventListener("click", () => {
        if (b.disabled) return;
        view.msg = "";
        this.savePref(group.id, { type: b.dataset.yType }, group.persist !== false);
        redraw(`[data-y-type="${b.dataset.yType}"]`);
      })
    );
    each("[data-y-year]", (b) =>
      b.addEventListener("click", () => {
        const c = this._model(group, state, today);
        if (!c) return;
        const r = YearlyLogic.toggleYear(c.years, Number(b.dataset.yYear));
        view.msg = r.ok ? "" : r.reason === "max" ? `比べられるのは${YearlyLogic.MAX_YEARS}年までです。どれかを外してください。` : "少なくとも1年は選んでください。";
        if (r.ok) view.years = r.years;
        redraw(`[data-y-year="${b.dataset.yYear}"]`);
      })
    );
    each("[data-y-month]", (hit) => {
      const pick = () => {
        view.month = Number(hit.dataset.yMonth);
        const c = this._model(group, state, today);
        const readout = box.querySelector("[data-y-readout]");
        const hl = box.querySelector("[data-y-hl]");
        if (!c || !readout) return;
        readout.innerHTML = this._readout(c);
        if (hl) hl.setAttribute("x", String(Math.round((this.L + this._group() * (c.month - 1)) * 100) / 100));
      };
      hit.addEventListener("click", pick);
      hit.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        pick();
      });
    });
    each("[data-y-info]", (d) => d.addEventListener("toggle", () => (view.info = d.open)));
    each("[data-y-detail]", (d) =>
      d.addEventListener("toggle", () => {
        const y = Number(d.dataset.yDetail);
        if (d.open) view.open.add(y);
        else view.open.delete(y);
      })
    );
  },
};
