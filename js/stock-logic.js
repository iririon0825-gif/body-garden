// Body Garden — 注射の在庫のロジック（純粋関数。DOM・localStorageには触れない）
//
// 残数の計算は、このファイルが唯一の計算元（画面・復元確認・CSVはすべてここを使う）。残数は保存せず毎回計算する。
//   総残数 = 当初在庫(initialPens) + 入庫の合計 + 調整の合計 − 使用した本数
//     使用した本数 = 投与済み(administered)で stockCount が review / excluded 以外の記録の数（1回につき1本）
//     入庫・調整は、取り消し(voidedAt)されていないものだけ。到着待ちは足さない。0で切り捨てない。
// 当初の内訳(openingBreakdown)は、当初在庫の用量・薬剤の説明で、本数を増やさない（残数の式は読まない）。
// 薬剤名は本人が登録・設定したものだけを使う。記録へ推測して割り当てない（投与の画面だけは、条件がそろうとき前回の薬剤名を選んだ状態で開き、
// 本人が確認して保存する。injection-logic.js の productSuggestion）。別の用量・別の薬剤を置き換えられるものとして扱わない。
//
// apply* は state を直接書き換える（保存は呼び出し側）。失敗時は state を変更しない。

const StockLogic = {
  ADJUSTMENT_REASONS: ["discard", "correction"],
  CHARGE_KINDS: ["drug", "shipping", "consultation", "other"],
  AMOUNT_STATUSES: ["estimate", "final"],
  PAYMENT_STATUSES: ["unpaid", "paid", "unknown"],
  MAX_PENS: 1000,
  NAME_MAX: 100,
  MEMO_MAX: 500,

  // ============ 取り出し（欠けた・壊れた配列でも例外を出さない） ============

  _isObj(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  },
  _list(v) {
    return Array.isArray(v) ? v.filter((x) => this._isObj(x)) : [];
  },
  _int(v) {
    return Number.isInteger(v) ? v : 0;
  },
  _dose(v) {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  },
  products(state) {
    return this._list(state && state.stockProducts);
  },
  orders(state) {
    return this._list(state && state.stockOrders);
  },
  adjustments(state) {
    return this._list(state && state.stockAdjustments);
  },
  receiptsOf(order) {
    return this._list(order && order.receipts);
  },
  activeReceipts(order) {
    return this.receiptsOf(order).filter((r) => !r.voidedAt);
  },
  activeAdjustments(state) {
    return this.adjustments(state).filter((a) => !a.voidedAt);
  },
  findProduct(state, id) {
    return id === null || id === undefined ? null : this.products(state).find((p) => String(p.id) === String(id)) || null;
  },
  productName(state, id) {
    const p = this.findProduct(state, id);
    return p ? p.name : null;
  },
  // 参照先の無い productId は「不明」(null)
  _productKey(state, id) {
    const p = this.findProduct(state, id);
    return p ? p.id : null;
  },

  receivedPens(order) {
    return this.activeReceipts(order).reduce((n, r) => n + this._int(r.quantity), 0);
  },
  awaitingPens(order) {
    return Math.max(0, this._int(order && order.quantity) - this.receivedPens(order) - this._int(order && order.cancelledQuantity));
  },

  isCounted(rec) {
    return !!rec && rec.status === "administered" && rec.stockCount !== "review" && rec.stockCount !== "excluded";
  },
  countedRecords(state) {
    return this._list(state && state.injections).filter((r) => this.isCounted(r));
  },
  // 残りの計算に含む投与のうち、薬剤名が未設定（参照先が無いものを含む）の記録
  unnamedCountedRecords(state) {
    return this.countedRecords(state).filter((r) => this._productKey(state, r.productId) === null);
  },

  // ============ 総残数 ============

  summary(state) {
    const received = this.orders(state).reduce((n, o) => n + this.receivedPens(o), 0);
    const adjusted = this.activeAdjustments(state).reduce((n, a) => n + this._int(a.pens), 0);
    const awaiting = this.orders(state).reduce((n, o) => n + this.awaitingPens(o), 0);
    // 在庫の設定が無い状態では、全件を数えて差し引かない（要確認として扱う）
    if (!state || !this._isObj(state.injectionStock)) {
      const initial = INJECTION_STOCK_INITIAL_PENS;
      return { initial, received, adjusted, awaiting, used: 0, remaining: initial + received + adjusted, over: false, needsReview: true, reviewRecords: [] };
    }
    const initial = state.injectionStock.initialPens;
    const reviewRecords = this._list(state.injections).filter((r) => r.status === "administered" && r.stockCount === "review");
    const used = this.countedRecords(state).length;
    const remaining = initial + received + adjusted - used;
    return { initial, received, adjusted, awaiting, used, remaining, over: remaining < 0, needsReview: reviewRecords.length > 0, reviewRecords };
  },

  // ============ 用量別・薬剤別 ============

  openingRows(state) {
    const st = state && state.injectionStock;
    return st && Array.isArray(st.openingBreakdown) ? this._list(st.openingBreakdown) : null;
  },
  // 当初の内訳が、当初在庫の本数とちょうど合っているか
  openingComplete(state) {
    const st = state && state.injectionStock;
    if (!st) return false;
    if (st.initialPens === 0) return true;
    const rows = this.openingRows(state);
    return !!rows && rows.reduce((n, r) => n + this._int(r.pens), 0) === st.initialPens;
  },

  // 供給（当初の内訳・入庫・調整）の一覧
  _supply(state) {
    const out = [];
    if (this.openingComplete(state)) {
      for (const r of this.openingRows(state) || []) {
        if (this._int(r.pens) !== 0) out.push({ source: "opening", doseMg: this._dose(r.doseMg), productId: this._productKey(state, r.productId), pens: this._int(r.pens) });
      }
    }
    for (const o of this.orders(state)) {
      for (const r of this.activeReceipts(o)) {
        out.push({ source: "receipt", doseMg: this._dose(o.doseMg), productId: this._productKey(state, o.productId), pens: this._int(r.quantity) });
      }
    }
    for (const a of this.activeAdjustments(state)) {
      out.push({ source: "adjustment", doseMg: this._dose(a.doseMg), productId: this._productKey(state, a.productId), pens: this._int(a.pens) });
    }
    return out;
  },

  // 戻り値:
  //   doseConfirmed / doseReason: "opening"（当初の内訳が未設定）| "supplyDose" | "usageDose" | null
  //   byDose: [{doseMg, pens}]（確定時のみ）
  //   productMode: "none"（薬剤名なし）| "confirmed"（すべて設定済み）| "mixed"（未確定）
  //   byProduct: [{doseMg, productId, pens}]（用量が確定し、productMode="confirmed" のときのみ）
  //   negative: どこかの用量・薬剤の残りがマイナス
  breakdown(state) {
    const supply = this._supply(state);
    const usage = this.countedRecords(state).map((r) => ({ doseMg: this._dose(r.dose), productId: this._productKey(state, r.productId) }));
    let doseReason = null;
    if (!this.openingComplete(state)) doseReason = "opening";
    else if (supply.some((s) => s.doseMg === null)) doseReason = "supplyDose";
    else if (usage.some((u) => u.doseMg === null)) doseReason = "usageDose";

    const ids = supply.map((s) => s.productId).concat(usage.map((u) => u.productId));
    let productMode = "none";
    if (ids.some((x) => x !== null)) productMode = ids.every((x) => x !== null) && this.openingComplete(state) ? "confirmed" : "mixed";

    const out = { doseConfirmed: doseReason === null, doseReason, byDose: [], productMode, byProduct: [], negative: this.summary(state).remaining < 0 };
    if (doseReason !== null) return out;

    const dose = new Map();
    const prod = new Map();
    const add = (doseMg, productId, n) => {
      dose.set(doseMg, (dose.get(doseMg) || 0) + n);
      if (productMode === "confirmed") {
        const k = `${doseMg}|${productId}`;
        const cur = prod.get(k) || { doseMg, productId, pens: 0 };
        cur.pens += n;
        prod.set(k, cur);
      }
    };
    for (const s of supply) add(s.doseMg, s.productId, s.pens);
    for (const u of usage) add(u.doseMg, u.productId, -1);
    out.byDose = [...dose.entries()].map(([doseMg, pens]) => ({ doseMg, pens })).sort((a, b) => a.doseMg - b.doseMg);
    out.byProduct = [...prod.values()].sort((a, b) => a.doseMg - b.doseMg || a.productId - b.productId);
    if (out.byDose.some((x) => x.pens < 0) || out.byProduct.some((x) => x.pens < 0)) out.negative = true;
    return out;
  },

  // ============ 最終投与予定日の試算（保存しない） ============

  _latestCounted(state) {
    const list = InjectionLogic.administered(state).filter((r) => this.isCounted(r));
    return list.length ? list[list.length - 1] : null;
  },

  // count 本を使う場合の、最初と最後の予定日
  _dates(state, now, count) {
    const L = InjectionLogic;
    const regular = L.schedule(state).regular;
    const fut = L.pendingFuture(state, L.ymd(now));
    const first = fut ? fut.scheduledAt : L.nextRegularFromState(state, now);
    if (count === 1) return { firstDate: first, lastDate: first };
    // 単発で日程を変えた回の次は、元の定例日と変更後の日の、遅い方より後の定例日
    const after = fut && fut.regularDate && fut.regularDate > first ? fut.regularDate : first;
    const second = L.nextRegularDate(regular, after);
    return { firstDate: first, lastDate: L.addDays(second, INJECTION_CYCLE_DAYS * (count - 2)) };
  },

  _scheduleStop(state, now) {
    const L = InjectionLogic;
    const today = L.ymd(now);
    const stop = (code, message) => ({ code, message });
    if (!L.schedule(state).regular) return stop("NO_SCHEDULE", "定例の投与スケジュールが未設定のため、試算しません。");
    if (L.evaluateMissedDose(state, now).status !== "nothingMissed" || L.overdueScheduled(state, today).length > 0) {
      return stop("MISSED", "記録のない回、または予定日を過ぎた予定があるため、試算しません。記録や予定を確認してください。");
    }
    if (L.scheduledRecords(state).filter((r) => r.scheduledAt >= today).length > 1) return stop("MULTIPLE_PLANS", "これからの予定が複数あるため、試算しません。");
    if (L.isLongGap(state, today)) return stop("LONG_GAP", "前回の投与から間があいているため、試算しません。");
    return null;
  },

  // 戻り値: { stop:{code,message}|null, doseMg, current, withAwaiting, otherDosePens }
  //   current / withAwaiting: { ok, pens, firstDate, lastDate, unnamed, code, message, awaitingPens?, arrivalNotes? } | null
  forecast(state, now) {
    const result = { stop: null, doseMg: null, current: null, withAwaiting: null, otherDosePens: 0 };
    const stopAll = (code, message) => ({ ...result, stop: { code, message } });

    const scheduleStop = this._scheduleStop(state, now);
    if (scheduleStop) return { ...result, stop: scheduleStop };
    const sum = this.summary(state);
    if (sum.needsReview) return stopAll("NEEDS_REVIEW", "在庫の確認が済んでいない記録があるため、試算しません。");

    // 試算に使う用量: 直近の「在庫に数える投与記録」。無ければ基準用量
    const last = this._latestCounted(state);
    const base = InjectionLogic.schedule(state).baseDoseMg;
    const baseDose = INJECTION_DOSE_OPTIONS_MG.includes(base) ? base : null;
    let dose;
    if (last) {
      dose = this._dose(last.dose);
      if (dose === null) return stopAll("NO_DOSE", "直近の投与の用量が無いため、試算しません。");
      if (baseDose !== null && baseDose !== dose) return stopAll("BASE_DOSE_MISMATCH", "基準用量と直近の投与の用量が違うため、試算しません。基準用量を確認してください。");
    } else {
      dose = baseDose;
      if (dose === null) return stopAll("NO_DOSE", "投与の記録も基準用量も無いため、試算しません。");
    }
    result.doseMg = dose;

    const bd = this.breakdown(state);
    if (!bd.doseConfirmed) {
      const message = {
        opening: "当初の在庫の内訳（用量）が未設定のため、試算しません。「当初の内訳を設定」から登録してください。",
        supplyDose: "用量の無い在庫の調整があるため、試算しません。",
        usageDose: "用量の無い投与記録があるため、試算しません。",
      }[bd.doseReason];
      return stopAll("DOSE_UNCONFIRMED", message);
    }
    if (bd.negative) return stopAll("INCONSISTENT", "在庫の登録と投与記録が合わないため、試算しません。内訳・入庫・投与記録を確認してください。");

    const supply = this._supply(state);
    const doseRow = bd.byDose.find((x) => x.doseMg === dose);
    const pens = doseRow ? doseRow.pens : 0;
    result.otherDosePens = bd.byDose.filter((x) => x.doseMg !== dose).reduce((n, x) => n + x.pens, 0);

    // 同じ用量の薬剤名
    const names = new Set();
    if (bd.productMode === "confirmed") {
      for (const x of bd.byProduct) if (x.doseMg === dose && x.pens !== 0) names.add(x.productId);
    } else {
      const atDose = supply.filter((s) => s.doseMg === dose);
      for (const s of atDose) if (s.productId !== null) names.add(s.productId);
      // 在庫の薬剤名がすべて分かっているのに、在庫のどこにも無い薬剤名の投与記録がある → 食い違いなので、別の薬剤名として数える
      if (atDose.every((s) => s.productId !== null)) {
        for (const r of this.countedRecords(state)) {
          const id = this._productKey(state, r.productId);
          if (this._dose(r.dose) === dose && id !== null) names.add(id);
        }
      }
    }
    const lastProduct = last ? this._productKey(state, last.productId) : null;
    if (lastProduct !== null) names.add(lastProduct);

    const unnamed =
      supply.some((s) => s.doseMg === dose && s.productId === null) ||
      this.countedRecords(state).some((r) => this._dose(r.dose) === dose && this._productKey(state, r.productId) === null);

    const multipleMessage = () =>
      bd.productMode === "confirmed"
        ? "同じ用量に、複数の薬剤名があるため試算しません。薬剤を切り替える途中の場合は、切り替え後の初回投与を記録して薬剤名を設定すると再開します。"
        : "同じ用量に複数の薬剤名があり、どれが残っているか確定できないため試算しません。当初の内訳・注文・投与記録の薬剤名をそろえてください（投与記録は「投与記録の薬剤名」から設定できます）。";

    const build = (count, productSet, extra) => {
      const common = { pens: count, unnamed: unnamed || !!extra.unnamedExtra, firstDate: null, lastDate: null };
      if (productSet.size >= 2) return { ...common, ok: false, code: "MULTIPLE_PRODUCTS", message: multipleMessage() };
      if (count <= 0) return { ...common, ok: false, code: "NO_STOCK", message: `${dose}mg の在庫がありません。` };
      return { ...common, ok: true, code: null, message: null, ...this._dates(state, now, count) };
    };

    result.current = build(pens, names, {});

    const waiting = this.orders(state).filter((o) => this._dose(o.doseMg) === dose && this.awaitingPens(o) > 0);
    const awaitingPens = waiting.reduce((n, o) => n + this.awaitingPens(o), 0);
    if (awaitingPens > 0 && pens >= 0) {
      const withNames = new Set(names);
      let unnamedExtra = false;
      for (const o of waiting) {
        const id = this._productKey(state, o.productId);
        if (id === null) unnamedExtra = true;
        else withNames.add(id);
      }
      const arrivalNotes = [];
      if (waiting.some((o) => !o.expectedDate)) arrivalNotes.push("到着予定日が未入力の注文があります。");
      if (result.current.ok && waiting.some((o) => o.expectedDate && o.expectedDate > result.current.lastDate)) {
        arrivalNotes.push("現在庫の最終予定日より後に届く予定の注文があります。間があく可能性があります。");
      }
      if (!result.current.ok && result.current.code === "NO_STOCK") arrivalNotes.push("現在庫がありません。到着してから使える分の試算です。");
      result.withAwaiting = { ...build(pens + awaitingPens, withNames, { unnamedExtra }), awaitingPens, arrivalNotes };
    }
    return result;
  },

  // ============ 二重計上の確認 ============

  // 当初在庫を数え始めた日。決められなければ null
  baselineDate(state) {
    const st = state && state.injectionStock;
    if (!st) return null;
    const local = (iso) => {
      if (typeof iso !== "string" || !iso) return null;
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? null : InjectionLogic.ymd(d);
    };
    const setup = local(st.setupAt);
    if (setup) return setup;
    const candidates = [local(st.openingBreakdownAt), InjectionLogic.firstAdministeredDate(state)].filter(Boolean).sort();
    return candidates.length ? candidates[0] : null;
  },
  // 入庫を保存する前に本人に確認する事柄
  receiptWarnings(state, order, input) {
    const base = this.baselineDate(state);
    return {
      mayBeOpening: base === null || !input.date || input.date <= base,
      duplicate: this.activeReceipts(order).some((r) => r.date === input.date && r.quantity === input.quantity),
    };
  },

  // 画面を開いた時点の内容（保存の直前に、同じかを確かめる）
  orderStamp(order) {
    return JSON.stringify(order);
  },

  // ============ 操作 ============

  _fail(code, message, extra) {
    return { ok: false, code, message, ...(extra || {}) };
  },
  _stamp(now) {
    return (now || new Date()).toISOString();
  },
  _isPastOrToday(date, now) {
    return InjectionLogic.isYmd(date) && date <= InjectionLogic.ymd(now);
  },
  _text(v, max) {
    return v === undefined || v === null || (typeof v === "string" && v.length <= max);
  },
  _normName(s) {
    return String(s).normalize("NFKC").trim().toLowerCase();
  },
  _checkProductRef(state, id) {
    return id === null || id === undefined || !!this.findProduct(state, id);
  },
  // 配列でない壊れた値（無い・null は含まない）。上書きや削除で失わないよう、操作を止める
  _broken(v) {
    return v !== undefined && v !== null && !Array.isArray(v);
  },
  _brokenFail() {
    return this._fail("BROKEN_DATA", "在庫の記録の形式が正しくないため、変更できません。");
  },
  // 在庫の記録の入れ物を用意する。壊れた値があれば、何も変えずに失敗を返す
  _ensure(state) {
    const keys = ["stockProducts", "stockOrders", "stockAdjustments"];
    if (keys.some((k) => this._broken(state[k]))) return this._brokenFail();
    for (const k of keys) if (!Array.isArray(state[k])) state[k] = [];
    return null;
  },
  _order(state, orderId) {
    return this.orders(state).find((o) => String(o.id) === String(orderId)) || null;
  },
  _stale(order, expected) {
    return expected !== undefined && expected !== null && this.orderStamp(order) !== expected;
  },
  _STALE_MESSAGE: "画面を開いた後に、この注文の内容が変わりました。閉じて、もう一度開き直してください。",

  // ---- 薬剤名 ----

  _checkName(state, name, selfId) {
    const n = typeof name === "string" ? name.trim() : "";
    if (!n || n.length > this.NAME_MAX) return { error: this._fail("INVALID_NAME", `薬剤名は1〜${this.NAME_MAX}字で入力してください。`) };
    if (this.products(state).some((p) => String(p.id) !== String(selfId) && this._normName(p.name) === this._normName(n))) {
      return { error: this._fail("DUPLICATE_NAME", "同じ薬剤名がすでに登録されています。") };
    }
    return { name: n };
  },
  // 新しい薬剤名の id。今ある薬剤名だけでなく、内訳・注文・調整・投与が参照している id よりも大きくする
  // （参照先の無い productId を持つ復元データに、後から追加した薬剤名が、本人の操作なしに紐付かないように）
  _nextProductId(state) {
    const refs = (this.openingRows(state) || []).concat(this.orders(state), this.adjustments(state), this._list(state.injections));
    const maxRef = refs.reduce((max, x) => {
      const id = Number(x.productId);
      return Number.isSafeInteger(id) ? Math.max(max, id) : max;
    }, 0);
    return Math.max(nextSequentialId(state.stockProducts), maxRef + 1);
  },
  applyAddProduct(state, input, now) {
    const c = this._checkName(state, input.name, null);
    if (c.error) return c.error;
    const broken = this._ensure(state);
    if (broken) return broken;
    const stamp = this._stamp(now);
    const product = { id: this._nextProductId(state), name: c.name, createdAt: stamp, updatedAt: stamp };
    state.stockProducts.push(product);
    return { ok: true, product };
  },
  applyRenameProduct(state, id, name, now) {
    const product = this.findProduct(state, id);
    if (!product) return this._fail("NOT_FOUND", "薬剤名が見つかりません。");
    const c = this._checkName(state, name, product.id);
    if (c.error) return c.error;
    product.name = c.name;
    product.updatedAt = this._stamp(now);
    return { ok: true, product };
  },
  productUsed(state, id) {
    const same = (v) => v !== null && v !== undefined && String(v) === String(id);
    return (
      (this.openingRows(state) || []).some((r) => same(r.productId)) ||
      this.orders(state).some((o) => same(o.productId)) ||
      this.adjustments(state).some((a) => same(a.productId)) ||
      this._list(state.injections).some((r) => same(r.productId))
    );
  },
  applyDeleteProduct(state, id) {
    if (!this.findProduct(state, id)) return this._fail("NOT_FOUND", "薬剤名が見つかりません。");
    if (this.productUsed(state, id)) return this._fail("IN_USE", "この薬剤名は在庫や投与の記録で使われているため、削除できません。");
    state.stockProducts = state.stockProducts.filter((p) => String(p.id) !== String(id));
    return { ok: true };
  },

  // ---- 当初の内訳（本数は増えない） ----

  applyOpeningBreakdown(state, rows, now) {
    if (!state.injectionStock) return this._fail("NO_STOCK_SETUP", "在庫の設定がありません。");
    const initial = state.injectionStock.initialPens;
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > 20) return this._fail("INVALID_ROWS", "内訳を入力してください。");
    const clean = [];
    for (const r of rows) {
      if (!r || !INJECTION_DOSE_OPTIONS_MG.includes(r.doseMg)) return this._fail("INVALID_DOSE", "用量を選択してください。");
      if (!Number.isInteger(r.pens) || r.pens < 1) return this._fail("INVALID_PENS", "本数は1以上の整数で入力してください。");
      if (!this._checkProductRef(state, r.productId)) return this._fail("INVALID_PRODUCT", "薬剤名が見つかりません。");
      clean.push({ doseMg: r.doseMg, productId: r.productId === undefined ? null : r.productId, pens: r.pens });
    }
    const total = clean.reduce((n, r) => n + r.pens, 0);
    if (total !== initial) return this._fail("SUM_MISMATCH", `内訳の合計は、当初の本数（${initial}本）と同じにしてください（いまは${total}本）。`);
    state.injectionStock.openingBreakdown = clean;
    state.injectionStock.openingBreakdownAt = this._stamp(now);
    return { ok: true };
  },

  // ---- 注文 ----

  _checkOrderInput(state, input, now) {
    if (!INJECTION_DOSE_OPTIONS_MG.includes(input.doseMg)) return this._fail("INVALID_DOSE", "用量を選択してください。");
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > this.MAX_PENS) return this._fail("INVALID_QUANTITY", `注文本数は1〜${this.MAX_PENS}の整数で入力してください。`);
    if (!this._checkProductRef(state, input.productId)) return this._fail("INVALID_PRODUCT", "薬剤名が見つかりません。");
    if (input.orderedDate && !this._isPastOrToday(input.orderedDate, now)) return this._fail("INVALID_DATE", "注文日は今日以前の日付にしてください。");
    if (input.expectedDate && !InjectionLogic.isYmd(input.expectedDate)) return this._fail("INVALID_DATE", "到着予定日が正しくありません。");
    if (!this._text(input.vendor, this.NAME_MAX)) return this._fail("INVALID_TEXT", `購入先は${this.NAME_MAX}字以内で入力してください。`);
    if (!this._text(input.memo, this.MEMO_MAX)) return this._fail("INVALID_TEXT", `メモは${this.MEMO_MAX}字以内で入力してください。`);
    return null;
  },
  _orderFields(input) {
    return {
      productId: input.productId === undefined ? null : input.productId,
      doseMg: input.doseMg,
      quantity: input.quantity,
      orderedDate: input.orderedDate || null,
      expectedDate: input.expectedDate || null,
      vendor: input.vendor || "",
      memo: input.memo || "",
    };
  },
  applyAddOrder(state, input, now) {
    const err = this._checkOrderInput(state, input, now);
    if (err) return err;
    const broken = this._ensure(state);
    if (broken) return broken;
    const stamp = this._stamp(now);
    const f = this._orderFields(input);
    const order = {
      id: nextSequentialId(state.stockOrders),
      productId: f.productId,
      doseMg: f.doseMg,
      quantity: f.quantity,
      cancelledQuantity: 0,
      orderedDate: f.orderedDate,
      expectedDate: f.expectedDate,
      vendor: f.vendor,
      memo: f.memo,
      receipts: [],
      charges: [],
      createdAt: stamp,
      updatedAt: stamp,
    };
    state.stockOrders.push(order);
    return { ok: true, order };
  },
  applyEditOrder(state, orderId, input, now, expected) {
    const order = this._order(state, orderId);
    if (!order) return this._fail("NOT_FOUND", "注文が見つかりません。");
    if (this._stale(order, expected)) return this._fail("STALE_SOURCE", this._STALE_MESSAGE);
    const err = this._checkOrderInput(state, input, now);
    if (err) return err;
    if (input.doseMg !== order.doseMg && this.activeReceipts(order).length > 0) {
      return this._fail("DOSE_LOCKED", "入庫がある注文の用量は変えられません。用量の入力誤りは、入庫を取り消してから直してください。");
    }
    const min = this.receivedPens(order) + this._int(order.cancelledQuantity);
    if (input.quantity < min) return this._fail("QUANTITY_TOO_SMALL", `注文本数は、入庫済みとキャンセルの合計（${min}本）より少なくできません。`);
    Object.assign(order, this._orderFields(input), { updatedAt: this._stamp(now) });
    return { ok: true, order };
  },
  // 届かないことが確定した本数
  applySetCancelled(state, orderId, cancelled, now, expected) {
    const order = this._order(state, orderId);
    if (!order) return this._fail("NOT_FOUND", "注文が見つかりません。");
    if (this._stale(order, expected)) return this._fail("STALE_SOURCE", this._STALE_MESSAGE);
    const max = this._int(order.quantity) - this.receivedPens(order);
    if (!Number.isInteger(cancelled) || cancelled < 0 || cancelled > max) return this._fail("INVALID_QUANTITY", `キャンセル数は0〜${max}の整数で入力してください。`);
    order.cancelledQuantity = cancelled;
    order.updatedAt = this._stamp(now);
    return { ok: true, order };
  },
  applyDeleteOrder(state, orderId, expected) {
    const order = this._order(state, orderId);
    if (!order) return this._fail("NOT_FOUND", "注文が見つかりません。");
    if (this._stale(order, expected)) return this._fail("STALE_SOURCE", this._STALE_MESSAGE);
    if (this._broken(order.receipts)) return this._brokenFail();
    if (this.receiptsOf(order).length > 0) return this._fail("HAS_RECEIPTS", "入庫の履歴がある注文は削除できません。残りは「キャンセル数」で扱ってください。");
    state.stockOrders = state.stockOrders.filter((o) => String(o.id) !== String(orderId));
    return { ok: true };
  },

  // ---- 入庫 ----

  checkReceipt(state, orderId, input, now) {
    const order = this._order(state, orderId);
    if (!order) return this._fail("NOT_FOUND", "注文が見つかりません。");
    if (!this._isPastOrToday(input.date, now)) return this._fail("INVALID_DATE", "届いた日は、今日以前の日付を入力してください。");
    const awaiting = this.awaitingPens(order);
    if (!Number.isInteger(input.quantity) || input.quantity < 1) return this._fail("INVALID_QUANTITY", "本数は1以上の整数で入力してください。");
    if (input.quantity > awaiting) {
      return this._fail("OVER_AWAITING", `到着待ちは${awaiting}本です。それより多く届いた場合は、先に注文本数（またはキャンセル数）を直してください。`);
    }
    if (!this._text(input.memo, this.MEMO_MAX)) return this._fail("INVALID_TEXT", `メモは${this.MEMO_MAX}字以内で入力してください。`);
    return { ok: true, order, warnings: this.receiptWarnings(state, order, input) };
  },
  applyReceipt(state, orderId, input, now, expected) {
    const order = this._order(state, orderId);
    if (order && this._stale(order, expected)) return this._fail("STALE_SOURCE", this._STALE_MESSAGE);
    const c = this.checkReceipt(state, orderId, input, now);
    if (!c.ok) return c;
    const needs = [];
    if (c.warnings.mayBeOpening && !input.confirmOpening) needs.push("opening");
    if (c.warnings.duplicate && !input.confirmDuplicate) needs.push("duplicate");
    if (needs.length) return this._fail("CONFIRM_REQUIRED", "保存前の確認が必要です。", { needs });
    if (this._broken(c.order.receipts)) return this._brokenFail();
    const stamp = this._stamp(now);
    const all = this.orders(state).flatMap((o) => this.receiptsOf(o));
    const receipt = { id: nextSequentialId(all), date: input.date, quantity: input.quantity, memo: input.memo || "", createdAt: stamp, voidedAt: null };
    if (!Array.isArray(c.order.receipts)) c.order.receipts = [];
    c.order.receipts.push(receipt);
    c.order.updatedAt = stamp;
    return { ok: true, order: c.order, receipt };
  },
  applyVoidReceipt(state, orderId, receiptId, now, expected) {
    const order = this._order(state, orderId);
    if (!order) return this._fail("NOT_FOUND", "注文が見つかりません。");
    if (this._stale(order, expected)) return this._fail("STALE_SOURCE", this._STALE_MESSAGE);
    const receipt = this.receiptsOf(order).find((r) => String(r.id) === String(receiptId));
    if (!receipt || receipt.voidedAt) return this._fail("NOT_FOUND", "取り消せる入庫が見つかりません。");
    const stamp = this._stamp(now);
    receipt.voidedAt = stamp;
    order.updatedAt = stamp;
    return { ok: true, order, receipt };
  },

  // ---- 調整（廃棄・数え違い） ----

  applyAddAdjustment(state, input, now) {
    if (!this._isPastOrToday(input.date, now)) return this._fail("INVALID_DATE", "日付は、今日以前を入力してください。");
    if (!Number.isInteger(input.pens) || input.pens === 0 || Math.abs(input.pens) > this.MAX_PENS) return this._fail("INVALID_QUANTITY", "本数は0以外の整数で入力してください。");
    if (!this.ADJUSTMENT_REASONS.includes(input.reason)) return this._fail("INVALID_REASON", "理由を選択してください。");
    if (input.reason === "discard" && input.pens > 0) return this._fail("INVALID_QUANTITY", "廃棄は、減らす本数として扱います。");
    if (!INJECTION_DOSE_OPTIONS_MG.includes(input.doseMg)) return this._fail("INVALID_DOSE", "用量を選択してください。");
    if (!this._checkProductRef(state, input.productId)) return this._fail("INVALID_PRODUCT", "薬剤名が見つかりません。");
    if (!this._text(input.memo, this.MEMO_MAX)) return this._fail("INVALID_TEXT", `メモは${this.MEMO_MAX}字以内で入力してください。`);
    const broken = this._ensure(state);
    if (broken) return broken;
    const adjustment = {
      id: nextSequentialId(state.stockAdjustments),
      date: input.date,
      pens: input.pens,
      reason: input.reason,
      productId: input.productId === undefined ? null : input.productId,
      doseMg: input.doseMg,
      memo: input.memo || "",
      createdAt: this._stamp(now),
      voidedAt: null,
    };
    state.stockAdjustments.push(adjustment);
    return { ok: true, adjustment };
  },
  applyVoidAdjustment(state, id, now) {
    const a = this.adjustments(state).find((x) => String(x.id) === String(id));
    if (!a || a.voidedAt) return this._fail("NOT_FOUND", "取り消せる調整が見つかりません。");
    a.voidedAt = this._stamp(now);
    return { ok: true, adjustment: a };
  },

  // ---- 投与記録の薬剤名（本人が選んだ記録だけ。productId と updatedAt 以外は変えない） ----

  applyLinkProduct(state, injectionIds, productId, now) {
    if (!Array.isArray(injectionIds) || injectionIds.length === 0) return this._fail("NO_SELECTION", "記録を選択してください。");
    if (!this._checkProductRef(state, productId)) return this._fail("INVALID_PRODUCT", "薬剤名が見つかりません。");
    const targets = [];
    for (const id of injectionIds) {
      const rec = this._list(state.injections).find((r) => String(r.id) === String(id));
      if (!rec || rec.status !== "administered") return this._fail("NOT_ADMINISTERED", "投与済みの記録ではありません。");
      targets.push(rec);
    }
    const stamp = this._stamp(now);
    const value = productId === null || productId === undefined ? null : this.findProduct(state, productId).id;
    for (const rec of targets) {
      rec.productId = value;
      rec.updatedAt = stamp;
    }
    return { ok: true, count: targets.length };
  },
};
