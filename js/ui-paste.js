// Body Garden — 「まとめて入力」の画面（v36.5.1。肌の貼り付け一括登録・Placenta の文章一括入力で共通の部品）。画面の流れだけを担当する。
// 解析・区分・案・照合・件数・取り消しの中身は paste-logic.js、確定は ImportLogic.commit。ここからは PasteLogic の関数と ImportLogic.commit を呼ぶだけで、
// 保存データには直接触れない（localStorage を読み書きしない。保存データの文字列は ImportUI._raw() で読むだけ）。
// 設計：body-garden-docs/v36.5.1-design.md §2（画面フロー）・§3-4（確認・編集）・§3-5（置き換え）・§5-5・§5-6（失敗・件数）・§6（上限）・§8（S20〜S34）。
//
// 流れ：貼り付け(P1) → [上限を超えたら S26] → 確認・編集(P2) →（置き換えがあれば 1件ずつ P3 → バックアップと照合 S33）→ 登録 → 結果(P4)
//       失敗は F1〜F3（F3 は ImportUI.openF3）。登録の履歴 → 取り消しの確認 → 取り消しの結果。
// 貼り付けた文章と編集内容はメモリだけに置く（ほかの画面へ移っても残り、再読み込みで消える）。主表示は操作に必要な情報だけ。補足は ⓘ の展開式。
// 表示する文字列は必ず escapeHtml を通す。console には何も出さない。
//
// 外から使う口（担当C2：Placenta の入口・取り消しの配線）
//   PasteUI.html(kind, state)            kind は "skin" | "placenta"。いまの段階の HTML（<div data-paste-kind> の中身）
//   PasteUI.bind(kind, root)             root にクリック・入力・変更の受け口を1回だけ付ける（描き直しても付け直し不要）
//   PasteUI.setHost(kind, { rerender, close })  描き直し・閉じるときの呼び先（肌は既定で SkinUI）。Placenta は C2 が渡す
//   PasteUI.open(kind)                   貼り付け画面（P1／途中なら続き）を開く状態にする
//   PasteUI.historyHtml(kind, state)     登録の履歴（取り消すボタンつき）の HTML。Placenta の履歴は C2 が importBatches から出し、PasteUI.openUndo を呼ぶ
//   PasteUI.openUndo(kind, createdAt)    取り消しの確認を開く
//   PasteUI.hasDraft([kind])             更新の再読み込みの前に確認を出す状態か（AppUpdateUI._hasDraft から）。kind を渡すとその種類だけ

