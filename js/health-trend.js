// Body Garden — 健診の経年比較の組み立て（v36.9.2）。読むだけで、何も書き換えない。
// - 数値を並べるのは、確認済で取り消していない結果だけ（HealthLogic.isComparable）
// - 欠けた回は埋めない。単位か測定法が違う値は、同じ線にしない
// - 良し悪し・改善・悪化の判定はしない

const HealthTrend = {
  CHECKUP_TYPES: ["定期健診", "人間ドック"],

  // 観察の目的。上から順に当てはめる（ヘモグロビンA1c は血糖、尿アルブミンは腎機能）
  GROUPS: [
    { key: "lipid", label: "脂質", words: ["コレステロール", "中性脂肪", "トリグリセ"], codes: ["LDL", "HDL", "TG", "NONHDL", "NON-HDL"] },
    { key: "glucose", label: "血糖", words: ["血糖", "グルコース", "ヘモグロビンA1C", "インスリン", "尿糖"], codes: ["HBA1C"] },
    { key: "kidney", label: "腎機能", words: ["クレアチニン", "尿素窒素", "尿蛋白", "尿たんぱく", "尿タンパク", "尿潜血", "尿アルブミン", "尿酸"], codes: ["EGFR", "BUN"] },
    { key: "liver", label: "肝機能", words: ["ビリルビン", "アルブミン"], codes: ["AST", "ALT", "GOT", "GPT", "ALP", "LDH", "GTP", "GT"] },
    { key: "pressure", label: "血圧", words: ["血圧", "収縮期", "拡張期"], codes: [] },
    { key: "anemia", label: "貧血", words: ["ヘモグロビン", "血色素", "赤血球", "ヘマトクリット", "血清鉄", "フェリチン"], codes: ["HB", "HT", "RBC", "MCV", "MCH", "MCHC"] },
    { key: "body", label: "体型", words: ["身長", "体重", "腹囲", "体脂肪"], codes: ["BMI"] },
    { key: "other", label: "その他", words: [], codes: [] },
  ],

  // 採血・採尿のときの条件（空腹時・食後など）で値が変わる項目。条件を保存する欄はまだ無い。
  // 返り値: "採尿" | "採血" | ""
  conditionKind(name) {
    const n = this._norm(name);
    if (n.includes("尿糖") || (n.includes("尿") && n.includes("グルコース"))) return "採尿";
    const blood = ["血糖", "グルコース", "中性脂肪", "トリグリセ", "インスリン"].some((w) => n.includes(w)) || /(^|[^A-Z])TG($|[^A-Z])/.test(n);
    return blood ? "採血" : "";
  },

  _norm(v) {
    return String(v === undefined || v === null ? "" : v).normalize("NFKC").replace(/\s/g, "").toUpperCase();
  },

  // 項目の分類に「脂質」などと書いてあればそれを使い、なければ項目名で分ける
  groupOf(name, category) {
    const c = this._norm(category);
    const byCategory = c && this.GROUPS.find((g) => this._norm(g.label) === c);
    if (byCategory) return byCategory.key;
    const n = this._norm(name);
    const hit = this.GROUPS.find((g) => g.words.some((w) => n.includes(this._norm(w))) || g.codes.some((code) => new RegExp(`(^|[^A-Z])${code}($|[^A-Z0-9])`).test(n)));
    return hit ? hit.key : "other";
  },

  valueText(r) {
    return r.state === "測定" ? `${r.rawValue} ${r.rawUnit}`.trim() : r.state;
  },

  // 基準値は原文を優先。数値の上下限しか無ければ、それを書く
  refText(r) {
    if (r.rawRefText) return r.rawRefText;
    return r.refLow !== null || r.refHigh !== null ? `${r.refLow ?? ""}〜${r.refHigh ?? ""}` : "";
  },

  // scope: "checkup"（定期健診・人間ドック）か "all"（外来採血・再検査も）。列は古い順
  columns(data, scope) {
    const active = data.exams.filter((e) => !e.voidedAt && e.status !== "予定");
    const columns = active.filter((e) => scope === "all" || this.CHECKUP_TYPES.includes(e.type)).sort((a, b) => a.date.localeCompare(b.date) || a.examId.localeCompare(b.examId));
    return { columns, hidden: active.length - columns.length, voided: data.exams.filter((e) => e.voidedAt).length };
  },

  // 1マス。kind: value | unconfirmed | voided | state | none（未検査）
  // ai: true のとき、本人確認済みの値が無いマスだけ、AI照合済みの値を別の kind で出す
  _cell(data, results, ai) {
    const comparable = results.filter((r) => HealthLogic.isComparable(data, r));
    const waiting = results.filter((r) => !r.voidedAt && !HealthLogic.isConfirmed(r)).length;
    if (comparable.length) return { kind: "value", results: comparable, waiting };
    const checked = ai ? results.filter((r) => HealthLogic.reviewState(data, r) === "ai") : [];
    if (checked.length) return { kind: "ai", results: checked, waiting: waiting - checked.length };
    if (waiting) return { kind: "unconfirmed", results: [], waiting };
    const states = results.filter((r) => !r.voidedAt);
    if (states.length) return { kind: "state", results: states, waiting };
    return { kind: results.length ? "voided" : "none", results: [], waiting };
  },

  // 項目ごとの行。同じ項目とみなすのは、登録項目の名前か原本の項目名が同じもの
  rows(data, columns, ai) {
    const ids = new Set(columns.map((e) => e.examId));
    const map = new Map();
    for (const r of data.results) {
      if (!ids.has(r.examId)) continue;
      const item = r.itemId ? data.items.find((i) => i.itemId === r.itemId) : null;
      const name = item ? item.name : r.rawName;
      const key = this._norm(name);
      if (!map.has(key)) map.set(key, { key, name, category: item ? item.category : "", byExam: new Map() });
      const row = map.get(key);
      if (item && item.category) row.category = item.category;
      if (!row.byExam.has(r.examId)) row.byExam.set(r.examId, []);
      row.byExam.get(r.examId).push(r);
    }
    const order = this.GROUPS.map((g) => g.key);
    return [...map.values()]
      .map((row) => {
        const cells = columns.map((e) => this._cell(data, row.byExam.get(e.examId) || [], ai));
        const units = new Set(cells.flatMap((c) => (c.kind === "value" || c.kind === "ai" ? c.results.map((r) => this._norm(r.rawUnit)) : [])));
        return { name: row.name, group: this.groupOf(row.name, row.category), condition: this.conditionKind(row.name), cells, mixedUnits: units.size > 1 };
      })
      .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.name.localeCompare(b.name, "ja"));
  },

  // グラフ1枚ぶんずつ。単位と測定法の組ごとに分け、欠けた回は null のまま
  series(columns, row) {
    const map = new Map();
    let excluded = 0;
    row.cells.forEach((cell, i) => {
      if (cell.kind !== "value" && cell.kind !== "ai") return;
      for (const r of cell.results) {
        // 不等号つきと、数値に読めない値は、点にしない（表には出る）
        if (r.valueType !== "num" || r.valueNum === null || r.comparator) {
          excluded++;
          continue;
        }
        const key = `${this._norm(r.rawUnit)}|${this._norm(r.method)}`;
        if (!map.has(key)) map.set(key, { unit: r.rawUnit, method: r.method, points: columns.map(() => null), extra: 0 });
        const s = map.get(key);
        // 同じ回に2つ以上あるときは、最初の1つだけを点にする
        if (s.points[i]) s.extra++;
        else s.points[i] = Object.assign({ y: r.valueNum, result: r, exam: columns[i] }, cell.kind === "ai" ? { ai: true } : {});
      }
    });
    return { series: [...map.values()], excluded };
  },

  // 文章・定性の結果と、健診の所見メモ（新しい順）
  findings(data, columns, ai) {
    return [...columns].reverse().map((e) => {
      const text = HealthLogic.resultsOf(data, e.examId).filter((r) => r.valueType !== "num");
      const checked = ai ? text.filter((r) => HealthLogic.reviewState(data, r) === "ai") : [];
      return {
        exam: e,
        note: e.note,
        results: text.filter((r) => HealthLogic.isComparable(data, r)),
        aiResults: checked,
        waiting: text.filter((r) => !r.voidedAt && !HealthLogic.isConfirmed(r)).length - checked.length,
      };
    }).filter((x) => x.note || x.results.length || x.aiResults.length || x.waiting);
  },
};
