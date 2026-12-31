// Body Garden — 設定画面の「データのバックアップ」カード（書き出し・復元・復元前に戻す）
// 検証・保存は backup.js。ここは画面と操作の流れだけを担当する。
// 取り込んだデータが画面に出る前に backup.js で形式を検証済みだが、表示する文字列は必ず escapeHtml を通す。

const BackupUI = {
  COUNT_LABELS: {
    dailyRecords: "体重の記録",
    proteinEntries: "Proteinの記録",
    conditionEntries: "体調の記録",
    cycleEntries: "月経の記録",
    injections: "注射",
    proteinProducts: "ホエイ商品",
    registeredFoods: "登録食品",
    stockProducts: "薬剤名",
    stockOrders: "在庫の注文",
    stockAdjustments: "在庫の調整",
    bowelEntries: "排便の記録",
    dayMarks: "「なし」の宣言",
    placentaEntries: "プラセンタの記録",
    skinEntries: "肌の記録",
    careItems: "ケア商品",
    careEvents: "ケアの出来事",
    measureSources: "肌の測定元",
  },

  render(state) {
    const el = document.getElementById("backup-root");
    if (!el) return;
    const last = Backup.getLastBackupAt();
    const pre = Backup.preRestoreInfo();
    const reminder = Backup.backupReminder(state, last);

    el.innerHTML = `
      <section class="card backup-card">
        <p class="card-title">${UI.lineIcon("settings")}データのバックアップ</p>
        <p class="backup-note">
          記録はこの端末のブラウザ内だけに保存されています。機種変更やブラウザのデータ削除に備えて、
          ときどきファイルへ書き出してください。<strong>外部ファイルへの書き出しが基本の保護です。</strong><br />
          書き出し後は「ファイル」アプリで保存を確認してください。
        </p>
        <p class="backup-note">健診・検査の記録は、このバックアップと Google Sheets に含まれません。健診の画面で別に書き出してください。</p>
        ${typeof HomeNotice !== "undefined" ? HomeNotice.dataDetailHtml() : ""}
        <div class="backup-actions">
          <button class="btn-primary" id="backup-export-btn">バックアップを書き出す</button>
          <button class="btn-secondary" id="backup-import-btn">バックアップから復元</button>
        </div>
        <input type="file" id="backup-file-input" accept=".json,application/json,text/plain" hidden />
        <p class="backup-meta" id="backup-status" role="status">${
          last ? `最後に書き出し操作をした日時：${escapeHtml(this._fmtTs(last))}` : "まだ書き出していません。"
        }</p>
        ${
          reminder.due
            ? `<p class="backup-note backup-reminder" role="status">${
                reminder.basis === "lastBackup"
                  ? "最後の書き出し操作から7日以上たっています。外部バックアップを新しく作っておくと安心です。"
                  : "利用開始から7日以上たっています。まだ外部バックアップを書き出していない場合は、作っておくと安心です。"
              }</p>`
            : ""
        }
        <div class="backup-subactions">
          <button class="btn-text" id="backup-copy-btn">テキストでコピー</button>
          <button class="btn-text" id="backup-paste-btn">テキストを貼り付けて復元</button>
        </div>
        ${typeof SheetsSyncUI !== "undefined" ? SheetsSyncUI.html() : ""}
        ${this._storageUsageHtml()}
        ${
          pre
            ? `<div class="backup-pre">
                 <p class="backup-meta">直前の復元の前のデータを、補助としてこのブラウザ内に1件だけ残しています${
                   pre.savedAt ? `（${escapeHtml(this._fmtTs(pre.savedAt))}）` : ""
                 }。ブラウザのデータを消すと、これも消えます。</p>
                 <button class="btn-text" id="backup-rollback-btn">復元前のデータに戻す</button>
               </div>`
            : ""
        }
      </section>
    `;

    document.getElementById("backup-export-btn").addEventListener("click", () => this._export());
    document.getElementById("backup-copy-btn").addEventListener("click", () => this._copyText());
    document.getElementById("backup-import-btn").addEventListener("click", () => {
      document.getElementById("backup-file-input").click();
    });
    document.getElementById("backup-file-input").addEventListener("change", (e) => this._onFileChosen(e.target));
    document.getElementById("backup-paste-btn").addEventListener("click", () => this._showPasteModal());
    const rb = document.getElementById("backup-rollback-btn");
    if (rb) rb.addEventListener("click", () => this._confirmRollback());
    if (typeof SheetsSyncUI !== "undefined") SheetsSyncUI.bind();
    if (typeof HomeNotice !== "undefined") HomeNotice.bindDataDetail(() => this.render(state));
  },

  // ---------- 保存容量の表示（v35.4。読み取りだけで、何も書き換えない） ----------

  STORAGE_LIMIT_CHARS: 5000000, // ブラウザの保存領域の上限の目安（文字数）

  // この端末のブラウザの保存領域の使用量（文字数）。同じサイトの他のアプリの分も合算する（上限を分け合うため）
  storageUsage(storage) {
    const out = { state: 0, preMigration: 0, preRestore: 0, corrupted: 0, health: 0, healthPre: 0, healthV1: 0, otherBodyGarden: 0, otherApps: 0, total: 0 };
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k === null) continue;
      const n = k.length + (storage.getItem(k) || "").length;
      let group = "otherApps";
      if (k === STORAGE_KEY) group = "state";
      else if (k.startsWith(`${STORAGE_KEY}.preMigration.`)) group = "preMigration";
      else if (k === Backup.PRE_RESTORE_KEY || k === Backup.PRE_RESTORE_AT_KEY) group = "preRestore";
      else if (k.startsWith(`${STORAGE_KEY}.corrupted.`)) group = "corrupted";
      else if (k.startsWith("bodyGarden")) group = "otherBodyGarden";
      else if (k === "bgHealth.state") group = "health";
      else if (k === "bgHealth.state.preRestore") group = "healthPre";
      else if (k === "bgHealth.state.preSchema2" || k.startsWith("bgHealth.state.preSchema2.")) group = "healthV1";
      out[group] += n;
      out.total += n;
    }
    return out;
  },

  _storageUsageHtml() {
    let u;
    try {
      u = this.storageUsage(localStorage);
    } catch (_) {
      return "";
    }
    const n = (v) => `${v.toLocaleString("ja-JP")} 文字`;
    const rows = [
      ["記録の本体", u.state],
      ["データ形式の更新前の控え", u.preMigration],
      ["復元前の控え", u.preRestore],
      ["読み込めなかったデータの控え", u.corrupted],
      ["Body Gardenの設定など", u.otherBodyGarden],
      ["健診の記録", u.health],
      ["健診の復元前の控え", u.healthPre],
      ["健診の形式更新前の控え", u.healthV1],
      ["同じサイトの他のアプリ", u.otherApps],
    ]
      .filter(([, v]) => v > 0)
      .map(([label, v]) => `<tr><th scope="row">${label}</th><td>${n(v)}</td></tr>`)
      .join("");
    const pct = Math.round((u.total / this.STORAGE_LIMIT_CHARS) * 100);
    return `
        <details class="storage-usage">
          <summary class="backup-meta">この端末の保存容量：${n(u.total)}（上限の目安の${pct < 1 ? "1%未満" : `約${pct}%`}）</summary>
          <table class="backup-compare"><tbody>${rows}</tbody></table>
          <p class="backup-meta">上限はおよそ500万文字が目安で、端末やブラウザによって違います。ここでは読み取るだけで、何も消しません。</p>
        </details>`;
  },

  // 保存データが新しい版のとき、通常画面の代わりに出す案内。保存データには一切触れない。
  // 「保存データをそのまま書き出す」で、生のJSONを退避できる（他の端末・新しい版のアプリで使うため）。
  showNewerSchemaScreen() {
    this._showBlockedScreen(
      "アプリの更新が必要です",
      "この端末の記録は、より新しいバージョンのBody Gardenで作成されています。データを守るため、このバージョンでは画面を開かず、何も書き込みません。アプリを最新版に更新してから開いてください。"
    );
  },

  // データ形式の更新に失敗したときの案内。保存データには一切触れない
  showMigrationFailedScreen() {
    this._showBlockedScreen(
      "データ形式の更新に失敗しました",
      "記録は変更せず、そのまま残しています。データを守るため、画面を開かず、何も書き込みません。下のボタンで保存データを書き出してから、アプリを再読み込みしてください。繰り返す場合は、書き出したファイルを保管したまま、このアプリの操作を控えてください。"
    );
  },

  _showBlockedScreen(title, body) {
    document.querySelectorAll("main, nav.bottom-nav").forEach((el) => (el.hidden = true));
    const box = document.createElement("div");
    box.className = "newer-schema-screen";
    box.innerHTML = `
      <section class="card">
        <p class="card-title">${UI.lineIcon("settings")}${escapeHtml(title)}</p>
        <p class="backup-note">${escapeHtml(body)}</p>
        <div class="backup-actions">
          <button class="btn-secondary" id="newer-raw-export-btn">保存データをそのまま書き出す</button>
          <button class="btn-secondary" id="health-raw-export-btn">健診データを書き出す</button>
        </div>
        <p class="backup-meta" id="newer-raw-status" role="status"></p>
      </section>`;
    document.body.insertBefore(box, document.getElementById("modal-root"));
    // 本体の画面を開けないときも、健診データ（別のキー）は書き出せる
    const health = document.getElementById("health-raw-export-btn");
    if (health && typeof HealthUI !== "undefined") health.addEventListener("click", () => HealthUI._exportRaw());
    document.getElementById("newer-raw-export-btn").addEventListener("click", () => {
      const status = document.getElementById("newer-raw-status");
      try {
        // 中身は検証せず、新しい版のアプリが読み込める包み（envelope）に入れて書き出す
        const raw = Backup.wrapRaw(localStorage.getItem(STORAGE_KEY) || "");
        const p = (n) => String(n).padStart(2, "0");
        const d = new Date();
        const name = `body-garden-raw-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`;
        const url = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        status.textContent = `ダウンロードを開始しました（${name}）。保存先にファイルがあることを確認してください。`;
      } catch (_) {
        status.textContent = "書き出せませんでした。";
      }
    });
  },

  BANNER_MESSAGES: {
    newerSchema: "このデータは、より新しいバージョンのアプリで作成されています。データを守るため、このアプリでは変更を保存しません。アプリを更新してください。",
    migrationFailed: "データ形式の更新に失敗したため、変更を保存しません（元のデータは変更していません）。",
    preMigrationBackupFailed: "保存領域の不足などで、データ形式の更新前の控えを作れなかったため、更新を止め、変更を保存しません（元のデータは変更していません）。設定タブでバックアップを書き出し、「この端末の保存容量」を確認してください。空きができたら、再読み込みすると更新をやり直します。",
    migrationSaveFailed: "保存領域の不足などで、データ形式の更新を保存できませんでした。変更は保存しません（元のデータは残っています）。設定タブでバックアップを書き出し、「この端末の保存容量」を確認してください。",
    corruptBackupFailed: "保存データを読み込めず、その退避もできなかったため、変更を保存しません（元のデータは消していません）。ブラウザの保存領域に空きを作ってから、再読み込みしてください。",
    staleTab: "他のタブでデータが更新されました。上書きを防ぐため、このタブでは変更を保存しません。再読み込みしてください。",
    saveFailed: "保存できませんでした（保存領域の不足など）。直近の変更が残っていない可能性があります。バックアップを書き出してください。",
    restoreFailedUnknown: "復元処理のあと、保存状態を安全に確認できませんでした。上書きを防ぐため、この画面では変更を保存しません。外部バックアップを確認してください。",
    stateMismatch: "保存済みの内容と、画面の内容が違います。上書きを防ぐため、この画面では変更を保存しません。画面の内容を書き出してから、再読み込みしてください。",
    importFailedUnknown: "記録の取り込み・登録（取り消し）のあと、保存データを確かめられませんでした。上書きを防ぐため、この画面では変更を保存しません。先にデータを書き出してください。アプリを閉じないでください。",
  },

  // 保存しない状態（読み取り専用）や、保存に失敗したことを知らせる帯。更新の案内は ui-update.js
  showBanner(kind) {
    let banner = document.getElementById("readonly-banner");
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "readonly-banner";
      banner.className = "readonly-banner";
      banner.setAttribute("role", "status");
      document.body.insertBefore(banner, document.body.firstChild);
    }
    banner.textContent = this.BANNER_MESSAGES[kind] || "データを守るため、変更を保存しません。";
  },

  showReadOnlyBannerIfNeeded() {
    if (Storage.readOnly) this.showBanner(Storage.readOnlyReason);
  },

  // 起動時に一度だけ呼ぶ: 保存の失敗・他タブの更新を検知して帯を出す
  watchStorage() {
    Storage.onProblem = (kind) => this.showBanner(kind);
    window.addEventListener("storage", (e) => {
      // 他のタブがこのデータを書き換えた（key=null は clear）。古い画面のまま保存して巻き戻さない
      if (e.storageArea === localStorage && (e.key === null || e.key === STORAGE_KEY) && !Storage.readOnly) {
        Storage.readOnly = true;
        Storage.readOnlyReason = "staleTab";
        this.showBanner("staleTab");
      }
    });
  },

  // ---------- 書き出し ----------

  // 書き出した内容が、復元のときの検証を通らない場合の警告（書き出せても、復元できないデータを見逃さない）
  _selfCheckNote(check) {
    if (!check || check.ok) return "";
    const detail = (check.details || []).slice(0, 2).join(" ／ ");
    return ` ⚠ 注意：このデータは復元時の検証を通りません（${check.message}${detail ? " " + detail : ""}）。復元できない可能性があるため、内容を確認してください。`;
  },

  _exportResultText(r) {
    if (!r || !r.ok) return "";
    if (r.method === "share") {
      return `共有先への受け渡し操作が完了しました（${r.fileName}）。Body Gardenでは「ファイル」アプリ等への保存完了までは確認できません。保存先にファイルがあることを確認してください。`;
    }
    return `ダウンロードを開始しました（${r.fileName}）。Body Gardenでは端末への保存完了までは確認できません。保存先にファイルがあることを確認してください。`;
  },

  async _export() {
    if (this._exporting) return; // 共有シート表示中の二重タップを防ぐ
    this._exporting = true;
    const btn = document.getElementById("backup-export-btn");
    if (btn) btn.disabled = true;
    const status = document.getElementById("backup-status");
    try {
      const r = await Backup.exportFile(UI.state);
      if (r.cancelled) {
        status.textContent = "書き出しをキャンセルしました。";
      } else {
        status.textContent = `${this._exportResultText(r)} 最後に書き出し操作をした日時：${this._fmtTs(Backup.getLastBackupAt())}${this._selfCheckNote(r.selfCheck)}`;
      }
    } catch (e) {
      console.error("[BodyGarden] 書き出し失敗", e);
      status.textContent = "書き出しに失敗しました。「テキストでコピー」もお試しください。";
    } finally {
      this._exporting = false;
      if (btn) btn.disabled = false;
    }
  },

  async _copyText() {
    const status = document.getElementById("backup-status");
    const text = Backup.serialize(UI.state);
    const note = this._selfCheckNote(Backup.selfCheck(text));
    try {
      await navigator.clipboard.writeText(text);
      Backup.setLastBackupAt(new Date().toISOString());
      status.textContent = `バックアップをクリップボードへコピーしました。メモ等に貼り付けて保管してください。${note}`;
    } catch (_) {
      // クリップボードが使えない環境では、全選択済みの欄に出す
      this._showTextModal(text);
    }
  },

  _showTextModal(text) {
    UI.showModal(`
      <p class="modal-title">バックアップ（テキスト）</p>
      <p class="modal-body">下の欄をすべて選択してコピーし、メモ等に貼り付けて保管してください。</p>
      <textarea class="backup-textarea" id="backup-text-out" readonly>${escapeHtml(text)}</textarea>
      <div class="modal-actions">
        <button class="btn-primary" id="backup-text-close">閉じる</button>
      </div>`);
    const ta = document.getElementById("backup-text-out");
    ta.focus();
    ta.select();
    document.getElementById("backup-text-close").addEventListener("click", () => {
      UI.hideModal();
      this.render(UI.state);
    });
  },

  // ---------- 読み込み ----------

  async _onFileChosen(input) {
    const file = input.files && input.files[0];
    input.value = ""; // 同じファイルをもう一度選べるようにする
    if (!file) return;
    if (file.size > Backup.MAX_BYTES) {
      return this._showError({ message: "ファイルが大きすぎます（上限5MB）。Body Gardenのバックアップではない可能性があります。", details: [] });
    }
    let text;
    try {
      text = await file.text();
    } catch (_) {
      return this._showError({ message: "ファイルを読み込めませんでした。", details: [] });
    }
    this._handleText(text);
  },

  _showPasteModal() {
    UI.showModal(`
      <p class="modal-title">テキストを貼り付けて復元</p>
      <p class="modal-body">書き出したバックアップの内容をすべて貼り付けてください。内容を確認してから、置き換えるかどうかをお聞きします。</p>
      <textarea class="backup-textarea" id="backup-text-in" placeholder="ここに貼り付け"></textarea>
      <div class="modal-actions">
        <button class="btn-secondary" id="backup-paste-cancel">キャンセル</button>
        <button class="btn-primary" id="backup-paste-check">内容を確認する</button>
      </div>`);
    document.getElementById("backup-paste-cancel").addEventListener("click", () => UI.hideModal());
    document.getElementById("backup-paste-check").addEventListener("click", () => {
      const text = document.getElementById("backup-text-in").value;
      this._handleText(text);
    });
  },

  _handleText(text) {
    let result;
    try {
      result = Backup.parse(text, UI.state); // ここまで localStorage は一切変更しない
    } catch (e) {
      console.error("[BodyGarden] バックアップの検証中にエラー", e);
      result = { ok: false, message: "読み込み中に予期しないエラーが起きました。", details: [] };
    }
    if (!result.ok) return this._showError(result);
    this._showConfirm(result);
  },

  // reassure=false は「何も変えていない」と言い切れない場合（ロールバック失敗など）
  _showError(result, reassure = true) {
    const details = (result.details || []).map((d) => `<li>${escapeHtml(d)}</li>`).join("");
    UI.showModal(`
      <p class="modal-title">${reassure ? "読み込めませんでした" : "処理できませんでした"}</p>
      <p class="modal-body">${escapeHtml(result.message)}</p>
      ${details ? `<ul class="backup-list">${details}</ul>` : ""}
      ${reassure ? `<p class="modal-body backup-reassure">現在のデータは変更していません。</p>` : ""}
      <div class="modal-actions">
        <button class="btn-primary" id="backup-error-close">閉じる</button>
      </div>`);
    document.getElementById("backup-error-close").addEventListener("click", () => UI.hideModal());
  },

  _showConfirm(result) {
    const s = result.summary;
    const rows = Backup.COUNT_KEYS.map((k) => {
      // dailyRecords は体組成・メモだけの日も含むので、体重の記録は体重が入っている日の数で出す
      const cur = k === "dailyRecords" && s.weightDays ? s.weightDays.current : s.current ? s.current[k] : null;
      const inc = k === "dailyRecords" && s.weightDays ? s.weightDays.incoming : s.incoming[k];
      return `<tr><th scope="row">${this.COUNT_LABELS[k]}</th><td>${cur === null ? "—" : cur} 件</td><td>${inc} 件</td></tr>`;
    }).join("") + `<tr><th scope="row">体組成のある日</th><td>${s.compositionDays && s.compositionDays.current !== null ? s.compositionDays.current : "—"} 日</td><td>${s.compositionDays ? s.compositionDays.incoming : 0} 日</td></tr>`;
    const warnings = result.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("");
    const exported = result.envelope.exportedAt ? this._fmtTs(result.envelope.exportedAt) : "不明";
    const repCur = s.representative && s.representative.current;
    const repInc = s.representative && s.representative.incoming;
    const fmtDate = (x) => (x ? escapeHtml(x) : "—");
    const fmtWeight = (x) => (x && x.lastWeight ? `${escapeHtml(x.lastWeight.date)} / ${Number(x.lastWeight.value).toFixed(2)} kg` : "—");
    const fmtInjection = (x) => (x && x.lastInjection ? escapeHtml(x.lastInjection.date) : "—");
    const fmtStock = (x) => (x && typeof x.stockRemaining === "number" ? `${x.stockRemaining} 本` : "—");
    const freshness = s.freshness || { older: false, reasons: [] };
    const mustConfirm = s.mustConfirm || [];
    // 古いデータへ戻る恐れ、または件数を照合できない記録があるときは、チェックするまで復元できない
    const needsCheck = freshness.older || mustConfirm.length > 0;
    const staleReasons = (freshness.reasons || []).concat(mustConfirm).map((w) => `<li>${escapeHtml(w)}</li>`).join("");
    UI.showModal(`
      <p class="modal-title">現在のデータを置き換えます</p>
      <p class="modal-body">
        書き出し日時：${escapeHtml(exported)}<br />
        データ形式：v${s.fileVersion}${s.migrated ? `（現在の v${s.currentVersion} へ変換して取り込みます）` : ""}<br />
        ${s.range ? `体重の記録期間：${escapeHtml(s.range.from)} 〜 ${escapeHtml(s.range.to)}` : "体重の記録：なし"}
      </p>
      <table class="backup-compare">
        <thead><tr><th></th><th>現在</th><th>バックアップ</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p class="modal-body"><strong>代表値の比較</strong></p>
      <table class="backup-compare">
        <thead><tr><th></th><th>現在</th><th>バックアップ</th></tr></thead>
        <tbody>
          <tr><th scope="row">最後の記録日</th><td>${fmtDate(repCur && repCur.latestRecordDate)}</td><td>${fmtDate(repInc && repInc.latestRecordDate)}</td></tr>
          <tr><th scope="row">最後の体重</th><td>${fmtWeight(repCur)}</td><td>${fmtWeight(repInc)}</td></tr>
          <tr><th scope="row">最後の投与日</th><td>${fmtInjection(repCur)}</td><td>${fmtInjection(repInc)}</td></tr>
          <tr><th scope="row">注射の残本数</th><td>${fmtStock(repCur)}</td><td>${fmtStock(repInc)}</td></tr>
        </tbody>
      </table>
      ${
        needsCheck
          ? `<div class="backup-pre" role="alert">
               <p class="modal-body"><strong>${freshness.older ? "⚠ 現在より古いデータへ戻る可能性があります。" : "⚠ 確認してから復元してください。"}</strong></p>
               ${staleReasons ? `<ul class="backup-list">${staleReasons}</ul>` : ""}
               <label>
                 <input type="checkbox" id="backup-stale-confirm" />
                 ${freshness.older ? "現在より古い可能性のあるバックアップで、現在のデータが置き換わることを理解しました。" : "上の確認事項を読んだうえで、現在のデータが置き換わることを理解しました。"}
               </label>
             </div>`
          : ""
      }
      ${warnings ?`<p class="modal-body">確認事項：</p><ul class="backup-list">${warnings}</ul>` : ""}
      <p class="modal-body">現在のデータは消え、このファイルの内容に置き換わります。<strong>元に戻すには、先に現在のデータを書き出しておくのが確実です。</strong>${
        Backup.hasPreRestore() ? "<br />このブラウザ内に残している、直前の復元前のデータは、今回の復元前のデータに置き換わります。" : ""
      }</p>
      <div class="modal-actions backup-confirm-actions">
        <button class="btn-text" id="backup-confirm-export">先に現在のデータを書き出す</button>
        <button class="btn-secondary" id="backup-confirm-cancel">キャンセル</button>
        <button class="btn-primary" id="backup-confirm-ok" ${needsCheck ? "disabled" : ""}>置き換えて復元</button>
      </div>`);
    document.getElementById("backup-confirm-cancel").addEventListener("click", () => UI.hideModal());
    const staleCheck = document.getElementById("backup-stale-confirm");
    if (staleCheck) {
      staleCheck.addEventListener("change", () => {
        document.getElementById("backup-confirm-ok").disabled = !staleCheck.checked;
      });
    }
    document.getElementById("backup-confirm-export").addEventListener("click", async () => {
      const btn = document.getElementById("backup-confirm-export");
      btn.disabled = true;
      try {
        const r = await Backup.exportFile(UI.state);
        btn.textContent = r.ok ? (r.method === "share" ? "共有操作が完了しました" : "ダウンロードを開始しました") : "キャンセルしました";
      } catch (_) {
        btn.textContent = "書き出しに失敗しました";
      }
      btn.disabled = false;
    });
    document.getElementById("backup-confirm-ok").addEventListener("click", () => {
      const ok = document.getElementById("backup-confirm-ok");
      ok.disabled = true;
      this._applyRestore(result.state);
    });
  },

  _applyRestore(newState) {
    const r = Backup.applyRestore(newState);
    if (r.ok) return this._showReloadModal("復元しました", "バックアップの内容に置き換えました。画面を再読み込みします。");

    // rescueAvailable は「書き込み失敗後の巻き戻し」の結果としてだけ返る（true/false）。
    // 何も変更していない失敗（保存領域に触れない・新しい版が保存済み・退避できない）は undefined なので、どちらにも当たらない。
    const rescue = !r.rolledBack && r.rescueAvailable === true;
    const unknown = !r.rolledBack && r.rescueAvailable === false;
    if (unknown) {
      Storage.readOnly = true;
      Storage.readOnlyReason = "restoreFailedUnknown";
      this.showBanner("restoreFailedUnknown");
    }

    UI.showModal(`
      <p class="modal-title">復元できませんでした</p>
      <p class="modal-body">${escapeHtml(r.message)}</p>
      ${rescue ? '<p class="modal-body backup-reassure">復元前の退避データを確認できています。下のボタンから救出できます。</p>' : ""}
      <div class="modal-actions">
        ${rescue ? '<button class="btn-secondary" id="backup-restore-rescue">復元前のデータに戻す</button>' : ""}
        <button class="btn-primary" id="backup-restore-fail-close">閉じる</button>
      </div>`);
    const rescueBtn = document.getElementById("backup-restore-rescue");
    if (rescueBtn) {
      rescueBtn.addEventListener("click", () => {
        const rr = Backup.rollbackToPreRestore();
        if (rr.ok) return this._showReloadModal("戻しました", "退避していた復元前のデータに戻しました。画面を再読み込みします。");
        this._showError({ message: rr.message, details: [] }, false);
      });
    }
    document.getElementById("backup-restore-fail-close").addEventListener("click", () => {
      UI.hideModal();
      if (!unknown) this.render(UI.state);
    });
  },

  _showReloadModal(title, body) {
    UI.showModal(`
      <p class="modal-title">${escapeHtml(title)}</p>
      <p class="modal-body">${escapeHtml(body)}</p>
      <div class="modal-actions"><button class="btn-primary" id="backup-reload-btn">再読み込み</button></div>`);
    document.getElementById("backup-reload-btn").addEventListener("click", () => location.reload());
  },

  // ---------- 復元前に戻す ----------

  // 「復元前に戻す」の確認の中身。lost は Backup.preRestoreLoss() の結果（読めなければ null）。
  // 外れる記録が1件以上、または比べられないときは、チェックを入れるまで「戻す」を押せない（v36.4）
  rollbackWarning(lost) {
    const parts = lost ? [...Backup.LOST_KEYS, "skinSource", "goalHistory"].filter((k) => lost[k] > 0).map((k) => `${Backup.LIST_LABELS[k]} ${lost[k]}件`) : [];
    const unknown = lost === null || lost === undefined;
    return { needsCheck: unknown || parts.length > 0, unknown, text: parts.join("、") };
  },

  _confirmRollback() {
    const w = this.rollbackWarning(Backup.preRestoreLoss());
    UI.showModal(`
      <p class="modal-title">復元前のデータに戻します</p>
      <p class="modal-body">いまのデータと、直前の復元の前のデータを入れ替えます。もう一度押せば、元の状態に戻せます。</p>
      ${
        w.needsCheck
          ? `<div class="backup-pre" role="alert">
               <p class="modal-body"><strong>${w.unknown ? "⚠ 比較できません。" : "⚠ 入れ替えると、今の画面から次の記録が外れます。"}</strong></p>
               <p class="modal-body">${w.unknown ? "退避したデータを読めないため、外れる記録があるか確認できません。" : escapeHtml(w.text)}</p>
               <label><input type="checkbox" id="backup-rollback-confirm" />${w.unknown ? "確認できないまま、入れ替えることを理解しました。" : "これらの記録が今の画面から外れることを確認しました。"}</label>
             </div>`
          : ""
      }
      <div class="modal-actions">
        <button class="btn-secondary" id="backup-rollback-cancel">キャンセル</button>
        <button class="btn-primary" id="backup-rollback-ok"${w.needsCheck ? " disabled" : ""}>戻す</button>
      </div>`);
    document.getElementById("backup-rollback-cancel").addEventListener("click", () => UI.hideModal());
    const check = document.getElementById("backup-rollback-confirm");
    if (check) check.addEventListener("change", () => (document.getElementById("backup-rollback-ok").disabled = !check.checked));
    document.getElementById("backup-rollback-ok").addEventListener("click", () => {
      if (check && !check.checked) return;
      const r = Backup.rollbackToPreRestore();
      if (r.ok) return this._showReloadModal("戻しました", "復元前のデータに戻しました。画面を再読み込みします。");
      this._showError({ message: r.message, details: [] }, false); // 状態は各メッセージが説明する
    });
  },

  _fmtTs(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  },
};
