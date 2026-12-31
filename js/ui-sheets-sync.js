// Body Garden — 設定 → バックアップ欄の「Google Sheets 自動バックアップ」
// 通常は「使う／使わない」「最終送信日時」「今すぐ送信」だけが目に入る。接続設定は折りたたんでおく。
// 「確認」は、Google側が受け付けたと応答で確認できたときだけ。送ってみた（試行）だけでは、保存できたとは扱わない。

const SheetsSyncUI = {
  _fmt(iso) {
    if (!iso) return "";
    if (typeof BackupUI !== "undefined" && typeof BackupUI._fmtTs === "function") return BackupUI._fmtTs(iso);
    return String(iso);
  },

  // v35.0.1: この端末の最新の記録の状態（SheetsSync._recordView の record）を、見出し＋説明で
  // 見出しは状態の名前、説明はその状態で事実と言えることだけを書く（「バックアップ済み」とは断定せず、確認した時点を示す）
  recordText(st) {
    switch (st.record) {
      case "conflict":
        return st.conflict && st.conflict.code !== "base_mismatch"
          ? "「バックアップ停止中」Google Sheetsの内容を確かめられないため、上書きしていません。この端末の記録は残っています。下の内容を確認してください。"
          : "「バックアップ停止中」Google Sheetsに、この端末が知らない内容があります。上書きしていません。この端末の記録は残っています。下の内容を確認してください。";
      case "checking":
        return "バックアップの状態を確認しています…";
      case "noData":
        return "まだ記録がありません";
      case "unreadable":
        return "状態を確かめられません（保存データを読み取れないため、送信していません）";
      case "confirmed":
        return "「バックアップ確認済み」最終確認日時の時点でGoogle Sheetsに保存されていることを確認しました。";
      case "notSent":
        // 「自動で送信します」と言えるのは、実際に自動で送る状態のときだけ
        if (st.offline) return "「自動バックアップ待ち」未送信の変更があります。通信できるようになったら、自動で送信します。";
        if (st.retryStopped) return "「未送信の変更があります」自動の再送は止めています。「今すぐ送信」で送れます。";
        return "「自動バックアップ待ち」未送信の変更があります。自動で送信します。";
      case "sentUnconfirmed":
        return "「バックアップ未確認」送信しましたが、Google側が受け付けたかは確認できていません。";
      case "newerOnServer":
        if (st.guard === "1") return "「上書き防止機能が作動しました」Google Sheetsの内容の方が新しい時刻のため、上書きしませんでした。端末内の記録は保持されています。時刻が追いつくと、次の記録の保存で送れます。";
        return "「上書き防止機能が作動しました」Google Sheetsに異なる内容があるため、上書きしませんでした。端末内の記録は保持されています。別の端末からの送信や、手での編集などが考えられます。次に記録を保存すると、あらためて送信します。";
      case "mismatchUnknown":
        return "「上書き防止機能が作動しました」Google Sheetsの内容と一致しなかったため、上書きしませんでした。端末内の記録は保持されています。原因（画面の状態だけの違いか、ほかの送信か）は、この端末では区別できません。";
      case "rejected":
        return `「バックアップを受け付けられませんでした」Google側が受け付けませんでした（${st.errorCode || "不明"}）。端末内の記録は保持されています。`;
      default:
        return "";
    }
  },

  statusText(st) {
    const parts = [`接続設定：${st.configured ? "設定済み" : "未設定"}`];
    if (st.record === "off") parts.push(st.configured ? "自動バックアップは使っていません（この間の記録は送っていません）" : "");
    else parts.push(this.recordText(st));
    if (st.configured && st.record !== "off") {
      parts.push(st.guard === "1" ? "上書き保護：有効" : st.guard === "0" ? "上書き保護：未対応（Google側の更新が必要です）" : "上書き保護：次の送信で確認します");
    }
    parts.push(st.lastConfirmedAt ? `最終確認日時：${this._fmt(st.lastConfirmedAt)}` : "Google側が受け付けたことは、まだ確認できていません");
    if (st.record === "confirmed") parts.push(st.writtenAt ? `保存日時：${this._fmt(st.writtenAt)}` : "保存日時：この端末では確認できません");
    if (st.lastAttemptAt) parts.push(`最終送信試行日時：${this._fmt(st.lastAttemptAt)}`);
    if (st.sendMode === "blind") parts.push("この環境ではGoogleからの応答を読めないため、保存の確認はできません（競合の確認・置き換えもできません）");
    if (st.retryStopped) parts.push("自動の再送は止めています（内容が変わるか、「今すぐ送信」で再開します）");
    if (st.lastError && st.legacyError) parts.push(`前の版での送信結果：確認できませんでした（${st.lastError}）。記録の保存には影響していません。次に送信が確認できると消えます`);
    else if (st.lastError) parts.push(`直近の送信は確認できませんでした：${st.lastError}（記録の保存には影響していません）`);
    return parts.filter(Boolean).join(" ／ ");
  },

  // 「今すぐ送信」の結果の1文
  resultHead(r, st) {
    if (r && r.confirmed && r.duplicate) return "Google Sheets の内容が、この端末の最新の記録と同じであることを確認しました（書き直しは不要でした）。";
    if (r && r.confirmed) return `Google Sheets に保存したと、Google側から応答がありました${st.writtenAt ? `（保存日時：${this._fmt(st.writtenAt)}）` : ""}。`;
    // 上書きを断られたときの理由は、状態の行（recordText）に出す。ここは結果だけを短く
    if (r && r.unconfirmed && ["stale_snapshot", "base_mismatch", "unknown_generation", "unknown_schema_floor"].includes(r.serverError)) return "送信しましたが、Google Sheetsは更新されませんでした。";
    if (r && r.serverError === "archive_failed") return "書き込み前の控えを作れなかったため、Google Sheetsは更新していません。";
    if (r && r.skipped === "lineageChanged") return "送信中にデータが復元されたため、状態を確かめ直します。";
    if (r && r.unconfirmed && r.serverError) return `Google側が受け付けませんでした（サーバーの応答: ${r.serverError}）。`;
    if (r && r.unconfirmed) return "送信を試みました。Google側が保存したかは、確認できていません。";
    if (r && (r.skipped === "retryWait" || r.skipped === "retryLimit")) return "同じ内容の再送を控えています。";
    if (r && r.skipped === "offline") return "オフラインのため、まだ送信していません。通信できるようになったら、自動で送ります。";
    if (r && r.skipped === "readOnly") return "この画面では変更を保存しない状態のため、送信していません。";
    if (r && r.skipped === "inFlight") return "送信中です。しばらくしてから、状態をご確認ください。";
    if (r && r.skipped === "inactive") return "自動バックアップが有効になっていないため、送信していません。";
    return "送信が完了しませんでした。記録の保存には影響していません。あとで、もう一度お試しください。";
  },

  _head: "", // 直近の「今すぐ送信」の結果。描き直しても残す（画面を描き直したら消える）

  // ---------- 競合（上書きを断られたとき）の表示と操作（v35.4） ----------

  // 比べる項目。名前は Google 側の件数（最上位の配列の件数）と同じ数え方
  CONFLICT_ROWS: [
    ["dailyRecords", "日ごとの記録"],
    ["proteinEntries", "Proteinの記録"],
    ["conditionEntries", "体調の記録"],
    ["cycleEntries", "月経の記録"],
    ["injections", "注射"],
    ["stockOrders", "在庫の注文"],
    ["bowelEntries", "排便の記録"],
    ["dayMarks", "「なし」の宣言"],
    ["placentaEntries", "プラセンタの記録"],
    ["skinEntries", "肌の記録"],
    ["careItems", "ケア商品"],
    ["careEvents", "ケアの出来事"],
    ["measureSources", "肌の測定元"],
  ],

  // HOME の知らせを閉じる操作（閉じても、バックアップの状態は変わらない）
  noticeControlHtml(issue) {
    if (!issue) return "";
    if (issue.seen) return '<p class="backup-meta">HOMEの知らせは閉じています（バックアップの状態は変わりません）。</p>';
    return '<div class="backup-actions"><button class="btn-text" id="sheets-notice-seen">確認した（HOMEの知らせを閉じる）</button></div>';
  },

  conflictHtml(st, state) {
    const c = st.conflict;
    const issue = typeof HomeNotice !== "undefined" ? HomeNotice.backupIssue() : null;
    if (!c || st.record !== "conflict") {
      if (!issue || issue.conflict) return "";
      return `<div class="backup-pre" role="alert"><p class="backup-meta">Google側の管理設定を確かめられないため、バックアップを受け付けられていません。管理する人の対応が必要です。</p>${this.noticeControlHtml(issue)}</div>`;
    }
    const num = (v) => (Number.isInteger(v) ? `${v} 件` : "—");
    const rows = this.CONFLICT_ROWS.map(([k, label]) => `<tr><th scope="row">${label}</th><td>${num(c.counts && c.counts[k])}</td><td>${num(state && Array.isArray(state[k]) ? state[k].length : null)}</td></tr>`).join("");
    const version = (v) => (Number.isInteger(v) ? `v${v}` : "不明");
    return `
          <div class="backup-pre sheets-conflict" role="alert">
            <p class="backup-meta">Sheets側の内容を保存した日時：${escapeHtml(c.at ? this._fmt(c.at) : "不明")}${c.readable ? "" : "（内容を読み取れません）"}</p>
            <p class="backup-meta">データの版：Sheets側 ${version(c.schemaVersion)} ／ この端末 ${version(state && state.schemaVersion)}</p>
            <table class="backup-compare">
              <thead><tr><th></th><th>Sheets側</th><th>この端末</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
            <p class="backup-meta">自動では合わせません。どちらを残すか確かめてから操作してください。何もしなければ、両方ともそのままです。</p>
            <div class="backup-actions">
              <button class="btn-secondary" id="sheets-conflict-export">この端末のJSONを書き出す</button>
              <button class="btn-text" id="sheets-conflict-replace">この端末の内容で置き換える</button>
            </div>
            ${this.noticeControlHtml(issue)}
          </div>`;
  },

  _renderConflict() {
    const box = document.getElementById("sheets-conflict");
    if (!box) return;
    const html = this.conflictHtml(SheetsSync.status(), typeof UI !== "undefined" ? UI.state : null);
    if (box.dataset && box.dataset.html === html) return; // 同じなら描き直さない（ボタンの操作中に消えないように）
    box.innerHTML = html;
    if (box.dataset) box.dataset.html = html;
    const exp = document.getElementById("sheets-conflict-export");
    if (exp) {
      exp.addEventListener("click", async () => {
        exp.disabled = true;
        try {
          const r = await Backup.exportFile(UI.state);
          exp.textContent = r.ok ? (r.method === "share" ? "共有操作が完了しました" : "ダウンロードを開始しました") : "キャンセルしました";
        } catch (_) {
          exp.textContent = "書き出しに失敗しました";
        }
        exp.disabled = false;
      });
    }
    const rep = document.getElementById("sheets-conflict-replace");
    if (rep) rep.addEventListener("click", () => this._confirmReplace());
    const seen = document.getElementById("sheets-notice-seen");
    if (seen) {
      seen.addEventListener("click", () => {
        HomeNotice.dismiss("backup");
        this._renderConflict();
      });
    }
  },

  _confirmReplace() {
    const c = SheetsSync.conflictInfo();
    if (!c) return;
    const token = c.replaceToken; // 利用者に見せた内容に対応する値。このあと Sheets が変われば、また断られる
    UI.showModal(`
      <p class="modal-title">Google Sheetsを置き換えます</p>
      <p class="modal-body">Sheetsの内容を、この端末の内容に置き換えます。いまのSheetsの内容は、スプレッドシートの控えのタブ（archive_日時）に残します。この端末の記録は変わりません。</p>
      <p class="modal-body"><label><input type="checkbox" id="sheets-replace-confirm" /> Sheets側にしかない記録は、最新の内容から外れることを理解しました。</label></p>
      <div class="modal-actions">
        <button class="btn-secondary" id="sheets-replace-cancel">キャンセル</button>
        <button class="btn-primary" id="sheets-replace-ok" disabled>置き換える</button>
      </div>`);
    const ok = document.getElementById("sheets-replace-ok");
    const chk = document.getElementById("sheets-replace-confirm");
    chk.addEventListener("change", () => (ok.disabled = !chk.checked));
    document.getElementById("sheets-replace-cancel").addEventListener("click", () => UI.hideModal());
    ok.addEventListener("click", async () => {
      ok.disabled = true;
      UI.hideModal();
      this._sending = true;
      const again = document.getElementById("sheets-conflict-replace");
      if (again) again.disabled = true; // 送信中の二重の置き換えを防ぐ
      this._setStatus("送信しています…");
      let r;
      try {
        r = await SheetsSync.replaceRemote(token);
      } catch (_) {
        r = { ok: false };
      }
      this._sending = false;
      const st = SheetsSync.status();
      this._head = this.resultHead(r, st);
      this._setStatus(`${this._head} ${this.statusText(st)}`);
      if (again) again.disabled = false;
      this._renderConflict();
    });
  },

  html() {
    const st = SheetsSync.status();
    return `
        <div class="backup-pre sheets-sync" id="sheets-sync-box">
          <p class="backup-note">
            <strong>Google Sheets 自動バックアップ</strong><br />
            記録を保存したあと、自動でGoogle Sheetsにも控えを送ります。「最終確認日時」は、その時点でGoogle Sheetsにこの端末の記録があることを、
            Googleの応答で確かめた日時です（そのあと別の端末で置き換えた場合は、Sheetsの内容はそちらになっています）。
            確認できない環境では「最終送信試行日時」だけを表示し、保存できたとは扱いません。
            手動のJSON書き出しも、あわせて続けてください。
          </p>
          <label class="form-field-inline">
            <input type="checkbox" id="sheets-enabled" ${st.enabled ? "checked" : ""} ${st.configured ? "" : "disabled"} />
            自動バックアップを使う
          </label>
          <p class="backup-meta" id="sheets-status" role="status">${escapeHtml(this.statusText(st))}</p>
          <div id="sheets-conflict"></div>
          <div class="backup-actions">
            <button class="btn-secondary" id="sheets-send-now" ${st.configured ? "" : "disabled"}>今すぐ送信</button>
          </div>
          <details class="sheets-conn">
            <summary class="backup-meta">接続設定</summary>
            <div class="form-field">
              <label for="sheets-endpoint">エンドポイントURL</label>
              <input id="sheets-endpoint" type="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://script.google.com/macros/s/…/exec" />
            </div>
            <div class="form-field">
              <label for="sheets-key">接続キー</label>
              <input id="sheets-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" />
            </div>
            <p class="form-error" id="sheets-conn-error" role="alert" hidden></p>
            <p class="backup-meta">エンドポイントと接続キーは、この端末の中にだけ保存します（書き出すJSONには含まれません）。入力した値は、保存後は画面に表示しません。</p>
            <div class="backup-subactions">
              <button class="btn-text" id="sheets-conn-save">接続設定を保存</button>
              <button class="btn-text" id="sheets-conn-clear">接続設定を消す</button>
            </div>
          </details>
        </div>`;
  },

  _setStatus(text) {
    const el = document.getElementById("sheets-status");
    if (el) el.textContent = text;
  },

  _rerender() {
    if (typeof BackupUI !== "undefined" && typeof UI !== "undefined") BackupUI.render(UI.state);
  },

  bind() {
    this._head = "";
    // 同期の状態が変わったら（保存後の判定・送信の完了・起動時の確認）、表示だけ描き直す
    SheetsSync.onChange = (reason) => {
      if (reason === "saved") this._head = ""; // 記録を保存したら、前の「今すぐ送信」の結果は古くなるので出さない
      const el = document.getElementById("sheets-status");
      if (el && !this._sending) el.textContent = `${this._head ? this._head + " " : ""}${this.statusText(SheetsSync.status())}`;
      if (el && !this._sending) this._renderConflict();
    };
    this._renderConflict();
    const enabled = document.getElementById("sheets-enabled");
    if (enabled) {
      enabled.addEventListener("change", () => {
        SheetsSync.setEnabled(enabled.checked);
        enabled.defaultChecked = enabled.checked; // この場で保存済み（更新時の「未保存の入力」に数えない）
        this._setStatus(this.statusText(SheetsSync.status()));
        this._renderConflict();
      });
    }

    const sendBtn = document.getElementById("sheets-send-now");
    if (sendBtn) {
      sendBtn.addEventListener("click", async () => {
        sendBtn.disabled = true;
        this._sending = true;
        this._setStatus("送信しています…");
        let r;
        try {
          r = await SheetsSync.sendNow();
        } catch (_) {
          r = { ok: false };
        }
        const st = SheetsSync.status();
        const head = this.resultHead(r, st);
        this._head = head;
        this._setStatus(`${head} ${this.statusText(st)}`);
        this._sending = false;
        this._renderConflict();
        sendBtn.disabled = !st.configured;
      });
    }

    const save = document.getElementById("sheets-conn-save");
    if (save) {
      save.addEventListener("click", () => {
        const err = document.getElementById("sheets-conn-error");
        const r = SheetsSync.setConnection(
          document.getElementById("sheets-endpoint").value,
          document.getElementById("sheets-key").value
        );
        if (!r.ok) {
          err.textContent = r.message;
          err.hidden = false;
          return;
        }
        this._rerender(); // 入力欄を空に戻し、状態表示を更新する
      });
    }

    const clear = document.getElementById("sheets-conn-clear");
    if (clear) {
      clear.addEventListener("click", () => {
        SheetsSync.clearConnection();
        this._rerender();
      });
    }
  },
};
