// Body Garden — プラセンタ（HOME のカードと、記録タブの履歴）。
// 検証と保存は placenta-logic.js、取り消しは done-logic.js。ここは画面と操作の流れだけを担当する。
//
// - 注射（マンジャロ）の記録・在庫・用量は、読みも書きもしない。触れるのは state.placentaEntries だけ
// - 記録は2タップ（カードのボタン → 確認画面の「記録する」）。量と日時は本人が確認してから保存する
// - 量は前回の値を初期値にする。初回は空で、本人が選ぶまで記録できない
// - 表示する文字列はすべて escapeHtml を通す
// - 文章でまとめて入力（v36.5.1）の画面と取り消しの確認は ui-paste.js（PasteUI）。ここは入口・カードの差し替え・履歴の欄だけを持つ
//   履歴は2つに分ける：CSV の取り込み（importBatches の kind が無いもの。ここで取り消す）と、文章の分（PasteUI.historyHtml。取り消しは ImportLogic.commit）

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
    const today = this._today(); // 未来の日付は数えない（追加の集計とそろえる）
    const list = PlacentaLogic.entries(state).filter((e) => String(e.date).slice(0, 7) === month && String(e.date) <= today);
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
        <p class="cycle-home-sub">今月：記録${month.count}件・${month.ampoules}A</p>`;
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
      <label class="form-field"><span>メモ（任意）</span><textarea id="placenta-memo" rows="2" maxlength="${RecordLogic.MEMO_MAX}">
${escapeHtml(init.memo)}</textarea></label>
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

  // 文章でまとめて入力の画面を開いている間は、このカードを入力用のカードに差し替える（PasteUI が描く）
  _hasPaste() {
    return typeof PasteUI !== "undefined";
  },
  _hookPaste() {
    if (!this._hasPaste()) return;
    PasteUI.setHost(this.KIND, {
      rerender: () => this.renderRecords(UI.state),
      close: () => {
        this._recordsMsg = "";
        this.renderRecords(UI.state);
      },
    });
  },
  _openPaste(state) {
    if (Storage.readOnly || !this._hasPaste()) return;
    this._hookPaste();
    PasteUI.open(this.KIND);
    this.renderRecords(state);
    const el = document.getElementById("placenta-root");
    if (el && el.scrollIntoView) el.scrollIntoView({ block: "start" });
  },

  renderRecords(state) {
    const el = document.getElementById("placenta-root");
    if (!el) return;
    if (this._hasPaste()) {
      this._hookPaste();
      if (PasteUI.isActive(this.KIND)) {
        el.innerHTML = PasteUI.html(this.KIND, state);
        PasteUI.bind(this.KIND, el);
        return;
      }
    }
    try {
      el.innerHTML = this._recordsHtml(state);
    } catch (e) {
      console.error("[BodyGarden] プラセンタの記録を表示できません", e);
      el.innerHTML = `<section class="card"><p class="cond-note">プラセンタの表示でエラーが起きました。設定画面からバックアップを書き出して確認してください。</p></section>`;
      return;
    }
    this._bindRecords(el, state);
    if (this._hasPaste()) PasteUI.bind(this.KIND, el); // 履歴の「取り消す」と ⓘ
    const yearly = el.querySelector && el.querySelector('[data-yearly="placenta"]');
    if (yearly) YearlyUI.bind(yearly, PlacentaYearly.group, state, this._today());
  },

  // 一覧の行に添える周期Day・フェーズ（月経の記録から、表示のたびに計算する。保存しない）
  _cycleText(state, date) {
    if (typeof SkinLogic === "undefined") return "";
    const a = SkinLogic.auto(state, date, this._now());
    return a.day === null ? "" : `Day ${a.day}・${SKIN_PHASE_LABELS[a.phase] || SKIN_PHASE_LABELS.unknown}`;
  },

  _totalsHtml(state) {
    const t = PlacentaLogic.periodTotals(state, this._now());
    const table = (head, rows) => `<table class="yearly-table"><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
    const row = (label, x) => `<tr><th scope="row">${escapeHtml(label)}</th><td>${x.count}回</td><td>${x.ampoules}A</td></tr>`;
    const future = t.future ? `<p class="cond-note">未来の日付の記録 ${t.future}件は、数えていません。</p>` : "";
    const months = t.months.map((m) => {
      const label = `${Number(m.month.slice(0, 4))}年${Number(m.month.slice(5))}月`;
      return m.count ? row(label, m) : `<tr><th scope="row">${label}</th><td colspan="2" class="yearly-dim">記録0件</td></tr>`;
    });
    const total = t.rows[t.rows.length - 1];
    const skin = typeof SkinLogic !== "undefined" && SkinLogic.entries(state).some((e) => !SkinLogic.isFuture(e.date, this._now()));
    return `<div class="placenta-totals">${table(["期間", "回数", "本数"], t.rows.map((x) => row(x.label, x)))}${future}
        ${t.months.length ? `<details class="bowel-details" data-placenta-months${this._monthsOpen ? " open" : ""}><summary>月ごとの確認</summary>${table(["月", "回数", "本数"], months)}<p class="cond-note">月の合計 ${total.count}回（未来の日付を除く登録件数と同じ）。記録0件は、投与がなかったと確定するものではありません。</p></details>` : ""}
        ${skin ? `<button type="button" class="btn-text" data-placenta-care>肌とのつながりを見る</button>` : ""}
      </div>`;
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
        const sum = PlacentaLogic._sum(list); // 見出しは、下に並べる記録の数（未来日の記録も行に出る）
        const rows = list
          .map(
            (e) => `<li class="cond-row">
              <div class="cond-row-main"><span class="cond-row-time">${escapeHtml(this._md(e.date))}${e.time ? ` ${escapeHtml(e.time)}` : ""}</span><span>${escapeHtml(e.productName)} ${escapeHtml(e.ampoules)}A</span></div>
              ${this._cycleText(state, e.date) ? `<p class="cond-row-memo">${escapeHtml(this._cycleText(state, e.date))}</p>` : ""}
              ${e.memo ? `<p class="cond-row-memo">${escapeHtml(e.memo)}</p>` : ""}
              <div class="cond-row-actions"><button type="button" class="btn-text" ${this._ref("data-placenta-edit", e)}>直す</button><button type="button" class="btn-text" ${this._ref("data-placenta-del", e)}>取消</button></div>
            </li>`
          )
          .join("");
        return `<div class="cond-day"><p class="cond-day-head">${Number(month.slice(0, 4))}年${Number(month.slice(5))}月（${sum.count}回・計${sum.ampoules}A）</p><ul class="cond-list">${rows}</ul></div>`;
      })
      .join("");
    const writable = !Storage.readOnly;
    const batches = PlacentaLogic.importBatches(state)
      .filter((b) => !b.kind) // 文章の分は PasteUI の履歴に出す（二重に出さない）
      .map((b) => {
        const kept = b.count - b.removable;
        return `<div class="placenta-batch">
          <p class="cond-note">${escapeHtml(this._stamp(b.createdAt))} に取り込んだ記録：${b.count}件・${b.ampoules}A${kept ? `（直した${kept}件は、取り消しの対象外です）` : ""}</p>
          ${b.removable && writable ? `<button type="button" class="btn-text" data-placenta-unimport="${escapeHtml(b.createdAt)}" data-unimport-kind="csv">この取り込みを取り消す</button>` : ""}
        </div>`;
      })
      .join("");
    const pasted = this._hasPaste() ? PasteUI.historyHtml(this.KIND, state) : "";
    return `
      <section class="card placenta-records" id="placenta-section">
        <p class="card-title">${UI.lineIcon("ampoule")}プラセンタ</p>
        ${this._totalsHtml(state)}
        ${this._recordsMsg ? `<p class="cond-msg" role="status">${escapeHtml(this._recordsMsg)}</p>` : ""}
        ${writable ? "" : `<p class="cond-note">いまは変更を保存できません（画面上部の案内を確認してください）。</p>`}
        <div class="cond-actions"><button type="button" class="btn-secondary" data-placenta-add${writable ? "" : " disabled"}>記録を追加</button><button type="button" class="btn-text" data-placenta-import${writable ? "" : " disabled"}>過去の記録を取り込む</button>${this._hasPaste() ? `<button type="button" class="btn-secondary" data-placenta-paste${writable ? "" : " disabled"}>文章でまとめて入力${PasteUI.hasDraft(this.KIND) ? "（途中があります）" : ""}</button>` : ""}</div>
        ${typeof YearlyUI !== "undefined" ? YearlyUI.html(PlacentaYearly.group, state, this._today()) : ""}
        <details class="bowel-details" data-placenta-open${this._open ? " open" : ""}>
          <summary>これまでの記録を見る・直す</summary>
          ${months.size ? history : `<p class="cond-note">まだ記録がありません。</p>`}
        </details>
        ${batches}
        ${pasted}
      </section>`;
  },

  _bindRecords(root, state) {
    const click = (sel, fn) => root.querySelectorAll(sel).forEach((b) => b.addEventListener("click", () => fn(b)));
    root.querySelectorAll("[data-placenta-months]").forEach((d) => d.addEventListener("toggle", () => (this._monthsOpen = d.open)));
    click("[data-placenta-care]", () => SkinUI.open("graph", "care"));
    root.querySelectorAll("[data-placenta-open]").forEach((d) => d.addEventListener("toggle", () => (this._open = d.open)));
    click("[data-placenta-add]", () => this._openSheet(state, null));
    click("[data-placenta-import]", () => this._openImport(state));
    click("[data-placenta-paste]", () => this._openPaste(state));
    click("[data-placenta-unimport]", (b) => this._confirmUnimport(state, b.dataset.placentaUnimport, b.dataset.unimportKind));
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

  // ============ 過去の記録の取り込み（旧「素肌美チェック記録」の CSV） ============

  _stamp(iso) {
    const d = new Date(iso);
    const p = (n) => String(n).padStart(2, "0");
    return Number.isNaN(d.getTime()) ? String(iso) : `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  },

  _openImport(state) {
    if (Storage.readOnly) return;
    UI.showModal(`
      <p class="modal-title">過去の記録を取り込む</p>
      <p class="modal-body">旧「素肌美チェック記録」から書き出したCSVを選ぶか、中身を貼り付けてください。次の画面で確認するまで、何も保存しません。</p>
      <label class="form-field"><span>CSVファイル</span><input type="file" id="placenta-csv-file" accept=".csv,text/csv,text/plain" /></label>
      <label class="form-field"><span>または貼り付け</span><textarea id="placenta-csv-text" rows="4"></textarea></label>
      <p class="form-error" id="placenta-csv-error" role="alert" hidden></p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">キャンセル</button>
        <button class="btn-primary" id="placenta-csv-next">内容を確認</button>
      </div>`);
    const el = (id) => document.getElementById(id);
    const fail = (message) => {
      el("placenta-csv-error").textContent = message;
      el("placenta-csv-error").hidden = false;
    };
    el("placenta-csv-file").addEventListener("change", async () => {
      const file = el("placenta-csv-file").files && el("placenta-csv-file").files[0];
      if (!file) return;
      const next = el("placenta-csv-next");
      next.disabled = true;
      try {
        el("placenta-csv-text").value = await file.text();
        next.disabled = false;
      } catch (e) {
        next.disabled = false;
        fail("ファイルを読めませんでした。中身を貼り付けてください。");
      }
    });
    el("placenta-csv-next").addEventListener("click", () => {
      const parsed = PlacentaLogic.parseCsv(el("placenta-csv-text").value);
      if (!parsed.ok) return fail(parsed.message);
      this._previewImport(state, parsed.rows);
    });
  },

  _previewImport(state, rows) {
    const list = PlacentaLogic.classify(state, rows, this._now());
    const sum = PlacentaLogic.csvSummary(rows);
    const current = PlacentaLogic.totals(state);
    const of = (status) => list.filter((c) => c.status === status);
    const fresh = of("new");
    const same = of("sameDay");
    const invalid = of("invalid");
    const imported = of("imported");
    const ymd = (d) => (d ? d.replace(/-/g, "/") : "—");
    const existing = PlacentaLogic.entries(state);
    const names = [...new Set([PLACENTA_DEFAULT_PRODUCT_NAME, ...existing.map((e) => e.productName)])];
    const table = sum.months.map((m) => `<tr><td>${escapeHtml(m.month.replace("-", "/"))}</td><td>${m.count}</td><td>${m.ampoules}</td></tr>`).join("");
    const sameList = same
      .map((c, i) => {
        const had = existing.filter((e) => e.date === c.row.date).map((e) => `${e.productName} ${e.ampoules}A`).join("、");
        return `<label class="form-field-inline"><input type="checkbox" id="placenta-same-${i}" /><span>${escapeHtml(ymd(c.row.date))} ${escapeHtml(c.row.ampoules)}A を追加する（記録済み：${escapeHtml(had)}）</span></label>`;
      })
      .join("");
    const invalidList = invalid.map((c) => `<li>${c.row.line}件目 ${escapeHtml(c.row.date)}：${escapeHtml(c.problem)}</li>`).join("");
    UI.showModal(`
      <p class="modal-title">取り込む内容の確認</p>
      <p class="modal-body">CSV：${sum.count}件・${sum.ampoules}A（${escapeHtml(ymd(sum.from))}〜${escapeHtml(ymd(sum.to))}）</p>
      <table class="placenta-month"><tr><th>月</th><th>回数</th><th>合計A</th></tr>${table}<tr><th>合計</th><th>${sum.count}</th><th>${sum.ampoules}</th></tr></table>
      <p class="cond-note">新しく取り込める ${fresh.length}件／取り込み済み ${imported.length}件／同じ日の記録あり ${same.length}件／取り込めない ${invalid.length}件</p>
      <p class="cond-note">周期の情報：あり ${sum.cycleKnown}件・なし ${sum.count - sum.cycleKnown}件（参考として保存します。月経の記録は変えません）</p>
      ${same.length ? `<p class="cond-note">同じ日の記録がある分は、選んだものだけを追加します。</p>${sameList}` : ""}
      ${invalid.length ? `<p class="cond-note">取り込めない分（必要なら「記録を追加」で入力してください）</p><ul class="placenta-invalid">${invalidList}</ul>` : ""}
      <label class="form-field"><span>薬剤名（旧記録にはありません）</span><select id="placenta-import-name"><option value="" selected>選んでください</option>${names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("")}<option value="__other">その他（入力する）</option></select></label>
      <input type="text" id="placenta-import-other" class="placenta-other" maxlength="${PlacentaLogic.NAME_MAX}" placeholder="薬剤名を入力" aria-label="薬剤名を入力" hidden />
      <p class="cond-note">時刻は空のまま、日付はCSVのまま取り込みます。心配な場合は、先に「設定」で「バックアップを書き出す」をしてください。</p>
      <p class="cond-note">いまの記録：${current.count}件・${current.ampoules}A</p>
      <p class="form-error" id="placenta-import-error" role="alert" hidden></p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">やめる</button>
        <button class="btn-primary" id="placenta-import-ok" disabled></button>
      </div>`);

    const el = (id) => document.getElementById(id);
    const productName = () => (el("placenta-import-name").value === "__other" ? el("placenta-import-other").value : el("placenta-import-name").value).trim();
    const selected = () => [...fresh, ...same.filter((c, i) => el(`placenta-same-${i}`).checked)];
    const refresh = () => {
      const picked = selected();
      el("placenta-import-ok").textContent = `${picked.length}件・${picked.reduce((n, c) => n + c.row.ampoules, 0)}A を取り込む`;
      el("placenta-import-ok").disabled = !picked.length || !productName();
      el("placenta-import-other").hidden = el("placenta-import-name").value !== "__other";
    };
    el("placenta-import-name").addEventListener("change", refresh);
    el("placenta-import-other").addEventListener("input", refresh);
    same.forEach((c, i) => el(`placenta-same-${i}`).addEventListener("change", refresh));
    refresh();

    let busy = false;
    el("placenta-import-ok").addEventListener("click", () => {
      if (busy || el("placenta-import-ok").disabled) return;
      busy = true;
      const picked = selected();
      const r = PlacentaLogic.importCsvRows(state, rows, { productName: productName(), selected: picked.map((c) => ({ key: c.row.externalKey, status: c.status })) }, this._now());
      if (!r.ok) {
        busy = false;
        el("placenta-import-error").textContent = r.message;
        el("placenta-import-error").hidden = false;
        return;
      }
      this._recordsMsg = `過去の記録を${r.added}件取り込みました。`;
      this._close(state);
      this._showImportResult(r, sum, { imported: imported.length, sameDay: same.length + fresh.length - picked.length, invalid: invalid.length });
    });
  },

  // CSV全体との内訳も出す（CSVの件数 ＝ 追加 ＋ 外した件数）
  _showImportResult(r, sum, left) {
    UI.showModal(`
      <p class="modal-title">取り込みました</p>
      <p class="modal-body">取り込み前：${r.before.count}件・${r.before.ampoules}A<br />取り込み後：${r.after.count}件・${r.after.ampoules}A<br />追加：${r.added}件・${r.expected.ampoules}A</p>
      <p class="modal-body">CSV：${sum.count}件・${sum.ampoules}A<br />追加しなかった分：取り込み済み ${left.imported}件／同じ日で選ばなかった ${left.sameDay}件／取り込めない ${left.invalid}件</p>
      <p class="cond-note">${r.matched ? "記録の増えた件数と合計Aは、追加した分と一致しています。" : "件数か合計Aが一致しません。「この取り込みを取り消す」で戻してください。"}</p>
      <div class="modal-actions"><button class="btn-primary" data-modal-action="close-generic">閉じる</button></div>`);
  },

  // まとまりは createdAt だけでなく種別でも選ぶ（CSV と文章が同じ createdAt でも取り違えない）。ここで取り消せるのは CSV だけ
  _confirmUnimport(state, createdAt, kind = "csv") {
    if (kind !== "csv") return this.renderRecords(state);
    const batch = PlacentaLogic.importBatches(state).find((b) => b.createdAt === createdAt && !b.kind);
    if (!batch || !batch.removable) return this.renderRecords(state);
    UI.showModal(`
      <p class="modal-title">この取り込みを取り消します</p>
      <p class="modal-body">${escapeHtml(this._stamp(createdAt))} に取り込んだ記録のうち、直していない${batch.removable}件だけが消えます。</p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">やめる</button>
        <button class="btn-primary" id="placenta-unimport-ok">取り消す</button>
      </div>`);
    document.getElementById("placenta-unimport-ok").addEventListener("click", () => {
      UI.hideModal();
      const r = PlacentaLogic.removeImportBatch(state, createdAt, batch.removable);
      this._recordsMsg = r.ok ? `取り込んだ記録を${r.removed}件取り消しました。` : r.message;
      this.renderRecords(state);
    });
  },
};
