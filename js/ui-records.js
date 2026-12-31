// Body Garden — 記録画面（体重入力・過去日付の新規/修正・履歴一覧）
// Phase2では体重のみ。体組成の詳細入力・画像読み取りはPhase5で追加する。

const RecordsUI = {
  _editingDate: null,
  _error: null,
  _openMonths: null, // 記録一覧で開いている月（メモリのみ。null＝まだ開閉していない）

  _history(state) {
    return state.dailyRecords.filter((r) => r.weight != null);
  },
  // 指定した月("YYYY-MM")を、開いた状態にする
  openMonth(state, month) {
    this._openMonths = MonthList.withMonth(this._openMonths, Calc.groupByMonth(this._history(state)), todayISODate(), month);
  },

  render(state) {
    const el = document.getElementById("records-root");
    const today = todayISODate();
    const editDate = this._editingDate || today;
    const existing = state.dailyRecords.find((r) => r.date === editDate);
    const weightValue = existing && existing.weight != null ? existing.weight : "";

    const history = this._history(state);
    const rowsHtml = (rows) => `<ul class="record-history-list">
      ${rows
        .map(
          (r) => `
        <li class="record-history-row" data-date="${r.date}">
          <span class="record-history-date">${r.date}</span>
          <span class="record-history-weight">${fmt2(r.weight)} kg</span>
          <button class="btn-text" data-edit-date="${r.date}">修正</button>
        </li>`
        )
        .join("")}
    </ul>`;

    el.innerHTML = `
      <section class="card">
        <p class="card-title">${UI.lineIcon("weight")}体重を記録</p>
        <form id="weight-form" class="form-grid">
          <label class="form-field">
            <span>日付</span>
            <input type="date" id="weight-date" value="${editDate}" max="${today}" />
          </label>
          <label class="form-field">
            <span>体重 (kg)</span>
            <input type="number" id="weight-value" step="0.01" value="${weightValue}" placeholder="例: 66.80" />
          </label>
        </form>
        ${this._error ? `<p class="form-error">${this._error}</p>` : ""}
        <div class="modal-actions">
          <button class="btn-primary" id="weight-save-btn">保存</button>
          ${this._editingDate ? `<button class="btn-text" id="weight-cancel-btn">新規入力に戻る</button>` : ""}
        </div>
      </section>

      <section class="card">
        <p class="card-title">${UI.lineIcon("records")}記録一覧（全${history.length}件）</p>
        ${
          history.length === 0
            ? `<div class="placeholder-box">まだ記録がありません</div>`
            : MonthList.html(Calc.groupByMonth(history), this._openMonths, today, rowsHtml)
        }
      </section>
    `;

    document.getElementById("weight-save-btn").addEventListener("click", (e) => {
      e.preventDefault();
      this._handleSave(state);
    });

    const cancelBtn = document.getElementById("weight-cancel-btn");
    if (cancelBtn) {
      cancelBtn.addEventListener("click", () => {
        this._editingDate = null;
        this._error = null;
        this.render(state);
      });
    }

    el.querySelectorAll("[data-edit-date]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._editingDate = btn.dataset.editDate;
        this._error = null;
        this.openMonth(state, this._editingDate.slice(0, 7));
        this.render(state);
        // 一覧が長いと入力欄が画面の外になるため、入力欄まで移動する
        const form = document.getElementById("weight-form");
        if (form && form.scrollIntoView) form.scrollIntoView({ block: "center" });
      });
    });

    MonthList.bind(el, (open) => (this._openMonths = open));
  },

  _handleSave(state) {
    const date = document.getElementById("weight-date").value;
    const weightRaw = document.getElementById("weight-value").value;
    const weight = weightRaw === "" ? null : parseFloat(weightRaw);

    if (!date) {
      this._error = "日付を入力してください。";
      this.render(state);
      return;
    }
    if (Calc.isFutureDate(date)) {
      this._error = "未来の日付には記録できません。";
      this.render(state);
      return;
    }
    if (weight == null || Number.isNaN(weight)) {
      this._error = "体重を入力してください。";
      this.render(state);
      return;
    }
    const { min, max } = VALIDATION_RANGES.weightKg;
    if (weight < min || weight > max) {
      this._error = `体重は${min}〜${max}kgの範囲で入力してください。`;
      this.render(state);
      return;
    }

    this._error = null;
    // 体重と達成判定をまとめて1回で保存する。失敗したら両方を元に戻す
    const recordsBefore = state.dailyRecords.slice();
    const record = Storage.getRecordForDate(state, date);
    const existed = recordsBefore.includes(record);
    const weightBefore = record.weight;
    let modals = [];
    const saved = Logic.saveOrRevert(state, () => {
      record.weight = weight;
      if (!existed) state.dailyRecords.push(record);
      state.dailyRecords.sort((a, b) => (a.date < b.date ? -1 : 1));
      modals = Logic.afterWeightSave(state, record);
    });
    if (!saved) {
      record.weight = weightBefore;
      state.dailyRecords = recordsBefore;
      this._error = "保存に失敗したため、何も変更していません。画面上部の案内を確認してください。";
      this.render(state);
      return;
    }

    this._editingDate = null;
    this.openMonth(state, date.slice(0, 7));
    this.render(state);

    if (modals.length > 0) {
      UI.enqueueGuardrailModals(modals, record);
    }
  },
};

function fmt2(value) {
  return value == null ? "—" : value.toFixed(2);
}
