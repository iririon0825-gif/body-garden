// Body Garden — 健診データの保存（v36.9.0）。本体の保存（Storage）とは別のキーを使い、本体のキーには書かない。
// - 状態: empty（キーが無い）／ok／corrupt（壊れている）／unreadable（読めない）／newer（新しい版）
// - empty 以外は自動で初期化しない。corrupt・unreadable・newer では書き込まない
// - 保存の直前に、読み込んだ内容と保存中の内容が同じかを確かめる（古い画面で巻き戻さない）

const HealthStore = {
  SCHEMA: 3, // health-logic.js と食い違うとき（新旧の部品が混ざったとき）は書かない
  KEY: "bgHealth.state",
  COPY_PREFIX: "bgHealth.state.preSchema", // 形式を上げる前の控え（preSchema2・preSchema3）。自動では消さない
  PRE_KEY: "bgHealth.state.preRestore",
  BACKUP_AT_KEY: "bgHealth.meta.lastBackupAt",
  MAIN_KEY: "bodyGarden.state", // 容量を残すために大きさを読むだけ
  LIMIT_CHARS: 5000000, // ブラウザの保存容量の目安
  MARGIN_CHARS: 200000,

  status: "empty",
  data: null,
  raw: null,
  stale: false,

  load() {
    this.stale = false;
    this.data = null;
    this.raw = null;
    let raw;
    try {
      raw = localStorage.getItem(this.KEY);
    } catch (_) {
      return (this.status = "unreadable");
    }
    if (raw === null) return (this.status = "empty");
    this.raw = raw;
    const parsed = this.parseState(raw);
    this.data = parsed.data;
    return (this.status = parsed.status);
  },

  parseState(raw) {
    let d;
    try {
      d = JSON.parse(raw);
    } catch (_) {
      return { status: "corrupt", data: null };
    }
    if (HealthLogic.isPlain(d) && d.app === HealthLogic.APP && Number.isInteger(d.healthSchema) && d.healthSchema > HealthLogic.SCHEMA) return { status: "newer", data: null };
    // 読むだけでは保存領域を書き換えない。古い版は画面の中だけで新しい版にする
    return HealthLogic.validate(d).length ? { status: "corrupt", data: null } : { status: "ok", data: HealthLogic.upgrade(d) };
  },

  // 全キーの文字数
  _total() {
    let n = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k !== null) n += k.length + (localStorage.getItem(k) || "").length;
    }
    return n;
  },

  // このキーを value にした後も、本体の保存データ1つ分と余裕が残るか
  fits(key, value) {
    return this.fitsAll([[key, value]]);
  },

  fitsAll(pairs) {
    let after = this._total();
    for (const [key, value] of pairs) {
      const old = localStorage.getItem(key);
      after += key.length + value.length - (old === null ? 0 : key.length + old.length);
    }
    const main = (localStorage.getItem(this.MAIN_KEY) || "").length;
    return after + main + this.MARGIN_CHARS <= this.LIMIT_CHARS;
  },

  // 形式を上げる前の控えのキー（新しいものが後）
  v1CopyKeys() {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k !== null && k.startsWith(this.COPY_PREFIX)) keys.push(k);
    }
    return keys.sort();
  },

  // いま保存されているのが古い版なら、控えとして書くべき [キー, 原文] を返す。不要なら null。
  // 前の控えは上書きしない
  v1CopyPlan() {
    const raw = localStorage.getItem(this.KEY);
    if (raw === null) return null;
    let d;
    try {
      d = JSON.parse(raw);
    } catch (_) {
      return null;
    }
    if (!HealthLogic.isPlain(d) || d.healthSchema >= HealthLogic.SCHEMA || HealthLogic.validate(d).length) return null;
    const keys = this.v1CopyKeys();
    if (keys.some((k) => localStorage.getItem(k) === raw)) return null;
    const base = `${this.COPY_PREFIX}${HealthLogic.SCHEMA}`;
    let key = base;
    for (let n = Date.now(); keys.includes(key); n++) key = `${base}.${n}`;
    return [key, raw];
  },

  _fail(code, message) {
    return { ok: false, code, message };
  },

  // 1つのキーを書き、読み戻して確かめる。失敗したら前の値に戻す
  _writeKey(key, value) {
    const prev = localStorage.getItem(key);
    try {
      localStorage.setItem(key, value);
      if (localStorage.getItem(key) === value) return true;
    } catch (_) {
      // 下で戻す
    }
    try {
      if (localStorage.getItem(key) !== prev) {
        if (prev === null) localStorage.removeItem(key);
        else localStorage.setItem(key, prev);
      }
    } catch (_) {
      // 戻せない場合は、呼び出し側の案内で書き出しを促す
    }
    return false;
  },

  // 保存中の内容が、この画面が読み込んだものと同じか
  unchanged() {
    try {
      return !this.stale && localStorage.getItem(this.KEY) === this.raw;
    } catch (_) {
      return false;
    }
  },

  write(data) {
    if (!this.unchanged()) {
      this.stale = true;
      return this._fail("STALE", "ほかの画面で健診データが変わりました。上書きを防ぐため保存していません。「読み込み直す」を押してください。");
    }
    if (this.SCHEMA !== HealthLogic.SCHEMA) return this._fail("MIXED", "アプリの更新が途中です。開き直してから保存してください。");
    const errors = data.healthSchema === HealthLogic.SCHEMA ? HealthLogic.validate(data) : ["健診データの版が違います"];
    if (errors.length) return this._fail("INVALID", `保存できない内容があります（${errors[0]}）`);
    const json = JSON.stringify(data);
    let copy;
    try {
      copy = this.v1CopyPlan();
      // 控えと新しい内容の両方が入らなければ、どちらも書かない
      if (!this.fitsAll([[this.KEY, json], ...(copy ? [copy] : [])])) return this._fail("FULL", "この端末の保存容量が足りないため、健診の記録は保存していません。本体の記録の空きを残すためです。健診のバックアップを書き出してください。");
    } catch (_) {
      return this._fail("WRITE", "保存領域を確認できないため、保存していません。");
    }
    if (copy && !this._writeKey(copy[0], copy[1])) return this._fail("PRE_FAILED", "形式を上げる前の控えを作れないため、保存していません。何も変更していません。先にバックアップを書き出してください。");
    if (!this._writeKey(this.KEY, json)) return this._fail("WRITE", "健診の記録を保存できませんでした。内容は変更していません。");
    this.raw = json;
    this.data = JSON.parse(json);
    this.status = "ok";
    return { ok: true };
  },

  // v36.11.0：新しい健診アプリへ移行した印。ある間は入力を止める（閲覧・書き出し・復元は残す）
  MOVED_KEY: "bgHealth.meta.movedAt",
  MOVED_MESSAGE: "健診の記録は新しいアプリに移行済みです。入力は新しいアプリでしてください（「バックアップ」から旧アプリに戻せます）。",
  movedAt() {
    try {
      return localStorage.getItem(this.MOVED_KEY);
    } catch (_) {
      return null;
    }
  },

  // 最初の1回。呼び名が必要。新しい利用者IDを発行する
  create(label, now) {
    if (this.movedAt()) return this._fail("MOVED", this.MOVED_MESSAGE);
    if (this.status !== "empty") return this._fail("NOT_EMPTY", "すでに健診データがあります。");
    if (!String(label || "").trim()) return this._fail("NO_LABEL", "呼び名を入力してください。");
    return this.write(HealthLogic.emptyData(label, now));
  },

  // fn(下書き) で変更し、まとめて1回で保存する。失敗したら何も変わらない
  commit(fn) {
    if (this.movedAt()) return this._fail("MOVED", this.MOVED_MESSAGE);
    if (this.status !== "ok") return this._fail("NOT_OK", "健診データを保存できる状態ではありません。");
    const draft = JSON.parse(JSON.stringify(this.data));
    let value;
    try {
      value = fn(draft);
    } catch (e) {
      return this._fail("INPUT", e.message);
    }
    const res = this.write(draft);
    if (res.ok) res.value = value;
    return res;
  },
};
