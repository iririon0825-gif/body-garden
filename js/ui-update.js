// Body Garden — 更新の案内と、設定画面の「アプリの情報」。判定と流れは update-logic.js。
// 案内は専用の要素にする（保存の警告の帯 #readonly-banner とは互いに上書きしない）。
// 自動では再読み込みしない。保存していない入力がありそうなときは、必ず確認する。

const AppUpdateUI = {
  controller: null,

  // ---------- 保存していない入力の判定 ----------

  // 迷うときは「あり」にする（確認が1回増えるだけで、入力は失われない）
  hasUnsavedInput(doc) {
    const modal = doc.getElementById("modal-root");
    if (modal && !modal.hidden) return true;
    const active = doc.activeElement;
    if (active && this._isTextEntry(active)) return true;
    for (const el of doc.querySelectorAll("input, textarea, select")) {
      // 肌の入力欄は、下書きとして SkinUI.hasDraft が判定する（日付だけの変更は数えない）
      if (typeof SkinUI !== "undefined" && el.hasAttribute && el.hasAttribute("data-skin-value")) continue;
      if (this._changed(el)) return true;
    }
    // 画面の「まだ保存していません」の表示（.cond-unsaved。お知らせの文には、この名前を使わない）
    if (doc.querySelector(".cond-unsaved:not([hidden])")) return true;
    return this._hasDraft();
  },

  _isTextEntry(el) {
    const tag = el.tagName;
    if (tag === "TEXTAREA" || el.isContentEditable) return true;
    if (tag !== "INPUT") return false;
    return !["button", "submit", "reset", "checkbox", "radio", "file", "hidden", "range", "color"].includes(el.type);
  },

  // 描いたときの値から変わっているか（値が入っているだけでは「入力中」にしない）
  _changed(el) {
    if (["button", "submit", "reset", "file", "hidden"].includes(el.type)) return false;
    if (el.type === "checkbox" || el.type === "radio") return el.checked !== el.defaultChecked;
    if (el.tagName === "SELECT") {
      const opts = Array.from(el.options);
      if (!opts.length) return false;
      if (!el.multiple && !opts.some((o) => o.defaultSelected)) return el.selectedIndex > 0;
      return opts.some((o) => o.selected !== o.defaultSelected);
    }
    return el.value !== el.defaultValue;
  },

  // 入力欄の値に現れない、画面ごとの下書き
  _hasDraft() {
    if (typeof SkinUI !== "undefined" && SkinUI.hasDraft()) return true;
    if (typeof HealthUI !== "undefined" && HealthUI.hasDraft()) return true;
    if (typeof CompositionUI !== "undefined" && CompositionUI._draft && (CompositionUI._draft.text || CompositionUI._draft.parsed)) return true;
    if (typeof ConditionUI !== "undefined") {
      const n = ConditionUI._new;
      // 手で入れた時刻は、描き直すと欄の初期値になるので、下書きの印で判定する
      if (n && (n.level !== null || n.symptoms.length > 0 || n.comment || (n.timeAuto === false && n.time))) return true;
      if (ConditionUI._view === "edit" && ConditionUI._edit) return true;
    }
    if (typeof CycleUI !== "undefined" && CycleUI._view === "edit" && CycleUI._edit) return true;
    if (typeof RecordsUI !== "undefined" && RecordsUI._editingDate !== null) return true;
    // 過去データの移行の途中、照合レポートを書き出していない結果（黙って消さず、更新の前に確認を1回出す）
    if (typeof ImportUI !== "undefined" && ImportUI.hasDraft()) return true;
    // まとめて入力の途中（貼り付けた文章・編集中の確認・前の値の表示・上限で分けた残り・F2 の書き出し前。v36.5.1）
    if (typeof PasteUI !== "undefined" && PasteUI.hasDraft()) return true;
    if (typeof ProteinSettingsUI !== "undefined" && (ProteinSettingsUI._productForm || ProteinSettingsUI._foodForm)) return true;
    return this._settingsDraftChanged();
  },

  _settingsDraftChanged() {
    if (typeof SettingsUI === "undefined" || !SettingsUI._draft || typeof UI === "undefined" || !UI.state) return false;
    const pick = (d) =>
      JSON.stringify([
        ["heightCm", "startDate", "startWeight", "bmiMaintenanceAlert", "bmiLowerLine"].map((k) => d.profile[k]),
        d.goal1.type,
        d.goal1.value,
        d.goal2Enabled,
        d.goal2Enabled ? [d.goal2.type, d.goal2.value] : null,
      ]);
    return pick(SettingsUI._draft) !== pick(SettingsUI._buildDraft(UI.state));
  },

  // ---------- 表示（文字列を作るだけ） ----------

  noticeHtml(v) {
    if (!v.noticeVisible) return "";
    const btn = (id, label, cls) => `<button type="button" class="${cls}" data-update-act="${id}">${label}</button>`;
    const box = (text, buttons) => `<p class="update-notice-text">${text}</p><div class="update-notice-actions">${buttons}</div>`;
    if (v.phase === "applying") return box("更新を準備しています…", "");
    if (v.blockedNotice) return box("先にデータを書き出してください。", ""); // 破棄のボタンは出さない（v36.5）
    if (v.stuck) {
      return box("更新が反映されません。アプリを一度終了して、開き直してください。ホーム画面のアイコンは削除しないでください。", btn("later", "閉じる", "btn-secondary"));
    }
    if (v.phase === "confirm") {
      return box("保存していない入力があるようです。更新すると、その入力は消えます。", btn("cancel", "やめる", "btn-primary") + btn("force", "入力を破棄して更新", "btn-secondary"));
    }
    const head = v.mixed ? "アプリのファイルが揃っていません。" : `新しいバージョン（v${escapeHtml(v.latest)}）があります。`;
    const note = v.error
      ? this._errorText(v.error)
      : v.attempts > 0
      ? "前回の更新が反映されていません。もう一度お試しください。"
      : "入力中の内容は、保存してから更新してください。";
    return box(`${head}<br />${note}`, btn("apply", "更新する", "btn-primary") + btn("later", "あとで", "btn-secondary"));
  },

  _errorText(error) {
    return error === "install"
      ? "更新の準備ができませんでした。通信の良い場所で、もう一度お試しください。"
      : "通信できないため、更新できません。通信できる場所で、もう一度お試しください。";
  },

  _statusText(v) {
    if (v.phase === "checking") return "確認しています…";
    if (v.phase === "applying") return "更新を準備しています…";
    if (v.blockedNotice) return "先にデータを書き出してください。";
    if (v.error) return this._errorText(v.error);
    if (v.result === "offline") return "オフラインのため、確認できませんでした。";
    if (v.result === "failed") return "確認できませんでした。時間をおいて、もう一度お試しください。";
    if (v.stuck) return "更新が反映されません。アプリを一度終了して、開き直してください。";
    if (v.available) return v.mixed ? "アプリのファイルが揃っていません。更新してください。" : "新しいバージョンがあります。";
    if (v.result === "latest") return "最新版です。";
    return "";
  },

  cardInnerHtml(v) {
    const p = (n) => String(n).padStart(2, "0");
    let when = "";
    if (v.checkedAt !== null) {
      const d = new Date(v.checkedAt);
      when = `<p class="backup-meta">最後に確認：${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}</p>`;
    }
    const busy = v.phase === "checking" || v.phase === "applying";
    return `
      <p class="card-title">${typeof UI !== "undefined" ? UI.lineIcon("settings") : ""}アプリの情報</p>
      <p class="update-version">現在のバージョン：<strong>v${escapeHtml(v.current)}</strong></p>
      <p class="backup-meta">公開中のバージョン：${v.latest ? "v" + escapeHtml(v.latest) : "未確認"}</p>
      <p class="backup-meta" role="status">${this._statusText(v)}</p>
      ${when}
      <div class="backup-actions">
        <button type="button" class="btn-secondary" data-update-act="check" ${busy ? "disabled" : ""}>更新を確認</button>
        ${v.available && !v.stuck ? `<button type="button" class="btn-primary" data-update-act="apply" ${busy ? "disabled" : ""}>更新する</button>` : ""}
      </div>
      <p class="backup-note">更新しても、記録とバックアップの設定は変わりません。ホーム画面のアイコンを削除する必要はありません。</p>`;
  },

  // ---------- 画面への反映 ----------

  render(v) {
    let notice = document.getElementById("update-notice");
    const html = this.noticeHtml(v);
    if (!html) {
      if (notice) notice.remove();
    } else {
      if (!notice) {
        notice = document.createElement("div");
        notice.id = "update-notice";
        notice.className = "update-notice";
        notice.setAttribute("role", "status");
        notice.addEventListener("click", (e) => this._onClick(e));
        document.body.appendChild(notice);
      }
      if (notice.innerHTML !== html) notice.innerHTML = html;
    }
    const root = document.getElementById("update-root");
    if (root) root.innerHTML = `<section class="card update-card">${this.cardInnerHtml(v)}</section>`;
  },

  _onClick(e) {
    const el = e.target.closest("[data-update-act]");
    if (!el || el.disabled) return;
    const act = el.dataset.updateAct;
    if (act === "check") this.controller.check({ manual: true });
    else if (act === "apply") this.controller.apply();
    else if (act === "force") this.controller.apply({ force: true });
    else if (act === "later") this.controller.later();
    else if (act === "cancel") this.controller.cancelConfirm();
  },

  // 起動時に一度だけ呼ぶ
  init() {
    const meta = document.querySelector('meta[name="app-version"]');
    this.controller = UpdateLogic.createController({
      current: APP_VERSION,
      pageVersion: meta ? meta.getAttribute("content") : null,
      fetchText: async (url) => {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      },
      isOnline: () => navigator.onLine !== false,
      now: () => Date.now(),
      getRegistration: async () => ("serviceWorker" in navigator ? navigator.serviceWorker.getRegistration() : null),
      reload: () => location.reload(),
      session: {
        getItem: (k) => sessionStorage.getItem(k),
        setItem: (k, v) => sessionStorage.setItem(k, v),
        removeItem: (k) => sessionStorage.removeItem(k),
      },
      isEditing: () => this.hasUnsavedInput(document),
      // 保存データを確かめられない間（過去データの移行の失敗 F3）は、書き出しが済むまで再読み込みしない
      isBlocked: () => typeof ImportUI !== "undefined" && ImportUI.isUpdateBlocked(),
      onChange: (v) => this.render(v),
    });

    const root = document.getElementById("update-root");
    if (root) root.addEventListener("click", (e) => this._onClick(e));
    this.render(this.controller.view());

    const auto = () => this.controller.check();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") auto();
    });
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) auto();
    });
    window.addEventListener("online", auto);
    auto();
  },
};
