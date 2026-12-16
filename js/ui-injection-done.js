// Body Garden — HOME の注射カードの DONE!・確認画面・Undo（v35.3）
//
// DONE! は、今日の予定を「投与済み」にする近道。記録の中身と検証は、手動の記録と同じ InjectionLogic を使う。
// 画面（_openSheet）と記録の処理（record / undo）は分けてある。取り消しの保持と期限は DoneLogic（メモリのみ）。
// 写しは {injections, injectionSchedule} の深いコピー（注射の記録は、その場で書き換わるため）。新しい保存項目は作らない。

const InjectionDoneUI = {
  KIND: "injection",
  LOCK_MS: 1200, // 記録・Undo の直後は、続けて押せない（月経のカードとは別に管理する）
  STALE_MESSAGE: "状況が変わったため、記録していません。内容を確かめて、もう一度操作してください。",
  READ_ONLY_MESSAGE: "いまは変更を保存できません。",
  _msg: "",
  _busy: false,
  _lockUntil: 0,
  _lockTimer: null,

  _now() {
    return new Date();
  },
  _isLocked() {
    return this._now().getTime() < this._lockUntil;
  },
  _lock() {
    this._lockUntil = this._now().getTime() + this.LOCK_MS;
    if (typeof setTimeout !== "function") return;
    clearTimeout(this._lockTimer);
    this._lockTimer = setTimeout(() => {
      if (typeof document !== "undefined") document.querySelectorAll(".injection-card [data-done-lock]").forEach((b) => (b.disabled = false));
    }, this.LOCK_MS);
  },

  // ============ 判定 ============
  // DONE! を出せる予定。今日の予定で、今日の投与として結び付けられ、長期中断でなく、保存できるときだけ
  target(state, now) {
    if (Storage.readOnly) return null;
    const L = InjectionLogic;
    const h = L.homeSummary(state, now);
    if (h.mode !== "today" || h.notices.includes("longGap")) return null;
    const record = L.linkCandidates(state, h.today).find((r) => String(r.id) === String(h.recordId));
    return record ? { record, today: h.today } : null;
  },
  // 確認画面の用量の初期選択。基準用量と前回の用量が違うときと、どちらも無いときは、選ばない（null）。
  // 手動の記録画面の初期選択（InjectionLogic.defaultDose）とは別で、そちらは変えない
  doseForDone(state) {
    const valid = (d) => (INJECTION_DOSE_OPTIONS_MG.includes(d) ? d : null);
    const base = valid(InjectionLogic.schedule(state).baseDoseMg);
    const lastRecord = InjectionLogic.lastAdministered(state);
    const last = valid(lastRecord && lastRecord.dose);
    if (base !== null && last !== null) return base === last ? base : null;
    return base !== null ? base : last;
  },

  // ============ 写し ============
  _fingerprint(state) {
    return JSON.stringify({ injections: state.injections, injectionSchedule: state.injectionSchedule });
  },
  _snapshot(state) {
    return JSON.parse(this._fingerprint(state));
  },
  // 写しは何度でも使えるように、戻すたびに複製する
  _restore(state, snapshot) {
    const copy = JSON.parse(JSON.stringify(snapshot));
    state.injections = copy.injections;
    state.injectionSchedule = copy.injectionSchedule;
  },
  _adapter(state) {
    return {
      fingerprint: () => this._fingerprint(state),
      restore: (snapshot) => this._restore(state, snapshot),
      save: () => Storage.save(state), // 並べ替えない（写しのままに戻す）
      readOnly: () => Storage.readOnly,
    };
  },

  // ============ 記録と取り消し ============
  // 確認画面を開いた時点を控える。押したときに、同じ状況かを確かめるため
  openContext(state, now) {
    const t = this.target(state, now);
    return t ? { recordId: t.record.id, today: t.today, fingerprint: this._fingerprint(state) } : null;
  },
  _stillOpen(state, opened, now) {
    const t = opened && this.target(state, now);
    return !!t && String(t.record.id) === String(opened.recordId) && t.today === opened.today && this._fingerprint(state) === opened.fingerprint;
  },
  // 記録する内容。時刻は押した時点の今。薬剤名は手動の記録画面と同じ規則で、前回と同じものだけを選ぶ
  _input(state, opened, choice, now) {
    const input = { recordId: opened.recordId, date: opened.today, time: InjectionLogic.hm(now), dose: choice.dose, site: choice.site };
    if (StockLogic.products(state).length) input.productId = InjectionLogic.productSuggestion(state, { date: opened.today, dose: choice.dose }, now).selected;
    return input;
  },
  // choice: { dose, site, confirmDose, confirmInterval }
  // 戻り値の code: OK / LOCKED / STALE / NO_DOSE / CONFIRM / ERROR / SAVE_FAILED
  record(state, opened, choice) {
    if (this._busy || this._isLocked()) return { code: "LOCKED" };
    this._busy = true;
    try {
      const now = this._now();
      if (!this._stillOpen(state, opened, now)) return { code: "STALE" };
      if (choice.dose === null) return { code: "NO_DOSE" };
      const input = this._input(state, opened, choice, now);
      const a = InjectionLogic.assessAdministration(state, input, now);
      if (a.errors.length) return { code: "ERROR", message: a.errors[0].message };
      if ((a.needs.dose && !choice.confirmDose) || (a.needs.interval && !choice.confirmInterval)) return { code: "CONFIRM" };
      const before = this._snapshot(state);
      const r = InjectionLogic.applyAdministration(state, { ...input, confirmDose: !!choice.confirmDose, confirmInterval: !!choice.confirmInterval }, now);
      if (!r.ok) return { code: "ERROR", message: r.message };
      if (!InjectionUI._commit(state)) {
        this._restore(state, before);
        return { code: "SAVE_FAILED" };
      }
      DoneLogic.issue(this.KIND, {
        before,
        after: this._snapshot(state), // 並べ替え・保存のあとの状態
        fingerprint: this._fingerprint(state),
        meta: { text: `投与済み ${choice.dose}mg・${input.time}` },
      });
      this._msg = "";
      this._lock();
      return { code: "OK" };
    } finally {
      this._busy = false;
    }
  },
  undo(state) {
    if (this._busy || this._isLocked()) return;
    this._busy = true;
    try {
      const r = DoneLogic.undo(this.KIND, this._adapter(state));
      this._msg = r.ok ? "取り消しました。予定に戻しました。" : DoneUI.undoMessage(r.code, this.KIND);
      this._lock();
      UI.renderHome();
    } finally {
      this._busy = false;
    }
  },

  // ============ HOME の注射カード（既存の表示の下に足す部分） ============
  cardInnerHtml(state) {
    try {
      return this._cardHtml(state);
    } catch (e) {
      // ここに問題があっても、HOME の他の表示は止めない
      console.error("[BodyGarden] DONE! を表示できません", e);
      return "";
    }
  },
  _cardHtml(state) {
    const ticket = DoneLogic.canUndo(this.KIND, this._adapter(state)) ? DoneLogic.peek(this.KIND) : null;
    let body = "";
    if (ticket) {
      body = DoneUI.recordedHtml(this.KIND, { text: ticket.meta.text, note: "Undo：予定に戻します", lock: this._isLocked() });
    } else if (this.target(state, this._now())) {
      const dose = this.doseForDone(state);
      body = `<button type="button" class="inj-done-btn" data-inj-done data-done-lock${this._isLocked() ? " disabled" : ""}>${dose === null ? "DONE!（用量を選ぶ）" : `${dose}mg DONE!`}</button>`;
    }
    return `<div class="inj-done">${body}${DoneUI.feedbackHtml(this._msg)}<button type="button" class="inj-done-link" data-inj-tab>注射タブへ ›</button></div>`;
  },
  bindCard(state) {
    const card = document.querySelector(".injection-card");
    if (!card) return;
    const done = card.querySelector("[data-inj-done]");
    if (done) done.addEventListener("click", () => this._openSheet(state));
    const tab = card.querySelector("[data-inj-tab]");
    if (tab) tab.addEventListener("click", () => UI.switchScreen("injection"));
    DoneUI.bindUndo(card, () => this.undo(state));
  },

  // ============ 確認画面 ============
  _notice(message) {
    this._msg = Storage.readOnly ? this.READ_ONLY_MESSAGE : message;
    UI.hideModal();
    UI.renderHome();
  },
  _openSheet(state) {
    if (this._busy || this._isLocked()) return;
    const L = InjectionLogic;
    const opened = this.openContext(state, this._now());
    if (!opened) return this._notice(this.STALE_MESSAGE);
    this._msg = "";
    const choice = { dose: this.doseForDone(state), site: null, confirmDose: false, confirmInterval: false };
    const suggested = L.shouldShowSiteSuggestion(state, opened.today) ? L.suggestSite(state).site : null;
    const doseButtons =
      choice.dose === null
        ? `<p class="inj-done-label">用量（必ず選ぶ）</p><div class="inj-done-doses" id="inj-done-doses" role="radiogroup" aria-label="用量">${INJECTION_DOSE_OPTIONS_MG.map(
            (mg) => `<button type="button" class="inj-site-btn" role="radio" aria-checked="false" data-dose="${mg}">${mg}mg</button>`
          ).join("")}</div>`
        : "";
    UI.showModal(`
      <p class="modal-title" id="inj-done-title"></p>
      ${doseButtons}
      <p class="inj-done-summary"><span id="inj-done-summary"></span> <button type="button" class="btn-text" id="inj-done-edit">直す</button></p>
      <div class="inj-site" id="inj-done-site"></div>
      <div class="inj-notes" id="inj-done-notes"></div>
      <div class="modal-actions">
        <button type="button" class="btn-secondary" id="inj-done-cancel">やめる</button>
        <button type="button" class="btn-primary" id="inj-done-ok" disabled></button>
      </div>`);
    const byId = (id) => document.getElementById(id);
    let error = "";
    const renderSite = () => {
      const box = byId("inj-done-site");
      box.innerHTML = `<span>部位（任意）${suggested ? `　候補：${escapeHtml(L.siteLabel(suggested))}` : ""}</span>${InjectionUI._siteButtonsHtml(choice.site, suggested)}`;
      InjectionUI._bindSiteButtons(box, () => choice.site, (v) => {
        choice.site = v;
        renderSite();
      });
    };
    const refresh = () => {
      const now = this._now();
      const today = opened.today;
      const input = this._input(state, opened, choice, now);
      byId("inj-done-title").textContent = choice.dose === null ? "マンジャロを記録" : `${choice.dose}mg を記録`;
      const product = input.productId === undefined ? "" : `\n薬剤名：${input.productId === null ? "未設定" : StockLogic.productName(state, input.productId)}`;
      byId("inj-done-summary").textContent = `今の時刻で記録（${InjectionUI._dl(today, today)} ${input.time}）${product}`;
      let html = "";
      let ready = false;
      let needsCheck = false;
      if (choice.dose !== null) {
        const a = L.assessAdministration(state, input, now);
        if (a.errors.length) {
          html += `<p class="form-error">${escapeHtml(a.errors[0].message)}</p>`;
        } else {
          ready = true;
          if (a.needs.dose) {
            const d = a.needs.dose;
            html += d.first
              ? `<p class="inj-warn">初めての記録です。選んだ用量（${d.to}mg）が、処方された用量どおりかを確認してください。</p>`
              : `<p class="inj-warn">用量が前回の基準と異なります（${d.from}mg → ${d.to}mg）。処方された用量どおりかを確認してください。</p>`;
            html += `<label class="form-field-inline"><input type="checkbox" id="inj-done-cdose"${choice.confirmDose ? " checked" : ""} /> <span>処方内容どおりであることを確認しました</span></label>`;
            if (!choice.confirmDose) ready = false;
          }
          if (a.needs.interval) {
            for (const iv of a.needs.intervals || [a.needs.interval]) {
              const when = `${InjectionUI._dl(iv.other.date, today)} ${InjectionUI._tl(iv.other.time)}`;
              const other = iv.with === "prev" ? "前回" : "次の";
              html +=
                iv.result === "lt72"
                  ? `<p class="inj-warn">${other}の投与（${when}）との間隔は ${escapeHtml(L.formatGap(iv))} で、72時間未満です。内容を確認してください。</p>`
                  : `<p class="inj-warn">時刻が不明のため、${other}の投与（${when}）との間隔が72時間以上かを判定できません。内容を確認してください。</p>`;
            }
            html += `<label class="form-field-inline"><input type="checkbox" id="inj-done-cint"${choice.confirmInterval ? " checked" : ""} /> <span>確認したうえで記録します</span></label>`;
            if (!choice.confirmInterval) ready = false;
          }
          needsCheck = !!(a.needs.dose || a.needs.interval);
        }
        if (input.productId === null) html += `<p class="inj-warn">薬剤名が未設定です。付ける場合は「直す」から選んでください。</p>`;
      }
      if (error) html += `<p class="form-error">${escapeHtml(error)}</p>`;
      byId("inj-done-notes").innerHTML = html;
      const ok = byId("inj-done-ok");
      ok.disabled = !ready;
      ok.textContent = choice.dose === null ? "用量を選んでください" : needsCheck ? "確認して記録" : "記録する";
      const cd = byId("inj-done-cdose");
      if (cd) cd.addEventListener("change", () => { choice.confirmDose = cd.checked; refresh(); });
      const ci = byId("inj-done-cint");
      if (ci) ci.addEventListener("change", () => { choice.confirmInterval = ci.checked; refresh(); });
    };
    const doses = byId("inj-done-doses");
    if (doses) {
      doses.querySelectorAll("[data-dose]").forEach((b) =>
        b.addEventListener("click", () => {
          choice.dose = Number(b.dataset.dose);
          choice.confirmDose = false;
          choice.confirmInterval = false;
          error = "";
          doses.querySelectorAll("[data-dose]").forEach((o) => o.setAttribute("aria-checked", o === b ? "true" : "false"));
          refresh();
        })
      );
    }
    byId("inj-done-cancel").addEventListener("click", () => UI.hideModal());
    // 「直す」: 手動の記録画面を、同じ予定・今日・今の時刻で開く（予定の時刻は書き換えない）
    byId("inj-done-edit").addEventListener("click", () => {
      const now = this._now();
      if (!this._stillOpen(state, opened, now)) return this._notice(this.STALE_MESSAGE);
      InjectionUI._openAdminister({ recordId: opened.recordId, date: opened.today, time: L.hm(now), fromDone: true });
    });
    byId("inj-done-ok").addEventListener("click", () => {
      const r = this.record(state, opened, choice);
      if (r.code === "OK") {
        UI.hideModal();
        return UI.renderHome();
      }
      if (r.code === "STALE") return this._notice(this.STALE_MESSAGE);
      if (r.code === "LOCKED" || r.code === "NO_DOSE") return;
      error = r.code === "SAVE_FAILED" ? "保存できませんでした。何も変更していません。" : r.message || "";
      refresh();
    });
    renderSite();
    refresh();
  },
};
