// Body Garden — お通じ（HOME の体調カード内と、記録タブ）と、「補給なし」の履歴。
// 判定と保存は bowel-logic.js・day-mark-logic.js。ここは画面と操作の流れだけを担当する。
//
// - 体調の「下痢」「便秘」とは独立（記録の読み書きをしない）
// - HOME のボタンは、押した時点の日付・時刻で記録する。表示した日と違う日に押されたら、記録せず描き直す
// - 連打で増えたり、付けた直後に取り消されたりしないよう、操作のあと短時間はボタンを止める
// - 下書き・開閉の状態はメモリ上だけ。表示する文字列はすべて escapeHtml を通す

const BowelUI = {
  LOCK_MS: 1200,
  HISTORY_STEP: 14,
  KIND_LABELS: { normal: "あり", hard: "硬便", diarrhea: "下痢" },

  _lockedUntil: 0,
  _lockTimer: null,
  _add: null,
  _edit: null,
  _open: { add: false, history: false, marks: false },
  _historyDates: 14,
  _msg: "",

  _now() {
    return new Date();
  },
  _today() {
    return RecordLogic.ymd(this._now());
  },
  _hm(d) {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  },
  _md(date) {
    const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(date || "");
    return m ? `${Number(m[1])}/${Number(m[2])}` : String(date);
  },
  _time(t) {
    return t ? String(t).replace(/^0/, "") : "";
  },
  _kind(kind) {
    return this.KIND_LABELS[kind] || String(kind);
  },

  _isLocked() {
    return this._now().getTime() < this._lockedUntil;
  },
  // 期限が来たら、画面を作り直さずに有効へ戻す
  _lock() {
    this._lockedUntil = this._now().getTime() + this.LOCK_MS;
    if (this._lockTimer !== null) clearTimeout(this._lockTimer);
    this._lockTimer = setTimeout(() => {
      this._lockedUntil = 0;
      this._lockTimer = null;
      if (!Storage.readOnly) document.querySelectorAll("[data-bowel-lock]").forEach((b) => (b.disabled = false));
    }, this.LOCK_MS);
  },

  _refreshHome() {
    if (typeof ConditionUI !== "undefined") ConditionUI._refreshHomeCard(); // 体調の下書きは保ったまま描き直す
    else UI.renderHome();
  },
  _toast(message, onUndo) {
    ProteinHomeUI.showToast(message, onUndo);
  },

  // ============ HOME：体調カード内の「お通じ」 ============

  _stateLabel(state, today) {
    const status = BowelLogic.status(state, today);
    if (status === "present") return `あり ${BowelLogic.entriesForDate(state, today).length}回`;
    return status === "none" ? "なし" : "未入力";
  },
  _sinceText(state) {
    const last = BowelLogic.sinceLast(state, this._now());
    if (!last) return "記録はまだありません";
    if (last.days === 0) return "前回：今日";
    return `前回：${last.days === 1 ? "昨日" : `${last.days}日前`}（${this._md(last.date)}）`;
  },

  homeBlockHtml(state) {
    try {
      return this._homeHtml(state);
    } catch (e) {
      console.error("[BodyGarden] お通じを表示できません", e);
      return `<div class="bowel-home"><p class="cond-note">お通じの表示でエラーが起きました。設定画面からバックアップを書き出して確認してください。</p></div>`;
    }
  },

  _homeHtml(state) {
    const today = this._today();
    const entries = BowelLogic.entriesForDate(state, today);
    const none = !entries.length && !!DayMarkLogic.find(state, today, "noBowel");
    const off = Storage.readOnly || this._isLocked() ? " disabled" : "";
    const attrs = `data-date="${today}" data-bowel-lock${off}`;
    let sub = this._sinceText(state);
    if (entries.length) {
      const shown = entries.slice(-2).map((e) => `${this._time(e.time)} ${this._kind(e.kind)}`.trim());
      sub = (entries.length > 2 ? `ほか${entries.length - 2}件／` : "") + shown.join("／");
    }
    const mark = entries.length ? "" : `<button type="button" class="home-text-link" data-bowel-act="${none ? "withdraw" : "declare"}" ${attrs}${none ? ' aria-label="「排便なし」を取り消す"' : ""}>${none ? "取り消す" : "今日はなし"}</button>`;
    return `
      <div class="bowel-home">
        <p class="bowel-head"><span>お通じ</span><span class="bowel-state">${escapeHtml(this._stateLabel(state, today))}</span></p>
        <p class="bowel-sub">${escapeHtml(sub)}</p>
        <div class="bowel-kinds" role="group" aria-label="お通じを記録">
          ${BOWEL_KINDS.map((k) => `<button type="button" class="bowel-kind" data-bowel-kind="${k}" ${attrs}>${this._kind(k)}</button>`).join("")}
        </div>
        <div class="bowel-links">
          ${mark}
          <button type="button" class="home-text-link" data-bowel-act="more" aria-label="お通じを詳しく">詳しく <span aria-hidden="true">›</span></button>
        </div>
      </div>`;
  },

  bindHome(root, state) {
    root.querySelectorAll("[data-bowel-kind]").forEach((b) => b.addEventListener("click", () => this._quickAdd(state, b.dataset.bowelKind, b.dataset.date)));
    root.querySelectorAll("[data-bowel-act]").forEach((b) =>
      b.addEventListener("click", () => {
        const act = b.dataset.bowelAct;
        if (act === "declare") this._declare(state, b.dataset.date);
        else if (act === "withdraw") this._withdrawToday(state, b.dataset.date);
        else if (act === "more") this._openFromHome();
      })
    );
  },

  // 画面に出していた日と、押した日が違うときは何も保存しない
  _staleDay(date) {
    if (date === this._today()) return false;
    this._toast("日付が変わりました。何も保存していません。もう一度押してください。");
    UI.renderHome();
    return true;
  },

  _quickAdd(state, kind, date) {
    if (this._isLocked() || this._staleDay(date)) return;
    const now = this._now();
    const r = BowelLogic.add(state, { date: RecordLogic.ymd(now), time: this._hm(now), kind }, now);
    if (!r.ok) {
      this._toast(r.message);
      return this._refreshHome();
    }
    this._lock();
    this._refreshHome();
    const source = RecordLogic.sourceOf(r.entry);
    this._toast(`✓ お通じ「${this._kind(kind)}」を記録しました`, () => this._undoAdd(state, source));
  },

  // 直前に記録した1件だけを消す。あとから直した・消えた記録には触れない
  _undoAdd(state, source) {
    ProteinHomeUI._hideToast();
    const r = BowelLogic.remove(state, source);
    if (!r.ok) this._toast(r.message);
    const records = document.querySelector('[data-screen="records"]');
    if (records && !records.hidden) UI.renderScreen("records");
    else this._refreshHome();
  },

  _declare(state, date) {
    if (this._isLocked() || this._staleDay(date)) return;
    const r = DayMarkLogic.declare(state, "noBowel", this._now());
    if (r.ok) this._lock();
    else this._toast(r.message);
    this._refreshHome();
  },

  _withdrawToday(state, date) {
    if (this._isLocked() || this._staleDay(date)) return;
    const mark = DayMarkLogic.find(state, date, "noBowel");
    if (mark) {
      const r = DayMarkLogic.withdraw(state, mark);
      if (r.ok) this._lock();
      else this._toast(r.message);
    }
    this._refreshHome();
  },

  _openFromHome() {
    this._open.history = true;
    this._msg = "";
    UI.switchScreen("records");
    setTimeout(() => {
      const el = document.getElementById("bowel-section");
      if (el && el.scrollIntoView) el.scrollIntoView({ block: "start" });
    }, 0);
  },

  // ============ 記録タブ ============

  _newDraft() {
    const now = this._now();
    return { date: RecordLogic.ymd(now), dateAuto: true, time: this._hm(now), timeAuto: true, kind: null, residual: null, memo: "" };
  },
  // 本人が触っていない日付・時刻は、描くとき・保存するときの now に合わせる
  _refreshAuto(d) {
    const now = this._now();
    if (d.dateAuto) d.date = RecordLogic.ymd(now);
    if (d.timeAuto) d.time = d.date === RecordLogic.ymd(now) ? this._hm(now) : "";
  },

  renderRecords(state) {
    const el = document.getElementById("bowel-root");
    if (!el) return;
    try {
      el.innerHTML = this._recordsHtml(state);
    } catch (e) {
      console.error("[BodyGarden] お通じの記録を表示できません", e);
      el.innerHTML = `<section class="card"><p class="cond-note">お通じの表示でエラーが起きました。設定画面からバックアップを書き出して確認してください。</p></section>`;
      return;
    }
    this._bindRecords(el, state);
    this.renderMarks(state);
  },

  _choice(attr, value, label, selected) {
    return `<button type="button" class="bowel-choice${selected ? " is-selected" : ""}" ${attr}="${value}" aria-pressed="${selected}">${label}</button>`;
  },

  _formHtml(d, prefix, today) {
    const residual = [
      ["", "未入力", d.residual === null],
      ["no", "なし", d.residual === false],
      ["yes", "あり", d.residual === true],
    ];
    return `
      <div class="bowel-form" data-bowel-form="${prefix}">
        <div class="bowel-choices" role="group" aria-label="種類">${BOWEL_KINDS.map((k) => this._choice("data-bowel-fkind", k, this._kind(k), d.kind === k)).join("")}</div>
        <p class="cond-sub">残便感</p>
        <div class="bowel-choices" role="group" aria-label="残便感">${residual.map(([v, label, on]) => this._choice("data-bowel-fres", v, label, on)).join("")}</div>
        <div class="form-grid">
          <label class="form-field"><span>日付</span><input type="date" data-bowel-field="date" value="${escapeHtml(d.date)}" max="${today}" /></label>
          <label class="form-field"><span>時刻（任意）</span><input type="time" data-bowel-field="time" value="${escapeHtml(d.time || "")}" /></label>
        </div>
        <label class="form-field"><span>メモ（任意）</span><input type="text" data-bowel-field="memo" maxlength="${RecordLogic.MEMO_MAX}" value="${escapeHtml(d.memo)}" placeholder="メモを入力..." /></label>
      </div>`;
  },

  // 記録と、有効な「排便なし」を日付の新しい順にまとめる
  _days(state) {
    const days = new Map();
    const day = (date) => days.get(date) || days.set(date, { date, entries: [], mark: null }).get(date);
    RecordLogic.list(state, "bowelEntries").sort((a, b) => RecordLogic.compare(a, b)).forEach((e) => day(e.date).entries.push(e));
    RecordLogic.list(state, "dayMarks")
      .filter((m) => m.type === "noBowel" && DayMarkLogic.isEffective(state, m))
      .forEach((m) => (day(m.date).mark = m));
    return [...days.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  },

  // id は削除後に再利用されるので、画面のボタンは作成時刻も持ち、両方で照合する
  _ref(attr, item) {
    return `${attr}="${escapeHtml(item.id)}" data-created="${escapeHtml(item.createdAt || "")}"${Storage.readOnly ? " disabled" : ""}`;
  },
  _byRef(state, key, ref) {
    return RecordLogic.list(state, key).find((x) => String(x.id) === ref.id && String(x.createdAt || "") === ref.created) || null;
  },

  _rowHtml(e, today) {
    const editing = this._edit && this._edit.source.id === e.id && this._edit.source.createdAt === e.createdAt;
    const residual = e.residual === true ? "・残便感あり" : e.residual === false ? "・残便感なし" : "";
    return `<li class="cond-row">
      <div class="cond-row-main"><span class="cond-row-time">${e.time ? escapeHtml(this._time(e.time)) : "—"}</span><span>${escapeHtml(this._kind(e.kind) + residual)}</span></div>
      ${e.memo ? `<p class="cond-row-memo">${escapeHtml(e.memo)}</p>` : ""}
      ${
        editing
          ? `${this._formHtml(this._edit, "edit", today)}
             <div class="cond-actions"><button type="button" class="btn-primary" data-bowel-save="edit">更新する</button><button type="button" class="btn-text" data-bowel-cancel>やめる</button></div>`
          : `<div class="cond-row-actions"><button type="button" class="btn-text" ${this._ref("data-bowel-edit", e)}>直す</button><button type="button" class="btn-text" ${this._ref("data-bowel-del", e)}>削除</button></div>`
      }
    </li>`;
  },

  _recordsHtml(state) {
    const today = this._today();
    if (this._edit && !RecordLogic.find(state, "bowelEntries", this._edit.source).ok) {
      this._edit = null;
      this._msg = "直していた記録が変わったため、編集を終了しました。";
    }
    if (!this._add) this._add = this._newDraft();
    this._refreshAuto(this._add);
    const days = this._days(state);
    const rows = days
      .slice(0, this._historyDates)
      .map((g) => {
        const items = g.entries.map((e) => this._rowHtml(e, today)).join("");
        const none = g.mark ? `<li class="cond-row"><div class="cond-row-main"><span>排便なし</span><button type="button" class="btn-text" ${this._ref("data-mark-del", g.mark)} aria-label="${escapeHtml(this._md(g.date))}の「排便なし」を取り消す">取り消す</button></div></li>` : "";
        return `<div class="cond-day"><p class="cond-day-head">${escapeHtml(g.date)}</p><ul class="cond-list">${items}${none}</ul></div>`;
      })
      .join("");
    const writable = !Storage.readOnly;
    return `
      <section class="card bowel-card" id="bowel-section">
        <p class="card-title">${UI.lineIcon("condition")}お通じ</p>
        <p class="cond-note">今日：${escapeHtml(this._stateLabel(state, today))}　${escapeHtml(this._sinceText(state))}</p>
        ${this._msg ? `<p class="cond-msg" role="status">${escapeHtml(this._msg)}</p>` : ""}
        ${writable ? "" : `<p class="cond-note">いまは変更を保存できません（画面上部の案内を確認してください）。</p>`}
        <details class="bowel-details" data-bowel-open="add"${this._open.add ? " open" : ""}>
          <summary>時刻やメモを付けて記録する</summary>
          ${this._formHtml(this._add, "add", today)}
          <div class="cond-actions"><button type="button" class="btn-primary" data-bowel-save="add"${writable ? "" : " disabled"}>記録する</button></div>
        </details>
        <details class="bowel-details" data-bowel-open="history"${this._open.history ? " open" : ""}>
          <summary>これまでの記録を見る・直す</summary>
          ${days.length ? rows : `<p class="cond-note">まだ記録がありません。</p>`}
          ${days.length > this._historyDates ? `<div class="cond-actions"><button type="button" class="btn-secondary" data-bowel-more>もっと見る</button></div>` : ""}
        </details>
      </section>`;
  },

  _bindRecords(root, state) {
    const all = (sel, fn) => root.querySelectorAll(sel).forEach(fn);
    const click = (sel, fn) => all(sel, (b) => b.addEventListener("click", () => fn(b)));
    all("[data-bowel-open]", (d) => d.addEventListener("toggle", () => (this._open[d.dataset.bowelOpen] = d.open)));
    all("[data-bowel-form]", (form) => {
      const which = form.dataset.bowelForm;
      const draft = () => (which === "edit" ? this._edit : this._add);
      const choose = (sel, fn) =>
        form.querySelectorAll(sel).forEach((b) =>
          b.addEventListener("click", () => {
            fn(draft(), b);
            this.renderRecords(state);
          })
        );
      choose("[data-bowel-fkind]", (d, b) => (d.kind = b.dataset.bowelFkind));
      choose("[data-bowel-fres]", (d, b) => (d.residual = b.dataset.bowelFres === "" ? null : b.dataset.bowelFres === "yes"));
      form.querySelectorAll("[data-bowel-field]").forEach((input) =>
        input.addEventListener("input", () => {
          const d = draft();
          const key = input.dataset.bowelField;
          d[key] = input.value;
          if (key === "date") d.dateAuto = false;
          if (key === "time") d.timeAuto = false;
        })
      );
    });
    click("[data-bowel-save]", (b) => this._save(state, b.dataset.bowelSave));
    click("[data-bowel-cancel]", () => {
      this._edit = null;
      this._msg = "";
      this.renderRecords(state);
    });
    click("[data-bowel-edit]", (b) => this._startEdit(state, { id: b.dataset.bowelEdit, created: b.dataset.created }));
    click("[data-bowel-del]", (b) => this._confirmDelete(state, { id: b.dataset.bowelDel, created: b.dataset.created }));
    click("[data-mark-del]", (b) => this._confirmWithdraw(state, { id: b.dataset.markDel, created: b.dataset.created }));
    click("[data-bowel-more]", () => {
      this._historyDates += this.HISTORY_STEP;
      this.renderRecords(state);
    });
  },

  _save(state, which) {
    const d = which === "edit" ? this._edit : this._add;
    if (!d) return;
    if (which === "add") this._refreshAuto(d);
    const fields = { date: d.date, time: d.time, kind: d.kind, residual: d.residual, memo: d.memo };
    const r = which === "edit" ? BowelLogic.edit(state, d.source, fields, this._now()) : BowelLogic.add(state, fields, this._now());
    if (!r.ok) {
      this._msg = r.message;
      if (r.code === "NOT_FOUND" || r.code === "STALE_SOURCE") this._edit = null;
      return this.renderRecords(state);
    }
    this._msg = `${this._md(r.entry.date)} の記録を${which === "edit" ? "更新" : "追加"}しました。`;
    if (which === "edit") this._edit = null;
    else {
      this._add = null;
      this._open.add = false;
    }
    this.renderRecords(state);
  },

  _startEdit(state, ref) {
    const e = this._byRef(state, "bowelEntries", ref);
    if (!e) return this.renderRecords(state);
    this._edit = { source: RecordLogic.sourceOf(e), date: e.date, dateAuto: false, time: e.time || "", timeAuto: false, kind: e.kind, residual: typeof e.residual === "boolean" ? e.residual : null, memo: e.memo || "" };
    this._msg = "";
    this.renderRecords(state);
  },

  _confirmDelete(state, ref) {
    const e = this._byRef(state, "bowelEntries", ref);
    if (!e) return this.renderRecords(state);
    const source = RecordLogic.sourceOf(e); // 確認を開いた時点の記録だけを消す
    UI.showModal(`
      <p class="modal-title">このお通じの記録を削除します</p>
      <p class="modal-body">${escapeHtml(e.date)}${e.time ? ` ${escapeHtml(this._time(e.time))}` : ""}「${escapeHtml(this._kind(e.kind))}」の記録だけが消えます。</p>
      <div class="modal-actions">
        <button class="btn-secondary" id="bowel-del-cancel">キャンセル</button>
        <button class="btn-primary" id="bowel-del-ok">削除する</button>
      </div>`);
    document.getElementById("bowel-del-cancel").addEventListener("click", () => UI.hideModal());
    document.getElementById("bowel-del-ok").addEventListener("click", () => {
      UI.hideModal();
      const r = BowelLogic.remove(state, source);
      this._msg = r.ok ? `${this._md(r.entry.date)} の記録を削除しました。` : r.message;
      this.renderRecords(state);
    });
  },

  // 過去の日の「なし」は付け直せないので、確認してから取り消す
  _confirmWithdraw(state, ref) {
    const mark = this._byRef(state, "dayMarks", ref);
    if (!mark) return this.renderRecords(state);
    const label = mark.type === "noBowel" ? "排便なし" : "補給なし";
    UI.showModal(`
      <p class="modal-title">「${label}」を取り消します</p>
      <p class="modal-body">${escapeHtml(mark.date)} の「${label}」を取り消します。${mark.date === this._today() ? "" : "過去の日は、あとから付け直せません。"}</p>
      <div class="modal-actions">
        <button class="btn-secondary" id="mark-del-cancel">キャンセル</button>
        <button class="btn-primary" id="mark-del-ok">取り消す</button>
      </div>`);
    document.getElementById("mark-del-cancel").addEventListener("click", () => UI.hideModal());
    document.getElementById("mark-del-ok").addEventListener("click", () => {
      UI.hideModal();
      this._withdrawMark(state, mark);
    });
  },

  _withdrawMark(state, mark) {
    const r = DayMarkLogic.withdraw(state, mark);
    const msg = r.ok ? `${this._md(mark.date)} の「なし」を取り消しました。` : r.message;
    if (mark.type === "noBowel") this._msg = msg;
    else this._toast(msg);
    this.renderRecords(state);
  },

  // 「補給なし」の履歴（過去の日も取り消せるように）。1件も無ければ何も出さない
  renderMarks(state) {
    const el = document.getElementById("supplement-mark-root");
    if (!el) return;
    const marks = RecordLogic.list(state, "dayMarks")
      .filter((m) => m.type === "noProteinSupplement" && DayMarkLogic.isEffective(state, m))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    if (!marks.length) {
      el.innerHTML = "";
      return;
    }
    el.innerHTML = `
      <section class="card bowel-card">
        <details class="bowel-details" data-bowel-open="marks"${this._open.marks ? " open" : ""}>
          <summary>「補給なし」の記録（${marks.length}件）</summary>
          <ul class="cond-list">${marks.map((m) => `<li class="cond-row"><div class="cond-row-main"><span>${escapeHtml(m.date)}</span><button type="button" class="btn-text" ${this._ref("data-mark-del", m)} aria-label="${escapeHtml(this._md(m.date))}の「補給なし」を取り消す">取り消す</button></div></li>`).join("")}</ul>
        </details>
      </section>`;
    el.querySelectorAll("[data-bowel-open]").forEach((d) => d.addEventListener("toggle", () => (this._open[d.dataset.bowelOpen] = d.open)));
    el.querySelectorAll("[data-mark-del]").forEach((b) => b.addEventListener("click", () => this._confirmWithdraw(state, { id: b.dataset.markDel, created: b.dataset.created })));
  },
};
