// Body Garden — Google Sheets 自動バックアップ（送信側）
//
// 方針
// - localStorage への保存（Storage.save）が成功したあとに、別系統で Google Apps Script Web App へ送る。
//   送信の成否は、保存の結果・画面操作・読み取り専用の状態に一切影響させない。
// - 「送信を試みた」と「サーバーが受け付けたと確認できた」を分けて持つ。
//     lastAttemptAt   … 最後に送信を試みた日時
//     lastConfirmedAt … サーバーの応答を読めて、受け付けたと確認できた日時（確認できたときだけ）
//   まず CORS で送り、応答（{ok:true}）を読めれば「確認済み」にする。読めなかったときは、届くかだけを no-cors で
//   確かめる。その場合は届いたかどうかを確認できないので、「未確認」のまま残し、確認できたとは扱わない。
// - 確認できていない同じ内容を無限に送り直さないよう、回数（MAX_ATTEMPTS）と間隔（RETRY_WAIT_MS）に上限を置く。
// - 送るスナップショットには、内容を保存した時刻から作る世代（snapshotCreatedAt。端末内で単調に増え、再送しても同じ）を付ける。
//   サーバーは、いま保存されている世代より古いものでは latest_snapshot を上書きしない。
// - 上書き保護（v35.4）: この端末が知っている内容（base＝確認できた内容、sent＝送ったが確認できていない内容。どれも ui を除く
//   SHA-256）を送り、サーバーは、いまの内容がそのどれかのときだけ書く。違えば書かず（base_mismatch）、自動送信を止める。
//   復元・復元前に戻す・初期状態の作り直しでは、この「知っている内容」を捨てる（cutLineage）。
// - 接続キー・エンドポイントはこの端末の localStorage にだけ置く（ソース・バックアップJSONには含めない。URLにも入れない）。
//   メインの state（bodyGarden.state）には何も足さない。
// - スナップショットは、最上位キーごとに canonical JSON（キー順を固定）へ直して 35,000 文字以下に分割する。
//   全体の SHA-256 も同じ canonical JSON から作る。復元に使うときは reconstruct() → Backup.parse() を通す。

