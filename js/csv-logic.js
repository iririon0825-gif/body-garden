// Body Garden — 分析用CSV書き出し（純粋関数。DOM・localStorageには触れない）
//
// 方針
//  - JSONバックアップ（backup.js）とは完全に別の機能。CSVから復元する機能は作らない。state は一切変更しない。
//  - 1日複数回ありうる記録（Protein・注射・体調）は、1件＝1行で出す（1日1行に押し込まない）。
//  - 記録が無い・読み取れない項目は常に空欄（""）。0を代入しない。
//  - 文字コード: UTF-8（BOM付き）。改行: CRLF。区切り: カンマ。RFC 4180準拠（カンマ・引用符・改行を含む値は引用符で囲み、内部の引用符は二重化）。
//  - CSVインジェクション対策: すべての文字列セル（数値セル以外）について、NFKC正規化前の先頭1文字が = + - @ タブ 復帰(CR) のいずれかなら、
//    先頭に ' を1つ追加してから出す。数値セル（typeof value==="number" && isFinite）には適用しない（数式として壊れるため）。
//  - 日付(YYYY-MM-DD)・時刻(HH:MM)はアプリの保存値をそのまま出す（タイムゾーン変換はしない）。
//    createdAt等のISO(UTC)だけ、書き出す端末のローカル時刻 "YYYY-MM-DD HH:MM:SS" に変換する。

