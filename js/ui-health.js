// Body Garden — 健診の画面（v36.9.3）。保存は health-store.js。本体の記録は読み書きしない。
// アプリは判定や助言を作らない。原本の表記をそのまま出す。表示する文字列はすべて escapeHtml を通す

const HealthUI = {
  _view: "list", // list | exam | examForm | resultForm | items | backup | import | trend | plan | planForm | bulk
  _examId: null,
  _resultId: null,
  _msg: "",
  _file: null, // 復元の確認中のデータ
  _fileOld: false, // そのファイルが予定管理より前の形式か
  _followupId: null,
  _prefill: null,
  _imp: null, // 取り込みの入力と確認中の内容

  NOTICE: "健診の記録は、この端末の中とバックアップファイルに、暗号化せずに保存されます。",

  // 健診専用アプリの URL。空にすると案内も移行の操作も出ない。クエリは付けない
  NEW_APP_URL: "https://enshin-note-7k2q.github.io/",

  movedHtml() {
    const moved = HealthStore.movedAt();
    if (!moved && !this.NEW_APP_URL) return "";
    return `<section class="card"><p class="care-slot">新しい健診アプリへの移行</p>
      ${moved
        ? `<p class="cond-note">移行済みにしています。この画面からは入力できません。閲覧・書き出し・復元はできます。</p>
          <div class="cond-actions"><button type="button" class="btn-secondary" data-h="unmarkMoved">旧アプリに戻す</button></div>`
        : `<p class="cond-note">新しいアプリで復元して「ファイルの内容と一致」と出てから、移行済みにしてください。記録は消えません。</p>
          <label class="care-check"><input type="checkbox" id="h-moved-ok"> 新しいアプリで一致を確認しました</label>
          <div class="cond-actions"><button type="button" class="btn-secondary" data-h="markMoved">移行済みにする</button></div>`}</section>`;
  },

  open() {
    HealthStore.load();
    this._view = "list";
    this._msg = "";
    this._file = null;
    this._imp = null;
    HealthTrendUI.reset();
    UI.switchScreen("health");
    if (typeof window !== "undefined" && window.scrollTo) window.scrollTo(0, 0);
  },

  // ほかのタブが書き換えたら、この画面からは保存しない
  watchStorage() {
    window.addEventListener("storage", (e) => {
      if (e.key === null || e.key === HealthStore.KEY) {
        HealthStore.stale = true;
        const el = document.getElementById("health-stale");
        if (el) el.hidden = false;
      }
    });
  },

  hasDraft() {
    return !!(this._file || (this._imp && this._imp.text));
  },

  renderScreen() {
    const el = document.getElementById("health-screen-root");
    if (!el) return;
    HealthTrendUI.destroy();
    el.innerHTML = this.html();
    this._bind(el);
    if (this._view === "trend" && HealthStore.status === "ok") HealthTrendUI.draw(HealthStore.data);
  },

  _go(view, extra) {
    Object.assign(this, { _view: view, _msg: "" }, extra || {});
    this.renderScreen();
    if (typeof window !== "undefined" && window.scrollTo) window.scrollTo(0, 0);
  },

  html() {
    const status = HealthStore.status;
    const head = `<button type="button" class="btn-text skin-back" data-h="home">‹ HOMEにもどる</button>
      <p class="card-title">健診・検査</p>
      <div id="health-stale" class="card" ${HealthStore.stale ? "" : "hidden"}>
        <p class="cond-note">ほかの画面で健診データが変わりました。上書きを防ぐため、この画面からは保存しません。</p>
        <button type="button" class="btn-secondary" data-h="reload">読み込み直す</button>
      </div>
      ${HealthStore.movedAt() ? `<p class="form-error">移行済みです。この画面で入力しても保存されません。入力は新しい健診アプリでしてください。</p>` : ""}
      ${this._msg ? `<p class="care-msg" role="status">${escapeHtml(this._msg)}</p>` : ""}`;
    if (status === "empty") return head + this.startHtml();
    if (status !== "ok") return head + this.brokenHtml(status);
    const tab = (v, label) => `<button type="button" class="cond-tab${this._view === v ? " is-active" : ""}" data-h="tab" data-v="${v}">${label}</button>`;
    const body = { list: () => this.listHtml(), exam: () => this.examHtml(), examForm: () => this.examFormHtml(), resultForm: () => this.resultFormHtml(), items: () => this.itemsHtml(), backup: () => this.backupHtml(), import: () => this.importHtml(), bulk: () => this.bulkHtml(), trend: () => HealthTrendUI.html(HealthStore.data), plan: () => HealthPlanUI.html(HealthStore.data), planForm: () => HealthPlanUI.formHtml(HealthStore.data, this._followupId, this._prefill) }[this._view]();
    return `${head}<p class="cond-note">${escapeHtml(HealthStore.data.profile.label)} の記録。体重などの記録とは別で、本体のバックアップと Google Sheets には含まれません。</p>
      <div class="cond-tabs" role="group" aria-label="健診の画面">${tab("list", "一覧")}${tab("trend", "経年")}${tab("plan", "予定")}${tab("items", "項目")}${tab("backup", "バックアップ")}</div>${body}`;
  },

  startHtml() {
    return `<section class="card">
        <p class="cond-note">${this.NOTICE}端末の画面ロックを使ってください。</p>
        <label class="care-field">呼び名（だれの記録かを区別するための名前）<input type="text" id="h-label" maxlength="40"></label>
        <div class="cond-actions"><button type="button" class="btn-primary" data-h="start">健診の記録を始める</button></div>
      </section>${this.copiesHtml()}${this.restoreHtml()}`;
  },

  // 端末内の控え（形式を上げる前・復元前）。壊れている画面や空の画面からも使えるようにする
  copiesHtml() {
    let keys;
    try {
      keys = [...HealthStore.v1CopyKeys(), ...(localStorage.getItem(HealthStore.PRE_KEY) === null ? [] : [HealthStore.PRE_KEY])];
    } catch (_) {
      return "";
    }
    if (!keys.length) return "";
    const rows = keys.map((k) => `<li class="care-row health-result"><div><b>${k === HealthStore.PRE_KEY ? "復元前の控え" : "形式を上げる前の控え"}</b></div>
        <div class="cond-actions"><button type="button" class="btn-text" data-h="useCopy" data-id="${escapeHtml(k)}">確認して復元</button>
          <button type="button" class="btn-text" data-h="exportCopy" data-id="${escapeHtml(k)}">書き出す</button></div></li>`);
    return `<section class="card"><p class="care-slot">この端末の控え</p><ul class="care-list">${rows.join("")}</ul></section>`;
  },

  _exportCopy(key) {
    try {
      const raw = localStorage.getItem(key) || "";
      const now = new Date();
      let text = raw;
      try {
        text = HealthBackup.serialize(JSON.parse(raw), now); // 控えの版のまま書き出す
      } catch (_) {
        // 読めない控えは、原文のまま
      }
      this._download(text, `copy-${HealthBackup.fileName(now)}`);
    } catch (_) {
      this._showMessage("書き出せませんでした。");
    }
  },

  brokenHtml(status) {
    const text = { corrupt: "保存されている健診データを読み取れません。自動では作り直しません。", unreadable: "ブラウザの保存領域を読めません。何も書き込みません。", newer: "健診データは、より新しい版で作られています。アプリを更新してください。" }[status];
    return `<section class="card"><p class="cond-note">${text}</p>
        ${status !== "unreadable" ? `<div class="cond-actions"><button type="button" class="btn-secondary" data-h="raw">保存データをそのまま書き出す</button></div>` : ""}
      </section>${status === "corrupt" ? this.copiesHtml() + this.restoreHtml() : ""}`;
  },

  listHtml() {
    const d = HealthStore.data;
    const rows = HealthLogic.examsSorted(d).map((e) => {
      const rs = HealthLogic.resultsOf(d, e.examId).filter((r) => !r.voidedAt);
      const conflicts = HealthLogic.conflictIds(d, e.examId);
      const states = rs.map((r) => HealthLogic.reviewState(d, r, conflicts));
      const n = (s) => states.filter((x) => x === s).length;
      const open = rs.filter((r) => !HealthLogic.isConfirmed(r)).length;
      return `<li class="care-row"><div><b>${escapeHtml(e.date)}　${escapeHtml(e.type)}</b>
          <span class="cond-note">${escapeHtml([e.facility, e.status, `結果${rs.length}件`, open ? `未確認${open}件` : "", n("ai") ? `うちAI照合${n("ai")}件` : "", n("check") ? `要確認${n("check")}件` : "", e.voidedAt ? "取消済み" : ""].filter(Boolean).join("・"))}</span></div>
          <button type="button" class="btn-text" data-h="exam" data-id="${escapeHtml(e.examId)}">開く</button></li>`;
    });
    return `<section class="card">
        <div class="cond-actions"><button type="button" class="btn-primary" data-h="newExam">健診を追加</button>
          <button type="button" class="btn-secondary" data-h="import">貼り付け・CSVで取り込む</button></div>
        ${rows.length ? `<ul class="care-list">${rows.join("")}</ul>` : `<p class="cond-note">まだ記録はありません。</p>`}
      </section>`;
  },

  examHtml() {
    const d = HealthStore.data;
    const e = d.exams.find((x) => x.examId === this._examId);
    if (!e) return this.listHtml();
    const id = escapeHtml(e.examId);
    const conflicts = HealthLogic.conflictIds(d, e.examId);
    const rows = HealthLogic.resultsOf(d, e.examId).map((r) => {
      const value = r.state === "測定" ? `${r.rawValue} ${r.rawUnit}`.trim() : r.state;
      const ref = r.rawRefText || [r.refLow, r.refHigh].some((v) => v !== null) ? `基準 ${r.rawRefText || `${r.refLow ?? ""}〜${r.refHigh ?? ""}`}` : "";
      const state = HealthLogic.reviewState(d, r, conflicts);
      const mark = r.voidedAt ? "取消済み" : HealthLogic.isConfirmed(r) ? "確認済" : { check: "要確認", ai: HealthTrendUI.AI_LABEL }[state] || "未確認";
      const memo = !r.voidedAt && !HealthLogic.isConfirmed(r) && r.verification ? this._verifyText(r.verification) : "";
      const rid = escapeHtml(r.resultId);
      return `<li class="care-row health-result"><div><b>${escapeHtml(r.rawName)}　${escapeHtml(value)}</b>
          <span class="cond-note">${escapeHtml([ref, r.rawJudgement ? `判定 ${r.rawJudgement}` : "", mark].filter(Boolean).join("・"))}</span>
          ${memo ? `<span class="cond-note health-pre">${escapeHtml(memo)}</span>` : ""}</div>
          <div class="cond-actions">${r.voidedAt
            ? `<button type="button" class="btn-text" data-h="unvoidResult" data-id="${rid}">取消を解除</button>`
            : `<button type="button" class="btn-text" data-h="editResult" data-id="${rid}">訂正</button>
               <button type="button" class="btn-text" data-h="${HealthLogic.isConfirmed(r) ? "unconfirm" : "confirm"}" data-id="${rid}">${HealthLogic.isConfirmed(r) ? "確認を外す" : "原本と照合した"}</button>
               <button type="button" class="btn-text" data-h="voidResult" data-id="${rid}">取消</button>`}</div></li>`;
    });
    const past = d.history.length;
    return `<section class="card">
        <p class="care-slot">${escapeHtml(e.date)}　${escapeHtml(e.type)}${e.voidedAt ? "（取消済み）" : ""}</p>
        <p class="cond-note">${escapeHtml([e.facility, e.status, e.originalRef ? `原本: ${e.originalRef}` : ""].filter(Boolean).join("・"))}</p>
        ${e.note ? `<p class="cond-note">${escapeHtml(e.note)}</p>` : ""}
        <div class="cond-actions">
          <button type="button" class="btn-secondary" data-h="editExam" data-id="${id}">健診を訂正</button>
          <button type="button" class="btn-text" data-h="${e.voidedAt ? "unvoidExam" : "voidExam"}" data-id="${id}">${e.voidedAt ? "取消を解除" : "健診を取消"}</button>
        </div>
      </section>
      <section class="card">
        <div class="cond-actions"><button type="button" class="btn-primary" data-h="newResult">結果を追加</button>
          ${e.voidedAt ? "" : `<button type="button" class="btn-secondary" data-h="import" data-id="${id}">貼り付け・CSVで取り込む</button>`}</div>
        ${(() => {
          const n = HealthLogic.bulkTargets(d, e.examId).eligible.length;
          return n ? `<div class="cond-actions"><button type="button" class="btn-primary" data-h="bulk" data-id="${id}">まとめて確定（対象${n}件）</button></div>` : "";
        })()}
        ${HealthImport.importsOf(d, e.examId).map((m, i) => `<div class="cond-actions"><button type="button" class="btn-text" data-h="voidImport" data-id="${escapeHtml(m.importId)}">${i === 0 ? "直近" : "以前"}の取り込みで追加した${m.resultIds.length}件を取消</button></div>`).join("")}
        ${HealthImport.hasImport(d, e.examId) ? `<p class="cond-note">取り込みの取消で消えるのは、追加した結果だけです。置き換えた結果は自動では元に戻りません。元の値にするときは「訂正」で直してください。</p>` : ""}
        ${rows.length ? `<ul class="care-list">${rows.join("")}</ul>` : `<p class="cond-note">結果はまだありません。</p>`}
        ${past ? `<p class="cond-note">訂正と取消の前の内容は、消さずに残しています。</p>` : ""}
      </section>`;
  },

  _verifyText(v) {
    return `AIの申告：原本照合 ${v.pdf}・書込確認 ${v.write}${v.note ? `（${v.note}）` : ""}`;
  },

  _resultText(r) {
    return r.state === "測定" ? `${r.rawValue} ${r.rawUnit}`.trim() : r.state;
  },

  // 一括確定。本人が原本と照合した結果だけを、選んで確定する。最初はどれも選ばない
  bulkHtml() {
    const d = HealthStore.data;
    const e = d.exams.find((x) => x.examId === this._examId);
    if (!e) return this.listHtml();
    const t = HealthLogic.bulkTargets(d, e.examId);
    const conflicts = HealthLogic.conflictIds(d, e.examId);
    const detail = (r) => [HealthLogic.reviewState(d, r, conflicts) === "ai" ? HealthTrendUI.AI_LABEL : "", r.rawRefText ? `基準 ${r.rawRefText}` : "", r.rawJudgement ? `判定 ${r.rawJudgement}` : "", r.method].filter(Boolean).join("・");
    const rows = t.eligible.map((r) => {
      const flags = HealthImport.flags(d, r);
      return `<li class="care-row health-result"><label class="care-check"><input type="checkbox" class="h-bulk" value="${escapeHtml(r.resultId)}"${flags.length ? ' data-flag="1"' : ""}>
          <span><b>${escapeHtml(r.rawName)}　${escapeHtml(this._resultText(r))}</b><span class="cond-note health-pre">${escapeHtml(detail(r))}</span>
          ${flags.length ? `<span class="form-error">${escapeHtml(flags.join("・"))}</span>` : ""}</span></label></li>`;
    });
    const out = t.excluded.map((x) => `<li class="care-row health-result"><div><b>${escapeHtml(x.result.rawName)}　${escapeHtml(this._resultText(x.result))}</b><span class="cond-note">${escapeHtml(x.why)}</span></div></li>`);
    return `<section class="card">
        <p class="care-slot">まとめて確定　${escapeHtml(e.date)} ${escapeHtml(e.type)} ${escapeHtml(e.facility)}</p>
        <p class="cond-note">原本と見比べた結果を選んで確定します。値の誤りは、戻って「訂正」で直してください。</p>
        <div class="cond-actions"><button type="button" class="btn-secondary" data-h="bulkAll">すべて選択</button>
          <button type="button" class="btn-text" data-h="bulkNone">すべて外す</button></div>
        <p class="cond-note" id="h-bulk-count" role="status">選択 0件／対象 ${t.eligible.length}件</p>
        <ul class="care-list">${rows.join("")}</ul>
        <label class="care-check"><input type="checkbox" id="h-bulk-checked"> 選択した結果を、原本と見比べて照合しました</label>
        <div class="cond-actions"><button type="button" class="btn-primary" data-h="bulkConfirm">選択した結果を一括確定</button>
          <button type="button" class="btn-text" data-h="backExam">戻る</button></div>
      </section>
      ${out.length ? `<section class="card"><p class="care-slot">一括確定の対象外（${out.length}件）</p><p class="cond-note">1件ずつ内容を確認してください。</p><ul class="care-list">${out.join("")}</ul></section>` : ""}`;
  },

  _bulkSelected() {
    return [...document.querySelectorAll("#health-screen-root .h-bulk")].filter((c) => c.checked);
  },
  _bulkCount() {
    const el = document.getElementById("h-bulk-count");
    if (el) el.textContent = `選択 ${this._bulkSelected().length}件／対象 ${document.querySelectorAll("#health-screen-root .h-bulk").length}件`;
  },

  // 確定の前に、件数と内容を見せる
  _askBulk(now) {
    const picked = this._bulkSelected();
    if (!picked.length) return this._showMessage("確定する結果を選んでください。");
    if (!this._checked("h-bulk-checked")) return this._showMessage("原本と照合したことを確認するチェックを入れてください。");
    const ids = picked.map((c) => c.value);
    const examId = this._examId;
    const flagged = picked.filter((c) => c.dataset.flag).length;
    const items = ids.map((id) => HealthStore.data.results.find((r) => r.resultId === id)).map((r) => `<li>${escapeHtml(r.rawName)}　${escapeHtml(this._resultText(r))}</li>`);
    UI.showModal(`<p class="modal-title">${ids.length}件を確認済にします</p>
      <p class="cond-note">原本と照合した結果として、経年の比較に使います。${flagged ? `注意の印がある結果が${flagged}件含まれています。` : ""}</p>
      <ul class="health-bulk-list">${items.join("")}</ul>
      <div class="modal-actions"><button type="button" class="btn-primary" id="h-bulk-go">${ids.length}件を確定する</button><button class="btn-secondary" data-modal-action="close-generic">やめる</button></div>`);
    document.getElementById("h-bulk-go").addEventListener("click", () => {
      UI.hideModal();
      this._commit(
        (d) => HealthLogic.confirmMany(d, examId, ids, now),
        (n) => this._go("exam", { _examId: examId, _msg: `${n}件を確認済にしました。` })
      );
    });
  },

  _field(label, id, value, type) {
    return `<label class="care-field">${label}<input type="${type || "text"}" id="${id}" value="${escapeHtml(value ?? "")}" autocomplete="off"></label>`;
  },
  _select(label, id, options, selected) {
    return `<label class="care-field">${label}<select id="${id}">${options.map(([v, t]) => `<option value="${escapeHtml(v)}"${v === selected ? " selected" : ""}>${escapeHtml(t)}</option>`).join("")}</select></label>`;
  },

  examFormHtml() {
    const e = HealthStore.data.exams.find((x) => x.examId === this._examId) || { type: "定期健診", date: "", facility: "", status: "受診済", originalRef: "", note: "" };
    return `<section class="card">
        ${this._select("種類", "h-type", HealthLogic.EXAM_TYPES.map((v) => [v, v]), e.type)}
        ${this._field("健診の日付", "h-date", e.date, "date")}
        ${this._field("医療機関・施設", "h-facility", e.facility)}
        ${this._select("状態", "h-status", HealthLogic.EXAM_STATUS.map((v) => [v, v]), e.status)}
        ${this._field("原本の保管場所（紙・フォルダ名など）", "h-original", e.originalRef)}
        <label class="care-field">所見・医師のコメント・メモ<textarea id="h-note" rows="3">${escapeHtml(e.note)}</textarea></label>
        ${this._examId ? this._field("訂正の理由（任意）", "h-reason", "") : ""}
        <div class="cond-actions"><button type="button" class="btn-primary" data-h="saveExam">保存</button>
          <button type="button" class="btn-text" data-h="${this._examId ? "backExam" : "backList"}">やめる</button></div>
      </section>`;
  },

  resultFormHtml() {
    const d = HealthStore.data;
    const r = d.results.find((x) => x.resultId === this._resultId) || { itemId: null, rawName: "", rawValue: "", rawUnit: "", rawRefText: "", rawJudgement: "", valueType: "num", refLow: null, refHigh: null, method: "", state: "測定" };
    const items = d.items.filter((i) => !i.hidden || i.itemId === r.itemId);
    return `<section class="card">
        ${this._select("項目（登録した項目から）", "h-item", [["", "選ばない（下に名前を入力）"], ...items.map((i) => [i.itemId, i.name])], r.itemId || "")}
        ${this._field("原本の項目名", "h-name", r.rawName)}
        ${this._select("値の種類", "h-vtype", HealthLogic.VALUE_TYPES.map((v) => [v, HealthLogic.VALUE_TYPE_LABELS[v]]), r.valueType)}
        ${this._select("状態", "h-state", HealthLogic.RESULT_STATES.map((v) => [v, v]), r.state)}
        ${this._field("値（原本の表記のまま）", "h-value", r.rawValue)}
        ${this._field("単位", "h-unit", r.rawUnit)}
        ${this._field("基準値の表記", "h-ref", r.rawRefText)}
        <div class="care-pair">${this._field("基準の下限", "h-low", r.refLow ?? "")}${this._field("基準の上限", "h-high", r.refHigh ?? "")}</div>
        ${this._field("原本の判定", "h-judge", r.rawJudgement)}
        ${this._field("測定法（任意）", "h-method", r.method)}
        ${this._resultId ? this._field("訂正の理由（任意）", "h-reason", "") : ""}
        <label class="care-check"><input type="checkbox" id="h-checked"> 原本と照合した（確認済にする）</label>
        <div class="cond-actions"><button type="button" class="btn-primary" data-h="saveResult">保存</button>
          <button type="button" class="btn-text" data-h="backExam">やめる</button></div>
      </section>`;
  },

  itemsHtml() {
    const d = HealthStore.data;
    const rows = d.items.map((i) => `<li class="care-row"><div><b>${escapeHtml(i.name)}</b><span class="cond-note">${escapeHtml([i.category, HealthLogic.VALUE_TYPE_LABELS[i.valueType], i.defaultUnit, i.hidden ? "非表示" : ""].filter(Boolean).join("・"))}</span></div>
        <button type="button" class="btn-text" data-h="toggleItem" data-id="${escapeHtml(i.itemId)}">${i.hidden ? "表示する" : "非表示"}</button></li>`);
    return `<section class="card">
        <p class="cond-note">よく使う検査項目を登録すると、結果の入力で選べます。</p>
        ${this._field("項目名", "h-iname", "")}
        ${this._field("分類（任意）", "h-icat", "")}
        ${this._select("値の種類", "h-itype", HealthLogic.VALUE_TYPES.map((v) => [v, HealthLogic.VALUE_TYPE_LABELS[v]]), "num")}
        ${this._field("単位（任意）", "h-iunit", "")}
        <div class="cond-actions"><button type="button" class="btn-primary" data-h="addItem">項目を登録</button></div>
        ${rows.length ? `<ul class="care-list">${rows.join("")}</ul>` : ""}
      </section>`;
  },

  // 取り込み。1) 貼り付け → 2) 内容を確認（扱いを選ぶ）→ 3) 取り込む（すべて未確認）
  importHtml() {
    const d = HealthStore.data;
    const imp = this._imp || (this._imp = { examId: "", text: "", parsed: null, newExam: null });
    const exams = HealthLogic.examsSorted(d).filter((e) => !e.voidedAt);
    const input = `<section class="card">
        <p class="care-slot">貼り付け・CSVの取り込み</p>
        <p class="cond-note">取り込み先: ${escapeHtml(d.profile.label)} の記録。取り込んだ結果はすべて「未確認」です。原本と見比べて「原本と照合した」を押すまで本人確認済みにならず、比較には使いません（AI照合の値は、経年で選んだときだけ表示します）。</p>
        <details><summary>ChatGPT へのお願い文</summary><textarea rows="8" readonly>${escapeHtml(HealthImport.PROMPT)}</textarea></details>
        ${this._select("取り込み先の健診", "h-imp-exam", [["", "新しい健診を作る"], ...exams.map((e) => [e.examId, `${e.date} ${e.type} ${e.facility}`.trim()])], imp.examId)}
        <label class="care-field">表を貼り付ける<textarea id="h-imp-text" rows="6">${escapeHtml(imp.text)}</textarea></label>
        <label class="care-field">または CSV ファイル（UTF-8）<input type="file" id="h-imp-file" accept=".csv,.tsv,.txt,text/csv,text/plain"></label>
        <div class="cond-actions"><button type="button" class="btn-primary" data-h="checkImport">内容を確認</button>
          <button type="button" class="btn-text" data-h="backList">やめる</button></div>
      </section>`;
    return input + (imp.parsed ? this.importPreviewHtml() : "");
  },

  importPreviewHtml() {
    const d = HealthStore.data;
    const imp = this._imp;
    const P = imp.parsed;
    const exam = d.exams.find((e) => e.examId === imp.examId);
    const STATUS = {
      new: "新しい結果", same: "同じ内容があるので飛ばします", change: "同じ項目があります。扱いを選んでください",
      ambiguous: "同じ項目が複数あります。扱いを選んでください", oldRev: "取り込み済みより古い版なので飛ばします",
      conflict: "同じ版で内容が違います。飛ばします（必要なら手で訂正してください）", voided: "取り消した結果と一致します",
      voidedRow: "取消の行は取り込みません",
    };
    const CHOICE = { "": "選んでください", skip: "飛ばす", add: "別の結果として追加", replace: "置き換える（未確認に戻る）", verify: "照合の結果だけ反映" };
    const rows = HealthImport.plan(d, exam ? exam.examId : null, P.rows).map((p, i) => {
      const r = p.row;
      const value = r.state === "測定" ? `${r.rawValue} ${r.rawUnit}`.trim() : r.state;
      const old = p.target ? `いまの記録: ${p.target.state === "測定" ? `${p.target.rawValue} ${p.target.rawUnit}`.trim() : p.target.state}${HealthLogic.isConfirmed(p.target) ? "（確認済）" : ""}` : "";
      const flags = HealthImport.flags(d, r);
      const cur = p.target && p.target.verification;
      const verify = [r.verification ? this._verifyText(r.verification) : "", cur ? `いまの記録の${this._verifyText(cur)}` : ""].filter(Boolean).join("／");
      if (r.verification && r.verification.pdf === "一致" && cur && (cur.pdf === "不一致" || cur.write === "不一致")) flags.push("前の照合は不一致でした");
      const gone = p.status === "voidedRow" && p.target ? "元の表では取消です。必要なら手で「取消」してください" : "";
      return `<li class="care-row health-result"><div><b>${escapeHtml(r.rawName)}　${escapeHtml(value)}</b>
          <span class="cond-note">${escapeHtml([r.rawRefText ? `基準 ${r.rawRefText}` : "", r.rawJudgement ? `判定 ${r.rawJudgement}` : "", STATUS[p.status], old, gone].filter(Boolean).join("・"))}</span>
          ${verify ? `<span class="cond-note health-pre">${escapeHtml(verify)}</span>` : ""}
          ${flags.length ? `<span class="form-error">${escapeHtml(flags.join("・"))}</span>` : ""}</div>
          ${p.options.length > 1 ? this._select("扱い", `h-imp-c${i}`, p.options.map((o) => [o, CHOICE[o]]), p.options[0]) : ""}</li>`;
    });
    const n = imp.newExam;
    const sameDay = !exam && d.exams.some((e) => !e.voidedAt && e.date === (P.date || n.date));
    const head = exam
      ? `<p class="cond-note">取り込み先の健診: ${escapeHtml([exam.date, exam.type, exam.facility].filter(Boolean).join(" "))}</p>
         ${P.facility && exam.facility && P.facility !== exam.facility ? `<p class="form-error">ファイルの施設名は「${escapeHtml(P.facility)}」です。</p>` : ""}`
      : `${this._select("種類", "h-imp-type", HealthLogic.EXAM_TYPES.map((v) => [v, v]), n.type)}
         ${this._field("健診の日付", "h-imp-date", n.date, "date")}
         ${this._field("医療機関・施設", "h-imp-facility", n.facility)}
         ${this._field("原本の保管場所", "h-imp-original", n.originalRef)}
         ${sameDay ? `<p class="form-error">同じ日の健診がすでにあります。同じ健診なら、上の「取り込み先の健診」で選んでください。</p>
           <label class="care-check"><input type="checkbox" id="h-imp-another"> 別の健診として追加する</label>` : ""}`;
    return `<section class="card">
        <p class="care-slot">確認（${P.rows.length}行）</p>
        ${head}
        ${P.notes ? `<p class="cond-note">メモの列は取り込みません（${P.notes}行）。必要なら健診の訂正でメモ欄に書いてください。</p>` : ""}
        ${P.outside ? `<p class="cond-note">表の外の${P.outside}行は読んでいません。</p>` : ""}
        <ul class="care-list">${rows.join("")}</ul>
        <p class="cond-note">「置き換える」を選んだ結果は、取り込みの取消では元に戻りません。</p>
        ${P.rows.some((r) => r.verification) ? `<p class="cond-note">照合の列は AI の申告です。アプリは原本を見ていません。取り込んでも「本人確認済み」にはなりません。</p>` : ""}
        <div class="cond-actions"><button type="button" class="btn-primary" data-h="doImport">${escapeHtml(d.profile.label)} の記録に取り込む</button></div>
      </section>`;
  },

  _checkImport() {
    const imp = this._imp;
    imp.examId = this._val("h-imp-exam");
    imp.text = this._val("h-imp-text");
    const res = HealthImport.parse(imp.text);
    if (!res.ok) {
      imp.parsed = null;
      return this._go("import", { _msg: res.errors.join(" ") });
    }
    imp.parsed = res;
    imp.newExam = { type: HealthLogic.EXAM_TYPES.includes(res.examType) ? res.examType : "定期健診", date: res.date, facility: res.facility, originalRef: res.sourceDoc };
    this.renderScreen();
  },

  _doImport(now) {
    const imp = this._imp;
    if (!imp || !imp.parsed) return;
    // 確認のあとに入力を変えた場合は、確認し直す
    if (this._val("h-imp-exam") !== imp.examId || this._val("h-imp-text").replace(/\r/g, "") !== imp.text.replace(/\r/g, "")) {
      return this._showMessage("確認のあとで入力が変わりました。もう一度「内容を確認」を押してください。");
    }
    const target = imp.examId
      ? { examId: imp.examId }
      : { newExam: { type: this._val("h-imp-type"), date: this._val("h-imp-date"), facility: this._val("h-imp-facility"), originalRef: this._val("h-imp-original") } };
    if (document.getElementById("h-imp-another") && !this._checked("h-imp-another")) {
      return this._showMessage("同じ日の健診があります。取り込み先を選ぶか、「別の健診として追加する」を選んでください。");
    }
    const choices = imp.parsed.rows.map((_, i) => {
      const el = document.getElementById(`h-imp-c${i}`);
      return el ? el.value : undefined;
    });
    return this._commit(
      (d) => HealthImport.apply(d, target, imp.parsed, choices, now),
      (r) => {
        this._imp = null;
        this._go("exam", { _examId: r.examId, _msg: `追加${r.added}件・置き換え${r.replaced}件・照合の記録${r.verified}件・飛ばし${r.skipped}件。追加と置き換えは未確認です。原本と見比べてください。` });
      }
    );
  },

  _readImportFile(file) {
    if (!file) return;
    const imp = this._imp;
    imp.examId = this._val("h-imp-exam");
    if (file.size > HealthImport.MAX_CHARS * 3) return this._go("import", { _msg: "ファイルが大きすぎます。" });
    const reader = new FileReader();
    reader.onload = () => {
      try {
        imp.text = new TextDecoder("utf-8", { fatal: true }).decode(reader.result);
      } catch (_) {
        return this._go("import", { _msg: "文字を読めません。CSV は UTF-8 で保存してください。" });
      }
      imp.parsed = null;
      this._go("import", { _msg: "読み込みました。「内容を確認」を押してください。" });
    };
    reader.onerror = () => this._go("import", { _msg: "ファイルを読み取れませんでした。" });
    reader.readAsArrayBuffer(file);
  },

  restoreHtml() {
    return `<section class="card">
        <p class="care-slot">バックアップから復元</p>
        <label class="care-field">健診のバックアップファイル<input type="file" id="h-file" accept="application/json,.json"></label>
        ${this._file ? this.previewHtml() : ""}
      </section>`;
  },

  previewHtml() {
    const p = HealthBackup.preview(HealthStore, this._file);
    const d = p.diff;
    const check = (id, text) => `<label class="care-check"><input type="checkbox" id="${id}"> ${text}</label>`;
    return `<p class="cond-note">ファイル: ${escapeHtml(p.label)} の記録。健診${p.counts.exams}件・結果${p.counts.results}件・項目${p.counts.items}件・予定${p.counts.followups || 0}件${p.period ? `（${escapeHtml(p.period[0])}〜${escapeHtml(p.period[1])}）` : ""}</p>
      ${p.needProfile ? check("h-ok-profile", `${escapeHtml(p.label)} の記録として、この端末で使う`) : ""}
      ${p.otherProfile ? `<p class="form-error">いまの端末は ${escapeHtml(p.currentLabel)} の記録です。ファイルは別の利用者のものです。</p>${check("h-ok-other", `${escapeHtml(p.currentLabel)} の記録を ${escapeHtml(p.label)} の記録に置き換える`)}` : ""}
      ${p.needLoss ? `<p class="form-error">復元すると、消える記録${d.missing}件・古い内容に戻る記録${d.older}件・取消が戻る${d.voidReverted}件・確認が外れる${d.confirmReverted}件・消える履歴${d.historyLost}件・消えるAI照合の記録${d.verificationLost}件。</p>${check("h-ok-loss", "上の内容を確認して復元する")}` : ""}
      ${this._fileOld ? `<p class="cond-note">このファイルは予定管理より前の形式です。予定・フォローは入っていません。</p>` : ""}
      ${d && d.followupsLost ? `<p class="form-error">復元すると、予定・フォロー${d.followupsLost}件が消えます。</p>` : ""}
      ${p.otherProfile && p.currentFollowups ? `<p class="form-error">いまの予定・フォロー${p.currentFollowups}件も置き換わります。</p>` : ""}
      <div class="cond-actions"><button type="button" class="btn-primary" data-h="doRestore">復元する</button>
        <button type="button" class="btn-text" data-h="cancelRestore">やめる</button></div>`;
  },

  backupHtml() {
    let last = null;
    try {
      last = localStorage.getItem(HealthStore.BACKUP_AT_KEY);
    } catch (_) {
      // 表示だけ
    }
    const pre = HealthBackup.preData(HealthStore);
    return `${this.movedHtml()}<section class="card">
        <p class="cond-note">${this.NOTICE}保存先は本人だけが開ける場所にしてください。共有フォルダやチャットには置かないでください。</p>
        <p class="cond-note">最後に書き出した日時: ${last ? escapeHtml(new Date(last).toLocaleString("ja-JP")) : "まだ書き出していません"}</p>
        <div class="cond-actions"><button type="button" class="btn-primary" data-h="export">健診のバックアップを書き出す</button></div>
        ${pre ? `<p class="cond-note">復元前の控え: ${escapeHtml(pre.profile.label)} の記録・健診${pre.exams.length}件${pre.profile.profileId !== HealthStore.data.profile.profileId ? "（いまと別の利用者）" : ""}</p>
          <div class="cond-actions"><button type="button" class="btn-secondary" data-h="usePre">復元前の控えを確認する</button></div>` : ""}
      </section>${this.copiesHtml()}${this.restoreHtml()}`;
  },

  // ============ 操作 ============

  _val(id) {
    const el = document.getElementById(id);
    return el ? el.value : "";
  },
  _checked(id) {
    const el = document.getElementById(id);
    return !!(el && el.checked);
  },

  _commit(fn, after) {
    const res = HealthStore.commit(fn);
    if (!res.ok) {
      this._msg = res.message;
      // 入力欄を消さないため、描き直さずに案内だけ出す
      this._showMessage(res.message);
      return false;
    }
    if (after) after(res.value);
    else this._go(this._view);
    return true;
  },

  _showMessage(text) {
    if (typeof UI !== "undefined" && UI.showModal) {
      UI.showModal(`<p class="modal-title">保存していません</p><p class="cond-note">${escapeHtml(text)}</p>
        <div class="modal-actions"><button class="btn-secondary" data-modal-action="close-generic">閉じる</button></div>`);
    }
  },

  _download(text, name) {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  },

  _export() {
    const now = new Date();
    try {
      const name = HealthBackup.fileName(now);
      this._download(HealthBackup.serialize(HealthStore.data, now), name);
      localStorage.setItem(HealthStore.BACKUP_AT_KEY, now.toISOString());
      this._go("backup", { _msg: `ダウンロードを開始しました（${name}）。保存先にファイルがあることを確認してください。` });
    } catch (e) {
      this._go("backup", { _msg: `書き出せませんでした（${e.message}）` });
    }
  },

  _exportRaw() {
    try {
      this._download(localStorage.getItem(HealthStore.KEY) || "", `body-garden-health-raw-${Date.now()}.json`);
    } catch (_) {
      this._showMessage("書き出せませんでした。");
    }
  },

  action(name, id, view) {
    const now = new Date();
    const L = HealthLogic;
    // 経年の切り替えは、画面の位置を変えずに描き直す
    if (HealthTrendUI.action(name, view)) return this.renderScreen();
    if (name === "home") return UI.switchScreen("home");
    if (name === "reload") {
      HealthStore.load();
      return this._go("list", { _file: null, _imp: null });
    }
    if (name === "start") {
      const res = HealthStore.create(this._val("h-label"), now);
      return res.ok ? this._go("list") : this._showMessage(res.message);
    }
    if (name === "raw") return this._exportRaw();
    if (name === "markMoved") {
      if (!this._checked("h-moved-ok")) return this._showMessage("新しいアプリで一致を確認してから、チェックを入れてください。");
      try {
        localStorage.setItem(HealthStore.MOVED_KEY, now.toISOString());
      } catch (_) {
        return this._showMessage("保存できませんでした。");
      }
      return this.renderScreen();
    }
    if (name === "unmarkMoved") {
      localStorage.setItem(HealthStore.MOVED_KEY, ""); // 空は「移行していない」
      return this.renderScreen();
    }
    if (name === "tab") return this._go(view, { _file: null, _imp: null });
    if (name === "newFollow") return this._go("planForm", { _followupId: null, _prefill: null });
    if (name === "planCheckup") return this._go("planForm", { _followupId: null, _prefill: HealthPlanUI.checkupPrefill(HealthStore.data) });
    if (name === "editFollow") return this._go("planForm", { _followupId: id });
    if (name === "saveFollow") {
      const input = HealthPlanUI.readForm((x) => this._val(x));
      return this._commit(
        (d) => (this._followupId ? L.updateFollowup(d, this._followupId, input, now, this._val("h-reason")) : L.addFollowup(d, input, now)),
        () => this._go("plan")
      );
    }
    if (name === "voidFollow" || name === "unvoidFollow") return this._commit((d) => L.setVoided(d, "followups", id, name === "voidFollow", now, ""));
    if (name === "useCopy") {
      const raw = localStorage.getItem(id);
      const got = raw === null ? { data: null } : HealthStore.parseState(raw);
      if (!got.data) return this._showMessage("この控えは読み取れません。書き出して保管してください。");
      return this._go(this._view, { _file: got.data, _fileOld: false });
    }
    if (name === "exportCopy") return this._exportCopy(id);
    if (name === "newExam") return this._go("examForm", { _examId: null });
    if (name === "exam" || name === "backExam") return this._go("exam", { _examId: id || this._examId });
    if (name === "backList") return this._go("list", { _imp: null });
    if (name === "import") return this._go("import", { _imp: { examId: id || "", text: "", parsed: null, newExam: null } });
    if (name === "bulk") return this._go("bulk", { _examId: id });
    if (name === "bulkAll" || name === "bulkNone") {
      for (const c of document.querySelectorAll("#health-screen-root .h-bulk")) c.checked = name === "bulkAll";
      return this._bulkCount();
    }
    if (name === "bulkConfirm") return this._askBulk(now);
    if (name === "checkImport") return this._checkImport();
    if (name === "doImport") return this._doImport(now);
    if (name === "voidImport") return this._commit((d) => HealthImport.voidImport(d, this._examId, id, now));
    if (name === "editExam") return this._go("examForm", { _examId: id });
    if (name === "saveExam") {
      const input = { type: this._val("h-type"), date: this._val("h-date"), facility: this._val("h-facility"), status: this._val("h-status"), originalRef: this._val("h-original"), note: this._val("h-note") };
      return this._commit(
        (d) => (this._examId ? L.updateExam(d, this._examId, input, now, this._val("h-reason")) : L.addExam(d, input, now)),
        (exam) => this._go("exam", { _examId: exam.examId })
      );
    }
    if (name === "voidExam" || name === "unvoidExam") return this._commit((d) => L.setVoided(d, "exams", id, name === "voidExam", now, ""));
    if (name === "newResult") return this._go("resultForm", { _resultId: null });
    if (name === "editResult") return this._go("resultForm", { _resultId: id });
    if (name === "saveResult") {
      const input = {
        itemId: this._val("h-item"), rawName: this._val("h-name"), valueType: this._val("h-vtype"), state: this._val("h-state"), rawValue: this._val("h-value"),
        rawUnit: this._val("h-unit"), rawRefText: this._val("h-ref"), refLow: this._val("h-low"), refHigh: this._val("h-high"), rawJudgement: this._val("h-judge"),
        method: this._val("h-method"), checked: this._checked("h-checked"),
      };
      return this._commit(
        (d) => (this._resultId ? L.updateResult(d, this._resultId, input, now, this._val("h-reason")) : L.addResult(d, this._examId, input, now)),
        () => this._go("exam")
      );
    }
    if (name === "voidResult" || name === "unvoidResult") return this._commit((d) => L.setVoided(d, "results", id, name === "voidResult", now, ""));
    if (name === "confirm" || name === "unconfirm") return this._commit((d) => L.setConfirmed(d, id, name === "confirm", now, ""));
    if (name === "addItem") {
      const input = { name: this._val("h-iname"), category: this._val("h-icat"), valueType: this._val("h-itype"), defaultUnit: this._val("h-iunit") };
      return this._commit((d) => L.addItem(d, input, now));
    }
    if (name === "toggleItem") return this._commit((d) => L.updateItem(d, id, { hidden: !d.items.find((i) => i.itemId === id).hidden }, now, ""));
    if (name === "export") {
      return UI.showModal(`<p class="modal-title">健診のバックアップを書き出します</p><p class="cond-note">${this.NOTICE}保存先は本人だけが開ける場所にしてください。</p>
        <div class="modal-actions"><button type="button" class="btn-primary" id="h-export-go">書き出す</button><button class="btn-secondary" data-modal-action="close-generic">やめる</button></div>`),
        document.getElementById("h-export-go").addEventListener("click", () => {
          UI.hideModal();
          this._export();
        });
    }
    if (name === "usePre") return this._go(this._view, { _file: HealthBackup.preData(HealthStore), _fileOld: false });
    if (name === "cancelRestore") return this._go(this._view, { _file: null });
    if (name === "doRestore") {
      const res = HealthBackup.restore(HealthStore, this._file, { profile: this._checked("h-ok-profile"), replaceOther: this._checked("h-ok-other"), loss: this._checked("h-ok-loss") });
      if (!res.ok) return this._showMessage(res.message);
      // 別の利用者に置き換えたら、AI照合の表示はオフに戻す
      if (this._checked("h-ok-other")) HealthTrendUI.setAi(HealthStore.data, false);
      return this._go("list", { _file: null, _msg: "復元しました。" });
    }
  },

  _readFile(file) {
    if (!file) return;
    if (file.size > HealthBackup.MAX_CHARS * 3) return this._go(this._view, { _file: null, _msg: "ファイルが大きすぎます。" });
    const reader = new FileReader();
    reader.onload = () => {
      const res = HealthBackup.parse(String(reader.result));
      this._go(this._view, res.ok ? { _file: res.data, _fileOld: res.fromSchema === 1 } : { _file: null, _msg: res.message });
    };
    reader.onerror = () => this._go(this._view, { _file: null, _msg: "ファイルを読み取れませんでした。" });
    reader.readAsText(file);
  },

  _bind(el) {
    el.querySelectorAll("[data-h]").forEach((b) => b.addEventListener("click", () => this.action(b.dataset.h, b.dataset.id, b.dataset.v)));
    const impFile = el.querySelector("#h-imp-file");
    if (impFile) impFile.addEventListener("change", () => this._readImportFile(impFile.files[0]));
    const ai = el.querySelector("#h-show-ai");
    if (ai) ai.addEventListener("change", () => {
      HealthTrendUI.setAi(HealthStore.data, ai.checked);
      this.renderScreen();
    });
    el.querySelectorAll(".h-bulk").forEach((c) => c.addEventListener("change", () => this._bulkCount()));
    const file = el.querySelector("#h-file");
    if (file) file.addEventListener("change", () => this._readFile(file.files[0]));
  },

  // HOME のカード
  homeCardHtml() {
    return `<section class="card health-card"><p class="card-title">健診・検査</p>
        <p class="cond-note">健診や採血の結果を、体の記録とは別に残します。</p>
        <div class="cond-actions"><button type="button" class="btn-secondary" data-health-open>健診を開く</button></div>
        ${this.NEW_APP_URL ? `<p class="cond-note"><a href="${escapeHtml(this.NEW_APP_URL)}" target="_blank" rel="noopener noreferrer">健診ノート（新しい健診アプリ）の案内</a><br>記録には、ホーム画面の「健診ノート」のアイコンを使います。</p>` : ""}</section>`;
  },
};
