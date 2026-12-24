// Body Garden — 設定画面の「過去の記録を取り込む」（v36.5）。画面の流れだけを担当する。
// 解析・区分・確定・取り消し・照合・レポートの中身は import-logic.js。ここからは ImportLogic の関数を呼ぶだけで、保存データには直接触れない。
// 設計：body-garden-docs/v36.5-design.md §2（画面フロー）・§4-4（失敗の画面）・§4-5（F3）・§5A（照合レポート）。
//
// 流れ: 入口 → ①バックアップ → ②ファイル → ③確認（保存しない）→ ④取り込み → ⑤結果（失敗は F1〜F3）。取り込み履歴 → 取り消しの確認 → 取り消しの結果。
// 途中の内容はメモリだけに持つ（ほかの画面へ移っても残り、再読み込みで消える）。
// 主表示は操作に必要な情報だけ。補足は ⓘ の展開式（<details>）。表示する文字列は必ず escapeHtml を通す。

const ImportUI = {
  _s: null,
  _bound: null,
  _clock: () => new Date(),

  _fresh() {
    return {
      stage: "idle", // idle | backup | files | confirm | running | result | undoConfirm | undoResult | fail
      busy: false,
      backup: { exported: null, status: null, message: "" }, // status: null | "same" | "diff" | "invalid"
      files: { skin: null, cycles: null }, // { ok, parsed, message, rowErrors }
      picks: {}, // 肌の行ごとの選択（externalKey → { add, override }）。区分が変わって一覧から消えても覚えておく
      choices: {}, // 月経の選択（行の内容に結びつけたキー → 選択肢。行番号は使わない）
      ack: null, // 次の予定日の目安が変わることの確認（確認した「変わったあとの目安」。違う内容になれば外れる）
      baselines: [null, null], // [バックアップ時, 確認画面の作成時]
      pv: null, // 今の確認画面の内容（ImportLogic.preview）
      notice: "", // 戻ってきたときの案内（①へ戻した理由など）
      result: null, // 取り込みの結果
      undo: null, // 取り消しの確認 { createdAt, preview, raw, ack }
      undoResult: null,
      reportDone: { result: false, undo: false },
      closeAsked: { result: false, undo: false },
      closeConfirm: null, // "result" | "undo"（書き出さずに閉じるときの確認を出している）
      cancelAsk: false, // ファイルを選んだあとの「やめる」の確認を出している
      fail: null, // { kind: "import"|"undo", code, against, quota, rowErrors, prevRaw, exported }
      f3: null, // { kind, prevRaw, exported, text }（保存データを確かめられない。全画面）
      reportMsg: "",
      open: {}, // ⓘ の開閉
    };
  },
  _st() {
    if (!this._s) this._s = this._fresh();
    return this._s;
  },
  _now() {
    return this._clock();
  },
  _state() {
    return typeof UI !== "undefined" ? UI.state : null;
  },
  _raw() {
    try {
      return localStorage.getItem(STORAGE_KEY);
    } catch (_) {
      return null;
    }
  },

  // ---------- 更新との関係（§4-5） ----------

  // 保存データを確かめられない間（F3）は、書き出しが済むまで再読み込みを止める
  isUpdateBlocked() {
    const s = this._s;
    return !!(s && s.f3 && !s.f3.exported);
  },
  // 更新の再読み込みの前に確認を出す状態（黙って消さない）
  hasDraft() {
    const s = this._s;
    if (!s) return false;
    if (["backup", "files", "confirm", "running"].includes(s.stage)) return true;
    // 失敗の画面: F2 は画面の内容を書き出すまで。F1 は、選んだファイルが残っているあいだ
    if (s.stage === "fail" && s.fail) {
      if (this.failInfo(s.fail.kind, s.fail).f2) return !s.fail.exported;
      return !!(s.files.skin || s.files.cycles);
    }
    if (s.stage === "result" && s.result && s.result.outOfRangeDays.length > 0 && !s.reportDone.result) return true;
    if (s.stage === "undoResult" && s.undoResult && s.undoResult.removedOutOfRange.length > 0 && !s.reportDone.undo) return true;
    return false;
  },

  // ---------- 小さな部品 ----------

  _e(v) {
    return escapeHtml(String(v === undefined || v === null ? "" : v));
  },
  _d(iso) {
    return iso ? String(iso).replace(/-/g, "/") : "";
  },
  _md(iso) {
    return iso ? String(iso).slice(5).replace("-", "/") : "";
  },
  _days(s, e) {
    return CycleLogic._diffDays(s, e) + 1;
  },
  _range(s, e) {
    if (!e) return `${this._d(s)}〜（月経中）`;
    const end = s.slice(0, 4) === e.slice(0, 4) ? this._md(e) : this._d(e);
    return `${this._d(s)}〜${end}（${this._days(s, e)}日）`;
  },
  _stamp(iso) {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return String(iso);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  },
  _btn(act, label, cls = "btn-secondary", extra = "") {
    return `<button type="button" class="${cls}" data-imp-act="${act}"${extra}>${label}</button>`;
  },
  _info(key, summary, body) {
    return `<details class="bowel-details import-info" data-imp-open="${key}"${this._st().open[key] ? " open" : ""}><summary>ⓘ ${summary}</summary>${body}</details>`;
  },
  _p(text, cls = "cond-note") {
    return `<p class="${cls}">${text}</p>`;
  },
  _readOnly() {
    return typeof Storage !== "undefined" && Storage.readOnly;
  },
  _card(title, body) {
    return `<section class="card import-card"><p class="card-title">${typeof UI !== "undefined" ? UI.lineIcon("records") : ""}${title}</p>${body}</section>`;
  },

  // ファイルを選ぶ欄。読み取りのあと input は空に戻すので、選んだ名前は自分で出す（実機で「ファイル未選択」のままに見えた）
  _filePicker(kind, accept, name) {
    return `<label class="btn-secondary import-pick-file">${name ? "選び直す" : "ファイルを選ぶ"}<input type="file" class="import-file" data-imp-file="${kind}" accept="${accept}" /></label>
       <p class="backup-meta import-picked">${name ? `選んだファイル：${this._e(name)}` : "まだ選んでいません"}</p>`;
  },

  // 保存容量の表示だけを作り直す（読み取りのみ）。設定のほかの部分と、保存の処理には触れない
  _refreshStorageUsage() {
    try {
      if (typeof document === "undefined" || typeof BackupUI === "undefined" || !BackupUI._storageUsageHtml) return;
      const old = document.querySelector("details.storage-usage");
      if (!old) return;
      const html = BackupUI._storageUsageHtml();
      if (!html) return;
      const open = old.open;
      old.outerHTML = html;
      const next = document.querySelector("details.storage-usage");
      if (next && open) next.open = true;
    } catch (_) {
      // 表示の失敗は無視
    }
  },

  // 「やめる」で失うもの（選んだファイル）があるか
  _hasSelection() {
    const s = this._st();
    return !!(s.files.skin || s.files.cycles || s.backup.name);
  },

  _cancelAskHtml() {
    if (!this._st().cancelAsk) return "";
    return `<div class="import-confirm" role="alert"><p class="backup-note">取り込みを中断しますか？ 選んだファイルと選んだ内容は消えます。今回の記録はまだ追加していません。</p><div class="import-actions">${this._btn("cancel-keep", "続ける", "btn-primary")}${this._btn("cancel-stop", "中断する", "btn-secondary")}</div></div>`;
  },

  // ---------- 描画 ----------

  // 設定画面から呼ばれる。途中の内容は _s に残っているので、そのまま描き直す
  render(state) {
    const el = typeof document !== "undefined" ? document.getElementById("import-root") : null;
    if (!el) return;
    el.innerHTML = this.html(state);
    this._bind(el);
    if (this._st().f3) this._showF3();
  },

  html(state) {
    const s = this._st();
    switch (s.stage) {
      case "backup":
        return this._backupHtml();
      case "files":
        return this._filesHtml();
      case "confirm":
      case "running":
        return this._confirmHtml(state);
      case "result":
        return this._resultHtml();
      case "undoConfirm":
        return this._undoConfirmHtml();
      case "undoResult":
        return this._undoResultHtml();
      case "fail":
        return this._failHtml();
      default:
        return this._entryHtml(state);
    }
  },

  _rerender() {
    this.render(this._state());
  },

  // ---------- 入口と取り込み履歴 ----------

  _entryHtml(state) {
    const ro = this._readOnly();
    const history = state ? ImportLogic.history(state, this._now()) : [];
    const items = history
      .map((h) => {
        const parts = [];
        if (h.skin.total) parts.push(`肌${h.skin.total}件`);
        if (h.cycles.total) parts.push(`月経${h.cycles.total}回`);
        const removable = h.skin.removable + h.cycles.removable;
        const kept = h.skin.kept + h.cycles.kept;
        const k = `hist-${this._e(h.createdAt)}`;
        const view = h.outOfRange.length
          ? this._info(`orv-${h.createdAt}`, `元の値を見る（${h.outOfRange.length}件）`, this._outOfRangeList(h.outOfRange, { history: true }) + `<div class="import-actions">${this._btn("report-history", "照合レポートを書き出す", "btn-secondary", ` data-imp-key="${this._e(h.createdAt)}"`)}</div>${this._reportMsg()}`)
          : "";
        return `<div class="import-hist" data-imp-hist="${k}">
          <p class="import-hist-title">${this._e(this._stamp(h.createdAt))} に取り込み</p>
          <p class="import-hist-count">${this._e(parts.join("・"))}</p>
          ${removable > 0 ? `<div class="import-actions">${this._btn("undo-open", "取り消す", "btn-secondary", ` data-imp-key="${this._e(h.createdAt)}"${ro ? " disabled" : ""}`)}</div>` : `<p class="cond-note">残した記録 ${kept}件</p>`}
          ${view}
        </div>`;
      })
      .join("");
    const histInfo = history.length
      ? this._info(
          "hist-info",
          "取り込みの履歴について",
          this._p("既存の記録の終了日を直した場合、その修正は取り消しても戻りません。") +
            this._p("取り込んだ記録を Body Garden で削除すると、同じファイルの再実行で「新規」に戻ります。") +
            this._p("記録を1件ずつ削除する前に、「元の値を見る」から照合レポートを書き出せます。") +
            this._p("照合レポートと旧ツールの CSV を、バックアップと一緒に保管してください。")
        )
      : "";
    return this._card(
      "過去の記録を取り込む",
      `${ro ? this._p("いまは変更を保存できません。", "backup-note") : ""}
       <div class="import-actions">${this._btn("start", "過去の記録を取り込む", "btn-primary", ro ? " disabled" : "")}</div>
       ${this._info("entry-info", "くわしく", this._p("旧ツール（素肌美チェック記録）の肌の記録と、過去の月経の記録を、1回だけ安全に移します。") + this._p("保存する前に、内容をすべて確かめます。") + this._p("旧ツールは、同期の確認が済むまで残してください。"))}
       ${items}${histInfo}`
    );
  },

  _outOfRangeList(list, { history = false, report = false } = {}) {
    if (!list.length) return "";
    const rows = list
      .map((x) => {
        const day = x.autoDay === null || x.autoDay === undefined ? "計算なし" : x.autoDay;
        const orig = x.originalDate && x.originalDate !== x.date ? `（元の日付 ${this._e(this._d(x.originalDate))}）` : "";
        const manual = x.manualDay !== null && x.manualDay !== undefined ? ` ／ 本人が Day を入力（${this._e(x.manualDay)}）` : "";
        const line = x.line !== null && x.line !== undefined ? `行${this._e(x.line)}・` : "";
        const state = x.status ? ` ／ ${this._e(this.SKIN_STATUS[x.status] || x.status)}${x.willAdd === false ? "（追加しない）" : ""}` : "";
        return `<li>${line}${this._e(this._d(x.date))}${orig} ／ 原値 ${this._e(x.raw)} ／ 計算の Day ${this._e(day)}${manual}${state}</li>`;
      })
      .join("");
    return `<ul class="import-list">${rows}</ul>${history ? this._p("計算の Day は、いまの月経の記録による値です。") : ""}`;
  },

  SKIN_STATUS: { new: "新規", imported: "取り込み済み", dateShifted: "日付違い", sameDay: "同じ日の記録あり" },
  CYCLE_STATUS: { new: "新規", imported: "取り込み済み", overlapsOpen: "月経中と重なる", endDiff: "終了日が違う", overlap: "ほかの記録と重なる", altStart: "新規（開始日の違いあり）" },

  // ---------- ① バックアップ ----------

  _backupHtml() {
    const b = this._st().backup;
    const msg =
      b.status === "same"
        ? `<p class="import-ok" role="status">✓ 今の内容と同じです</p><div class="import-actions">${this._btn("backup-next", "次へ", "btn-primary")}</div>`
        : b.status === "diff"
        ? this._p("今の内容と違うファイルです。いま書き出したファイルを選んでください。", "form-error")
        : b.status === "invalid"
        ? this._p(this._e(b.message), "form-error")
        : "";
    return this._card(
      "① バックアップ",
      `${this._st().notice ? this._p(this._e(this._st().notice), "form-error") : ""}
       <p class="import-step">1. バックアップを書き出す</p>
       <div class="import-actions">${this._btn("backup-export", "バックアップを書き出す", "btn-secondary")}</div>
       ${b.exported ? this._p(this._e(b.exported), "backup-meta") : ""}
       <p class="import-step">2. 書き出したファイルを選ぶ</p>
       ${this._filePicker("backup", ".json,application/json,text/plain", b.status ? b.name : "")}
       ${msg}
       <div class="import-actions">${this._btn("cancel", "やめる", "btn-text")}</div>
       ${this._cancelAskHtml()}
       ${this._info("backup-info", "なぜ選び直すのか", this._p("ブラウザは、ファイルの保存が完了したかを確認できません。書き出したファイルを選び直して、今の内容と同じか確かめます。") + this._p("ファイルは、このアプリの外（ファイルアプリ・iCloud Drive など）に保管してください。"))}`
    );
  },

  async _exportBackup() {
    const s = this._st();
    if (s.busy) return;
    s.busy = true;
    try {
      const r = await Backup.exportFile(this._state());
      s.backup.exported = r.cancelled ? "書き出しをキャンセルしました。" : s.stage === "undoConfirm" ? "書き出しました。保存先にファイルがあることを確かめてください。" : "書き出しました。保存先にファイルがあることを確かめてから、2.で選んでください。";
    } catch (_) {
      s.backup.exported = "書き出せませんでした。";
    }
    s.busy = false;
    this._rerender();
  },

  async _onBackupFile(input) {
    const file = input.files && input.files[0];
    input.value = "";
    if (!file) return;
    const s = this._st();
    s.backup.name = file.name || "";
    if (file.size > Backup.MAX_BYTES) {
      s.backup.status = "invalid";
      s.backup.message = "ファイルが大きすぎます（上限5MB）。バックアップではない可能性があります。";
      return this._rerender();
    }
    let text;
    try {
      text = await file.text();
    } catch (_) {
      s.backup.status = "invalid";
      s.backup.message = "ファイルを読み込めませんでした。";
      return this._rerender();
    }
    this._checkBackup(text);
  },

  // 合否は Backup.parse。内容の一致は、ファイルに書かれている変換前の state と保存データを canonical で比べる
  _checkBackup(text) {
    const s = this._st();
    const raw = this._raw();
    const r = ImportLogic.checkBackupFile(text, raw);
    if (!r.ok) {
      s.backup.status = "invalid";
      s.backup.message = `${r.message}${r.details && r.details.length ? "（" + r.details.slice(0, 2).join(" ／ ") + "）" : ""}`;
    } else if (r.same) {
      s.backup.status = "same";
      s.backup.message = "";
      s.baselines[0] = raw; // 基準は、①で選び直したファイルが今の内容と一致したときだけ置き換える
    } else {
      s.backup.status = "diff";
      s.backup.message = "";
    }
    this._rerender();
  },

  // ---------- ② ファイル ----------

  _filesHtml() {
    const s = this._st();
    const slot = (kind, label) => {
      const f = s.files[kind];
      let body = "";
      if (f && f.ok) {
        body = kind === "skin" ? this._p(`✓ ${f.parsed.rows.length + f.parsed.invalid.length}件を読みました${f.parsed.invalid.length ? `（取り込めない行 ${f.parsed.invalid.length}件）` : ""}`, "import-ok") : this._p(`✓ ${f.parsed.rows.length}回を読みました`, "import-ok");
      } else if (f) {
        body = this._p(this._e(f.message), "form-error");
        if (f.rowErrors && f.rowErrors.length) {
          body += `<ul class="import-list">${f.rowErrors
            .slice(0, 30)
            .map((x) => `<li>${x.line}行目（${this._e(x.date)}）：${this._e(x.reason)}</li>`)
            .join("")}</ul>${f.rowErrors.length > 30 ? this._p(`ほか ${f.rowErrors.length - 30}件`) : ""}`;
        }
      }
      return `<div class="import-slot"><p class="import-step">${label}</p>${this._filePicker(kind, ".csv,text/csv,text/plain", f ? f.name : "")}${body}</div>`;
    };
    const chosen = ["skin", "cycles"].filter((k) => s.files[k]);
    const allOk = chosen.length > 0 && chosen.every((k) => s.files[k].ok);
    const cycleBad = s.files.cycles && !s.files.cycles.ok && s.files.cycles.rowErrors;
    const reason = !chosen.length ? "ファイルを1つ以上選んでください" : !allOk ? "読めないファイルがあります" : "";
    return this._card(
      "② ファイル",
      `${s.notice ? this._p(this._e(s.notice), "form-error") : ""}
       ${slot("skin", "肌の記録（CSV）")}
       ${slot("cycles", "月経の記録（CSV）")}
       ${cycleBad && s.files.skin ? this._p("月経 CSV に不正な行があるため、肌も含めて先へ進めません。月経 CSV を直して選び直すか、月経 CSV を外して肌だけで始め直してください。", "form-error") : ""}
       <div class="import-actions">
         ${this._btn("files-next", "内容を確認", "btn-primary", allOk ? "" : " disabled")}
         ${cycleBad ? this._btn("cycles-clear", "月経 CSV を外す", "btn-secondary") : ""}
         ${this._btn("cancel", "やめる", "btn-text")}
       </div>
       ${this._cancelAskHtml()}
       ${allOk ? "" : this._p(this._e(reason), "backup-meta")}
       ${this._info("files-info", "ファイルについて", this._p("片方だけでも取り込めます。両方を取り込むと、肌の周期 Day を、取り込んだ月経で計算できるのでお勧めです。") + this._p("表計算ソフトで開いて保存し直さないでください（形が変わります）。") + this._p("行番号は、見出しを1行目として数えます。空行やメモの中の改行があると、テキストエディタの行番号とずれるので、日付も一緒に確かめてください。") + this._p("行の切れ目で欠けたファイルは検出できません。総件数・期間・月別件数を、旧ツールの画面と見比べてください。"))}`
    );
  },

  async _onCsvFile(kind, input) {
    const file = input.files && input.files[0];
    input.value = "";
    if (!file) return;
    const s = this._st();
    const read = await ImportLogic.readFile(file);
    let entry;
    if (!read.ok) entry = { ok: false, message: read.message };
    else {
      const parsed = kind === "skin" ? ImportLogic.parseSkinCsv(read.text, this._now()) : ImportLogic.parseCycleCsv(read.text, this._now());
      entry = parsed.ok ? { ok: true, parsed } : { ok: false, message: parsed.message, rowErrors: parsed.rowErrors };
    }
    s.files[kind] = { ...entry, name: file.name || "" };
    s.notice = "";
    s.cancelAsk = false;
    this._rerender();
  },

  // ---------- ③ 確認（保存しない） ----------

  // 月経の選択のキー: 「開始日｜終了日｜別の開始日｜区分｜対象の回の id・開始日・終了日」。CSV を選び直したり、既存の回が変わったりしたとき、
  // 内容が一致する行にだけ選択を使う（行がずれて、別の回に選択が移るのを防ぐ）
  _cycleKey(it) {
    const t = it.target ? `${it.target.id}@${it.target.startDate}~${it.target.endDate}` : "";
    return [it.row.start, it.row.end || "", it.row.alt || "", it.status, t].join("|");
  },
  // 今の月経 CSV と保存データに対する、行番号ごとの選択（commit・preview へ渡す形）
  _choicesByLine() {
    const s = this._st();
    const f = s.files.cycles;
    const out = {};
    if (!f || !f.ok) return out;
    for (const it of ImportLogic.classifyCycles(this._state(), f.parsed.rows, this._now())) {
      const k = this._cycleKey(it);
      if (Object.prototype.hasOwnProperty.call(s.choices, k)) out[it.row.line] = s.choices[k];
    }
    return out;
  },
  _input() {
    const s = this._st();
    return {
      skin: s.files.skin && s.files.skin.ok ? { rows: s.files.skin.parsed.rows, invalid: s.files.skin.parsed.invalid, picks: s.picks } : null,
      cycles: s.files.cycles && s.files.cycles.ok ? { rows: s.files.cycles.parsed.rows, choices: this._choicesByLine() } : null,
    };
  },
  _estimateKey(pv) {
    return JSON.stringify([pv.estimate.after.length, pv.estimate.after.starts]);
  },

  // ③を作る。今の内容がバックアップ時と違えば①へ戻す
  _toConfirm() {
    const s = this._st();
    const raw = this._raw();
    if (!ImportLogic.sameContent(raw, s.baselines[0])) {
      s.stage = "backup";
      s.backup.status = null;
      s.notice = "バックアップのあとで記録が変わりました。もう一度書き出してください。";
      return this._rerender();
    }
    s.baselines[1] = raw;
    s.stage = "confirm";
    s.notice = "";
    this._rerender();
  },

  _confirmHtml(state) {
    const s = this._st();
    const pv = ImportLogic.preview(state, this._input(), this._now());
    s.pv = pv.ok ? pv : null;
    if (!pv.ok) return this._card("③ 確認", this._p(this._e(pv.message || "取り込む内容に問題があります。"), "form-error") + `<div class="import-actions">${this._btn("to-files", "もどる", "btn-secondary")}</div>`);
    const out = [];
    // 内訳
    if (pv.skin) {
      const c = {};
      for (const it of pv.skin.items) c[it.status] = (c[it.status] || 0) + 1;
      const sm = pv.skin.summary;
      out.push(`<div class="import-block"><p class="import-step">肌の記録</p>
        <p class="import-sum">${sm.total}件（${this._e(this._d(sm.from))}〜${this._e(this._d(sm.to))}）</p>
        <p class="cond-note">新規 ${c.new || 0}／取り込み済み ${c.imported || 0}／日付違い ${c.dateShifted || 0}／同じ日 ${c.sameDay || 0}／取り込めない ${pv.skin.invalid.length}</p>
        ${this._info("sk-months", "月別の件数", `<ul class="import-list">${sm.months.map((m) => `<li>${this._e(m.month.replace("-", "/"))}：${m.count}件</li>`).join("")}</ul>${this._p("旧ツールの画面と見比べてください。")}`)}</div>`);
    }
    if (pv.cycles) {
      const c = pv.cycles.summary.counts;
      out.push(`<div class="import-block"><p class="import-step">月経の記録</p>
        <p class="import-sum">${pv.cycles.items.length}回（新規 ${(c.new || 0) + (c.altStart || 0)}／取り込み済み ${c.imported || 0}／終了日が違う ${c.endDiff || 0}／重なる ${(c.overlap || 0) + (c.overlapsOpen || 0)}）</p>
        <p class="cond-note">取り込み後の合計：${pv.afterCycles.length}回</p></div>`);
    }
    // 決めてもらう回
    if (pv.cycles) {
      const pick = pv.cycles.items.filter((it) => it.status === "endDiff" || it.status === "altStart");
      if (pick.length) out.push(`<div class="import-block"><p class="import-step">決めてもらう回${pv.pending ? `（残り${pv.pending}件）` : "（すべて選びました）"}</p>${pick.map((it) => this._pickHtml(it)).join("")}</div>`);
      const bad = pv.cycles.items.filter((it) => it.status === "overlap" || it.status === "overlapsOpen");
      if (bad.length) out.push(`<div class="import-block"><p class="import-step">追加しない回</p><ul class="import-list">${bad.map((it) => `<li>${this._e(this._range(it.row.start, it.row.end))}：${it.status === "overlapsOpen" ? "月経中の記録と重なるため追加しません（月経中の記録には触れません）" : "ほかの記録と重なるため追加しません。月経カードで直してください"}</li>`).join("")}</ul></div>`);
    }
    // 選んだ結果で重なって、追加できない回（理由つき）
    if (pv.blocked.length) {
      const byLine = {};
      for (const it of (pv.cycles && pv.cycles.items) || []) byLine[it.row.line] = it;
      out.push(`<div class="import-block"><p class="import-step">追加できない回（${pv.blocked.length}件）</p><ul class="import-list">${pv.blocked.map((b) => `<li>${this._e(b.line)}行目${byLine[b.line] ? `（${this._e(this._range(byLine[b.line].row.start, byLine[b.line].row.end))}）` : ""}：${this._e(b.message)}</li>`).join("")}</ul>${this._p("選び直すか、月経カードで重なる回を直してください。")}</div>`);
    }
    // 取り込めない行
    if (pv.skin && pv.skin.invalid.length) {
      out.push(`<div class="import-block"><p class="import-step">取り込めない行（${pv.skin.invalid.length}件）</p><ul class="import-list">${pv.skin.invalid.slice(0, 50).map((x) => `<li>${x.line}行目（${this._e(x.date)}）：${this._e(x.problem)}</li>`).join("")}</ul>${pv.skin.invalid.length > 50 ? this._p(`ほか ${pv.skin.invalid.length - 50}件`) : ""}</div>`);
    }
    // 注意
    out.push(this._cautionHtml(pv));
    // 日付違い・同じ日
    if (pv.skin) {
      const shifted = pv.skin.items.filter((it) => it.status === "dateShifted");
      if (shifted.length) out.push(`<div class="import-block"><p class="import-step">日付違いの同じ内容（${shifted.length}件）</p>${this._p("旧ツールで日付を直した行かもしれません。追加する行だけ、チェックしてください。")}${shifted.map((it) => this._addCheck(it, `CSVの日付 ${this._d(it.row.date)}／取り込み済みの元の日付 ${it.origDates.map((d) => this._d(d)).join("・")}${it.sameDayAlso ? "／同じ日の記録もあります" : ""}`)).join("")}</div>`);
      const same = pv.skin.items.filter((it) => it.status === "sameDay");
      if (same.length) out.push(`<div class="import-block"><p class="import-step">同じ日の記録がある行（${same.length}件）</p>${same.map((it) => this._addCheck(it, `${this._d(it.row.date)}／今の記録の肌スコア ${it.sameDayTotals.map((t) => (t === null || t === undefined ? "なし" : t)).join("・")}／CSVの肌スコア ${it.row.values.total === null ? "なし" : it.row.values.total}`)).join("")}</div>`);
      // Day・フェーズが計算と違う行
      if (pv.differs.length) {
        out.push(`<div class="import-block"><p class="import-step">Day・フェーズが計算と違う行：${pv.differs.length}件（${pv.differs.every((it) => it.mode === "keep") ? "保存値のまま" : "一部は計算に任せる"}）</p>${this._info(
          "differs",
          "行ごとに選ぶ",
          pv.differs.map((it) => this._differsRow(it)).join("")
        )}</div>`);
      }
      // 手動上書きなのに、Day もフェーズも使えない行（上書きは付けず、元の値は legacy に残る）
      const empties = pv.skin.items.filter((it) => it.willAdd && it.emptyOverride);
      if (empties.length) {
        out.push(`<div class="import-block"><p class="import-step">手動上書きの値がない行：${empties.length}件</p>${this._p("Day もフェーズも使えないため、上書きは付けません（元の値は残します）。")}${this._info("empty-ov", "行の一覧", `<ul class="import-list">${empties.map((it) => `<li>${this._e(it.row.line)}行目（${this._e(this._d(it.row.date))}）</li>`).join("")}</ul>`)}</div>`);
      }
      // 範囲外の手動 Day
      if (pv.outOfRange.length) {
        out.push(`<div class="import-block"><p class="import-step">範囲外の手動 Day：${pv.outOfRange.length}件</p>${this._p("元の値は残し、Day は計算に任せます。")}${this._info("oor", "読めた行すべて", this._outOfRangeList(pv.outOfRange) + this._p("この一覧は、読めた行すべてです（取り込み済み・同じ日の行も含みます）。取り込み後の結果（⑤）とレポートには、今回追加した行だけが出ます。"))}</div>`);
      }
    }
    // 月経の一覧
    if (pv.cycles) {
      out.push(`<div class="import-block">${this._info("cy-list", "ヘルスケアと見比べる", `<ul class="import-list">${pv.cycles.items.map((it) => `<li>${this._e(this._range(it.row.start, it.row.end))}${it.row.alt ? `（旧ツールの開始日 ${this._e(this._d(it.row.alt))}）` : ""}：${this._e(this._cycleStatusLabel(it, state))}</li>`).join("")}</ul>`)}</div>`);
    }
    out.push(`<div class="import-block">${this._info("dup-info", "再取り込みと同じ日の行", this._p("取り消したあとの再取り込みで、編集して残した記録と同じ日の別の行は「同じ日の記録がある」になり、初めは追加しません。必要なら、チェックして追加できます。") + this._p("旧ツール側で肌の日付と値・メモの両方を直した行や、月経の行を元の期間と重ならない日付へ直した行は、「新規」として出ます。内容を確かめてください。") + this._p("取り込んだ記録を1件ずつ削除したときや、取り込んだ月経を元の期間と重ならない日付へ動かしたときも、同じファイルの再実行で「新規」に戻ります。"))}${this._info("effects", "変わるところ", this._p("体重の振り返り、ハイライトの範囲、肌の周期 Day は、取り込んだ月経を使って計算されるため、表示が変わることがあります。") + this._p("記録は、取り込んだあとも、1件ずつ直せます。"))}</div>`);
    // ボタン
    const needAck = pv.estimate.changed && s.ack !== this._estimateKey(pv);
    const can = pv.canCommit && !needAck && !s.busy && !this._readOnly();
    const parts = [pv.counts.skin ? `肌${pv.counts.skin}件` : null, pv.counts.cycles ? `月経${pv.counts.cycles}回` : null].filter(Boolean).join("・");
    const label = `${parts ? parts + "を取り込む" : ""}${pv.counts.fixes ? `${parts ? "／" : ""}${pv.counts.fixes}回の終了日を直す` : ""}` || "取り込む";
    const why = this._readOnly() ? "いまは変更を保存できません" : pv.disabledReason || (needAck ? "次の予定日の目安の変化を確認してください" : "");
    out.push(`<div class="import-actions">${this._btn("commit", this._e(label), "btn-primary", can ? "" : " disabled")}${this._btn("to-files", "もどる", "btn-secondary")}</div>${can ? "" : this._p(this._e(why), "backup-meta")}`);
    return this._card("③ 確認（まだ保存していません）", out.join(""));
  },

  _addCheck(it, text) {
    const pick = this._st().picks[it.row.externalKey] || {};
    return `<label class="import-check"><input type="checkbox" data-imp-add="${it.row.line}"${pick.add === true ? " checked" : ""} /><span>追加する（${this._e(it.row.line)}行目）<br /><span class="cond-note">${this._e(text)}</span></span></label>`;
  },
  _differsRow(it) {
    const o = ImportLogic.overrideOf(it.row, "keep").override;
    const stored = `Day ${o.cycleDay === null ? "なし" : o.cycleDay}・${o.phase ? SKIN_PHASE_LABELS[o.phase] : "フェーズなし"}`;
    const name = `dv${it.row.line}`;
    return `<div class="import-pick"><p class="cond-note">${this._e(it.row.line)}行目 ${this._e(this._d(it.row.date))}：保存値 ${this._e(stored)}／計算 Day ${this._e(it.autoDay === null ? "なし" : it.autoDay)}</p>
      <label class="import-radio"><input type="radio" name="${name}" data-imp-ovr="${it.row.line}" value="keep"${it.mode === "keep" ? " checked" : ""} /><span>保存値のまま</span></label>
      <label class="import-radio"><input type="radio" name="${name}" data-imp-ovr="${it.row.line}" value="calc"${it.mode === "calc" ? " checked" : ""} /><span>計算に任せる</span></label></div>`;
  },

  // 「取り込み済み」のうち、旧ツールの開始日で入れた回は区別して出す
  _cycleStatusLabel(it, state) {
    if (it.status === "imported" && it.row.alt && state) {
      const list = CycleLogic.list(state);
      const viaAlt = list.some((e) => e.startDate === it.row.alt && e.endDate === it.row.end) && !list.some((e) => e.startDate === it.row.start && e.endDate === it.row.end);
      if (viaAlt) return "取り込み済み（旧ツールの開始日）";
    }
    return this.CYCLE_STATUS[it.status];
  },

  _pickHtml(it) {
    const r = it.row;
    const line = r.line;
    const radio = (value, label) => `<label class="import-radio"><input type="radio" name="c${line}" data-imp-choice="${line}" value="${value}"${it.choice === value ? " checked" : ""} /><span>${label}</span></label>`;
    let head;
    let opts;
    let why;
    if (it.status === "endDiff") {
      head = `Body Garden：${this._e(this._range(it.target.startDate, it.target.endDate))}<br />ヘルスケア：${this._e(this._range(r.start, r.end))}`;
      opts = radio("keep", "Body Garden のまま") + radio("fix", "ヘルスケアの終了日に直す");
      why = this._p("「Body Garden のまま」は何も変えません（再実行するともう一度聞きます）。") + this._p("「直す」と、今ある記録の終了日だけが変わります。開始日・メモは変えません。この修正は、取り消しでは戻りません。");
    } else {
      head = `ヘルスケア：${this._e(this._range(r.start, r.end))}<br />旧ツール：${this._e(this._d(r.alt))} 開始`;
      opts = radio("healthcare", "ヘルスケアの開始日") + radio("legacy", "旧ツールの開始日") + radio("none", "追加しない");
      why = this._p(`「ヘルスケアの開始日」は ${this._e(this._range(r.start, r.end))} を追加します。`) + this._p(`「旧ツールの開始日」は ${this._e(this._range(r.alt, r.end))} を追加します（終了日はヘルスケアのまま。再実行では「取り込み済み」になります）。`) + this._p("「追加しない」と、前後の周期が1つにつながって長く見えます（再実行するともう一度聞きます）。");
    }
    return `<div class="import-pick" data-imp-line="${line}"><p class="cond-note">${this._e(line)}行目：${it.status === "endDiff" ? "終了日が違う" : "開始日が違う"}</p><p class="import-pick-head">${head}</p>${opts}${it.blocked ? this._p(`選んだ結果、${this._e(it.blocked)}（取り込めません）`, "form-error") : ""}${this._info(`why-${line}`, "選ぶとどうなるか", why)}</div>`;
  },

  // 保存容量の見込み（v36.5.1: ui-paste.js から。localStorage に触れるのはこのファイルだけにする）。超えそうなら { need } を、そうでなければ null を返す。止めはしない
  capacityOver(grow) {
    try {
      if (typeof BackupUI === "undefined" || typeof localStorage === "undefined") return null;
      const usage = BackupUI.storageUsage(localStorage);
      const stateLen = (this._raw() || "").length;
      const cap = ImportLogic.capacityEstimate({ usage, stateLen, newStateLen: stateLen + grow, copyLen: usage.preRestore });
      return cap.over ? { need: cap.need } : null;
    } catch (_) {
      return null;
    }
  },

  _cautionHtml(pv) {
    const s = this._st();
    const items = [];
    if (pv.cycles) {
      for (const w of pv.cycles.warnings) {
        items.push(w.kind === "long" ? `${this._d(w.date)} の回は ${w.days}日です。長めです。` : `${this._d(w.from)} → ${this._d(w.date)} の開始日の間隔が ${w.days}日です。`);
      }
    }
    // 保存容量の見込み（止めない）
    try {
      if (typeof BackupUI !== "undefined" && typeof localStorage !== "undefined") {
        const usage = BackupUI.storageUsage(localStorage);
        const stateLen = (this._raw() || "").length;
        const grow = pv.records.reduce((n, r) => n + JSON.stringify(r).length + 20, 0) + pv.cycleAdds.length * 130;
        const cap = ImportLogic.capacityEstimate({ usage, stateLen, newStateLen: stateLen + grow, copyLen: usage.preRestore });
        if (cap.over) items.push(`保存容量の目安（約500万文字）を超えるかもしれません（見込み ${cap.need.toLocaleString("ja-JP")} 文字）。取り込みは止めません。`);
      }
    } catch (_) {
      // 見込みを出せなくても、取り込みは止めない
    }
    const est = pv.estimate.changed
      ? `<label class="import-check"><input type="checkbox" data-imp-ack="1"${s.ack === this._estimateKey(pv) ? " checked" : ""} /><span>次の予定日の目安が変わることを確認しました<br /><span class="cond-note">直近3つの完了周期の開始日が変わります（${this._e(pv.estimate.before.starts.map((d) => this._md(d)).join("・") || "なし")} → ${this._e(pv.estimate.after.starts.map((d) => this._md(d)).join("・") || "なし")}）。</span></span></label>`
      : "";
    if (!items.length && !est) return "";
    return `<div class="import-block"><p class="import-step">注意</p>${items.length ? `<ul class="import-list">${items.map((t) => `<li>${this._e(t)}</li>`).join("")}</ul>` : ""}${est}${this._info("caution-info", "くわしく", this._p("途中で切れた状態で再読み込みすると、読み込めなかったデータの控えが、最大で本体1つ分さらに増えます。"))}</div>`;
  },

  // ---------- ④ 取り込み ----------

  _commit() {
    const s = this._st();
    if (s.busy || !s.pv) return; // 二重押しを防ぐ
    s.busy = true;
    s.stage = "running";
    let res;
    try {
      const input = this._input();
      const plan = { kind: "import", baselines: [s.baselines[0], s.baselines[1]], skin: input.skin, cycles: input.cycles, expect: s.pv.signature };
      res = ImportLogic.commit(this._state(), plan);
    } catch (e) {
      res = { ok: false, code: "VERIFY_FAILED" };
    }
    s.busy = false;
    this._after("import", res);
  },

  // 結果の振り分け（§4-4）
  _after(kind, res) {
    const s = this._st();
    if (typeof BackupUI !== "undefined" && typeof Storage !== "undefined" && Storage.readOnly) BackupUI.showReadOnlyBannerIfNeeded();
    if (res.ok) {
      if (kind === "import") {
        s.stage = "result";
        s.result = res;
        s.reportDone.result = false;
        s.closeAsked.result = false;
      } else {
        s.stage = "undoResult";
        s.undoResult = res;
        s.reportDone.undo = false;
        s.closeAsked.undo = false;
      }
      s.closeConfirm = null;
      s.reportMsg = "";
      this._rerender();
      return this._refreshStorageUsage();
    }
    if (res.code === "UNKNOWN_STATE") {
      s.f3 = { kind, prevRaw: res.prevRaw, exported: false, text: null };
      s.stage = "idle";
      return this._rerender();
    }
    s.fail = { kind, code: res.code, against: res.against, quota: res.quota, rowErrors: res.rowErrors, exported: false };
    s.stage = "fail";
    this._rerender();
  },

  // 失敗の画面の中身（純粋に決める）。戻り先は act
  // 取り消しの種類か（v36.5.1: 貼り付けの取り消し2種も、取り消しの文言と戻り先にする。判定はここ1か所）
  _isUndoKind(kind) {
    return kind === "undo" || kind === "undoPasteSkin" || kind === "undoPastePlacenta";
  },
  _isPasteKind(kind) {
    return kind === "pasteSkin" || kind === "pastePlacenta" || kind === "undoPasteSkin" || kind === "undoPastePlacenta";
  },

  failInfo(kind, f) {
    const undoKind = this._isUndoKind(kind);
    const head = undoKind ? "取り消しませんでした。記録は変わっていません" : "取り込みませんでした。記録は変わっていません";
    const again = undoKind ? "undo-rebuild" : "rebuild";
    const back = undoKind ? "undo-back" : "back-confirm";
    const home = "home";
    const table = {
      STALE_PREVIEW: f.against === "backup" ? ["バックアップのあとで記録が変わりました。もう一度書き出してください", [["バックアップへ", "to-backup"]]] : ["確認したあとで、内容が変わりました", [["もう一度確認する", again]]],
      SYNC_BUSY: ["同期の送信中です。少し待ってから、もう一度押してください", [["もどる", back]]],
      PLAN_INVALID: undoKind ? ["取り消す内容を確かめられませんでした", [["もどる", "home"]]] : ["取り込む内容に問題があります", [["もどる", f.rowErrors && f.rowErrors.length ? "to-files" : "back-confirm"]]],
      VERIFY_FAILED: ["内容の照合が合いませんでした。くり返すときは、操作をやめて知らせてください", [["設定にもどる", home]]],
      NOT_WRITTEN: f.quota ? ["保存容量が足りません", [["保存容量を見る", "storage"]]] : ["保存できませんでした", [["もう一度確認する", again]]],
      ROLLED_BACK: ["保存を確かめられなかったため、前の内容に戻しました", [["もう一度確認する", again]]],
      READ_ONLY: ["いまは変更を保存できません（理由は画面上部の案内を確認してください）", [["設定にもどる", home]]],
    };
    if (f.code === "STATE_MISMATCH" || f.code === "STALE_TAB") return { head: "保存済みの内容と、画面の内容が違います", reason: f.code === "STALE_TAB" ? "ほかのタブが保存しました。" : "", buttons: [], f2: true };
    const row = table[f.code] || ["保存できませんでした", [["設定にもどる", home]]];
    return { head, reason: row[0], buttons: row[1].map(([label, act]) => ({ label, act })), f2: false };
  },

  _failHtml() {
    const s = this._st();
    const f = s.fail;
    const info = this.failInfo(f.kind, f);
    if (info.f2) {
      return this._card(
        "保存済みの内容と、画面の内容が違います",
        `${info.reason ? this._p(this._e(info.reason), "backup-note") : ""}
         ${this._p("上書きを防ぐため、この画面では変更を保存しません。先に画面の内容を書き出してから、再読み込みしてください。", "backup-note")}
         <div class="import-actions">${this._btn("f2-export", "画面の内容を書き出す", "btn-primary")}${this._btn("reload", "再読み込み", "btn-secondary", f.exported ? "" : " disabled")}</div>
         ${f.exported ? this._p("書き出しました。保存先にファイルがあることを確かめてから、再読み込みしてください。", "import-ok") : ""}`
      );
    }
    const rows =
      f.rowErrors && f.rowErrors.length
        ? `<ul class="import-list">${f.rowErrors.slice(0, 30).map((x) => `<li>${x.line}行目（${this._e(x.date)}）：${this._e(x.reason)}</li>`).join("")}</ul>`
        : "";
    return this._card(this._e(info.head), `${this._p(this._e(info.reason), "backup-note")}${rows}<div class="import-actions">${info.buttons.map((b) => this._btn(b.act, this._e(b.label), "btn-secondary")).join("")}</div>`);
  },

  // F3: 保存データを確かめられない。閉じられない全画面（書き出しが済むまで再読み込みを出さない）
  _showF3() {
    const s = this._st();
    if (typeof document === "undefined" || !s.f3) return;
    document.querySelectorAll("main, nav.bottom-nav").forEach((el) => (el.hidden = true));
    let box = document.getElementById("import-f3-screen");
    if (!box) {
      box = document.createElement("div");
      box.id = "import-f3-screen";
      box.className = "newer-schema-screen";
      document.body.insertBefore(box, document.getElementById("modal-root"));
      box.addEventListener("click", (e) => {
        const b = e.target.closest("[data-imp-act]");
        if (b) this._act(b.dataset.impAct, b);
      });
    }
    box.innerHTML = this._f3Html();
  },
  _f3Html() {
    const f = this._st().f3;
    const undo = this._isUndoKind(f.kind);
    const paste = this._isPasteKind(f.kind);
    const label = undo ? "取り消す前のデータを書き出す" : paste ? "登録する前のデータを書き出す" : "取り込み前のデータを書き出す";
    const text = f.text
      ? `<p class="backup-note">書き出せなかったため、下の欄をすべて選択してコピーし、メモ等に貼り付けて保管してください。</p><textarea class="backup-textarea" id="import-f3-text" readonly>${this._e(f.text)}</textarea><div class="import-actions">${this._btn("f3-copied", "コピーしました", "btn-primary")}</div>`
      : "";
    // 復元の説明。「①のバックアップ」を勧めるのは、取り込みと、今回の区切りで置き換えのためにバックアップを照合した貼り付けだけ（前の区切りのファイルは勧めない）
    const recover = paste
      ? `復元には、いま書き出したファイル${!undo && f.withBackup ? "か、置き換えの前に照合したバックアップ" : ""}を使います。`
      : `復元には、${undo ? "いま書き出したファイル" : "いま書き出したファイルか、①のバックアップ"}を使います。${undo ? "①のバックアップは取り込み前の内容なので、使うと取り込みもその後の記録も無くなります。" : ""}`;
    const after = f.exported
      ? `<div class="import-block">${this._p("書き出しました。保存先にファイルがあることを確かめてください。", "import-ok")}
         ${this._p(recover, "backup-note")}
         ${this._p("前の「復元前の控え」は、復元すると置き換わります。空きが足りないと断られることがあります。その場合も控えは消さず、ファイルを保管して、対応を決めてください。", "backup-note")}
         <div class="import-actions">${this._btn("reload", "再読み込み", "btn-primary")}</div></div>`
      : "";
    const note = f.note ? `<p class="backup-note">${this._e(f.note)}</p>` : "";
    const rest = f.copy ? `<div class="import-actions">${this._btn("f3-copy-rest", "残りの文章をコピー", "btn-secondary")}</div>${f.rest === "copied" ? this._p("コピーしました。", "backup-meta") : f.rest ? `<textarea class="backup-textarea" readonly>${this._e(f.rest)}</textarea>${this._p("コピーできなかったため、上の欄をすべて選択してコピーしてください。", "backup-meta")}` : ""}` : "";
    return `<section class="card import-card">
      <p class="card-title">${typeof UI !== "undefined" ? UI.lineIcon("settings") : ""}保存データを確かめられません</p>
      <p class="backup-note">${undo ? "取り消しのあと、" : paste ? "登録のあと、" : "取り込みのあと、"}保存データを安全に確認できませんでした。先にデータを書き出してください。アプリを閉じないでください。</p>
      ${note}
      ${f.exported ? "" : `<div class="import-actions">${this._btn("f3-export", label, "btn-primary")}</div>`}
      ${text}${after}${rest}
      <p class="backup-meta" id="import-f3-status" role="status"></p></section>`;
  },

  // 外から F3 を呼ぶ入口（v36.5.1）。kind: "pasteSkin" | "pastePlacenta" | "undoPasteSkin" | "undoPastePlacenta"。
  // opts: { withBackup（今回の区切りで、置き換えのためにバックアップを照合した）, note（件数の言い切りの注意）, copy（残りの文章をコピーする関数。{ ok, text } を返す） }
  openF3(kind, prevRaw, opts = {}) {
    const s = this._st();
    s.f3 = { kind, prevRaw: prevRaw === undefined ? null : prevRaw, exported: false, text: null, withBackup: !!opts.withBackup, note: typeof opts.note === "string" ? opts.note : "", copy: typeof opts.copy === "function" ? opts.copy : null, rest: null };
    this._showF3();
    if (typeof AppUpdateUI !== "undefined" && AppUpdateUI.controller) AppUpdateUI.render(AppUpdateUI.controller.view());
  },

  async _copyRest() {
    const f = this._st().f3;
    if (!f || !f.copy) return;
    let r;
    try {
      r = await f.copy();
    } catch (_) {
      r = { ok: false, text: "" };
    }
    f.rest = r && r.ok ? "copied" : (r && r.text) || "";
    this._showF3();
  },

  async _exportF3() {
    const s = this._st();
    const f = s.f3;
    if (!f || s.busy) return;
    s.busy = true;
    let source;
    try {
      source = f.prevRaw ? JSON.parse(f.prevRaw) : this._state();
    } catch (_) {
      source = this._state();
    }
    try {
      const r = await Backup.exportFile(source);
      if (r.ok && !r.cancelled) f.exported = true; // キャンセルは「済み」にしない
    } catch (_) {
      try {
        f.text = Backup.serialize(source); // 書き出せないときは、テキストでコピーする欄
      } catch (_2) {
        f.text = "";
      }
    }
    s.busy = false;
    this._showF3();
    if (typeof AppUpdateUI !== "undefined" && AppUpdateUI.controller) AppUpdateUI.render(AppUpdateUI.controller.view());
  },

  async _exportF2() {
    const s = this._st();
    if (s.busy || !s.fail) return;
    s.busy = true;
    try {
      const r = await Backup.exportFile(this._state());
      if (r.ok && !r.cancelled) s.fail.exported = true;
    } catch (_) {
      // 書き出せなければ、再読み込みは押せないまま
    }
    s.busy = false;
    this._rerender();
  },

  // ---------- ⑤ 結果 ----------

  _reportMsg() {
    const m = this._st().reportMsg;
    return m ? this._p(this._e(m), "backup-meta") : "";
  },

  _resultHtml() {
    const s = this._st();
    const r = s.result;
    const oor = r.outOfRangeDays;
    const fixed = r.fixed.length
      ? `<p class="import-step">終了日を直した回</p><ul class="import-list">${r.fixed.map((f) => `<li>${this._e(this._d(f.startDate))} 開始：${this._e(this._md(f.before))} → ${this._e(this._md(f.after))}</li>`).join("")}</ul>${this._p("前の終了日は、この画面を閉じるとアプリでは分からなくなります。①のバックアップに残っています。")}`
      : "";
    const list = oor.length
      ? `<p class="import-step">範囲外の Day：${oor.length}件（元の値を残しました）</p>${this._info("res-oor", "一覧を見る", this._outOfRangeList(oor))}<div class="import-actions">${this._btn("report-result", "照合レポートを書き出す", "btn-secondary")}</div>${this._reportMsg()}`
      : "";
    const confirmClose = s.closeConfirm === "result" ? this._closeConfirmHtml("result") : "";
    return this._card(
      "⑤ 取り込みました",
      `<ul class="import-list import-result">
         ${r.added.skin || r.counts.skinBefore !== r.counts.skinAfter ? `<li>肌の記録：${r.counts.skinBefore} → ${r.counts.skinAfter}件</li>` : ""}
         ${r.added.cycles || r.counts.cycleBefore !== r.counts.cycleAfter ? `<li>月経の記録：${r.counts.cycleBefore} → ${r.counts.cycleAfter}回</li>` : ""}
         <li>照合：すべて一致</li></ul>
       ${fixed}${list}${confirmClose}
       <div class="import-actions">${this._btn("close-result", "閉じる", "btn-primary")}</div>
       ${this._info("res-info", "くわしく", this._p("書き込む前に、CSV から作り直した値と、選んだ内容をすべて照合しました。") + this._p("取り込みは、設定の「取り込みの履歴」から、あとで取り消せます。") + this._p("旧ツールは、同期の確認が済むまで残してください。") + this._p("照合レポートと旧ツールの CSV を、バックアップと一緒に保管してください。"))}`
    );
  },

  _closeConfirmHtml(which) {
    return `<div class="import-confirm" role="alert"><p class="backup-note">照合レポートをまだ書き出していません。</p><div class="import-actions">${this._btn(`report-${which}`, "書き出す", "btn-primary")}${this._btn(`close-${which}-anyway`, "このまま閉じる", "btn-secondary")}</div></div>`;
  },

  _closeResult(which) {
    const s = this._st();
    const has = which === "result" ? s.result && s.result.outOfRangeDays.length > 0 : s.undoResult && s.undoResult.removedOutOfRange.length > 0;
    const done = s.reportDone[which === "result" ? "result" : "undo"];
    const key = which === "result" ? "result" : "undo";
    if (has && !done && !s.closeAsked[key]) {
      s.closeAsked[key] = true; // 1回だけ確かめる
      s.closeConfirm = which;
      return this._rerender();
    }
    this._finish();
  },

  _finish() {
    const s = this._st();
    const keep = s.reportDone;
    this._s = this._fresh();
    this._s.reportDone = keep;
    this._rerender();
  },

  // ---------- 照合レポートの書き出し（Backup.exportFile は使わない。最後のバックアップ日時を書き換えるため） ----------

  _reportSource(kind, key) {
    const s = this._st();
    const state = this._state();
    if (kind === "result") {
      const r = s.result;
      return { kind: "result", importedAt: r.createdAt, csv: { skin: s.files.skin && s.files.skin.ok ? s.files.skin.parsed.rows.length + s.files.skin.parsed.invalid.length : null, cycles: s.files.cycles && s.files.cycles.ok ? s.files.cycles.parsed.rows.length : null }, verification: "match", items: r.outOfRangeDays.map((x) => ({ line: x.line, date: x.date, originalDate: null, raw: x.raw, autoDay: x.autoDay, manualDay: null })) };
    }
    if (kind === "undo") {
      const r = s.undoResult;
      return { kind: "undo", importedAt: s.undo ? s.undo.createdAt : null, csv: null, verification: null, items: r.removedOutOfRange.map((x) => ({ line: null, date: x.date, originalDate: x.originalDate, raw: x.raw, autoDay: x.autoDay, manualDay: x.manualDay })) };
    }
    // 履歴・取り消しの確認: legacy から作る。行番号・CSV の件数・照合の結果は「記録なし」
    const createdAt = key || (s.undo && s.undo.createdAt);
    return { kind: "history", importedAt: createdAt, csv: null, verification: null, items: ImportLogic.outOfRangeDays(state, createdAt, this._now()).map((x) => ({ line: null, date: x.date, originalDate: x.originalDate, raw: x.raw, autoDay: x.autoDay, manualDay: x.manualDay })) };
  },

  _isIOS() {
    const ua = navigator.userAgent || "";
    return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  },

  // iPhone は共有、ほかはダウンロード。共有は押した処理の中で、すぐに呼ぶ（間に await を挟まない）。保存データには触れない
  _exportReport(kind, key) {
    const s = this._st();
    const src = this._reportSource(kind, key);
    const now = new Date();
    const text = ImportLogic.buildReport({ ...src, exportedAt: now });
    const content = ImportLogic.reportFileContent(text);
    const name = ImportLogic.reportFileName(src.kind, now);
    const mark = () => {
      if (kind === "result") s.reportDone.result = true;
      if (kind === "undo") s.reportDone.undo = true;
      s.reportMsg = "書き出しました。保存先を確かめてください。";
      if (s.closeConfirm) s.closeConfirm = null;
      this._rerender();
    };
    const download = () => {
      try {
        const url = URL.createObjectURL(new Blob([content], { type: "text/plain" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        try {
          setTimeout(() => URL.revokeObjectURL(url), 30000);
        } catch (_) {
          // 後片付けだけ。書き出しは済んでいる
        }
        mark();
      } catch (_) {
        s.reportMsg = "書き出せませんでした。";
        this._rerender();
      }
    };
    if (this._isIOS() && typeof File === "function" && navigator.canShare && navigator.share) {
      try {
        const file = new File([content], name, { type: "text/plain" });
        if (navigator.canShare({ files: [file] })) {
          navigator.share({ files: [file], title: "Body Garden 照合レポート" }).then(mark, (e) => {
            if (e && e.name === "AbortError") {
              s.reportMsg = "書き出しをキャンセルしました。";
              this._rerender();
            } else download();
          });
          return;
        }
      } catch (_) {
        // ダウンロードへ
      }
    }
    download();
  },

  // ---------- 取り消し ----------

  _openUndo(createdAt) {
    const s = this._st();
    const state = this._state();
    const pv = ImportLogic.undoPreview(state, createdAt, this._now());
    s.undo = { createdAt, preview: pv, raw: this._raw(), ack: false };
    s.stage = "undoConfirm";
    s.fail = null;
    this._rerender();
  },

  _undoConfirmHtml() {
    const s = this._st();
    const u = s.undo;
    const pv = u.preview;
    const needAck = pv.estimate.changed && !u.ack;
    const can = !needAck && !s.busy && !this._readOnly();
    const kept = pv.kept.length
      ? `<p class="import-step">編集済みのため残す：${[pv.keep.skin ? `肌${pv.keep.skin}件` : null, pv.keep.cycles ? `月経${pv.keep.cycles}回` : null].filter(Boolean).join("・")}</p>${this._info("undo-kept", "残す記録の一覧", `<ul class="import-list">${pv.kept.map((k) => `<li>${k.kind === "skin" ? "肌" : "月経"}：${this._e(this._d(k.date))}</li>`).join("")}</ul>${this._p("消したいときは、1件ずつ削除してください。")}`)}`
      : "";
    const oor = pv.outOfRange.length
      ? `<p class="import-step">元の値 ${pv.outOfRange.length}件もアプリから消えます</p><div class="import-actions">${this._btn("report-history", "照合レポートを書き出す", "btn-secondary", ` data-imp-key="${this._e(u.createdAt)}"`)}</div>${this._reportMsg()}`
      : "";
    const est = pv.estimate.changed ? `<label class="import-check"><input type="checkbox" data-imp-undo-ack="1"${u.ack ? " checked" : ""} /><span>次の予定日の目安が変わることを確認しました</span></label>` : "";
    return this._card(
      "取り消しの確認",
      `<p class="import-sum">${this._e(this._stamp(u.createdAt))} に取り込んだ記録</p>
       <p class="import-step">消える：${[pv.remove.skin ? `肌${pv.remove.skin}件` : null, pv.remove.cycles ? `月経${pv.remove.cycles}回` : null].filter(Boolean).join("・") || "なし"}</p>
       ${kept}${oor}${est}
       <p class="backup-meta">必要なら、先にバックアップを書き出せます。</p>${s.backup.exported ? this._p(this._e(s.backup.exported), "backup-meta") : ""}
       <div class="import-actions">${this._btn("backup-export-undo", "先にバックアップを書き出す", "btn-secondary")}${this._btn("undo-commit", "取り消す", "btn-primary", can ? "" : " disabled")}${this._btn("home", "もどる", "btn-text")}</div>
       ${this._info("undo-info", "くわしく", this._p("既存の記録の終了日を直した場合、その修正は戻りません。") + this._p("全体を戻すなら、①のバックアップから復元してください。復元すると「復元前の控え」が置き換わります。"))}`
    );
  },

  _undoCommit() {
    const s = this._st();
    if (s.busy || !s.undo) return;
    s.busy = true;
    const plan = { kind: "undo", baselines: [s.undo.raw], createdAt: s.undo.createdAt, expected: s.undo.preview.expected };
    let res;
    try {
      res = ImportLogic.commit(this._state(), plan);
    } catch (_) {
      res = { ok: false, code: "VERIFY_FAILED" };
    }
    s.busy = false;
    this._after("undo", res);
  },

  _undoResultHtml() {
    const s = this._st();
    const r = s.undoResult;
    const oor = r.removedOutOfRange;
    const kept = r.kept.length
      ? `<p class="import-step">編集済みのため残した：${[r.kept.filter((k) => k.kind === "skin").length ? `肌${r.kept.filter((k) => k.kind === "skin").length}件` : null, r.kept.filter((k) => k.kind === "cycle").length ? `月経${r.kept.filter((k) => k.kind === "cycle").length}回` : null].filter(Boolean).join("・")}</p>${this._info("undo-kept2", "残した記録の一覧", `<ul class="import-list">${r.kept.map((k) => `<li>${k.kind === "skin" ? "肌" : "月経"}：${this._e(this._d(k.date))}</li>`).join("")}</ul>${this._p("消すときは、1件ずつ削除してください。同じ日の別の行は、再取り込みの初期値では入りません。")}`)}`
      : "";
    const list = oor.length
      ? `<p class="import-step">消えた記録の原値：${oor.length}件</p>${this._info("undo-oor", "原値の一覧（この画面を閉じるまで）", this._outOfRangeList(oor.map((x) => ({ ...x, line: null }))))}<div class="import-actions">${this._btn("report-undo", "照合レポートを書き出す", "btn-secondary")}</div>${this._reportMsg()}`
      : "";
    return this._card(
      "取り消しました",
      `<ul class="import-list import-result"><li>肌の記録：${r.counts.skinBefore} → ${r.counts.skinAfter}件</li><li>月経の記録：${r.counts.cycleBefore} → ${r.counts.cycleAfter}回</li></ul>
       ${kept}${list}${s.closeConfirm === "undo" ? this._closeConfirmHtml("undo") : ""}
       <div class="import-actions">${this._btn("close-undo", "閉じる", "btn-primary")}</div>`
    );
  },

  // ---------- 操作 ----------

  _act(act, el) {
    const s = this._st();
    if (act !== "cancel") s.cancelAsk = false; // ほかの操作をしたら、確認は閉じる
    switch (act) {
      case "start":
        if (this._readOnly()) return;
        this._s = this._fresh();
        this._s.stage = "backup";
        return this._rerender();
      case "cancel-keep":
        return this._rerender();
      case "cancel":
        if (this._hasSelection()) {
          s.cancelAsk = true;
          return this._rerender();
        }
      // 選んだファイルが無ければ、そのまま入口へ
      case "cancel-stop":
      case "home":
        this._s = this._fresh();
        return this._rerender();
      case "backup-export":
        return this._exportBackup();
      case "backup-next":
        s.stage = "files";
        s.notice = "";
        return this._rerender();
      case "to-backup":
        s.stage = "backup";
        s.backup.status = null;
        s.fail = null;
        return this._rerender();
      case "files-next":
        return this._toConfirm();
      case "cycles-clear":
        s.files.cycles = null;
        return this._rerender();
      case "to-files":
        s.stage = "files";
        s.fail = null;
        return this._rerender();
      case "back-confirm":
      case "rebuild":
        s.fail = null;
        return this._toConfirm();
      case "commit":
        return this._commit();
      case "reload":
        return typeof location !== "undefined" && location.reload();
      case "f2-export":
        return this._exportF2();
      case "f3-export":
        return this._exportF3();
      case "f3-copy-rest":
        return this._copyRest();
      case "f3-copied":
        s.f3.exported = true;
        s.f3.text = null;
        this._showF3();
        return typeof AppUpdateUI !== "undefined" && AppUpdateUI.controller ? AppUpdateUI.render(AppUpdateUI.controller.view()) : undefined;
      case "storage":
        this._s = this._fresh();
        this._rerender();
        return this._showStorage();
      case "undo-open":
        return this._openUndo(el && el.dataset.impKey);
      case "undo-back":
      case "undo-rebuild":
        return this._openUndo(s.undo ? s.undo.createdAt : null);
      case "undo-commit":
        return this._undoCommit();
      case "backup-export-undo":
        return this._exportBackup();
      case "report-result":
        return this._exportReport("result");
      case "report-undo":
        return this._exportReport("undo");
      case "report-history":
        return this._exportReport("history", el && el.dataset.impKey);
      case "close-result":
        return this._closeResult("result");
      case "close-undo":
        return this._closeResult("undo");
      case "close-result-anyway":
      case "close-undo-anyway":
        return this._finish();
      default:
    }
  },

  _showStorage() {
    try {
      const d = document.querySelector("details.storage-usage");
      if (d) {
        d.open = true;
        if (d.scrollIntoView) d.scrollIntoView({ block: "center" });
      }
    } catch (_) {
      // 表示の失敗は無視
    }
  },

  _change(el) {
    const s = this._st();
    const d = el.dataset;
    s.cancelAsk = false;
    if (d.impFile) {
      if (d.impFile === "backup") return this._onBackupFile(el);
      return this._onCsvFile(d.impFile, el);
    }
    if (d.impChoice !== undefined) {
      const f = s.files.cycles;
      const it = f && f.ok ? ImportLogic.classifyCycles(this._state(), f.parsed.rows, this._now()).find((x) => String(x.row.line) === String(d.impChoice)) : null;
      if (it) s.choices[this._cycleKey(it)] = el.value;
      return this._rerender();
    }
    const row = (line) => s.files.skin && s.files.skin.ok && s.files.skin.parsed.rows.find((r) => String(r.line) === String(line));
    if (d.impAdd !== undefined) {
      const r = row(d.impAdd);
      if (r) s.picks[r.externalKey] = { ...(s.picks[r.externalKey] || {}), add: !!el.checked };
      return this._rerender();
    }
    if (d.impOvr !== undefined) {
      const r = row(d.impOvr);
      if (r) s.picks[r.externalKey] = { ...(s.picks[r.externalKey] || {}), override: el.value };
      return this._rerender();
    }
    if (d.impAck !== undefined) {
      s.ack = el.checked && s.pv ? this._estimateKey(s.pv) : null;
      return this._rerender();
    }
    if (d.impUndoAck !== undefined && s.undo) {
      s.undo.ack = !!el.checked;
      return this._rerender();
    }
  },

  _bind(el) {
    if (this._bound === el) return;
    this._bound = el;
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-imp-act]");
      if (b && !b.disabled) this._act(b.dataset.impAct, b);
    });
    el.addEventListener("change", (e) => this._change(e.target));
    // ⓘ の開閉を覚えておく（描き直しても閉じない）
    el.addEventListener(
      "toggle",
      (e) => {
        const k = e.target && e.target.dataset && e.target.dataset.impOpen;
        if (k) this._st().open[k] = !!e.target.open;
      },
      true
    );
  },
};
