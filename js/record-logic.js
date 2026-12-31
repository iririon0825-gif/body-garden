// Body Garden — 排便・「なし」の宣言・プラセンタ（v9 の3項目）・肌の記録（v10）に共通する部品。DOM には触れない。
//
// 方針
//  - 各ロジックの操作は、検証してから state の配列を「新しい配列に差し替える」。元の配列と記録は書き換えない
//  - 保存は commit() を通す。読み取り専用なら何も変えず、保存に失敗したら配列を元に戻す
//  - 編集・取り消しは、id と createdAt（編集は updatedAt も）で照合する。id は削除後に再利用されるため

const RecordLogic = {
  MEMO_MAX: 500,
  KEYS: ["bowelEntries", "dayMarks", "placentaEntries", "skinEntries", "careItems", "careEvents", "measureSources"],

  ymd(d) {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  },
  // バックアップの検証（Backup._isRealISODate）と同じ範囲。ここで通した日付は、書き出し・復元でも通る
  isRealDate(s) {
    if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const [y, m, d] = s.split("-").map(Number);
    if (y < 2000 || y > 2100) return false;
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  },
  isTime(t) {
    return typeof t === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  },

  fail(code, message) {
    return { ok: false, code, message };
  },

  // 返り値: null（問題なし）| 失敗の結果
  checkDate(date, now) {
    if (!this.isRealDate(date)) return this.fail("INVALID_DATE", "日付を確認してください（2000〜2100年の日付）。");
    if (date > this.ymd(now)) return this.fail("FUTURE_DATE", "未来の日付は記録できません。");
    return null;
  },
  checkTime(time) {
    return time === null || this.isTime(time) ? null : this.fail("INVALID_TIME", "時刻は HH:MM の形で入力してください。");
  },
  checkMemo(memo) {
    const ok = typeof memo === "string" && [...memo].length <= this.MEMO_MAX && !/[\u0000-\u0009\u000b-\u001f\u007f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(memo);
    return ok ? null : this.fail("INVALID_MEMO", `メモは${this.MEMO_MAX}字以内で入力してください（特殊な制御文字は使えません）。`);
  },

  normalizeTime(time) {
    return time === undefined || time === "" ? null : time;
  },
  // 貼り付けで入るタブは空白に、改行コードは \n にそろえる
  normalizeMemo(memo) {
    if (memo === undefined || memo === null) return "";
    return typeof memo === "string" ? memo.replace(/\r\n?/g, "\n").replace(/\t/g, " ") : memo;
  },

  list(state, key) {
    return Array.isArray(state && state[key]) ? state[key].filter((e) => e && typeof e === "object") : [];
  },
  // 日付 → 時刻（未入力は先）→ 入力順
  compare(a, b) {
    return String(a.date).localeCompare(String(b.date)) || String(a.time || "").localeCompare(String(b.time || "")) || (a.id || 0) - (b.id || 0);
  },

  sourceOf(entry) {
    return { id: entry.id, createdAt: entry.createdAt, updatedAt: entry.updatedAt === undefined ? null : entry.updatedAt };
  },
  // source が指す記録を返す。別の記録に id が再利用されていたら見つからない扱いにし、あとから変わっていたら断る
  find(state, key, source) {
    const entry = this.list(state, key).find((e) => source && e.id === source.id && e.createdAt === source.createdAt);
    if (!entry) return this.fail("NOT_FOUND", "対象の記録が見つかりません（削除された可能性があります）。");
    if (this.sourceOf(entry).updatedAt !== (source.updatedAt === undefined ? null : source.updatedAt)) {
      return this.fail("STALE_SOURCE", "この記録は、開いたあとで変わりました。もう一度、記録を開いてから操作してください。");
    }
    return { ok: true, entry };
  },

  // 操作を行って保存する。保存できなければ、画面上のデータも操作前に戻す
  commit(state, op) {
    if (Storage.readOnly) return this.fail("READ_ONLY", "いまは変更を保存できない状態のため、記録できません。画面上部の案内を確認してください。");
    const before = this.KEYS.map((k) => state[k]);
    const result = op();
    if (!result.ok || result.unchanged) return result;
    if (Storage.save(state)) return result;
    this.KEYS.forEach((k, i) => (state[k] = before[i]));
    return this.fail("SAVE_FAILED", "変更を保存できませんでした。画面上部の案内を確認し、再読み込みしてから操作してください。");
  },
};
