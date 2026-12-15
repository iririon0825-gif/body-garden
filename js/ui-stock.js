// Body Garden — 注射タブの在庫カードのうち、内訳・注文・入庫・調整・薬剤名・試算の画面
// 計算と操作の判定は stock-logic.js（純粋関数）。ここは画面と操作の流れだけを担当する。
//
// 方針
//  - 当初の在庫の「内訳の設定」と、追加の「注文の登録」は、入口・見出し・保存ボタンの文言を分ける（二重計上を防ぐ）。
//  - 薬剤名は本人が登録・選択したものだけ。内訳・注文・調整の画面では初期選択しない
//    （投与の画面だけは、条件がそろうとき前回の薬剤名を選んだ状態で開く。ui-injection.js）。
//  - 試算は治療の終了日ではなく、薬剤の同一性や置き換えの可否も示さない。その旨を常に表示する。
// 表示する文字列は、日付・数値以外（薬剤名・購入先・メモ）は escapeHtml を通す。
// モーダル・保存可否の判定などの小さな部品は InjectionUI のものを使う。

const StockUI = {
  _now() {
    return new Date();
  },
  _today() {
    return InjectionLogic.ymd(this._now());
  },
  _clone(v) {
    return JSON.parse(JSON.stringify(v));
  },
  _name(state, productId) {
    const n = StockLogic.productName(state, productId);
    return n ? escapeHtml(n) : "薬剤名未設定";
  },
  _dose(mg) {
    return typeof mg === "number" ? `${mg}mg` : "用量不明";
  },
  _date(ymd) {
    return InjectionUI._dl(ymd, this._today());
  },
  _productSelect(id, state, selected, emptyLabel) {
    const opts = StockLogic.products(state)
      .map((p) => `<option value="${Number(p.id)}" ${String(p.id) === String(selected) ? "selected" : ""}>${escapeHtml(p.name)}</option>`)
      .join("");
    return `<select id="${id}"><option value="">${emptyLabel || "未設定（分からない場合を含む）"}</option>${opts}</select>`;
  },
  _productValue(id) {
    const v = InjectionUI._val(id);
    return v === "" ? null : Number(v);
  },
  _intValue(id) {
    const v = InjectionUI._val(id).trim();
    return /^-?\d+$/.test(v) ? Number(v) : NaN;
  },
  _numberInput(id, value, min) {
    return `<input type="number" id="${id}" inputmode="numeric" step="1" min="${min}" value="${value === null || value === undefined ? "" : value}" />`;
  },
  _error(message) {
    const el = document.getElementById("stk-error");
    if (el) el.textContent = message;
  },
  _on(id, fn) {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", fn);
  },

  // 操作を適用して保存する。保存できなければ、メモリ上の state も操作の前に戻す
  // （失敗した入庫などが残ると、登録し直したあとの保存で二重に数えられるため）
  _apply(state, op) {
    const before = JSON.stringify(state);
    const r = op();
    if (!r.ok || Storage.save(state)) return r;
    for (const k of Object.keys(state)) delete state[k];
    Object.assign(state, JSON.parse(before));
    return { ok: false, code: "SAVE_FAILED", message: "変更を保存できませんでした。画面上部の案内を確認し、再読み込みしてから操作してください。" };
  },

  // 適用と保存のあと、画面を描き直す
  _commit(state, op) {
    const r = this._apply(state, op);
    if (r.ok) {
      InjectionUI._close();
      InjectionUI._reRender();
    } else if (r.code === "SAVE_FAILED") {
      InjectionUI._info("保存できませんでした", r.message);
    } else {
      this._error(r.message);
    }
    return r;
  },

  _form({ title, body, okLabel, onOk }) {
    InjectionUI._modal(`
      <p class="modal-title">${title}</p>
      <div class="modal-body">${body}</div>
      <p class="form-error" id="stk-error" role="alert"></p>
      <div class="modal-actions">
        <button class="btn-secondary" id="stk-cancel">キャンセル</button>
        <button class="btn-primary" id="stk-ok">${okLabel}</button>
      </div>`);
    this._on("stk-cancel", () => InjectionUI._close());
    this._on("stk-ok", () => onOk());
  },

  // 確認画面。checks があるときは、すべてにチェックが入るまで保存できない。保存ボタンは1回だけ押せる
  _confirmSave({ title, body, okLabel, checks = [], onOk }) {
    const boxes = checks.map((c, i) => `<label class="stk-check"><input type="checkbox" data-stk-check="${i}" /><span>${c}</span></label>`).join("");
    this._form({
      title,
      body: body + boxes,
      okLabel,
      onOk: () => {
        const ok = document.getElementById("stk-ok");
        if (!ok || ok.disabled) return;
        ok.disabled = true;
        onOk();
      },
    });
    if (!checks.length) return;
    const ok = document.getElementById("stk-ok");
    const inputs = [...document.querySelectorAll("[data-stk-check]")];
    ok.disabled = true;
    inputs.forEach((box) => box.addEventListener("change", () => (ok.disabled = !inputs.every((x) => x.checked))));
  },

  // 本物の state を変えずに、操作後の残数を調べる
  _preview(state, apply) {
    const copy = this._clone(state);
    const result = apply(copy);
    return { result, before: StockLogic.summary(state), after: StockLogic.summary(copy) };
  },
  _beforeAfter(p, note) {
    return `<p class="stk-change">残り ${p.before.remaining}本 → <strong>${p.after.remaining}本</strong>${note || ""}</p>${
      p.before.needsReview ? `<p class="inj-hint">在庫の確認待ちの記録があるため、この本数は確定していません。</p>` : ""
    }`;
  },

  // ============ 表示 ============

  // v35.1: 在庫カードの主表示。残り・使用・前回の投与・次回予定・投与部位・最終投与予定日（現在庫）、
  // 到着待ち（あるときだけ）と、常に出す警告（要確認・薬剤名が未設定・登録と記録の不一致）。
  // 内訳・長い説明・管理の操作は detailHtml / manageHtml（詳細・管理）にある。
  summaryHtml(state) {
    const s = StockLogic.summary(state);
    const parts = [
      `<div class="stk-main"><p class="inj-big" id="stk-remaining">${s.needsReview ? "残り：要確認" : `残り ${s.remaining}本`}</p><p class="stk-used" id="stk-used">${s.needsReview ? "使用：要確認" : `使用 ${s.used}本`}</p></div>`,
    ];
    // 到着待ちは「残り」の直下（該当するときだけ）。残りには含めない
    if (s.awaiting > 0) parts.push(`<p class="inj-sub stk-awaiting">到着待ち ${s.awaiting}本（残りには含みません）</p>`);
    parts.push(this._factsHtml(state));
    if (!s.needsReview && StockLogic.breakdown(state).negative) {
      parts.push(`<p class="inj-warn">在庫の登録と投与記録が合いません。内訳・入庫・投与記録を確認してください。</p>`);
    }
    parts.push(this._unnamedHtml(state, s));
    return parts.join("");
  },

  // 前回の投与・次回予定・投与部位・最終投与予定日。表示だけで、保存しない。薬剤名は推測せず、前回の記録の値をそのまま出す
  _factsHtml(state) {
    const L = InjectionLogic;
    const now = this._now();
    const fact = (label, value, id) => `<div class="stk-fact"${id ? ` id="${id}"` : ""}><dt>${label}</dt><dd>${value}</dd></div>`;
    const sub = (t) => `<span class="stk-fact-sub">${t}</span>`;

    const last = L.lastAdministered(state);
    const lastText = last
      ? `${this._name(state, last.productId)}　${this._dose(last.dose)}${sub(`（${this._date(last.administeredAt)}）`)}`
      : `<span class="muted">投与の記録なし</span>`;

    const h = L.homeSummary(state, now);
    let next;
    if (h.mode === "scheduled" || h.mode === "today") next = `${this._date(h.date)}　${h.time ? escapeHtml(h.time) : "時刻未設定"}`;
    else if (h.mode === "proposal") next = `${this._date(h.date)}${sub("（提案・未確定）")}`;
    else if (h.mode === "missed") {
      // 記録のない回があっても、今後の予定が登録済みならそれを出す（「未設定」と言わない）
      const fut = L.pendingFuture(state, h.today);
      next = fut
        ? `${this._date(fut.scheduledAt)}　${fut.scheduledTime ? escapeHtml(fut.scheduledTime) : "時刻未設定"}${sub("記録のない回があります")}`
        : `<span class="muted">未設定</span>${sub(`${this._date(h.date)} の記録がありません`)}`;
    }
    else next = `<span class="muted">未設定</span>`;

    const sug = L.suggestSite(state);
    let site;
    if (sug.reason === "ok") site = `次回候補：${escapeHtml(L.siteLabel(sug.site))}${sub(`（前回：${escapeHtml(L.siteLabel(sug.basisSite))}。目安です）`)}`;
    else if (sug.reason === "basisSiteMissing") site = `<span class="muted">前回の部位が未記録のため、候補なし</span>`;
    else site = `<span class="muted">投与の記録なし</span>`;

    const f = StockLogic.forecast(state, now);
    let end;
    if (f.stop) end = `<span class="muted">試算できません</span>${sub(escapeHtml(f.stop.message))}${f.stop.code === "DOSE_UNCONFIRMED" && StockLogic.breakdown(state).doseReason !== "usageDose" ? sub("操作は「詳細・管理」の中にあります") : ""}`;
    else if (f.current && f.current.ok) {
      // 主表示の「残り」と食い違って読めないよう、試算に使った用量・本数と、含めなかった他の用量の在庫を併記する
      const other = f.otherDosePens > 0 ? `。他の用量の在庫${f.otherDosePens}本は含みません` : "";
      end = `<strong class="stk-date">${this._date(f.current.lastDate)}</strong>${sub(`${this._dose(f.doseMg)}・${f.current.pens}本で試算${other}`)}${sub("治療の終了日ではありません")}`;
    }
    else end = `<span class="muted">試算できません</span>${sub(escapeHtml(f.current ? f.current.message : ""))}`;

    return `<dl class="stk-facts">${fact("前回の投与", lastText, "stk-last")}${fact("次回予定", next, "stk-next")}${fact("投与部位", site, "stk-site")}${fact("最終投与予定日（現在庫）", end, "stk-end")}</dl>`;
  },

  // 詳細・管理の中：初期在庫・入庫・調整・使用の内訳と、自動計算の説明
  detailHtml(state) {
    const s = StockLogic.summary(state);
    const adjust = s.adjusted !== 0 ? `　調整 ${s.adjusted > 0 ? "＋" : "−"}${Math.abs(s.adjusted)}本` : "";
    const parts = [`<p class="inj-sub">初期在庫 ${s.initial}本　入庫 ${s.received}本${adjust}　使用済み ${s.needsReview ? "要確認" : `${s.used}本`}</p>`];
    if (!s.needsReview) parts.push(this._breakdownHtml(state, StockLogic.breakdown(state)));
    parts.push(`<p class="inj-sub">残りは、初期在庫に入庫と調整を足し、投与を記録した回数（1回につき1本）を引いて自動で計算します。予定の登録・打ち忘れ・見送り・曜日変更では減りません。履歴の修正・削除をすると、自動で計算し直されます。</p>`);
    return parts.join("");
  },

  // 薬剤名が未設定の投与の件数と、設定への入口。在庫の状態（要確認・未確定など）にかかわらず出す
  _unnamedHtml(state, s) {
    const n = StockLogic.unnamedCountedRecords(state).length;
    if (n > 0) {
      return `<div class="stk-unnamed"><p class="inj-sub">残りの計算に含む投与のうち薬剤名が未設定：${n}件</p><button type="button" class="btn-secondary" data-stk="link">薬剤名を設定</button></div>`;
    }
    if (s.needsReview) return "";
    const bd = StockLogic.breakdown(state);
    return bd.doseConfirmed && bd.productMode === "mixed" ? `<p class="inj-hint">在庫（内訳・注文・調整）の薬剤名を確認してください。</p>` : "";
  },

  _COUNT_NOTE: "「数える／数えない」は残り本数に含めるかどうかの設定、「薬剤名」はどの薬剤の在庫を使ったかの記録で、別のものです。",

  _breakdownHtml(state, bd) {
    if (!bd.doseConfirmed) {
      const why = { opening: "当初の内訳が未設定です", supplyDose: "用量の無い調整があります", usageDose: "用量の無い投与記録があります" }[bd.doseReason];
      return `<p class="inj-sub">用量別の残り：未確定（${why}）</p>`;
    }
    const byDose = bd.byDose.map((x) => `${this._dose(x.doseMg)} ${x.pens}本`).join("　") || "なし";
    let product = "";
    if (bd.productMode === "none") product = `<p class="inj-sub">薬剤名：未設定</p>`;
    else if (bd.productMode === "mixed") product = `<p class="inj-sub">薬剤別の残り：未確定（薬剤名が未設定の在庫または投与記録があります）</p>`;
    else {
      const list = bd.byProduct.map((x) => `${this._name(state, x.productId)} ${this._dose(x.doseMg)} ${x.pens}本`).join("　") || "なし";
      product = `<p class="inj-sub">薬剤別の残り：${list}</p>`;
    }
    return `<p class="inj-sub">用量別の残り：${byDose}</p>${product}`;
  },

  forecastHtml(state) {
    const f = StockLogic.forecast(state, this._now());
    const block = (title, r) => {
      const body = r.ok
        ? `<p class="stk-date">${this._date(r.lastDate)}</p><p class="inj-sub">${this._date(r.firstDate)} から毎週1本で使った場合の、最後の予定日</p>`
        : `<p class="inj-sub">${escapeHtml(r.message)}</p>`;
      const unnamed = r.ok && r.unnamed ? `<p class="inj-hint">用量だけを基準にした試算です。薬剤名が未設定の在庫・投与を含みます。</p>` : "";
      const arrival = (r.arrivalNotes || []).map((n) => `<p class="inj-hint">${escapeHtml(n)}</p>`).join("");
      return `<div class="stk-fc"><p class="stk-fc-title">${title}</p>${body}${unnamed}${arrival}</div>`;
    };
    let body;
    if (f.stop) {
      body = `<p class="inj-sub">${escapeHtml(f.stop.message)}</p>`;
    } else {
      body = block(`現在庫（${this._dose(f.doseMg)}・${f.current.pens}本）`, f.current);
      if (f.withAwaiting) body += block(`到着待ちを含む（${f.withAwaiting.pens}本。うち到着待ち${f.withAwaiting.awaitingPens}本）`, f.withAwaiting);
      if (f.otherDosePens > 0) body += `<p class="inj-hint">他の用量の在庫${f.otherDosePens}本は含みません。</p>`;
    }
    return `<div class="stk-forecast" id="stk-forecast">
      <p class="stk-heading">最終投与予定日の試算</p>
      ${body}
      <p class="inj-hint">在庫と登録スケジュールに基づく試算です。治療の終了日ではありません。薬剤が同一であることや、置き換えられることを示すものではありません。</p>
    </div>`;
  },

  _orderHtml(state, o) {
    const received = StockLogic.receivedPens(o);
    const awaiting = StockLogic.awaitingPens(o);
    const cancelled = o.cancelledQuantity || 0;
    const receipts = StockLogic.receiptsOf(o)
      .map(
        (r) => `<li class="stk-receipt${r.voidedAt ? " is-void" : ""}">
          <span>${this._date(r.date)}　${Number(r.quantity)}本${r.voidedAt ? "（取り消し）" : ""}${r.memo ? `　${escapeHtml(r.memo)}` : ""}</span>
          ${r.voidedAt ? "" : `<button class="btn-text" data-stk="void-receipt|${Number(o.id)}|${Number(r.id)}">取り消す</button>`}
        </li>`
      )
      .join("");
    const dates = [o.orderedDate ? `注文 ${this._date(o.orderedDate)}` : "", o.expectedDate ? `到着予定 ${this._date(o.expectedDate)}` : "", o.vendor ? escapeHtml(o.vendor) : ""].filter(Boolean).join("　");
    return `<li class="inj-row" data-order="${Number(o.id)}">
      <div class="inj-row-main"><span class="inj-row-date">${this._name(state, o.productId)} ${this._dose(o.doseMg)}</span><span class="inj-row-label">${awaiting > 0 ? `到着待ち ${awaiting}本` : "到着待ちなし"}</span></div>
      <div class="inj-row-sub">注文 ${Number(o.quantity)}本　入庫済み ${received}本${cancelled ? `　キャンセル ${cancelled}本` : ""}${dates ? `<br />${dates}` : ""}${o.memo ? `<br />${escapeHtml(o.memo)}` : ""}</div>
      ${receipts ? `<ul class="stk-receipts">${receipts}</ul>` : ""}
      <div class="inj-row-actions stk-row-actions">
        ${awaiting > 0 ? `<button class="btn-secondary" data-stk="receipt|${Number(o.id)}">入庫を登録</button>` : ""}
        <button class="btn-text" data-stk="edit-order|${Number(o.id)}">注文を修正</button>
        ${awaiting > 0 || cancelled > 0 ? `<button class="btn-text" data-stk="cancel-qty|${Number(o.id)}">キャンセル数</button>` : ""}
        ${StockLogic.receiptsOf(o).length === 0 ? `<button class="btn-text" data-stk="delete-order|${Number(o.id)}">注文を削除</button>` : ""}
      </div>
    </li>`;
  },

  // 詳細・管理の開閉は、画面を描き直しても閉じないよう、メモリにだけ持つ（保存しない）
  _open: new Set(),
  _details(key, summary, inner) {
    return `<details class="inj-details" data-stk-open="${key}"${this._open.has(key) ? " open" : ""}><summary>${summary}</summary>${inner}</details>`;
  },

  // extraHtml: 詳細・管理の末尾に足す部品（投与記録ごとの数え方。ui-injection.js から渡す）
  manageHtml(state, extraHtml) {
    const initial = state.injectionStock ? state.injectionStock.initialPens : null;
    const orders = StockLogic.orders(state).slice().sort((a, b) => b.id - a.id);
    const open = orders.filter((o) => StockLogic.awaitingPens(o) > 0);
    const done = orders.filter((o) => StockLogic.awaitingPens(o) === 0);
    const hasOpening = !!StockLogic.openingRows(state);
    const adjustments = StockLogic.adjustments(state).slice().sort((a, b) => b.id - a.id);
    const adjustmentRows = adjustments
      .map(
        (a) => `<li class="stk-receipt${a.voidedAt ? " is-void" : ""}">
          <span>${this._date(a.date)}　${a.pens > 0 ? "＋" : "−"}${Math.abs(a.pens)}本　${a.reason === "discard" ? "廃棄" : "数え違いの訂正"}　${this._name(state, a.productId)} ${this._dose(a.doseMg)}${a.voidedAt ? "（取り消し）" : ""}${a.memo ? `　${escapeHtml(a.memo)}` : ""}</span>
          ${a.voidedAt ? "" : `<button class="btn-text" data-stk="void-adjust|${Number(a.id)}">取り消す</button>`}
        </li>`
      )
      .join("");
    const detail = `
        ${this.detailHtml(state)}
        ${this.forecastHtml(state)}
        ${initial > 0 ? `<div class="inj-actions"><button class="btn-secondary" data-stk="opening">当初の${initial}本の内訳を${hasOpening ? "修正" : "設定"}<span class="stk-btn-note">（本数は増えません）</span></button></div>` : ""}
        ${done.length ? this._details("history", `購入履歴（${done.length}件）`, `<ul class="inj-list">${done.map((o) => this._orderHtml(state, o)).join("")}</ul>`) : ""}
        ${this._details(
          "adjust",
          `在庫の調整（廃棄・数え違い）${adjustments.length ? `（${adjustments.length}件）` : ""}`,
          `<p class="inj-sub">破損や廃棄、数え違いで本数が合わないときに使います。入庫の入力誤りは、その入庫を取り消してください。</p>
        <div class="inj-actions"><button class="btn-secondary" data-stk="add-adjust">調整を登録</button></div>
        ${adjustmentRows ? `<ul class="stk-receipts">${adjustmentRows}</ul>` : ""}`
        )}
        ${this._details(
          "names",
          "薬剤名",
          `<p class="inj-sub">処方された薬剤名は、ご自身で登録してください。投与の画面では、前回と同じ用量のとき、前回の薬剤名を選んだ状態で開きます。違う場合は選び直してください。</p>
        <p class="inj-hint">${this._COUNT_NOTE}</p>
        <div class="inj-actions"><button class="btn-secondary" data-stk="products">薬剤名の登録</button><button class="btn-secondary" data-stk="link">投与記録の薬剤名</button></div>`
        )}
        ${extraHtml || ""}`;
    return `<div class="stk-manage">
      <div class="inj-actions"><button class="btn-primary" data-stk="add-order">追加購入を登録</button></div>
      ${open.length ? `<p class="stk-heading">到着待ちの注文</p><ul class="inj-list">${open.map((o) => this._orderHtml(state, o)).join("")}</ul>` : ""}
      ${this._details("detail", "詳細・管理", detail)}
    </div>`;
  },

  bind(state) {
    // 詳細・管理の開閉を覚える（描いた直後に届く toggle は、状態が変わっていないので無視する）
    document.querySelectorAll("details[data-stk-open]").forEach((d) =>
      d.addEventListener("toggle", () => {
        const key = d.dataset.stkOpen;
        if (d.open === this._open.has(key)) return;
        if (d.open) this._open.add(key);
        else this._open.delete(key);
      })
    );
    const handlers = {
      opening: () => this._openOpening(state),
      "add-order": () => this._openOrder(state, null),
      "edit-order": (id) => this._openOrder(state, id),
      receipt: (id) => this._openReceipt(state, id),
      "void-receipt": (id, rid) => this._confirmVoidReceipt(state, id, rid),
      "cancel-qty": (id) => this._openCancelled(state, id),
      "delete-order": (id) => this._confirmDeleteOrder(state, id),
      "add-adjust": () => this._openAdjustment(state),
      "void-adjust": (id) => this._confirmVoidAdjustment(state, id),
      products: () => this._openProducts(state),
      link: () => this._openLink(state),
    };
    document.querySelectorAll("[data-stk]").forEach((b) =>
      b.addEventListener("click", () => {
        if (!InjectionUI._writable()) return;
        const [action, a, c] = b.dataset.stk.split("|");
        if (handlers[action]) handlers[action](a, c);
      })
    );
  },

  _findOrder(state, id) {
    return StockLogic.orders(state).find((o) => String(o.id) === String(id)) || null;
  },

  // ============ 当初の内訳（本数は増えない） ============

  _openOpening(state, draft) {
    const initial = state.injectionStock.initialPens;
    const current = StockLogic.openingRows(state);
    const rows = draft || (current && current.length ? this._clone(current) : [{ doseMg: null, productId: null, pens: initial }]);
    const rowHtml = rows
      .map(
        (r, i) => `<fieldset class="stk-fieldset"><legend>内訳 ${i + 1}</legend>
          ${InjectionUI._field("用量", InjectionUI._doseSelect(`stk-o-dose-${i}`, r.doseMg))}
          ${InjectionUI._field("薬剤名", this._productSelect(`stk-o-product-${i}`, state, r.productId))}
          ${InjectionUI._field("本数", this._numberInput(`stk-o-pens-${i}`, r.pens, 1))}
          ${rows.length > 1 ? `<button type="button" class="btn-text" data-stk-remove="${i}">この内訳を外す</button>` : ""}
        </fieldset>`
      )
      .join("");
    const read = () =>
      rows.map((_, i) => ({ doseMg: InjectionUI._numOrNull(InjectionUI._val(`stk-o-dose-${i}`)), productId: this._productValue(`stk-o-product-${i}`), pens: this._intValue(`stk-o-pens-${i}`) }));
    this._form({
      title: `当初の${initial}本の内訳`,
      body: `<p class="inj-sub"><strong>本数は増えません。</strong>すでに残りに含まれている${initial}本の、用量と薬剤名を記録します。追加で届いた分は、ここではなく「追加の注文を登録」から入力してください。</p>
        ${rowHtml}
        <button type="button" class="btn-text" id="stk-o-add">内訳を分ける（行を追加）</button>
        <p class="inj-hint">薬剤名を選ぶには、先に「薬剤名の登録」で追加してください。分からない場合は未設定のままにできます。</p>`,
      okLabel: "内容を確認",
      onOk: () => {
        const input = read();
        const p = this._preview(state, (copy) => StockLogic.applyOpeningBreakdown(copy, input, this._now()));
        if (!p.result.ok) return this._error(p.result.message);
        const list = input.map((r) => `<li>${this._dose(r.doseMg)}　${this._name(state, r.productId)}　${r.pens}本</li>`).join("");
        this._confirmSave({
          title: "当初の内訳の確認",
          body: `<ul class="backup-list">${list}</ul>${this._beforeAfter(p, "（変わりません）")}`,
          okLabel: "内訳を保存（本数は変わりません）",
          onOk: () => {
            this._commit(state, () => StockLogic.applyOpeningBreakdown(state, input, this._now()));
          },
        });
      },
    });
    this._on("stk-o-add", () => this._openOpening(state, read().concat([{ doseMg: null, productId: null, pens: null }]).map((r) => ({ ...r, pens: Number.isNaN(r.pens) ? null : r.pens }))));
    document.querySelectorAll("[data-stk-remove]").forEach((b) =>
      b.addEventListener("click", () => {
        const next = read().filter((_, i) => i !== Number(b.dataset.stkRemove));
        this._openOpening(state, next.map((r) => ({ ...r, pens: Number.isNaN(r.pens) ? null : r.pens })));
      })
    );
  },

  // ============ 注文 ============

  _openOrder(state, orderId) {
    const order = orderId === null ? null : this._findOrder(state, orderId);
    if (orderId !== null && !order) return;
    const expected = order ? StockLogic.orderStamp(order) : null;
    const initial = state.injectionStock ? state.injectionStock.initialPens : 0;
    const locked = order && StockLogic.activeReceipts(order).length > 0;
    const doseSelect = InjectionUI._doseSelect("stk-r-dose", order ? order.doseMg : null);
    this._form({
      title: order ? "注文の修正" : "追加の注文を登録",
      body: `<div class="inj-notice inj-notice-warn">当初の${initial}本は、すでに残りに含まれています。<strong>ここには登録しないでください。</strong><br />注文を登録しただけでは、在庫は増えません（届いたら「入庫を登録」で増えます）。</div>
        ${InjectionUI._field("用量", locked ? doseSelect.replace("<select ", "<select disabled ") : doseSelect, locked ? "入庫があるため、用量は変えられません。" : "")}
        ${InjectionUI._field("薬剤名", this._productSelect("stk-r-product", state, order ? order.productId : null))}
        ${InjectionUI._field("注文本数", this._numberInput("stk-r-qty", order ? order.quantity : null, 1))}
        ${InjectionUI._field("注文日（任意）", `<input type="date" id="stk-r-ordered" max="${this._today()}" value="${order && order.orderedDate ? escapeHtml(order.orderedDate) : ""}" />`)}
        ${InjectionUI._field("到着予定日（任意）", `<input type="date" id="stk-r-expected" value="${order && order.expectedDate ? escapeHtml(order.expectedDate) : ""}" />`)}
        ${InjectionUI._field("購入先（任意）", `<input type="text" id="stk-r-vendor" maxlength="${StockLogic.NAME_MAX}" value="${escapeHtml((order && order.vendor) || "")}" />`)}
        ${InjectionUI._field("メモ（任意）", `<input type="text" id="stk-r-memo" maxlength="${StockLogic.MEMO_MAX}" value="${escapeHtml((order && order.memo) || "")}" />`)}`,
      okLabel: order ? "変更を保存" : "注文を登録（在庫は増えません）",
      onOk: () => {
        const ok = document.getElementById("stk-ok");
        if (ok.disabled) return; // 注文を二重に登録しない
        const input = {
          doseMg: InjectionUI._numOrNull(InjectionUI._val("stk-r-dose")),
          productId: this._productValue("stk-r-product"),
          quantity: this._intValue("stk-r-qty"),
          orderedDate: InjectionUI._val("stk-r-ordered") || null,
          expectedDate: InjectionUI._val("stk-r-expected") || null,
          vendor: InjectionUI._val("stk-r-vendor").trim(),
          memo: InjectionUI._val("stk-r-memo").trim(),
        };
        const r = this._commit(state, () => (order ? StockLogic.applyEditOrder(state, order.id, input, this._now(), expected) : StockLogic.applyAddOrder(state, input, this._now())));
        if (r.ok) ok.disabled = true;
      },
    });
  },

  _openCancelled(state, orderId) {
    const order = this._findOrder(state, orderId);
    if (!order) return;
    const expected = StockLogic.orderStamp(order);
    const max = order.quantity - StockLogic.receivedPens(order);
    this._form({
      title: "キャンセル数",
      body: `<p class="inj-sub">届かないことが確定した本数を入力します（0〜${max}本）。到着待ちから除かれます。残りは変わりません。</p>
        ${InjectionUI._field("キャンセルする本数", this._numberInput("stk-c-qty", order.cancelledQuantity || 0, 0))}`,
      okLabel: "保存",
      onOk: () => {
        this._commit(state, () => StockLogic.applySetCancelled(state, order.id, this._intValue("stk-c-qty"), this._now(), expected));
      },
    });
  },

  _confirmDeleteOrder(state, orderId) {
    const order = this._findOrder(state, orderId);
    if (!order) return;
    const expected = StockLogic.orderStamp(order);
    this._confirmSave({
      title: "注文の削除",
      body: `<p class="inj-sub">${this._name(state, order.productId)} ${this._dose(order.doseMg)}　${Number(order.quantity)}本の注文を削除します。入庫の履歴が無いため、残りは変わりません。</p>`,
      okLabel: "削除する",
      onOk: () => {
        this._commit(state, () => StockLogic.applyDeleteOrder(state, order.id, expected));
      },
    });
  },

  // ============ 入庫 ============

  _openReceipt(state, orderId) {
    const order = this._findOrder(state, orderId);
    if (!order) return;
    const expected = StockLogic.orderStamp(order);
    this._form({
      title: "入庫を登録",
      body: `<p class="inj-sub">${this._name(state, order.productId)} ${this._dose(order.doseMg)}　到着待ち ${StockLogic.awaitingPens(order)}本</p>
        ${InjectionUI._field("届いた日", `<input type="date" id="stk-i-date" max="${this._today()}" value="${this._today()}" />`)}
        ${InjectionUI._field("届いた本数", this._numberInput("stk-i-qty", null, 1))}
        ${InjectionUI._field("メモ（任意）", `<input type="text" id="stk-i-memo" maxlength="${StockLogic.MEMO_MAX}" />`)}`,
      okLabel: "内容を確認",
      onOk: () => {
        const input = { date: InjectionUI._val("stk-i-date"), quantity: this._intValue("stk-i-qty"), memo: InjectionUI._val("stk-i-memo").trim() };
        const check = StockLogic.checkReceipt(state, order.id, input, this._now());
        if (!check.ok) return this._error(check.message);
        const initial = state.injectionStock ? state.injectionStock.initialPens : 0;
        const confirmed = { ...input, confirmOpening: true, confirmDuplicate: true };
        const p = this._preview(state, (copy) => StockLogic.applyReceipt(copy, order.id, confirmed, this._now()));
        const checks = [];
        if (check.warnings.mayBeOpening) checks.push(`当初の${initial}本に含まれていない、別に届いた分です。`);
        if (check.warnings.duplicate) checks.push("同じ日・同じ本数の入庫がすでにあります。これは別の入庫です。");
        this._confirmSave({
          title: "入庫の確認",
          body: `<p class="inj-sub"><strong>当初在庫とは別に届いた分です。</strong></p>
            <p class="inj-sub">${this._date(input.date)}　${input.quantity}本（${this._name(state, order.productId)} ${this._dose(order.doseMg)}）</p>
            ${this._beforeAfter(p)}`,
          checks,
          okLabel: "入庫を保存",
          onOk: () => {
            this._commit(state, () => StockLogic.applyReceipt(state, order.id, confirmed, this._now(), expected));
          },
        });
      },
    });
  },

  _confirmVoidReceipt(state, orderId, receiptId) {
    const order = this._findOrder(state, orderId);
    if (!order) return;
    const expected = StockLogic.orderStamp(order);
    const p = this._preview(state, (copy) => StockLogic.applyVoidReceipt(copy, order.id, receiptId, this._now()));
    if (!p.result.ok) return InjectionUI._info("取り消せません", escapeHtml(p.result.message));
    this._confirmSave({
      title: "入庫の取り消し",
      body: `<p class="inj-sub">${this._date(p.result.receipt.date)}　${Number(p.result.receipt.quantity)}本の入庫を取り消します。履歴は「取り消し」として残り、到着待ちに戻ります。</p>${this._beforeAfter(p)}`,
      okLabel: "取り消す",
      onOk: () => {
        this._commit(state, () => StockLogic.applyVoidReceipt(state, order.id, receiptId, this._now(), expected));
      },
    });
  },

  // ============ 調整 ============

  _openAdjustment(state) {
    this._form({
      title: "在庫の調整",
      body: `${InjectionUI._field("理由", `<select id="stk-a-reason"><option value="">選択してください</option><option value="discard">廃棄・破損（減らす）</option><option value="minus">数え違いの訂正（減らす）</option><option value="plus">数え違いの訂正（増やす）</option></select>`, "追加で届いた分は「追加の注文を登録」から入力してください。")}
        ${InjectionUI._field("本数", this._numberInput("stk-a-qty", null, 1))}
        ${InjectionUI._field("用量", InjectionUI._doseSelect("stk-a-dose", null))}
        ${InjectionUI._field("薬剤名", this._productSelect("stk-a-product", state, null))}
        ${InjectionUI._field("日付", `<input type="date" id="stk-a-date" max="${this._today()}" value="${this._today()}" />`)}
        ${InjectionUI._field("メモ（任意）", `<input type="text" id="stk-a-memo" maxlength="${StockLogic.MEMO_MAX}" />`)}`,
      okLabel: "内容を確認",
      onOk: () => {
        const kind = InjectionUI._val("stk-a-reason");
        const qty = this._intValue("stk-a-qty");
        if (!kind) return this._error("理由を選択してください。");
        if (!(qty > 0)) return this._error("本数は1以上の整数で入力してください。");
        const input = {
          reason: kind === "discard" ? "discard" : "correction",
          pens: kind === "plus" ? qty : -qty,
          doseMg: InjectionUI._numOrNull(InjectionUI._val("stk-a-dose")),
          productId: this._productValue("stk-a-product"),
          date: InjectionUI._val("stk-a-date"),
          memo: InjectionUI._val("stk-a-memo").trim(),
        };
        const p = this._preview(state, (copy) => StockLogic.applyAddAdjustment(copy, input, this._now()));
        if (!p.result.ok) return this._error(p.result.message);
        this._confirmSave({
          title: "調整の確認",
          body: `<p class="inj-sub">${this._date(input.date)}　${input.pens > 0 ? "＋" : "−"}${Math.abs(input.pens)}本（${this._name(state, input.productId)} ${this._dose(input.doseMg)}）</p>${this._beforeAfter(p)}`,
          okLabel: "調整を保存",
          onOk: () => {
            this._commit(state, () => StockLogic.applyAddAdjustment(state, input, this._now()));
          },
        });
      },
    });
  },

  _confirmVoidAdjustment(state, id) {
    const p = this._preview(state, (copy) => StockLogic.applyVoidAdjustment(copy, id, this._now()));
    if (!p.result.ok) return InjectionUI._info("取り消せません", escapeHtml(p.result.message));
    this._confirmSave({
      title: "調整の取り消し",
      body: `<p class="inj-sub">この調整を取り消します。履歴は「取り消し」として残ります。</p>${this._beforeAfter(p)}`,
      okLabel: "取り消す",
      onOk: () => {
        this._commit(state, () => StockLogic.applyVoidAdjustment(state, id, this._now()));
      },
    });
  },

  // ============ 薬剤名 ============

  _openProducts(state, message) {
    const rows = StockLogic.products(state)
      .map(
        (p) => `<li class="stk-product">
          <input type="text" data-stk-name="${Number(p.id)}" maxlength="${StockLogic.NAME_MAX}" value="${escapeHtml(p.name)}" aria-label="薬剤名" />
          <button type="button" class="btn-text" data-stk-rename="${Number(p.id)}">名前を変更</button>
          ${StockLogic.productUsed(state, p.id) ? `<span class="inj-hint">使用中</span>` : `<button type="button" class="btn-text" data-stk-delete="${Number(p.id)}">削除</button>`}
        </li>`
      )
      .join("");
    InjectionUI._modal(`
      <p class="modal-title">薬剤名の登録</p>
      <div class="modal-body">
        <p class="inj-sub">処方された薬剤名を、ご自身で入力してください。</p>
        ${rows ? `<ul class="stk-products">${rows}</ul>` : `<p class="inj-sub">まだ登録がありません。</p>`}
        ${InjectionUI._field("新しい薬剤名", `<input type="text" id="stk-p-name" maxlength="${StockLogic.NAME_MAX}" />`)}
      </div>
      <p class="form-error" id="stk-error" role="alert">${message ? escapeHtml(message) : ""}</p>
      <div class="modal-actions">
        <button class="btn-secondary" id="stk-cancel">閉じる</button>
        <button class="btn-primary" id="stk-ok">追加</button>
      </div>`);
    const run = (op) => {
      const r = this._apply(state, op);
      if (!r.ok) return this._error(r.message);
      InjectionUI._reRender();
      this._openProducts(state);
    };
    this._on("stk-cancel", () => InjectionUI._close());
    this._on("stk-ok", () => run(() => StockLogic.applyAddProduct(state, { name: InjectionUI._val("stk-p-name") }, this._now())));
    document.querySelectorAll("[data-stk-rename]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.stkRename;
        const input = document.querySelector(`[data-stk-name="${id}"]`);
        run(() => StockLogic.applyRenameProduct(state, id, input ? input.value : "", this._now()));
      })
    );
    document.querySelectorAll("[data-stk-delete]").forEach((b) => b.addEventListener("click", () => run(() => StockLogic.applyDeleteProduct(state, b.dataset.stkDelete))));
  },

  // ============ 投与記録の薬剤名 ============

  _openLink(state) {
    const records = InjectionLogic.administered(state).slice().reverse();
    if (!records.length) return InjectionUI._info("投与記録の薬剤名", "投与の記録がありません。");
    if (!StockLogic.products(state).length) return InjectionUI._info("投与記録の薬剤名", "先に「薬剤名の登録」で薬剤名を追加してください。");
    const line = (r) => `${this._date(r.administeredAt)}　${this._dose(r.dose)}　${this._name(state, r.productId)}`;
    const rows = records.map((r) => `<label class="stk-check"><input type="checkbox" data-stk-rec="${Number(r.id)}" /><span>${line(r)}</span></label>`).join("");
    this._form({
      title: "投与記録の薬剤名",
      body: `<p class="inj-sub">薬剤名を設定する記録を選んでください。変わるのは薬剤名だけです。</p>
        <p class="inj-hint">${this._COUNT_NOTE}</p>
        ${InjectionUI._field("設定する薬剤名", `<select id="stk-l-product"><option value="">選択してください</option><option value="none">未設定に戻す</option>${StockLogic.products(state)
          .map((p) => `<option value="${Number(p.id)}">${escapeHtml(p.name)}</option>`)
          .join("")}</select>`)}
        <button type="button" class="btn-text" id="stk-l-unnamed">未設定の記録だけ選択</button>
        <button type="button" class="btn-text" id="stk-l-all">すべて選択</button>
        <div class="stk-checklist">${rows}</div>`,
      okLabel: "内容を確認",
      onOk: () => {
        const choice = InjectionUI._val("stk-l-product");
        if (!choice) return this._error("設定する薬剤名を選択してください。");
        const productId = choice === "none" ? null : Number(choice);
        const ids = [...document.querySelectorAll("[data-stk-rec]")].filter((x) => x.checked).map((x) => Number(x.dataset.stkRec));
        if (!ids.length) return this._error("記録を選択してください。");
        const targets = records.filter((r) => ids.includes(r.id)).map((r) => `<li>${line(r)}</li>`).join("");
        this._confirmSave({
          title: "薬剤名の設定の確認",
          body: `<p class="inj-sub">次の${ids.length}件の薬剤名を「${productId === null ? "未設定" : this._name(state, productId)}」にします。</p><ul class="backup-list">${targets}</ul>`,
          okLabel: "保存",
          onOk: () => {
            this._commit(state, () => StockLogic.applyLinkProduct(state, ids, productId, this._now()));
          },
        });
      },
    });
    this._on("stk-l-all", () => document.querySelectorAll("[data-stk-rec]").forEach((x) => (x.checked = true)));
    // 対象は、在庫カードの「薬剤名が未設定：N件」と同じ記録（残りの計算に含む投与）
    this._on("stk-l-unnamed", () => {
      const unnamed = new Set(StockLogic.unnamedCountedRecords(state).map((r) => String(r.id)));
      document.querySelectorAll("[data-stk-rec]").forEach((x) => (x.checked = unnamed.has(String(x.dataset.stkRec))));
    });
  },
};
