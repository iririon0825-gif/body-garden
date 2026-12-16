// Body Garden — 「記録した → 取り消せる」の操作体験を支える共通ロジック（メモリのみ。DOM・localStorage には触れない）
//
// 原則：共通化するのは操作体験。データ操作の責任は各機能（adapter）が持つ。
//   このファイルが持つ：チケット（種類・操作前の写し・操作直後の写し・期限）の保持、10分の期限、Undo の実行手順
//   adapter が持つ：記録できる条件・入力検証・データの変更・取り消し時の復元対象・同期と整合性の判定
// データの中身は読まない（写しは adapter が作った「そのまま返すだけの塊」として扱う）。
// チケットはメモリだけに置く。再読み込みで消え、保存もバックアップもされない（新しい保存項目を作らない）。
//
// adapter の形:
//   {
//     fingerprint(): string  … いまのデータの状態を表す文字列（操作直後と一致するときだけ Undo できる）
//     restore(snapshot)      … 写しに戻す（保存はしない）
//     save(): boolean        … 保存（既存の保存の経路。失敗したら false）
//     readOnly(): boolean    … 読み取り専用か
//   }

const DoneLogic = {
  TTL_MS: 10 * 60 * 1000, // 取り消せる時間：10分
  _tickets: {},

  _now() {
    return Date.now();
  },

  // 記録の直後に呼ぶ。before＝操作前の写し、after＝操作直後の写し、fingerprint＝操作直後の状態の文字列
  // meta＝画面が使う補足（表示用の文言など。DoneLogic は中身を読まない）
  issue(kind, { before, after, fingerprint, meta }) {
    const now = this._now();
    this._tickets[kind] = { kind, before, after, fingerprint, meta: meta || null, issuedAt: now, expiresAt: now + this.TTL_MS };
    return this._tickets[kind];
  },

  // 有効なチケットだけ返す（期限切れは捨てる）。期限は、画面に出すときも押した時点でも、同じ関数で判定する
  peek(kind) {
    const t = this._tickets[kind];
    if (!t) return null;
    if (this._now() >= t.expiresAt) {
      delete this._tickets[kind];
      return null;
    }
    return t;
  },

  // 画面に Undo を出してよいか（有効期間内で、データが操作直後のまま、読み取り専用でない）
  canUndo(kind, adapter) {
    const t = this.peek(kind);
    return !!t && !adapter.readOnly() && adapter.fingerprint() === t.fingerprint;
  },

  clear(kind) {
    delete this._tickets[kind];
  },
  clearAll() {
    this._tickets = {};
  },

  // Undo の実行。戻り値: { ok: true } | { ok: false, code }
  //   code: EXPIRED（期限切れ／チケット無し）／READ_ONLY／CHANGED（操作のあとでデータが変わった）／SAVE_FAILED
  // 保存に失敗したときは、Undo 前＝記録済みの状態（操作直後の写し）に戻し、チケットは残す（期限内なら押し直せる）
  undo(kind, adapter) {
    const t = this.peek(kind);
    if (!t) return { ok: false, code: "EXPIRED" };
    if (adapter.readOnly()) return { ok: false, code: "READ_ONLY" };
    if (adapter.fingerprint() !== t.fingerprint) {
      delete this._tickets[kind]; // 変わったあとの Undo は二度と実行できない
      return { ok: false, code: "CHANGED" };
    }
    adapter.restore(t.before);
    if (!adapter.save()) {
      adapter.restore(t.after);
      return { ok: false, code: "SAVE_FAILED" };
    }
    delete this._tickets[kind];
    return { ok: true };
  },
};
