// Body Garden — JSONバックアップ（書き出し・読み込み検証・復元・ロールバック）
// DOMには触れない。localStorage操作と検証だけを担当する（UIは ui-backup.js）。
//
// 方針
//  - 外部ファイルへの書き出しが主。localStorage内の退避（preRestore）は補助。
//  - 読み込みは localStorage に触れる前にすべて検証する。1つでも失敗したら何も変えない。
//  - 現在より新しい schemaVersion のファイルは拒否する。古い版は strict な移行を通す。
//  - 取り込むデータは innerHTML に入る経路があるため、日付・時刻・id・列挙値は厳密な書式で検証する。

const Backup = {
  APP_ID: "body-garden",
  KIND: "full-backup",
  FORMAT_VERSION: 1,
  MAX_BYTES: 5 * 1024 * 1024,
  MAX_ITEMS: 20000,
  // 文字数の上限は「巨大入力の抑止」が目的。通常の入力欄（maxlengthなし）で作れるデータを拒否しないよう緩くしてある
  LIMITS: { name: 500, unit: 100, text: 5000 },
  PRE_RESTORE_KEY: `${STORAGE_KEY}.preRestore`, // 値は退避した生データそのもの
  PRE_RESTORE_AT_KEY: `${STORAGE_KEY}.preRestoreAt`, // 退避した日時（ISO）
  META_LAST_BACKUP_KEY: "bodyGarden.meta.lastBackupAt", // state外に置く（バックアップ自身に含めない）
  COUNT_KEYS: [
    "dailyRecords", "proteinEntries", "conditionEntries", "cycleEntries", "injections", "proteinProducts", "registeredFoods",
    "stockProducts", "stockOrders", "stockAdjustments",
    "bowelEntries", "dayMarks", "placentaEntries", "skinEntries",
    "careItems", "careEvents", "measureSources",
  ],
  // v9 で増えた記録（v10 の肌の記録は RECORD_LISTS）
  V9_LISTS: ["bowelEntries", "dayMarks", "placentaEntries"],
  // 日付を持つ、アプリの画面から入力する記録（最新の記録日の計算に使う）
  RECORD_LISTS: ["bowelEntries", "dayMarks", "placentaEntries", "skinEntries"],
  // v11 で増えた一覧。日付を持つ入力記録ではないので、RECORD_LISTS（最新の記録日）には入れない
  V11_LISTS: ["careItems", "careEvents", "measureSources"],
  // 復元・「復元前に戻す」で、置き換え後に無くなる記録を数えて、本人の確認を必須にする対象（v36.4）
  LOST_KEYS: ["bowelEntries", "dayMarks", "placentaEntries", "skinEntries", "cycleEntries", "careItems", "careEvents", "measureSources"],
  LIST_LABELS: {
    bowelEntries: "排便の記録",
    dayMarks: "「なし」の宣言",
    placentaEntries: "プラセンタの記録",
    skinEntries: "肌の記録",
    cycleEntries: "月経の記録",
    careItems: "ケア商品",
    careEvents: "ケアの出来事",
    measureSources: "肌の測定元",
    skinSource: "測定元の指定が外れる・変わる肌の記録",
    goalHistory: "目標・モードの履歴",
    stockProducts: "薬剤名",
    stockOrders: "在庫の注文",
    stockAdjustments: "在庫の調整",
  },
  // 後の版で増えた件数。旧バックアップや、旧アプリの「保存データをそのまま書き出す」には件数の記載が無いので、記載があるときだけ照合する
  // v9 のファイルでも任意扱い（v35 の「保存データをそのまま書き出す」は、件数欄が10項目だけのため）
  // skinEntries は版に関係なく任意（v36.4）。v10 のファイルでも、v36.3 が「保存データをそのまま書き出す」と件数欄が無いため。
  // 件数欄があるときは、どの版でも一致を必須にする。件数欄が無く記録が1件以上あるときは、本人の確認を必須にする
  OPTIONAL_COUNT_KEYS: ["stockProducts", "stockOrders", "stockAdjustments", "bowelEntries", "dayMarks", "placentaEntries", "skinEntries", "careItems", "careEvents", "measureSources"],
  KNOWN_TOP_KEYS: [
    "schemaVersion", "profile", "goals", "dailyRecords", "proteinEntries", "conditionEntries", "cycleEntries",
    "guardrails", "injections", "injectionSchedule", "injectionStock", "proteinProducts", "registeredFoods", "ui",
    "stockProducts", "stockOrders", "stockAdjustments", "bowelEntries", "dayMarks", "placentaEntries", "skinEntries", "careItems", "careEvents", "measureSources",
  ],
  SCREENS: ["home", "records", "injection", "composition", "settings"],

  // ============ 書き出し ============

  counts(state) {
    const out = {};
    for (const k of this.COUNT_KEYS) out[k] = Array.isArray(state[k]) ? state[k].length : 0;
    return out;
  },

  // 生データ（新しい版のデータの書き出し等）を、将来のアプリが読める包みに入れる。中身は検証しない
  wrapRaw(raw, now = new Date()) {
    let state;
    try {
      state = JSON.parse(raw);
    } catch (_) {
      return raw;
    }
    if (!this._isObj(state) || !Number.isInteger(state.schemaVersion)) return raw;
    return JSON.stringify(this.buildEnvelope(state, now), null, 2);
  },

  buildEnvelope(state, now = new Date()) {
    return {
      app: this.APP_ID,
      kind: this.KIND,
      formatVersion: this.FORMAT_VERSION,
      schemaVersion: state.schemaVersion,
      exportedAt: now.toISOString(),
      counts: this.counts(state),
      state,
    };
  },

  fileName(now = new Date()) {
    const p = (n) => String(n).padStart(2, "0");
    return `body-garden-backup-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.json`;
  },

  serialize(state, now = new Date()) {
    return JSON.stringify(this.buildEnvelope(state, now), null, 2);
  },

  getLastBackupAt() {
    try {
      return localStorage.getItem(this.META_LAST_BACKUP_KEY);
    } catch (_) {
      return null;
    }
  },

  setLastBackupAt(iso) {
    try {
      localStorage.setItem(this.META_LAST_BACKUP_KEY, iso);
    } catch (_) {
      // 記録できなくてもバックアップ自体は有効
    }
  },

  // 最後の「書き出し操作」または利用開始から7日以上たっているか。
  // 外部ファイルが実際にFiles/iCloud Drive等へ保存されたことまでは、ブラウザから確認できない。
  backupReminder(state, lastBackupAt = this.getLastBackupAt(), now = new Date()) {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const nowMs = now instanceof Date && Number.isFinite(now.getTime()) ? now.getTime() : NaN;
    if (!Number.isFinite(nowMs)) return { due: false, days: null, basis: null };

    let basis = null;
    let basisDate = null;
    if (typeof lastBackupAt === "string" && lastBackupAt) {
      const d = new Date(lastBackupAt);
      if (Number.isFinite(d.getTime())) {
        basis = "lastBackup";
        basisDate = d;
      }
    }
    if (!basisDate) {
      const start = state && state.profile && state.profile.startDate;
      if (this._isRealISODate(start)) {
        const [y, m, d] = start.split("-").map(Number);
        basis = "startDate";
        basisDate = new Date(y, m - 1, d, 0, 0, 0, 0);
      }
    }
    if (!basisDate || basisDate.getTime() > nowMs) return { due: false, days: null, basis };
    const days = Math.floor((nowMs - basisDate.getTime()) / DAY_MS);
    return { due: days >= 7, days, basis };
  },

  // 書き出す内容を、復元時と同じ検証にかけてみる。通らないデータは、書き出せても復元できない。
  selfCheck(json) {
    const r = this.parse(json, null);
    return r.ok ? { ok: true } : { ok: false, message: r.message, details: r.details || [] };
  },

  // ファイルとして書き出す。iOS等ではファイルを共有シートへ、それ以外はダウンロード。
  // 戻り値: { ok, method: "share"|"download", cancelled?, fileName, selfCheck }
  async exportFile(state) {
    const now = new Date();
    const json = this.serialize(state, now);
    const fileName = this.fileName(now);
    const selfCheck = this.selfCheck(json);

    const ua = navigator.userAgent || "";
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (isIOS && typeof File === "function" && navigator.canShare && navigator.share) {
      try {
        const file = new File([json], fileName, { type: "application/json" });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: "Body Garden バックアップ" });
          this.setLastBackupAt(now.toISOString());
          return { ok: true, method: "share", fileName, selfCheck };
        }
      } catch (e) {
        if (e && e.name === "AbortError") return { ok: false, cancelled: true, method: "share", fileName, selfCheck };
        // 共有に失敗したらダウンロードへ進む
      }
    }

    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    this.setLastBackupAt(now.toISOString());
    return { ok: true, method: "download", fileName, selfCheck };
  },

  // ============ 読み込み検証 ============
  // parse() は localStorage に一切触れない。成功すると取り込み候補の state（変換済みの複製）を返す。
  // 戻り値: { ok:true, state, envelope, summary, warnings } | { ok:false, code, message, details }

  parse(text, currentState) {
    const fail = (code, message, details) => ({ ok: false, code, message, details: details || [] });

    if (typeof text !== "string" || text.trim() === "") {
      return fail("EMPTY", "ファイルが空です。");
    }
    // 1文字は1バイト以上なので、文字数だけで上限を超える入力は、全量をコピーせずに弾く
    if (text.length > this.MAX_BYTES) {
      return fail("TOO_LARGE", "ファイルが大きすぎます（上限5MB）。Body Gardenのバックアップではない可能性があります。");
    }
    // 文字数ではなくUTF-8バイト数で上限を判定する
    const bytes = typeof TextEncoder === "function" ? new TextEncoder().encode(text).length : text.length;
    if (bytes > this.MAX_BYTES) {
      return fail("TOO_LARGE", "ファイルが大きすぎます（上限5MB）。Body Gardenのバックアップではない可能性があります。");
    }

    let env;
    try {
      env = JSON.parse(text);
    } catch (_) {
      return fail("NOT_JSON", "JSONとして読み込めませんでした。ファイルが壊れているか、別の形式です。");
    }

    if (!this._isObj(env) || env.app !== this.APP_ID || env.kind !== this.KIND || !this._isObj(env.state)) {
      return fail("NOT_BODY_GARDEN", "Body Gardenのバックアップファイルではありません。");
    }
    if (env.formatVersion !== this.FORMAT_VERSION) {
      return fail("UNSUPPORTED_FORMAT", "このバックアップの形式（formatVersion）には対応していません。");
    }

    const fileVersion = env.state.schemaVersion;
    if (!Number.isInteger(fileVersion) || fileVersion < 1) {
      return fail("INVALID_SCHEMA_VERSION", "データの版（schemaVersion）が正しくありません。");
    }
    if (env.schemaVersion !== fileVersion) {
      return fail("INVALID_SCHEMA_VERSION", "ファイル情報とデータの版（schemaVersion）が一致しません。");
    }
    if (fileVersion > SCHEMA_VERSION) {
      return fail(
        "NEWER_SCHEMA",
        `新しいバージョンのアプリ（データ形式 v${fileVersion}）で作成されたファイルです。このアプリ（v${SCHEMA_VERSION}）では読み込めません。アプリを更新してから読み込んでください。`
      );
    }

    // 件数の整合（ファイルの一部が欠けた・書き換えられたことの検出）。移行前のデータで比較する。
    if (!this._isObj(env.counts)) {
      return fail("INVALID_STRUCTURE", "ファイルの件数情報（counts）がありません。");
    }
    const actual = this.counts(env.state);
    const mismatches = [];
    const uncounted = [];
    for (const k of this.COUNT_KEYS) {
      if (this.OPTIONAL_COUNT_KEYS.includes(k) && env.counts[k] === undefined) {
        if (actual[k] > 0) uncounted.push(k);
        continue;
      }
      if (env.counts[k] !== actual[k]) mismatches.push(`${k}: 記載 ${env.counts[k]} 件／実際 ${actual[k]} 件`);
    }
    if (mismatches.length > 0) {
      return fail("INTEGRITY", "件数がファイル情報と一致しません。ファイルが欠けているか、書き換えられています。", mismatches);
    }

    // 移行は複製に対して行う（元のオブジェクトは変えない）
    let candidate;
    try {
      candidate = Storage.migrate(JSON.parse(JSON.stringify(env.state)), { strict: true });
    } catch (e) {
      return fail("MIGRATION_FAILED", "古い形式のデータを現在の形式へ変換できませんでした。", [String(e && e.message)]);
    }

    const warnings = [];
    // 件数の記載が無いのに記録があるファイルは、欠けていても気づけないので、本人の確認を必要とする
    const mustConfirm = [];
    if (uncounted.length) {
      const names = uncounted.map((k) => `${this.LIST_LABELS[k]} ${actual[k]}件`).join("、");
      const note = `件数情報がないため、その件数は照合していません（${names}）。`;
      warnings.push(note);
      mustConfirm.push(note);
    }
    if (fileVersion < 9) warnings.push("このバックアップには排便・補給なし・プラセンタの項目がありません。これらは空になります。");
    if (fileVersion < 10) warnings.push("このバックアップには肌の記録の項目がありません。肌の記録は空になります（いまの肌の記録は、復元すると消えます）。");
    if (fileVersion < 11) warnings.push("このバックアップには肌の測定元とケアの項目がありません。これらは空になります（いまの測定元の指定は、復元すると消えます）。このバックアップより後に足した記録も消えます。復元の前に、いまのデータを書き出してください。");
    // 在庫の設定が無いバックアップ（開発中の形式）は、初期値を入れる。既存の投与済みの記録は削除せず、
    // 実記録かテスト用か判別できないので「要確認」にする（24本から自動で差し引かない）
    if (this._isObj(candidate) && candidate.schemaVersion === SCHEMA_VERSION) {
      if (!candidate.injectionSchedule && typeof createDefaultInjectionSchedule === "function") candidate.injectionSchedule = createDefaultInjectionSchedule();
      const noStock = !candidate.injectionStock && typeof applyStockBaseline === "function";
      if (noStock) applyStockBaseline(candidate);
      // v5以降のファイルに在庫の設定が無いとき（移行の中で初期値が入る場合を含む）は知らせる
      if (noStock || (fileVersion >= 5 && !this._isObj(env.state.injectionStock))) {
        warnings.push("在庫（残本数）の設定がないため、初期値を入れました。既存の投与記録は、使用本数に含めるかどうかの確認が必要な状態にしています。");
      }
      if (this._isObj(candidate.injectionStock)) {
        for (const k of ["openingBreakdown", "openingBreakdownAt", "openingPurchase"]) {
          if (candidate.injectionStock[k] === undefined) candidate.injectionStock[k] = null;
        }
      }
    }
    // 古い形式（v4など）の移行で、在庫の確認待ちの記録ができたときも、取り込む前に知らせる
    if (this._isObj(candidate) && Array.isArray(candidate.injections) && fileVersion < SCHEMA_VERSION) {
      const n = candidate.injections.filter((r) => r && r.status === "administered" && r.stockCount === "review").length;
      if (n > 0) warnings.push(`投与済みの記録が${n}件あります。在庫（残本数）への数え方は、取り込み後に本人が確認する状態（要確認）になります。`);
    }
    // 未知の最上位キーは取り込まない
    for (const k of Object.keys(candidate)) {
      if (!this.KNOWN_TOP_KEYS.includes(k)) {
        delete candidate[k];
        warnings.push(`未知の項目「${String(k).slice(0, 40)}」は取り込みません。`);
      }
    }

    const result = this.validateState(candidate);
    warnings.push(...result.warnings);
    // 未来の日付の肌の記録は、そのまま取り込み、分析には含めない。取り込む前に本人の確認を必須にする
    const futureSkin = this._futureSkinCount(candidate);
    if (futureSkin > 0 && result.errors.length === 0) {
      mustConfirm.push(`肌の記録に未来の日付が${futureSkin}件あります。記録はそのまま取り込みますが、周期の区分など分析には含めません。`);
    }
    if (result.errors.length > 0) {
      return fail("INVALID_STRUCTURE", "データの内容に問題があるため読み込めません。", result.errors.slice(0, 5).concat(result.errors.length > 5 ? [`ほか ${result.errors.length - 5} 件`] : []));
    }

    if (candidate.schemaVersion !== SCHEMA_VERSION) {
      return fail("MIGRATION_FAILED", "変換後のデータの版が現在の版と一致しません。");
    }

    const summary = this.summarize(candidate, currentState, fileVersion);
    summary.mustConfirm = mustConfirm;
    return {
      ok: true,
      state: candidate,
      envelope: { exportedAt: env.exportedAt, schemaVersion: fileVersion, counts: env.counts },
      summary,
      warnings,
    };
  },

  // 体組成が1項目でも入っている日の数（確認画面の表示用）
  _compositionDays(state) {
    return (Array.isArray(state.dailyRecords) ? state.dailyRecords : []).filter(
      (r) => r && r.bodyComposition && typeof r.bodyComposition === "object" && Object.values(r.bodyComposition).some((v) => v !== null && v !== undefined)
    ).length;
  },

  // 体重が入っている日の数（確認画面の表示用。counts() は書き出しの整合確認に使うので変えない）
  _weightRecords(state) {
    return (Array.isArray(state.dailyRecords) ? state.dailyRecords : []).filter((r) => r && typeof r.weight === "number");
  },

  // 実際に記録された日付のうち最新の日。
  // 未来の注射予定（scheduledAt / regularDate）は「記録」ではないため比較対象にしない。
  // 投与済み注射は administeredAt のみを使う。
  latestRecordDate(state) {
    if (!state) return null;
    const dates = [];
    const push = (v) => {
      if (this._isRealISODate(v)) dates.push(v);
    };

    for (const r of Array.isArray(state.dailyRecords) ? state.dailyRecords : []) push(r && r.date);
    for (const r of Array.isArray(state.proteinEntries) ? state.proteinEntries : []) push(r && r.date);
    for (const r of Array.isArray(state.conditionEntries) ? state.conditionEntries : []) push(r && r.date);
    for (const k of this.RECORD_LISTS) {
      // 肌の記録の未来日は最後の記録日にしない（復元の新旧比較・Sheets の最新記録日を、先の日付にしない）。ほかの記録は従来どおり
      const today = k === "skinEntries" ? this._today() : null;
      for (const r of Array.isArray(state[k]) ? state[k] : []) if (!(today && r && r.date > today)) push(r && r.date);
    }
    for (const r of Array.isArray(state.cycleEntries) ? state.cycleEntries : []) {
      push(r && r.startDate);
      push(r && r.endDate);
    }
    for (const r of Array.isArray(state.injections) ? state.injections : []) {
      if (r && r.status === "administered") push(r.administeredAt);
    }
    // 取り消していない入庫日と調整日（発注日・到着予定日は「記録した出来事の日」に含めない）
    for (const o of Array.isArray(state.stockOrders) ? state.stockOrders : []) {
      for (const r of o && Array.isArray(o.receipts) ? o.receipts : []) if (r && !r.voidedAt) push(r.date);
    }
    for (const a of Array.isArray(state.stockAdjustments) ? state.stockAdjustments : []) if (a && !a.voidedAt) push(a.date);
    dates.sort();
    return dates.length ? dates[dates.length - 1] : null;
  },

  _lastWeight(state) {
    const list = this._weightRecords(state).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const last = list[list.length - 1];
    return last ? { date: last.date, value: last.weight } : null;
  },

  _lastAdministered(state) {
    const list = (Array.isArray(state && state.injections) ? state.injections : [])
      .filter((r) => r && r.status === "administered" && this._isRealISODate(r.administeredAt))
      .slice()
      .sort((a, b) => {
        const d = String(a.administeredAt).localeCompare(String(b.administeredAt));
        if (d !== 0) return d;
        const t = String(a.administeredTime || "").localeCompare(String(b.administeredTime || ""));
        if (t !== 0) return t;
        return (Number.isFinite(a.id) ? a.id : 0) - (Number.isFinite(b.id) ? b.id : 0);
      });
    const last = list[list.length - 1];
    return last ? { date: last.administeredAt } : null;
  },

  // 残本数の計算は stock-logic.js の1か所だけ（式を複製しない）
  _stockRemaining(state) {
    if (typeof StockLogic === "undefined" || !state || !state.injectionStock || !Array.isArray(state.injections)) return null;
    const initial = state.injectionStock.initialPens;
    if (typeof initial !== "number" || !Number.isFinite(initial)) return null;
    return StockLogic.summary(state).remaining;
  },

  // 在庫の記録の比較用: 数える投与の件数と、注文・入庫・調整の id と状態
  _stockFacts(state) {
    const list = (v) => (Array.isArray(v) ? v.filter((x) => this._isObj(x)) : []);
    const orders = new Map();
    const receipts = new Map();
    for (const o of list(state && state.stockOrders)) {
      orders.set(o.id, o.updatedAt || "");
      for (const r of list(o.receipts)) receipts.set(r.id, !!r.voidedAt);
    }
    const adjustments = new Map(list(state && state.stockAdjustments).map((a) => [a.id, !!a.voidedAt]));
    const counted = list(state && state.injections).filter((r) => r.status === "administered" && r.stockCount !== "review" && r.stockCount !== "excluded").length;
    return { orders, receipts, adjustments, counted };
  },

  _representative(state) {
    if (!state) return null;
    return {
      latestRecordDate: this.latestRecordDate(state),
      lastWeight: this._lastWeight(state),
      lastInjection: this._lastAdministered(state),
      stockRemaining: this._stockRemaining(state),
      stockFacts: this._stockFacts(state),
    };
  },

  _freshness(incoming, current) {
    const reasons = [];
    if (!incoming || !current) return { older: false, reasons };
    if (current.latestRecordDate && (!incoming.latestRecordDate || incoming.latestRecordDate < current.latestRecordDate)) {
      reasons.push("バックアップの最後の記録日が、現在より前です。");
    }
    // 残本数の大小では判断しない（入庫で残数が増えるため）
    const cur = current.stockFacts;
    const inc = incoming.stockFacts;
    if (cur && inc) {
      if (inc.counted < cur.counted) reasons.push("バックアップの投与の記録（在庫に数える分）が、現在より少なくなっています。");
      const missing = (name) => [...cur[name].keys()].some((k) => !inc[name].has(k));
      if (missing("orders") || missing("receipts") || missing("adjustments")) reasons.push("現在ある在庫の注文・入庫・調整が、バックアップにありません。");
      const unvoided = (name) => [...cur[name]].some(([k, voided]) => voided && inc[name].get(k) === false);
      const olderOrder = [...cur.orders].some(([k, at]) => inc.orders.has(k) && inc.orders.get(k) < at);
      if (unvoided("receipts") || unvoided("adjustments") || olderOrder) reasons.push("在庫の注文・入庫・調整の内容が、バックアップの方が古くなっています。");
    }
    return { older: reasons.length > 0, reasons };
  },

  // 現在あるのに、置き換え後の内容に無い記録の件数（LOST_KEYS。id と createdAt の両方で照合。id は削除後に再利用されるため）。
  // 件数の増減ではなく「現在ある記録のうち、置き換え後に id|createdAt が同じものが無い件数」で数える
  // （差し替わって件数が同じ場合を見逃さない）。中身の編集だけが巻き戻る場合は検出しない
  lostRecords(incoming, current) {
    const out = {};
    const keyOf = (r) => `${r.id}|${r.createdAt}`;
    for (const k of this.LOST_KEYS) {
      const cur = current && Array.isArray(current[k]) ? current[k].filter((r) => this._isObj(r)) : [];
      const inc = new Set((incoming && Array.isArray(incoming[k]) ? incoming[k] : []).filter((r) => this._isObj(r)).map(keyOf));
      out[k] = cur.filter((r) => !inc.has(keyOf(r))).length;
    }
    const sources = this._lostSkinSources(incoming, current);
    if (sources) out.skinSource = sources;
    // 目標・モードの履歴は goals の中にあるので、別に数える（id と timestamp で照合）
    const historyOf = (s) => (s && s.goals && Array.isArray(s.goals.goalHistory) ? s.goals.goalHistory.filter((h) => this._isObj(h)) : []);
    const kept = new Set(historyOf(incoming).map((h) => `${h.id}|${h.timestamp}`));
    const lostHistory = historyOf(current).filter((h) => !kept.has(`${h.id}|${h.timestamp}`)).length;
    if (lostHistory) out.goalHistory = lostHistory;
    return out;
  },

  // 今は測定元が分かる肌の記録で、置き換え後に同じ記録の測定元が無くなる・別のものになる件数。
  // 記録そのものが無くなる分は skinEntries で数える
  _lostSkinSources(incoming, current) {
    const list = (s, k) => (s && Array.isArray(s[k]) ? s[k].filter((r) => this._isObj(r)) : []);
    const keyOf = (r) => `${r.id}|${r.createdAt}`;
    const sourceOf = (s) => {
      const byId = new Map(list(s, "measureSources").map((m) => [m.id, m]));
      return (e) => {
        if (e.measureSourceId === undefined || e.measureSourceId === null) return null;
        const m = byId.get(e.measureSourceId);
        return `${e.measureSourceId}|${m ? m.createdAt : ""}`;
      };
    };
    const curOf = sourceOf(current);
    const incOf = sourceOf(incoming);
    const inc = new Map(list(incoming, "skinEntries").map((r) => [keyOf(r), r]));
    return list(current, "skinEntries").filter((e) => curOf(e) !== null && inc.has(keyOf(e)) && incOf(inc.get(keyOf(e))) !== curOf(e)).length;
  },

  // 「復元前のデータに戻す」で、今の画面から外れる記録の件数（LOST_KEYS）。読めなければ null
  preRestoreLoss() {
    try {
      const pre = JSON.parse(localStorage.getItem(this.PRE_RESTORE_KEY));
      const cur = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (!this._isObj(pre) || !this._isObj(cur)) return null;
      return this.lostRecords(pre, cur);
    } catch (_) {
      return null;
    }
  },

  summarize(candidate, currentState, fileVersion) {
    const dates = this._weightRecords(candidate).map((r) => r.date).sort();
    const representative = {
      incoming: this._representative(candidate),
      current: currentState ? this._representative(currentState) : null,
    };
    const freshness = this._freshness(representative.incoming, representative.current);
    const lost = this.lostRecords(candidate, currentState);
    for (const k of [...this.LOST_KEYS, "skinSource", "goalHistory"]) {
      if (lost[k] > 0) freshness.reasons.push(`現在ある${this.LIST_LABELS[k]}のうち${lost[k]}件が、バックアップにありません。`);
    }
    freshness.older = freshness.reasons.length > 0;
    return {
      fileVersion,
      currentVersion: SCHEMA_VERSION,
      migrated: fileVersion !== SCHEMA_VERSION,
      incoming: this.counts(candidate),
      current: currentState ? this.counts(currentState) : null,
      weightDays: { incoming: this._weightRecords(candidate).length, current: currentState ? this._weightRecords(currentState).length : null },
      compositionDays: { incoming: this._compositionDays(candidate), current: currentState ? this._compositionDays(currentState) : null },
      range: dates.length > 0 ? { from: dates[0], to: dates[dates.length - 1] } : null,
      representative,
      freshness,
    };
  },

  // ---- 構造・書式の検証 ----
  validateState(s) {
    const errors = [];
    const warnings = [];
    const err = (m) => errors.push(m);
    const warn = (m) => warnings.push(m);
    const isObj = (v) => this._isObj(v);
    const num = (v) => typeof v === "number" && Number.isFinite(v);
    const numOrNull = (v) => v === null || num(v);
    const str = (v, max) => typeof v === "string" && v.length <= max;
    const strOrNull = (v, max) => v === null || str(v, max);
    const date = (v) => this._isRealISODate(v);
    const dateOrNull = (v) => v === null || date(v);
    const time = (v) => v === null || (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v));
    const id = (v) => (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v));
    // 記録・履歴のidはアプリが連番で振る正の整数。編集・削除が parseInt で動くため、それ以外は拒否する
    const intId = (v) => Number.isSafeInteger(v) && v > 0;
    const ts = (v) => typeof v === "string" && v.length <= 40 && /^[0-9TZ:.+-]+$/.test(v);
    const tsOrNull = (v) => v === null || ts(v);
    const oneOf = (v, list) => list.includes(v);

    if (!isObj(s)) return { errors: ["データがオブジェクトではありません"], warnings };

    // profile
    if (!isObj(s.profile)) {
      err("profile がありません");
    } else {
      const p = s.profile;
      for (const k of ["heightCm", "startWeight", "proteinTarget", "bmiMaintenanceAlert", "bmiLowerLine"]) {
        if (!num(p[k])) err(`profile.${k} が数値ではありません`);
      }
      if (num(p.heightCm) && p.heightCm <= 0) err("profile.heightCm は0より大きい数値が必要です");
      if (num(p.startWeight) && p.startWeight <= 0) err("profile.startWeight は0より大きい数値が必要です");
      if (!dateOrNull(p.startDate === undefined ? null : p.startDate)) err("profile.startDate が日付(YYYY-MM-DD)ではありません");
      const R = typeof VALIDATION_RANGES !== "undefined" ? VALIDATION_RANGES : null;
      if (R && num(p.heightCm) && (p.heightCm < R.heightCm.min || p.heightCm > R.heightCm.max)) warn("身長が通常の範囲外です");
      if (R && num(p.startWeight) && (p.startWeight < R.weightKg.min || p.startWeight > R.weightKg.max)) warn("開始体重が通常の範囲外です");
    }

    // goals
    if (!isObj(s.goals)) {
      err("goals がありません");
    } else {
      const g = s.goals;
      const checkGoal = (goal, name, required) => {
        if (goal === null || goal === undefined) {
          if (required) err(`goals.${name} がありません`);
          return;
        }
        if (!isObj(goal)) return err(`goals.${name} がオブジェクトではありません`);
        if (!oneOf(goal.type, ["weight", "bmi"])) err(`goals.${name}.type が不正です`);
        if (!num(goal.value)) err(`goals.${name}.value が数値ではありません`);
        if (!dateOrNull(goal.achievedAt === undefined ? null : goal.achievedAt)) err(`goals.${name}.achievedAt が日付ではありません`);
        const c = goal.postAchievementChoice === undefined ? null : goal.postAchievementChoice;
        if (!(c === null || oneOf(c, ["nextGoal", "maintain"]))) err(`goals.${name}.postAchievementChoice が不正です`);
        if (goal.targetSetOn !== undefined && !date(goal.targetSetOn)) err(`goals.${name}.targetSetOn が日付ではありません`);
      };
      checkGoal(g.goal1, "goal1", true);
      checkGoal(g.goal2, "goal2", false);
      if (!oneOf(g.activeGoal, [1, 2])) err("goals.activeGoal が不正です");
      if (g.activeGoal === 2 && !g.goal2) err("goals.activeGoal が2ですが goal2 がありません");
      if (!oneOf(g.mode, ["reduction", "maintenancePrep", "maintenance"])) err("goals.mode が不正です");
      const mr = g.maintenanceReason === undefined ? null : g.maintenanceReason;
      if (!(mr === null || oneOf(mr, ["goalChoice", "bmi21", "bmi20"]))) err("goals.maintenanceReason が不正です");
      if (!Array.isArray(g.goalHistory)) {
        err("goals.goalHistory が配列ではありません");
      } else {
        if (g.goalHistory.length > this.MAX_ITEMS) err("goalHistory の件数が多すぎます");
        const seen = new Set();
        g.goalHistory.forEach((h, i) => {
          if (!isObj(h)) return err(`goalHistory[${i}] がオブジェクトではありません`);
          if (!intId(h.id)) err(`goalHistory[${i}].id が不正です`);
          else if (seen.has(h.id)) err(`goalHistory[${i}].id が重複しています`);
          else seen.add(h.id);
          if (!ts(h.timestamp)) err(`goalHistory[${i}].timestamp が不正です`);
          if (h.goalKey !== undefined && !oneOf(h.goalKey, ["goal1", "goal2"])) err(`goalHistory[${i}].goalKey が不正です`);
          if (!oneOf(h.type, ["achieved", "choiceMade", "edited"])) err(`goalHistory[${i}].type が不正です`);
          // v36.8+ の項目（無い旧履歴はそのまま通す）
          const d = h.detail;
          if (d === undefined) return;
          if (!isObj(d)) return err(`goalHistory[${i}].detail がオブジェクトではありません`);
          const modes = ["reduction", "maintenancePrep", "maintenance"];
          const shot = (v) => v === null || (isObj(v) && oneOf(v.type, ["weight", "bmi"]) && num(v.value) && numOrNull(v.targetWeightKg));
          if (d.targetType !== undefined && !oneOf(d.targetType, ["weight", "bmi"])) err(`goalHistory[${i}].detail.targetType が不正です`);
          if (d.targetValue !== undefined && !num(d.targetValue)) err(`goalHistory[${i}].detail.targetValue が不正です`);
          if (d.targetWeightKg !== undefined && !numOrNull(d.targetWeightKg)) err(`goalHistory[${i}].detail.targetWeightKg が不正です`);
          if (h.type === "edited" && d.field === "target" && !(date(d.on) && shot(d.from) && shot(d.to))) err(`goalHistory[${i}] の目標の変更が不正です`);
          if (h.type === "edited" && d.field === "mode" && !(date(d.on) && oneOf(d.from, modes) && oneOf(d.to, modes))) err(`goalHistory[${i}] のモードの切り替えが不正です`);
        });
      }
    }

    // 配列の共通チェック（件数上限・id重複）
    const list = (name) => {
      const arr = s[name];
      if (!Array.isArray(arr)) {
        err(`${name} が配列ではありません`);
        return [];
      }
      if (arr.length > this.MAX_ITEMS) {
        err(`${name} の件数が多すぎます（${arr.length}件）`);
        return [];
      }
      return arr;
    };
    const uniqueIds = (name, arr, intOnly) => {
      const seen = new Set();
      arr.forEach((e, i) => {
        if (!isObj(e)) return err(`${name}[${i}] がオブジェクトではありません`);
        if (!(intOnly ? intId(e.id) : id(e.id))) return err(`${name}[${i}].id が不正です`);
        const k = String(e.id);
        if (seen.has(k)) err(`${name}[${i}].id が重複しています`);
        seen.add(k);
      });
    };

    // dailyRecords
    const compositionByKey = typeof COMPOSITION_FIELDS !== "undefined" ? Object.fromEntries(COMPOSITION_FIELDS.map((f) => [f.key, f])) : {};
    const daily = list("dailyRecords");
    const dates = new Set();
    daily.forEach((r, i) => {
      if (!isObj(r)) return err(`dailyRecords[${i}] がオブジェクトではありません`);
      if (!date(r.date)) err(`dailyRecords[${i}].date が日付(YYYY-MM-DD)ではありません`);
      else if (dates.has(r.date)) err(`dailyRecords[${i}].date が重複しています（${r.date}）`);
      else dates.add(r.date);
      if (date(r.date) && typeof todayISODate === "function" && r.date > todayISODate()) warn(`dailyRecords[${i}] が未来の日付です（${r.date}）`);
      if (!numOrNull(r.weight === undefined ? null : r.weight)) err(`dailyRecords[${i}].weight が数値ではありません`);
      else if (num(r.weight) && typeof VALIDATION_RANGES !== "undefined" && (r.weight < VALIDATION_RANGES.weightKg.min || r.weight > VALIDATION_RANGES.weightKg.max)) {
        warn(`dailyRecords[${i}] の体重が通常の範囲外です（${r.date}）`);
      }
      if (r.comment !== undefined && !str(r.comment, this.LIMITS.text)) err(`dailyRecords[${i}].comment が不正です`);
      if (r.bodyComposition !== undefined) {
        if (!isObj(r.bodyComposition)) {
          err(`dailyRecords[${i}].bodyComposition が不正です`);
        } else {
          for (const [k, v] of Object.entries(r.bodyComposition)) {
            const f = compositionByKey[k];
            const where = `dailyRecords[${i}].bodyComposition.${String(k).slice(0, 30)}`;
            if (f && f.type === "string") {
              // ボディタイプ: 文字列（20字以内。制御文字・HTML用の文字・先頭の = + - @ は不可）
              if (!(v === null || (typeof isValidBodyType === "function" && isValidBodyType(v)))) err(`${where} が不正です`);
            } else if (!numOrNull(v)) {
              err(`${where} が数値ではありません`);
            } else if (f && num(v) && f.hard && (v < f.hard[0] || v > f.hard[1])) {
              warn(`${where} が通常あり得る範囲外です（${r.date}）`); // 取り込みは止めず、警告にとどめる
            }
          }
        }
      }
      // compositionMeta: 一括貼り付けで取り込んだ記録のメモ（新設のため、知らない項目は拒否する）
      if (r.compositionMeta !== undefined && r.compositionMeta !== null) {
        const mt = r.compositionMeta;
        const mp = `dailyRecords[${i}].compositionMeta`;
        if (!isObj(mt)) {
          err(`${mp} が不正です`);
        } else {
          for (const k of Object.keys(mt)) if (!["measuredTime", "source", "formatVersion", "importedAt", "updatedAt", "mixed"].includes(k)) err(`${mp} に未知の項目があります`);
          if (!time(mt.measuredTime === undefined ? null : mt.measuredTime)) err(`${mp}.measuredTime が時刻(HH:MM)ではありません`);
          if (!oneOf(mt.source, ["paste"])) err(`${mp}.source が不正です`);
          if (!(Number.isInteger(mt.formatVersion) && mt.formatVersion >= 1 && mt.formatVersion <= 99)) err(`${mp}.formatVersion が不正です`);
          if (!ts(mt.importedAt) || !ts(mt.updatedAt)) err(`${mp} の日時が不正です`);
          if (typeof mt.mixed !== "boolean") err(`${mp}.mixed が真偽値ではありません`);
        }
      }
    });

    // proteinEntries
    const pe = list("proteinEntries");
    uniqueIds("proteinEntries", pe, true);
    pe.forEach((e, i) => {
      if (!isObj(e)) return;
      if (!date(e.date)) err(`proteinEntries[${i}].date が日付ではありません`);
      if (!time(e.time === undefined ? null : e.time)) err(`proteinEntries[${i}].time が時刻(HH:MM)ではありません`);
      if (!oneOf(e.sourceType, ["whey", "food", "meal"])) err(`proteinEntries[${i}].sourceType が不正です`);
      if (!(e.sourceId === null || e.sourceId === undefined || id(e.sourceId))) err(`proteinEntries[${i}].sourceId が不正です`);
      if (!strOrNull(e.sourceName === undefined ? null : e.sourceName, this.LIMITS.name)) err(`proteinEntries[${i}].sourceName が不正です`);
      for (const k of ["quantity", "unitProtein", "servingScoops"]) {
        if (!numOrNull(e[k] === undefined ? null : e[k])) err(`proteinEntries[${i}].${k} が数値ではありません`);
      }
      if (!num(e.proteinTotal)) err(`proteinEntries[${i}].proteinTotal が数値ではありません`);
      if (!strOrNull(e.memo === undefined ? null : e.memo, this.LIMITS.text)) err(`proteinEntries[${i}].memo が不正です`);
      if (e.createdAt !== undefined && !ts(e.createdAt)) err(`proteinEntries[${i}].createdAt が不正です`);
    });

    // conditionEntries
    const ce = list("conditionEntries");
    uniqueIds("conditionEntries", ce, true);
    // data.js の createConditionEntry のコメントにある症状ID（未知のIDは拒否せず警告のみ）
    const knownSymptoms = typeof CONDITION_SYMPTOMS !== "undefined" ? CONDITION_SYMPTOMS.map((x) => x.id) : ["nausea", "indigestion", "constipation", "diarrhea", "abdominalPain", "appetiteLoss", "other"];
    ce.forEach((e, i) => {
      if (!isObj(e)) return;
      if (!date(e.date)) err(`conditionEntries[${i}].date が日付ではありません`);
      if (!time(e.time === undefined ? null : e.time)) err(`conditionEntries[${i}].time が時刻(HH:MM)ではありません`);
      const lv = e.level === undefined ? null : e.level;
      if (!(lv === null || oneOf(lv, ["none", "mild", "moderate", "severe"]))) err(`conditionEntries[${i}].level が不正です`);
      if (!Array.isArray(e.symptoms)) {
        err(`conditionEntries[${i}].symptoms が配列ではありません`);
      } else if (e.symptoms.length > 30 || !e.symptoms.every((x) => typeof x === "string" && /^[A-Za-z0-9_]{1,32}$/.test(x))) {
        err(`conditionEntries[${i}].symptoms の値が不正です`);
      } else if (knownSymptoms && !e.symptoms.every((x) => knownSymptoms.includes(x))) {
        warn(`conditionEntries[${i}] に未知の症状IDがあります`);
      }
      if (e.comment !== undefined && !str(e.comment, this.LIMITS.text)) err(`conditionEntries[${i}].comment が不正です`);
      if (e.createdAt !== undefined && !ts(e.createdAt)) err(`conditionEntries[${i}].createdAt が不正です`);
    });

    // cycleEntries（月経の記録。1件＝1回の月経期間。未来日は警告のみ＝dailyRecordsと同じ方針。
    // 強い禁止（未来日を保存させない・重複を作らせない）はcycle-logic.jsの書き込み側で行う）
    const cy = list("cycleEntries");
    uniqueIds("cycleEntries", cy, true);
    cy.forEach((e, i) => {
      if (!isObj(e)) return;
      if (!date(e.startDate)) err(`cycleEntries[${i}].startDate が日付ではありません`);
      if (!dateOrNull(e.endDate === undefined ? null : e.endDate)) err(`cycleEntries[${i}].endDate が日付ではありません`);
      if (date(e.startDate) && e.endDate != null && dateOrNull(e.endDate) && e.endDate < e.startDate) {
        err(`cycleEntries[${i}].endDate が startDate より前です`);
      }
      if (date(e.startDate) && typeof todayISODate === "function" && e.startDate > todayISODate()) warn(`cycleEntries[${i}] の開始日が未来の日付です（${e.startDate}）`);
      if (e.endDate != null && dateOrNull(e.endDate) && typeof todayISODate === "function" && e.endDate > todayISODate()) warn(`cycleEntries[${i}] の終了日が未来の日付です（${e.endDate}）`);
      if (e.comment !== undefined && !str(e.comment, this.LIMITS.text)) err(`cycleEntries[${i}].comment が不正です`);
      if (e.createdAt !== undefined && !tsOrNull(e.createdAt)) err(`cycleEntries[${i}].createdAt が不正です`);
      if (e.updatedAt !== undefined && !tsOrNull(e.updatedAt)) err(`cycleEntries[${i}].updatedAt が不正です`);
      // 取り込みで追加した回の印（v36.5）。無いか、app・import のどれか。v36.4 は知らない項目を拒否しないので、読み書きできる
      if (e.source !== undefined && !oneOf(e.source, ["app", "import"])) err(`cycleEntries[${i}].source が不正です`);
    });
    if (cy.filter((e) => isObj(e) && e.endDate == null).length > 1) err("cycleEntries に「月経中」の記録が複数あります");

    // guardrails
    if (!isObj(s.guardrails) || !isObj(s.guardrails.bmi21) || !isObj(s.guardrails.bmi20)) {
      err("guardrails の構造が不正です");
    } else {
      if (!dateOrNull(s.guardrails.bmi21.acknowledgedForDate === undefined ? null : s.guardrails.bmi21.acknowledgedForDate)) err("guardrails.bmi21.acknowledgedForDate が日付ではありません");
      if (!tsOrNull(s.guardrails.bmi20.acknowledgedAt === undefined ? null : s.guardrails.bmi20.acknowledgedAt)) err("guardrails.bmi20.acknowledgedAt が不正です");
    }

    // injections（v5）。形式を変えるときは、この検証とテストを同じ変更で更新すること
    const doseOptions = typeof INJECTION_DOSE_OPTIONS_MG !== "undefined" ? INJECTION_DOSE_OPTIONS_MG : null;
    const inj = list("injections");
    uniqueIds("injections", inj, true);
    const nullable = (v) => (v === undefined ? null : v);
    const checkSnapshotCheck = (c, where) => {
      // 72時間判定のスナップショット（missedCheck / history[].check）。表示用の値なので、型と範囲だけを確認する
      if (c === null || c === undefined) return;
      if (!isObj(c)) return err(`${where} が不正です`);
      if (c.result !== undefined && !oneOf(c.result, ["ge72", "lt72", "unknown", "noHistory"])) err(`${where}.result が不正です`);
      for (const k of ["minMs", "maxMs"]) if (c[k] !== undefined && !numOrNull(c[k])) err(`${where}.${k} が数値ではありません`);
      for (const k of ["firstDate", "target"]) if (c[k] !== undefined && !dateOrNull(c[k])) err(`${where}.${k} が日付ではありません`);
      for (const k of ["lastAdministered", "next", "now"]) {
        if (c[k] === undefined || c[k] === null) continue;
        if (!isObj(c[k]) || !date(c[k].date) || !(c[k].time === null || c[k].time === undefined || /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(c[k].time))) err(`${where}.${k} が不正です`);
      }
      if (c.judgedAt !== undefined && !ts(c.judgedAt)) err(`${where}.judgedAt が不正です`);
    };
    let scheduledCount = 0;
    inj.forEach((e, i) => {
      if (!isObj(e)) return;
      const p = `injections[${i}]`;
      if (!oneOf(e.status, ["scheduled", "administered", "skipped"])) err(`${p}.status が不正です`);
      if (e.kind !== undefined && !oneOf(e.kind, ["regular", "oneOffChange", "makeup", "manual", "legacy"])) err(`${p}.kind が不正です`);
      for (const k of ["regularDate", "scheduledAt", "administeredAt"]) {
        if (!dateOrNull(nullable(e[k]))) err(`${p}.${k} が日付(YYYY-MM-DD)ではありません`);
      }
      for (const k of ["scheduledTime", "administeredTime"]) {
        if (!time(nullable(e[k]))) err(`${p}.${k} が時刻(HH:MM)ではありません`);
      }
      if (!numOrNull(nullable(e.dose))) err(`${p}.dose が数値ではありません`);
      else if (num(e.dose) && doseOptions && !doseOptions.includes(e.dose)) warn(`${p} の用量(${e.dose}mg)が製剤規格の選択肢にありません`);
      if (e.doseConfirmedDifferent !== undefined && typeof e.doseConfirmedDifferent !== "boolean") err(`${p}.doseConfirmedDifferent が真偽値ではありません`);
      if (e.skipReason !== undefined && !(e.skipReason === null || oneOf(e.skipReason, ["missedUnder72h", "missedUnknown", "userChoice"]))) err(`${p}.skipReason が不正です`);
      if (e.stockCount !== undefined && !(e.stockCount === null || oneOf(e.stockCount, ["counts", "excluded", "review"]))) err(`${p}.stockCount が不正です`);
      checkSnapshotCheck(e.missedCheck, `${p}.missedCheck`);
      if (e.scheduleVersionId !== undefined && e.scheduleVersionId !== null && !intId(e.scheduleVersionId)) err(`${p}.scheduleVersionId が不正です`);
      if (e.comment !== undefined && !str(e.comment, this.LIMITS.text)) err(`${p}.comment が不正です`);
      // 注射部位（任意）。未記録(undefined/null)・既知のIDは通す。書式が正しい知らないID（将来の版で増えた部位など）は警告にとどめ、
      // 復元は止めない（画面では未記録として扱い、4つのどれにも置き換えない）。それ以外（数値・HTMLを含む文字列など）は不正
      if (e.site !== undefined && e.site !== null) {
        if (typeof e.site !== "string" || !/^[A-Za-z]{1,32}$/.test(e.site)) err(`${p}.site が不正です`);
        else if (typeof INJECTION_SITES !== "undefined" && !INJECTION_SITES.some((x) => x.id === e.site)) warn(`${p} の注射部位(${e.site})がこのアプリの選択肢にありません（未記録として扱います）`);
      }
      for (const k of ["createdAt", "updatedAt"]) if (e[k] !== undefined && !tsOrNull(e[k])) err(`${p}.${k} が不正です`);
      // 以前のデータ（v4以前）に実施日のない投与済みがありうる。計算からは除外されるが、復元は止めず警告にとどめる
      if (e.status === "administered" && !e.administeredAt) warn(`${p} は投与済みですが実施日がありません（計算からは除外されます）`);
      if (e.status === "administered" && e.dose === null) warn(`${p} は投与済みですが用量がありません`);
      if (e.status === "scheduled") {
        scheduledCount += 1;
        if (!e.scheduledAt) warn(`${p} は予定ですが予定日がありません`);
      }
    });
    if (scheduledCount > 1) warn("未投与の予定が複数あります（最も早いものを使います）");

    // 排便・宣言・プラセンタ（v9）
    this._validateV9(s, { err, warn, str, date, time, ts, intId, oneOf, isObj, list, uniqueIds });

    // 肌の記録（v10）
    this._validateSkin(s, { err, warn, str, date, ts, oneOf, isObj, list, uniqueIds });
    this._validateCare(s, { err, warn, str, date, ts, intId, isObj, list, uniqueIds });

    // 在庫の記録（v8）: 薬剤名・注文と入庫・調整・費用
    this._validateStock(s, { err, warn, str, date, dateOrNull, tsOrNull, num, intId, oneOf, isObj, list, uniqueIds, doseOptions });

    // injectionStock（在庫の設定。残本数は保存せず、投与記録から計算する）
    if (!isObj(s.injectionStock)) {
      err("injectionStock がありません");
    } else {
      const k = s.injectionStock;
      if (!(Number.isInteger(k.initialPens) && k.initialPens >= 0 && k.initialPens <= 10000)) err("injectionStock.initialPens が不正です");
      if (!tsOrNull(k.setupAt === undefined ? null : k.setupAt)) err("injectionStock.setupAt が不正です");
    }

    // injectionSchedule（v5。定例スケジュールのルールと変更履歴）
    if (!isObj(s.injectionSchedule)) {
      err("injectionSchedule がありません");
    } else {
      const sch = s.injectionSchedule;
      const r = sch.regular;
      if (r !== null && r !== undefined) {
        if (!isObj(r)) {
          err("injectionSchedule.regular が不正です");
        } else {
          if (!intId(r.id)) err("injectionSchedule.regular.id が不正です");
          if (!(Number.isInteger(r.weekday) && r.weekday >= 0 && r.weekday <= 6)) err("injectionSchedule.regular.weekday が不正です");
          if (!time(nullable(r.time))) err("injectionSchedule.regular.time が時刻(HH:MM)ではありません");
          if (!date(r.effectiveFrom)) err("injectionSchedule.regular.effectiveFrom が日付ではありません");
          else if (Number.isInteger(r.weekday)) {
            const [y, m, d] = r.effectiveFrom.split("-").map(Number);
            if (new Date(y, m - 1, d).getDay() !== r.weekday) err("injectionSchedule.regular.effectiveFrom の曜日が weekday と一致しません");
          }
        }
      }
      if (!(sch.baseDoseMg === null || sch.baseDoseMg === undefined || num(sch.baseDoseMg))) err("injectionSchedule.baseDoseMg が数値ではありません");
      else if (num(sch.baseDoseMg) && doseOptions && !doseOptions.includes(sch.baseDoseMg)) warn("基準用量が製剤規格の選択肢にありません");
      if (!Array.isArray(sch.history)) {
        err("injectionSchedule.history が配列ではありません");
      } else if (sch.history.length > this.MAX_ITEMS) {
        err("injectionSchedule.history の件数が多すぎます");
      } else {
        const seen = new Set();
        sch.history.forEach((h, i) => {
          const p = `injectionSchedule.history[${i}]`;
          if (!isObj(h)) return err(`${p} がオブジェクトではありません`);
          if (!intId(h.id)) err(`${p}.id が不正です`);
          else if (seen.has(h.id)) err(`${p}.id が重複しています`);
          else seen.add(h.id);
          if (!ts(h.changedAt)) err(`${p}.changedAt が不正です`);
          if (!oneOf(h.type, ["set", "weekdayChange", "timeChange", "clear"])) err(`${p}.type が不正です`);
          for (const k of ["from", "to"]) {
            const v = h[k];
            if (v === null || v === undefined) continue;
            if (!isObj(v) || !(Number.isInteger(v.weekday) && v.weekday >= 0 && v.weekday <= 6) || !time(nullable(v.time)) || !(v.effectiveFrom === undefined || date(v.effectiveFrom))) err(`${p}.${k} が不正です`);
          }
          checkSnapshotCheck(h.check, `${p}.check`);
          if (h.replacedScheduledId !== undefined && h.replacedScheduledId !== null && !intId(h.replacedScheduledId)) err(`${p}.replacedScheduledId が不正です`);
        });
      }
    }

    // proteinProducts / registeredFoods
    const pp = list("proteinProducts");
    uniqueIds("proteinProducts", pp);
    pp.forEach((e, i) => {
      if (!isObj(e)) return;
      if (!str(e.name, this.LIMITS.name) || e.name === "") err(`proteinProducts[${i}].name が不正です`);
      if (!num(e.servingScoops) || e.servingScoops <= 0) err(`proteinProducts[${i}].servingScoops は0より大きい数値が必要です`);
      if (!num(e.proteinPerServing) || e.proteinPerServing < 0) err(`proteinProducts[${i}].proteinPerServing は0以上の数値が必要です`);
      if (!oneOf(e.status, ["active", "archived"])) err(`proteinProducts[${i}].status が不正です`);
      if (typeof e.isDefault !== "boolean") err(`proteinProducts[${i}].isDefault が真偽値ではありません`);
    });
    if (pp.filter((e) => isObj(e) && e.isDefault === true).length > 1) warn("既定のホエイ商品が複数あります");
    const rf = list("registeredFoods");
    uniqueIds("registeredFoods", rf);
    rf.forEach((e, i) => {
      if (!isObj(e)) return;
      if (!str(e.name, this.LIMITS.name) || e.name === "") err(`registeredFoods[${i}].name が不正です`);
      if (!str(e.unit, this.LIMITS.unit)) err(`registeredFoods[${i}].unit が不正です`);
      if (!num(e.proteinPerUnit) || e.proteinPerUnit < 0) err(`registeredFoods[${i}].proteinPerUnit は0以上の数値が必要です`);
      if (!oneOf(e.status, ["active", "archived"])) err(`registeredFoods[${i}].status が不正です`);
    });

    // ui（不正・欠落は初期値に直す）
    if (!isObj(s.ui)) {
      s.ui = { lastScreen: "home" };
      warn("画面の状態(ui)がないため初期値にしました");
    } else if (!this.SCREENS.includes(s.ui.lastScreen)) {
      s.ui.lastScreen = "home";
      warn("最後に開いた画面の値が不正なため HOME にしました");
    }

    return { errors, warnings };
  },

  // 排便・宣言・プラセンタの検証。記録内の知らない項目は拒否しない（任意の項目を後から足せるようにするため）
  _validateV9(s, v) {
    const { err, warn, str, date, time, ts, intId, oneOf, isObj, list, uniqueIds } = v;
    const nul = (x) => (x === undefined ? null : x);
    const stamps = (e, p, keys) => {
      for (const k of keys) if (!ts(e[k])) err(`${p}.${k} が不正です`);
    };
    const common = (e, p) => {
      if (!date(e.date)) err(`${p}.date が日付ではありません`);
      if (!time(nul(e.time))) err(`${p}.time が時刻(HH:MM)ではありません`);
      if (!str(e.memo, this.LIMITS.text)) err(`${p}.memo が不正です`);
      stamps(e, p, ["createdAt", "updatedAt"]);
    };

    const bowel = list("bowelEntries");
    uniqueIds("bowelEntries", bowel, true);
    bowel.forEach((e, i) => {
      if (!isObj(e)) return;
      const p = `bowelEntries[${i}]`;
      common(e, p);
      if (!oneOf(e.kind, BOWEL_KINDS)) err(`${p}.kind が不正です`);
      if (!(nul(e.residual) === null || typeof e.residual === "boolean")) err(`${p}.residual が不正です`);
    });

    const marks = list("dayMarks");
    uniqueIds("dayMarks", marks, true);
    marks.forEach((e, i) => {
      if (!isObj(e)) return;
      const p = `dayMarks[${i}]`;
      if (!date(e.date)) err(`${p}.date が日付ではありません`);
      stamps(e, p, ["createdAt"]);
      // 知らない種類は、書式が正しければ警告にとどめて保持する（後の版で増えた宣言）
      if (typeof e.type !== "string" || !/^[A-Za-z]{1,32}$/.test(e.type)) err(`${p}.type が不正です`);
      else if (!oneOf(e.type, DAY_MARK_TYPES)) warn(`${p} の種類(${e.type})はこのアプリの選択肢にありません`);
    });

    const placenta = list("placentaEntries");
    uniqueIds("placentaEntries", placenta, true);
    const externalKeys = new Set();
    placenta.forEach((e, i) => {
      if (!isObj(e)) return;
      const p = `placentaEntries[${i}]`;
      common(e, p);
      if (!str(e.productName, this.LIMITS.name) || e.productName === "") err(`${p}.productName が不正です`);
      if (!(Number.isInteger(e.ampoules) && e.ampoules >= 1 && e.ampoules <= PLACENTA_MAX_AMPOULES)) err(`${p}.ampoules が不正です`);
      if (!oneOf(e.source, PLACENTA_SOURCES)) err(`${p}.source が不正です`);
      // v36.1.2: 旧ツールから取り込んだ記録の、周期の参考値（任意）
      const c = e.legacyCycle;
      if (c !== undefined && !(isObj(c) && (c.day === null || (Number.isInteger(c.day) && c.day >= 0 && c.day <= 999)) && typeof c.phase === "string" && c.phase.length <= 32)) err(`${p}.legacyCycle が不正です`);
      const key = nul(e.externalKey);
      if (key === null) return;
      if (typeof key !== "string" || !/^[A-Za-z0-9:._-]{1,128}$/.test(key)) err(`${p}.externalKey が不正です`);
      else if (externalKeys.has(key)) err(`${p}.externalKey が重複しています`);
      else externalKeys.add(key);
    });
    this._mergeDayMarks(s, warn);
  },

  // 今日の日付（YYYY-MM-DD）。未来の日付の判定に使う。テストでは差し替える
  _today() {
    return typeof todayISODate === "function" ? todayISODate() : null;
  },

  // 肌の記録の検証（v10）。範囲は SKIN_FIELDS（data.js）。記録内の知らない項目は拒否しない
  _futureSkinCount(s) {
    const today = this._today();
    if (!today || !s || !Array.isArray(s.skinEntries)) return 0;
    return s.skinEntries.filter((e) => this._isObj(e) && this._isRealISODate(e.date) && e.date > today).length;
  },

  // ケア商品・出来事・肌の測定元（v11）。参照切れと、書式の正しい未知の選択肢は警告にして値を保つ
  //（エラーにすると、その1件のためにバックアップ全体が復元できなくなる）
  _validateCare(s, v) {
    const { err, warn, str, date, ts, intId, isObj, list, uniqueIds } = v;
    const nul = (x) => (x === undefined ? null : x);
    const stamps = (e, p) => {
      for (const k of ["createdAt", "updatedAt"]) if (!ts(e[k])) err(`${p}.${k} が不正です`);
    };
    const choice = (x, listed, p) => {
      if (x === null) return;
      if (!str(x, 64)) return err(`${p} が不正です`);
      if (!listed.includes(x)) warn(`${p}（${x}）は、このアプリの選択肢にありません（そのまま取り込みます）`);
    };
    const name = (e, p) => {
      if (!str(e.name, this.LIMITS.name) || e.name === "") err(`${p}.name が不正です`);
    };
    const memo = (x, p) => {
      if (x !== null && !str(x, this.LIMITS.text)) err(`${p} が不正です`);
    };
    const ref = (x, ids, p, label) => {
      if (x === null) return;
      if (!intId(x)) return err(`${p} が不正です`);
      if (!ids.has(x)) warn(`${p} の${label}が見つかりません（不明として扱います）`);
    };
    const idsOf = (arr) => new Set(arr.filter((e) => isObj(e)).map((e) => e.id));
    const today = this._today();

    const sources = list("measureSources");
    uniqueIds("measureSources", sources, true);
    sources.forEach((e, i) => {
      if (!isObj(e)) return;
      const p = `measureSources[${i}]`;
      name(e, p);
      choice(nul(e.method), MEASURE_METHODS, `${p}.method`);
      choice(nul(e.status), CARE_STATUSES, `${p}.status`);
      if (typeof e.isDefault !== "boolean") err(`${p}.isDefault が真偽値ではありません`);
      stamps(e, p);
    });

    const events = list("careEvents");
    const items = list("careItems");
    uniqueIds("careItems", items, true);
    uniqueIds("careEvents", events, true);
    const eventIds = idsOf(events);
    const itemIds = idsOf(items);
    items.forEach((e, i) => {
      if (!isObj(e)) return;
      const p = `careItems[${i}]`;
      name(e, p);
      choice(nul(e.category), CARE_CATEGORIES, `${p}.category`);
      choice(nul(e.status), CARE_STATUSES, `${p}.status`);
      const watch = nul(e.watchKeys);
      if (watch !== null) {
        if (!Array.isArray(watch)) err(`${p}.watchKeys が不正です`);
        else watch.forEach((k, j) => choice(k, SKIN_FIELDS.map((f) => f.key), `${p}.watchKeys[${j}]`));
      }
      memo(nul(e.purpose), `${p}.purpose`);
      memo(nul(e.memo), `${p}.memo`);
      ref(nul(e.referenceEventId), eventIds, `${p}.referenceEventId`, "起点の出来事");
      stamps(e, p);
    });
    events.forEach((e, i) => {
      if (!isObj(e)) return;
      const p = `careEvents[${i}]`;
      if (!intId(e.itemId)) err(`${p}.itemId が不正です`);
      else if (!itemIds.has(e.itemId)) warn(`${p}.itemId の商品が見つかりません（不明として扱います）`);
      choice(nul(e.type), CARE_EVENT_TYPES, `${p}.type`);
      const d = nul(e.date);
      if (d !== null && !date(d)) err(`${p}.date が日付ではありません`);
      // 開始・変更・休みなどは予定として先の日付も持てる。実際に使った記録と使用感だけは、今日まで
      else if (d !== null && today && d > today && (e.type === "used" || e.type === "note")) warn(`${p}.date が未来の日付です（${d}）`);
      choice(nul(e.slot), CARE_SLOTS, `${p}.slot`);
      const days = nul(e.weekdays);
      if (days !== null && !(Array.isArray(days) && days.every((x) => Number.isInteger(x) && x >= 0 && x <= 6))) err(`${p}.weekdays が不正です`);
      const times = nul(e.timesPerWeek);
      if (times !== null && !(Number.isInteger(times) && times >= 1 && times <= 7)) err(`${p}.timesPerWeek が不正です`);
      choice(nul(e.frequency), CARE_FREQUENCIES, `${p}.frequency`);
      choice(nul(e.dryness), CARE_LEVELS, `${p}.dryness`);
      choice(nul(e.irritation), CARE_LEVELS, `${p}.irritation`);
      memo(nul(e.memo), `${p}.memo`);
      stamps(e, p);
    });

    // 肌の記録の測定元。無い・null は不明
    const sourceIds = idsOf(sources);
    (Array.isArray(s.skinEntries) ? s.skinEntries : []).forEach((e, i) => {
      if (isObj(e)) ref(nul(e.measureSourceId), sourceIds, `skinEntries[${i}].measureSourceId`, "測定元");
    });
  },

  _validateSkin(s, v) {
    const { err, warn, str, date, ts, oneOf, isObj, list, uniqueIds } = v;
    const skin = list("skinEntries");
    uniqueIds("skinEntries", skin, true);
    const today = this._today();
    const keys = new Set();
    const primitive = (x) => x === null || (typeof x === "number" && Number.isFinite(x)) || (typeof x === "string" && x.length <= 64);
    skin.forEach((e, i) => {
      if (!isObj(e)) return;
      const p = `skinEntries[${i}]`;
      if (!date(e.date)) err(`${p}.date が日付ではありません`);
      // 未来の日付は、形式が正しく実在する日なら拒否しない（dailyRecords・cycleEntries と同じ警告）。元の記録はそのまま保つ。
      // 不正な形式・実在しない日付は、上の判定で従来どおり拒否する。本人の確認は parse() の mustConfirm
      else if (today && e.date > today) warn(`${p}.date が未来の日付です（${e.date}）`);
      for (const f of SKIN_FIELDS) {
        // 11項目のキーは必ず持つ（アプリは全項目を書く）。欠けた記録は、あとで直せず「undefined」が出るため受けない
        if (!Object.prototype.hasOwnProperty.call(e, f.key)) { err(`${p}.${f.key} がありません`); continue; }
        const x = e[f.key];
        if (x !== null && !(typeof x === "number" && Number.isFinite(x) && x >= f.min && x <= f.max)) err(`${p}.${f.key} が不正です（${f.min}〜${f.max}）`);
      }
      // メモの制御文字の基準は SkinLogic._memoError と同じ（復元できたのに直せない記録を作らない）
      if (typeof e.memo !== "string" || [...e.memo].length > SKIN_MEMO_MAX || /[\u0000-\u0009\u000b-\u001f\u007f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(e.memo)) err(`${p}.memo が不正です`);
      for (const k of ["createdAt", "updatedAt"]) if (!ts(e[k])) err(`${p}.${k} が不正です`);
      const o = e.override === undefined ? null : e.override;
      if (o !== null) {
        const day = isObj(o) && o.cycleDay !== undefined ? o.cycleDay : null;
        const phase = isObj(o) && o.phase !== undefined ? o.phase : null;
        const ok = isObj(o) && (day === null || (Number.isInteger(day) && day >= 1 && day <= SKIN_OVERRIDE_DAY_MAX)) && (phase === null || oneOf(phase, SKIN_OVERRIDE_PHASES));
        if (!ok) err(`${p}.override が不正です`);
      }
      if (!oneOf(e.source, SKIN_SOURCES)) err(`${p}.source が不正です`);
      const key = e.externalKey === undefined ? null : e.externalKey;
      if (key !== null) {
        if (typeof key !== "string" || !/^[\x21-\x7e]{1,256}$/.test(key)) err(`${p}.externalKey が不正です`);
        else if (keys.has(key)) err(`${p}.externalKey が重複しています`);
        else keys.add(key);
      }
      const c = e.legacy;
      if (c !== undefined && !(isObj(c) && Object.keys(c).length <= 20 && Object.values(c).every(primitive))) err(`${p}.legacy が不正です`);
    });
  },

  // 同じ日・同じ種類の宣言は1件にまとめる（状態は有無で決まるので、重複で復元全体を止めない）。
  // createdAt が最も古いもの（同じなら id が小さいもの）を残す
  _mergeDayMarks(s, warn) {
    if (!Array.isArray(s.dayMarks) || !s.dayMarks.every((e) => this._isObj(e))) return;
    const kept = new Map();
    // 表記（ミリ秒の有無など）が混ざっても順序が狂わないよう、時刻として比べる（読めない値は後ろ）
    const time = (e) => Date.parse(e.createdAt) || Infinity;
    const older = (a, b) => (time(a) !== time(b) ? time(a) < time(b) : a.id < b.id);
    for (const e of s.dayMarks) {
      const k = `${e.date}|${e.type}`;
      if (!kept.has(k) || older(e, kept.get(k))) kept.set(k, e);
    }
    if (kept.size === s.dayMarks.length) return;
    warn(`同じ日の同じ宣言が重複していたため、1件にまとめました（${s.dayMarks.length - kept.size}件）`);
    const keep = new Set(kept.values());
    s.dayMarks = s.dayMarks.filter((e) => keep.has(e));
  },

  // 在庫の記録の検証。形式を変えるときは、この検証とテストを同じ変更で更新すること
  _validateStock(s, v) {
    const { err, warn, str, date, dateOrNull, tsOrNull, num, intId, oneOf, isObj, list, uniqueIds, doseOptions } = v;
    const MAX_PENS = 10000;
    const pensInt = (x, min) => Number.isInteger(x) && x >= min && x <= MAX_PENS;
    const nul = (x) => (x === undefined ? null : x);
    const text = (x) => x === undefined || str(x, this.LIMITS.text);
    const nameText = (x) => x === undefined || str(x, this.LIMITS.name);
    const dose = (x, where) => {
      if (!num(x)) return err(`${where} が数値ではありません`);
      if (doseOptions && !doseOptions.includes(x)) warn(`${where}（${x}mg）が製剤規格の選択肢にありません`);
    };

    const products = list("stockProducts");
    uniqueIds("stockProducts", products, true);
    const productIds = new Set(products.filter((p) => isObj(p)).map((p) => p.id));
    products.forEach((p, i) => {
      if (!isObj(p)) return;
      if (!str(p.name, this.LIMITS.name) || p.name === "") err(`stockProducts[${i}].name が不正です`);
      for (const k of ["createdAt", "updatedAt"]) if (!tsOrNull(nul(p[k]))) err(`stockProducts[${i}].${k} が不正です`);
    });
    const productRef = (x, where) => {
      const id = nul(x);
      if (id === null) return;
      if (!intId(id)) return err(`${where} が不正です`);
      if (!productIds.has(id)) warn(`${where} の薬剤名が見つかりません（未設定として扱います）`);
    };

    const chargeIds = new Set();
    const charges = (arr, where) => {
      if (!Array.isArray(arr)) return err(`${where} が配列ではありません`);
      if (arr.length > this.MAX_ITEMS) return err(`${where} の件数が多すぎます`);
      let included = false;
      let shipping = false;
      arr.forEach((c, i) => {
        const p = `${where}[${i}]`;
        if (!isObj(c)) return err(`${p} がオブジェクトではありません`);
        if (!intId(c.id) || chargeIds.has(c.id)) err(`${p}.id が不正または重複しています`);
        else chargeIds.add(c.id);
        if (!oneOf(c.kind, ["drug", "shipping", "consultation", "other"])) err(`${p}.kind が不正です`);
        if (!(c.amountYen === null || (Number.isInteger(c.amountYen) && c.amountYen >= 0 && c.amountYen <= 1000000000))) err(`${p}.amountYen が不正です`);
        if (!oneOf(c.amountStatus, ["estimate", "final"])) err(`${p}.amountStatus が不正です`);
        if (!oneOf(c.paymentStatus, ["unpaid", "paid", "unknown"])) err(`${p}.paymentStatus が不正です`);
        if (!dateOrNull(nul(c.paidDate))) err(`${p}.paidDate が日付ではありません`);
        if (typeof c.includesShipping !== "boolean") err(`${p}.includesShipping が真偽値ではありません`);
        if (!text(c.memo)) err(`${p}.memo が不正です`);
        if (c.kind === "drug" && c.includesShipping === true) included = true;
        if (c.kind === "shipping") shipping = true;
      });
      if (included && shipping) err(`${where} は送料込みの薬剤費と送料が重複しています`);
    };

    const orders = list("stockOrders");
    uniqueIds("stockOrders", orders, true);
    const receiptIds = new Set();
    orders.forEach((o, i) => {
      const p = `stockOrders[${i}]`;
      if (!isObj(o)) return;
      productRef(o.productId, `${p}.productId`);
      dose(o.doseMg, `${p}.doseMg`);
      if (!pensInt(o.quantity, 1)) err(`${p}.quantity が不正です`);
      if (!pensInt(o.cancelledQuantity, 0)) err(`${p}.cancelledQuantity が不正です`);
      for (const k of ["orderedDate", "expectedDate"]) if (!dateOrNull(nul(o[k]))) err(`${p}.${k} が日付ではありません`);
      if (!nameText(o.vendor)) err(`${p}.vendor が不正です`);
      if (!text(o.memo)) err(`${p}.memo が不正です`);
      for (const k of ["createdAt", "updatedAt"]) if (!tsOrNull(nul(o[k]))) err(`${p}.${k} が不正です`);
      charges(o.charges, `${p}.charges`);
      if (!Array.isArray(o.receipts)) return err(`${p}.receipts が配列ではありません`);
      if (o.receipts.length > this.MAX_ITEMS) return err(`${p}.receipts の件数が多すぎます`);
      let received = 0;
      o.receipts.forEach((r, j) => {
        const q = `${p}.receipts[${j}]`;
        if (!isObj(r)) return err(`${q} がオブジェクトではありません`);
        if (!intId(r.id) || receiptIds.has(r.id)) err(`${q}.id が不正または重複しています`);
        else receiptIds.add(r.id);
        if (!date(r.date)) err(`${q}.date が日付ではありません`);
        if (!pensInt(r.quantity, 1)) err(`${q}.quantity が不正です`);
        else if (!r.voidedAt) received += r.quantity;
        if (!text(r.memo)) err(`${q}.memo が不正です`);
        for (const k of ["createdAt", "voidedAt"]) if (!tsOrNull(nul(r[k]))) err(`${q}.${k} が不正です`);
      });
      if (pensInt(o.quantity, 1) && pensInt(o.cancelledQuantity, 0) && received + o.cancelledQuantity > o.quantity) {
        err(`${p} の入庫とキャンセルの合計が、注文本数を超えています`);
      }
    });

    const adjustments = list("stockAdjustments");
    uniqueIds("stockAdjustments", adjustments, true);
    adjustments.forEach((a, i) => {
      const p = `stockAdjustments[${i}]`;
      if (!isObj(a)) return;
      if (!date(a.date)) err(`${p}.date が日付ではありません`);
      if (!(Number.isInteger(a.pens) && a.pens !== 0 && Math.abs(a.pens) <= MAX_PENS)) err(`${p}.pens が不正です`);
      if (!oneOf(a.reason, ["discard", "correction"])) err(`${p}.reason が不正です`);
      productRef(a.productId, `${p}.productId`);
      if (nul(a.doseMg) !== null) dose(a.doseMg, `${p}.doseMg`);
      if (!text(a.memo)) err(`${p}.memo が不正です`);
      for (const k of ["createdAt", "voidedAt"]) if (!tsOrNull(nul(a[k]))) err(`${p}.${k} が不正です`);
    });

    (Array.isArray(s.injections) ? s.injections : []).forEach((e, i) => {
      if (isObj(e)) productRef(e.productId, `injections[${i}].productId`);
    });

    const k = s.injectionStock;
    if (!isObj(k)) return; // 在庫の設定の欠落は、呼び出し元で扱う
    const opening = nul(k.openingBreakdown);
    if (opening !== null) {
      if (!Array.isArray(opening) || opening.length > 100) {
        err("injectionStock.openingBreakdown が不正です");
      } else {
        let total = 0;
        opening.forEach((r, i) => {
          const p = `injectionStock.openingBreakdown[${i}]`;
          if (!isObj(r)) return err(`${p} がオブジェクトではありません`);
          dose(r.doseMg, `${p}.doseMg`);
          productRef(r.productId, `${p}.productId`);
          if (!pensInt(r.pens, 1)) err(`${p}.pens が不正です`);
          else total += r.pens;
        });
        if (total !== k.initialPens) err("injectionStock.openingBreakdown の合計が initialPens と一致しません");
      }
    }
    if (!tsOrNull(nul(k.openingBreakdownAt))) err("injectionStock.openingBreakdownAt が不正です");
    const purchase = nul(k.openingPurchase);
    if (purchase !== null) {
      if (!isObj(purchase)) {
        err("injectionStock.openingPurchase が不正です");
      } else {
        if (!dateOrNull(nul(purchase.purchaseDate))) err("injectionStock.openingPurchase.purchaseDate が日付ではありません");
        if (!nameText(purchase.vendor)) err("injectionStock.openingPurchase.vendor が不正です");
        if (!text(purchase.memo)) err("injectionStock.openingPurchase.memo が不正です");
        charges(purchase.charges, "injectionStock.openingPurchase.charges");
      }
    }
  },

  // ============ 復元・ロールバック（localStorageに書く唯一の場所） ============
  // 手順: ①現行の生データを preRestore に退避（失敗したら中止）→ ②新データを書く
  //       → ③読み戻して検証 → ②③が失敗したら、本体も退避も「操作前の状態」へ書き戻す。
  // 退避(preRestore)は補助。同じブラウザの中にあるため、ブラウザのデータ削除には効かない。
  // 戻り値: { ok:true } | { ok:false, code, message, rolledBack }

  applyRestore(newState) {
    const key = STORAGE_KEY;
    let prevRaw;
    try {
      prevRaw = localStorage.getItem(key);
    } catch (_) {
      return { ok: false, code: "STORAGE_UNAVAILABLE", message: "ブラウザの保存領域にアクセスできません。何も変更していません。", rolledBack: false };
    }

    // 別タブなどで、より新しい版のデータが保存されていたら上書きしない
    const stored = this._storedVersion(prevRaw);
    if (stored !== null && stored > SCHEMA_VERSION) {
      return {
        ok: false,
        code: "NEWER_STORED",
        message: "いま保存されているデータの方が新しい版です。上書きを防ぐため、復元を中止しました。何も変更していません。アプリを更新してから操作してください。",
        rolledBack: false,
      };
    }

    const preSnap = this._snapshotPre();
    if (prevRaw !== null && !this._writePre(prevRaw)) {
      this._restorePre(preSnap);
      return {
        ok: false,
        code: "PRE_RESTORE_FAILED",
        message: "復元前のデータを退避できませんでした（保存領域の不足など）。何も変更していません。先に現在のデータをファイルへ書き出してください。",
        rolledBack: false,
      };
    }

    // schemaVersion を先頭に置いて保存する（Storage.save の版の判定が先頭の項目を見るため）
    const json = JSON.stringify({ schemaVersion: newState.schemaVersion, ...newState });
    // v35.4+
    // 復元した内容は、確認なしに Sheets を置き換えない（書き込みの前に切る）
    if (typeof SheetsSync !== "undefined") SheetsSync.cutLineage();
    // v35.4-
    try {
      localStorage.setItem(key, json);
      const back = localStorage.getItem(key);
      if (back !== json) throw new Error("書き込み内容が一致しません");
      const parsed = JSON.parse(back);
      const a = this.counts(parsed);
      const b = this.counts(newState);
      if (parsed.schemaVersion !== newState.schemaVersion || this.COUNT_KEYS.some((k) => a[k] !== b[k])) {
        throw new Error("読み戻した件数または版が一致しません");
      }
    } catch (e) {
      const rolledBack = this._restoreRaw(prevRaw);
      let preRestored = false;
      let rescueAvailable = false;

      if (rolledBack) {
        preRestored = this._restorePre(preSnap);
        rescueAvailable = prevRaw !== null && this._preMatches(prevRaw);
      } else {
        rescueAvailable = prevRaw !== null && this._preMatches(prevRaw);
      }

      let message;
      if (rolledBack) {
        message = preRestored
          ? "復元の書き込みに失敗したため、元のデータに戻しました。退避データも操作前の状態に戻しています。"
          : "復元の書き込みに失敗しましたが、元のデータには戻せました。退避データの世代は確認できないため、念のため外部バックアップを書き出してください。";
      } else if (rescueAvailable) {
        message = "復元の書き込みに失敗し、元のデータへ自動では戻せませんでした。ただし、復元前のデータが退避に残っていることを確認しました。「復元前のデータに戻す」から救出できます。";
      } else {
        message = "復元の書き込みに失敗し、元のデータへ自動では戻せませんでした。退避データも確認できないため、これ以上操作せず、先に書き出した外部バックアップから復元してください。";
      }
      return {
        ok: false,
        code: "WRITE_FAILED",
        message,
        rolledBack,
        preRestored,
        rescueAvailable,
        detail: String(e && e.message),
      };
    }
    return { ok: true };
  },

  hasPreRestore() {
    try {
      return localStorage.getItem(this.PRE_RESTORE_KEY) !== null;
    } catch (_) {
      return false;
    }
  },

  preRestoreInfo() {
    try {
      if (localStorage.getItem(this.PRE_RESTORE_KEY) === null) return null;
      return { savedAt: localStorage.getItem(this.PRE_RESTORE_AT_KEY) };
    } catch (_) {
      return null;
    }
  },

  // 「復元前のデータに戻す」。現在のデータと退避を入れ替える（もう一度押せば元に戻る）。
  // 書き込みに失敗したら、本体も退避も操作前の状態へ戻す。
  rollbackToPreRestore() {
    const key = STORAGE_KEY;
    let preRaw;
    let currentRaw;
    try {
      preRaw = localStorage.getItem(this.PRE_RESTORE_KEY);
      currentRaw = localStorage.getItem(key);
    } catch (_) {
      return { ok: false, code: "NO_PRE_RESTORE", message: "戻せる退避データがありません。", rolledBack: false };
    }
    if (preRaw === null) {
      return { ok: false, code: "NO_PRE_RESTORE", message: "戻せる退避データがありません。", rolledBack: false };
    }
    // 退避データは、書き戻す前に最低限の確認をする（壊れたもの・新しい版のものを書き戻さない）
    const preVersion = this._storedVersion(preRaw);
    if (preVersion === null || preVersion > SCHEMA_VERSION) {
      return { ok: false, code: "PRE_RESTORE_INVALID", message: "退避データが壊れているか、このアプリでは扱えない版のため戻せません。何も変更していません。", rolledBack: false };
    }
    const curVersion = this._storedVersion(currentRaw);
    if (curVersion !== null && curVersion > SCHEMA_VERSION) {
      return { ok: false, code: "NEWER_STORED", message: "いま保存されているデータの方が新しい版です。上書きを防ぐため、中止しました。何も変更していません。", rolledBack: false };
    }

    const preSnap = this._snapshotPre(); // 失敗したときに退避を元へ戻すための控え
    if (currentRaw !== null && !this._writePre(currentRaw)) {
      this._restorePre(preSnap);
      return { ok: false, code: "PRE_RESTORE_FAILED", message: "入れ替えの準備に失敗しました（保存領域の不足など）。何も変更していません。", rolledBack: false };
    }
    // v35.4+
    if (typeof SheetsSync !== "undefined") SheetsSync.cutLineage();
    // v35.4-
    try {
      localStorage.setItem(key, preRaw);
      if (localStorage.getItem(key) !== preRaw) throw new Error("書き込み内容が一致しません");
    } catch (_) {
      const rolledBack = this._restoreRaw(currentRaw);
      this._restorePre(preSnap);
      return {
        ok: false,
        code: "WRITE_FAILED",
        message: rolledBack ? "戻す処理に失敗したため、現在のデータと退避を、操作前の状態に保ちました。" : "戻す処理に失敗しました。先に書き出したファイルから復元してください。",
        rolledBack,
      };
    }
    return { ok: true };
  },

  // ---- 退避(preRestore)の読み書き ----

  _snapshotPre() {
    try {
      return { raw: localStorage.getItem(this.PRE_RESTORE_KEY), at: localStorage.getItem(this.PRE_RESTORE_AT_KEY) };
    } catch (_) {
      return { raw: null, at: null };
    }
  },

  _restorePre(snap) {
    try {
      if (snap.raw === null) localStorage.removeItem(this.PRE_RESTORE_KEY);
      else localStorage.setItem(this.PRE_RESTORE_KEY, snap.raw);
      if (snap.at === null) localStorage.removeItem(this.PRE_RESTORE_AT_KEY);
      else localStorage.setItem(this.PRE_RESTORE_AT_KEY, snap.at);
      return true;
    } catch (_) {
      return false;
    }
  },

  _writePre(raw) {
    try {
      localStorage.setItem(this.PRE_RESTORE_KEY, raw);
      if (localStorage.getItem(this.PRE_RESTORE_KEY) !== raw) return false;
      try {
        localStorage.setItem(this.PRE_RESTORE_AT_KEY, new Date().toISOString()); // 日時は参考情報。失敗しても退避は有効
      } catch (_) {
        // 日時を書けなくても退避自体は有効
      }
      return true;
    } catch (_) {
      return false;
    }
  },

  _preMatches(raw) {
    try {
      return raw !== null && localStorage.getItem(this.PRE_RESTORE_KEY) === raw;
    } catch (_) {
      return false;
    }
  },

  _restoreRaw(raw) {
    try {
      const current = localStorage.getItem(STORAGE_KEY);
      if (current === raw) return true;
      if (raw === null) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, raw);
      return localStorage.getItem(STORAGE_KEY) === raw;
    } catch (_) {
      return false;
    }
  },

  // 保存済みの生データから schemaVersion を取り出す。読めなければ null（データ無しも null）
  _storedVersion(raw) {
    if (raw === null || raw === undefined) return null;
    try {
      const o = JSON.parse(raw);
      return this._isObj(o) && Number.isInteger(o.schemaVersion) ? o.schemaVersion : null;
    } catch (_) {
      return null;
    }
  },

  // ============ 小さな判定ヘルパー ============

  _isObj(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  },

  // YYYY-MM-DD で、実在するカレンダー日であること
  _isRealISODate(v) {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const [y, m, d] = v.split("-").map(Number);
    if (y < 2000 || y > 2100) return false;
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  },
};
