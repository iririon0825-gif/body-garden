// Body Garden — 「✓ Recorded／Undo」の表示部品（表示のみ。データには触れない）
//
// 共通化するのは操作体験（表示・フィードバック・アクセシビリティ）。記録できる条件や取り消しの中身は、各機能の adapter が持つ。
// Recorded の行・Undo の押下・操作後のフィードバックを、月経と注射で使う。注射の DONE! ボタンと確認画面は ui-injection-done.js が持つ。

const DoneUI = {
  UNDO_MESSAGES: {
    EXPIRED: "取り消せる時間（10分）を過ぎました。記録タブの履歴から直してください。",
    READ_ONLY: "いまは変更を保存できません。",
    CHANGED: "記録が変わったため、取り消せません。記録タブの履歴から直してください。",
    SAVE_FAILED: "保存できませんでした。何も変更していません。",
  },

  // 取り消しを案内する先は機能ごとに違う。指定の無い組み合わせは、上の UNDO_MESSAGES を使う
  KIND_MESSAGES: {
    injection: {
      EXPIRED: "取り消せる時間（10分）を過ぎました。注射タブの履歴の「予定に戻す」または「修正」を使ってください。",
      CHANGED: "記録が変わったため、取り消せません。注射タブの履歴の「予定に戻す」または「修正」を確認してください。",
    },
  },

  // 「✓ Recorded」と Undo。kind は Undo ボタンに持たせる（data-done-undo）。note は1行の補足（任意）
  // Undo のタップ領域は 44px 以上（CSS）。操作結果は role="status" で読み上げられる
  // hideText: text（何を記録したか）が、すぐ上の本文にすでに出ているときは、同じ行を繰り返さない（読み上げ用の aria-label には使う）
  // lock: 記録・Undo の直後の短い間は、Undo を押せなくする（誤連打の防止）
  recordedHtml(kind, { text, note, hideText, lock } = {}) {
    return `<div class="done-recorded">
        <span class="done-recorded-label" role="status">✓ Recorded</span>
        <button type="button" class="done-undo" data-done-undo="${escapeHtml(kind)}" data-done-lock${lock ? " disabled" : ""} aria-label="直前の記録を取り消す（Undo）">Undo</button>
      </div>
      ${text && !hideText ? `<p class="done-recorded-sub">${escapeHtml(text)}</p>` : ""}
      ${note ? `<p class="done-recorded-sub">${escapeHtml(note)}</p>` : ""}`;
  },

  // 操作後のフィードバック（1行）。aria-live で、画面を見ない人にも伝える
  feedbackHtml(message) {
    return message ? `<p class="done-feedback" role="status" aria-live="polite">${escapeHtml(message)}</p>` : "";
  },

  undoMessage(code, kind) {
    const own = this.KIND_MESSAGES[kind];
    return (own && own[code]) || this.UNDO_MESSAGES[code] || this.UNDO_MESSAGES.SAVE_FAILED;
  },

  // root 内の Undo ボタンに handler(kind) を結びつける
  bindUndo(root, handler) {
    if (!root) return;
    root.querySelectorAll("[data-done-undo]").forEach((btn) => {
      btn.addEventListener("click", () => handler(btn.dataset.doneUndo));
    });
  },
};