const PasteUI = {
  _ss: { skin: null, placenta: null },
  _roots: { skin: null, placenta: null },
  _bound: { skin: null, placenta: null },
  _hosts: { skin: null, placenta: null },
  _clock: () => new Date(),

  KINDS: { skin: { undo: "undoPasteSkin", title: "まとめて貼り付ける", bar: "記録 › 肌の記録" }, placenta: { undo: "undoPastePlacenta", title: "文章でまとめて入力", bar: "記録 › プラセンタ" } },
  STATUS_LABELS: {
    registered: "登録済み",
    new: "新規",
    sameDay: "同じ日の記録があります",
    inPaste: "貼り付けの中に同じ日があります",
    edited: "あとで直した記録があります",
    dateShifted: "日付違いの同じ内容",
    blocked: "直すまで追加できません",
    unreadable: "読めない行",
    headerBad: "見出しの順が違うので追加できません",
  },
  // 追加しなかった理由（件数の内訳）
  REASON_LABELS: {
    registered: "登録済み",
    sameDay: "同じ日の記録がある",
    inPaste: "貼り付けの中に同じ日",
    edited: "あとで直した記録がある",
    dateShifted: "日付違いの同じ内容",
    blocked: "直すまで追加できない",
    unreadable: "読めない行",
    headerBad: "見出しの順が違う",
    new: "追加しないを選んだ",
    newCheck: "確認が必要で、最初の「追加しない」のまま",
  },
  NINE: ["shimi", "shiwa", "kime", "suibun", "kusumi", "keana", "danryoku", "hariShita", "hariUe"],

  // ---------- 状態 ----------

  _fresh(kind) {
    return {
      kind,
      active: false,
      stage: "input", // input | overLimit | confirm | replace | backup | running | result | fail | f3 | undoConfirm | undoResult
      text: "",
      source: undefined, // 肌の測定元の id（null＝不明。undefined＝まだ選んでいない→初期値）
      product: { choice: "", custom: "" }, // Placenta の薬剤名（choice: "" | 名前 | "__other"）
      msg: "", // 貼り付け画面の案内（読めない理由など）
      notice: "", // 確認画面の案内（内容が変わった・初期値に戻したなど）
      sp: null, // PasteLogic.split の結果
      i: 0, // いまの区切り
      tallies: [], // 終えた区切りの件数（commit の result.tally か advanceInfo().tally）
      autoOff: [], // 確認が必要なまま追加しなかった行の日付（結果の画面に出す）
      priorDates: [], // 前半の行の編集後の日付（追加しなかった行も含む）
      parsed: null, // いまの区切りの解析
      rows: [], // 画面の行
      baseRaw: null, // 確認画面を作ったときの保存データ
      colChecked: null, // 並びの確認（元の11個の文字の canonical）
      backup: { status: null, text: null, raw: null, exported: "", message: "" },
      replaceRow: null, // P3 で見ている行
      pendingKeys: false,
      result: null, // 直近の結果 { mode: "commit"|"advance", ... }
      prevValues: [], // 置き換えた記録の前の値（閉じるまで）
      fail: null, // { kind: "paste"|"undo", code, ... }
      undo: null,
      undoResult: null,
      closeConfirm: false,
      copy: { msg: "", text: null },
      open: {},
      busy: false,
      lastHtml: "",
      shown: null, // 最後に描いた内容の控え（押した時点の読み直しと比べる）
      f3Info: null,
    };
  },
  _st(kind) {
    if (!this._ss[kind]) this._ss[kind] = this._fresh(kind);
    return this._ss[kind];
  },
  _now() {
    return this._clock();
  },
  _state() {
    return typeof UI !== "undefined" ? UI.state : null;
  },
  _raw() {
    return typeof ImportUI !== "undefined" ? ImportUI._raw() : null;
  },
  _readOnly() {
    return typeof Storage !== "undefined" && Storage.readOnly;
  },

  setHost(kind, host) {
    this._hosts[kind] = host || null;
  },
  // 貼り付けの画面を開く（途中なら続きから）。Placenta は、これが true の間だけ PasteUI.html を出す
  open(kind) {
    const s = this._st(kind);
    s.active = true;
    return s;
  },
  isActive(kind) {
    const s = this._ss[kind];
    return !!(s && s.active);
  },

  // ---------- 更新との関係（§2） ----------

  _hasRemaining(s) {
    return !!(s.sp && s.sp.needsSplit && s.tallies.length < s.sp.chunks.length && s.stage !== "input");
  },
  // 更新の再読み込みの前に確認を出す状態：貼り付けた文章・編集中の確認画面がある／結果に置き換えの前の値を出している／上限で分けた残りがある／F2 で書き出していない
  // kind を渡すと、その種類だけを見る（入口のボタンの「途中があります」用）
  hasDraft(only) {
    for (const kind of only ? [only] : ["skin", "placenta"]) {
      const s = this._ss[kind];
      if (!s) continue;
      if (s.stage === "f3") continue;
      if (s.stage === "fail" && s.fail && s.fail.f2) {
        if (!s.fail.exported) return true; // 画面の内容を書き出すまでは、再読み込みの前に確認を出す。書き出したあとは、再読み込みが次の操作
        continue;
      }
      // 取り消しの画面（確認・結果）でも、貼り付け欄の文章は残っているので、更新の前に確認を出す（推奨4）
      if (s.stage === "undoConfirm" || s.stage === "undoResult") {
        if (s.text.trim() !== "" || s.prevValues.length || this._hasRemaining(s)) return true;
        continue;
      }
      if (s.stage === "result") {
        if (s.prevValues.length || this._hasRemaining(s)) return true;
        continue;
      }
      if (s.text.trim() !== "" || this._hasRemaining(s)) return true;
    }
    return false;
  },

  // ---------- 小さな部品 ----------

  _e(v) {
    return escapeHtml(String(v === undefined || v === null ? "" : v));
  },
  _d(iso) {
    return iso ? String(iso).replace(/-/g, "/") : "";
  },
  _stamp(iso) {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return String(iso);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  },
  _btn(act, label, cls = "btn-secondary", extra = "") {
    return `<button type="button" class="${cls}" data-paste-act="${act}"${extra}>${label}</button>`;
  },
  _p(text, cls = "cond-note") {
    return `<p class="${cls}">${text}</p>`;
  },
  _info(s, key, summary, body) {
    return `<details class="bowel-details import-info" data-paste-open="${key}"${s.open[key] ? " open" : ""}><summary>ⓘ ${summary}</summary>${body}</details>`;
  },
  _line(a, b) {
    return `<div class="paste-line"><span>${a}</span><b>${b}</b></div>`;
  },
  _card(kind, title, body, cls = "") {
    return `<section class="card import-card paste-card${cls ? " " + cls : ""}"><p class="card-title">${typeof UI !== "undefined" && UI.lineIcon ? UI.lineIcon("records") : ""}${title}</p>${body}</section>`;
  },
  _label(key) {
    const f = SKIN_FIELDS.find((x) => x.key === key);
    return key === "memo" ? "メモ" : key === "date" ? "日付" : f ? f.label : String(key);
  },
  _fmtScore(v) {
    return v === null || v === undefined || v === "" ? "—" : String(v);
  },
  _byReasonText(by) {
    return Object.keys(by || {})
      .map((k) => `${this.REASON_LABELS[k] || k}${by[k]}`)
      .join("・");
  },

  // 件数の3つ（登録した・追加しなかった・まだ登録していない）
  statsHtml(c) {
    const reg = c.registered.added + c.registered.replaced;
    return `<div class="paste-stats"><div><b>${reg}</b>登録した</div><div><b>${c.notAdded.total}</b>追加しなかった</div><div><b>${c.notRegistered}</b>まだ登録していない</div></div>`;
  },

  // ---------- 描画の入口 ----------

  html(kind, state) {
    const s = this._st(kind);
    let body;
    try {
      body = this._stageHtml(kind, s, state);
    } catch (e) {
      body = this._card(kind, "表示できません", this._p("画面を表示できませんでした。もどってやり直してください。記録は変わっていません。") + `<div class="import-actions">${this._btn("reset", "もどる", "btn-secondary")}</div>`);
    }
    s.lastHtml = body;
    return `<div class="paste-root" data-paste-kind="${kind}">${body}</div>`;
  },

  _stageHtml(kind, s, state) {
    switch (s.stage) {
      case "overLimit":
        return this._overLimitHtml(kind, s);
      case "confirm":
      case "running":
        return this._confirmHtml(kind, s, state);
      case "replace":
        return this._replaceHtml(kind, s, state);
      case "backup":
        return this._backupHtml(kind, s, state);
      case "result":
        return this._resultHtml(kind, s);
      case "fail":
        return this._failHtml(kind, s);
      case "f3":
        return this._card(kind, "保存データを確かめられません", this._p("画面の上に出ている案内に従って、先にデータを書き出してください。アプリを閉じないでください。", "backup-note"));
      case "undoConfirm":
        return this._undoConfirmHtml(kind, s, state);
      case "undoResult":
        return this._undoResultHtml(kind, s);
      default:
        return this._inputHtml(kind, s, state);
    }
  },

  _renderNow(kind) {
    const host = this._hosts[kind];
    if (host && typeof host.rerender === "function") return host.rerender();
    if (kind === "skin" && typeof SkinUI !== "undefined" && typeof UI !== "undefined") return SkinUI.renderScreen(UI.state);
    const root = this._roots[kind];
    if (root) {
      root.innerHTML = this.html(kind, this._state());
      this.bind(kind, root);
    }
  },
  _rerender(kind) {
    this._renderNow(kind);
  },
  // 描き直しても内容が同じなら、何もしない（押そうとしているボタンを作り直さない）
  _refresh(kind) {
    const s = this._st(kind);
    const before = s.lastHtml;
    this.html(kind, this._state()); // 描いた内容を s.lastHtml に控える（区分・選択も整う）
    if (before === s.lastHtml && s.stage !== "running") return;
    this._renderNow(kind);
  },
  _close(kind) {
    this._ss[kind] = null;
    const host = this._hosts[kind];
    if (host && typeof host.close === "function") return host.close();
    if (kind === "skin" && typeof SkinUI !== "undefined" && SkinUI.closePaste) return SkinUI.closePaste();
    this._renderNow(kind);
  },

  // ---------- P1 貼り付け ----------

  _forms(kind) {
    if (kind === "skin") {
      return (
        this._p("<b>項目名つき</b>：日付から始めます。項目は次の行に続けても読みます。「メモ」か「備考」のあとは、行の終わりまでがメモです。") +
        this._p("<b>カンマ区切り</b>：日付, 肌スコア, 肌年齢, シミ, シワ, キメ, 水分, くすみ, 毛穴, 弾力, 下顔ハリ, 上顔ハリ, メモ") +
        this._p("日付は先頭に、年から書いてください。一度に100件までです。") +
        this._p("同じ文章をもう一度貼っても、登録した行は「登録済み」になります。確認画面で日付と値の両方を直した行は、新規に見えることがあります。") +
        this._p("CSV の取り込みで入れた記録を貼り付けても、二重にはなりません。登録したあとで日付を直した記録は、CSV の取り込みでは新規に見えます。")
      );
    }
    return (
      this._p("「日付 時刻 本数A メモ」を1行に1件。時刻は無くてもかまいません。") +
      this._p("時刻は 21:30 のように、24時間で書いてください。書いてあれば保存し、無ければ空欄のままにします。") +
      this._p("本数は1〜99です。違う薬剤は、分けて貼ってください。")
    );
  },

  _products(state) {
    const names = [];
    const add = (n) => {
      if (typeof n === "string" && n.trim() && !names.includes(n)) names.push(n);
    };
    add(PLACENTA_DEFAULT_PRODUCT_NAME);
    for (const e of state && Array.isArray(state.placentaEntries) ? state.placentaEntries : []) add(e && e.productName);
    return names;
  },
  _productName(s) {
    const c = s.product.choice;
    return c === "__other" ? s.product.custom.trim() : c;
  },
  _productOk(name) {
    return typeof name === "string" && name.trim() !== "" && !PlacentaLogic._checkName(PlacentaLogic._name(name));
  },

  _inputHtml(kind, s, state) {
    const k = this.KINDS[kind];
    const ro = this._readOnly();
    const can = s.text.trim() !== "" && !ro && (kind === "skin" || this._productOk(this._productName(s)));
    let product = "";
    if (kind === "placenta") {
      const opts = ['<option value="">選んでください</option>']
        .concat(this._products(state).map((n) => `<option value="${this._e(n)}"${s.product.choice === n ? " selected" : ""}>${this._e(n)}</option>`))
        .concat([`<option value="__other"${s.product.choice === "__other" ? " selected" : ""}>その他（入力する）</option>`]);
      product = `<label class="form-field"><span>薬剤名</span><select data-paste-product>${opts.join("")}</select></label>
        ${s.product.choice === "__other" ? `<label class="form-field"><span>薬剤名を入力</span><input type="text" maxlength="500" autocomplete="off" data-paste-product-custom value="${this._e(s.product.custom)}" /></label>` : ""}
        ${this._productOk(this._productName(s)) ? "" : this._p("薬剤名を選ぶと進めます", "backup-meta")}`;
    }
    if (kind === "skin") {
      if (s.source === undefined) s.source = SkinSources.defaultId(state);
      const opts = [`<option value="">不明</option>`].concat(SkinSources.active(state).map((m) => `<option value="${m.id}"${s.source === m.id ? " selected" : ""}>${this._e(m.name)}</option>`)).join("");
      product = `<label class="form-field"><span>測定元（この文章の記録すべて）</span><select data-paste-source>${opts}</select></label>`;
    }
    const body = `${ro ? this._p("いまは変更を保存できません", "backup-note") : ""}
      ${product}
      <label class="form-field paste-text"><span>${kind === "skin" ? "1件ずつ、日付から始めてください" : "1行に1件"}</span><textarea class="cond-textarea paste-area" rows="8" autocapitalize="off" autocorrect="off" spellcheck="false" data-paste-text placeholder="ここに貼り付け">
${this._e(s.text)}</textarea></label>
      ${s.msg ? this._p(this._e(s.msg), "form-error") : ""}
      <div class="import-actions">${this._btn("check", "内容を確認", "btn-primary", can ? "" : " disabled")}${s.text ? this._btn("clear-text", "文章を消す", "btn-text") : ""}${this._btn("close", "もどる", "btn-text")}</div>
      ${this._info(s, "forms", "受け付ける形", this._forms(kind))}
      ${this._historyHtml(kind, s, state)}`;
    return this._card(kind, this._e(k.title), body);
  },

  // 登録の履歴（肌は P1 の下。Placenta は既存の履歴の欄に C2 が出すので、ここでは出さない）
  _historyHtml(kind, s, state) {
    if (kind !== "skin" || !state) return "";
    return this.historyHtml(kind, state);
  },
  historyHtml(kind, state) {
    const ukind = this.KINDS[kind].undo;
    const ro = this._readOnly();
    const list = PasteLogic.batches(state, ukind);
    if (!list.length) return "";
    const rows = list
      .map(
        (b) => `<div class="import-hist"><p class="import-hist-title">${this._e(this._stamp(b.createdAt))} に${kind === "skin" ? "まとめて登録" : "文章でまとめて入力"}</p><p class="import-hist-count">${b.total}件</p>
        ${b.removable > 0 ? `<div class="import-actions">${this._btn("undo-open", "取り消す", "btn-secondary", ` data-paste-key="${this._e(b.createdAt)}"${ro ? " disabled" : ""}`)}</div>` : this._p(`残した記録 ${b.kept}件`)}</div>`
      )
      .join("");
    const note = this._info(this._st(kind), "hist", "登録の履歴について", (kind === "skin" ? this._p("置き換えた記録は、取り消しても戻りません。") : "") + this._p("取り消すと、登録したあとで直していない記録だけが消えます。") + this._p("登録を分けたときは、取り消すときも、それぞれ行います。"));
    return `<div class="import-block"><p class="import-step">まとめて登録した履歴</p>${rows}${note}</div>`;
  },

  // ---------- 上限を超えたとき（S26） ----------

  _overLimitHtml(kind, s) {
    const w = s.sp.whole;
    const first = s.sp.chunks[0];
    const bad = w.headerOrderBad;
    const head = w.rows > PasteLogic.MAX_ROWS ? `${w.rows}件あります` : `${w.chars.toLocaleString("ja-JP")}字あります`;
    const lim = w.rows > PasteLogic.MAX_ROWS ? `一度に登録できるのは${PasteLogic.MAX_ROWS}件までです。` : `一度に登録できるのは${PasteLogic.MAX_CHARS.toLocaleString("ja-JP")}字までです。`;
    const checks = `${this._line("全文の検査：旧ツールの CSV", "なし")}${kind === "skin" ? this._line("全文の検査：見出しの順", bad ? '<span class="form-error">違います</span>' : w.hasHeader ? '<span class="import-ok">問題なし</span>' : "見出しなし") : ""}${this._line("読めない行", `${w.unreadable}件`)}${this._line("件数・文字数", `${w.rows}件・${w.chars.toLocaleString("ja-JP")}字`)}`;
    const badMsg = bad ? this._p(`見出しの順が違います。カンマ区切りの行は、どの区切りでも登録できません。${this._e(w.headerProblem || "")}`, "form-error") + this._p("見出しが100件目より後ろにあっても、全体に当てはめます。") : "";
    return this._card(
      kind,
      this._e(this.KINDS[kind].title),
      `<p class="import-sum">${head}</p>${this._p(lim)}${checks}${badMsg}
       <div class="import-actions">${this._btn("start-chunks", bad ? `項目名つきの行だけ進める（はじめの${first.rows}件）` : `はじめの${first.rows}件を確認する`, "btn-primary")}${this._btn("edit-text", "文章を直す", "btn-secondary")}</div>
       ${this._info(s, "split", "分けて登録するとき", this._p("1件の切れ目で分けます。何も捨てません。残りはこの画面に持っておき、「残り○件を続ける」で続けます。") + this._p("取り消すときも、分けた回数だけ行います。"))}`,
      bad ? "paste-err" : "paste-warn"
    );
  },

  // ---------- 区切りを開く ----------

  _enterChunk(kind) {
    const s = this._st(kind);
    const chunk = s.sp.chunks[s.i];
    const parsed = kind === "skin" ? PasteLogic.parseSkin(chunk.text) : PasteLogic.parsePlacenta(chunk.text);
    if (!parsed.ok) {
      s.msg = parsed.message;
      s.stage = "input";
      return this._rerender(kind);
    }
    s.parsed = parsed;
    // 残りの区切りにある日付（同じ日があることを、先の区切りの行にも出すため。保存や区分には使わない）
    s.laterDates = kind === "skin" ? s.sp.chunks.slice(s.i + 1).flatMap((c) => (PasteLogic.parseSkin(c.text).rows || []).map((r) => r.date).filter(Boolean)) : [];
    s.rows = kind === "skin" ? parsed.rows.map((r) => this._skinRowFrom(r)) : parsed.rows.map((r) => this._placentaRowFrom(r));
    s.baseRaw = null;
    s.colChecked = null;
    s.backup = { status: null, text: null, raw: null, exported: "", message: "" };
    s.replaceRow = null;
    s.fail = null;
    s.notice = "";
    s.closeConfirm = false;
    s.copy = { msg: "", text: null };
    s.shown = null;
    s.stage = "confirm";
    this._rerender(kind);
  },

  _skinRowFrom(pr) {
    const values = {};
    for (const f of SKIN_FIELDS) values[f.key] = pr.values && pr.values[f.key] !== undefined && pr.values[f.key] !== null ? String(pr.values[f.key]) : "";
    return {
      rowId: pr.rowId,
      form: pr.form,
      cells: Array.isArray(pr.cells) ? pr.cells.slice() : null,
      orig: { date: pr.date || "", values: { ...values }, memo: pr.memo || "" },
      date: pr.date || "",
      values,
      memo: pr.memo || "",
      issues: (pr.issues || []).map((it) => ({ kind: it.kind, key: it.key === undefined ? null : it.key, raw: it.raw, resolution: null })),
      edited: [],
      pend: [],
      memoLike: pr.memoLike === true,
      memoDate: pr.memoDate === true,
      initialOff: (pr.issues || []).length > 0 || (pr.reasons || []).length > 0 || pr.memoLike === true || pr.memoDate === true,
      info: { line: pr.line, endLine: pr.endLine, raw: pr.raw || "", rawDate: pr.rawDate || "", foundDate: pr.foundDate || "", notes: pr.notes || [], unreadText: pr.unreadText || [], reasons: pr.reasons || [] },
      action: "skip",
      selKey: null,
      target: null,
      touched: false,
      ackClear: false,
      ackReplace: false,
      confirmed: null,
      cleared: null,
      note: "",
    };
  },
  _placentaRowFrom(pr) {
    return { rowId: pr.rowId, date: pr.date || "", time: pr.time === undefined ? null : pr.time, ampoules: pr.ampoules === undefined ? null : pr.ampoules, memo: pr.memo || "", problem: pr.problem === undefined ? null : pr.problem, info: { line: pr.line, raw: pr.raw || "", notes: pr.notes || [] }, action: "skip", selKey: null, note: "" };
  },

  // ---------- 行の編集（メモリは1文字ごと。M4） ----------

  _validValue(key, text) {
    const f = SKIN_FIELDS.find((x) => x.key === key);
    if (!f) return false;
    const t = String(text).trim();
    if (t === "") return false;
    const n = SkinLogic.parseNumber(t);
    return !Number.isNaN(n) && !SkinLogic._checkValue(f, n);
  },
  _changedFromOrig(r, key) {
    if (key === "date") return PasteLogic._normDate(r.date) !== PasteLogic._normDate(r.orig.date);
    if (key === "memo") return RecordLogic.normalizeMemo(PasteLogic._norm(r.memo)) !== RecordLogic.normalizeMemo(PasteLogic._norm(r.orig.memo));
    return PasteLogic._norm(r.values[key]) !== PasteLogic._norm(r.orig.values[key]);
  },
  _clearConfirm(r) {
    r.confirmed = null;
    r.cleared = null;
    r.ackClear = false;
    r.ackReplace = false;
  },
  _rowOf(s, id) {
    return s.rows.find((r) => String(r.rowId) === String(id)) || null;
  },

  // 本人の入力操作（input）から呼ぶ。editedKeys は、この操作から作る（解析した値との差を計算して作らない）
  _onFieldInput(kind, rowId, key, value) {
    const s = this._st(kind);
    const r = this._rowOf(s, rowId);
    if (!r || kind !== "skin") return;
    if (key === "date") r.date = String(value);
    else if (key === "memo") r.memo = String(value);
    else if (this._has(r.values, key)) r.values[key] = String(value);
    else return;
    const at = r.edited.indexOf(key);
    if (this._changedFromOrig(r, key)) {
      if (at < 0) r.edited.push(key);
    } else if (at >= 0) r.edited.splice(at, 1);
    // 読めなかった項目の解決：有効な値がある間だけ "edited"。空に戻す・読めない値にすると未解決に戻る
    for (const it of r.issues) {
      if (it.key !== key) continue;
      if (this._validValue(key, value)) it.resolution = "edited";
      else if (it.resolution === "edited") it.resolution = null;
      else if ((it.resolution === "empty" || it.resolution === "emptyAll") && String(value).trim() !== "") it.resolution = null;
    }
    this._clearConfirm(r);
    r.pend = r.pend.filter((x) => x !== key);
  },
  _has(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
  },

  // 押した時点で、表示中のすべての欄を読み直す（change が来ることに頼らない）。メモリと違う項目があれば { rowId, keys } の一覧を返す
  _readAll(kind) {
    const s = this._st(kind);
    const root = this._roots[kind];
    const diffs = [];
    if (kind !== "skin" || !root || typeof root.querySelectorAll !== "function") return diffs;
    let els = [];
    try {
      els = Array.from(root.querySelectorAll("[data-paste-f]"));
    } catch (_) {
      els = [];
    }
    for (const el of els) {
      const r = this._rowOf(s, el.dataset && el.dataset.pasteRow);
      const key = el.dataset && el.dataset.pasteF;
      if (!r || !key) continue;
      const cur = key === "date" ? r.date : key === "memo" ? r.memo : r.values[key];
      const got = String(el.value === undefined || el.value === null ? "" : el.value);
      if (got === String(cur === undefined ? "" : cur)) continue;
      // 操作の記録が無いのに画面の値が違う：メモリを画面に合わせ、名前を出して止める
      if (key === "date") r.date = got;
      else if (key === "memo") r.memo = got;
      else r.values[key] = got;
      this._clearConfirm(r);
      for (const it of r.issues) {
        if (it.key !== key) continue;
        if (this._validValue(key, got)) it.resolution = "edited";
        else if (it.resolution === "edited") it.resolution = null;
      }
      let d = diffs.find((x) => x.rowId === r.rowId);
      if (!d) diffs.push((d = { rowId: r.rowId, keys: [] }));
      d.keys.push(key);
    }
    return diffs;
  },

  // ---------- 確認画面の内容（行ごとの区分・選択の整え） ----------

  _selKey(c) {
    return JSON.stringify([c.status, c.counterparts, c.sameDays || [], c.origDates || [], c.pasteWith, c.priorDate, c.details || []]);
  },
  _planRowSkin(r) {
    const row = { rowId: r.rowId, form: r.form, issues: r.issues.map((it) => ({ kind: it.kind, key: it.key, raw: it.raw, resolution: it.resolution })), date: r.date, values: { ...r.values }, memo: r.memo, editedKeys: r.edited.slice(), action: r.action };
    if (r.form === "B") row.cells = r.cells === null ? null : r.cells.slice();
    if (r.memoLike) row.memoLike = true;
    const source = this._st("skin").source;
    if (source) row.measureSourceId = source;
    if (r.action === "replace") {
      row.target = r.target ? { id: r.target.id, createdAt: r.target.createdAt, updatedAt: r.target.updatedAt } : null;
      row.confirmed = r.confirmed === null ? "" : r.confirmed;
      row.cleared = r.cleared ? r.cleared.slice() : [];
    }
    return row;
  },
  _planRowPlacenta(r) {
    return { rowId: r.rowId, date: r.date, time: r.time, ampoules: r.ampoules, memo: r.memo, problem: r.problem, editedKeys: [], action: r.action };
  },

  _defaultAction(r, c) {
    if (c.status === "new" && !r.initialOff) return "addNew";
    return "skip";
  },
  _unresolved(r) {
    return (r.issues || []).filter((it) => it.resolution === null);
  },

  // 保存データ・区分の取り直し。選択は「区分＋相手の記録」に結びつけ、変われば初期値に戻して知らせる（M3）
  _normalize(kind, s, state) {
    const now = this._now();
    const out = { mismatch: false, changedNotice: "" };
    const raw = this._raw();
    const cr = ImportLogic.canonicalRaw(raw);
    if (cr === null || cr !== ImportLogic.canonicalState(state)) {
      out.mismatch = true;
      return out;
    }
    if (s.baseRaw === null) s.baseRaw = raw;
    else if (!ImportLogic.sameContent(raw, s.baseRaw)) {
      s.baseRaw = raw;
      s.notice = "記録が変わったため、確認を作り直しました。";
      if (s.backup.raw !== null && !ImportLogic.sameContent(raw, s.backup.raw)) {
        s.backup.status = null;
        s.backup.text = null;
        s.backup.raw = null;
      }
    }
    if (kind === "skin") {
      const plan = s.rows.map((r) => this._planRowSkin(r));
      const cls = PasteLogic.classifySkin(state, plan, now, s.priorDates);
      const list = PasteLogic._existingSkin(state).list;
      const headerBad = !!(s.parsed && s.parsed.headerOrderBad);
      const registeredIds = new Set();
      cls.forEach((c) => {
        if (c.status === "registered") c.counterparts.forEach((x) => registeredIds.add(x.id));
      });
      const used = new Set();
      s.rows.forEach((r, i) => {
        const c = cls[i];
        if (headerBad && r.form === "B") c.allowed = ["skip"];
        const key = this._selKey(c);
        if (r.selKey === null) {
          r.selKey = key;
          r.action = this._defaultAction(r, c);
        } else if (r.selKey !== key) {
          const prev = r.action;
          r.selKey = key;
          r.touched = false;
          r.target = null;
          this._clearConfirm(r);
          r.action = this._defaultAction(r, c);
          if (prev !== "skip") r.note = c.status === "sameDay" || c.status === "edited" || c.status === "dateShifted" || c.status === "inPaste" ? "同じ日の記録が見つかったため「追加しない」に戻しました" : "区分が変わったため、選択を初期値に戻しました";
          else r.note = "";
        }
        if (!c.allowed.includes(r.action)) r.action = "skip";
        if (r.action !== "replace") {
          r.target = null;
          this._clearConfirm(r);
        } else {
          for (const it of r.issues) if (it.resolution === "emptyAll") it.resolution = null;
          const cand = c.sameDays || [];
          const same = (a, b) => a && b && a.id === b.id && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt;
          if (r.target && !cand.some((x) => same(x, r.target))) r.target = null;
          if (r.target && (registeredIds.has(r.target.id) || used.has(r.target.id))) r.target = null;
          if (!r.target && cand.length === 1 && !registeredIds.has(cand[0].id) && !used.has(cand[0].id)) r.target = { ...cand[0] };
          if (r.target) used.add(r.target.id);
          // 確認は、今の記録の全体と新しい値に結びつく。どちらかが変われば外れる
          if (r.confirmed !== null) {
            const entry = r.target ? list.find((e) => PasteLogic._matchesTarget(e, r.target)) : null;
            const stillOk = entry && c.final.ok && !this._unresolved(r).length && PasteLogic.confirmationOf(entry, c.final) === r.confirmed && PasteLogic._sameSet(r.cleared || [], PasteLogic.clearedKeys(entry, c.final));
            if (!stillOk) {
              this._clearConfirm(r);
              r.note = "内容が変わったため、置き換えの確認を外しました";
            }
          }
        }
        r._cls = c;
        r._registeredIds = registeredIds;
        r._usedBy = used;
      });
      s._list = list;
      s._cls = cls;
    } else {
      const plan = { productName: this._productName(s), priorDates: s.priorDates, rows: s.rows.map((r) => this._planRowPlacenta(r)) };
      plan.kind = PasteLogic.KINDS.pastePlacenta;
      const cls = PasteLogic.classifyPlacenta(state, plan, now);
      s.rows.forEach((r, i) => {
        const c = cls[i];
        const key = this._selKey(c);
        if (r.selKey === null) {
          r.selKey = key;
          r.action = this._defaultAction({ initialOff: false }, c);
        } else if (r.selKey !== key) {
          const prev = r.action;
          r.selKey = key;
          r.action = this._defaultAction({ initialOff: false }, c);
          r.note = prev !== "skip" ? "同じ日の記録が見つかったため「追加しない」に戻しました" : "";
        }
        if (!c.allowed.includes(r.action)) r.action = "skip";
        r._cls = c;
      });
      s._cls = cls;
    }
    return out;
  },

  // 押せるかの判断（純粋）。info: { readOnly, adds, repl, replNoTarget, replUnconfirmed, unresolved, blockedChosen, needCol, colOk, headerBad }
  footerState(info) {
    if (info.readOnly) return { label: "", disabled: true, reason: "いまは変更を保存できません", next: "none" };
    const n = info.adds + info.repl;
    if (n === 0) return { label: "", disabled: true, reason: "追加する行がありません", next: "none" };
    if (info.replNoTarget > 0) return { label: "", disabled: true, reason: "置き換える記録を選んでください", next: "none" };
    if (info.replUnconfirmed > 0) return { label: "", disabled: true, reason: `置き換えの確認が${info.replUnconfirmed}件残っています`, next: "none" };
    if (info.unresolved > 0) return { label: "", disabled: true, reason: "読めなかった項目が残っている行があります", next: "none" };
    if (info.blockedChosen > 0) return { label: "", disabled: true, reason: "直すまで追加できない行があります", next: "none" };
    if (info.needCol && !info.colOk) return { label: "", disabled: true, reason: "並びを確認してください", next: "none" };
    const label = info.repl > 0 ? "次へ：バックアップと照合" : `${info.adds}件を追加`;
    return { label, disabled: false, reason: "", next: info.repl > 0 ? "backup" : "commit" };
  },
  commitLabel(adds, repl) {
    return repl > 0 ? `${adds}件を追加・${repl}件を置き換える` : `${adds}件を追加`;
  },

  _footerInfo(s) {
    const rows = s.rows;
    const info = { readOnly: this._readOnly(), adds: 0, repl: 0, replNoTarget: 0, replUnconfirmed: 0, unresolved: 0, blockedChosen: 0, needCol: false, colOk: true };
    for (const r of rows) {
      if (r.action === "skip") continue;
      const c = r._cls;
      if (r.action === "replace") {
        info.repl++;
        if (!r.target) info.replNoTarget++;
        else if (r.confirmed === null) info.replUnconfirmed++;
      } else info.adds++;
      if (s.kind === "skin") {
        if (this._unresolved(r).length) info.unresolved++;
        if (r.form === "B") info.needCol = true;
      }
      if (!c.final.ok) info.blockedChosen++;
    }
    if (info.needCol) info.colOk = this._colIsChecked(s);
    return info;
  },
  _colIsChecked(s) {
    const cc = s.parsed && s.parsed.columnCheckRow;
    return !!(cc && s.colChecked !== null && s.colChecked === PasteLogic._canonical(cc.cells));
  },

  // ---------- P2 確認・編集（肌・Placenta 共通の枠） ----------

  _confirmHtml(kind, s, state) {
    const v = this._normalize(kind, s, state);
    if (v.mismatch) {
      s.fail = { kind: "paste", code: "STATE_MISMATCH", exported: false, f2: true };
      s.stage = "fail";
      return this._failHtml(kind, s);
    }
    return kind === "skin" ? this._skinConfirmHtml(s, state) : this._placentaConfirmHtml(s, state);
  },

  _statusCounts(s) {
    const c = {};
    for (const r of s.rows) {
      const st = this._shownStatus(s, r);
      c[st] = (c[st] || 0) + 1;
    }
    return c;
  },
  _shownStatus(s, r) {
    if (s.kind === "skin" && s.parsed && s.parsed.headerOrderBad && r.form === "B") return "headerBad";
    return r._cls.status;
  },
  // 本人が選ぶ前に、確認が必要という理由で「追加しない」になっている行
  _isAutoOff(s, r) {
    return s.kind === "skin" && !!r._cls && this._shownStatus(s, r) === "new" && r.initialOff === true && !r.touched && r.action === "skip";
  },
  // 件数の内訳の「追加しないを選んだ」から、自動のままの行を分ける（表示だけ。合計は変えない）
  _addTally(s, tally) {
    const auto = s.rows.filter((r) => this._isAutoOff(s, r));
    const by = { ...((tally.notAdded && tally.notAdded.byReason) || {}) };
    const n = Math.min(auto.length, by.new || 0);
    if (n) {
      by.newCheck = n;
      if (by.new > n) by.new -= n;
      else delete by.new;
      s.autoOff.push(...auto.map((r) => r.date));
    }
    s.tallies.push({ ...tally, notAdded: { ...tally.notAdded, byReason: by } });
  },
  _countsText(c) {
    const order = ["new", "registered", "sameDay", "inPaste", "edited", "dateShifted", "blocked", "headerBad", "unreadable"];
    const names = { new: "新規", registered: "登録済み", sameDay: "同じ日", inPaste: "貼り付けの中に同じ日", edited: "あとで直した", dateShifted: "日付違い", blocked: "直すまで追加できない", headerBad: "見出しの順が違う", unreadable: "読めない行" };
    return order.filter((k) => c[k]).map((k) => `${names[k]}${c[k]}`).join("・");
  },

  _chunkTitle(s) {
    if (!s.sp || !s.sp.needsSplit) return "";
    const ch = s.sp.chunks[s.i];
    const rest = s.sp.chunks.slice(s.i + 1).reduce((n, c) => n + c.rows, 0);
    return `${s.i + 1}／${s.sp.chunks.length}回目（${ch.rows}件${rest ? `・残り${rest}件` : ""}）`;
  },

  _skinConfirmHtml(s, state) {
    const kind = "skin";
    const regs = s.rows.filter((r) => this._shownStatus(s, r) === "registered");
    const others = s.rows.filter((r) => this._shownStatus(s, r) !== "registered");
    const counts = this._statusCounts(s);
    const unread = (s.parsed && s.parsed.unread) || [];
    const autoOff = s.rows.filter((r) => this._isAutoOff(s, r)).length;
    const sum = `<div class="import-block"><p class="import-sum">${s.rows.length}件：${this._e(this._countsText(counts))}</p>
      ${this._p("まだ保存していません")}${this._p(`測定元：${this._e(SkinSources.label(state, s.source))}`, "backup-meta")}${this._chunkTitle(s) ? this._p(this._e(this._chunkTitle(s)), "backup-meta") : ""}
      ${s.notice ? this._p(this._e(s.notice), "form-error") : ""}
      ${autoOff ? this._p(`確認が必要で、最初は「追加しない」の行：${autoOff}件`, "form-error") : ""}
      ${unread.length ? this._p(`読まなかった文字が${unread.length}件あります。この文字は保存されません。下の「読まなかった文字」で確かめてください。`, "form-error") : ""}
      ${regs.length ? this._info(s, "regs", `登録済みの行（${regs.length}件）`, `<ul class="import-list">${regs.map((r) => `<li>${this._e(this._d(r.date))}　肌スコア${this._e(this._fmtScore(r.values.total))}${this._memoHead(r.memo) ? `　メモ ${this._e(this._memoHead(r.memo))}` : ""}</li>`).join("")}</ul>`) : ""}
      ${unread.length ? this._info(s, "unread", `読まなかった文字（${unread.length}件）`, `<ul class="import-list">${unread.slice(0, 50).map((x) => `<li>${x.line}行目：「${this._e(x.text)}」</li>`).join("")}</ul>${unread.length > 50 ? this._p(`ほか ${unread.length - 50}件`) : ""}`) : ""}</div>`;
    const headerBad = s.parsed && s.parsed.headerOrderBad;
    const headMsg = headerBad ? `<div class="import-block paste-err">${this._p(`見出しの順が違います。カンマ区切りの行は登録できません。${this._e(s.parsed.headerProblem || "")}`, "form-error")}${this._p("日付, 肌スコア, 肌年齢, シミ, シワ, … の順に直してください。項目名つきの行は進められます。")}</div>` : "";
    const col = this._columnCheckHtml(s);
    const rowsHtml = others.map((r) => this._skinRowHtml(s, r)).join("");
    const info = this._footerInfo(s);
    const foot = this.footerState(info);
    const ro = this._readOnly();
    const adv = this._advanceHtml(s);
    const capacity = this._capacityNote(s);
    let footer;
    if (adv) footer = adv;
    else
      footer = `<div class="import-actions">${this._btn(info.repl > 0 ? "to-backup" : "commit", this._e(info.adds + info.repl === 0 ? "追加する行がありません" : info.repl > 0 ? "次へ：バックアップと照合" : foot.disabled ? this.commitLabel(info.adds, info.repl) : foot.label), "btn-primary", foot.disabled || s.busy ? " disabled" : "")}${this._btn("edit-text", "文章を直す", "btn-secondary")}</div>${foot.disabled && info.adds + info.repl > 0 ? this._p(this._e(foot.reason), "backup-meta") : ""}`;
    const optional = info.repl === 0 && info.adds > 0 && !ro ? this._optionalBackupHtml(s) : "";
    s.shown = this._shownSig(kind, s, state);
    return this._card(
      kind,
      "確認（まだ保存していません）",
      `${sum}${headMsg}${col}${rowsHtml}${capacity}${optional}${footer}
       ${this._info(s, "confirm-info", "くわしく", this._p("登録を押すまで、何も保存しません。") + this._p("日付・値・メモは、行を開くと直せます。読めなかった項目は、直すか、空のまま追加するかを選びます。") + this._p("「同じ日の記録があります」の行は、初めは「追加しない」です。") + this._p("置き換えるときは、前と後を1件ずつ確認し、置き換えの前のバックアップを照合します。") + this._p("メモの次の行に続く文字は、メモに入りません。「読まなかった文字」に出るので、必要なら行を開いてメモに足してください。"))}`
    );
  },

  _capacityNote(s) {
    const adds = s.rows.filter((r) => r.action === "addNew" || r.action === "addAnother").length;
    if (!adds || typeof ImportUI === "undefined") return "";
    const cap = ImportUI.capacityOver(adds * (s.kind === "skin" ? 900 : 300));
    return cap ? this._p(this._e(`保存容量の目安（約500万文字）を超えるかもしれません（見込み ${cap.need.toLocaleString("ja-JP")} 文字）。登録は止めません。`), "form-error") : "";
  },

  // 追加も置き換えも無い区切りは、commit を呼ばずに先へ進める（§6 の4）
  _advanceHtml(s) {
    if (!s.sp || !s.sp.needsSplit) return "";
    const list = s.rows.map((r) => (s.kind === "skin" ? this._planRowSkin(r) : this._planRowPlacenta(r)));
    const info = PasteLogic.advanceInfo(list, s._cls);
    if (!info.canAdvance) return "";
    const last = s.i === s.sp.chunks.length - 1;
    const rest = s.sp.chunks.slice(s.i + 1).reduce((n, c) => n + c.rows, 0);
    const label = last ? "追加しないで終える" : `この${s.sp.chunks[s.i].rows}件は追加しないで、残り${rest}件へ進む`;
    const reasons = Object.keys(info.byReason).map((k) => this._line(this._e(this.REASON_LABELS[k] || k), `${info.byReason[k]}件`)).join("");
    return `<div class="import-block"><p class="import-sum">追加する行はありません</p>${reasons}${this._p("保存は行いません。履歴にも残りません。")}
      <div class="import-actions">${this._btn("advance", this._e(label), "btn-primary")}${this._btn("edit-text", "文章を直す", "btn-secondary")}</div></div>`;
  },

  _optionalBackupHtml(s) {
    return `<div class="import-block"><p class="import-step">${this._e(this.commitLabel(s.rows.filter((r) => r.action === "addNew" || r.action === "addAnother").length, 0))}します</p>${this._p("今ある記録は変わりません。")}
      <div class="import-actions">${this._btn("backup-export", "先にバックアップを書き出す（任意）", "btn-text")}</div>${s.backup.exported ? this._p(this._e(s.backup.exported), "backup-meta") : ""}</div>`;
  },

  // 並びの確認（形B。先頭の1件の元の行と「項目名：数字」）
  _columnCheckHtml(s) {
    const cc = s.parsed && s.parsed.columnCheckRow;
    if (!cc || (s.parsed && s.parsed.headerOrderBad)) return "";
    const row = s.rows.find((r) => r.rowId === cc.rowId);
    if (!row) return "";
    const pairs = cc.cells.slice(1 - 1).map((cell, i) => `<b>${this._e(SKIN_FIELDS[i].label)}：${this._e(cell === "" ? "—" : cell)}</b>`).join("");
    const noHeader = s.parsed && !s.parsed.hasHeader;
    const ok = this._colIsChecked(s);
    return `<div class="import-block paste-warn"><p class="import-step">並びの確認</p>
      <p class="paste-raw">${this._e(row.info.raw)}</p><p class="paste-nine">${pairs}</p>
      ${noHeader ? this._p("見出しが無いので、並びが正しいかをアプリでは確かめられません。測定した画面の数字と見比べてください", "form-error") : ""}
      <label class="import-check"><input type="checkbox" data-paste-col="1"${ok ? " checked" : ""} /><span>項目と数字の並びが合っている</span></label></div>`;
  },

  _nineHtml(r) {
    return `<p class="paste-nine">${this.NINE.map((k) => `<b>${this._e(this._label(k))}${this._e(this._fmtScore(r.values[k] === "" ? null : r.values[k]))}</b>`).join("")}</p>`;
  },

  // メモの先頭（30字）。改行や続いた空白は1つにする。行を開かなくても、何がメモに入ったかを確かめられる
  _memoHead(memo) {
    const chars = Array.from(String(memo || "").replace(/\s+/g, " ").trim());
    return chars.length > 30 ? `${chars.slice(0, 30).join("")}…` : chars.join("");
  },
  _memoLikeHtml(r) {
    return r.memoLike ? this._p("日付で始まるメモかもしれないため、最初は「追加しない」です。記録なら、中身を確かめてから選んでください。", "form-error") : "";
  },

  _memoDateHtml(r) {
    if (!r.memoDate) return "";
    if (this._changedFromOrig(r, "memo")) return this._p("メモを直しました。追加すると、直したあとのメモを保存します。", "backup-meta");
    return this._p("メモに、日付で始まる行が入っています。別の記録でないか、下の文章で確かめてください。最初は「追加しない」です。追加すると、その行はメモとして保存します。別の記録なら、「文章を直す」で、その行の日付の前後の引用符（\"）をすべて消して、行を日付で始めてください。日付のすぐ後ろに曜日などがあれば、それも消してください。メモを囲む引用符は、そのままでかまいません。", "form-error");
  },

  // 貼り付けの中で同じ日の行。表示だけで、区分・初期値・保存の内容は変えない
  _sameDayRows(s, r) {
    return r.date === "" ? [] : s.rows.filter((o) => o !== r && o.date === r.date);
  },
  _sameDayHtml(s, r, st) {
    const others = this._sameDayRows(s, r);
    const at = s.rows.indexOf(r);
    const later = others.some((o) => s.rows.indexOf(o) > at);
    const rest = r.date !== "" && (s.laterDates || []).includes(r.date);
    const out = [];
    // 後ろの行の「前の行に、同じ日があります」は、区分が inPaste のときは件数の欄がすでに出している
    if (st !== "inPaste" && others.some((o) => s.rows.indexOf(o) < at)) out.push("前の行にも、同じ日があります。");
    if (later) out.push("後ろの行にも、同じ日があります。中身を比べて、追加する行を選んでください。");
    if (rest) out.push("残りの区切りにも、同じ日があります。");
    if ((later || rest) && !r.memoLike && (r.info.unreadText || []).length) out.push("読まなかった文字があります。メモの行かもしれません。");
    const adding = [r, ...others].filter((o) => o.action !== "skip").length;
    if (adding >= 2) out.push("このまま登録すると、同じ日の記録が2件以上になります。");
    return out.map((t) => this._p(t, "form-error")).join("");
  },
  // この行にまとめた元の文章。日付で始まるメモかもしれない行、同じ日の行があるとき、複数行を追加しないときに出す
  _sourceHtml(s, r) {
    const raw = r.info.raw || "";
    const skip = r.action === "skip";
    if (!(r.memoLike || r.memoDate || this._sameDayRows(s, r).length || (s.laterDates || []).includes(r.date) || (skip && raw.includes("\n")))) return "";
    const lead = skip ? "この行にまとめた文章です。「追加しない」のままだと、どれも保存されません。" : "この行にまとめた文章です。";
    return `${this._p(lead, "cond-note")}<p class="paste-raw paste-src">${this._e(raw)}</p>`;
  },

  // 読めなかった項目などの注意の文
  issueText(it) {
    if (it.kind === "unread") return `${this._label(it.key)}が読めません（元の文字：${it.raw}）`; // 項目名つきの行では「元の文字」は項目名。読めなかった値は「読まなかった文字」に出る
    if (it.kind === "unknownText") return `「${it.raw}」を、どの項目にも入れていません`;
    if (it.kind === "blankCell") return `${this._label(it.key)}が空です。列がずれていないか確かめてください`;
    if (it.kind === "memoDigits") return `メモが数字だけです。列がずれていないか確かめてください（${it.raw}）`;
    return "読めなかった項目があります";
  },

  _skinRowHtml(s, r) {
    const c = r._cls;
    const st = this._shownStatus(s, r);
    const today = RecordLogic.ymd(this._now());
    const field = (key, label, extra = "") => `<label class="form-field"><span>${label}</span><input type="text" inputmode="decimal" autocomplete="off" data-paste-f="${key}" data-paste-row="${r.rowId}" value="${this._e(r.values[key])}" aria-label="${label}"${extra} /></label>`;
    const bad = (key) => (this._unresolved(r).some((it) => it.key === key) ? ' aria-invalid="true"' : "");
    const head = `<div class="skin-grid paste-head"><label class="form-field"><span>日付</span><input type="date" data-paste-f="date" data-paste-row="${r.rowId}" value="${this._e(r.date)}" max="${today}"${r.date === "" ? ' aria-invalid="true"' : ""} /></label>${field("total", "肌スコア", bad("total"))}${field("skinAge", "肌年齢", bad("skinAge"))}</div>`;
    const openKey = `e${r.rowId}`;
    const editBody = s.open[openKey]
      ? `<div class="skin-grid">${this.NINE.map((k) => field(k, this._label(k), bad(k))).join("")}</div><label class="form-field"><span>メモ</span><textarea class="cond-textarea" rows="2" maxlength="${SKIN_MEMO_MAX + 100}" data-paste-f="memo" data-paste-row="${r.rowId}">
${this._e(r.memo)}</textarea></label>`
      : "";
    const edit = `<details class="bowel-details import-info" data-paste-open="${openKey}"${s.open[openKey] ? " open" : ""}><summary>日付・9項目・メモを直す</summary>${editBody}</details>`;
    const changed = r.edited.length ? this._p(`直した項目：${this._e(r.edited.map((k) => this._label(k)).join("・"))}`, "backup-meta") : "";
    const reasons = (r.info.reasons || []).filter((x) => !(x.code === "date" && c.final.ok) && !(x.code === "dateMid" && r.date !== "")).map((x) => this._p(this._e(x.message), "form-error")).join("");
    const finalMsg = c.final.ok || r.form === "B" && !c.final.ok && r.cells === null ? "" : this._finalProblems(c.final);
    const issuesHtml = this._issuesHtml(s, r);
    const notes = (r.info.notes || []).map((n) => this._p(this._e(n.kind === "timeDropped" ? `${n.text} は保存しません（肌の記録に時刻の欄がありません）` : n.kind === "invisible" ? `見えない文字を${n.count}個除きました` : ""), "cond-note")).join("");
    const unreadPlain = (r.info.unreadText || []).length ? this._p(`読まなかった文字：${this._e(r.info.unreadText.join("、"))}`) : "";
    const select = this._selectHtml(s, r, c, st);
    const counter = this._counterText(s, r, c);
    const autoOff = this._isAutoOff(s, r);
    return `<div class="import-pick paste-row${st === "new" && !autoOff ? "" : " paste-warn"}" data-paste-rowbox="${r.rowId}">
      <p><span class="paste-chip">${this._e(this.STATUS_LABELS[st] || st)}</span>${autoOff ? ' <span class="paste-chip">確認が必要・追加しない</span>' : ""}</p>
      ${head}${r.form === "B" ? this._nineHtml(r) : ""}${this._memoHead(r.memo) ? this._line("メモ", this._e(this._memoHead(r.memo))) : ""}${edit}${changed}
      ${this._memoLikeHtml(r)}${this._memoDateHtml(r)}${this._sameDayHtml(s, r, st)}${counter}${reasons}${finalMsg}${issuesHtml}${notes}${unreadPlain}${this._sourceHtml(s, r)}
      ${r.note ? this._p(this._e(r.note), "form-error") : ""}${select}</div>`;
  },

  _finalProblems(final) {
    const map = { date: "日付を直してください（読めない日付・未来の日付は登録できません）", empty: "11項目がすべて空です。どれか1つは値を入れてください", memo: "メモが長すぎるか、使えない文字があります", keyLength: "この内容は長すぎて登録できません" };
    const out = [];
    for (const p of final.problems || []) {
      if (map[p]) out.push(map[p]);
      else if (p.startsWith("value:")) out.push(`${this._label(p.slice(6))}を数字で入力してください`);
      else if (p.startsWith("range:")) {
        const f = SKIN_FIELDS.find((x) => x.key === p.slice(6));
        out.push(`${this._label(p.slice(6))}は${f.min}〜${f.max}で入力してください`);
      } else if (p === "columns") out.push("列が足りません。貼り直してください");
    }
    return out.map((t) => this._p(this._e(t), "form-error")).join("");
  },

  _counterText(s, r, c) {
    const sc = (list) => list.map((x) => {
      const e = (s._list || []).find((y) => y.id === x.id);
      return e && typeof e.total === "number" ? e.total : "—";
    });
    if (c.status === "sameDay") return this._p(`今の記録：肌スコア${this._e(sc(c.counterparts).join("・"))}`);
    if (c.status === "edited") return this._p(`今の記録：肌スコア${this._e(sc(c.counterparts).join("・"))}`);
    if (c.status === "dateShifted") return this._p(`元の日付：${this._e((c.origDates || []).map((d) => this._d(d)).join("・"))}`);
    if (c.status === "inPaste") return this._p(c.priorDate ? "前の区切りに、同じ日があります" : "前の行に、同じ日があります");
    return "";
  },

  _issuesHtml(s, r) {
    if (!r.issues.length) return "";
    const un = this._unresolved(r);
    const items = r.issues
      .map((it, idx) => {
        const done = it.resolution !== null;
        const btn = !done ? this._btn("issue-empty", it.key === null ? "そのままでよい" : "空にする", "btn-text", ` data-paste-row="${r.rowId}" data-paste-issue="${idx}"`) : "";
        return `<li>${this._e(this.issueText(it))}${done ? `（${it.resolution === "edited" ? "直しました" : it.key === null ? "そのままにします" : "空のままにします"}）` : ""} ${btn}</li>`;
      })
      .join("");
    const emptyAll = r.action !== "replace" && un.length ? `<label class="import-check"><input type="checkbox" data-paste-emptyall="${r.rowId}" /><span>空のまま追加する</span></label>` : "";
    const rev = r.action !== "replace" && r.issues.some((it) => it.resolution === "emptyAll") ? `<label class="import-check"><input type="checkbox" data-paste-emptyall="${r.rowId}" checked /><span>空のまま追加する</span></label>` : "";
    return `<ul class="import-list paste-issues">${items}</ul>${emptyAll}${rev}`;
  },

  _selectHtml(s, r, c, st) {
    if (st === "registered") return this._p("追加しません（すでに同じ内容があります）", "backup-meta");
    if (st === "headerBad" || st === "blocked") return "";
    const radio = (value, label, sub, checked, disabled = false) => `<label class="import-radio"><input type="radio" name="p${r.rowId}" data-paste-sel="${r.rowId}" value="${value}"${checked ? " checked" : ""}${disabled ? " disabled" : ""} /><span><b>${label}</b>${sub ? `<br /><span class="cond-note">${sub}</span>` : ""}</span></label>`;
    if (st === "new") {
      const un = this._unresolved(r).length;
      return `<label class="import-check"><input type="checkbox" data-paste-sel="${r.rowId}" value="addNew"${r.action === "addNew" ? " checked" : ""}${un ? " disabled" : ""} /><span>追加する${un ? `<br /><span class="cond-note">読めなかった項目を直すか、「空のまま追加する」を選ぶと選べます</span>` : ""}</span></label>`;
    }
    let out = radio("skip", "追加しない", "初期値", r.action === "skip") + radio("addAnother", "別に追加", "今の記録は変わりません", r.action === "addAnother");
    if (c.allowed.includes("replace")) out += radio("replace", "今の記録と置き換える", "消える項目の確認と、バックアップが必要です", r.action === "replace");
    if (r.action === "replace") out += this._targetHtml(s, r, c);
    return `<div class="paste-opts">${out}</div>`;
  },

  _targetHtml(s, r, c) {
    const cand = c.sameDays || [];
    const regIds = r._registeredIds || new Set();
    const list = s._list || [];
    const one = (x) => {
      const e = list.find((y) => y.id === x.id) || {};
      const label = `肌スコア${this._fmtScore(e.total)}`;
      const memo = e.memo ? `${this._e(String(e.memo).slice(0, 20))}` : "";
      const regd = regIds.has(x.id);
      const usedElsewhere = !regd && this._usedByOther(s, r, x.id);
      const dis = regd || usedElsewhere;
      const why = regd ? "この記録は、貼り付けの別の行と同じ内容です" : usedElsewhere ? "別の行の置き換えの相手に選ばれています" : memo;
      const checked = r.target && r.target.id === x.id;
      return `<label class="import-radio"><input type="radio" name="t${r.rowId}" data-paste-target="${r.rowId}" value="${this._e(x.id)}"${checked ? " checked" : ""}${dis ? " disabled" : ""} /><span><b>${this._e(label)}</b>${why ? `<br /><span class="cond-note">${why}</span>` : ""}</span></label>`;
    };
    const pick = cand.length > 1 ? `<p class="import-step">どの記録を置き換えますか</p>${cand.map(one).join("")}` : "";
    const need = r.target ? "" : this._p("置き換える記録を選んでください", "backup-meta");
    const go = r.target ? `<div class="import-actions">${this._btn("replace-open", r.confirmed !== null ? "前と後を見直す" : "前と後を確認する", "btn-secondary", ` data-paste-row="${r.rowId}"`)}</div>${r.confirmed !== null ? this._p("確認しました", "import-ok") : ""}` : "";
    return `${pick}${need}${go}`;
  },
  _usedByOther(s, r, id) {
    return s.rows.some((o) => o !== r && o.action === "replace" && o.target && o.target.id === id);
  },

  // 押した時点の読み直しと比べる、表示中の内容の控え
  _shownSig(kind, s, state) {
    const now = this._now();
    try {
      if (kind === "skin") {
        const plan = { kind: PasteLogic.KINDS.pasteSkin, text: "", rows: s.rows.map((r) => this._planRowSkin(r)), columnCheck: this._colIsChecked(s) ? s.parsed.columnCheckRow : null, priorDates: s.priorDates };
        return PasteLogic.skinExpect(state, plan, now);
      }
      const plan = { kind: PasteLogic.KINDS.pastePlacenta, productName: this._productName(s), rows: s.rows.map((r) => this._planRowPlacenta(r)), priorDates: s.priorDates };
      return PasteLogic.placentaExpect(state, plan, now);
    } catch (_) {
      return null;
    }
  },

  // ---------- Q2 Placenta の確認（同じ日は2択。「置き換える」は無い） ----------

  _placentaBlockedText(final) {
    const map = { date: "日付が正しくありません（未来の日付は登録できません）。文章を直してください", ampoules: "本数は1〜99の整数で書いてください", time: "時刻が正しくありません", memo: "メモが長すぎるか、使えない文字があります", keyLength: "この内容は長すぎて登録できません" };
    return (final.problems || []).map((p) => map[p]).filter(Boolean);
  },
  _timeText(t) {
    return t ? t : "時刻なし";
  },
  _placentaRowHtml(s, r) {
    const c = r._cls;
    const st = c.status;
    const name = this._productName(s);
    const ampText = r.ampoules === null ? "" : `${r.ampoules}A`;
    const head = st === "unreadable" ? `<p><span class="paste-chip">読めない行（${r.info.line}行目）</span></p>` : `<p><span class="paste-chip">${this._e(this.STATUS_LABELS[st] || st)}</span></p>`;
    if (st === "unreadable") {
      return `<div class="import-pick paste-row paste-err">${head}<p class="paste-raw">${this._e(r.info.raw)}</p>${this._p(this._e(r.problem), "form-error")}${this._p("この行は登録しません。文章を直して、もう一度「内容を確認」を押してください。")}</div>`;
    }
    const big = `<p class="import-sum">${this._e(this._d(r.date))}　${r.time ? this._e(r.time) + "　" : ""}${this._e(ampText)}</p>`;
    const memo = r.memo ? this._line("メモ", this._e(r.memo)) : "";
    const time = this._line("時刻", this._e(this._timeText(r.time)));
    const notes = (r.info.notes || []).map((n) => this._p(this._e(n.kind === "memoTime" ? `メモの中の ${n.text} は、時刻として保存しません` : n.kind === "invisible" ? `見えない文字を${n.count}個除きました` : ""), "cond-note")).join("");
    let extra = "";
    if (st === "registered") extra = this._p(`今の記録：${this._e(name)}　${this._e(this._timeText(r.time))}`);
    else if (st === "blocked") extra = this._placentaBlockedText(c.final).map((t) => this._p(this._e(t), "form-error")).join("");
    else if (st === "edited") extra = this._p("登録したあとで直された記録があります。同じ内容を、もう一度入れるかどうかを選んでください。");
    else if (st === "inPaste") extra = this._p(c.priorDate ? "前の区切りに、同じ日があります" : "前の行に、同じ日があります");
    else if (st === "sameDay") {
      const tn = c.timeNotes || [];
      const det = (c.details || []).map((d) => this._p(`今の記録：${this._e(d.productName)}　${this._e(d.ampoules)}A　${this._e(this._timeText(d.time))}`)).join("");
      const sentence = tn
        .map((x) =>
          x.kind === "existingNoTime"
            ? "時刻のほかは同じ記録があります（今の記録：時刻なし）。同じ投与なら、追加しないでください"
            : x.kind === "rowNoTime"
            ? `時刻のほかは同じ記録があります（今の記録：${x.time}）。同じ投与なら、追加しないでください`
            : `同じ日に、時刻の違う記録があります（${x.time}）`
        )
        .map((t) => this._p(this._e(t), "form-error"))
        .join("");
      extra = det + sentence;
    }
    return `<div class="import-pick paste-row${st === "new" ? "" : " paste-warn"}" data-paste-rowbox="${r.rowId}">${head}${big}${time}${memo}${notes}${extra}${r.note ? this._p(this._e(r.note), "form-error") : ""}${this._selectHtml(s, r, c, st)}</div>`;
  },

  _placentaConfirmHtml(s, state) {
    const kind = "placenta";
    const counts = this._statusCounts(s);
    const name = this._productName(s);
    const sum = `<div class="import-block"><p class="import-sum">${s.rows.length}件：${this._e(this._countsText(counts))}</p>
      ${this._p(`薬剤名：${this._e(name)}`)}${this._p("まだ保存していません")}${this._chunkTitle(s) ? this._p(this._e(this._chunkTitle(s)), "backup-meta") : ""}
      ${s.notice ? this._p(this._e(s.notice), "form-error") : ""}</div>`;
    const rowsHtml = s.rows.map((r) => this._placentaRowHtml(s, r)).join("");
    const info = this._footerInfo(s);
    const foot = this.footerState({ ...info, needCol: false });
    const picked = s.rows.filter((r) => r.action === "addNew" || r.action === "addAnother");
    const amp = picked.reduce((n, r) => n + (Number.isInteger(r.ampoules) ? r.ampoules : 0), 0);
    const label = `${picked.length}件・${amp}Aを追加`;
    const adv = this._advanceHtml(s);
    const footer = adv
      ? adv
      : `<div class="import-actions">${this._btn("commit", this._e(foot.disabled ? (picked.length ? label : "追加する行がありません") : label), "btn-primary", foot.disabled || s.busy ? " disabled" : "")}${this._btn("edit-text", "文章を直す", "btn-secondary")}</div>${foot.disabled && picked.length > 0 ? this._p(this._e(foot.reason), "backup-meta") : ""}`;
    s.shown = this._shownSig(kind, s, state);
    return this._card(
      kind,
      "確認（まだ保存していません）",
      `${sum}${rowsHtml}${this._capacityNote(s)}${footer}
       ${this._info(s, "confirm-info", "くわしく", this._p("登録を押すまで、何も保存しません。") + this._p("同じ日の行は、初めは「追加しない」です。同じ投与を二重に入れないよう、確かめてください。") + this._p("今ある記録を直すときは、カードの「直す」を使ってください。ここでは変わりません。") + this._p("時刻は、日付のすぐあとに書いたものだけを保存します。無ければ空欄のままです。"))}`
    );
  },

  // ---------- P3 置き換えの確認 ----------

  _replaceHtml(kind, s, state) {
    this._normalize(kind, s, state);
    const r = this._rowOf(s, s.replaceRow);
    if (!r || r.action !== "replace" || !r.target) {
      s.stage = "confirm";
      return this._confirmHtml(kind, s, state);
    }
    const c = r._cls;
    const entry = (s._list || []).find((e) => PasteLogic._matchesTarget(e, r.target));
    if (!entry) {
      s.stage = "confirm";
      return this._confirmHtml(kind, s, state);
    }
    const final = c.final;
    const cleared = final.ok ? PasteLogic.clearedKeys(entry, final) : [];
    const un = this._unresolved(r);
    const after = (k) => (final.values && final.values[k] !== undefined ? final.values[k] : null);
    const show = (v) => (v === null || v === undefined || v === "" ? "—" : String(v));
    const goneMark = (v) => (v === null || v === undefined || v === "" ? '<b class="form-error">空</b>' : this._e(v));
    const memoAfter = final.memo === undefined ? r.memo : final.memo;
    const main = [
      ["肌スコア", entry.total, after("total")],
      ["肌年齢", entry.skinAge, after("skinAge")],
    ];
    const tr = (name, b, a) => `<tr><td>${this._e(name)}</td><td>${this._e(show(b))}</td><td>${goneMark(a)}</td></tr>`;
    const table = `<table class="paste-table"><tr><th></th><th>今の記録</th><th>置き換え後</th></tr>${main.map((m) => tr(m[0], m[1], m[2])).join("")}<tr><td>測定元</td><td>${this._e(SkinSources.label(state, SkinSources.idOf(entry)))}</td><td>${this._e(SkinSources.label(state, s.source))}</td></tr><tr><td>メモ</td><td>${this._e(entry.memo ? entry.memo : "—")}</td><td>${memoAfter ? this._e(memoAfter) : '<b class="form-error">なし</b>'}</td></tr></table>`;
    const nine = `<table class="paste-table"><tr><th>項目</th><th>前</th><th>後</th></tr>${this.NINE.map((k) => tr(this._label(k), entry[k], after(k))).join("")}</table>`;
    const goneList = cleared.length
      ? `<div class="paste-gone" role="alert"><b>消える項目</b><ul>${cleared.map((k) => (k === "memo" ? `<li>メモ（今の内容：${this._e(entry.memo)}）</li>` : `<li>${this._e(this._label(k))}（今の値：${this._e(entry[k])}）</li>`)).join("")}</ul></div>`
      : final.ok
      ? this._p("消える項目はありません。")
      : "";
    const unresolved = un.length
      ? `<div class="import-block paste-err">${un.map((it, idx) => `<p class="form-error">${this._e(this.issueText(it))}。直すか、空にするかを選んでください。</p>${this._btn("issue-empty", it.key === null ? "そのままでよい" : `${this._e(it.key ? this._label(it.key) : "")}を空にする`, "btn-secondary", ` data-paste-row="${r.rowId}" data-paste-issue="${r.issues.indexOf(it)}"`)}`).join("")}</div>`
      : "";
    const ov = entry.override && (entry.override.cycleDay || entry.override.phase) ? this._p("手で直した周期Day・フェーズは、そのまま残ります。") : "";
    const ready = final.ok && !un.length;
    const dis = ready ? "" : " disabled";
    const names = cleared.map((k) => this._label(k)).join("・");
    const checks = `${cleared.length ? `<label class="import-check"><input type="checkbox" data-paste-ack="clear"${r.ackClear ? " checked" : ""}${dis} /><span>${this._e(names)}が消えることを確認した</span></label>` : ""}
      <label class="import-check"><input type="checkbox" data-paste-ack="replace"${r.ackReplace ? " checked" : ""}${dis} /><span>置き換えることを確認した</span></label>`;
    const done = r.confirmed !== null;
    return this._card(
      kind,
      `<span>今の記録を置き換えますか<br /><small>${this._e(this._d(entry.date))}</small></span>`,
      `<div class="paste-warn import-block">${table}${goneList}${ov}${unresolved}${this._info(s, "nine", "9項目の前と後", nine)}${checks}</div>
       ${this._p("置き換えは、登録の取り消しでは元に戻りません。")}
       <div class="import-actions">${this._btn("replace-done", done ? "確認してもどる" : "確認してもどる", "btn-primary", done ? "" : " disabled")}${this._btn("replace-cancel", "やめる（追加しない）", "btn-text")}</div>
       ${done ? "" : this._p("チェックを入れると進めます", "backup-meta")}`
    );
  },

  // ---------- S33 置き換えの前のバックアップ ----------

  _backupHtml(kind, s, state) {
    this._normalize(kind, s, state);
    const adds = s.rows.filter((r) => r.action === "addNew" || r.action === "addAnother").length;
    const repl = s.rows.filter((r) => r.action === "replace").length;
    if (!repl) {
      s.stage = "confirm";
      return this._confirmHtml(kind, s, state);
    }
    const b = s.backup;
    const raw = this._raw();
    const ok = b.status === "same" && b.raw !== null && ImportLogic.sameContent(raw, b.raw);
    const msg = ok
      ? this._p("✓ 今の内容と同じです", "import-ok")
      : b.status === "diff"
      ? this._p("今の内容と違うファイルです。いま書き出したファイルを選んでください", "form-error")
      : b.status === "invalid"
      ? this._p(this._e(b.message), "form-error")
      : b.status === "same"
      ? this._p("照合のあとで記録が変わりました。もう一度、1から行ってください", "form-error")
      : "";
    s.shown = this._shownSig(kind, s, state);
    return this._card(
      kind,
      "置き換えの前のバックアップ（必須）",
      `<p>置き換える記録が${repl}件あります。前の値を失わないよう、今の内容を書き出します。</p>
       ${s.notice ? this._p(this._e(s.notice), "form-error") : ""}
       <p class="import-step">1. バックアップを書き出す</p>
       <div class="import-actions">${this._btn("backup-export", "バックアップを書き出す", "btn-secondary")}</div>
       ${b.exported ? this._p(this._e(b.exported), "backup-meta") : ""}
       <p class="import-step">2. 書き出したファイルを選ぶ</p>
       <label class="btn-secondary import-pick-file">${b.status && b.name ? "選び直す" : "ファイルを選ぶ"}<input type="file" class="import-file" data-paste-file="backup" accept=".json,application/json,text/plain" /></label>
       <p class="backup-meta import-picked">${b.status && b.name ? `選んだファイル：${this._e(b.name)}` : "まだ選んでいません"}</p>
       ${msg}
       <div class="import-actions">${this._btn("commit", this._e(this.commitLabel(adds, repl)), "btn-primary", ok && !s.busy && !this._readOnly() ? "" : " disabled")}${this._btn("drop-replace", "置き換えをやめて、追加だけにする", "btn-secondary")}${this._btn("back-confirm", "もどる", "btn-text")}</div>
       ${ok ? "" : this._p("照合が合うと押せます", "backup-meta")}
       ${this._info(s, "backup-info", "なぜ選び直すのですか", this._p("ブラウザは、ファイルの保存が終わったかを確認できません。選び直して、今の内容と同じかを確かめます。") + this._p("登録するときにも、もう一度確かめます。") + this._p("復元すると、そのあとに付けた記録も、書き出した時点に戻ります。"))}`,
      "paste-warn"
    );
  },

  async _exportBackup(kind) {
    const s = this._st(kind);
    if (s.busy) return;
    s.busy = true;
    try {
      const r = await Backup.exportFile(this._state());
      s.backup.exported = r.cancelled ? "書き出しをキャンセルしました。" : "書き出しました。保存先にファイルがあることを確かめてから、2.で選んでください。";
    } catch (_) {
      s.backup.exported = "書き出せませんでした。";
    }
    s.busy = false;
    this._rerender(kind);
  },
  async _onBackupFile(kind, input) {
    const file = input.files && input.files[0];
    input.value = "";
    if (!file) return;
    const s = this._st(kind);
    s.backup.name = file.name || ""; // 読み取りのあと input は空に戻すので、選んだ名前は自分で出す
    if (file.size > Backup.MAX_BYTES) {
      s.backup.status = "invalid";
      s.backup.message = "ファイルが大きすぎます（上限5MB）。バックアップではない可能性があります。";
      return this._rerender(kind);
    }
    let text;
    try {
      text = await file.text();
    } catch (_) {
      s.backup.status = "invalid";
      s.backup.message = "ファイルを読み込めませんでした。";
      return this._rerender(kind);
    }
    this._checkBackup(kind, text);
  },
  _checkBackup(kind, text) {
    const s = this._st(kind);
    const raw = this._raw();
    const r = ImportLogic.checkBackupFile(text, raw);
    if (!r.ok) {
      s.backup.status = "invalid";
      s.backup.message = `${r.message}${r.details && r.details.length ? "（" + r.details.slice(0, 2).join(" ／ ") + "）" : ""}`;
      s.backup.text = null;
      s.backup.raw = null;
    } else if (r.same) {
      s.backup.status = "same";
      s.backup.message = "";
      s.backup.text = text; // 登録が済むか、画面を閉じたら捨てる
      s.backup.raw = raw; // 基準の1つ目は、選び直したファイルが今の内容と一致したときだけ置き換える
    } else {
      s.backup.status = "diff";
      s.backup.message = "";
      s.backup.text = null;
      s.backup.raw = null;
    }
    this._rerender(kind);
  },

  // ---------- 登録 ----------

  _commit(kind) {
    const s = this._st(kind);
    if (s.busy || s.stage === "running") return;
    if (this._readOnly()) {
      // 別のタブの保存などで、このタブが読み取り専用になっている（§5-5：F1 READ_ONLY）。何も起きないまま押せるボタンにしない。登録はしない
      s.closeConfirm = false;
      s.fail = { kind: "paste", code: "READ_ONLY", exported: false, f2: false, staleTab: typeof Storage !== "undefined" && Storage.readOnlyReason === "staleTab" };
      s.stage = "fail";
      return this._rerender(kind);
    }
    const state = this._state();
    // 押した時点で、すべての欄を読み直し、区分をやり直す（M4）
    const diffs = this._readAll(kind);
    const v = this._normalize(kind, s, state);
    if (v.mismatch) {
      s.fail = { kind: "paste", code: "STATE_MISMATCH", exported: false, f2: true };
      s.stage = "fail";
      return this._rerender(kind);
    }
    if (diffs.length) {
      s.notice = `内容が変わりました。確かめてから、もう一度押してください（${diffs.map((d) => `${d.rowId + 1}件目：${d.keys.map((k) => this._label(k)).join("・")}`).join("、")}）`;
      for (const d of diffs) {
        const r = this._rowOf(s, d.rowId);
        for (const k of d.keys) if (r && !r.pend.includes(k)) r.pend.push(k);
      }
      s.shown = null;
      return this._rerender(kind);
    }
    // 前回の押下で見つけた違いは、もう一度押したときだけ editedKeys に入れる
    let pended = false;
    if (kind === "skin") for (const r of s.rows) for (const k of r.pend) if (!r.edited.includes(k) && this._changedFromOrig(r, k)) (r.edited.push(k), (pended = true));
    for (const r of s.rows) r.pend = [];
    if (pended) s.shown = this._shownSig(kind, s, state); // 値は前の押下で画面に出して見せたとおり。直した印だけが増える
    // 押せない状態のまま呼ばれても進めない（ボタンの disabled だけに頼らない）
    const foot = this.footerState(this._footerInfo(s));
    if (foot.disabled) {
      s.shown = null;
      return this._rerender(kind);
    }
    const sig = this._shownSig(kind, s, state);
    if (s.shown !== null && sig !== s.shown) {
      s.notice = "内容が変わりました。確かめてから、もう一度押してください";
      s.shown = null;
      return this._rerender(kind);
    }
    // 件数の合計が合うことを、登録の前に確かめる（§5-6）
    const done = s.tallies.reduce((n, t) => n + t.rows, 0);
    const total = s.sp.whole.rows;
    const pre = PasteLogic.combineTallies(total, s.tallies, total - done);
    if (!pre.balanced) {
      s.notice = "件数が合わないため、登録を止めました。文章を貼り直してください。";
      return this._rerender(kind);
    }
    const now = this._now();
    const raw = s.baseRaw;
    const repl = kind === "skin" ? s.rows.filter((r) => r.action === "replace").length : 0;
    let made;
    let baselines;
    if (repl) {
      if (!(s.backup.status === "same" && s.backup.raw !== null && ImportLogic.sameContent(this._raw(), s.backup.raw) && typeof s.backup.text === "string")) {
        s.notice = "置き換えの前に、直前のバックアップの照合が必要です。";
        s.stage = "backup";
        return this._rerender(kind);
      }
      baselines = [s.backup.raw, raw];
    } else baselines = [raw];
    const chunk = s.sp.chunks[s.i];
    if (kind === "skin") {
      made = PasteLogic.makeSkinPlan(
        state,
        { text: chunk.text, rows: s.rows.map((r) => this._planRowSkin(r)), columnCheck: this._colIsChecked(s) ? s.parsed.columnCheckRow : null, priorDates: s.priorDates, ...(repl ? { backupText: s.backup.text } : {}) },
        now,
        baselines
      );
    } else {
      made = PasteLogic.makePlacentaPlan(state, { productName: this._productName(s), text: chunk.text, rows: s.rows.map((r) => this._planRowPlacenta(r)), priorDates: s.priorDates }, now, baselines);
    }
    if (!made.ok) return this._after(kind, { ok: false, code: made.code || "PLAN_INVALID", message: made.message });
    s.busy = true;
    s.stage = "running";
    s.chunkHadReplace = repl > 0;
    const before = kind === "placenta" ? { ...this._placentaTotals(state) } : null;
    let res;
    try {
      res = ImportLogic.commit(state, made.plan);
    } catch (_) {
      res = { ok: false, code: "VERIFY_FAILED" };
    }
    s.busy = false;
    this._after(kind, res, { plan: made.plan, before });
  },
  _placentaTotals(state) {
    const list = RecordLogic.list(state, "placentaEntries");
    return { count: list.length, sum: PasteLogic._placentaSum(list) };
  },

  // 結果の振り分け（§5-5）
  _after(kind, res, ctx) {
    const s = this._st(kind);
    s.stage = s.stage === "running" ? "confirm" : s.stage;
    if (typeof BackupUI !== "undefined" && typeof Storage !== "undefined" && Storage.readOnly && BackupUI.showReadOnlyBannerIfNeeded) BackupUI.showReadOnlyBannerIfNeeded();
    if (res.ok) {
      const chunk = s.sp.chunks[s.i];
      this._addTally(s, res.tally);
      s.priorDates = PasteLogic.carryPriorDates(s.priorDates, ctx && ctx.plan ? ctx.plan.rows : []);
      if (kind === "skin" && Array.isArray(res.replacedRows)) for (const x of res.replacedRows) s.prevValues.push({ ...x, stamp: res.createdAt });
      s.result = { mode: "commit", kind, res, chunkRows: chunk.rows, timed: kind === "placenta" && ctx && ctx.plan ? ctx.plan.rows.filter((r) => r.action !== "skip" && r.time).length : 0 };
      s.backup = { status: null, text: null, raw: null, exported: "", message: "" }; // 照合したファイルは、登録が済んだら捨てる
      s.stage = "result";
      s.closeConfirm = false;
      if (!(s.sp.needsSplit && s.tallies.length < s.sp.chunks.length)) s.text = "";
      return this._rerender(kind);
    }
    if (res.code === "UNKNOWN_STATE") {
      s.stage = "f3";
      const note = this._f3Note(s, false);
      if (typeof ImportUI !== "undefined") ImportUI.openF3(kind === "skin" ? "pasteSkin" : "pastePlacenta", res.prevRaw, { withBackup: !!s.chunkHadReplace, note, copy: () => this._copyText(kind) });
      return this._rerender(kind);
    }
    s.closeConfirm = false;
    s.fail = { kind: "paste", code: res.code, against: res.against, quota: res.quota, reason: res.reason, message: res.message, exported: false, f2: res.code === "STATE_MISMATCH" || res.code === "STALE_TAB", staleTab: typeof Storage !== "undefined" && Storage.readOnlyReason === "staleTab" };
    s.stage = "fail";
    this._rerender(kind);
  },

  // F3 の件数の言い切り：今回の件数が登録できたか確かめられない。前の区切りも、書き出してから確かめる
  _f3Note(s, undo) {
    if (undo || !s.sp) return "";
    const cur = s.sp.chunks[s.i].rows;
    const prior = s.tallies.reduce((n, t) => n + t.registered.added + t.registered.replaced, 0);
    return `今回の${cur}件が登録できたかは、確かめられません。${s.tallies.length ? `その前の${prior}件も、書き出したあとで確かめてください。` : ""}`;
  },

  // ---------- 失敗 F1・F2 ----------

  // 失敗の画面の中身（純粋に決める）。ctx: { undo, mid（上限で分けた途中）, rows（今回の件数）, prior（登録した件数） }
  failInfo(f, ctx = {}) {
    const undo = !!ctx.undo;
    if (f.code === "STATE_MISMATCH" || f.code === "STALE_TAB") {
      return {
        f2: true,
        head: "保存済みの内容と、画面の内容が違います",
        reason: f.code === "STALE_TAB" ? "ほかのタブが保存しました。" : "",
        buttons: [],
        line: ctx.mid && ctx.hasPrior ? `はじめの${ctx.chunkTotal}件のうち${ctx.prior}件を登録しましたが、別のタブの変更で変わっているかもしれません。再読み込みしてから、登録の履歴を確かめてください。` : "",
      };
    }
    const head = undo ? "取り消しませんでした" : ctx.mid ? `今回の${ctx.rows}件は、登録しませんでした` : "登録しませんでした";
    const again = undo ? "undo-rebuild" : "rebuild";
    const back = undo ? "undo-rebuild" : "back-confirm";
    const backupReq = f.reason === "BACKUP_REQUIRED";
    const table = {
      STALE_PREVIEW: f.against === "backup" ? ["バックアップのあとで記録が変わりました。もう一度書き出してください", [["バックアップへ", "to-backup"]]] : [undo ? "確認したあとで、記録が変わりました" : "確認したあとで、内容が変わりました", [["もう一度確認する", again]]],
      SYNC_BUSY: ["同期の送信中です。少し待ってから、もう一度押してください", [["もどる", back]]],
      PLAN_INVALID: undo ? ["取り消す内容を確かめられませんでした", [["もう一度確認する", again]]] : backupReq ? ["バックアップを確かめられませんでした。もう一度、書き出して選び直してください", [["バックアップへ", "to-backup"]]] : ["登録する内容に問題があります。確認を作り直します", [["もう一度確認する", again]]],
      VERIFY_FAILED: ["内容の照合が合いませんでした。くり返すときは、操作をやめて知らせてください", [["記録にもどる", "close"]]],
      NOT_WRITTEN: f.quota ? ["保存容量が足りません", [["保存容量を見る", "storage"], [undo ? "取り消しの確認にもどる" : "確認画面にもどる", back]]] : ["保存できませんでした", [["もう一度確認する", again]]],
      ROLLED_BACK: ["保存を確かめられなかったため、前の内容に戻しました", [["もう一度確認する", again]]],
      READ_ONLY: [ctx.mid && f.staleTab ? "別のタブで記録が変わったため、この画面では保存できません" : "いまは変更を保存できません（理由は画面上部の案内を確認してください）", [["記録にもどる", "close"]]],
    };
    const row = table[f.code] || ["保存できませんでした", [["記録にもどる", "close"]]];
    // READ_ONLY（別のタブ）では、前半を「登録済みのまま」と言い切らない
    const prevLine = ctx.mid && ctx.hasPrior ? (f.code === "READ_ONLY" && f.staleTab ? `はじめの${ctx.chunkTotal}件のうち${ctx.prior}件を登録しましたが、別のタブの変更で変わっているかもしれません。` : `前に登録した${ctx.prior}件は、そのまま残っています。`) : "";
    return { f2: false, head, reason: row[0], buttons: row[1].map(([label, act]) => ({ label, act })), line: prevLine };
  },

  _failCtx(s) {
    const mid = !!(s.sp && s.sp.needsSplit);
    const prior = s.tallies.reduce((n, t) => n + t.registered.added + t.registered.replaced, 0);
    const chunkTotal = s.sp ? s.sp.chunks.slice(0, s.tallies.length).reduce((n, c) => n + c.rows, 0) : 0;
    return { undo: s.fail && s.fail.undo, mid, hasPrior: s.tallies.length > 0, rows: s.sp ? s.sp.chunks[Math.min(s.tallies.length, s.sp.chunks.length - 1)].rows : 0, prior, chunkTotal };
  },

  _failHtml(kind, s) {
    const f = s.fail;
    const ctx = this._failCtx(s);
    if (f.undo) ctx.mid = false;
    const info = this.failInfo(f, ctx);
    const total = s.sp ? s.sp.whole.rows : 0;
    const done = s.tallies.reduce((n, t) => n + t.rows, 0);
    const counts = !f.undo && s.sp ? PasteLogic.combineTallies(total, s.tallies, total - done) : null;
    const copyBtn = !f.undo && s.sp ? this._btn("copy-rest", s.sp.needsSplit ? "残りの文章をコピー" : "貼り付けた文章をコピー", "btn-secondary") : "";
    const copyOut = this._copyOut(s);
    // 分けた途中で「記録にもどる」を押したとき：残りの文章を消す前に、結果の画面と同じ確認を出す（必須3）
    const rest = s.sp ? s.sp.chunks.slice(s.tallies.length).reduce((n, c) => n + c.rows, 0) : 0;
    const closeConfirm = s.closeConfirm && !f.undo && this._hasRemaining(s) ? this._closeConfirmHtml(kind, s, rest) : "";
    if (info.f2) {
      return this._card(
        kind,
        this._e(info.head),
        `${info.reason ? this._p(this._e(info.reason), "backup-note") : ""}
         ${info.line ? this._p(this._e(info.line), "backup-note") : ""}
         ${counts ? this.statsHtml(counts) : ""}
         ${this._p("上書きを防ぐため、この画面では変更を保存しません。先に画面の内容を書き出してから、再読み込みしてください。", "backup-note")}
         <div class="import-actions">${this._btn("f2-export", "画面の内容を書き出す", "btn-primary")}${copyBtn}${this._btn("reload", "再読み込み", "btn-secondary", f.exported ? "" : " disabled")}</div>
         ${copyOut}${f.exported ? this._p("書き出しました。保存先にファイルがあることを確かめてから、再読み込みしてください。", "import-ok") : ""}`,
        "paste-err"
      );
    }
    return this._card(
      kind,
      this._e(info.head),
      `${ctx.mid && ctx.hasPrior && !f.undo ? "" : this._p("記録は変わっていません", "import-sum")}
       ${this._p(this._e(info.reason), "backup-note")}
       ${f.message && f.code === "PLAN_INVALID" && !f.undo ? this._p(this._e(f.message), "cond-note") : ""}
       ${info.line ? this._p(this._e(info.line), "cond-note") : ""}
       ${f.code === "NOT_WRITTEN" && f.quota && !f.undo ? this._p(`貼り付けた文章と、画面で直した値は残っています（再読み込みすると消えます）。${s.rows.some((r) => r.action === "replace") ? "置き換えの確認は、もう一度必要です。" : ""}`, "cond-note") : ""}
       ${counts ? this.statsHtml(counts) : ""}
       <div class="import-actions">${info.buttons.map((b) => this._btn(b.act, this._e(b.label), "btn-secondary")).join("")}${copyBtn}</div>${copyOut}${closeConfirm}
       ${counts && s.sp.needsSplit ? this._info(s, "resume", "あとで続けるとき", this._p("残りの文章をコピーしておき、あとで貼ってください。見出しの行も一緒に入ります。画面で直した値は入りません。") + this._p("前半で「追加しない」にした日と同じ日があれば、新規に見えることがあります。") + this._p("全文を貼っても、登録した行は「登録済み」になります。確認画面で日付と値の両方を直した行だけは、新規に見えるので注意してください。")) : ""}`,
      "paste-err"
    );
  },

  async _exportF2(kind) {
    const s = this._st(kind);
    if (s.busy || !s.fail) return;
    s.busy = true;
    try {
      const r = await Backup.exportFile(this._state());
      if (r.ok && !r.cancelled) s.fail.exported = true;
    } catch (_) {
      // 書き出せなければ、再読み込みは押せないまま
    }
    s.busy = false;
    this._rerender(kind);
  },

  // ---------- 残りの文章のコピー（§5-6。閉じるとき・結果・F1〜F3 すべて同じ関数） ----------

  _remainingText(kind) {
    const s = this._st(kind);
    if (!s.sp || s.tallies.length >= s.sp.chunks.length) return "";
    return PasteLogic.remaining(s.sp, s.tallies.length).text;
  },
  _copyText(kind) {
    const text = this._remainingText(kind);
    return new Promise((resolve) => {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(
            () => resolve({ ok: true, text }),
            () => resolve({ ok: false, text })
          );
          return;
        }
      } catch (_) {
        // 下へ
      }
      resolve({ ok: false, text });
    });
  },
  async _copyRest(kind) {
    const s = this._st(kind);
    const r = await this._copyText(kind);
    s.copy = r.ok ? { msg: "コピーしました。", text: null } : { msg: "コピーできませんでした。下の欄をすべて選択してコピーしてください。", text: r.text };
    this._rerender(kind);
  },
  _copyOut(s) {
    return `${s.copy.msg ? this._p(this._e(s.copy.msg), "backup-meta") : ""}${s.copy.text !== null ? `<textarea class="backup-textarea" readonly>${this._e(s.copy.text)}</textarea>` : ""}`;
  },

  // ---------- 結果（P4・Q3） ----------

  _resultHtml(kind, s) {
    const r = s.result;
    const total = s.sp ? s.sp.whole.rows : 0;
    const done = s.tallies.reduce((n, t) => n + t.rows, 0);
    const pending = total - done;
    const counts = PasteLogic.combineTallies(total, s.tallies, pending);
    const last = pending === 0;
    const split = s.sp && s.sp.needsSplit;
    const rest = s.sp ? s.sp.chunks.slice(s.tallies.length).reduce((n, c) => n + c.rows, 0) : 0;
    const by = counts.notAdded.total ? this._info(s, "notadded", `追加しなかった${counts.notAdded.total}件`, this._p(this._e(this._byReasonText(counts.notAdded.byReason)))) : "";
    const lines = [];
    if (r.mode === "commit") {
      const x = r.res;
      if (kind === "skin") {
        lines.push(this._line("肌の記録", `${x.counts.skinBefore} → ${x.counts.skinAfter}件`));
        lines.push(this._line("うち追加", `${x.added}件`));
        if (x.replaced) lines.push(this._line("うち置き換え", `${x.replaced}件`));
      } else {
        lines.push(this._line("記録", `${x.counts.before} → ${x.counts.after}件`));
        lines.push(this._line("合計", `${x.ampoules.before} → ${x.ampoules.after}A`));
        if (r.timed) lines.push(this._line("うち時刻あり", `${r.timed}件`));
      }
      lines.push(this._line("照合", '<span class="import-ok">確認画面の内容と一致</span>'));
    } else lines.push(this._p("追加しないで先へ進みました。保存は行っていません。"));
    const prev = s.prevValues.length
      ? `<div class="import-block"><p class="import-step">置き換えた${s.prevValues.length}件の、前の値</p>${this._p("この画面を閉じると、アプリからは見られなくなります。")}
          ${s.prevValues.map((p) => `<p class="paste-raw">${this._e(this._d(p.date))}　${this._e(this._prevText(p))}</p>`).join("")}
          <div class="import-actions">${this._btn("copy-prev", "前の値をコピー", "btn-secondary")}</div>${s.copy.msg && s.copy.of === "prev" ? this._p(this._e(s.copy.msg), "backup-meta") : ""}</div>`
      : "";
    const splitNote = split ? this._info(s, "split-undo", "取り消すとき", this._p(`${s.sp.chunks.length}回に分けて登録します。取り消すときも、それぞれ行います。`)) : "";
    const closeConfirm = s.closeConfirm ? this._closeConfirmHtml(kind, s, rest) : "";
    const title = last ? (r.mode === "advance" || counts.registered.added + counts.registered.replaced === 0 ? "追加しないで終えました" : "登録しました") : `${done}件まで進みました`;
    return this._card(
      kind,
      this._e(title),
      `${split ? `<p class="import-sum">全部で${total}件</p>` : ""}${this.statsHtml(counts)}${lines.join("")}${s.autoOff.length ? this._p(`確認が必要だった${s.autoOff.length}件は、保存していません（${this._e(s.autoOff.map((d) => this._d(d)).join("、"))}）。`, "form-error") : ""}${by}${splitNote}${prev}${closeConfirm}
       <div class="import-actions">${last ? this._btn("close", "閉じる", "btn-primary") : `${this._btn("next-chunk", `残り${rest}件を続ける`, "btn-primary")}${this._btn("close", "ここで終わる", "btn-secondary")}`}</div>`,
      "paste-ok"
    );
  },
  _prevText(p) {
    const parts = [`肌スコア${this._fmtScore(p.before.total)}`, `肌年齢${this._fmtScore(p.before.skinAge)}`];
    for (const k of this.NINE) if (p.before[k] !== null && p.before[k] !== undefined) parts.push(`${this._label(k)}${p.before[k]}`);
    if (p.before.memo) parts.push(`メモ：${p.before.memo}`);
    return parts.join("　");
  },
  _closeConfirmHtml(kind, s, rest) {
    return `<div class="import-confirm" role="alert"><p class="import-step">残り${rest}件は、まだ登録していません</p>${this._p("閉じると、残りの文章は消えます。登録した分は残ります。")}
      <div class="import-actions">${this._btn("copy-rest", "残りの文章をコピー", "btn-secondary")}${this._btn("close-cancel", "もどって続ける", "btn-primary")}${this._btn("close-anyway", "このまま閉じる", "btn-text")}</div>${this._copyOut(s)}</div>`;
  },

  _next(kind) {
    const s = this._st(kind);
    if (!s.sp || s.tallies.length >= s.sp.chunks.length) return;
    s.i = s.tallies.length;
    s.result = null;
    this._enterChunk(kind);
  },

  // ---------- 取り消し ----------

  openUndo(kind, createdAt) {
    const s = this._st(kind);
    const state = this._state();
    const ukind = this.KINDS[kind].undo;
    const made = PasteLogic.makeUndoPlan(state, ukind, createdAt, [this._raw()]);
    if (!made.ok) return;
    const spec = PasteLogic._spec(ukind);
    const b = PasteLogic._batch(state, spec, createdAt);
    s.undo = { createdAt, preview: made.preview, plan: made.plan, ampRemove: PasteLogic._placentaSum(b.remove), ampKeep: PasteLogic._placentaSum(b.keep), exported: "", sumBefore: this._placentaTotals(state) };
    s.fail = null;
    s.stage = "undoConfirm";
    // 履歴が貼り付け画面の外にあるとき（Placenta の記録の欄）は、確認の間だけ画面を開き、終わったら元の欄にもどる
    if (!s.active) {
      s.active = true;
      s.fromRecords = true;
    }
    this._rerender(kind);
  },
  // 履歴の欄から開いた取り消しの確認・結果・失敗を閉じる。貼り付けた文章など、ほかの状態は変えない
  _leaveUndo(kind) {
    const s = this._st(kind);
    s.undo = null;
    s.undoResult = null;
    s.fail = null;
    s.stage = "input";
    s.active = false;
    s.fromRecords = false;
    const host = this._hosts[kind];
    if (host && typeof host.close === "function") return host.close();
    this._renderNow(kind);
  },

  _undoConfirmHtml(kind, s, state) {
    const u = s.undo;
    const pv = u.preview;
    const ro = this._readOnly();
    const dated = (list) => `<ul class="import-list">${list.map((k) => `<li>${this._e(this._d(k.date))}${kind === "placenta" ? "（時刻を直した記録）" : ""}</li>`).join("")}</ul>`;
    const removeText = kind === "skin" ? `${pv.remove}件` : `${pv.remove}件・${u.ampRemove}A`;
    const keepText = kind === "skin" ? `${pv.keep}件` : `${pv.keep}件・${u.ampKeep}A`;
    const body = `${this._line("登録した日時", this._e(this._stamp(u.createdAt)))}${kind === "placenta" ? this._line("種類", "文章でまとめて入力") : ""}${this._line("消える記録", this._e(removeText))}
      ${pv.keep ? this._line("直したので残す記録", this._e(keepText)) + this._info(s, "undo-kept", "残す記録", dated(pv.kept)) : ""}
      ${kind === "skin" ? this._info(s, "undo-no", "戻らないもの", this._p("置き換えた記録は、取り消しても戻りません。") + this._p("バックアップから復元すると戻りますが、そのあとに付けた記録も、書き出した時点に戻ります。") + this._p("1件だけなら、前の値を見て「直す」で戻せます。")) : ""}
      ${kind === "skin" ? this._p("必要なら、先にバックアップを書き出せます。", "backup-meta") + (u.exported ? this._p(this._e(u.exported), "backup-meta") : "") : ""}
      <div class="import-actions">${kind === "skin" ? this._btn("undo-export", "先にバックアップを書き出す（任意）", "btn-secondary") : ""}${this._btn("undo-commit", "取り消す", "btn-primary", ro || s.busy ? " disabled" : "")}${this._btn("undo-cancel", "やめる", "btn-text")}</div>`;
    return this._card(kind, "登録を取り消しますか", body, "paste-warn");
  },
  async _exportUndoBackup(kind) {
    const s = this._st(kind);
    if (s.busy || !s.undo) return;
    s.busy = true;
    try {
      const r = await Backup.exportFile(this._state());
      s.undo.exported = r.cancelled ? "書き出しをキャンセルしました。" : "書き出しました。保存先にファイルがあることを確かめてください。";
    } catch (_) {
      s.undo.exported = "書き出せませんでした。";
    }
    s.busy = false;
    this._rerender(kind);
  },
  _undoCommit(kind) {
    const s = this._st(kind);
    if (s.busy || !s.undo) return;
    if (this._readOnly()) {
      s.fail = { kind: "undo", undo: true, code: "READ_ONLY", exported: false, f2: false, staleTab: typeof Storage !== "undefined" && Storage.readOnlyReason === "staleTab" };
      s.stage = "fail";
      return this._rerender(kind);
    }
    const state = this._state();
    const sum0 = this._placentaTotals(state);
    s.busy = true;
    let res;
    try {
      res = ImportLogic.commit(state, { ...s.undo.plan });
    } catch (_) {
      res = { ok: false, code: "VERIFY_FAILED" };
    }
    s.busy = false;
    if (typeof BackupUI !== "undefined" && typeof Storage !== "undefined" && Storage.readOnly && BackupUI.showReadOnlyBannerIfNeeded) BackupUI.showReadOnlyBannerIfNeeded();
    if (res.ok) {
      const sum1 = this._placentaTotals(state);
      s.undoResult = { res, sum0, sum1 };
      s.stage = "undoResult";
      return this._rerender(kind);
    }
    if (res.code === "UNKNOWN_STATE") {
      s.stage = "f3";
      if (typeof ImportUI !== "undefined") ImportUI.openF3(this.KINDS[kind].undo, res.prevRaw, {});
      return this._rerender(kind);
    }
    s.fail = { kind: "undo", undo: true, code: res.code, against: res.against, quota: res.quota, exported: false, f2: res.code === "STATE_MISMATCH" || res.code === "STALE_TAB" };
    s.stage = "fail";
    this._rerender(kind);
  },
  _undoResultHtml(kind, s) {
    const r = s.undoResult;
    const x = r.res;
    const lines = kind === "skin" ? this._line("消えた記録", `${x.removed}件`) + this._line("残した記録", `${x.kept.length}件`) : this._line("記録", `${x.counts.before} → ${x.counts.after}件`) + this._line("合計", `${r.sum0.sum} → ${r.sum1.sum}A`) + (x.kept.length ? this._line("残した記録", `${x.kept.length}件`) : "");
    return this._card(kind, "取り消しました", `${lines}${kind === "skin" ? this._p("置き換えた記録は、取り消しても戻りません。") : ""}<div class="import-actions">${this._btn("close", "閉じる", "btn-primary")}</div>`, "paste-ok");
  },

  // ---------- 操作 ----------

  _act(kind, act, el) {
    const s = this._st(kind);
    const rowId = el && el.dataset ? el.dataset.pasteRow : undefined;
    switch (act) {
      case "check":
        return this._check(kind);
      case "clear-text":
        s.text = "";
        s.msg = "";
        return this._rerender(kind);
      case "close":
        return this._requestClose(kind);
      case "close-anyway":
        return this._close(kind);
      case "close-cancel":
        s.closeConfirm = false;
        return this._rerender(kind);
      case "reset":
        this._ss[kind] = null;
        return this._rerender(kind);
      case "edit-text":
        return this._editText(kind);
      case "start-chunks":
        s.i = 0;
        return this._enterChunk(kind);
      case "commit":
        return this._commit(kind);
      case "to-backup": {
        // 置き換えがあれば、バックアップの画面へ（確認が済んでいるときだけ）
        const diffs = this._readAll(kind);
        this._normalize(kind, s, this._state());
        if (diffs.length) {
          s.notice = "内容が変わりました。確かめてから、もう一度押してください";
          return this._rerender(kind);
        }
        s.stage = "backup";
        s.notice = "";
        s.fail = null;
        return this._rerender(kind);
      }
      case "back-confirm":
      case "rebuild":
        s.fail = null;
        s.stage = "confirm";
        s.baseRaw = null;
        for (const r of s.rows) this._clearConfirm(r);
        if (s.kind === "skin") s.shown = null;
        s.notice = act === "rebuild" ? "確認を作り直しました。編集した値は残っています。置き換えの確認は外れています。" : "";
        return this._rerender(kind);
      case "backup-export":
        return this._exportBackup(kind);
      case "drop-replace":
        for (const r of s.rows) if (r.action === "replace") {
          r.action = "skip";
          r.target = null;
          this._clearConfirm(r);
        }
        s.backup = { status: null, text: null, raw: null, exported: "", message: "" };
        s.stage = "confirm";
        return this._rerender(kind);
      case "replace-open":
        s.replaceRow = rowId === undefined ? s.replaceRow : Number(rowId);
        s.stage = "replace";
        return this._rerender(kind);
      case "replace-cancel": {
        const r = this._rowOf(s, s.replaceRow);
        if (r) {
          r.action = "skip";
          r.target = null;
          this._clearConfirm(r);
        }
        s.stage = "confirm";
        return this._rerender(kind);
      }
      case "replace-done": {
        s.stage = "confirm";
        this._normalize(kind, s, this._state());
        const foot = this.footerState(this._footerInfo(s));
        if (!foot.disabled && foot.next === "backup") s.stage = "backup";
        return this._rerender(kind);
      }
      case "issue-empty": {
        const r = this._rowOf(s, rowId);
        const it = r && r.issues[Number(el.dataset.pasteIssue)];
        if (!it || it.resolution !== null) return;
        // 空にする：欄は空にして認める（key が無いものは、そのままでよい）
        if (it.key !== null) {
          r.values[it.key] = "";
          const at = r.edited.indexOf(it.key);
          if (this._changedFromOrig(r, it.key)) {
            if (at < 0) r.edited.push(it.key);
          } else if (at >= 0) r.edited.splice(at, 1);
        }
        it.resolution = "empty";
        this._clearConfirm(r);
        return this._rerender(kind);
      }
      case "advance":
        return this._advance(kind);
      case "next-chunk":
        return this._next(kind);
      case "copy-rest":
        return this._copyRest(kind);
      case "copy-prev":
        return this._copyPrev(kind);
      case "f2-export":
        return this._exportF2(kind);
      case "reload":
        return typeof location !== "undefined" && location.reload();
      case "storage":
        // 容量の欄は設定画面にある。移ってから開く（貼り付けの内容は、この画面の状態に残る）
        if (typeof UI !== "undefined" && typeof UI.switchScreen === "function") UI.switchScreen("settings");
        if (typeof ImportUI !== "undefined") ImportUI._showStorage();
        return;
      case "undo-open":
        return this.openUndo(kind, el && el.dataset ? el.dataset.pasteKey : undefined);
      case "undo-cancel":
        if (s.fromRecords) return this._leaveUndo(kind);
        s.undo = null;
        s.stage = "input";
        return this._rerender(kind);
      case "undo-export":
        return this._exportUndoBackup(kind);
      case "undo-commit":
        return this._undoCommit(kind);
      case "undo-rebuild":
        return this.openUndo(kind, s.undo ? s.undo.createdAt : undefined);
      default:
    }
  },

  _check(kind) {
    const s = this._st(kind);
    if (s.text.trim() === "" || this._readOnly()) return;
    if (kind === "placenta" && !this._productOk(this._productName(s))) return;
    s.msg = "";
    const sp = PasteLogic.split(kind, s.text);
    if (!sp.ok) {
      s.msg = sp.message;
      return this._rerender(kind);
    }
    s.sp = sp;
    s.i = 0;
    s.tallies = [];
    s.autoOff = [];
    s.priorDates = [];
    s.prevValues = [];
    s.result = null;
    if (sp.needsSplit) {
      s.stage = "overLimit";
      return this._rerender(kind);
    }
    this._enterChunk(kind);
  },

  _editText(kind) {
    const s = this._st(kind);
    const edited = s.rows.some((r) => (r.edited && r.edited.length) || r.action !== "skip");
    const lostEdits = edited && s.stage === "confirm" && s.kind === "skin" && s.rows.some((r) => r.edited.length);
    // 終えた区切りがある／置き換えた記録の前の値がある：読み直すと、件数の表示と前の値は消える（前の値はメモリにしか無く、取り消しでも戻らない）。1回確かめる（推奨5）
    const lostDone = s.stage === "confirm" && (s.prevValues.length > 0 || s.tallies.length > 0);
    if ((lostEdits || lostDone) && !s.editAsked) {
      s.editAsked = true;
      const parts = [];
      if (lostEdits) parts.push("画面で直した内容");
      if (s.tallies.length) parts.push("登録した区切りの件数の表示");
      if (s.prevValues.length) parts.push("置き換えた記録の前の値（アプリからは見られなくなります）");
      s.notice = `文章に戻って読み直すと、${parts.join("・")}は消えます（登録した記録は残ります）。よければ、もう一度押してください。`;
      return this._rerender(kind);
    }
    s.editAsked = false;
    s.stage = "input";
    s.sp = null;
    s.rows = [];
    s.parsed = null;
    s.tallies = [];
    s.autoOff = [];
    s.priorDates = [];
    s.notice = "";
    s.backup = { status: null, text: null, raw: null, exported: "", message: "" };
    this._rerender(kind);
  },

  _requestClose(kind) {
    const s = this._st(kind);
    if (s.fromRecords && (s.stage === "undoConfirm" || s.stage === "undoResult" || (s.stage === "fail" && s.fail && s.fail.undo))) return this._leaveUndo(kind);
    const undoScreen = s.stage === "undoConfirm" || s.stage === "undoResult" || (s.stage === "fail" && s.fail && s.fail.undo);
    if (s.stage === "input" || undoScreen) {
      if (s.stage !== "input") {
        // 取り消しの画面（失敗も含む）を閉じるときは、取り消しの状態だけを片付ける。貼り付け欄の文章は残す（推奨4）
        s.fail = null;
        s.undo = null;
        s.undoResult = null;
        s.stage = "input";
        return this._rerender(kind);
      }
      // 貼り付け画面から出る：文章はメモリに残す（ほかの画面へ移っても残る）
      s.active = false;
      const host = this._hosts[kind];
      if (host && typeof host.close === "function") return host.close();
      if (kind === "skin" && typeof SkinUI !== "undefined" && SkinUI.closePaste) return SkinUI.closePaste();
      return;
    }
    // 残りの文章があるときは、確認を出す。確認が出ている間にもう一度押しても閉じない（「このまま閉じる」を押したときだけ閉じる）
    if (this._hasRemaining(s)) {
      s.closeConfirm = true;
      return this._rerender(kind);
    }
    this._close(kind);
  },

  _advance(kind) {
    const s = this._st(kind);
    if (!s.sp || !s.sp.needsSplit) return;
    const diffs = this._readAll(kind);
    this._normalize(kind, s, this._state());
    if (diffs.length) {
      s.notice = "内容が変わりました。確かめてから、もう一度押してください";
      return this._rerender(kind);
    }
    const list = s.rows.map((r) => (s.kind === "skin" ? this._planRowSkin(r) : this._planRowPlacenta(r)));
    const info = PasteLogic.advanceInfo(list, s._cls);
    if (!info.canAdvance) return this._rerender(kind);
    this._addTally(s, info.tally);
    s.priorDates = PasteLogic.carryPriorDates(s.priorDates, list);
    s.backup = { status: null, text: null, raw: null, exported: "", message: "" };
    if (s.tallies.length >= s.sp.chunks.length) {
      s.result = { mode: "advance", kind, res: null, chunkRows: s.sp.chunks[s.i].rows, timed: 0 };
      s.stage = "result";
      s.text = "";
      return this._rerender(kind);
    }
    s.i = s.tallies.length;
    this._enterChunk(kind);
  },

  _copyPrev(kind) {
    const s = this._st(kind);
    const text = s.prevValues.map((p) => `${this._d(p.date)}　${this._prevText(p)}`).join("\n");
    const done = (ok) => {
      s.copy = ok ? { msg: "コピーしました。", text: null, of: "prev" } : { msg: "コピーできませんでした。上の前の値を、画面から書き写してください。", text: null, of: "prev" };
      this._rerender(kind);
    };
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => done(true), () => done(false));
        return;
      }
    } catch (_) {
      // 下へ
    }
    done(false);
  },

  // 本人の選択（change）
  _onChange(kind, el) {
    const s = this._st(kind);
    const d = el.dataset || {};
    if (d.pasteFile) return this._onBackupFile(kind, el);
    if (d.pasteProduct !== undefined) {
      s.product.choice = el.value;
      return this._rerender(kind);
    }
    if (d.pasteCol !== undefined) {
      const cc = s.parsed && s.parsed.columnCheckRow;
      s.colChecked = el.checked && cc ? PasteLogic._canonical(cc.cells) : null;
      return this._refresh(kind);
    }
    if (d.pasteSel !== undefined) {
      const r = this._rowOf(s, d.pasteSel);
      if (!r) return;
      const value = el.type === "checkbox" ? (el.checked ? el.value || "addNew" : "skip") : el.value;
      this._select(kind, r, value);
      return this._refresh(kind);
    }
    if (d.pasteTarget !== undefined) {
      const r = this._rowOf(s, d.pasteTarget);
      const c = r && r._cls;
      const hit = c && (c.sameDays || []).find((x) => String(x.id) === String(el.value));
      if (!r || !hit) return;
      r.target = { ...hit };
      this._clearConfirm(r);
      return this._refresh(kind);
    }
    if (d.pasteEmptyall !== undefined) {
      const r = this._rowOf(s, d.pasteEmptyall);
      if (!r) return;
      for (const it of r.issues) {
        if (el.checked && it.resolution === null) it.resolution = "emptyAll";
        else if (!el.checked && it.resolution === "emptyAll") it.resolution = null;
      }
      return this._refresh(kind);
    }
    if (d.pasteAck !== undefined) {
      const r = this._rowOf(s, s.replaceRow);
      if (!r) return;
      if (d.pasteAck === "clear") r.ackClear = !!el.checked;
      else r.ackReplace = !!el.checked;
      this._settleConfirm(kind, r);
      return this._rerender(kind);
    }
    if (d.pasteF !== undefined) return this._refresh(kind);
  },

  _select(kind, r, value) {
    if (kind === "skin" && r.action === "replace" && value !== "replace") {
      r.target = null;
      this._clearConfirm(r);
    }
    r.action = value;
    r.touched = true;
    if (value === "replace") for (const it of r.issues) if (it.resolution === "emptyAll") it.resolution = null; // 置き換えでは、項目ごとに認め直す
    r.note = "";
  },

  // 2つのチェックがそろったら、そのとき画面に出していた一覧に結びつけて固定する（登録を押したときに作り直さない）
  _settleConfirm(kind, r) {
    const s = this._st(kind);
    this._normalize(kind, s, this._state());
    const c = r._cls;
    const entry = r.target ? (s._list || []).find((e) => PasteLogic._matchesTarget(e, r.target)) : null;
    if (!entry || !c.final.ok || this._unresolved(r).length) return this._clearConfirm(r);
    const cleared = PasteLogic.clearedKeys(entry, c.final);
    const need = cleared.length ? r.ackClear && r.ackReplace : r.ackReplace;
    if (!need) {
      r.confirmed = null;
      r.cleared = null;
      return;
    }
    r.confirmed = PasteLogic.confirmationOf(entry, c.final);
    r.cleared = cleared;
  },

  // ---------- 受け口 ----------

  bind(kind, root) {
    this._roots[kind] = root;
    if (this._bound[kind] === root) return;
    this._bound[kind] = root;
    root.addEventListener("click", (e) => {
      const b = e.target && e.target.closest ? e.target.closest("[data-paste-act]") : null;
      if (b && !b.disabled) this._act(kind, b.dataset.pasteAct, b);
    });
    root.addEventListener("input", (e) => {
      const el = e.target;
      const d = (el && el.dataset) || {};
      if (d.pasteText !== undefined) {
        this._st(kind).text = el.value;
        const btn = root.querySelector ? root.querySelector('[data-paste-act="check"]') : null;
        if (btn) btn.disabled = !(el.value.trim() !== "" && !this._readOnly() && (kind === "skin" || this._productOk(this._productName(this._st(kind)))));
        return;
      }
      if (d.pasteProductCustom !== undefined) {
        this._st(kind).product.custom = el.value;
        const btn = root.querySelector ? root.querySelector('[data-paste-act="check"]') : null;
        if (btn) btn.disabled = !(this._st(kind).text.trim() !== "" && this._productOk(this._productName(this._st(kind))));
        return;
      }
      if (d.pasteF !== undefined) this._onFieldInput(kind, d.pasteRow, d.pasteF, el.value);
    });
    root.addEventListener("change", (e) => {
      const t = e.target;
      if (t && t.dataset && t.dataset.pasteSource !== undefined) {
        this._st(kind).source = t.value === "" ? null : Number(t.value);
        return;
      }
      this._onChange(kind, t);
    });
    // ⓘ の開閉を覚えておく（描き直しても閉じない）。9項目の欄は、開いたときに作る
    root.addEventListener(
      "toggle",
      (e) => {
        const t = e.target;
        const k = t && t.dataset && t.dataset.pasteOpen;
        if (!k) return;
        const s = this._st(kind);
        if (!!s.open[k] === !!t.open) return;
        s.open[k] = !!t.open;
        if (/^e\d+$/.test(k)) this._refresh(kind);
      },
      true
    );
  },
};
