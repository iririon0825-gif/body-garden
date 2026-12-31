// Body Garden — エントリーポイント
document.addEventListener("DOMContentLoaded", () => {
  // 更新の経路は、画面の起動より先に用意する。通常画面を開かない状態（新しい版のデータ・移行の失敗）や、
  // 画面の起動で例外が出た場合でも、修正版を受け取れるようにする。
  // Service Worker の導入イベントでは案内しない（最新版なのに案内が残るため）
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("service-worker.js").catch((e) => {
      console.error("[BodyGarden] service worker登録失敗", e);
    });
  }
  if (typeof AppUpdateUI !== "undefined") {
    try {
      AppUpdateUI.init();
    } catch (e) {
      console.error("[BodyGarden] 更新確認の開始に失敗", e);
    }
  }

  const state = Storage.load();

  if (Storage.readOnly && Storage.readOnlyReason === "newerSchema") {
    // 新しい版で作られたデータは、この版の画面で扱うと壊す・誤表示するおそれがあるため、通常画面を起動しない
    BackupUI.showNewerSchemaScreen();
  } else if (Storage.readOnly && Storage.readOnlyReason === "migrationFailed") {
    // 形式の更新に失敗したデータは、画面で扱わない（保存も自動バックアップもしない）
    BackupUI.showMigrationFailedScreen();
  } else {
    UI.init(state);
    if (typeof RecordMenu !== "undefined") RecordMenu.init();
    BackupUI.showReadOnlyBannerIfNeeded();
    BackupUI.watchStorage();
    if (typeof HealthUI !== "undefined") HealthUI.watchStorage();
    // Google Sheets への自動バックアップ。設定が無い・無効のときは何もしない（記録の保存・表示には影響しない）
    if (typeof SheetsSync !== "undefined") SheetsSync.init();
    if (typeof ConditionUI !== "undefined") ConditionUI.watchDate();
  }
});
