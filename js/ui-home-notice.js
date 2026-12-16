// Body Garden — HOME の知らせ（v35.4）
// 異常があるときだけ、HOME の最上部に細い知らせを出す。正常なときは何も足さない（HOME の配置は変わらない）。
// 詳細と解決の操作は設定画面に置き、そこの「確認した」で HOME の知らせだけを閉じる。
// 閉じた記録は表示にしか使わない。上書き保護・自動送信の停止・保存データには影響しない。

const HomeNotice = {
  // 保存データを読み込めなかった知らせを、本人が確認した控え（退避した時刻）
  DATA_SEEN_KEY: "bodyGarden.meta.notice.corruptedSeen",

  TEXT: {
    backup: "Google Sheetsへのバックアップが止まっています",
    data: "保存データを読み込めず、初期状態で開きました",
  },

  // バックアップが止まっている異常。id は「どの異常か」で、変われば新しい知らせになる
  backupIssue() {
    if (typeof SheetsSync === "undefined" || !SheetsSync._active()) return null;
    const c = SheetsSync.conflictInfo();
    let id = null;
    if (c) id = `${c.code}:${c.replaceToken}`;
    else {
      const err = SheetsSync._readJson(SheetsSync.META.errorInfo);
      if (err && err.code === "unknown_schema_floor") id = err.code; // 管理側の対応が必要（置き換えできない）
    }
    if (id === null) return null;
    return { id, conflict: !!c, seen: SheetsSync._get(SheetsSync.META.noticeSeen) === id };
  },

  // 読み込めなかった保存データの控え（storage.js が退避する）があるか。いちばん新しいものを返す
  dataIssue() {
    const prefix = `${STORAGE_KEY}.corrupted.`;
    let latest = 0;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k === null || !k.startsWith(prefix)) continue;
        const at = Number(k.slice(prefix.length));
        if (Number.isFinite(at) && at > latest) latest = at;
      }
      if (latest === 0) return null;
      return { at: latest, seen: Number(localStorage.getItem(this.DATA_SEEN_KEY)) >= latest };
    } catch (_) {
      return null;
    }
  },

  // HOME に出す知らせ（未確認の異常だけ）
  items() {
    const out = [];
    const data = this.dataIssue();
    if (data && !data.seen) out.push({ kind: "data", text: this.TEXT.data, target: "data-notice" });
    const backup = this.backupIssue();
    if (backup && !backup.seen) out.push({ kind: "backup", text: this.TEXT.backup, target: "sheets-sync-box" });
    return out;
  },

  html(items) {
    return items
      .map((n) => `<button type="button" class="home-notice" data-home-notice="${n.target}"><span>${n.text}</span><span class="home-notice-go">設定で確認</span></button>`)
      .join("");
  },

  // HOME の知らせを描き直す。異常が無ければ、要素そのものを置かない
  update() {
    if (typeof SheetsSync !== "undefined") SheetsSync.onNotice = () => this.update();
    const home = document.querySelector('[data-screen="home"]');
    if (!home) return;
    const old = home.querySelector("#home-notices");
    const items = this.items();
    if (old) old.remove();
    if (items.length === 0) return;
    const box = document.createElement("div");
    box.id = "home-notices";
    box.className = "home-notices";
    box.setAttribute("role", "status");
    box.innerHTML = this.html(items);
    home.insertBefore(box, home.firstChild);
    box.querySelectorAll("[data-home-notice]").forEach((btn) => btn.addEventListener("click", () => this.open(btn.dataset.homeNotice)));
  },

  open(targetId) {
    UI.switchScreen("settings");
    const el = document.getElementById(targetId);
    if (el) el.scrollIntoView({ block: "start" });
  },

  // 「確認した」。HOME の知らせを閉じるだけ
  dismiss(kind) {
    if (kind === "data") {
      const data = this.dataIssue();
      if (!data) return;
      try {
        localStorage.setItem(this.DATA_SEEN_KEY, String(data.at));
      } catch (_) {
        // 書けなければ、知らせは出たまま
      }
    } else {
      const backup = this.backupIssue();
      if (backup) SheetsSync._set(SheetsSync.META.noticeSeen, backup.id);
    }
  },

  // 設定画面に残す、保存データの異常の説明（確認した後も残す）
  dataDetailHtml() {
    const data = this.dataIssue();
    if (!data) return "";
    const when = typeof BackupUI !== "undefined" ? BackupUI._fmtTs(new Date(data.at).toISOString()) : new Date(data.at).toISOString();
    return `
        <div class="backup-pre" id="data-notice">
          <p class="backup-note"><strong>保存データを読み込めなかったことがあります</strong>（${escapeHtml(when)}）</p>
          <p class="backup-meta">そのとき、アプリは初期状態で開きました。読み込めなかったデータは消さずに、この端末の中に控えを残しています。
            記録が足りないときは、書き出したJSONから復元してください。</p>
          ${data.seen ? '<p class="backup-meta">HOMEの知らせは閉じています。</p>' : '<div class="backup-actions"><button class="btn-text" id="data-notice-seen">確認した（HOMEの知らせを閉じる）</button></div>'}
        </div>`;
  },

  bindDataDetail(rerender) {
    const btn = document.getElementById("data-notice-seen");
    if (btn) {
      btn.addEventListener("click", () => {
        this.dismiss("data");
        rerender();
      });
    }
  },
};
