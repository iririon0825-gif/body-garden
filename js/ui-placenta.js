// Body Garden — プラセンタ（HOME のカードと、記録タブの履歴）。
// 検証と保存は placenta-logic.js、取り消しは done-logic.js。ここは画面と操作の流れだけを担当する。
//
// - 注射（マンジャロ）の記録・在庫・用量は、読みも書きもしない。触れるのは state.placentaEntries だけ
// - 記録は2タップ（カードのボタン → 確認画面の「記録する」）。量と日時は本人が確認してから保存する
// - 量は前回の値を初期値にする。初回は空で、本人が選ぶまで記録できない
// - 表示する文字列はすべて escapeHtml を通す

const PlacentaUI = {
  KIND: "placenta",
  LOCK_MS: 1200, // 記録・Undo の直後は、同じ場所に描かれる別のボタンを押さないように止める
  FEEDBACK_MS: 60 * 1000,
  TAP_COVER_MS: 500,

  _lockUntil: 0,
  _lockTimer: null,
  _msg: "",
  _msgUntil: 0,
  _recordsMsg: "",
  _open: false, // 記録タブの履歴の開閉

  _now() {
    return new Date();
  },
  _today() {
    return RecordLogic.ymd(this._now());
  },
  _nowMs() {
    return Date.now();
  },
  _md(date) {
    const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(date || "");
    return m ? `${Number(m[1])}/${Number(m[2])}` : String(date);
  },
  _daysAgo(date) {
    const at = (s) => {
      const [y, m, d] = String(s).split("-").map(Number);
      return Date.UTC(y, m - 1, d);
    };
    const days = Math.round((at(this._today()) - at(date)) / 86400000);
    if (days === 0) return "今日";
    return days === 1 ? "昨日" : `${days}日前`;
  },

  // 1か月分（"YYYY-MM"）の回数と合計A数
  monthSummary(state, month) {
    const list = PlacentaLogic.entries(state).filter((e) => String(e.date).slice(0, 7) === month);
    return { count: list.length, ampoules: list.reduce((sum, e) => sum + (Number.isInteger(e.ampoules) ? e.ampoules : 0), 0) };
  },

  _isLocked() {
    return this._nowMs() < this._lockUntil;
  },
  _lock() {
    this._lockUntil = this._nowMs() + this.LOCK_MS;
    if (this._lockTimer !== null) clearTimeout(this._lockTimer);
    this._lockTimer = setTimeout(() => {
      this._lockTimer = null;
      if (!Storage.readOnly) document.querySelectorAll(".placenta-card [data-done-lock]").forEach((b) => (b.disabled = false));
    }, this.LOCK_MS);
  },
  _setMsg(msg) {
    this._msg = msg;
    this._msgUntil = msg ? this._nowMs() + this.FEEDBACK_MS : 0;
  },

  _adapter(state) {
    return {
      fingerprint: () => JSON.stringify(state.placentaEntries || []),
      restore: (snapshot) => (state.placentaEntries = snapshot.slice()),
      save: () => Storage.save(state),
      readOnly: () => Storage.readOnly,
    };
  },

  // ============ HOME のカード ============

  cardInnerHtml(state) {
    try {
      return this._cardHtml(state);
    } catch (e) {
      console.error("[BodyGarden] プラセンタのカードを表示できません", e);
      return `<p class="cycle-home-sub">プラセンタの表示でエラーが起きました。設定画面からバックアップを書き出して確認してください。</p>`;
    }
  },

  _cardHtml(state) {
    const title = `<p class="card-title" role="heading" aria-level="2">${UI.lineIcon("ampoule")}<span>プラセンタ</span></p>`;
    const list = PlacentaLogic.entries(state);
    const last = list[list.length - 1];
    const off = Storage.readOnly || this._isLocked() ? " disabled" : "";
    const ticket = DoneLogic.canUndo(this.KIND, this._adapter(state)) ? DoneLogic.peek(this.KIND) : null;
    const msg = this._msg && this._nowMs() < this._msgUntil ? this._msg : "";

    let body = `<p class="cycle-home-sub">まだ記録がありません</p>`;
    if (last) {
      const month = this.monthSummary(state, this._today().slice(0, 7));
      body = `<p class="cycle-home-big">前回 ${escapeHtml(this._md(last.date))}</p>
        <p class="cycle-home-sub">${escapeHtml(this._daysAgo(last.date))}・${escapeHtml(last.productName)} ${escapeHtml(last.ampoules)}A</p>
        <p class="cycle-home-sub">今月 ${month.count}回・計${month.ampoules}A</p>`;
    }

    let action;
    if (ticket) {
      action = DoneUI.recordedHtml(this.KIND, { text: ticket.meta && ticket.meta.text, lock: Storage.readOnly || this._isLocked() });
    } else {
      const label = !last ? "記録する" : last.date === this._today() ? "もう1回記録する" : "今日打った";
      action = `<button type="button" class="cycle-home-btn" data-placenta="record" data-done-lock${off}>${label}</button>`;
    }
    const link = last ? `<button type="button" class="home-text-link" data-placenta="history">履歴・修正 <span aria-hidden="true">›</span></button>` : "";
    const note = Storage.readOnly ? `<p class="cycle-home-sub">いまは変更を保存できません。</p>` : "";
    return `${title}${body}${action}${DoneUI.feedbackHtml(msg)}${link}${note}`;
  },

  bindCard(state) {
    const card = document.querySelector(".placenta-card");
    if (!card) return;
    card.querySelectorAll("[data-placenta]").forEach((b) =>
      b.addEventListener("click", () => {
        if (b.dataset.placenta === "history") return this._openHistory();
        if (this._isLocked()) return;
        this._openSheet(state, null);
      })
    );
    DoneUI.bindUndo(card, () => this._undo(state));
  },

  _undo(state) {
    if (this._isLocked()) return;
    const r = DoneLogic.undo(this.KIND, this._adapter(state));
    this._setMsg(r.ok ? "取り消しました。" : DoneUI.undoMessage(r.code, this.KIND));
    this._lock();
    UI.renderHome();
  },

  _openHistory() {
    this._open = true;
    this._recordsMsg = "";
    if (typeof HighlightUI !== "undefined") HighlightUI.showDaily();
    UI.switchScreen("records");
    setTimeout(() => {
      const el = document.getElementById("placenta-section");
      if (el && el.scrollIntoView) el.scrollIntoView({ block: "start" });
    }, 0);
  },

  // ============ 記録・修正の確認画面 ============

  // entry が null なら新しい記録、あれば修正
  _openSheet(state, entry) {
    if (Storage.readOnly) return;
    const today = this._today();
    const init = entry
      ? { date: entry.date, time: entry.time || "", productName: entry.productName, ampoules: entry.ampoules, memo: entry.memo || "" }
      : { date: today, time: "", memo: "", ...PlacentaLogic.defaults(state) };
    const source = entry ? RecordLogic.sourceOf(entry) : null; // 画面を開いた時点の記録だけを直す
    const options = [`<option value=""${init.ampoules ? "" : " selected"}>本数を選ぶ</option>`];
    for (let n = 1; n <= PLACENTA_MAX_AMPOULES; n++) options.push(`<option value="${n}"${n === init.ampoules ? " selected" : ""}>${n}A</option>`);
    UI.showModal(`
      <p class="modal-title">${entry ? "プラセンタの記録を直す" : "プラセンタを記録"}</p>
      <label class="form-field"><span>日付</span><input type="date" id="placenta-date" value="${escapeHtml(init.date)}" max="${today}" /></label>
      <label class="form-field"><span>時刻（任意）</span><input type="time" id="placenta-time" value="${escapeHtml(init.time)}" /></label>
      <label class="form-field"><span>製剤名</span><input type="text" id="placenta-name" maxlength="${PlacentaLogic.NAME_MAX}" value="${escapeHtml(init.productName)}" /></label>
      <label class="form-field"><span>投与量（A）</span><select id="placenta-ampoules">${options.join("")}</select></label>
      <label class="form-field"><span>メモ（任意）</span><input type="text" id="placenta-memo" maxlength="${RecordLogic.MEMO_MAX}" value="${escapeHtml(init.memo)}" /></label>
      <p class="form-error" id="placenta-error" role="alert" hidden></p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">キャンセル</button>
        <button class="btn-primary" id="placenta-ok"${init.ampoules ? "" : " disabled"}>${entry ? "この内容に直す" : "記録する"}</button>
      </div>`);

    const el = (id) => document.getElementById(id);
    let allowDuplicate = false;
    let busy = false;
    el("placenta-ampoules").addEventListener("change", () => (el("placenta-ok").disabled = !el("placenta-ampoules").value));
    el("placenta-ok").addEventListener("click", () => {
      if (busy || !el("placenta-ampoules").value) return;
      busy = true;
      const input = {
        date: el("placenta-date").value,
        time: el("placenta-time").value,
        productName: el("placenta-name").value,
        ampoules: Number(el("placenta-ampoules").value),
        memo: el("placenta-memo").value,
        allowDuplicate,
      };
      const r = source ? this._edit(state, source, input) : this._add(state, input);
      if (r.ok) return;
      busy = false;
      const error = el("placenta-error");
      error.textContent = r.code === "DUPLICATE" ? `${r.message}別の投与なら、もう一度押すと記録します。` : r.message;
      error.hidden = false;
      // 同じ内容の確認は、内容を変えずにもう一度押したときだけ通す
      allowDuplicate = r.code === "DUPLICATE";
      if (allowDuplicate) el("placenta-ok").textContent = "それでも記録する";
    });
    ["placenta-date", "placenta-time", "placenta-name", "placenta-ampoules"].forEach((id) =>
      el(id).addEventListener("input", () => {
        allowDuplicate = false;
        el("placenta-ok").textContent = entry ? "この内容に直す" : "記録する";
      })
    );
  },

  _add(state, input) {
    const before = (state.placentaEntries || []).slice();
    const r = PlacentaLogic.add(state, input, this._now());
    if (!r.ok) return r;
    const e = r.entry;
    DoneLogic.issue(this.KIND, {
      before,
      after: state.placentaEntries.slice(),
      fingerprint: JSON.stringify(state.placentaEntries),
      meta: { text: `${this._md(e.date)} ${e.productName} ${e.ampoules}A` },
    });
    this._setMsg("");
    this._recordsMsg = `${this._md(e.date)} の記録を追加しました。`;
    this._lock();
    this._close(state);
    this._swallowTaps();
    return r;
  },

  // 確認画面が閉じた直後の二度押しが、下の画面のボタン（Protein のワンタップなど）に当たらないようにする
  _swallowTaps() {
    if (!document.createElement) return;
    const cover = document.createElement("div");
    cover.className = "tap-cover";
    document.body.appendChild(cover);
    setTimeout(() => cover.remove(), this.TAP_COVER_MS);
  },

  _edit(state, source, input) {
    const r = PlacentaLogic.edit(state, source, input, this._now());
    if (!r.ok) return r;
    this._recordsMsg = r.unchanged ? "変更はありません。" : `${this._md(r.entry.date)} の記録を更新しました。`;
    this._close(state);
    return r;
  },

  // 確認画面を閉じて、開いていた画面を描き直す
  _close(state) {
    UI.hideModal();
    const records = document.querySelector('[data-screen="records"]');
    if (records && !records.hidden) this.renderRecords(state);
    else UI.renderHome();
  },

  // ============ 記録タブ ============

  renderRecords(state) {
    const el = document.getElementById("placenta-root");
    if (!el) return;
    try {
      el.innerHTML = this._recordsHtml(state);
    } catch (e) {
      console.error("[BodyGarden] プラセンタの記録を表示できません", e);
      el.innerHTML = `<section class="card"><p class="cond-note">プラセンタの表示でエラーが起きました。設定画面からバックアップを書き出して確認してください。</p></section>`;
      return;
    }
    this._bindRecords(el, state);
  },

  // id は削除後に再利用されるので、画面のボタンは作成時刻も持ち、両方で照合する
  _ref(attr, e) {
    return `${attr}="${escapeHtml(e.id)}" data-created="${escapeHtml(e.createdAt || "")}"${Storage.readOnly ? " disabled" : ""}`;
  },
  _byRef(state, ref) {
    return PlacentaLogic.entries(state).find((x) => String(x.id) === ref.id && String(x.createdAt || "") === ref.created) || null;
  },

  _recordsHtml(state) {
    const months = new Map();
    PlacentaLogic.entries(state)
      .reverse()
      .forEach((e) => {
        const month = String(e.date).slice(0, 7);
        if (!months.has(month)) months.set(month, []);
        months.get(month).push(e);
      });
    const history = [...months]
      .map(([month, list]) => {
        const sum = this.monthSummary(state, month);
        const rows = list
          .map(
            (e) => `<li class="cond-row">
              <div class="cond-row-main"><span class="cond-row-time">${escapeHtml(this._md(e.date))}${e.time ? ` ${escapeHtml(e.time)}` : ""}</span><span>${escapeHtml(e.productName)} ${escapeHtml(e.ampoules)}A</span></div>
              ${e.memo ? `<p class="cond-row-memo">${escapeHtml(e.memo)}</p>` : ""}
              <div class="cond-row-actions"><button type="button" class="btn-text" ${this._ref("data-placenta-edit", e)}>直す</button><button type="button" class="btn-text" ${this._ref("data-placenta-del", e)}>取消</button></div>
            </li>`
          )
          .join("");
        return `<div class="cond-day"><p class="cond-day-head">${Number(month.slice(0, 4))}年${Number(month.slice(5))}月（${sum.count}回・計${sum.ampoules}A）</p><ul class="cond-list">${rows}</ul></div>`;
      })
      .join("");
    const now = this.monthSummary(state, this._today().slice(0, 7));
    const writable = !Storage.readOnly;
    return `
      <section class="card placenta-records" id="placenta-section">
        <p class="card-title">${UI.lineIcon("ampoule")}プラセンタ</p>
        <p class="cond-note">今月：${now.count}回・計${now.ampoules}A</p>
        ${this._recordsMsg ? `<p class="cond-msg" role="status">${escapeHtml(this._recordsMsg)}</p>` : ""}
        ${writable ? "" : `<p class="cond-note">いまは変更を保存できません（画面上部の案内を確認してください）。</p>`}
        <div class="cond-actions"><button type="button" class="btn-secondary" data-placenta-add${writable ? "" : " disabled"}>記録を追加</button></div>
        <details class="bowel-details" data-placenta-open${this._open ? " open" : ""}>
          <summary>これまでの記録を見る・直す</summary>
          ${months.size ? history : `<p class="cond-note">まだ記録がありません。</p>`}
        </details>
      </section>`;
  },

  _bindRecords(root, state) {
    const click = (sel, fn) => root.querySelectorAll(sel).forEach((b) => b.addEventListener("click", () => fn(b)));
    root.querySelectorAll("[data-placenta-open]").forEach((d) => d.addEventListener("toggle", () => (this._open = d.open)));
    click("[data-placenta-add]", () => this._openSheet(state, null));
    click("[data-placenta-edit]", (b) => {
      const e = this._byRef(state, { id: b.dataset.placentaEdit, created: b.dataset.created });
      if (e) this._openSheet(state, e);
      else this.renderRecords(state);
    });
    click("[data-placenta-del]", (b) => this._confirmDelete(state, { id: b.dataset.placentaDel, created: b.dataset.created }));
  },

  _confirmDelete(state, ref) {
    const e = this._byRef(state, ref);
    if (!e) return this.renderRecords(state);
    const source = RecordLogic.sourceOf(e); // 確認を開いた時点の記録だけを消す
    UI.showModal(`
      <p class="modal-title">このプラセンタの記録を取り消します</p>
      <p class="modal-body">${escapeHtml(e.date)}${e.time ? ` ${escapeHtml(e.time)}` : ""}「${escapeHtml(e.productName)} ${escapeHtml(e.ampoules)}A」の記録だけが消えます。</p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">やめる</button>
        <button class="btn-primary" id="placenta-del-ok">取り消す</button>
      </div>`);
    document.getElementById("placenta-del-ok").addEventListener("click", () => {
      UI.hideModal();
      const r = PlacentaLogic.remove(state, source);
      this._recordsMsg = r.ok ? `${this._md(r.entry.date)} の記録を取り消しました。` : r.message;
      this.renderRecords(state);
    });
  },
};
