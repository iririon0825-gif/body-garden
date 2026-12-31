// Body Garden — 肌の記録（記録タブのカードと、肌の画面。v36.4、詳細とグラフの入口は v36.6）
// 検証・保存・周期の区分は skin-logic.js。ここは画面と操作の流れだけを担当する。
//
// - 下のメニューは増やさない。記録タブの「肌の記録」カードから、肌の画面（「記録する」「一覧」「グラフ」）を開く
// - スクショは、見ながら入力するための一時表示だけ。localStorage・IndexedDB・Cache・Service Worker のどこにも入れない
//   （Blob URL は、差し替え・保存・画面を離れたときに必ず revoke する）
// - 周期Day・フェーズは保存値ではなく、表示のたびに計算する（SkinLogic）。手で直した値だけが記録に残る
// - 説明は ⓘ の展開内。主表示は操作に必要な情報だけ
// - 表示する文字列はすべて escapeHtml を通す

const SkinUI = {
  _view: "input", // "input" | "list" | "detail" | "graph" | "paste"（まとめて貼り付ける。v36.5.1）
  _editing: null, // 修正中の記録 { source, original: 開いたときの入力内容 }
  _draft: null, // 入力途中の内容（記録する／一覧を行き来しても消えないように）
  _ovOpen: false, // 周期Day・フェーズを直す欄の開閉
  _query: "",
  _sort: "new",
  _detail: null, // 詳細で開いている記録 { id, created }
  _newDraft: null, // 「直す」の間だけ別に置く、新しい記録の入力途中
  _listScroll: 0,
  _autoDate: null, // アプリが自動で入れた日付
  _noteDate: null, // 「日付が ○/○ のままです」の対象の日付
  _msg: "",
  _imageUrl: null, // 一時表示中のスクショ（Blob URL）
  _pasteHandler: null,

  _now() {
    return new Date();
  },
  _today() {
    return RecordLogic.ymd(this._now());
  },
  _md(date) {
    const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(date || "");
    return m ? `${Number(m[1])}/${Number(m[2])}` : String(date);
  },
  _num(v) {
    return typeof v === "number" ? String(v) : "—";
  },
  _toast(message) {
    if (typeof ProteinHomeUI !== "undefined" && ProteinHomeUI.showToast) ProteinHomeUI.showToast(message);
  },

  // ============ 記録タブのカード ============

  renderRecords(state) {
    const el = document.getElementById("skin-root");
    if (!el) return;
    try {
      el.innerHTML = this.cardHtml(state);
    } catch (e) {
      console.error("[BodyGarden] 肌の記録のカードを表示できません", e);
      el.innerHTML = `<section class="card"><p class="cond-note">肌の記録の表示でエラーが起きました。設定画面からバックアップを書き出して確認してください。</p></section>`;
      return;
    }
    el.querySelectorAll("[data-skin-open]").forEach((b) => b.addEventListener("click", () => this.open(b.dataset.skinOpen)));
  },

  cardHtml(state) {
    // 一覧ボタンと「まだ記録がありません」は全件で決める。最新の表示とグラフの入口は、未来日を除く（分析に含めない）
    const now = this._now();
    const total = SkinLogic.entries(state).length;
    const last = SkinLogic.latest(state, this._now());
    // 前回との差は、最新の記録と同じ測定元の記録だけから出す
    const { prev } = SkinGraphLogic.latestPair(last ? SkinSources.scoped(state, SkinSources.keyOf(state, last)) : state, now);
    const writable = !Storage.readOnly;
    let summary;
    if (last) {
      const r = SkinLogic.resolve(state, last, now);
      const cycle = r.day === null ? "" : `・Day ${r.day}・${r.phaseLabel}`;
      const hero = (key, label, unit) => {
        const d = SkinGraphLogic.diff(last, prev, key);
        const diff = d === null ? "" : `<small>前回より ${SkinGraphLogic.signed(d)}${unit}</small>`;
        const value = typeof last[key] !== "number" ? "—" : escapeHtml(last[key]);
        return `<div><small>${label}</small><b>${value}${typeof last[key] === "number" ? unit : ""}</b>${diff}</div>`;
      };
      const compared = prev && (SkinGraphLogic.diff(last, prev, "total") !== null || SkinGraphLogic.diff(last, prev, "skinAge") !== null) ? `<p class="cond-note">前回は ${escapeHtml(prev.date)} の記録です。</p>` : "";
      summary = `<p class="skin-latest"><span>最新：${escapeHtml(last.date)}${escapeHtml(cycle)}</span></p>
        <div class="skin-hero">${hero("total", "肌スコア", "")}${hero("skinAge", "肌年齢", "歳")}</div>${compared}`;
    } else {
      summary = total ? `<p class="cond-note">分析に含める記録はまだありません（未来の日付の記録のみ）。</p>` : `<p class="cond-note">まだ記録がありません。</p>`;
    }
    return `<section class="card skin-card">
        <p class="card-title">肌の記録</p>
        ${summary}
        <div class="cond-actions">
          <button type="button" class="btn-primary" data-skin-open="input"${writable ? "" : " disabled"}>記録する</button>
          ${total ? `<button type="button" class="btn-text" data-skin-open="list">一覧を見る</button>` : ""}
          ${last ? `<button type="button" class="btn-text" data-skin-open="graph">グラフ</button>` : ""}
        </div>
        ${writable ? "" : `<p class="cond-note">いまは変更を保存できません（画面上部の案内を確認してください）。</p>`}
      </section>`;
  },

  // sub は、グラフを開くときの画面（指定が無ければ「推移」）
  open(view, sub) {
    this._view = view === "list" || view === "graph" ? view : view === "paste" && !this._editing && !Storage.readOnly ? "paste" : "input"; // それ以外は、すべて "input"
    this._msg = "";
    if (this._view === "graph") SkinGraphUI.sub = sub || "trend";
    // カードから開くときは、前回の「直す」途中の状態を引き継がない（詳細から開く編集は別の経路）
    if (this._editing) {
      this._editing = null;
      this._endEdit();
    }
    UI.switchScreen("skin");
    this._scrollTo(0); // HOME の下の方から開いても、画面の先頭（肌スコア欄のある側）から
  },

  // 「直す」を終えたら、置いておいた新しい記録の入力途中に戻す
  _endEdit() {
    this._draft = this._newDraft;
    this._newDraft = null;
    this._ovOpen = false;
  },

  // ============ 肌の画面 ============

  renderScreen(state) {
    const el = document.getElementById("skin-screen-root");
    if (!el) return;
    this._releaseImage();
    this._unbindPaste();
    SkinGraphUI.destroy();
    try {
      el.innerHTML = this.screenHtml(state);
    } catch (e) {
      console.error("[BodyGarden] 肌の画面を表示できません", e);
      el.innerHTML = `<section class="card"><p class="cond-note">肌の記録の表示でエラーが起きました。設定画面からバックアップを書き出して確認してください。</p></section>`;
      return;
    }
    this._bind(el, state);
  },

  // 肌の画面を離れるとき（UI.switchScreen から）。一時表示の画像を手放す
  leave() {
    this._releaseImage();
    this._unbindPaste();
    SkinGraphUI.destroy();
    this._saveDraft();
    this._msg = "";
  },

  screenHtml(state) {
    if (this._view === "detail") {
      const e = this._detail && this._byRef(state, this._detail);
      if (e) return this.detailHtml(state, e);
      this._view = "list"; // 開いていた記録が無くなった
    }
    // まとめて貼り付ける（paste）は「記録する」の中の画面なので、「記録する」のタブを選んだ状態にする
    const on = (view) => (view === "input" ? this._view === "input" || this._view === "paste" : this._view === view);
    const tab = (view, label) => `<button type="button" class="cond-tab${on(view) ? " is-active" : ""}" data-skin-tab="${view}" aria-pressed="${on(view)}">${label}</button>`;
    const graphTab = this._view === "graph" || SkinGraphLogic.records(state, this._now()).length;
    const body = this._view === "list" ? this.listHtml(state) : this._view === "graph" ? SkinGraphUI.html(state, this._now()) : this._view === "paste" ? this.pasteHtml(state) : this.inputHtml(state);
    return `
      <button type="button" class="btn-text skin-back" data-skin-back>‹ 記録にもどる</button>
      <div class="cond-tabs" role="group" aria-label="肌の画面">${tab("input", "記録する")}${tab("list", "一覧")}${graphTab ? tab("graph", "グラフ") : ""}</div>
      ${body}`;
  },

  // ============ まとめて貼り付ける（v36.5.1。画面の中身は ui-paste.js） ============

  pasteHtml(state) {
    if (typeof PasteUI === "undefined") return `<section class="card"><p class="cond-note">この画面を表示できません。</p></section>`;
    PasteUI.open("skin");
    return PasteUI.html("skin", state);
  },
  // 入力画面の入口から。入力途中の内容を先に残す。「直す」の途中では入口を出さないが、念のためここでも開かない
  openPaste() {
    if (this._editing || Storage.readOnly) return;
    this._saveDraft();
    this._view = "paste";
    this._msg = "";
    this.renderScreen(UI.state);
  },
  closePaste() {
    this._view = "input";
    this._msg = "";
    this.renderScreen(UI.state);
  },

  // ============ 入力 ============

  _defaultDraft() {
    const values = {};
    SKIN_FIELDS.forEach((f) => (values[f.key] = ""));
    this._autoDate = this._today();
    return { date: this._autoDate, values, memo: "", overrideDay: "", overridePhase: "" };
  },

  _draftOf(entry) {
    const values = {};
    SKIN_FIELDS.forEach((f) => (values[f.key] = typeof entry[f.key] === "number" ? String(entry[f.key]) : ""));
    const o = entry.override || {};
    const sourceId = SkinSources.idOf(entry);
    return { date: entry.date, values, memo: entry.memo || "", overrideDay: o.cycleDay ? String(o.cycleDay) : "", overridePhase: o.phase || "", source: sourceId === null ? "" : String(sourceId) };
  },

  _readRaw() {
    const v = (id) => {
      const el = document.getElementById(id);
      return el ? el.value : "";
    };
    const values = {};
    SKIN_FIELDS.forEach((f) => (values[f.key] = v(`skin-v-${f.key}`)));
    const raw = { date: v("skin-date"), values, memo: v("skin-memo"), overrideDay: v("skin-ov-day"), overridePhase: v("skin-ov-phase") };
    if (document.getElementById("skin-source")) raw.source = v("skin-source");
    return raw;
  },

  // 値・メモ・手直しがすべて空の下書き（日付だけ）は引き継がない
  _isEmptyDraft(d) {
    return !d.memo && !d.overrideDay && !d.overridePhase && Object.values(d.values).every((v) => !v);
  },

  _saveDraft() {
    if (this._view !== "input" || !document.getElementById("skin-date")) return;
    const raw = this._readRaw();
    this._draft = !this._editing && this._isEmptyDraft(raw) ? null : raw;
  },

  // 更新（再読み込み）で失われる肌の入力があるか。ui-update.js の判定から呼ぶ。画面を移っていても下書きを見る。
  // 新しい記録: 値・メモ・手直しのどれかがあるとき（日付だけの下書きは、もともと引き継がないので数えない）
  // 直している途中: 開いたときの内容から、日付を含めてどこかが変わっているとき（置いてある新しい下書きも見る）
  hasDraft() {
    const now = this._view === "input" && document.getElementById("skin-date") ? this._readRaw() : this._draft;
    if (!this._editing) return !!now && !this._isEmptyDraft(now);
    if (this._newDraft && !this._isEmptyDraft(this._newDraft)) return true;
    return !!now && JSON.stringify(now) !== JSON.stringify(this._editing.original);
  },

  // 今日でない日付のまま残っているときの知らせ（入力途中の日付は勝手に変えない）
  staleDateText(d) {
    if (this._editing || !this._noteDate || d.date !== this._noteDate || d.date === this._today()) return "";
    return `日付が ${this._md(d.date)} のままです`;
  },

  // 入力欄の日付を確かめ直す（入力のたび・アプリへの復帰・毎分の日付確認）
  _checkFormDate() {
    const input = document.getElementById("skin-date");
    if (this._view !== "input" || !input) return;
    const today = this._today();
    input.max = today;
    const raw = this._readRaw();
    // 自動で入れた日付が、日をまたいで古くなったとき。何も入れていなければ今日にし、入力途中なら知らせる
    if (!this._editing && raw.date === this._autoDate && raw.date !== today) {
      if (!this._noteDate && this._isEmptyDraft(raw)) input.value = this._autoDate = today;
      else this._noteDate = raw.date;
    }
    const stale = document.getElementById("skin-stale");
    if (!stale) return;
    stale.textContent = this.staleDateText(this._readRaw());
    stale.hidden = !stale.textContent;
  },

  // ConditionUI の日付確認から呼ぶ
  checkDate() {
    if (this._view !== "input" || !document.getElementById("skin-date")) return;
    if (this._refreshInput) this._refreshInput();
  },

  // 周期Day・区分の1行（手で直した値があれば、その値）。raw は入力欄の内容
  cycleText(state, raw) {
    const day = SkinLogic.parseNumber(raw.overrideDay);
    const phase = raw.overridePhase || null;
    const override = Number.isInteger(day) && day >= 1 && day <= SKIN_OVERRIDE_DAY_MAX ? { cycleDay: day, phase } : phase ? { cycleDay: null, phase } : null;
    if (!SkinLogic.isDate(raw.date)) return "日付を入れると、周期を表示します。";
    const r = SkinLogic.resolve(state, { date: raw.date, override }, this._now());
    const dayText = r.day === null ? "周期 Day —" : `周期 Day ${r.day}`;
    const manual = r.source === "manual" ? "（手で直した値）" : "";
    return `${dayText}・${r.phaseLabel}${manual}`;
  },

  // 周期の状況（展開内）
  contextText(state, date) {
    if (!SkinLogic.isDate(date)) return "日付を入れると、周期の状況を表示します。";
    if (SkinLogic.isFuture(date, this._now())) return "未来の日付のため、周期は表示しません（分析には含めません）。";
    const c = SkinLogic.cycleContext(state, date, this._now());
    if (!c) return "この日より前の月経の記録がありません（月経カードで記録すると、周期を表示できます）。";
    if (c.length === null) return "周期の長さを推定できません（完了した周期が3回以上あると、中央値から推定します）。";
    const source = c.lengthSource === "actual" ? "実績" : "推定";
    if (!c.inRange) return `周期の長さ（${source}）${c.length}日。20〜45日の外のため、月経期以外は「不明」にします。`;
    return `周期の長さ（${source}）${c.length}日・排卵期の目安 Day ${c.ovulationFrom}〜${c.ovulationTo}・黄体期の目安 ${c.lutealDays}日・${c.lengthSource === "actual" ? "次の開始" : "次回予定"} ${c.nextDate}`;
  },

  sameDayText(state, date, exceptId) {
    if (!SkinLogic.isDate(date)) return "";
    const n = SkinLogic.sameDay(state, date, exceptId).length;
    if (!n) return "";
    return this._editing ? `この日には、ほかに${n}件の記録があります。` : `この日の記録が${n}件あります。保存すると別の1件として追加します（上書きしません）。`;
  },

  // 測定元の選択肢。非表示の測定元は、いまその値が入っているときだけ出す
  sourceOptions(state, selected) {
    const list = SkinSources.list(state).filter((m) => m.status !== "archived" || String(m.id) === selected);
    return [`<option value=""${selected ? "" : " selected"}>不明</option>`]
      .concat(list.map((m) => `<option value="${m.id}"${String(m.id) === selected ? " selected" : ""}>${escapeHtml(m.name)}</option>`))
      .join("");
  },

  _sourcesOpen: false,
  _sourceMsg: "",

  // 測定元の登録と管理（削除はしない。非表示にするだけ）
  sourcesHtml(state) {
    const off = Storage.readOnly ? " disabled" : "";
    const rows = SkinSources.list(state)
      .map((m) => {
        const archived = m.status === "archived";
        const act = (name, label) => `<button type="button" class="btn-text" data-skin-source-act="${name}" data-source-id="${m.id}"${off}>${label}</button>`;
        const note = [SkinSources.METHOD_LABELS[m.method] || "", m.isDefault ? "新しい記録の初期値" : "", archived ? "非表示" : ""].filter(Boolean).join("・");
        return `<li class="cond-row"><b>${escapeHtml(m.name)}</b> <small>${escapeHtml(note)}</small><div class="cond-actions">${archived ? act("show", "表示に戻す") : `${m.isDefault ? act("undefault", "初期値をやめる") : act("default", "初期値にする")}${act("hide", "非表示にする")}`}</div></li>`;
      })
      .join("");
    const methods = MEASURE_METHODS.map((k) => `<option value="${k}">${escapeHtml(SkinSources.METHOD_LABELS[k])}</option>`).join("");
    return `<details class="bowel-details" id="skin-sources"${this._sourcesOpen ? " open" : ""}><summary>測定元を登録・管理</summary>
        <p class="cond-note">どの診断・機器で測ったかを分けて記録します。違う測定元の値は比べません。過去の記録は「不明」のままです。</p>
        ${rows ? `<ul class="cond-list">${rows}</ul>` : ""}
        <div class="skin-grid skin-grid-1">
          <label class="form-field"><span>名前（診断や機器の名前）</span><input type="text" id="skin-source-name" maxlength="40" autocomplete="off" /></label>
          <label class="form-field"><span>方式</span><select id="skin-source-method">${methods}</select></label>
        </div>
        <label class="import-check"><input type="checkbox" id="skin-source-default" checked /><span>新しい記録の初期値にする</span></label>
        ${this._sourceMsg ? `<p class="form-error" role="alert">${escapeHtml(this._sourceMsg)}</p>` : ""}
        <div class="cond-actions"><button type="button" class="btn-secondary" data-skin-source-add${off}>測定元を登録</button></div>
      </details>`;
  },

  _bindSources(root, state, click) {
    const el = (id) => document.getElementById(id);
    // 入力中の内容を残したまま描き直す
    const done = (result, nextSource) => {
      this._sourceMsg = result.ok ? "" : result.message;
      this._sourcesOpen = true;
      this._draft = this._readRaw();
      if (result.ok && nextSource !== undefined && !this._editing) this._draft.source = nextSource;
      this._keepImageRender(state);
    };
    click("[data-skin-source-add]", () => {
      const isDefault = el("skin-source-default").checked;
      const result = SkinSources.add(state, { name: el("skin-source-name").value, method: el("skin-source-method").value, isDefault }, this._now());
      done(result, result.ok && isDefault ? String(result.entry.id) : undefined);
    });
    click("[data-skin-source-act]", (b) => {
      const id = Number(b.dataset.sourceId);
      const act = b.dataset.skinSourceAct;
      const result = act === "hide" || act === "show" ? SkinSources.setArchived(state, id, act === "hide", this._now()) : SkinSources.setDefault(state, act === "default" ? id : null, this._now());
      done(result, act === "default" ? String(id) : act === "hide" && el("skin-source").value === String(id) ? "" : undefined);
    });
  },

  inputHtml(state) {
    const editing = this._editing;
    if (!this._draft) this._draft = this._defaultDraft();
    const d = this._draft;
    // 新しい記録の測定元は、初期値にしている測定元から始める
    if (d.source === undefined) d.source = editing ? "" : String(SkinSources.defaultId(state) || "");
    const today = this._today();
    const off = Storage.readOnly ? " disabled" : "";
    const field = (key, label) => {
      const f = SkinLogic.fieldOf(key);
      return `<label class="form-field"><span>${label}</span><input type="text" inputmode="decimal" autocomplete="off" maxlength="6" id="skin-v-${key}" data-skin-value value="${escapeHtml(d.values[key])}" aria-label="${label}（${f.min}〜${f.max}）" /></label>`;
    };
    const groups = SkinGraphLogic.GROUPS.map(
      ([title, keys]) => `<p class="skin-group-title">${title}</p><div class="skin-grid">${keys.map((k) => field(k, SkinLogic.fieldOf(k).label)).join("")}</div>`
    ).join("");
    this._noteDate = !editing && !this._isEmptyDraft(d) && d.date && d.date !== today ? d.date : null;
    const stale = this.staleDateText(d);
    const phaseOptions = [`<option value=""${d.overridePhase ? "" : " selected"}>自動のまま</option>`]
      .concat(SKIN_OVERRIDE_PHASES.map((p) => `<option value="${p}"${d.overridePhase === p ? " selected" : ""}>${escapeHtml(SKIN_PHASE_LABELS[p])}</option>`))
      .join("");
    const exceptId = editing ? editing.source.id : null;
    return `
      <section class="card skin-form">
        <p class="card-title">${editing ? "肌の記録を直す" : "肌を記録"}</p>
        ${this._msg ? `<p class="cond-msg" role="status">${escapeHtml(this._msg)}</p>` : ""}
        ${Storage.readOnly ? `<p class="cond-note">いまは変更を保存できません（画面上部の案内を確認してください）。</p>` : ""}
        ${editing ? "" : `<div class="cond-actions"><button type="button" class="btn-secondary" data-skin-paste${off}>まとめて貼り付ける${typeof PasteUI !== "undefined" && PasteUI.hasDraft() ? "（途中があります）" : ""}</button></div>`}
        <div class="skin-shot" id="skin-shot" data-skin-drop>
          <p class="cond-note" id="skin-shot-text">スクショを表示して見ながら入力します（保存しません）。ここにドラッグ＆ドロップするか、貼り付けてください。</p>
          <button type="button" class="btn-secondary" data-skin-pick>画像を選ぶ</button>
          <input type="file" id="skin-file" accept="image/*" hidden />
          <div id="skin-shot-view"></div>
        </div>
        <div class="skin-grid skin-grid-2">
          ${field("total", "肌スコア")}
          ${field("skinAge", "肌年齢")}
        </div>
        <div class="skin-grid skin-grid-1">
          <label class="form-field"><span>日付</span><input type="date" id="skin-date" data-skin-value value="${escapeHtml(d.date)}" max="${today}" /></label>
          <label class="form-field"><span>測定元</span><select id="skin-source" data-skin-value>${this.sourceOptions(state, d.source)}</select></label>
        </div>
        ${this.sourcesHtml(state)}
        <p class="skin-note" id="skin-stale" role="status"${stale ? "" : " hidden"}>${escapeHtml(stale)}</p>
        ${groups}
        <div class="skin-cycle"><span id="skin-cycle-text" role="status">${escapeHtml(this.cycleText(state, d))}</span><button type="button" class="btn-text" data-skin-ov-toggle>直す</button></div>
        <details class="bowel-details"><summary>周期の状況</summary><p class="cond-note" id="skin-context">${escapeHtml(this.contextText(state, d.date))}</p></details>
        <div class="skin-grid skin-grid-2" id="skin-ov-box"${this._ovOpen || d.overrideDay || d.overridePhase ? "" : " hidden"}>
          <label class="form-field"><span>周期 Day（1〜${SKIN_OVERRIDE_DAY_MAX}）</span><input type="text" inputmode="numeric" autocomplete="off" maxlength="3" id="skin-ov-day" data-skin-value value="${escapeHtml(d.overrideDay)}" /></label>
          <label class="form-field"><span>フェーズ</span><select id="skin-ov-phase" data-skin-value>${phaseOptions}</select></label>
          <button type="button" class="btn-text" data-skin-ov-reset>自動に戻す</button>
        </div>
        <label class="form-field skin-memo"><span>メモ（任意）</span><textarea class="cond-textarea" id="skin-memo" rows="2" maxlength="${SKIN_MEMO_MAX}" data-skin-value>
${escapeHtml(d.memo)}</textarea></label>
        <p class="skin-note" id="skin-sameday" role="status">${escapeHtml(this.sameDayText(state, d.date, exceptId))}</p>
        <p class="form-error" id="skin-error" role="alert" hidden></p>
        <div class="cond-actions">
          <button type="button" class="btn-primary" id="skin-save" data-skin-save${off}>${editing ? "この内容に直す" : "保存"}</button>
          ${editing ? `<button type="button" class="btn-text" data-skin-cancel-edit>直すのをやめる</button>` : ""}
          ${editing ? "" : `<button type="button" class="btn-text" data-skin-clear>クリア</button>`}
        </div>
        <details class="bowel-details"><summary>ⓘ 周期とフェーズの出し方</summary>
          <p class="cond-note">月経の記録から、表示のたびに計算します。周期の長さは、次の月経の開始日があればその実績、なければ直近3回の中央値からの推定です（20〜45日の外のときは、月経期以外を「不明」にします）。</p>
          <p class="cond-note">排卵期は次の月経の約2週間前を中心にした目安で、排卵日を示すものではありません。この画面だけの表示で、排卵期の最後の1日（周期の長さ−13日目）は、体重グラフなど他の画面では黄体期として表示されます。</p>
          <p class="cond-note">「直す」で入れた値は、そのまま残ります。Dayだけ直したときは、直したDayで区分を出し直します。「自動に戻す」で、計算に任せます。</p>
        </details>
      </section>`;
  },

  // ============ 一覧 ============

  _ref(e) {
    return `data-skin-id="${escapeHtml(e.id)}" data-created="${escapeHtml(e.createdAt || "")}"`;
  },
  _byRef(state, ref) {
    return SkinLogic.entries(state).find((x) => String(x.id) === ref.id && String(x.createdAt || "") === ref.created) || null;
  },

  listHtml(state) {
    const all = SkinLogic.entries(state);
    const rows = SkinLogic.view(state, { query: this._query, sort: this._sort });
    const title = this._query.trim() ? `一覧（${rows.length}件／全${all.length}件）` : `一覧（全${all.length}件）`;
    const sorts = SkinLogic.SORTS.map(([v, label]) => `<option value="${v}"${this._sort === v ? " selected" : ""}>${label}</option>`).join("");
    const body = rows.length
      ? `<ul class="cond-list skin-list">${rows.map((e) => this.rowHtml(state, e)).join("")}</ul>`
      : `<p class="cond-note">${all.length ? "一致する記録がありません。" : "まだ記録がありません。"}</p>`;
    return `
      <section class="card skin-list-card">
        <p class="card-title">${escapeHtml(title)}</p>
        ${this._msg ? `<p class="cond-msg" role="status">${escapeHtml(this._msg)}</p>` : ""}
        <div class="skin-grid skin-grid-2">
          <label class="form-field"><span>検索（日付・メモ）</span><input type="search" id="skin-query" value="${escapeHtml(this._query)}" autocomplete="off" /></label>
          <label class="form-field"><span>並べ替え</span><select id="skin-sort">${sorts}</select></label>
        </div>
        ${body}
        <details class="bowel-details"><summary>ⓘ 季節の分け方</summary><p class="cond-note">春 3〜5月、夏 6〜8月、秋 9〜11月、冬 12〜2月（記録の日付の月で決めます）。肌の記録は、設定の CSV の書き出しに含まれます。</p></details>
      </section>`;
  },

  // 周期の1行。未来の日付の記録は、周期の区分など分析には含めない
  _cycleLine(e, r) {
    const season = r.season ? SkinLogic.SEASON_LABELS[r.season] : "";
    return SkinLogic.isFuture(e.date, this._now()) ? `${season}・未来の日付（分析に含めません）` : `${season}・${r.day === null ? "Day —" : `Day ${r.day}`}・${r.phaseLabel}`;
  },

  rowHtml(state, e) {
    const r = SkinLogic.resolve(state, e, this._now());
    const tone = SkinLogic.scoreTone(e.total);
    return `<li class="cond-row skin-row">
        <button type="button" class="skin-row-head" data-skin-row ${this._ref(e)}>
          <span class="skin-date">${escapeHtml(e.date)}</span><b class="skin-score tone-${tone}">${typeof e.total !== "number" ? "—" : escapeHtml(e.total)}</b>
          <small>${escapeHtml(this._cycleLine(e, r))}</small><small>肌年齢 ${escapeHtml(this._num(e.skinAge))} ›</small>
        </button>
      </li>`;
  },

  // ============ 詳細 ============

  detailHtml(state, e) {
    const r = SkinLogic.resolve(state, e, this._now());
    const writable = !Storage.readOnly;
    const groups = SkinGraphLogic.GROUPS.map(
      ([title, keys]) => `<p class="skin-group-title">${title}</p><div class="skin-vals">${keys.map((k) => `<span>${escapeHtml(SkinLogic.fieldOf(k).label)} ${escapeHtml(this._num(e[k]))}</span>`).join("")}</div>`
    ).join("");
    // 未来の日付の記録は、手で入れた値を保存してあるが、分析には使わない（原値は見せる）
    const raw = r.override;
    const rawText = [raw.cycleDay !== null ? `Day ${raw.cycleDay}` : "", raw.phase ? SKIN_PHASE_LABELS[raw.phase] || "" : ""].filter(Boolean).join("・");
    const manual = r.source === "manual" ? `<p class="cond-note">周期Day・フェーズは、手で直した値を表示しています。</p>` : r.excluded && rawText ? `<p class="cond-note">手で入れた値（${escapeHtml(rawText)}）は保存してありますが、未来の日付のため分析には使いません。</p>` : "";
    const averages = SkinGraphLogic.METRICS.filter(([k]) => k !== "total")
      .map(([k, label]) => {
        const v = SkinGraphLogic.metric(e, k);
        return `<span>${label} ${v === null ? "—" : v}</span>`;
      })
      .join("");
    return `
      <button type="button" class="btn-text skin-back" data-skin-list-back>‹ 一覧にもどる</button>
      <section class="card skin-detail-card">
        <p class="card-title">${escapeHtml(e.date)}</p>
        ${this._msg ? `<p class="cond-msg" role="status">${escapeHtml(this._msg)}</p>` : ""}
        <div class="skin-hero"><div><small>肌スコア</small><b>${escapeHtml(this._num(e.total))}</b></div><div><small>肌年齢</small><b>${escapeHtml(this._num(e.skinAge))}</b></div></div>
        ${groups}
        <p class="skin-cycle"><span>${escapeHtml(this._cycleLine(e, r))}</span></p>
        <p class="cond-note">測定元：${escapeHtml(SkinSources.label(state, SkinSources.idOf(e)))}</p>
        ${manual}
        ${e.memo ? `<p class="cond-row-memo">メモ：${escapeHtml(e.memo)}</p>` : ""}
        <div class="cond-actions"><button type="button" class="btn-secondary" data-skin-edit ${this._ref(e)}${writable ? "" : " disabled"}>編集</button><button type="button" class="btn-text" data-skin-del ${this._ref(e)}${writable ? "" : " disabled"}>削除</button></div>
        <details class="bowel-details skin-more"><summary>画像と見比べる</summary>
          <div class="skin-shot" id="skin-shot" data-skin-drop>
            <p class="cond-note">スクショを一時的に表示します（保存しません）。画面を離れると消えます。</p>
            <button type="button" class="btn-secondary" data-skin-pick>画像を選ぶ</button>
            <input type="file" id="skin-file" accept="image/*" hidden />
            <div id="skin-shot-view"></div>
          </div>
        </details>
        <details class="bowel-details skin-more"><summary>平均でみる（構造・表面・ハリ）</summary>
          <div class="skin-vals">${averages}</div>
          <p class="cond-note">構造はシワ・キメ・弾力・毛穴、表面は水分・くすみ、ハリは上顔・下顔の平均です（値のある項目だけ）。シミはどの平均にも入りません。</p>
        </details>
      </section>`;
  },

  // ============ 操作 ============

  _scrollTo(y) {
    if (typeof window !== "undefined" && window.scrollTo) window.scrollTo(0, y);
  },

  _bind(root, state) {
    const click = (sel, fn) => root.querySelectorAll(sel).forEach((b) => b.addEventListener("click", () => fn(b)));
    click("[data-skin-back]", () => UI.switchScreen("records"));
    click("[data-skin-tab]", (b) => {
      this._saveDraft();
      this._view = b.dataset.skinTab === "list" || b.dataset.skinTab === "graph" ? b.dataset.skinTab : "input";
      this._msg = "";
      this.renderScreen(state);
    });
    if (this._view === "list") return this._bindList(root, state, click);
    if (this._view === "detail") return this._bindDetail(root, state, click);
    if (this._view === "graph") {
      let sub = SkinGraphUI.sub;
      return SkinGraphUI.bind(root, state, () => {
        this.renderScreen(state);
        if (SkinGraphUI.sub !== sub) this._scrollTo(0); // 画面が変わったときだけ上へ
        sub = SkinGraphUI.sub;
      });
    }
    // 貼り付け画面は ui-paste.js が受ける。スクショの貼り付け（画像）は結びつけない（文章の貼り付けと混ざるため）
    if (this._view === "paste") return typeof PasteUI !== "undefined" && PasteUI.bind("skin", root);
    this._bindInput(root, state, click);
  },

  _bindInput(root, state, click) {
    const el = (id) => document.getElementById(id);
    const refresh = () => {
      this._checkFormDate();
      const raw = this._readRaw();
      el("skin-cycle-text").textContent = this.cycleText(state, raw);
      el("skin-context").textContent = this.contextText(state, raw.date);
      el("skin-sameday").textContent = this.sameDayText(state, raw.date, this._editing ? this._editing.source.id : null);
      el("skin-stale").textContent = this.staleDateText(raw);
      el("skin-stale").hidden = !el("skin-stale").textContent;
    };
    this._refreshInput = refresh;
    root.querySelectorAll("[data-skin-value]").forEach((input) => {
      // 本人が日付を選んだら、自動で入れた日付の扱いをやめる（今日を選んだ場合は、自動と同じ扱い）
      const onValue = () => {
        // 「直す」の画面の日付は、置いてある新しい記録の扱いを変えない
        if (!this._editing && input === el("skin-date")) this._autoDate = input.value === this._today() ? input.value : null;
        refresh();
      };
      input.addEventListener("input", onValue);
      input.addEventListener("change", onValue);
    });
    click("[data-skin-ov-toggle]", () => {
      this._ovOpen = !el("skin-ov-box").hidden ? false : true;
      el("skin-ov-box").hidden = !this._ovOpen;
    });
    click("[data-skin-ov-reset]", () => {
      el("skin-ov-day").value = "";
      el("skin-ov-phase").value = "";
      this._ovOpen = false;
      el("skin-ov-box").hidden = true;
      refresh();
    });
    click("[data-skin-clear]", () => {
      this._draft = this._defaultDraft();
      this._ovOpen = false;
      this._msg = "";
      this._keepImageRender(state);
    });
    click("[data-skin-cancel-edit]", () => {
      this._editing = null;
      this._endEdit();
      this._view = this._detail ? "detail" : "list";
      this.renderScreen(state);
    });
    click("[data-skin-save]", () => this._save(state));
    click("[data-skin-paste]", () => this.openPaste());
    this._bindSources(root, state, click);
    this._bindImage(root);
  },

  // 入力欄だけを描き直す（画像の表示は、ここで一度手放さずに引き継ぐ）
  _keepImageRender(state) {
    const url = this._imageUrl;
    this._imageUrl = null; // renderScreen の中の revoke を避ける
    this.renderScreen(state);
    if (url) this._showImage(url);
  },

  _save(state) {
    const el = (id) => document.getElementById(id);
    const fail = (message) => {
      el("skin-error").textContent = message;
      el("skin-error").hidden = false;
    };
    el("skin-error").hidden = true;
    const parsed = SkinLogic.parseForm(this._readRaw());
    if (!parsed.ok) return fail(parsed.message);
    const editing = this._editing;
    const r = editing ? SkinLogic.edit(state, editing.source, parsed.input, this._now()) : SkinLogic.add(state, parsed.input, this._now());
    if (!r.ok) return fail(r.message); // 保存できなかったときは、記録を操作前に戻してある。入力した内容は残す
    this._msg = r.unchanged ? "変更はありません。" : `${this._md(r.entry.date)} の肌の記録を${editing ? "更新" : "保存"}しました。`;
    this._toast(this._msg);
    this._draft = null;
    this._ovOpen = false;
    if (editing) {
      this._editing = null;
      this._endEdit();
      this._detail = { id: String(r.entry.id), created: String(r.entry.createdAt || "") };
      this._view = "detail";
    }
    this.renderScreen(state); // 画像もここで手放す
  },

  _bindList(root, state, click) {
    const el = (id) => document.getElementById(id);
    const query = el("skin-query");
    if (query) {
      query.addEventListener("input", () => {
        this._query = query.value;
        this._rerenderList(state, "skin-query");
      });
    }
    const sort = el("skin-sort");
    if (sort) {
      sort.addEventListener("change", () => {
        this._sort = sort.value;
        this._rerenderList(state);
      });
    }
    click("[data-skin-row]", (b) => {
      const e = this._byRef(state, { id: b.dataset.skinId, created: b.dataset.created });
      if (!e) return this.renderScreen(state);
      this._listScroll = (typeof window !== "undefined" && window.scrollY) || 0;
      this._detail = { id: b.dataset.skinId, created: b.dataset.created };
      this._view = "detail";
      this._msg = "";
      this.renderScreen(state);
      this._scrollTo(0);
    });
  },

  _bindDetail(root, state, click) {
    click("[data-skin-list-back]", () => {
      this._view = "list";
      this._detail = null;
      this._msg = "";
      this.renderScreen(state); // 検索と並べ替えは保つ
      this._scrollTo(this._listScroll);
    });
    click("[data-skin-edit]", (b) => {
      const e = this._byRef(state, { id: b.dataset.skinId, created: b.dataset.created });
      if (!e) return this.renderScreen(state);
      // 新しい記録の入力途中は別に置いて、直し終わったら戻す
      if (!this._editing) this._newDraft = this._draft;
      this._editing = { source: RecordLogic.sourceOf(e) }; // 開いた時点の記録だけを直す
      this._draft = this._draftOf(e);
      this._ovOpen = !!(e.override && (e.override.cycleDay || e.override.phase));
      this._view = "input";
      this._msg = "";
      this.renderScreen(state);
      this._editing.original = this._readRaw(); // 画面に出た内容を基準にする（変えていなければ「入力中」にしない）
      this._scrollTo(0);
    });
    click("[data-skin-del]", (b) => this._confirmDelete(state, { id: b.dataset.skinId, created: b.dataset.created }));
    this._bindImage(root);
  },

  // 検索中の入力欄を作り直さないように、一覧の部分だけを差し替える
  _rerenderList(state, keepFocusId) {
    const root = document.getElementById("skin-screen-root");
    if (!root) return;
    root.innerHTML = this.screenHtml(state);
    this._bind(root, state);
    const f = keepFocusId && document.getElementById(keepFocusId);
    if (f && f.focus) {
      f.focus();
      if (f.setSelectionRange) f.setSelectionRange(f.value.length, f.value.length);
    }
  },

  _confirmDelete(state, ref) {
    const e = this._byRef(state, ref);
    if (!e) return this.renderScreen(state);
    const source = RecordLogic.sourceOf(e); // 確認を開いた時点の記録だけを消す
    UI.showModal(`
      <p class="modal-title">この肌の記録を削除します</p>
      <p class="modal-body">${escapeHtml(e.date)}${typeof e.total !== "number" ? "" : `（肌スコア ${escapeHtml(e.total)}）`}の記録だけが消えます。元に戻せません。</p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">やめる</button>
        <button class="btn-primary" id="skin-del-ok">削除する</button>
      </div>`);
    document.getElementById("skin-del-ok").addEventListener("click", () => {
      UI.hideModal();
      const r = SkinLogic.remove(state, source);
      this._msg = r.ok ? `${this._md(r.entry.date)} の記録を削除しました。` : r.message;
      if (r.ok) {
        this._detail = null;
        this._view = "list";
        // 直している途中の記録を消したときは、その続きは終える
        if (this._editing && String(this._editing.source.id) === ref.id) {
          this._editing = null;
          this._endEdit();
        }
      }
      this.renderScreen(state);
    });
  },

  // ============ スクショの一時表示（保存しない） ============

  _bindImage(root) {
    const file = document.getElementById("skin-file");
    const drop = document.getElementById("skin-shot");
    const pick = root.querySelectorAll("[data-skin-pick]")[0];
    if (pick && file) pick.addEventListener("click", () => file.click());
    if (file) file.addEventListener("change", () => this._takeFile(file.files && file.files[0]));
    if (drop) {
      drop.addEventListener("dragover", (e) => {
        e.preventDefault();
      });
      drop.addEventListener("drop", (e) => {
        e.preventDefault();
        this._takeFile(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
      });
    }
    this._unbindPaste();
    this._pasteHandler = (e) => {
      const items = (e.clipboardData && e.clipboardData.files) || [];
      const image = [...items].find((f) => f && /^image\//.test(f.type));
      if (!image) return; // 画像でない貼り付けは、そのまま入力欄に入る
      e.preventDefault();
      this._takeFile(image);
    };
    document.addEventListener("paste", this._pasteHandler);
  },

  _unbindPaste() {
    if (this._pasteHandler) document.removeEventListener("paste", this._pasteHandler);
    this._pasteHandler = null;
  },

  _takeFile(file) {
    if (!file || !/^image\//.test(file.type || "")) return;
    this._releaseImage();
    this._showImage(URL.createObjectURL(file));
  },

  _showImage(url) {
    const view = document.getElementById("skin-shot-view");
    if (!view) return URL.revokeObjectURL(url);
    this._imageUrl = url;
    view.innerHTML = "";
    const img = document.createElement("img");
    img.className = "skin-shot-img";
    img.alt = "見ながら入力するスクショ（保存されません）";
    img.src = url;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "btn-text";
    close.textContent = "画像を閉じる";
    close.addEventListener("click", () => this._releaseImage());
    view.appendChild(img);
    view.appendChild(close);
  },

  // 一時表示を終える。Blob URL を必ず手放す
  _releaseImage() {
    if (this._imageUrl) URL.revokeObjectURL(this._imageUrl);
    this._imageUrl = null;
    const view = typeof document !== "undefined" && document.getElementById ? document.getElementById("skin-shot-view") : null;
    if (view) view.innerHTML = "";
  },
};
