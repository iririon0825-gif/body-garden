// Body Garden — ケア履歴を肌のグラフに並べる表示（v36.7.5）。計算は care-analysis-logic.js。
// 保存しない。表示する文字列はすべて escapeHtml を通す。呼び出し元は ui-skin-graph.js（g は SkinGraphUI）

// グラフの目印。同じ日の変更は1本の線にまとめ、近い番号は段をずらす
const careMarksPlugin = {
  id: "careMarks",
  afterDatasetsDraw(chart, _args, opts) {
    const marks = (opts && opts.marks) || [];
    const actual = (opts && opts.actual) || [];
    const { ctx, chartArea, scales } = chart;
    const inside = (px) => px >= chartArea.left && px <= chartArea.right;
    ctx.save();
    ctx.font = "bold 10px sans-serif";
    ctx.textAlign = "center";
    let lastX = -100;
    let row = 0;
    marks.forEach((m) => {
      const px = scales.x.getPixelForValue(m.x);
      if (!inside(px)) return;
      row = px - lastX < 16 ? (row + 1) % 4 : 0;
      lastX = px;
      ctx.strokeStyle = "rgba(60, 110, 90, 0.75)";
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(px, chartArea.top);
      ctx.lineTo(px, chartArea.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#2f6650";
      ctx.fillText(String(m.no), px, chartArea.top + 10 + row * 12);
    });
    // 実際の使用の記録は、下の端に別の印（× 休み／＋ 予定外）
    ctx.fillStyle = "#8a5a12";
    actual.forEach((a) => {
      const px = scales.x.getPixelForValue(a.x);
      if (inside(px)) ctx.fillText(a.type === "skip" ? "×" : "＋", px, chartArea.bottom - 3);
    });
    ctx.restore();
  },
};

const CareAnalysisUI = {
  startKey: "", // 前後を比べる起点（"商品id|開始日"）。保存しない

  _key(s) {
    return `${s.item.id}|${s.date || ""}`;
  },
  _change(r) {
    const slots = r.slots.map((s) => CareHistory.SLOT_LABELS[s]).join("・");
    return `${r.item.name}：${CareHistory.TYPE_LABELS[r.type]}${slots ? `（${slots}）` : ""}`;
  },
  _unit(key) {
    return key === "skinAge" ? "歳" : "";
  },

  // 推移のグラフに重ねる目印。first は最初の記録の日（横軸の0）
  marks(state, first, from, to) {
    const m = CareAnalysis.markers(state, from, to);
    const x = (date) => CycleLogic._diffDays(first, date);
    return {
      data: m,
      marks: m.groups.map((g, i) => ({ x: x(g.date), no: i + 1 })),
      actual: m.actual.map((a) => ({ x: x(a.date), type: a.type })),
    };
  },

  // 目印の説明（グラフの下）
  legend(g, m) {
    const d = m.data;
    if (!d.groups.length && !d.actual.length && !d.outside && !d.unknown.length) return "";
    const items = d.groups.map((x, i) => `<li>${i + 1}　${escapeHtml(g._ymdLabel(x.date))}　${x.changes.map((c) => escapeHtml(this._change(c))).join("／")}</li>`).join("");
    const actual = d.actual.map((a) => `<li>${a.type === "skip" ? "×" : "＋"}　${escapeHtml(g._ymdLabel(a.date))}　${escapeHtml(this._change(a))}</li>`).join("");
    let body = "";
    if (items) body += `<p class="skin-group-title">予定（ルーティン）の変更。番号は縦の点線</p><ul class="care-marks">${items}</ul>`;
    if (actual) body += `<p class="skin-group-title">実際の使用の記録。下の端の印</p><ul class="care-marks">${actual}</ul>`;
    if (d.outside) body += g._note(`このグラフの期間の外に、変更が${d.outside}件あります。`);
    if (d.unknown.length) body += g._note(`開始日が不明のため目印を出さない商品：${d.unknown.map((u) => u.item.name).join("、")}`);
    body += g._note("予定の変更は、実際に使ったことの記録ではありません。");
    return g._more("careMarks", `ケアの目印（変更 ${d.groups.length}日・使用の記録 ${d.actual.length}件）`, body);
  },

  coachCard(g, state, now) {
    const list = CareAnalysis.coach(state, now);
    if (!CareHistory.activeItems(state).length) return "";
    if (!list.length) return g._card("どのグラフを見る？", g._note("観察したい肌指標を登録した商品がありません。記録タブの「ケアの記録」で登録すると、ここに該当するグラフを案内します。"));
    const items = list
      .map(({ item, metrics, start, from }) => {
        const rows = metrics
          .map((m) => {
            const unit = this._unit(m.key);
            const label = SkinLogic.fieldOf(m.key).label;
            const latest = m.latest ? `最新 ${g._val(m.latest.value)}${unit}（${g._ymdLabel(m.latest.date)}）` : "値のある記録がありません";
            const recent = m.recent.days ? `${g._ymdLabel(from)}からの測定 ${m.recent.days}日・平均 ${g._val(m.recent.avg)}${unit}` : "直近90日の測定はありません";
            return `<p class="skin-point-head"><span>${escapeHtml(label)}</span></p><p class="cond-note">${escapeHtml(latest)}／${escapeHtml(recent)}</p>
              <button type="button" class="btn-text" data-care-trend="${m.key}">${escapeHtml(label)}の推移を見る</button>`;
          })
          .join("");
        const compare = start ? `<button type="button" class="btn-text" data-care-start="${escapeHtml(this._key(start))}">開始の前後を見る</button>` : "";
        const purpose = item.purpose ? `<p class="cond-note">目的：${escapeHtml(item.purpose)}</p>` : "";
        return `<li><p class="skin-care-head">${escapeHtml(item.name)}</p>${purpose}${rows}${compare}</li>`;
      })
      .join("");
    return g._card("どのグラフを見る？", `<ul class="skin-points">${items}</ul>${g._note("商品に登録した観察指標から案内しています。値の良し悪しや商品の効果は判定しません。")}`, "登録した観察指標と、直近90日の記録");
  },

  compareCard(g, state, now) {
    const starts = CareAnalysis.starts(state);
    if (!starts.length) return "";
    const title = "使い始めの前後で、値はどう並ぶ？";
    const sub = `開始日の前${CareAnalysis.WINDOW}日と後${CareAnalysis.WINDOW}日（開始当日は除く）の参考比較`;
    const start = starts.find((s) => this._key(s) === this.startKey) || starts[0];
    const options = starts
      .map((s) => `<option value="${escapeHtml(this._key(s))}"${s === start ? " selected" : ""}>${escapeHtml(`${s.item.name}（${s.date ? `${g._ymdLabel(s.date)}開始` : "開始日不明"}）`)}</option>`)
      .join("");
    let body = `<label class="form-field skin-analysis"><span>くらべる開始</span><select data-care-select="startKey">${options}</select></label>`;

    const known = SKIN_FIELDS.map((f) => f.key);
    const watched = (start.item.watchKeys || []).filter((k) => known.includes(k));
    const c = CareAnalysis.compare(state, start, watched.length ? watched : ["total"], now);
    if (c.status === "unknownStart") return g._card(title, body + g._note("開始日が不明のため、比較は保留です。"), sub, "care-compare");
    if (c.status === "future") return g._card(title, body + g._note("開始日がまだ先のため、比較は保留です。"), sub, "care-compare");

    // 測定元が不明の記録は、本人が同じ測定元と確認するまで比べない
    if (g._scope.selected === SkinSources.UNKNOWN && !g.sameSource) {
      body += g._note("測定元が確認できないため、前後の差は自動では出していません。");
      body += g._note("これまでの肌の記録が、すべて同じ診断・同じ機器のものなら、下のボタンで表示できます。この確認は保存しません。");
      body += `<button type="button" class="btn-secondary skin-wide" data-sg="sameSource" data-value="yes">同じ測定元の記録として見る</button>`;
      return g._card(title, body, sub, "care-compare");
    }

    if (!watched.length) body += g._note("この商品には観察指標が登録されていないため、肌スコアを表示しています。");
    const num = (p, unit) => (p.days ? `${g._val(p.avg)}${unit}` : "—");
    const rows = c.rows.map((r) => {
      const unit = this._unit(r.key);
      return [
        SkinLogic.fieldOf(r.key).label,
        { main: num(r.before, unit), sub: `${r.before.days}日` },
        { main: num(r.after, unit), sub: `${r.after.days}日` },
        r.ready ? `${SkinGraphLogic.signed(r.diff)}${unit}` : "保留",
      ];
    });
    body += g._table(["指標", "前の平均", "後の平均", "差"], rows);
    body += g._note(`前：${g._ymdLabel(c.before[0])}〜${g._ymdLabel(c.before[1])}／後：${g._ymdLabel(c.after[0])}〜${g._ymdLabel(c.after[1])}。件数は値のある測定日の数です。`);
    if (c.rows.some((r) => !r.ready)) body += g._note(`前と後のどちらかで測定日が${CareAnalysis.MIN_DAYS}日未満の指標は、差を出さず「保留」にしています。`);
    if (c.afterRunning) body += g._note("後の期間はまだ途中です。今日までの記録で表示しています。");
    if (c.others.length) {
      const same = c.others.filter((r) => r.date === c.date).length;
      body += `<p class="skin-group-title">この期間にはほかの変更もあります（${c.others.length}件${same ? `・うち開始日と同じ日 ${same}件` : ""}）</p><ul class="care-marks">${c.others
        .map((r) => `<li>${escapeHtml(g._ymdLabel(r.date))}　${escapeHtml(this._change(r))}</li>`)
        .join("")}</ul>`;
    }
    if (c.skipped || c.extra) body += g._note(`後の期間の使用の記録：休み ${c.skipped}日・予定外に使った ${c.extra}日。記録のない日に使ったかどうかは分かりません。`);
    body += g._note("この差は、商品だけの効果を示すものではありません。季節・周期・体調・ほかの変更も混ざります。");
    return g._card(title, body, sub, "care-compare");
  },

  bind(g, root, rerender) {
    root.querySelectorAll("[data-care-select]").forEach((s) =>
      s.addEventListener("change", () => {
        this.startKey = s.value;
        rerender();
      })
    );
    root.querySelectorAll("[data-care-start]").forEach((b) =>
      b.addEventListener("click", () => {
        this.startKey = b.dataset.careStart;
        rerender();
        const target = document.getElementById("care-compare");
        if (target && target.scrollIntoView) target.scrollIntoView({ block: "start" });
      })
    );
    root.querySelectorAll("[data-care-trend]").forEach((b) =>
      b.addEventListener("click", () => {
        g.sub = "trend";
        g.preset = b.dataset.careTrend;
        g.range = "3";
        g.phase = "";
        g.season = "";
        rerender();
        const target = document.getElementById("sg-trend-card");
        if (target && target.scrollIntoView) target.scrollIntoView({ block: "start" });
      })
    );
  },
};
