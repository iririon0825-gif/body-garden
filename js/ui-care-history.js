// Body Garden — ケアルーティンの画面（v36.7.4）。保存と読み取りは care-history-logic.js。
// - 毎日の入力は求めない。設定と変更日を記録し、休み・予定外の使用だけを足す
// - 表示するのは「予定」。実際に使ったかは記録しない
// - 説明は展開式。表示する文字列はすべて escapeHtml を通す

const CareUI = {
  _view: "plan", // "plan" | "event" | "items"
  _date: null, // 予定を見る日
  _draft: null, // 出来事の入力途中
  _itemDraft: null, // 商品の入力途中（source があれば編集）
  _msg: "",
  _historyAll: false,

  _now() {
    return new Date();
  },
  _today() {
    return RecordLogic.ymd(this._now());
  },

  // ============ 記録タブのカード ============

  renderRecords(state) {
    const el = document.getElementById("care-root");
    if (!el) return;
    const count = CareHistory.activeItems(state).length;
    el.innerHTML = `<section class="card care-card">
        <p class="card-title">ケアの記録</p>
        <p class="cond-note">${count ? `登録している商品 ${count}件` : "使っているスキンケアを登録できます。"}</p>
        <div class="cond-actions"><button type="button" class="btn-primary" data-care-open>ケアを開く</button></div>
      </section>`;
    el.querySelectorAll("[data-care-open]").forEach((b) => b.addEventListener("click", () => this.open()));
  },

  open() {
    this._msg = "";
    this._date = this._today();
    this._view = CareHistory.items(UI.state).length ? "plan" : "items";
    UI.switchScreen("care");
    if (typeof window !== "undefined" && window.scrollTo) window.scrollTo(0, 0);
  },

  // ============ 画面 ============

  renderScreen(state) {
    const el = document.getElementById("care-screen-root");
    if (!el) return;
    el.innerHTML = this.screenHtml(state);
    this._bind(el, state);
  },

  screenHtml(state) {
    const tab = (v, label) => `<button type="button" class="cond-tab${this._view === v ? " is-active" : ""}" data-care-tab="${v}" aria-pressed="${this._view === v}">${label}</button>`;
    const body = this._view === "event" ? this.eventHtml(state) : this._view === "items" ? this.itemsHtml(state) : this.planHtml(state);
    return `<button type="button" class="btn-text skin-back" data-care-back>‹ 記録にもどる</button>
      <div class="cond-tabs" role="group" aria-label="ケアの画面">${tab("plan", "予定")}${tab("event", "記録する")}${tab("items", "商品")}</div>
      ${this._msg ? `<p class="care-msg" role="status">${escapeHtml(this._msg)}</p>` : ""}
      ${Storage.readOnly ? `<p class="cond-note">いまは変更を保存できません（画面上部の案内を確認してください）。</p>` : ""}
      ${body}`;
  },

  _off() {
    return Storage.readOnly ? " disabled" : "";
  },
  _row(r, note, button) {
    return `<li class="care-row"><div><b>${escapeHtml(r.item.name)}</b><span class="cond-note">${escapeHtml(note)}</span></div>${button || ""}</li>`;
  },

  planHtml(state) {
    const date = this._date || this._today();
    const { rows, extra } = CareHistory.planFor(state, date);
    const L = CareHistory;
    const group = (slot) => {
      const list = rows.filter((r) => r.slot === slot);
      const added = extra.filter((r) => r.slot === slot);
      if (!list.length && !added.length) return "";
      const items = list.map((r) => {
        const usage = L.usageText(r);
        if (r.kind === "paused") return this._row(r, "中断中");
        if (r.skipped) return this._row(r, `この日は休み・${usage}`);
        if (r.kind === "off") return this._row(r, `今日は予定なし・${usage}`);
        const button = `<button type="button" class="btn-text" data-care-skip="${r.itemId}" data-slot="${escapeHtml(r.slot)}"${this._off()}>休み</button>`;
        return this._row(r, `${r.used ? "予定外の記録あり・" : ""}${usage}`, button);
      });
      items.push(...added.map((r) => this._row(r, "予定外に使った")));
      return `<p class="care-slot">${L.SLOT_LABELS[slot] || "時間帯の指定なし"}</p><ul class="care-list">${items.join("")}</ul>`;
    };
    const groups = ["am", "pm", "other", ""].map(group).join("");
    const history = L.history(state);
    const shown = this._historyAll ? history : history.slice(0, 8);
    const line = (e) => {
      const item = L.itemById(state, e.itemId);
      const setting = e.frequency || e.weekdays || e.timesPerWeek ? `・${L.usageText(e)}` : "";
      const feel = [e.dryness ? `乾燥 ${L.LEVEL_LABELS[e.dryness] || e.dryness}` : "", e.irritation ? `刺激 ${L.LEVEL_LABELS[e.irritation] || e.irritation}` : "", e.memo || ""].filter(Boolean).join("・");
      return `<li class="care-row"><div><b>${escapeHtml(e.date || "開始日不明")} ${escapeHtml(item ? item.name : "不明な商品")}</b>
          <span class="cond-note">${escapeHtml(`${L.SLOT_LABELS[e.slot] ? `${L.SLOT_LABELS[e.slot]}・` : ""}${L.TYPE_LABELS[e.type] || e.type}${setting}`)}${feel ? `<br />${escapeHtml(feel)}` : ""}</span></div>
          <button type="button" class="btn-text" data-care-remove="${e.id}"${this._off()}>削除</button></li>`;
    };
    return `<section class="card">
        <p class="card-title">使う予定</p>
        <label class="care-field">日付<input type="date" id="care-plan-date" value="${escapeHtml(date)}" /></label>
        ${groups || `<p class="cond-note">この日の予定はありません。「記録する」で開始を登録すると表示されます。</p>`}
        <details class="care-help"><summary>ⓘ 予定について</summary><p class="cond-note">登録した使い方から表示しています。実際に使ったかは記録しません。休んだ日や予定にない日に使ったときだけ残してください。</p></details>
      </section>
      <section class="card">
        <p class="card-title">これまでの記録</p>
        ${history.length ? `<ul class="care-list">${shown.map(line).join("")}</ul>` : `<p class="cond-note">まだ記録がありません。</p>`}
        ${history.length > 8 ? `<button type="button" class="btn-text" data-care-more>${this._historyAll ? "閉じる" : `すべて表示（${history.length}件）`}</button>` : ""}
      </section>`;
  },

  _emptyDraft() {
    return { itemId: "", type: "start", slot: "am", date: this._today(), unknownDate: false, pattern: "daily", weekdays: [], timesPerWeek: "3", dryness: "", irritation: "", memo: "" };
  },

  _options(map, selected, empty) {
    const opts = empty === undefined ? [] : [["", empty]];
    opts.push(...Object.entries(map));
    return opts.map(([v, label]) => `<option value="${escapeHtml(v)}"${v === selected ? " selected" : ""}>${escapeHtml(label)}</option>`).join("");
  },

  // 種類ごとに、出す欄を決める
  _shows(type) {
    return {
      setting: CareHistory.SETTING_TYPES.includes(type),
      allSlots: type === "pause" || type === "resume" || type === "stop" || type === "note",
      feel: type !== "skip",
      unknown: type === "start",
    };
  },

  eventHtml(state) {
    const items = CareHistory.activeItems(state);
    if (!items.length) return `<section class="card"><p class="cond-note">先に「商品」で、使っているスキンケアを登録してください。</p></section>`;
    const d = this._draft || (this._draft = this._emptyDraft());
    const show = this._shows(d.type);
    const slots = { am: "朝", pm: "夜", both: "朝と夜", other: "その他" };
    const patterns = { daily: "毎日", weekdays: "曜日を選ぶ", times: "週◯回（曜日は決めない）", as_needed: "必要なとき" };
    const itemMap = Object.fromEntries(items.map((i) => [String(i.id), i.name]));
    const days = CareHistory.WEEKDAYS.map((w, i) => `<label class="care-day"><input type="checkbox" data-care-day value="${i}"${d.weekdays.includes(i) ? " checked" : ""} /><span>${w}</span></label>`).join("");
    const times = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [String(n), `週${n}回`]));
    return `<section class="card">
        <p class="card-title">ケアを記録する</p>
        <label class="care-field">商品<select id="care-item">${this._options(itemMap, d.itemId, "選んでください")}</select></label>
        <label class="care-field">内容<select id="care-type">${this._options(CareHistory.TYPE_LABELS, d.type)}</select></label>
        <label class="care-field">時間帯<select id="care-slot">${this._options(slots, d.slot, show.allSlots ? "すべて" : undefined)}</select></label>
        <label class="care-field">日付<input type="date" id="care-date" value="${escapeHtml(d.date)}"${show.unknown && d.unknownDate ? " disabled" : ""} /></label>
        ${show.unknown ? `<label class="care-check"><input type="checkbox" id="care-unknown"${d.unknownDate ? " checked" : ""} /><span>前から使っている（開始日は不明）</span></label>` : ""}
        ${
          show.setting
            ? `<label class="care-field">使用頻度<select id="care-pattern">${this._options(patterns, d.pattern, d.type === "resume" ? "中断前と同じ" : undefined)}</select></label>
        ${d.pattern === "weekdays" ? `<div class="care-days" role="group" aria-label="使う曜日">${days}</div>` : ""}
        ${d.pattern === "times" ? `<label class="care-field">回数<select id="care-times">${this._options(times, d.timesPerWeek)}</select></label>` : ""}`
            : ""
        }
        ${
          show.feel
            ? `<div class="care-pair"><label class="care-field">乾燥<select id="care-dryness">${this._options(CareHistory.LEVEL_LABELS, d.dryness, "未入力")}</select></label>
        <label class="care-field">刺激<select id="care-irritation">${this._options(CareHistory.LEVEL_LABELS, d.irritation, "未入力")}</select></label></div>`
            : ""
        }
        <label class="care-field">メモ<textarea id="care-memo" rows="2">${escapeHtml(d.memo)}</textarea></label>
        <div class="cond-actions"><button type="button" class="btn-primary" data-care-save${this._off()}>記録する</button></div>
      </section>`;
  },

  itemsHtml(state) {
    const d = this._itemDraft || { source: null, name: "", category: "lotion", purpose: "", memo: "", watchKeys: [] };
    const watch = SKIN_FIELDS.map((f) => `<label class="care-check"><input type="checkbox" data-care-watch value="${f.key}"${d.watchKeys.includes(f.key) ? " checked" : ""} /><span>${escapeHtml(f.label)}</span></label>`).join("");
    const suggest = CareHistory.PURPOSE_SUGGESTIONS.map(([name, keys], n) => `<button type="button" class="btn-secondary care-suggest" data-care-suggest="${n}">${escapeHtml(name)}<small>${escapeHtml(keys.map((k) => SKIN_FIELDS.find((f) => f.key === k).label).join("・"))}</small></button>`).join("");
    const rows = CareHistory.items(state).map((i) => {
      const archived = i.status === "archived";
      const sub = [CareHistory.CATEGORY_LABELS[i.category] || i.category, archived ? "非表示" : "", i.purpose ? `目的：${i.purpose}` : "", CareHistory.watchLabels(i).length ? `観察：${CareHistory.watchLabels(i).join("・")}` : ""].filter(Boolean).join("・");
      return `<li class="care-row"><div><b>${escapeHtml(i.name)}</b><span class="cond-note">${escapeHtml(sub)}</span></div>
        <div class="care-row-actions"><button type="button" class="btn-text" data-care-edit="${i.id}"${this._off()}>編集</button><button type="button" class="btn-text" data-care-archive="${i.id}"${this._off()}>${archived ? "表示に戻す" : "非表示"}</button></div></li>`;
    });
    return `<section class="card">
        <p class="card-title">${d.source ? "商品を編集" : "商品を登録"}</p>
        <label class="care-field">商品名<input type="text" id="care-name" maxlength="${CareHistory.NAME_MAX}" value="${escapeHtml(d.name)}" /></label>
        <label class="care-field">カテゴリ<select id="care-category">${this._options(CareHistory.CATEGORY_LABELS, d.category)}</select></label>
        <label class="care-field">使う目的<input type="text" id="care-purpose" maxlength="${RecordLogic.MEMO_MAX}" value="${escapeHtml(d.purpose)}" /></label>
        <p class="cond-note">目的から指標の候補を選ぶ（任意・いくつでも）</p>
        <div class="care-pair">${suggest}</div>
        <p class="cond-note">観察する指標の候補です。商品の効果を示すものではありません。</p>
        <details class="care-help"${d.watchKeys.length ? " open" : ""}><summary>観察したい肌指標（任意）</summary><div class="care-pair">${watch}</div><p class="cond-note">観察したい指標のメモです。効果の判定には使いません。</p></details>
        <label class="care-field">メモ<textarea id="care-item-memo" rows="2">${escapeHtml(d.memo)}</textarea></label>
        <div class="cond-actions"><button type="button" class="btn-primary" data-care-item-save${this._off()}>${d.source ? "保存する" : "登録する"}</button>
        ${d.source ? `<button type="button" class="btn-text" data-care-item-cancel>やめる</button>` : ""}</div>
      </section>
      <section class="card">
        <p class="card-title">登録している商品</p>
        ${rows.length ? `<ul class="care-list">${rows.join("")}</ul>` : `<p class="cond-note">まだ登録がありません。</p>`}
      </section>`;
  },

  // ============ 操作 ============

  _read(el) {
    const v = (id, fallback) => {
      const x = el.querySelector("#" + id);
      return x ? x.value : fallback;
    };
    if (this._view === "event" && el.querySelector("#care-item")) {
      const d = this._draft;
      const unknown = el.querySelector("#care-unknown");
      this._draft = {
        itemId: v("care-item", d.itemId), type: v("care-type", d.type), slot: v("care-slot", d.slot), date: v("care-date", d.date),
        unknownDate: unknown ? unknown.checked : false, pattern: v("care-pattern", d.pattern),
        weekdays: el.querySelector("[data-care-day]") ? [...el.querySelectorAll("[data-care-day]:checked")].map((c) => Number(c.value)) : d.weekdays,
        timesPerWeek: v("care-times", d.timesPerWeek), dryness: v("care-dryness", ""), irritation: v("care-irritation", ""), memo: v("care-memo", d.memo),
      };
    }
    if (this._view === "items" && el.querySelector("#care-name")) {
      this._itemDraft = { source: this._itemDraft ? this._itemDraft.source : null, name: v("care-name", ""), category: v("care-category", "other"), purpose: v("care-purpose", ""), memo: v("care-item-memo", ""), watchKeys: [...el.querySelectorAll("[data-care-watch]:checked")].map((c) => c.value) };
    }
  },

  _done(state, result, message) {
    this._msg = result.ok ? message : result.message;
    this.renderScreen(state);
    if (typeof window !== "undefined" && window.scrollTo) window.scrollTo(0, 0);
    return result.ok;
  },

  _bind(el, state) {
    const on = (selector, event, fn) => el.querySelectorAll(selector).forEach((x) => x.addEventListener(event, () => fn(x)));
    on("[data-care-back]", "click", () => {
      this._read(el);
      UI.switchScreen("records");
    });
    on("[data-care-tab]", "click", (b) => {
      this._read(el);
      this._view = b.dataset.careTab;
      this._msg = "";
      this.renderScreen(state);
    });
    on("#care-plan-date", "change", (x) => {
      this._date = x.value || this._today();
      this.renderScreen(state);
    });
    on("[data-care-more]", "click", () => {
      this._historyAll = !this._historyAll;
      this.renderScreen(state);
    });
    on("[data-care-skip]", "click", (b) => {
      const r = CareHistory.addEvent(state, { itemId: Number(b.dataset.careSkip), type: "skip", slot: b.dataset.slot || "other", date: this._date }, this._now());
      this._done(state, r, "この日は休みにしました。取り消すときは、下の記録を削除してください。");
    });
    on("[data-care-remove]", "click", (b) => {
      const e = CareHistory.events(state).find((x) => x.id === Number(b.dataset.careRemove));
      if (!e || (typeof confirm === "function" && !confirm("この記録を削除しますか？"))) return;
      this._done(state, CareHistory.removeEvent(state, RecordLogic.sourceOf(e), this._now()), "削除しました。");
    });
    // 内容・頻度・「開始日不明」を変えたら、出す欄を変える（入力は残す）
    on("#care-type, #care-pattern, #care-unknown", "change", (x) => {
      this._read(el);
      const d = this._draft;
      if (x.id === "care-type") {
        const show = this._shows(d.type);
        if (show.allSlots) d.slot = "";
        else if (!d.slot) d.slot = "am";
        if (d.type === "resume") d.pattern = "";
        else if (show.setting && !d.pattern) d.pattern = "daily";
      }
      this.renderScreen(state);
    });
    on("[data-care-save]", "click", () => {
      this._read(el);
      const d = this._draft;
      const r = CareHistory.addEvent(state, { ...d, itemId: Number(d.itemId), date: d.type === "start" && d.unknownDate ? "" : d.date }, this._now());
      if (r.ok) this._draft = { ...this._emptyDraft(), itemId: d.itemId, date: d.date || this._today() };
      this._done(state, r, "記録しました。");
    });
    // 候補は足すだけ（手で選んだものは外さない）。入力中の内容を保つため、描き直さない
    on("[data-care-suggest]", "click", (b) => {
      const keys = CareHistory.PURPOSE_SUGGESTIONS[Number(b.dataset.careSuggest)][1];
      el.querySelectorAll("[data-care-watch]").forEach((c) => {
        if (keys.includes(c.value)) c.checked = true;
      });
      const details = el.querySelector(".care-help");
      if (details) details.open = true;
    });
    on("[data-care-item-save]", "click", () => {
      this._read(el);
      const d = this._itemDraft;
      const r = d.source ? CareHistory.editItem(state, d.source, d, this._now()) : CareHistory.addItem(state, d, this._now());
      if (r.ok) this._itemDraft = null;
      this._done(state, r, d.source ? "保存しました。" : "登録しました。「記録する」で開始を登録してください。");
    });
    on("[data-care-item-cancel]", "click", () => {
      this._itemDraft = null;
      this._msg = "";
      this.renderScreen(state);
    });
    const itemOf = (id) => CareHistory.itemById(state, Number(id));
    on("[data-care-edit]", "click", (b) => {
      const i = itemOf(b.dataset.careEdit);
      if (!i) return;
      this._itemDraft = { source: RecordLogic.sourceOf(i), name: i.name, category: i.category, purpose: i.purpose || "", memo: i.memo || "", watchKeys: Array.isArray(i.watchKeys) ? i.watchKeys.slice() : [] };
      this._msg = "";
      this.renderScreen(state);
      if (typeof window !== "undefined" && window.scrollTo) window.scrollTo(0, 0);
    });
    on("[data-care-archive]", "click", (b) => {
      const i = itemOf(b.dataset.careArchive);
      if (!i) return;
      this._read(el);
      const archive = i.status !== "archived";
      this._done(state, CareHistory.setArchived(state, RecordLogic.sourceOf(i), archive, this._now()), archive ? "非表示にしました。記録は残ります。" : "表示に戻しました。");
    });
  },
};