const SheetsSync = {
  SOURCE: "body-garden-pwa",
  PAYLOAD_VERSION: 1,
  CHUNK_SIZE: 35000, // Sheets の 1セル 50,000文字に余裕を持たせる
  DEBOUNCE_MS: 2000,
  FETCH_TIMEOUT_MS: 20000,
  KEY_MIN_LENGTH: 16,
  // 確認できていない同じ内容の再送: 最大5回まで。n回目の試行のあと、次の試行までこれだけ待つ（最後の値を上限とする）。
  // 上限に達したら、内容が変わる・「今すぐ送信」・接続設定の変更があるまで、自動では送らない。
  MAX_ATTEMPTS: 5,
  RETRY_WAIT_MS: [60 * 1000, 5 * 60 * 1000, 30 * 60 * 1000, 2 * 60 * 60 * 1000],
  CLOCK_TOLERANCE_MS: 5 * 60 * 1000,
  GUARD_VERSION: 2,
  MAX_SENT: 20,
  SHA_PATTERN: /^[0-9a-f]{64}$/,
  // 相手側の情報を返し、利用者の確認が必要になる拒否
  CONFLICT_CODES: ["base_mismatch", "unknown_generation", "unknown_schema_floor"],
  // サーバーが書き込みの前に断るコード。これ以外（internal・bad_response・http_5xx など）は、書き込んだ後にも返りうる
  PRE_WRITE_CODES: ["base_mismatch", "stale_snapshot", "schema_downgrade", "unknown_schema_floor", "unknown_generation", "base_required", "unauthorized", "not_configured", "bad_body", "bad_json", "bad_version", "bad_guard", "bad_snapshot_created_at", "future_snapshot", "bad_sha", "bad_latest_record_date", "bad_rows", "bad_key", "bad_chunk", "bad_chunk_number", "bad_chunk_json", "chunk_mismatch", "chunk_missing", "no_schema_version", "schema_mismatch", "hash_mismatch", "busy", "archive_failed"],
  // 個人の記録を送るので、送信先は Apps Script の公開URLだけに限る（貼り間違い・書き換えで別のホストへ送らない）
  ENDPOINT_PATTERN: /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/,
  TOP_KEY_PATTERN: /^[A-Za-z][A-Za-z0-9_]{0,63}$/,

  META: {
    enabled: "bodyGarden.meta.sheets.enabled",
    endpoint: "bodyGarden.meta.sheets.endpoint",
    key: "bodyGarden.meta.sheets.key",
    pending: "bodyGarden.meta.sheets.pending", // 未確認の変更がある（"1"）
    lastAttemptAt: "bodyGarden.meta.sheets.lastAttemptAt",
    attemptSha: "bodyGarden.meta.sheets.attemptSha", // 最後に試みた内容（ui を除いた SHA-256）
    attemptCount: "bodyGarden.meta.sheets.attemptCount", // 同じ内容を、確認できないまま試みた回数
    lastConfirmedAt: "bodyGarden.meta.sheets.lastConfirmedAt",
    confirmedSha: "bodyGarden.meta.sheets.confirmedSha", // サーバーが受け付けたと確認できた内容（ui を除いた SHA-256）
    lastError: "bodyGarden.meta.sheets.lastError",
    sendMode: "bodyGarden.meta.sheets.sendMode", // "cors"（応答を読める）／"blind"（読めない）／未設定（まだ分からない）
    lastSnapshotMs: "bodyGarden.meta.sheets.lastSnapshotMs", // 世代を作るときの前回の値（この端末で単調増加）
    stateAt: "bodyGarden.meta.sheets.stateAt", // いまの内容の世代＝その内容を保存した時刻。再送しても、画面を切り替えても変わらない
    stateSha: "bodyGarden.meta.sheets.stateSha", // stateAt を付けたときの内容（ui を除いた SHA-256）。内容が変わったときだけ世代を進める根拠
    pin: "bodyGarden.meta.sheets.pin", // v35.0.1: 世代ごとに固定した ui（{gen, ui} または {gen, noUi:true}）
    written: "bodyGarden.meta.sheets.written", // v35.0.1: サーバーが新しく書いたと応答した {at: syncedAt, gen}
    errorInfo: "bodyGarden.meta.sheets.errorInfo", // v35.0.1: lastError の対象 {gen, code, uiUnknown}
    base: "bodyGarden.meta.sheets.base", // v35.4: Sheets にあると確認できた内容（ui を除く SHA-256）。"none"＝知っている内容が無い
    sent: "bodyGarden.meta.sheets.sent", // v35.4: 送ったが確認できていない内容の SHA（送った順の配列）
    epoch: "bodyGarden.meta.sheets.epoch", // v35.4: 復元などで変わる番号。送信中に変わったら、その応答で base を戻さない
    conflict: "bodyGarden.meta.sheets.conflict", // v35.4: 上書きを断られたときの相手側の情報。ある間は自動送信を止める
    guard: "bodyGarden.meta.sheets.guard", // v35.4: "1"＝受け皿が上書き保護に対応／"0"＝未対応
    noticeSeen: "bodyGarden.meta.sheets.noticeSeen", // v35.4: HOME の知らせを閉じた異常。表示にだけ使う
  },

  _timer: null,
  _seq: 0, // 保存のたびに増える。送信中に新しい保存があったかを見分ける
  _inFlight: false,
  _again: false,
  _stamping: null, // 保存直後の世代付け（非同期）。送信の前に、これが済むのを待つ
  _saveCount: 0, // v35.0.1: 保存の回数（表示用。メモリだけ）
  _viewSha: null, // v35.0.1: 表示の根拠にする、いまの内容の SHA（ui を除く）。まだ計算していなければ null
  _viewCount: -1, // v35.0.1: _viewSha が、何回目の保存までを反映しているか
  onChange: null, // v35.0.1: 状態が変わったときの連絡先（設定画面の状態表示を描き直す）
  onNotice: null, // v35.4: 同じく、HOME の知らせを描き直す連絡先

  _viewProblem: null, // v35.0.1: 状態を確かめられない理由（"noData" / "unreadable"）。確かめられたら null
  _setView(sha, count, reason = "sync") {
    this._viewSha = sha;
    this._viewCount = count;
    if (sha !== null) this._viewProblem = null;
    if (typeof this.onChange === "function") {
      try {
        this.onChange(reason);
      } catch (_) {
        // 表示の失敗で同期を止めない
      }
    }
    if (typeof this.onNotice === "function") {
      try {
        this.onNotice();
      } catch (_) {
        // 同上
      }
    }
  },

  _now() {
    return Date.now();
  },

  // ---------- 端末内の設定（メインの state とは別のキー） ----------

  _get(k) {
    try {
      return localStorage.getItem(k);
    } catch (_) {
      return null;
    }
  },
  _set(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch (_) {
      // 設定・状態を書けなくても、記録の保存・操作には影響させない
    }
  },
  _del(k) {
    try {
      localStorage.removeItem(k);
    } catch (_) {
      // 同上
    }
  },

  getConfig() {
    return {
      enabled: this._get(this.META.enabled) === "1",
      endpoint: this._get(this.META.endpoint) || "",
      key: this._get(this.META.key) || "",
    };
  },

  isConfigured() {
    const c = this.getConfig();
    return this.ENDPOINT_PATTERN.test(c.endpoint) && c.key.length >= this.KEY_MIN_LENGTH;
  },

  _active() {
    return this.getConfig().enabled && this.isConfigured();
  },

  // ---------- 知っている内容（上書き保護の根拠） ----------

  // 以前の版から引き継ぐ。base が無いときだけ、確認できた内容（confirmedSha）と送信中だった内容を使う
  _initLineage() {
    if (this._get(this.META.base) !== null) return;
    const confirmed = this._get(this.META.confirmedSha);
    this._set(this.META.base, confirmed && this.SHA_PATTERN.test(confirmed) ? confirmed : "none");
    const attempted = this._get(this.META.attemptSha);
    if (attempted && this.SHA_PATTERN.test(attempted)) this._addSent(attempted);
  },

  _sentList() {
    const list = this._readJson(this.META.sent);
    return Array.isArray(list) ? list.filter((v) => typeof v === "string" && this.SHA_PATTERN.test(v)) : [];
  },

  _saveSent(list) {
    if (list.length === 0) this._del(this.META.sent);
    else this._set(this.META.sent, JSON.stringify(list.slice(-this.MAX_SENT)));
  },

  _addSent(sha) {
    this._saveSent([...this._sentList().filter((v) => v !== sha), sha]);
  },

  // 端末の内容が、Sheets と続きの関係でなくなった（復元・復元前に戻す・初期状態の作り直し）。
  // このあとの送信は、Sheets の内容と同じでない限り断られ、利用者が確認して置き換える
  cutLineage() {
    // 先に消してから "none" を書く（書き込みが失敗しても、古い base が残らない。base が無ければ、起動時の引き継ぎが
    // confirmedSha も無いので "none" にする）
    for (const k of ["base", "sent", "confirmedSha", "attemptSha", "attemptCount", "lastAttemptAt", "lastError", "errorInfo", "written", "conflict", "noticeSeen"]) this._del(this.META[k]);
    this._set(this.META.base, "none");
    this._set(this.META.epoch, `${this._now()}-${Math.random().toString(36).slice(2, 10)}`);
  },

  conflictInfo() {
    const c = this._readJson(this.META.conflict);
    return c && typeof c.code === "string" ? c : null;
  },

  // 送信の記録（試行・確認・回数・通信方式）を捨てる。送信先・キーが変わったとき用
  _resetSendState() {
    this._initLineage(); // confirmedSha を消す前に引き継ぐ。base は消さない（照合はサーバー側なので、別の送信先でも安全）
    this._del(this.META.conflict);
    this._del(this.META.guard);
    this._del(this.META.noticeSeen);
    // 送ったことのある内容なのに、この世代の ui の控え（pin）が無いとき（v35.0 から更新した直後など）は、記録を消す前に印を残す。
    // 印が無いと、入れ直しのあとの送信が「初回」と扱われ、いまの ui を控えとして固定して、別の端末の内容があると誤って表示してしまう。
    const stateAt = this._get(this.META.stateAt);
    const stateSha = this._get(this.META.stateSha);
    const sent = stateSha !== null && (stateSha === this._get(this.META.confirmedSha) || stateSha === this._get(this.META.attemptSha));
    if (sent && stateAt) {
      const pin = this._readJson(this.META.pin);
      if (!(pin && pin.gen === stateAt)) this._set(this.META.pin, JSON.stringify({ gen: stateAt, unknown: true }));
    }
    for (const k of ["lastAttemptAt", "attemptSha", "attemptCount", "lastConfirmedAt", "confirmedSha", "lastError", "sendMode", "written", "errorInfo"]) {
      this._del(this.META[k]);
    }
  },

  // 接続設定を保存する。形式が正しくなければ保存しない。
  setConnection(endpoint, key) {
    const ep = String(endpoint || "").trim();
    const k = String(key || "").trim();
    if (!this.ENDPOINT_PATTERN.test(ep)) {
      return { ok: false, message: "エンドポイントURLは「https://script.google.com/macros/s/…/exec」の形で入力してください。" };
    }
    if (k.length < this.KEY_MIN_LENGTH) {
      return { ok: false, message: `接続キーは${this.KEY_MIN_LENGTH}文字以上にしてください。` };
    }
    this._set(this.META.endpoint, ep);
    this._set(this.META.key, k);
    // 送信先・キーが変わったら、これまでの試行・確認の記録を捨てる（キーを直したあと、同じ内容でも送り直せるように）
    this._resetSendState();
    return { ok: true };
  },

  clearConnection() {
    this._del(this.META.endpoint);
    this._del(this.META.key);
    this._resetSendState();
    this._set(this.META.enabled, "0");
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  },

  setEnabled(on) {
    this._set(this.META.enabled, on ? "1" : "0");
    if (on && this.isConfigured()) this.schedule(); // 有効にしたら、いまの内容を一度送る
    if (!on && this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  },

  status() {
    const c = this.getConfig();
    const attemptCount = Number(this._get(this.META.attemptCount) || 0);
    return {
      enabled: c.enabled,
      configured: this.isConfigured(),
      pending: this._get(this.META.pending) === "1",
      lastAttemptAt: this._get(this.META.lastAttemptAt),
      lastConfirmedAt: this._get(this.META.lastConfirmedAt),
      lastError: this._get(this.META.lastError),
      sendMode: this._get(this.META.sendMode),
      attemptCount,
      // 再送が止まるのは、いまの内容が、上限まで送って確認できていない内容と同じときだけ（内容が違えば、自動で送る）
      retryStopped: attemptCount >= this.MAX_ATTEMPTS && this._viewSha !== null && this._viewSha === this._get(this.META.attemptSha),
      inFlight: this._inFlight,
      guard: this._get(this.META.guard),
      conflict: this.conflictInfo(),
      ...this._recordView(),
    };
  },

  // v35.0.1: この端末の最新の記録の状態（表示用、同期で決まる）
  _recordView() {
    const stateSha = this._get(this.META.stateSha);
    const stateAt = this._get(this.META.stateAt);
    const confirmedSha = this._get(this.META.confirmedSha);
    const attemptSha = this._get(this.META.attemptSha);
    const err = this._readJson(this.META.errorInfo);
    const written = this._readJson(this.META.written);
    const lastError = this._get(this.META.lastError);
    const cur = this._viewSha;
    const genKnown = cur !== null && cur === stateSha; // stateAt が、いまの内容の世代か
    let record;
    if (!this._active()) record = "off";
    else if (this.conflictInfo()) record = "conflict"; // 「確認済み」より優先する
    else if (cur === null && this._viewProblem) record = this._viewProblem;
    else if (cur === null || this._viewCount !== this._saveCount) record = "checking"; // まだ判定していない（起動直後・保存直後）
    else if (genKnown && err && err.gen === stateAt && err.code !== "network") record = err.code === "stale_snapshot" ? (err.uiUnknown ? "mismatchUnknown" : "newerOnServer") : "rejected";
    else if (cur === confirmedSha && (attemptSha === null || attemptSha === cur)) record = "confirmed";
    else if (cur === attemptSha) record = "sentUnconfirmed";
    else record = "notSent";
    return {
      record,
      errorCode: err ? err.code : null,
      legacyError: !!lastError && !err,
      writtenAt: genKnown && record === "confirmed" && written && written.gen === stateAt ? written.at : null,
      offline: typeof navigator !== "undefined" && navigator.onLine === false,
    };
  },

  // ---------- スナップショット（canonical JSON・分割・SHA-256） ----------

  // キー順を固定した JSON。クライアントとサーバー（Apps Script）で同じ文字列になるようにする。
  canonicalJSON(value) {
    if (value === null || typeof value !== "object") {
      const s = JSON.stringify(value);
      return s === undefined ? "null" : s;
    }
    if (Array.isArray(value)) {
      return "[" + value.map((v) => (v === undefined || typeof v === "function" ? "null" : this.canonicalJSON(v))).join(",") + "]";
    }
    const parts = [];
    for (const k of Object.keys(value).sort()) {
      const v = value[k];
      if (v === undefined || typeof v === "function") continue;
      parts.push(JSON.stringify(k) + ":" + this.canonicalJSON(v));
    }
    return "{" + parts.join(",") + "}";
  },

  // 切る位置の工夫（どちらも、元の文字列は変えず、切る位置を数文字ずらすだけ）
  // ・UTF-16 のサロゲートペアの途中では切らない（途中で切ると、送信時に文字が壊れる）
  // ・次のチャンクの先頭が、' = + - @ や空白にならないようにする（表計算がセルの先頭の文字を特別に扱う可能性があるため）
  chunkString(str, size = this.CHUNK_SIZE) {
    const out = [];
    const risky = (ch) => ch === "'" || ch === "=" || ch === "+" || ch === "-" || ch === "@" || ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
    let i = 0;
    while (i < str.length) {
      let end = Math.min(i + size, str.length);
      if (end < str.length) {
        const c = str.charCodeAt(end - 1);
        if (c >= 0xd800 && c <= 0xdbff && end - 1 > i) end -= 1;
        let back = 0;
        while (end - 1 > i && back < 64 && risky(str.charAt(end))) {
          end -= 1;
          back += 1;
        }
        if (end - 1 > i) {
          const c2 = str.charCodeAt(end - 1);
          if (c2 >= 0xd800 && c2 <= 0xdbff) end -= 1;
        }
      }
      out.push(str.slice(i, end));
      i = end;
    }
    return out;
  },

  // state の最上位キーを1つずつ canonical JSON にして、チャンク行へ分ける。schemaVersion は先頭に置く。
  buildRows(state, size = this.CHUNK_SIZE) {
    const keys = Object.keys(state);
    const ordered = keys.includes("schemaVersion") ? ["schemaVersion", ...keys.filter((k) => k !== "schemaVersion")] : keys;
    const rows = [];
    for (const key of ordered) {
      if (state[key] === undefined) continue;
      const chunks = this.chunkString(this.canonicalJSON(state[key]), size);
      chunks.forEach((json_chunk, i) => rows.push({ key, chunk_index: i + 1, chunk_count: chunks.length, json_chunk }));
    }
    return rows;
  },

  // 行（latest_snapshot の内容）から state を組み立てる。形式が崩れていれば ok:false。
  // 組み立てた結果は、そのまま Backup.parse() の入力（Backup.serialize）に使える。
  reconstruct(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return { ok: false, message: "行がありません。" };
    const groups = new Map();
    for (const r of rows) {
      if (!r || typeof r.key !== "string" || !this.TOP_KEY_PATTERN.test(r.key)) return { ok: false, message: "キー名が正しくありません。" };
      const idx = Number(r.chunk_index);
      const cnt = Number(r.chunk_count);
      if (!Number.isInteger(idx) || !Number.isInteger(cnt) || idx < 1 || cnt < 1 || idx > cnt) return { ok: false, message: "チャンク番号が正しくありません。" };
      if (typeof r.json_chunk !== "string") return { ok: false, message: "チャンクの内容が文字列ではありません。" };
      let g = groups.get(r.key);
      if (!g) {
        g = { count: cnt, parts: new Map() };
        groups.set(r.key, g);
      }
      if (g.count !== cnt || g.parts.has(idx)) return { ok: false, message: "チャンクの数・番号が一致しません。" };
      g.parts.set(idx, r.json_chunk);
    }
    const state = {};
    for (const [key, g] of groups) {
      if (g.parts.size !== g.count) return { ok: false, message: `「${key}」のチャンクが欠けています。` };
      let json = "";
      for (let i = 1; i <= g.count; i++) json += g.parts.get(i);
      try {
        state[key] = JSON.parse(json);
      } catch (_) {
        return { ok: false, message: `「${key}」を読み取れません。` };
      }
    }
    return { ok: true, state };
  },

  async sha256Hex(str) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
  },

  // 画面の状態（ui）を除いた内容の SHA-256（「内容が変わったか」の判定に使う）
  contentShaOf(state) {
    const { ui: _ui, ...withoutUi } = state;
    return this.sha256Hex(this.canonicalJSON(withoutUi));
  },

  // 保存済みの生データ（localStorage の文字列）から、送るもの一式を作る
  async snapshotFromRaw(raw, pin = null) {
    const state = JSON.parse(raw);
    if (!state || typeof state !== "object" || Array.isArray(state) || !Number.isInteger(state.schemaVersion)) {
      throw new Error("保存データの形式が正しくありません");
    }
    if (state.schemaVersion > SCHEMA_VERSION) throw new Error("保存データの方が新しい版です");
    const sha256 = await this.sha256Hex(this.canonicalJSON(state));
    // 「前回と同じ内容か」の判定には、画面の状態（ui: 最後に開いた画面など）を含めない。
    // タブを切り替えるだけで保存が走るので、含めると、記録を変えていないのに全データを再送し、ログが増え続ける。
    // 送るデータ（rows・sha256）には ui も含める（state 全体を保存する）。
    const contentSha256 = await this.contentShaOf(state);
    return {
      schemaVersion: state.schemaVersion,
      latestRecordDate: Backup.latestRecordDate(state) || "", // 既存のバックアップ実装と同じ定義（予定の注射は含めない）
      sha256,
      contentSha256,
      rows: this.buildRows(state),
      currentUi: Object.prototype.hasOwnProperty.call(state, "ui") ? { ui: state.ui } : { noUi: true },
      pinned: pin ? await this._variantWithUi(state, pin) : null,
    };
  },

  // 固定した ui に差し替えたときの sha256・rows（内容は同じで、ui だけ固定値）
  async _variantWithUi(state, pin) {
    const s2 = { ...state };
    if (pin.noUi) delete s2.ui;
    else s2.ui = pin.ui;
    return { gen: pin.gen, sha256: await this.sha256Hex(this.canonicalJSON(s2)), rows: this.buildRows(s2) };
  },

  _readJson(k) {
    try {
      const v = JSON.parse(this._get(k) || "null");
      return v && typeof v === "object" ? v : null;
    } catch (_) {
      return null;
    }
  },

  // スナップショットの世代。この端末では必ず増える（時計が戻っても戻らない）。
  // 世代は「内容を保存した時刻」で決め、再送しても変えない。付けるのは、保存のとき（_onSaved）と、内容が保存の外で
  // 変わっていたとき（flush が気づいた分）だけ。再送・オンライン復帰・起動・画面の切り替え（ui だけの保存）では進めない。
  // 「送った時刻」にすると、オフラインのあいだに古くなった内容を、あとから送り直したとき、別の端末が書いた
  // 新しい内容を巻き戻してしまうため。
  // サーバーは、いま保存されている世代より古いものを受け付けない（遅れて届いた古い送信で、最新が巻き戻らないように）。
  // 前回の値が「いま」より大きく先なら（時計を直したなど）、それは無視する（サーバーが未来の世代を拒否するため）。
  _nextSnapshotAt() {
    const now = this._now();
    let last = Number(this._get(this.META.lastSnapshotMs));
    if (!Number.isFinite(last) || last > now + this.CLOCK_TOLERANCE_MS) last = 0;
    const ms = Math.max(now, last + 1);
    this._set(this.META.lastSnapshotMs, String(ms));
    return new Date(ms).toISOString();
  },

  // 送る内容の世代。保存したときに付けた値を使う（再送しても同じ）。まだ無い場合（保存の外で変わった・初回の
  // 「今すぐ送信」など）と、前回の値が「いま」より大きく先のとき（時計を直した）は、新しく付ける。
  _generation() {
    const saved = this._get(this.META.stateAt);
    const ms = Date.parse(saved || "");
    if (Number.isFinite(ms) && ms <= this._now() + this.CLOCK_TOLERANCE_MS) return saved;
    const fresh = this._nextSnapshotAt();
    this._set(this.META.stateAt, fresh);
    return fresh;
  },

  // 保存が成功した直後（Storage.onSaved）。世代の候補（この保存の時刻）を、その場で確保する。
  // 内容（ui を除く）が前回の世代を付けたときと違う場合だけ、その時刻を世代にする（順番を守るため1本につなぐ）。
  _onSaved() {
    this._saveCount += 1; // 表示用（メモリだけ）。使っていない間の保存も数え、有効にした直後に「確認済み」と出さない
    if (!this._active()) return; // 使っていないときは、何もしない（通常の保存に、手間を足さない）
    let raw = null;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch (_) {
      raw = null;
    }
    const at = this._nextSnapshotAt();
    const count = this._saveCount;
    if (raw !== null) {
      this._stamping = (this._stamping || Promise.resolve())
        .then(async () => {
          const sha = await this.contentShaOf(JSON.parse(raw));
          if (sha !== this._get(this.META.stateSha)) {
            this._set(this.META.stateAt, at);
            this._set(this.META.stateSha, sha);
          }
          if (count === this._saveCount) this._setView(sha, count, "saved");
        })
        .catch(() => {});
    }
    this.schedule();
  },

  // lineage: { bases: [...], replaceToken } を渡すと、上書き保護の項目を付ける
  buildPayload(snap, key, snapshotCreatedAt, lineage = null) {
    const guard = lineage ? { guard: this.GUARD_VERSION, baseContentSha256: lineage.bases, ...(lineage.replaceToken ? { replaceToken: lineage.replaceToken } : {}) } : {};
    return {
      ...guard,
      v: this.PAYLOAD_VERSION,
      key,
      source: this.SOURCE,
      snapshotCreatedAt,
      schemaVersion: snap.schemaVersion,
      latestRecordDate: snap.latestRecordDate,
      sha256: snap.sha256,
      rows: snap.rows,
    };
  },

  // ---------- 送信の予約・実行 ----------

  // Storage.save が成功した直後に呼ばれる。ここでは通信しない（予約するだけ）。
  schedule() {
    if (!this._active()) return;
    this._seq += 1;
    this._set(this.META.pending, "1");
    if (this._timer !== null) clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      this.flush().catch(() => {});
    }, this.DEBOUNCE_MS);
  },

  // 同じ世代で、サーバーが上書きを断った記録があるか。通信失敗や読み取れない応答では、その事実を消さない
  _keepRejection(gen) {
    const e = this._readJson(this.META.errorInfo);
    return !!e && e.gen === gen && typeof e.code === "string" && e.code !== "network";
  },

  // 確認できていない同じ内容を、続けて送り直してよいか。だめなら理由を返す。
  _retryGate(contentSha) {
    if (this._get(this.META.attemptSha) !== contentSha) return null; // 内容が変わっていれば、新しい送信として扱う
    const n = Number(this._get(this.META.attemptCount) || 0);
    if (n >= this.MAX_ATTEMPTS) return "retryLimit";
    const last = Date.parse(this._get(this.META.lastAttemptAt) || "");
    if (Number.isFinite(last) && n >= 1) {
      const wait = this.RETRY_WAIT_MS[Math.min(n, this.RETRY_WAIT_MS.length) - 1];
      if (this._now() - last < wait) return "retryWait";
    }
    return null;
  },

  _recordAttempt(contentSha) {
    const same = this._get(this.META.attemptSha) === contentSha;
    const n = same ? Number(this._get(this.META.attemptCount) || 0) : 0;
    this._set(this.META.attemptSha, contentSha);
    this._set(this.META.attemptCount, String(n + 1));
    this._set(this.META.lastAttemptAt, new Date(this._now()).toISOString());
  },

  _readState() {
    try {
      return localStorage.getItem(STORAGE_KEY);
    } catch (_) {
      return null;
    }
  },

  // 実際の送信。失敗しても例外は外へ出さない（保存・画面操作を止めない）。
  // force: 前回と同じ内容でも、再送の上限を超えていても送る（「今すぐ送信」）
  // replaceToken: 利用者が相手側を確認して「置き換える」を選んだとき（v35.4）
  // 戻り値: confirmed=サーバーが受け付けたと確認できた ／ unconfirmed=送ったが確認できない ／ error=通信できなかった
  async flush({ force = false, replaceToken = null } = {}) {
    if (!this._active()) return { ok: false, skipped: "inactive" };
    if (Storage.readOnly) return { ok: false, skipped: "readOnly" };
    if (typeof navigator !== "undefined" && navigator.onLine === false) return { ok: false, skipped: "offline" };
    if (this._inFlight) {
      this._again = true;
      return { ok: false, skipped: "inFlight" };
    }
    this._inFlight = true;
    this._initLineage();
    const seqAtStart = this._seq;
    let gen = null;
    let mode = null;
    try {
      // 読み取り → 計算の間に、別の保存が入ることがある（その保存の世代付けは、別に進んでいる）。
      // 古い内容にその世代を、新しい内容に古い世代を付けてしまわないよう、世代付けが済み、かつ読んでから内容が
      // 変わっていないことを確かめてから先へ進む。変わっていたら読み直す（数回で収まらなければ、その保存が
      // 予約した次の送信に任せる）。
      let raw = null;
      let snap = null;
      let pinRead = null;
      for (let tries = 0; tries < 3 && snap === null; tries++) {
        if (this._stamping) await this._stamping;
        raw = this._readState();
        if (raw === null) return { ok: false, skipped: "noData" };
        pinRead = this._readJson(this.META.pin);
        const pinOk = pinRead && typeof pinRead.gen === "string" && (pinRead.noUi === true || Object.prototype.hasOwnProperty.call(pinRead, "ui")) ? pinRead : null;
        const candidate = await this.snapshotFromRaw(raw, pinOk);
        if (this._stamping) await this._stamping;
        if (this._readState() === raw) snap = candidate;
      }
      if (snap === null) return { ok: false, skipped: "changing" };
      const viewCount = this._saveCount;
      // ↓ここから送信の準備が済むまで await を挟まない（途中に別の保存が割り込まない）
      // 保存の外で内容が変わっていた場合（復元・使っていない間の保存・初回）は、いま気づいた時刻を世代にする。
      // 置き換えは、利用者が選んだ「いま」の世代にする（このあとの保存が、古い世代扱いにならないように）
      if (replaceToken || snap.contentSha256 !== this._get(this.META.stateSha)) {
        this._set(this.META.stateAt, this._nextSnapshotAt());
        this._set(this.META.stateSha, snap.contentSha256);
      }
      this._viewSha = snap.contentSha256;
      this._viewCount = viewCount;
      // 上書きを断られている間は、自動では送らない（「今すぐ送信」と「置き換える」は送る）
      if (!force && !replaceToken && this.conflictInfo()) return { ok: false, skipped: "conflict" };
      // 「同じ内容」を省くのは、サーバーにあると確認できた内容で、ほかに送りかけた内容が無いときだけ
      const attemptShaNow = this._get(this.META.attemptSha);
      const baseNow = this._get(this.META.base);
      const sentNow = this._sentList();
      if (!force && !replaceToken && snap.contentSha256 === baseNow && snap.contentSha256 === this._get(this.META.confirmedSha) && (attemptShaNow === null || attemptShaNow === snap.contentSha256) && sentNow.every((v) => v === snap.contentSha256)) {
        if (seqAtStart === this._seq) this._del(this.META.pending);
        return { ok: true, confirmed: true, skipped: "unchanged" };
      }
      if (!force && !replaceToken) {
        const gate = this._retryGate(snap.contentSha256);
        if (gate) return { ok: false, skipped: gate };
      }
      // 確認できた内容に戻ったが、そのあと別の内容を送って確認できていない（Sheets にはそちらが残っているかもしれない）。
      // 以前の確認は、いまの Sheets の根拠にならないので外す（このあと送る内容は、新しい世代の初回の送信として扱う）
      if (attemptShaNow !== null && attemptShaNow !== snap.contentSha256 && snap.contentSha256 === this._get(this.META.confirmedSha)) this._del(this.META.confirmedSha);
      // 世代と、その世代で送る ui を決める（ここまで await なし）
      gen = this._generation();
      let send = snap;
      if (snap.pinned && snap.pinned.gen === gen) {
        mode = "pinned";
        send = { ...snap, sha256: snap.pinned.sha256, rows: snap.pinned.rows };
      } else if (snap.contentSha256 === this._get(this.META.confirmedSha) || snap.contentSha256 === this._get(this.META.attemptSha) || (pinRead && pinRead.unknown === true && pinRead.gen === gen)) {
        mode = "legacy"; // この内容は送ったことがあるが、いまの世代の ui の控えが無い（旧版・控えの書き込み失敗・版の行き来・接続設定の入れ直しなど）
      } else {
        mode = "first";
        this._set(this.META.pin, JSON.stringify({ gen, ...snap.currentUi }));
      }
      this._recordAttempt(snap.contentSha256);
      const bases = [...new Set([baseNow, ...sentNow].filter((v) => typeof v === "string" && this.SHA_PATTERN.test(v)))];
      const wasSent = sentNow.includes(snap.contentSha256);
      this._addSent(snap.contentSha256);
      const epoch = this._get(this.META.epoch);
      const res = await this._post(this.buildPayload(send, this.getConfig().key, gen, { bases, replaceToken }));
      // 送信中に復元などがあった場合は、この応答で「知っている内容」を戻さない
      if (this._get(this.META.epoch) !== epoch) return { ok: false, skipped: "lineageChanged" };
      if (res.confirmed) {
        const list = this._sentList();
        this._saveSent(list.slice(list.indexOf(snap.contentSha256) + 1)); // この内容と、それより前に送った分を外す
        this._set(this.META.base, snap.contentSha256);
        this._del(this.META.conflict);
        this._del(this.META.noticeSeen); // 解決したら、次の異常はあらためて知らせる
        this._set(this.META.guard, res.guard === this.GUARD_VERSION ? "1" : "0");
        if (mode === "legacy") this._set(this.META.pin, JSON.stringify({ gen, ...snap.currentUi }));
        if (!res.duplicate && typeof res.syncedAt === "string" && /^\d{4}-\d{2}-\d{2}T/.test(res.syncedAt)) this._set(this.META.written, JSON.stringify({ at: res.syncedAt, gen }));
        this._del(this.META.errorInfo);
        this._set(this.META.lastConfirmedAt, new Date(this._now()).toISOString());
        this._set(this.META.confirmedSha, snap.contentSha256);
        this._del(this.META.lastError);
        this._del(this.META.attemptCount);
        this._del(this.META.attemptSha);
        if (seqAtStart === this._seq) this._del(this.META.pending); // 送信中に新しい保存があれば、未確認のまま残す
        return { ok: true, confirmed: true, duplicate: !!res.duplicate, written: !res.duplicate, mode, uiUnknown: mode === "legacy" };
      }
      // 送ったが、サーバーが受け付けたと確認できない。未確認のまま残す（未送信フラグも消さない）
      // 書き込みの前に断られた内容は、Sheets には無い（前にも送っていた場合は、そのとき書けたかもしれないので残す）
      if (!wasSent && this.PRE_WRITE_CODES.includes(res.serverError)) this._saveSent(this._sentList().filter((v) => v !== snap.contentSha256));
      if (res.current && this.CONFLICT_CODES.includes(res.serverError)) {
        this._set(this.META.guard, "1");
        this._set(this.META.conflict, JSON.stringify({ code: res.serverError, ...res.current }));
      }
      if (res.serverError) {
        this._set(this.META.lastError, `サーバーが受け付けませんでした（${res.serverError}）`);
        this._set(this.META.errorInfo, JSON.stringify({ gen, code: res.serverError, uiUnknown: mode === "legacy" }));
      } else {
        this._del(this.META.lastError);
        if (!this._keepRejection(gen)) this._del(this.META.errorInfo);
      }
      return { ok: false, unconfirmed: true, readable: !!res.readable, serverError: res.serverError || null, mode, uiUnknown: mode === "legacy" };
    } catch (e) {
      if (gen === null && this._viewSha === null) this._viewProblem = "unreadable"; // 送る内容を作れなかった（壊れている・新しい版）
      const msg = String((e && e.message) || e).slice(0, 200);
      this._set(this.META.lastError, msg);
      if (!this._keepRejection(gen)) this._set(this.META.errorInfo, JSON.stringify({ gen, code: "network", uiUnknown: mode === "legacy" }));
      console.warn("[BodyGarden] Google Sheets への送信に失敗（記録の保存には影響しません）", msg);
      return { ok: false, error: msg };
    } finally {
      this._inFlight = false;
      this._setView(this._viewSha, this._viewCount); // 結果を表示へ反映（描き直し）
      if (this._again) {
        this._again = false;
        this.schedule();
      }
    }
  },

  // POST（text/plain なのでプリフライトなし。接続キーは本文だけに入れ、URLには入れない）
  // 応答の本文まで読み終わるまでを、同じ時間制限（FETCH_TIMEOUT_MS）で区切る（読み取りが止まって送信が固まらないように）。
  // readBody=false（no-cors）のときは、応答は不透明で読めないので、本文は読まない。
  async _fetch(payload, mode, readBody) {
    const { endpoint } = this.getConfig();
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const t = ctrl ? setTimeout(() => ctrl.abort(), this.FETCH_TIMEOUT_MS) : null;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        mode,
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(payload),
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (!readBody) return { res, text: null };
      let text = null;
      try {
        text = await res.text();
      } catch (e) {
        if (e && e.name === "AbortError") throw e; // 時間切れは、通信の失敗として扱う
        text = null; // 読めなかった（応答が壊れている）
      }
      return { res, text };
    } finally {
      if (t !== null) clearTimeout(t);
    }
  },

  // まず応答を読める CORS で送る。読める環境なら、サーバーの答え（{ok:true}）で「確認済み」にできる。
  // CORS で失敗したときは、通信できないのか、応答を読めないだけなのか、区別できない。
  // 以前に読めたことがなければ、no-cors で一度だけ送り直して確かめる（同じ内容は、サーバーが重複として受け付ける）。
  //   no-cors が通れば「いまは応答を読めない（blind）」。この回は確認できない。
  //   no-cors も通らなければ、通信できていないので例外にする。
  // 「読めない環境」を、一度の失敗で固定しない（毎回、まず CORS を試す）。時間切れ（AbortError）は、読めない
  // こととは別の通信の問題なので、確かめの送信もしない。
  async _post(payload) {
    const mode = this._get(this.META.sendMode);
    let got;
    try {
      got = await this._fetch(payload, "cors", true);
    } catch (e) {
      if (mode === "cors" || (e && e.name === "AbortError")) throw e; // 以前は読めていた／時間切れ → 通信の失敗
      await this._fetch(payload, "no-cors", false);
      this._set(this.META.sendMode, "blind");
      return { confirmed: false, readable: false };
    }
    this._set(this.META.sendMode, "cors");
    return this._readResponse(got);
  },

  _readResponse({ res, text }) {
    let body = null;
    try {
      if (typeof text !== "string") throw new Error("no body");
      body = JSON.parse(text);
    } catch (_) {
      return { confirmed: false, readable: true, serverError: "bad_response" };
    }
    if (res.ok && body && body.ok === true) return { confirmed: true, readable: true, duplicate: body.duplicate === true, syncedAt: typeof body.syncedAt === "string" ? body.syncedAt : null, guard: body.guard };
    const code = body && typeof body.error === "string" ? body.error.replace(/[^A-Za-z0-9_]/g, "").slice(0, 40) : "";
    return { confirmed: false, readable: true, serverError: code || `http_${res.status}`, current: this._readCurrentInfo(body && body.current) };
  },

  // 相手側の情報は、形式を確かめた値だけを使う（画面に出すので）
  _readCurrentInfo(v) {
    if (!v || typeof v !== "object" || typeof v.replaceToken !== "string" || !this.SHA_PATTERN.test(v.replaceToken)) return null;
    const counts = {};
    for (const [k, n] of Object.entries(v.counts && typeof v.counts === "object" ? v.counts : {})) {
      if (this.TOP_KEY_PATTERN.test(k) && Number.isInteger(n) && n >= 0) counts[k] = n;
    }
    return {
      replaceToken: v.replaceToken,
      at: typeof v.at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v.at) ? v.at : "",
      schemaVersion: Number.isInteger(v.schemaVersion) ? v.schemaVersion : null,
      counts,
      readable: v.readable === true,
    };
  },

  sendNow() {
    return this.flush({ force: true });
  },

  // 相手側を確認した利用者が「この端末の内容で置き換える」を選んだ。見せた後に Sheets が変わっていれば、また断られる
  replaceRemote(replaceToken) {
    if (typeof replaceToken !== "string" || !this.SHA_PATTERN.test(replaceToken)) return Promise.resolve({ ok: false, skipped: "noToken" });
    return this.flush({ force: true, replaceToken });
  },

  // 起動時に一度だけ呼ぶ。保存後のフック・オンライン復帰・起動時の再送を結びつける。
  init() {
    this._initLineage(); // 接続設定の変更が confirmedSha を消す前に、起動のたびに確かめる
    Storage.onSaved = () => this._onSaved();
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("online", () => {
        if (this._get(this.META.pending) === "1") this.schedule();
      });
    }
    this._startupCheck().catch(() => {});
  },

  // 起動時: 未確認が残っている、または確認できた内容と違う（復元など、保存の外で変わった場合も含む）なら再送を予約。
  // 実際に送るかどうかは、flush の再送の上限が決める（起動のたびに無限に送り直さない）。
  async _startupCheck() {
    if (!this._active()) return;
    // 表示の判定（いまの内容の SHA）を先に済ませる。予約・送信が止まっても（オフライン・読み取り専用・上限）、「確認中」のまま残さない
    const pend = this._get(this.META.pending) === "1";
    const count = this._saveCount;
    let raw = null;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch (_) {
      raw = null;
    }
    let snap = null;
    if (raw !== null) {
      try {
        snap = await this.snapshotFromRaw(raw);
      } catch (_) {
        snap = null;
      }
    }
    if (count === this._saveCount && this._viewCount < count) {
      if (snap) this._setView(snap.contentSha256, count, "startup");
      else {
        this._viewProblem = raw === null ? "noData" : "unreadable";
        this._setView(null, count, "startup");
      }
    }
    if (pend) return this.schedule();
    if (snap === null) return;
    const att = this._get(this.META.attemptSha);
    const sha = snap.contentSha256;
    if (sha !== this._get(this.META.confirmedSha) || sha !== this._get(this.META.base) || (att !== null && att !== sha) || this._sentList().some((v) => v !== sha)) this.schedule();
  },
};
