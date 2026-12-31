// Body Garden — 右上の「＋記録する」（v36.7.1）。11の記録の入口を一覧にする。
// 入力画面と保存処理は作らない。どれも既存の画面・既存の入力を開くだけで、記録は1件も作らない。

const RecordMenu = {
  ITEMS: [
    ["weight", "体重"],
    ["composition", "体組成"],
    ["condition", "体調"],
    ["protein", "Protein"],
    ["skin", "肌"],
    ["care", "ケア"],
    ["injection", "注射"],
    ["placenta", "Placenta"],
    ["cycle", "月経"],
    ["bowel", "排便"],
    ["health", "健診"],
  ],

  // 通常画面を起動できたときだけ呼ぶ（呼ぶまでボタンは出ない）
  init() {
    const btn = document.getElementById("record-menu-btn");
    if (!btn) return;
    btn.hidden = false;
    btn.addEventListener("click", () => this.open());
  },

  open() {
    UI.showModal(`
      <p class="modal-title" id="record-menu-title">何を記録しますか？</p>
      <div class="record-menu-grid">
        ${this.ITEMS.map(([key, label]) => `<button type="button" class="btn-secondary record-menu-item" data-record-go="${key}">${label}</button>`).join("")}
      </div>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">閉じる</button>
      </div>`);
    document.querySelectorAll("[data-record-go]").forEach((b) => b.addEventListener("click", () => this.go(b.dataset.recordGo)));
  },

  go(key) {
    if (!this.ITEMS.some(([k]) => k === key)) return;
    UI.hideModal();
    const state = UI.state;
    if (key === "weight") {
      RecordsUI._editingDate = null; // 過去の日の修正中でも、今日の入力として開く
      RecordsUI._error = null;
      HighlightUI.showDaily();
      UI.switchScreen("records");
      this._top(); // 画面の先頭を見せる（下へ送ると、右上のボタンが「月刊」タブに重なる）
      // iPhone でキーボードを出すため、タップの処理の中でそのまま入力欄へ移る
      const input = document.getElementById("weight-value");
      if (input && input.focus) input.focus({ preventScroll: true });
    } else if (key === "composition") {
      if (typeof CompositionUI !== "undefined") CompositionUI.showRecord();
      UI.switchScreen("composition");
      this._top();
    } else if (key === "condition") {
      HighlightUI.showDaily();
      ConditionUI._openDetailFromHome(); // 下書き・編集の途中は残る
    } else if (key === "protein") {
      UI.switchScreen("home");
      this._reveal(".protein-card");
      ProteinHomeUI._openTodayListModal(state);
    } else if (key === "skin") {
      SkinUI.open("input");
    } else if (key === "care") {
      CareUI.open();
    } else if (key === "health") {
      HealthUI.open();
    } else if (key === "injection") {
      UI.switchScreen("injection"); // 投与の画面は自動で開かない
      this._top();
    } else if (key === "placenta") {
      UI.switchScreen("home");
      this._reveal(".placenta-card");
      PlacentaUI._openSheet(state, null);
    } else if (key === "cycle") {
      this._records("cycle-root"); // 開始・終了は、本人がこの欄で押す
    } else if (key === "bowel") {
      BowelUI._open.add = true; // 入力欄を開いた状態で見せる（記録は「記録する」を押すまで作らない）
      this._records("bowel-section");
    }
  },

  // 記録タブの「毎日の記録」を開き、目的の欄を先頭にする
  _records(id) {
    HighlightUI.showDaily();
    UI.switchScreen("records");
    this._reveal("#" + id);
  },

  _reveal(selector) {
    const el = document.querySelector(selector);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: "start" });
  },

  _top() {
    if (typeof window !== "undefined" && window.scrollTo) window.scrollTo(0, 0);
  },
};