const CsvLogic = {
  BOM: "﻿",
  CRLF: "\r\n",

  // ============ 値の整形・エスケープ ============

  // CSVインジェクション対策の対象になる先頭文字
  _DANGEROUS_LEAD: /^[=+\-@\t\r]/,

  // 1セル分の値を文字列化する。number はそのまま数値文字列、null/undefined は空欄、それ以外は文字列として対策・エスケープする
  cell(value) {
    if (value === null || value === undefined) return "";
    if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
    let s = typeof value === "string" ? value : String(value);
    if (this._DANGEROUS_LEAD.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
    return s;
  },

  // 1行分（配列）をCSVの1行に。最後は呼び出し側で CRLF を付ける
  row(cells) {
    return cells.map((v) => this.cell(v)).join(",");
  },

  // ヘッダー行＋データ行から、BOM付きCRLF区切りのCSVテキストを作る
  build(headers, rows) {
    const lines = [this.row(headers)];
    for (const r of rows) lines.push(this.row(r));
    return this.BOM + lines.join(this.CRLF) + this.CRLF;
  },

  // 小数の丸め（null安全。Calc.round1(null) は 0 になってしまうため、ここで null を先に弾く）
  _round1(v) {
    return v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10) / 10;
  },

  // ISO(UTC)文字列 → 書き出す端末のローカル時刻 "YYYY-MM-DD HH:MM:SS"。読めなければ null
  _localTs(iso) {
    if (typeof iso !== "string" || iso === "") return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  },

  _ymd(d) {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  },
  _hm(d) {
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
  },
  // UTCからのオフセット（分）を "+09:00" の形にする。export_info の注記用
  _tzOffsetLabel(d) {
    const m = -d.getTimezoneOffset();
    const sign = m >= 0 ? "+" : "-";
    const a = Math.abs(m);
    const p = (n) => String(n).padStart(2, "0");
    return `${sign}${p(Math.floor(a / 60))}:${p(a % 60)}`;
  },

  fileName(sheet, now = new Date()) {
    const p = (n) => String(n).padStart(2, "0");
    return `body-garden-${sheet}-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.csv`;
  },

  // ============ 各シートの定義 ============
  // { sheet, headers, build(state) } の配列。build は state を変更しない

  SHEET_LABELS: {
    weight: "体重",
    body_composition: "体組成",
    protein: "Protein",
    injections: "注射",
    injection_schedule: "注射の定例スケジュール変更",
    conditions: "体調・副作用",
    cycles: "月経",
    stock_products: "薬剤名",
    stock_orders: "在庫の注文",
    stock_receipts: "在庫の入庫",
    stock_charges: "在庫の費用明細",
    stock_adjustments: "在庫の調整",
    bowel: "排便",
    day_marks: "「なし」の宣言",
    placenta: "プラセンタ",
    skin: "肌",
    export_info: "書き出し情報",
  },

  _weightRecords(state) {
    return (state.dailyRecords || []).filter((r) => r && typeof r.weight === "number").slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  },
  buildWeight(state) {
    const headers = ["日付", "体重_kg", "BMI_アプリ計算", "メモ"];
    const rows = this._weightRecords(state).map((r) => [r.date, r.weight, this._round1(Calc.bmi(r.weight, state.profile && state.profile.heightCm)), r.comment || ""]);
    return { headers, rows };
  },

  _compositionRecords(state) {
    return (state.dailyRecords || [])
      .filter((r) => r && r.bodyComposition && typeof r.bodyComposition === "object" && Object.values(r.bodyComposition).some((v) => v !== null && v !== undefined))
      .slice()
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  },
  // 体組成の項目名（列ヘッダー）。COMPOSITION_FIELDS から機械的に作る（手書きしない）
  _compositionHeader(f) {
    if (f.key === "measuredWeight") return "測定体重_kg"; // dailyRecords.weight（weight.csvの体重）と別物だと分かる名前にする
    if (f.key === "bodyAge") return "体内年齢_歳";
    if (f.type === "string") return f.label;
    const unitSuffix = { kg: "_kg", "%": "_percent", bpm: "_bpm", kcal: "_kcal" }[f.unit] || "";
    return `${f.label}${unitSuffix}`;
  },
  buildBodyComposition(state) {
    const fields = typeof COMPOSITION_FIELDS !== "undefined" ? COMPOSITION_FIELDS : [];
    const headers = ["日付", "測定時刻", ...fields.map((f) => this._compositionHeader(f)), "メモ", "2回分混在", "取込日時", "更新日時"];
    const rows = this._compositionRecords(state).map((r) => {
      const meta = r.compositionMeta || null;
      const bc = r.bodyComposition || {};
      return [
        r.date,
        meta ? meta.measuredTime : null,
        ...fields.map((f) => (bc[f.key] === undefined ? null : bc[f.key])),
        r.comment || "", // 体重の無い日にも付きうるメモを、ここで欠落させない
        meta && meta.mixed ? "はい" : "",
        meta ? this._localTs(meta.importedAt) : null,
        meta ? this._localTs(meta.updatedAt) : null,
      ];
    });
    return { headers, rows };
  },

  _PROTEIN_TYPE_LABEL: { whey: "ホエイ", food: "食品", meal: "食事" },
  buildProtein(state) {
    const headers = ["ID", "日付", "時刻", "種別", "名称", "数量", "数量単位（現在の登録）", "基準量あたりg", "標準スプーン数", "タンパク質_g", "メモ", "記録日時"];
    const foods = new Map((state.registeredFoods || []).map((f) => [f.id, f]));
    const rows = (state.proteinEntries || [])
      .slice()
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.time < b.time ? -1 : a.time > b.time ? 1 : (a.id || 0) - (b.id || 0)))
      .map((e) => {
        let unit = "";
        if (e.sourceType === "whey") unit = "スプーン";
        else if (e.sourceType === "food") {
          const f = foods.get(e.sourceId);
          unit = f ? f.unit : "";
        }
        return [
          e.id,
          e.date,
          e.time || null,
          this._PROTEIN_TYPE_LABEL[e.sourceType] || e.sourceType || "",
          e.sourceName || "",
          e.quantity === undefined ? null : e.quantity,
          unit,
          e.unitProtein === undefined ? null : e.unitProtein,
          e.servingScoops === undefined ? null : e.servingScoops,
          e.proteinTotal === undefined ? null : e.proteinTotal,
          e.memo || "",
          this._localTs(e.createdAt),
        ];
      });
    return { headers, rows };
  },

  _INJ_STATUS_LABEL: { scheduled: "予定", administered: "投与済み", skipped: "見送り" },
  _INJ_KIND_LABEL: { regular: "定例", oneOffChange: "その回だけ変更", makeup: "臨時投与", manual: "手動", legacy: "旧データ" },
  _INJ_SKIP_LABEL: { missedUnder72h: "72時間未満のため見送り", missedUnknown: "判定不能のため見送り", userChoice: "本人の判断で見送り" },
  _INJ_CHECK_LABEL: { ge72: "72時間以上", lt72: "72時間未満", unknown: "判定できません", noHistory: "それまでの記録なし" },
  // 「在庫の扱い」。js/injection-logic.js の stockSummary（used = administered かつ stockCount が review/excluded 以外）と必ず一致させる
  _stockHandling(r) {
    if (r.status !== "administered") return "";
    if (r.stockCount === "excluded") return "数えない";
    if (r.stockCount === "review") return "確認待ち";
    return "数える"; // null・"counts"・未知の値は、stockSummaryと同じく「数える」側に倒す
  },
  // 注射部位の表示名。投与済みで、既知のIDのときだけ。未記録・知らないID・見送り・予定は空欄（0や「なし」にしない）
  _siteLabel(r) {
    if (r.status !== "administered" || typeof r.site !== "string" || typeof INJECTION_SITES === "undefined") return "";
    const s = INJECTION_SITES.find((x) => x.id === r.site);
    return s ? s.label : "";
  },
  buildInjections(state) {
    const headers = [
      "ID", "状態", "種別", "集計対象（投与済みのみ）", "定例日", "予定日", "予定時刻", "実施日", "実施時刻",
      "用量_mg", "用量を確認", "見送り理由", "72時間判定", "在庫の扱い", "在庫算入", "メモ", "作成日時", "更新日時",
      "注射部位", // v1.1で末尾に追加（既存の列の名前・順番は変えない）
      "薬剤名", // v34で末尾に追加。本人が設定した記録だけ。空欄は未設定
    ];
    const rows = (state.injections || [])
      .slice()
      .sort((a, b) => {
        const ka = [a.administeredAt || a.scheduledAt || a.regularDate || "", a.administeredTime || a.scheduledTime || "", typeof a.id === "number" ? a.id : 0];
        const kb = [b.administeredAt || b.scheduledAt || b.regularDate || "", b.administeredTime || b.scheduledTime || "", typeof b.id === "number" ? b.id : 0];
        for (let i = 0; i < 3; i++) {
          if (ka[i] < kb[i]) return -1;
          if (ka[i] > kb[i]) return 1;
        }
        return 0;
      })
      .map((r) => {
        const handling = this._stockHandling(r);
        return [
          r.id,
          this._INJ_STATUS_LABEL[r.status] || r.status || "",
          this._INJ_KIND_LABEL[r.kind] || r.kind || "",
          r.status === "administered" ? "投与済み" : "",
          r.regularDate || null,
          r.scheduledAt || null,
          r.scheduledTime || null,
          r.administeredAt || null,
          r.administeredTime || null,
          r.dose === undefined ? null : r.dose,
          r.doseConfirmedDifferent ? "はい" : "",
          r.skipReason ? this._INJ_SKIP_LABEL[r.skipReason] || r.skipReason : "",
          r.missedCheck && r.missedCheck.result ? this._INJ_CHECK_LABEL[r.missedCheck.result] || r.missedCheck.result : "",
          handling,
          handling === "数える" ? 1 : "",
          r.comment || "",
          this._localTs(r.createdAt),
          this._localTs(r.updatedAt),
          this._siteLabel(r),
          this._productName(state, r.productId),
        ];
      });
    return { headers, rows };
  },

  // ---- 在庫（v8） ----
  _list(v) {
    return Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : [];
  },
  _productName(state, id) {
    if (id === null || id === undefined) return "";
    const p = this._list(state && state.stockProducts).find((x) => String(x.id) === String(id));
    return p ? p.name : "";
  },
  _byId(list) {
    return list.slice().sort((a, b) => (a.id || 0) - (b.id || 0));
  },
  buildStockProducts(state) {
    const headers = ["ID", "薬剤名", "登録日時", "更新日時"];
    const rows = this._byId(this._list(state.stockProducts)).map((p) => [p.id, p.name, this._localTs(p.createdAt), this._localTs(p.updatedAt)]);
    return { headers, rows };
  },
  buildStockOrders(state) {
    const S = typeof StockLogic !== "undefined" ? StockLogic : null; // 本数の計算は stock-logic.js だけで行う
    const headers = ["注文ID", "薬剤名", "用量_mg", "注文本数", "入庫済み本数", "キャンセル本数", "到着待ち本数", "注文日", "到着予定日", "購入先", "メモ", "登録日時", "更新日時"];
    const rows = this._byId(this._list(state.stockOrders)).map((o) => [
      o.id,
      this._productName(state, o.productId),
      o.doseMg,
      o.quantity,
      S ? S.receivedPens(o) : null,
      o.cancelledQuantity,
      S ? S.awaitingPens(o) : null,
      o.orderedDate || null,
      o.expectedDate || null,
      o.vendor || "",
      o.memo || "",
      this._localTs(o.createdAt),
      this._localTs(o.updatedAt),
    ]);
    return { headers, rows };
  },
  buildStockReceipts(state) {
    const headers = ["入庫ID", "注文ID", "届いた日", "本数", "状態", "メモ", "登録日時", "取消日時"];
    const rows = this._list(state.stockOrders)
      .flatMap((o) => this._list(o.receipts).map((r) => ({ o, r })))
      .sort((a, b) => (a.r.id || 0) - (b.r.id || 0))
      .map(({ o, r }) => [r.id, o.id, r.date, r.quantity, r.voidedAt ? "取り消し" : "有効", r.memo || "", this._localTs(r.createdAt), this._localTs(r.voidedAt)]);
    return { headers, rows };
  },
  _CHARGE_KIND_LABEL: { drug: "薬剤費", shipping: "送料", consultation: "診察料", other: "その他" },
  _AMOUNT_STATUS_LABEL: { estimate: "見込", final: "確定" },
  _PAYMENT_STATUS_LABEL: { unpaid: "未決済", paid: "決済済み", unknown: "不明" },
  buildStockCharges(state) {
    const headers = ["明細ID", "対象", "注文ID", "項目", "金額_円", "金額の状態", "支払い", "支払日", "送料込み", "メモ"];
    const opening = state.injectionStock && state.injectionStock.openingPurchase;
    const entries = this._list(opening && opening.charges)
      .map((c) => ({ c, target: "当初の購入", orderId: null }))
      .concat(this._list(state.stockOrders).flatMap((o) => this._list(o.charges).map((c) => ({ c, target: "追加の注文", orderId: o.id }))));
    const rows = entries
      .sort((a, b) => (a.c.id || 0) - (b.c.id || 0))
      .map(({ c, target, orderId }) => [
        c.id,
        target,
        orderId,
        this._CHARGE_KIND_LABEL[c.kind] || c.kind || "",
        c.amountYen === null || c.amountYen === undefined ? null : c.amountYen, // 未入力は空欄。0円は0
        this._AMOUNT_STATUS_LABEL[c.amountStatus] || "",
        this._PAYMENT_STATUS_LABEL[c.paymentStatus] || "",
        c.paidDate || null,
        c.includesShipping ? "はい" : "",
        c.memo || "",
      ]);
    return { headers, rows };
  },
  _ADJUST_REASON_LABEL: { discard: "廃棄", correction: "数え違いの訂正" },
  buildStockAdjustments(state) {
    const headers = ["調整ID", "日付", "本数", "理由", "薬剤名", "用量_mg", "状態", "メモ", "登録日時", "取消日時"];
    const rows = this._byId(this._list(state.stockAdjustments)).map((a) => [
      a.id,
      a.date,
      a.pens,
      this._ADJUST_REASON_LABEL[a.reason] || a.reason || "",
      this._productName(state, a.productId),
      a.doseMg === undefined ? null : a.doseMg,
      a.voidedAt ? "取り消し" : "有効",
      a.memo || "",
      this._localTs(a.createdAt),
      this._localTs(a.voidedAt),
    ]);
    return { headers, rows };
  },

  _SCHEDULE_TYPE_LABEL: { set: "設定", weekdayChange: "曜日変更", timeChange: "時刻変更", clear: "解除" },
  buildInjectionSchedule(state) {
    const headers = [
      "変更ID", "変更日時", "種別",
      "変更前_曜日(0=日)", "変更前_時刻", "変更前_適用開始日",
      "変更後_曜日(0=日)", "変更後_時刻", "変更後_適用開始日",
      "72時間判定", "置き換えた予定ID",
    ];
    const sch = (state.injectionSchedule && state.injectionSchedule.history) || [];
    const rows = sch.map((h) => [
      h.id,
      this._localTs(h.changedAt),
      this._SCHEDULE_TYPE_LABEL[h.type] || h.type || "",
      h.from ? h.from.weekday : null,
      h.from ? h.from.time : null,
      h.from && h.from.effectiveFrom ? h.from.effectiveFrom : null, // from に適用開始日は記録されないため、常に空欄になる
      h.to ? h.to.weekday : null,
      h.to ? h.to.time : null,
      h.to && h.to.effectiveFrom ? h.to.effectiveFrom : null,
      h.check && h.check.result ? this._INJ_CHECK_LABEL[h.check.result] || h.check.result : "",
      h.replacedScheduledId === undefined ? null : h.replacedScheduledId,
    ]);
    return { headers, rows };
  },

  buildConditions(state) {
    const F = typeof CONDITION_SYMPTOMS !== "undefined" ? CONDITION_SYMPTOMS : [];
    const headers = ["ID", "日付", "時刻", "段階", "保存値", ...F.map((s) => s.label), "症状一覧", "メモ", "記録日時"];
    const CL = typeof ConditionLogic !== "undefined" ? ConditionLogic : null;
    const rows = (state.conditionEntries || [])
      .slice()
      .sort((a, b) => (typeof a.id === "number" && typeof b.id === "number" ? a.id - b.id : a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      .map((e) => {
        const syms = Array.isArray(e.symptoms) ? e.symptoms : [];
        const display = CL ? CL.displayLevel(e.level) : e.level;
        const label = display === null || display === undefined ? "" : CL ? CL.levelLabel(e.level) : display;
        return [
          e.id,
          e.date,
          e.time || null,
          label,
          e.level === undefined ? null : e.level,
          ...F.map((s) => (syms.includes(s.id) ? 1 : "")),
          syms.map((id) => (F.find((s) => s.id === id) || { label: id }).label).join("・"),
          e.comment || "",
          this._localTs(e.createdAt),
        ];
      });
    return { headers, rows };
  },

  buildCycles(state) {
    const headers = ["ID", "開始日", "終了日", "日数", "メモ", "記録日時", "更新日時"];
    const CL = typeof CycleLogic !== "undefined" ? CycleLogic : null;
    const rows = (state.cycleEntries || [])
      .slice()
      .sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : (a.id || 0) - (b.id || 0)))
      .map((e) => {
        const days = e.endDate && CL ? CL._diffDays(e.startDate, e.endDate) + 1 : null;
        return [e.id, e.startDate, e.endDate || null, days, e.comment || "", this._localTs(e.createdAt), this._localTs(e.updatedAt)];
      });
    return { headers, rows };
  },

  // ---- v9: 排便・宣言・プラセンタ ----
  _byDate(list) {
    return list.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.time || "").localeCompare(String(b.time || "")) || (a.id || 0) - (b.id || 0));
  },
  _BOWEL_KIND_LABEL: { normal: "あり", hard: "硬便", diarrhea: "下痢" },
  buildBowel(state) {
    const headers = ["ID", "日付", "時刻", "種類", "残便感", "メモ", "記録日時", "更新日時"];
    const rows = this._byDate(this._list(state.bowelEntries)).map((e) => [
      e.id,
      e.date,
      e.time || null,
      this._BOWEL_KIND_LABEL[e.kind] || e.kind || "",
      e.residual === true ? "あり" : e.residual === false ? "なし" : "", // 未入力は空欄
      e.memo || "",
      this._localTs(e.createdAt),
      this._localTs(e.updatedAt),
    ]);
    return { headers, rows };
  },

  _DAY_MARK_LABEL: { noBowel: "排便なし", noProteinSupplement: "補給なし" },
  // 実績がある日の宣言は、残っていても無効（画面の状態と同じ規則）。知らない種類は判定しない
  _markStatus(state, mark) {
    if (!DAY_MARK_TYPES.includes(mark.type)) return "";
    return DayMarkLogic.isEffective(state, mark) ? "有効" : "実績により無効";
  },
  buildDayMarks(state) {
    const headers = ["ID", "日付", "宣言", "有効／無効", "記録日時"];
    const rows = this._byDate(this._list(state.dayMarks)).map((m) => [m.id, m.date, this._DAY_MARK_LABEL[m.type] || m.type || "", this._markStatus(state, m), this._localTs(m.createdAt)]);
    return { headers, rows };
  },

  // 周期Day・フェーズは右端の2列。書き出す時点の月経の記録から計算する（計算できない日は空欄）
  buildPlacenta(state, now = new Date()) {
    const headers = ["ID", "日付", "時刻", "製剤名", "アンプル数_A", "メモ", "入力元", "記録日時", "更新日時", "周期Day", "フェーズ"];
    const cycle = (date) => {
      if (typeof SkinLogic === "undefined") return ["", ""];
      const a = SkinLogic.auto(state, date, now);
      return a.day === null ? ["", ""] : [a.day, SKIN_PHASE_LABELS[a.phase] || SKIN_PHASE_LABELS.unknown];
    };
    const rows = this._byDate(this._list(state.placentaEntries)).map((e) => [
      e.id,
      e.date,
      e.time || null,
      e.productName || "",
      e.ampoules,
      e.memo || "",
      e.source === "import" ? "取り込み" : "アプリ",
      this._localTs(e.createdAt),
      this._localTs(e.updatedAt),
      ...cycle(e.date),
    ]);
    return { headers, rows };
  },

  // 肌の記録。季節・周期Day・フェーズは保存値ではなく、書き出す時点で表示と同じ計算（SkinLogic.resolve）で出す。手で直した値がある過去・当日の記録は、その値。未来の日付は分析に使わないので空・不明（原値は「手入力」の2列に出す）
  buildSkin(state, now = new Date()) {
    const headers = ["ID", "日付", ...SKIN_FIELDS.map((f) => f.csv), "季節", "周期Day", "フェーズ", "手動で直した", "手入力Day", "手入力フェーズ", "メモ", "入力元", "記録日時", "更新日時"];
    const rows = this._byDate(this._list(state.skinEntries)).map((e) => {
      const r = typeof SkinLogic !== "undefined" ? SkinLogic.resolve(state, e, now) : { season: null, day: null, phaseLabel: "", dayOverridden: false, phaseOverridden: false, override: { cycleDay: null, phase: null } };
      const manual = r.dayOverridden && r.phaseOverridden ? "Dayとフェーズ" : r.dayOverridden ? "Day" : r.phaseOverridden ? "フェーズ" : "";
      return [
        e.id,
        e.date,
        ...SKIN_FIELDS.map((f) => (typeof e[f.key] === "number" ? e[f.key] : null)),
        r.season ? SkinLogic.SEASON_LABELS[r.season] : "",
        r.day,
        r.phaseLabel,
        manual,
        r.override.cycleDay, // 手で入れた原値（未来の日付でもそのまま。周期Day・フェーズ列は分析に使う値なので、未来日は空・不明）
        r.override.phase ? SKIN_PHASE_LABELS[r.override.phase] || "" : "",
        e.memo || "",
        e.source === "import" ? "取り込み" : "アプリ",
        this._localTs(e.createdAt),
        this._localTs(e.updatedAt),
      ];
    });
    return { headers, rows };
  },

  // 肌の全項目CSV（v36.6.2）：通常の23列に、旧ツールの参考値3列を足す。「すべて書き出す」には入れない
  SKIN_LEGACY_COLUMNS: [
    ["avgCycle", "平均周期（旧・参考）"],
    ["cycleLength", "実績周期長（旧・参考）"],
    ["lutealLen", "黄体期長（旧・参考）"],
  ],
  buildSkinFull(state, now = new Date()) {
    const base = this.buildSkin(state, now);
    const byId = new Map(this._list(state.skinEntries).map((e) => [e.id, e]));
    return {
      headers: [...base.headers, ...this.SKIN_LEGACY_COLUMNS.map((c) => c[1]), "測定元"],
      rows: base.rows.map((r) => {
        const entry = byId.get(r[0]) || {};
        const legacy = entry.legacy || {};
        const source = typeof SkinSources !== "undefined" ? SkinSources.label(state, SkinSources.idOf(entry)) : "不明";
        return [...r, ...this.SKIN_LEGACY_COLUMNS.map(([k]) => (legacy[k] === undefined ? null : legacy[k])), source];
      }),
    };
  },

  buildExportInfo(state, now = new Date()) {
    const weight = this._weightRecords(state);
    const comp = this._compositionRecords(state);
    const injections = state.injections || [];
    const byStatus = { scheduled: 0, administered: 0, skipped: 0 };
    for (const r of injections) if (byStatus[r.status] !== undefined) byStatus[r.status] += 1;
    let counts = 0;
    let excluded = 0;
    let review = 0;
    for (const r of injections) {
      if (r.status !== "administered") continue;
      const h = this._stockHandling(r);
      if (h === "数える") counts += 1;
      else if (h === "数えない") excluded += 1;
      else if (h === "確認待ち") review += 1;
    }
    const administeredNoDate = injections.filter((r) => r.status === "administered" && !r.administeredAt).length;
    const initial = state.injectionStock ? state.injectionStock.initialPens : null;
    // 残り本数は画面と同じ計算元（stock-logic.js）。無ければ出さない（式を複製しない）
    const stock = typeof StockLogic !== "undefined" && initial !== null ? StockLogic.summary(state) : null;
    const reg = state.injectionSchedule && state.injectionSchedule.regular;
    const headers = ["項目", "値"];
    const rows = [
      ["書き出し日時", this._localTs(now.toISOString())],
      ["タイムゾーン（この書き出しの基準）", `UTC${this._tzOffsetLabel(now)}`],
      ["schemaVersion", state.schemaVersion === undefined ? null : state.schemaVersion],
      ["weight 件数（体重のある日）", weight.length],
      ["body_composition 件数（体組成のある日）", comp.length],
      ["protein 件数", (state.proteinEntries || []).length],
      ["injections 件数（全件）", injections.length],
      ["injections 内訳_予定", byStatus.scheduled],
      ["injections 内訳_投与済み", byStatus.administered],
      ["injections 内訳_見送り", byStatus.skipped],
      ["injections 投与済みのうち実施日なし（旧データ）", administeredNoDate],
      ["conditions 件数", (state.conditionEntries || []).length],
      ["cycles 件数", (state.cycleEntries || []).length],
      ["bowel 件数", this._list(state.bowelEntries).length],
      ["day_marks 件数", this._list(state.dayMarks).length],
      ["placenta 件数", this._list(state.placentaEntries).length],
      ["skin 件数", this._list(state.skinEntries).length],
      ["身長_cm", state.profile ? state.profile.heightCm : null],
      ["在庫_初期本数", initial],
      ["在庫_数える本数", counts],
      ["在庫_数えない本数", excluded],
      ["在庫_確認待ち本数", review],
      ["在庫_入庫本数", stock ? stock.received : null],
      ["在庫_調整本数", stock ? stock.adjusted : null],
      ["在庫_到着待ち本数", stock ? stock.awaiting : null],
      ["在庫_残り本数", stock ? stock.remaining : null],
      ["定例_曜日(0=日)", reg ? reg.weekday : null],
      ["定例_時刻", reg ? reg.time : null],
      ["定例_適用開始日", reg ? reg.effectiveFrom : null],
      ["用量基準_mg", state.injectionSchedule ? state.injectionSchedule.baseDoseMg : null],
      ["注記", "体調の症状7列は「選択されていない」ことを示すだけで、「症状が無いことを確認した」ことは意味しません（HOMEからの記録は症状を選べません）。"],
      ["注記", "Protein『基準量あたりg』は、ホエイでは標準スプーン数（別列）に対しての量です。1スプーンあたりではありません。"],
      ["注記", "Protein『数量単位（現在の登録）』は書き出し時点の登録名です。記録当時の表記とは異なる場合があります。"],
      ["注記", "注射部位は v1.1 以降に記録・補完した分だけです。空欄は未記録で、投与しなかったことや部位が無いことを意味しません。"],
      ["注記", "プラセンタの周期Day・フェーズは、書き出した時点の月経の記録から計算した値です。"],
      ["注記", "このCSVは分析用です。この内容からアプリへ復元する機能はありません。復元にはJSONバックアップを使ってください。"],
    ];
    return { headers, rows };
  },

  // 全シート（exportInfo込み）を {sheet, labelJa, headers, rows} の配列で返す
  buildAll(state, now = new Date()) {
    const w = this.buildWeight(state);
    const c = this.buildBodyComposition(state);
    const p = this.buildProtein(state);
    const i = this.buildInjections(state);
    const s = this.buildInjectionSchedule(state);
    const cd = this.buildConditions(state);
    const cy = this.buildCycles(state);
    const info = this.buildExportInfo(state, now);
    return [
      { sheet: "weight", ...w },
      { sheet: "body_composition", ...c },
      { sheet: "protein", ...p },
      { sheet: "injections", ...i },
      { sheet: "injection_schedule", ...s },
      { sheet: "conditions", ...cd },
      { sheet: "cycles", ...cy },
      { sheet: "stock_products", ...this.buildStockProducts(state) },
      { sheet: "stock_orders", ...this.buildStockOrders(state) },
      { sheet: "stock_receipts", ...this.buildStockReceipts(state) },
      { sheet: "stock_charges", ...this.buildStockCharges(state) },
      { sheet: "stock_adjustments", ...this.buildStockAdjustments(state) },
      { sheet: "bowel", ...this.buildBowel(state) },
      { sheet: "day_marks", ...this.buildDayMarks(state) },
      { sheet: "placenta", ...this.buildPlacenta(state, now) },
      { sheet: "skin", ...this.buildSkin(state, now) },
      { sheet: "export_info", ...info },
    ];
  },

  // {sheet, headers, rows} → {sheet, fileName, text}
  toFile(def, now = new Date()) {
    return { sheet: def.sheet, labelJa: this.SHEET_LABELS[def.sheet] || def.sheet, fileName: this.fileName(def.sheet, now), text: this.build(def.headers, def.rows) };
  },
};
