// Body Garden — HOME の「月経」カード（周期Day・フェーズ・開始/終了・日付の修正・Undo）と、共通部品（DoneLogic／DoneUI）の月経 adapter
//
// データ変更の責任はここ（月経 adapter）が持つ：記録は既存の CycleLogic.applyStart／applyEnd／applyEdit、取り消しは既存の CycleLogic.revert。
// 変更するのは state.cycleEntries だけ。保存は既存の Storage.save（Google Sheets 自動バックアップの予約も、この保存を起点に動く）。
// 保存に失敗したとき：記録 → 操作前の状態へ戻す／Undo → 記録済みの状態（操作直後）へ戻す（DoneLogic.undo が行う）。
// 表示専用の計算は CycleLogic.homeSummary（推定は保存しない）。詳細・履歴・編集・削除は記録タブ（CycleUI）。

const CycleHomeUI = {
  KIND: "cycle",
  FEEDBACK_MS: 60 * 1000, // 操作後の一言は、1分たったら消す
  LOCK_MS: 1200, // 記録・Undo の直後は、誤連打を防ぐため、同じカードの記録・Undo を受け付けない（Undo を押した場所に、すぐ別のボタンが描かれるため）
  _lockUntil: 0,
  _lockTimer: null,
  _picker: null, // null | { mode: "start" | "editStart", date }
  _msg: "",
  _msgUntil: 0,
  _msgLink: false, // 拒否されたとき、記録タブへの導線を出す
  _busy: false,

  _now() {
    return new Date();
  },
  _nowMs() {
    return Date.now();
  },
  _writable() {
    return !Storage.readOnly;
  },
  _md(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    return m ? `${Number(m[2])}/${Number(m[3])}` : String(iso || "");
  },
  _isLocked() {
    return this._nowMs() < this._lockUntil;
  },
  _lock() {
    this._lockUntil = this._nowMs() + this.LOCK_MS;
    if (this._lockTimer !== null && typeof clearTimeout === "function") clearTimeout(this._lockTimer);
    if (typeof setTimeout === "function") {
      this._lockTimer = setTimeout(() => {
        this._lockTimer = null;
        // 画面を作り直さず、期限が来たボタンだけ有効に戻す
        if (typeof document !== "undefined") document.querySelectorAll(".cycle-home-card [data-done-lock]").forEach((b) => (b.disabled = !this._writable()));
      }, this.LOCK_MS);
    }
  },
  // 月経中の記録は、開始日が最新の「月経中」の記録（表示 homeSummary と操作の対象をそろえる）
  _openEntry(state) {
    const sum = CycleLogic.homeSummary(state, this._now());
    return sum.status === "period" ? CycleLogic.findById(state, sum.entryId) : null;
  },
  _setMsg(msg, withLink = false) {
    this._msg = msg;
    this._msgLink = withLink;
    this._msgUntil = msg ? this._nowMs() + this.FEEDBACK_MS : 0;
  },

  // 月経の adapter（DoneLogic に渡す）。復元の対象は cycleEntries だけ（ほかの記録には触れない）
  _adapter(state) {
    return {
      fingerprint: () => JSON.stringify(CycleLogic.list(state)),
      restore: (snapshot) => CycleLogic.revert(state, snapshot.slice()),
      save: () => Storage.save(state),
      readOnly: () => !this._writable(),
    };
  },

  PHASE_LABEL: { period: "月経期", follicular: "卵胞期", luteal: "黄体期" },

  cardInnerHtml(state) {
    const now = this._now();
    const sum = CycleLogic.homeSummary(state, now);
    const writable = this._writable();
    const ticket = DoneLogic.canUndo(this.KIND, this._adapter(state)) ? DoneLogic.peek(this.KIND) : null;
    const dis = writable ? "" : " disabled";
    const lockDis = !writable || this._isLocked() ? " disabled" : ""; // 記録・Undo の直後の短い間は押せない
    const msg = this._msg && this._nowMs() < this._msgUntil ? this._msg : "";

    const title = `<p class="card-title" role="heading" aria-level="2">${UI.lineIcon("records")}<span>月経</span></p>`;
    let body = "";
    if (sum.status === "none") {
      body = `<p class="cycle-home-big">記録なし</p><p class="cycle-home-sub">開始を記録すると周期を表示します</p>`;
    } else if (sum.status === "between") {
      body = `<p class="cycle-home-big">周期 Day ${sum.day != null ? sum.day : "—"}</p>${this._phaseHtml(sum)}${
        sum.nextDate ? `<p class="cycle-home-sub">次回の目安 ${escapeHtml(this._md(sum.nextDate))}頃</p>` : ""
      }`;
    } else {
      body = `<p class="cycle-home-big">月経中 Day ${sum.day != null ? sum.day : "—"}</p>${this._phaseHtml(sum)}<p class="cycle-home-sub">開始 ${escapeHtml(this._md(sum.startDate))}</p>`;
    }
    if (!this._picker) body += this._insightHtml(state, now);

    let actions = "";
    const links = []; // 小さなリンクは、入る限り1行に並べる
    const link = (action, label) => `<button type="button" class="cycle-home-link" data-cycle-home="${action}"${dis}>${label}</button>`;
    if (this._picker) {
      const p = this._picker;
      const today = CycleLogic._ymd(now);
      actions = `<label class="cycle-home-date"><span>${p.mode === "editStart" ? "開始日" : "開始した日"}</span><input type="date" id="cycle-home-date" value="${escapeHtml(p.date)}" max="${today}" /></label>
        <button type="button" class="cycle-home-btn" id="cycle-home-date-ok" data-done-lock${lockDis}>${p.mode === "editStart" ? "この日に直す" : "この日で記録"}</button>
        <button type="button" class="cycle-home-link" id="cycle-home-date-cancel">やめる</button>`;
    } else if (ticket) {
      const m = ticket.meta || {};
      actions = DoneUI.recordedHtml(this.KIND, { text: m.text, note: m.note, hideText: sum.status === "period" && m.text === `開始 ${this._md(sum.startDate)}`, lock: !writable || this._isLocked() });
      if (sum.status === "period") links.push(link("edit-start", "開始日を直す"));
    } else if (sum.status === "period") {
      actions = `<button type="button" class="cycle-home-btn" data-cycle-home="end" data-done-lock${lockDis}>月経終了（今日）</button>`;
      links.push(link("edit-start", "開始日を直す"));
    } else {
      actions = `<button type="button" class="cycle-home-btn" data-cycle-home="start" data-done-lock${lockDis}>月経開始（今日）</button>`;
      links.push(link("pick-start", sum.status === "none" ? "日付を選んで記録" : "日付を選ぶ"));
    }
    if (!this._picker && sum.status !== "none") links.push(`<button type="button" class="cycle-home-link" data-cycle-home="detail">詳細へ →</button>`);
    if (msg && this._msgLink) links.push(`<button type="button" class="cycle-home-link" data-cycle-home="detail">記録タブで確認 →</button>`);
    const note = writable ? "" : `<p class="cycle-home-sub">いまは変更を保存できません。</p>`;
    return `${title}${body}${actions}${DoneUI.feedbackHtml(msg)}${links.length ? `<div class="cycle-home-links">${links.join("")}</div>` : ""}${note}`;
  },

  // ============ 周期ごとの体重の振り返り（表示のたびに計算する。今日の体重は評価しない） ============

  _howOpen: false,

  _insightHtml(state, now) {
    try {
      const c = CycleInsightLogic.weightComment(state, now);
      return c ? this._insightTextHtml(c, now) : "";
    } catch (e) {
      // ここに問題があっても、月経の記録の操作は止めない
      console.error("[BodyGarden] 周期の振り返りを表示できません", e);
      return "";
    }
  },
  _signed(v, digits) {
    const t = Math.abs(v).toFixed(digits);
    return Number(t) === 0 ? t : `${v > 0 ? "+" : "−"}${t}`;
  },
  _insightTextHtml(c, now = this._now()) {
    const range = `Day ${c.fromDay}〜${c.toDay}ごろ`;
    const line = (text) => `<p class="cycle-home-sub cycle-home-insight">${text}</p>`;
    if (c.kind === "fewCycles") return line(`比べられる周期が${CycleInsightLogic.MIN_CYCLES}つそろうと、体重の傾向を表示します（いま${c.eligible}つ）。`);
    if (c.kind === "noWindow") return line(`Day ${c.day}ごろを比べられる周期は、まだ${CycleInsightLogic.MIN_CYCLES}つそろっていません。`);
    if (c.kind === "fewWeights") return line(`比較に使える記録がまだ少ないです（いま${c.used.length}周期、${CycleInsightLogic.MIN_CYCLES}周期から表示します）。`);

    const head = `これまでの${c.used.length}周期では、${range}の体重`;
    const size = `${Math.abs(c.diffKg).toFixed(1)}kg`;
    const text = {
      higher: `${head}は前後の流れより ${size} ほど高めでした。`,
      lower: `${head}は前後の流れより ${size} ほど低めでした。`,
      unclear: `${range}の体重は、比べる条件がそろわず、傾向は表示していません。`,
    }[c.kind];
    if (!text) return "";
    const known = c.kind !== "unclear";
    const low = this._signed(c.minKg, 1);
    const high = this._signed(c.maxKg, 1);
    const spread = !known ? "" : `${low === high ? `周期ごとの差 ${low}kg` : `周期ごとの差 ${low}〜${high}kg`}<br />`;
    const minW = Math.min(...c.used.map((u) => u.minWeight)).toFixed(2);
    const maxW = Math.max(...c.used.map((u) => u.maxWeight)).toFixed(2);
    const rows = c.used
      .map((u) => {
        const year = u.startDate.slice(0, 4) === String(now.getFullYear()) ? "" : `${u.startDate.slice(0, 4)}/`;
        const diff = known ? `、前後の流れとの差 ${this._signed(u.diffKg, 1)}kg` : "";
        return `<li>${year}${escapeHtml(this._md(u.startDate))}開始の周期：実測${u.records}件の平均 ${u.avgWeight.toFixed(2)}kg${diff}</li>`;
      })
      .join("");
    return `${line(text)}<p class="cycle-home-sub cycle-home-facts">${spread}過去の周期の同じ時期の実測 ${minW}〜${maxW}kg</p>
      <details class="cycle-home-how" data-cycle-how${this._howOpen ? " open" : ""}><summary>根拠を見る</summary>
        <ul>${rows}</ul>
        <p>前後14日の体重の記録が8割以上ある周期だけを比べ、すべての周期が同じ向きのときだけ、高め・低めを表示します。周期 Day は記録した開始日から数え、推定のフェーズは使っていません。体の状態は、ここからは判断していません。</p>
      </details>`;
  },

  _phaseHtml(sum) {
    if (sum.phase) {
      const label = this.PHASE_LABEL[sum.phase.key];
      const chip = sum.phase.source === "recorded" ? `<span class="cycle-home-chip">実測</span>` : `<span class="cycle-home-chip is-est">推定</span>`;
      return `<p class="cycle-home-sub">${label} ${chip}</p>`;
    }
    if (sum.phaseNote === "overdue") return `<p class="cycle-home-sub">予定日を過ぎています</p>`;
    if (sum.phaseNote === "due") return `<p class="cycle-home-sub">予定日です</p>`;
    if (sum.phaseNote === "few") return `<p class="cycle-home-sub">フェーズ：—（記録が少ないため）</p>`;
    return `<p class="cycle-home-sub">フェーズ：—</p>`;
  },

  bindCard(state) {
    const card = document.querySelector(".cycle-home-card");
    if (!card) return;
    card.querySelectorAll("[data-cycle-how]").forEach((d) => d.addEventListener("toggle", () => (this._howOpen = d.open)));
    card.querySelectorAll("[data-cycle-home]").forEach((btn) => btn.addEventListener("click", () => this._handle(state, btn.dataset.cycleHome)));
    DoneUI.bindUndo(card, () => this._undo(state));
    const ok = card.querySelector("#cycle-home-date-ok");
    if (ok) ok.addEventListener("click", () => this._commitPicker(state));
    const cancel = card.querySelector("#cycle-home-date-cancel");
    if (cancel) {
      cancel.addEventListener("click", () => {
        this._picker = null;
        UI.renderHome();
      });
    }
    const date = card.querySelector("#cycle-home-date");
    if (date) {
      const sync = (e) => {
        if (this._picker) this._picker.date = e.target.value; // 空にした場合も反映する（直前の日付で記録しない）
      };
      date.addEventListener("change", sync);
      date.addEventListener("input", sync);
    }
  },

  _handle(state, action) {
    if (action === "detail") return UI.switchScreen("records");
    if (action === "start") return this._start(state, CycleLogic._ymd(this._now()));
    if (action === "end") return this._end(state);
    if (action === "pick-start" || action === "edit-start") {
      const open = this._openEntry(state);
      const today = CycleLogic._ymd(this._now());
      // 開始日を直すときは、開いた時点の記録（source）を控える。そのあとで記録タブなどで同じ記録が変わっていたら、上書きせず拒否する
      this._picker = action === "edit-start" && open ? { mode: "editStart", date: open.startDate, entryId: open.id, source: CycleLogic.sourceOf(open) } : { mode: "start", date: today };
      this._setMsg("");
      return UI.renderHome();
    }
  },

  // ---- 記録（開始・終了・開始日の修正）。検証と変更は CycleLogic。保存に失敗したら操作前の状態へ戻す ----
  _record(state, apply, text, note, undone) {
    if (this._busy || this._isLocked()) return;
    this._busy = true;
    try {
      if (!this._writable()) {
        this._setMsg("いまは変更を保存できません。");
        return UI.renderHome();
      }
      const r = apply();
      if (!r.ok) {
        this._setMsg(r.message, true);
        return UI.renderHome();
      }
      if (!Storage.save(state)) {
        CycleLogic.revert(state, r.snapshot); // 操作前の状態へ（日付の入力は開いたまま残し、選んだ日付を失わない）
        this._setMsg("保存できませんでした。何も変更していません。");
        return UI.renderHome();
      }
      this._picker = null;
      this._setMsg("");
      DoneLogic.issue(this.KIND, {
        before: r.snapshot,
        after: CycleLogic.list(state).slice(),
        fingerprint: JSON.stringify(CycleLogic.list(state)),
        meta: { text: text(r), note, undone },
      });
      this._lock();
      UI.renderHome();
    } finally {
      this._busy = false;
    }
  },

  _start(state, date) {
    const now = this._now();
    this._record(state, () => CycleLogic.applyStart(state, { date, comment: "" }, now), (r) => `開始 ${this._md(r.entry.startDate)}`, "取り消す：記録前に戻します", "取り消しました。記録前に戻しました。");
  },

  _end(state) {
    if (this._isLocked()) return;
    const open = this._openEntry(state);
    if (!open) {
      this._setMsg("現在、月経中の記録がありません。", true);
      return UI.renderHome();
    }
    const now = this._now();
    this._record(
      state,
      () => CycleLogic.applyEnd(state, open.id, { date: CycleLogic._ymd(now) }, now),
      (r) => `終了 ${this._md(r.entry.endDate)}`,
      "取り消す：月経中に戻します",
      "取り消しました。月経中に戻しました。"
    );
  },

  _commitPicker(state) {
    const p = this._picker;
    if (!p || this._isLocked()) return;
    // 端末によって change が届かないことがあるので、確定のときに入力欄の今の値を読み直す
    const input = typeof document !== "undefined" && document.querySelector ? document.querySelector("#cycle-home-date") : null;
    if (input) p.date = input.value;
    const now = this._now();
    if (p.mode === "start") {
      return this._record(state, () => CycleLogic.applyStart(state, { date: p.date, comment: "" }, now), (r) => `開始 ${this._md(r.entry.startDate)}`, "取り消す：記録前に戻します", "取り消しました。記録前に戻しました。");
    }
    this._record(
      state,
      () => CycleLogic.applyEdit(state, p.entryId, { startDate: p.date }, p.source, now),
      (r) => `開始日を ${this._md(r.entry.startDate)} に直しました`,
      "取り消す：直す前に戻します",
      "取り消しました。開始日を直す前に戻しました。"
    );
  },

  // ---- Undo（DoneLogic が、期限・データの一致・読み取り専用・保存失敗の戻しを扱う） ----
  _undo(state) {
    if (this._busy || this._isLocked()) return;
    this._busy = true;
    try {
      const ticket = DoneLogic.peek(this.KIND);
      const r = DoneLogic.undo(this.KIND, this._adapter(state));
      this._setMsg(r.ok ? (ticket && ticket.meta && ticket.meta.undone) || "取り消しました。" : DoneUI.undoMessage(r.code), !r.ok && r.code !== "SAVE_FAILED" && r.code !== "READ_ONLY");
      this._lock();
      UI.renderHome();
    } finally {
      this._busy = false;
    }
  },
};
