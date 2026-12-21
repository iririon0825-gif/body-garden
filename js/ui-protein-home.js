// Body Garden — HOME「TODAY'S PROTEIN」カードの操作
// HOMEの主役は「今日の合計とプログレス」。商品管理フォームや長い履歴一覧は常設せず、
// 必要な操作だけをモーダルで開く軽量なUIにする。

const ProteinHomeUI = {
  // ---- ワンタップ登録の「誤連打」対策と「取り消す」 ----
  // ・登録した直後だけ、「押したボタン」を短時間（QUICK_LOCK_MS）無効にする。ほかのボタン（ホエイのあとにオイコス、など）は
  //   そのまま押せる。恒久的な重複禁止ではない（時間をあければ、同じものを同日に何度でも登録できる）。
  // ・登録直後に、確認の表示（トースト）を出し、「取り消す」で「その直前に追加した1件」だけを削除する。
  //   確認ダイアログは出さない（ワンタップ性を保つ）。
  QUICK_LOCK_MS: 1200,
  UNDO_VISIBLE_MS: 6000,
  _locks: {}, // ボタンごとの無効化の期限（"whey" / "food:<id>" → 時刻）
  _lockTimers: {},
  _toastTimer: null,
  DETAIL_GUARD_MS: 700, // 「詳細」を描き直した直後は、二度押しが別の行（削除など）に当たらないように受け付けない
  _detailGuardUntil: 0,
  _fromDetail: false, // 追加の画面を「詳細」から開いたか（追加のあと詳細へ戻す）
  _lastQuick: null, // { id, label, grams }。取り消せるのは、直前の1件だけ

  _now() {
    return Date.now();
  },
  _nowDate() {
    return new Date();
  },
  _isLocked(key) {
    return this._now() < (this._locks[key] || 0);
  },

  // 食品サムネイル（仮配置）。未配置/読込失敗時は絵文字にフォールバックする
  _foodThumb(assetKey, fallbackEmoji) {
    const src = IMAGE_ASSETS[assetKey];
    const fallback = fallbackEmoji ? `this.outerHTML='${fallbackEmoji}'` : "this.remove()";
    return `<img class="protein-food-thumb" src="${src}" alt="" onerror="${fallback}" />`;
  },

  // v35.2: HOMEの主表示は「補給習慣」（プロテイン・オイコス等の補給記録の回数と、今日の補給量）。
  // 回数は記録の件数（ホエイの数量はスプーン数なので使わない）。補給量は whey＋food の合計だけで、食事（meal）は含めない
  // （mealがある日だけ、別の1行で補足する）。記録タブ・グラフ・週刊月刊・CSVが読む合計（Calc.proteinTotalForDate）は変えない。
  // 「未記録」と「今日は摂らなかった」は区別できない（schema 9 で対応する候補）ため、割合による評価は出さない
  habitSummary(state, date) {
    const out = { wheyCount: 0, oikosCount: 0, otherCount: 0, mealCount: 0, supplyG: 0, mealG: 0 };
    for (const e of state.proteinEntries || []) {
      if (!e || e.date !== date) continue;
      const g = typeof e.proteinTotal === "number" ? e.proteinTotal : 0;
      if (e.sourceType === "whey") {
        out.wheyCount += 1;
        out.supplyG += g;
      } else if (e.sourceType === "food") {
        if (e.sourceId === "food-oikos" || e.foodId === "food-oikos") out.oikosCount += 1;
        else out.otherCount += 1;
        out.supplyG += g;
      } else if (e.sourceType === "meal") {
        out.mealCount += 1;
        out.mealG += g;
      }
    }
    out.supplyG = Calc.round1(out.supplyG);
    out.mealG = Calc.round1(out.mealG);
    return out;
  },

  // 「今日は補給なし」／「取り消す」。補給（ホエイ・食品）の記録がある日は出さない。食事の記録だけの日は出す
  _supplementMarkHtml(status, date) {
    if (status === "recorded") return "";
    const none = status === "none";
    const off = Storage.readOnly || this._isLocked("mark") ? " disabled" : "";
    return `<div class="protein-mark-row"><button type="button" class="home-text-link" data-protein-action="${none ? "withdraw-none" : "declare-none"}" data-date="${date}"${none ? ' aria-label="「補給なし」を取り消す"' : ""}${off}>${none ? "取り消す" : "今日は補給なし"}</button></div>`;
  },

  // 画面に出していた日と押した日が違うときは保存しない。付けた直後の二度押しで取り消されないよう、短時間止める
  _toggleSupplementMark(state, action, date) {
    if (this._isLocked("mark")) return;
    const now = this._nowDate(); // 日付の確認と保存に、同じ時刻を使う
    if (date !== RecordLogic.ymd(now)) {
      this.showToast("日付が変わりました。何も保存していません。もう一度押してください。");
      return UI.renderHome();
    }
    const mark = DayMarkLogic.find(state, date, "noProteinSupplement");
    const r = action === "declare-none" ? DayMarkLogic.declare(state, "noProteinSupplement", now) : mark ? DayMarkLogic.withdraw(state, mark) : null;
    if (r && !r.ok) this.showToast(r.message);
    if (r && r.ok) {
      this._locks.mark = this._now() + this.QUICK_LOCK_MS;
      if (this._lockTimers.mark !== undefined) clearTimeout(this._lockTimers.mark);
      this._lockTimers.mark = setTimeout(() => this._unlock("mark"), this.QUICK_LOCK_MS);
    }
    UI.renderHome();
  },

  // v36.1: HOMEの主ボタンは「プロテイン」「オイコス」の2つだけ。ほかの操作は「詳細」（_openTodayListModal）にまとめる。
  // オイコスが未登録・停止中のときは2つ目を出さない（ほかの食品を代わりに置かない）
  cardInnerHtml(state) {
    const today = todayISODate();
    const habit = this.habitSummary(state, today);
    const oikos = ProteinLogic.activeFoods(state).find((f) => f.id === "food-oikos");
    const grams = (g) => (g === 0 ? "0" : fmt(g, 1));
    const mark = DayMarkLogic.supplementStatus(state, today);
    const emptyText = mark === "none" ? "未摂取" : "未記録";
    const main = ({ action, key, food, asset, emoji, name, amount, count, label }) =>
      `<button type="button" class="chip-btn protein-main" data-protein-action="${action}"${food ? ` data-food-id="${food}"` : ""}${this._isLocked(key) ? " disabled" : ""} data-date="${today}" aria-label="${escapeHtml(label)}">${this._foodThumb(asset, emoji)}<span class="protein-main-name">${name}</span><span class="protein-main-plus" aria-hidden="true">＋</span><span class="protein-main-sub"><span>${escapeHtml(amount)}</span><span class="protein-main-count${count > 0 ? " is-done" : ""}">${count > 0 ? `✓ ${count}回` : emptyText}</span></span></button>`;

    // 量は既存の設定値（既定のホエイ商品の「いつもの量」、オイコスは1単位）
    const def = ProteinLogic.defaultProduct(state);
    let whey = { action: "whey", amount: "商品を登録", label: "プロテイン。ホエイ商品を登録してください" };
    if (def) {
      const scoops = ProteinLogic.quickScoopsOf(def);
      const g = fmt(Calc.round1((scoops / def.servingScoops) * def.proteinPerServing), 1);
      whey = { action: "whey-quick", amount: `${scoops}スプーン・${g}g`, label: `プロテインを記録（${def.name} ${scoops}スプーン ${g}g）` };
    }

    const notes = [];
    if (!oikos && habit.oikosCount > 0) notes.push(`オイコス ✓ ${habit.oikosCount}回`);
    if (habit.otherCount > 0) notes.push(`その他の補給食品 ✓ ${habit.otherCount}回`);
    if (habit.mealCount > 0) notes.push(`食事の記録 ${habit.mealCount}件・約${grams(habit.mealG)}g`);

    return `
      <p class="card-title" role="heading" aria-level="2">${UI.lineIcon("protein")}<span class="t-en">TODAY'S PROTEIN</span><span class="t-jp"><span class="nowrap">今日の</span><span class="nowrap">たんぱく質補給</span></span></p>
      <p class="protein-supply">${
        mark === "none"
          ? "今日は補給なし（記録済み）"
          : `今日の補給量 <strong>約${grams(habit.supplyG)}g</strong><span class="protein-supply-note">（商品設定の目安）</span>`
      }</p>
      <div class="protein-main-row">
        ${main({ ...whey, key: "whey", asset: "foodWhey", emoji: "🥛", name: "プロテイン", count: habit.wheyCount })}
        ${oikos ? main({ action: "food-quick", key: "food:" + oikos.id, food: oikos.id, asset: "foodOikos", emoji: "", name: "オイコス", amount: `1${oikos.unit}・${oikos.proteinPerUnit}g`, count: habit.oikosCount, label: `オイコスを記録（${oikos.name} 1${oikos.unit} ${oikos.proteinPerUnit}g）` }) : ""}
      </div>
      ${notes.map((n) => `<p class="protein-meal-note">${escapeHtml(n)}</p>`).join("")}
      <div class="protein-foot">
        <button type="button" class="home-text-link" data-protein-action="view-today" aria-label="たんぱく質の記録の詳細・修正・追加">詳細 <span aria-hidden="true">›</span></button>
        ${this._supplementMarkHtml(mark, today)}
      </div>
    `;
  },

  bindCard(state) {
    const card = document.querySelector(".protein-card");
    if (!card) return;
    card.querySelectorAll("[data-protein-action]").forEach((btn) => {
      btn.addEventListener("click", () => this._handleAction(state, btn));
    });
  },

  _handleAction(state, btn) {
    const action = btn.dataset.proteinAction;
    this._fromDetail = false;
    // 画面に出していた日と押した日が違うときは、記録しない（ワンタップの2つ）
    if ((action === "whey-quick" || action === "food-quick") && btn.dataset.date && btn.dataset.date !== todayISODate()) {
      this.showToast("日付が変わりました。何も保存していません。もう一度押してください。");
      return UI.renderHome();
    }
    if (action === "whey") this._openWheyModal(state);
    else if (action === "whey-quick") this._quickAddWhey(state);
    else if (action === "food-quick") this._quickAddFood(state, btn.dataset.foodId);
    else if (action === "food-custom") this._openFoodModal(state);
    else if (action === "add-meal") this._openMealModal(state);
    else if (action === "view-today") this._openTodayListModal(state);
    else if (action === "declare-none" || action === "withdraw-none") this._toggleSupplementMark(state, action, btn.dataset.date);
  },

  // ホエイ: 既定商品を「いつもの量」で1タップ登録（既存の createWheyEntry → upsertProteinEntry の経路）
  _quickAddWhey(state) {
    if (this._isLocked("whey")) return; // 登録直後の誤連打
    const entry = ProteinLogic.createQuickWheyEntry(state, todayISODate());
    if (!entry) {
      this._openWheyModal(state); // 商品が未登録なら、案内を出す
      return;
    }
    this._commitQuick(state, "whey", entry, "いつものプロテイン");
  },

  // 登録食品: 1単位を1タップ登録（従来どおり）
  _quickAddFood(state, foodId) {
    const key = "food:" + foodId;
    if (this._isLocked(key)) return; // 登録直後の誤連打
    const entry = ProteinLogic.createFoodEntry(state, todayISODate(), foodId, 1);
    if (!entry) return;
    this._commitQuick(state, key, entry, entry.sourceName);
  },

  // 保存（既存の upsertProteinEntry → Storage.save。Google Sheets 自動バックアップも、この保存を起点に動く）
  // → 押したボタンの短時間の無効化 → 再描画 → 確認の表示（取り消し付き）
  // 記録を変えて保存する。保存できなければ、操作前の状態（中身・並び）に戻して false を返す。
  // Sheets への送信予約は、保存できたときだけ Storage が行う
  _saveEntries(state, change) {
    const list = state.proteinEntries;
    const order = list.slice();
    const copies = order.map((e) => ({ ...e }));
    change();
    if (Storage.save(state)) return true;
    order.forEach((e, i) => {
      Object.keys(e).forEach((k) => delete e[k]);
      Object.assign(e, copies[i]); // 画面が持っている同じ記録の参照を、そのまま元の値に戻す
    });
    list.length = 0;
    list.push(...order);
    state.proteinEntries = list;
    return false;
  },

  _showSaveError(id, message) {
    const el = document.getElementById(id);
    el.textContent = message;
    el.hidden = false;
  },

  _commitQuick(state, key, entry, label) {
    // 保存できないときは、記録できたように見せない（画面上のデータも元のままにする）
    if (!this._saveEntries(state, () => Storage._upsertById(state.proteinEntries, entry))) {
      this.showToast("保存できませんでした。何も記録していません。画面上部の案内を確認してください。");
      return UI.renderHome();
    }
    // id は「最大値＋1」で採番され、削除された id は、あとの記録に再利用される。取り消しで別の記録を消さないよう、
    // id に加えて、作成時刻（createdAt）も控えて、両方が一致する記録だけを対象にする
    this._lastQuick = { id: entry.id, createdAt: entry.createdAt, label, grams: entry.proteinTotal };
    this._locks[key] = this._now() + this.QUICK_LOCK_MS;
    if (this._lockTimers[key] !== undefined) clearTimeout(this._lockTimers[key]);
    this._lockTimers[key] = setTimeout(() => this._unlock(key), this.QUICK_LOCK_MS);
    UI.renderHome(); // 無効化した状態のボタンで描画される（_isLocked）
    this._showUndoToast(state);
  },

  // 期限が来たボタンだけ、画面を作り直さずに有効へ戻す
  _unlock(key) {
    delete this._locks[key];
    delete this._lockTimers[key];
    document.querySelectorAll('[data-protein-action="whey-quick"], [data-protein-action="food-quick"]').forEach((b) => {
      const k = b.dataset.proteinAction === "whey-quick" ? "whey" : "food:" + b.dataset.foodId;
      if (k === key) b.disabled = false;
    });
    if (key === "mark" && !Storage.readOnly) document.querySelectorAll('[data-protein-action="declare-none"], [data-protein-action="withdraw-none"]').forEach((b) => (b.disabled = false));
  },

  _toastEl() {
    let el = document.getElementById("protein-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "protein-toast";
      el.className = "protein-toast";
      el.setAttribute("role", "status");
      document.body.appendChild(el);
    }
    return el;
  },

  _showUndoToast(state) {
    const last = this._lastQuick;
    if (!last) return;
    this.showToast(`✓ ${last.label} ${fmt(last.grams, 1)}gを追加しました`, () => this._undoLast(state));
  },

  // 画面下の短い知らせ（お通じでも使う）。onUndo があれば「取り消す」を付ける
  showToast(message, onUndo) {
    const el = this._toastEl();
    el.innerHTML = `<span class="protein-toast-msg">${escapeHtml(message)}</span>${onUndo ? '<button class="protein-toast-undo" data-protein-undo>取り消す</button>' : ""}`;
    el.hidden = false;
    if (onUndo) el.querySelector("[data-protein-undo]").addEventListener("click", onUndo);
    if (this._toastTimer !== null) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => this._hideToast(), this.UNDO_VISIBLE_MS);
  },

  _hideToast() {
    if (this._toastTimer !== null) {
      clearTimeout(this._toastTimer);
      this._toastTimer = null;
    }
    const el = document.getElementById("protein-toast");
    if (el) el.hidden = true;
    this._lastQuick = null; // 表示が消えたら、取り消しもできない（記録の削除は「今日の記録を見る」から）
  },

  // 直前に1タップ登録した1件だけを削除する（他の記録には触れない）
  _undoLast(state) {
    const last = this._lastQuick;
    const inDetail = !!document.getElementById("protein-detail");
    if (inDetail && this._now() < this._detailGuardUntil) return; // 「＋1」の二度押しで、追加した直後に消さない
    this._hideToast();
    if (!last) return;
    if (!state.proteinEntries.some((e) => e.id === last.id && e.createdAt === last.createdAt)) return;
    if (!this._saveEntries(state, () => (state.proteinEntries = state.proteinEntries.filter((e) => e.id !== last.id)))) {
      this.showToast("保存できませんでした。取り消していません（記録は残っています）。");
    }
    UI.renderHome();
    if (document.getElementById("protein-detail")) this._openTodayListModal(state); // 「詳細」を開いたままなら一覧も直す
  },

  _noProductModalHtml() {
    return `
      <p class="modal-title">ホエイ商品が未登録です</p>
      <p class="modal-body">ホエイを記録する前に、設定画面でホエイ商品を登録してください。</p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">閉じる</button>
        <button class="btn-primary" data-modal-action="goto-protein-settings">商品を登録する</button>
      </div>`;
  },

  _noFoodModalHtml() {
    return `
      <p class="modal-title">登録食品がありません</p>
      <p class="modal-body">設定画面で登録食品を追加してください。</p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">閉じる</button>
        <button class="btn-primary" data-modal-action="goto-protein-settings">登録する</button>
      </div>`;
  },

  _openWheyModal(state) {
    const active = ProteinLogic.activeProducts(state);
    if (active.length === 0) {
      UI.showModal(this._noProductModalHtml());
      return;
    }
    const def = ProteinLogic.defaultProduct(state);
    const needsSelect = active.length > 1;
    UI.showModal(`
      <p class="modal-title">🥛 ホエイを記録</p>
      ${
        needsSelect
          ? `<label class="form-field">
              <span>商品</span>
              <select id="whey-product-select">
                ${active
                  .map((p) => `<option value="${p.id}" ${p.id === def.id ? "selected" : ""}>${escapeHtml(p.name)}</option>`)
                  .join("")}
              </select>
            </label>`
          : `<p class="modal-body">${escapeHtml(def.name)}</p>`
      }
      <label class="form-field">
        <span>スプーン数</span>
        <input type="number" id="whey-scoops-input" step="0.1" placeholder="例: 3" />
      </label>
      <p class="form-error" id="whey-modal-error" hidden></p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">キャンセル</button>
        <button class="btn-primary" id="whey-confirm-btn">追加</button>
      </div>`);

    document.getElementById("whey-confirm-btn").addEventListener("click", () => {
      const productId = needsSelect ? document.getElementById("whey-product-select").value : def.id;
      const scoops = parseFloat(document.getElementById("whey-scoops-input").value);
      const range = VALIDATION_RANGES.wheyScoops;
      const err = document.getElementById("whey-modal-error");
      if (Number.isNaN(scoops) || scoops < range.min || scoops > range.max) {
        err.textContent = `スプーン数は${range.min}〜${range.max}の範囲で入力してください。`;
        err.hidden = false;
        return;
      }
      const entry = ProteinLogic.createWheyEntry(state, todayISODate(), productId, scoops);
      if (!this._saveEntries(state, () => Storage._upsertById(state.proteinEntries, entry))) {
        return this._showSaveError("whey-modal-error", "保存できませんでした。何も記録していません。画面上部の案内を確認してください。");
      }
      this._afterAdd(state);
    });
  },

  _openFoodModal(state) {
    const active = ProteinLogic.activeFoods(state);
    if (active.length === 0) {
      UI.showModal(this._noFoodModalHtml());
      return;
    }
    UI.showModal(`
      <p class="modal-title">登録食品を追加</p>
      <label class="form-field">
        <span>食品</span>
        <select id="food-select">
          ${active
            .map((f) => `<option value="${f.id}">${escapeHtml(f.name)}（${escapeHtml(f.unit)}あたり${f.proteinPerUnit}g）</option>`)
            .join("")}
        </select>
      </label>
      <label class="form-field">
        <span>数量</span>
        <input type="number" id="food-qty-input" step="0.25" value="1" />
      </label>
      <p class="form-error" id="food-modal-error" hidden></p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">キャンセル</button>
        <button class="btn-primary" id="food-confirm-btn">追加</button>
      </div>`);

    document.getElementById("food-confirm-btn").addEventListener("click", () => {
      const foodId = document.getElementById("food-select").value;
      const qty = parseFloat(document.getElementById("food-qty-input").value);
      const range = VALIDATION_RANGES.foodQty;
      const err = document.getElementById("food-modal-error");
      if (Number.isNaN(qty) || qty < range.min || qty > range.max) {
        err.textContent = `数量は${range.min}〜${range.max}の範囲で入力してください。`;
        err.hidden = false;
        return;
      }
      const entry = ProteinLogic.createFoodEntry(state, todayISODate(), foodId, qty);
      if (!this._saveEntries(state, () => Storage._upsertById(state.proteinEntries, entry))) {
        return this._showSaveError("food-modal-error", "保存できませんでした。何も記録していません。画面上部の案内を確認してください。");
      }
      this._afterAdd(state);
    });
  },

  _openMealModal(state) {
    UI.showModal(`
      <p class="modal-title">食事を追加</p>
      <label class="form-field">
        <span>食事／食品名</span>
        <input type="text" id="meal-name-input" placeholder="例: 鶏むね肉のサラダ" />
      </label>
      <label class="form-field">
        <span>Protein (g)</span>
        <input type="number" id="meal-protein-input" step="0.1" placeholder="例: 25" />
      </label>
      <label class="form-field">
        <span>メモ（任意）</span>
        <input type="text" id="meal-memo-input" />
      </label>
      <p class="form-error" id="meal-modal-error" hidden></p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">キャンセル</button>
        <button class="btn-primary" id="meal-confirm-btn">追加</button>
      </div>`);

    document.getElementById("meal-confirm-btn").addEventListener("click", () => {
      const name = document.getElementById("meal-name-input").value.trim();
      const proteinG = parseFloat(document.getElementById("meal-protein-input").value);
      const memo = document.getElementById("meal-memo-input").value.trim();
      const range = VALIDATION_RANGES.mealProteinG;
      const err = document.getElementById("meal-modal-error");
      if (!name) {
        err.textContent = "食事／食品名を入力してください。";
        err.hidden = false;
        return;
      }
      if (Number.isNaN(proteinG) || proteinG < range.min || proteinG > range.max) {
        err.textContent = `Proteinは${range.min}〜${range.max}gの範囲で入力してください。`;
        err.hidden = false;
        return;
      }
      const entry = ProteinLogic.createMealEntry(todayISODate(), name, proteinG, memo);
      if (!this._saveEntries(state, () => Storage._upsertById(state.proteinEntries, entry))) {
        return this._showSaveError("meal-modal-error", "保存できませんでした。何も記録していません。画面上部の案内を確認してください。");
      }
      this._afterAdd(state);
    });
  },

  _afterAdd(state) {
    UI.hideModal();
    UI.renderHome();
    if (this._fromDetail) this._openTodayListModal(state);
  },

  // 「詳細」：今日の記録（修正・削除）と、HOMEに置かない追加の操作
  _openTodayListModal(state) {
    const entries = state.proteinEntries
      .filter((e) => e.date === todayISODate())
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    UI.showModal(this._todayListHtml(entries, state));
    this._detailGuardUntil = this._now() + this.DETAIL_GUARD_MS;
    this._bindTodayListButtons(state);
  },

  _todayListHtml(entries, state) {
    const foods = state ? ProteinLogic.activeFoods(state) : [];
    const today = todayISODate();
    return `
      <p class="modal-title" id="protein-detail">たんぱく質の記録</p>
      <p class="protein-detail-head">今日の記録</p>
      ${
        entries.length === 0
          ? `<p class="modal-body">まだ記録がありません。</p>`
          : `<ul class="protein-entry-list">
              ${entries
                .map(
                  (e) => `
                <li class="protein-entry-row" data-entry-id="${e.id}">
                  <span class="protein-entry-name">${this._entryLabel(e)}</span>
                  <span class="protein-entry-amount">${fmt(e.proteinTotal, 1)}g</span>
                  <button class="btn-text" data-entry-edit="${e.id}">修正</button>
                  <button class="btn-text" data-entry-delete="${e.id}">削除</button>
                </li>`
                )
                .join("")}
            </ul>`
      }
      ${
        foods.length
          ? `<p class="protein-detail-head">登録食品を1つ追加</p>${foods
              .map(
                (f) =>
                  `<div class="protein-detail-food"><span>${escapeHtml(f.name)}（${f.proteinPerUnit}g）</span><button type="button" class="btn-secondary" data-protein-action="food-quick" data-food-id="${f.id}" data-date="${today}" aria-label="${escapeHtml(f.name)}を1つ記録"${this._isLocked("food:" + f.id) ? " disabled" : ""}>＋1</button></div>`
              )
              .join("")}`
          : ""
      }
      <p class="protein-detail-head">量を指定して追加</p>
      <div class="protein-detail-adds">
        <button type="button" class="btn-secondary" data-protein-detail="whey">スプーン数を指定して追加</button>
        <button type="button" class="btn-secondary" data-protein-detail="food-custom">数量を指定して追加</button>
        <button type="button" class="btn-secondary" data-protein-detail="add-meal">食事を追加</button>
      </div>
      <div class="protein-detail-links">
        <button type="button" class="home-text-link" data-protein-detail="trend">推移は記録タブ ›</button>
        <button type="button" class="home-text-link" data-modal-action="goto-protein-settings">商品・食品の設定 ›</button>
      </div>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">閉じる</button>
      </div>`;
  },

  _handleDetail(state, action) {
    this._fromDetail = true;
    if (action === "whey") this._openWheyModal(state);
    else if (action === "food-custom") this._openFoodModal(state);
    else if (action === "add-meal") this._openMealModal(state);
    else if (action === "trend") {
      UI.hideModal();
      if (typeof HighlightUI !== "undefined") HighlightUI.showDaily();
      UI.switchScreen("records");
      setTimeout(() => {
        const el = document.getElementById("protein-trend-root");
        if (el && el.scrollIntoView) el.scrollIntoView({ block: "start" });
      }, 0);
    }
  },

  _entryLabel(e) {
    if (e.sourceType === "whey") return `🥛 ${escapeHtml(e.sourceName)}（${e.quantity}杯）`;
    if (e.sourceType === "food") return `${escapeHtml(e.sourceName)} ×${e.quantity}`;
    return `🍽 ${escapeHtml(e.sourceName)}`;
  },

  _bindTodayListButtons(state) {
    const root = document.getElementById("modal-root");
    const guarded = () => this._now() < this._detailGuardUntil;
    root.querySelectorAll("[data-protein-detail]").forEach((btn) => btn.addEventListener("click", () => guarded() || this._handleDetail(state, btn.dataset.proteinDetail)));
    root.querySelectorAll("[data-protein-action]").forEach((btn) =>
      btn.addEventListener("click", () => {
        if (btn.disabled || guarded()) return;
        this._handleAction(state, btn);
        this._openTodayListModal(state);
      })
    );
    root.querySelectorAll("[data-entry-edit]").forEach((btn) => {
      btn.addEventListener("click", () => guarded() || this._openEditModal(state, parseInt(btn.dataset.entryEdit, 10)));
    });
    root.querySelectorAll("[data-entry-delete]").forEach((btn) => {
      btn.addEventListener("click", () => guarded() || this._confirmDelete(state, parseInt(btn.dataset.entryDelete, 10)));
    });
  },

  _confirmDelete(state, entryId) {
    const entry = state.proteinEntries.find((e) => e.id === entryId);
    if (!entry) return this._openTodayListModal(state);
    const createdAt = entry.createdAt; // id は削除後に再利用されるので、作成時刻も照合する
    UI.showModal(`
      <p class="modal-title">この記録を削除しますか</p>
      <p class="modal-body">${this._entryLabel(entry)}　${fmt(entry.proteinTotal, 1)}g</p>
      <p class="form-error" id="delete-modal-error" hidden></p>
      <div class="modal-actions">
        <button class="btn-secondary" id="delete-cancel-btn">やめる</button>
        <button class="btn-primary" id="delete-confirm-btn">削除する</button>
      </div>`);
    const readyAt = this._now() + this.DETAIL_GUARD_MS; // 「削除」の二度押しで、そのまま確定しない
    document.getElementById("delete-cancel-btn").addEventListener("click", () => this._openTodayListModal(state));
    document.getElementById("delete-confirm-btn").addEventListener("click", () => {
      if (this._now() < readyAt) return;
      if (state.proteinEntries.some((e) => e.id === entryId && e.createdAt === createdAt)) {
        const ok = this._saveEntries(state, () => (state.proteinEntries = state.proteinEntries.filter((e) => e.id !== entryId)));
        if (!ok) return this._showSaveError("delete-modal-error", "保存できませんでした。記録は削除していません。画面上部の案内を確認してください。");
        UI.renderHome();
      }
      this._openTodayListModal(state);
    });
  },

  _openEditModal(state, entryId) {
    const entry = state.proteinEntries.find((e) => e.id === entryId);
    if (!entry) return;
    if (entry.sourceType === "whey") this._openEditWheyModal(state, entry);
    else if (entry.sourceType === "food") this._openEditFoodModal(state, entry);
    else this._openEditMealModal(state, entry);
  },

  _openEditWheyModal(state, entry) {
    UI.showModal(`
      <p class="modal-title">ホエイの記録を修正</p>
      <p class="modal-body">${escapeHtml(entry.sourceName)}（記録時点の商品名）</p>
      <label class="form-field">
        <span>スプーン数</span>
        <input type="number" id="edit-scoops-input" step="0.1" value="${entry.quantity}" />
      </label>
      <p class="form-error" id="edit-modal-error" hidden></p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">キャンセル</button>
        <button class="btn-primary" id="edit-confirm-btn">保存</button>
      </div>`);
    document.getElementById("edit-confirm-btn").addEventListener("click", () => {
      const scoops = parseFloat(document.getElementById("edit-scoops-input").value);
      const range = ProteinLogic.wheyEditRange(); // 規定量が10を超える商品の記録も、編集できる範囲
      const err = document.getElementById("edit-modal-error");
      if (Number.isNaN(scoops) || scoops < range.min || scoops > range.max) {
        err.textContent = `スプーン数は${range.min}〜${range.max}の範囲で入力してください。`;
        err.hidden = false;
        return;
      }
      const ok = this._saveEntries(state, () => {
        entry.quantity = scoops;
        entry.proteinTotal = ProteinLogic.recalcEntryTotal(entry);
        Storage._upsertById(state.proteinEntries, entry);
      });
      if (!ok) return this._showSaveError("edit-modal-error", "保存できませんでした。記録は修正前のままです。画面上部の案内を確認してください。");
      UI.renderHome();
      this._openTodayListModal(state);
    });
  },

  _openEditFoodModal(state, entry) {
    UI.showModal(`
      <p class="modal-title">登録食品の記録を修正</p>
      <p class="modal-body">${escapeHtml(entry.sourceName)}（記録時点の食品名）</p>
      <label class="form-field">
        <span>数量</span>
        <input type="number" id="edit-qty-input" step="0.25" value="${entry.quantity}" />
      </label>
      <p class="form-error" id="edit-modal-error" hidden></p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">キャンセル</button>
        <button class="btn-primary" id="edit-confirm-btn">保存</button>
      </div>`);
    document.getElementById("edit-confirm-btn").addEventListener("click", () => {
      const qty = parseFloat(document.getElementById("edit-qty-input").value);
      const range = VALIDATION_RANGES.foodQty;
      const err = document.getElementById("edit-modal-error");
      if (Number.isNaN(qty) || qty < range.min || qty > range.max) {
        err.textContent = `数量は${range.min}〜${range.max}の範囲で入力してください。`;
        err.hidden = false;
        return;
      }
      const ok = this._saveEntries(state, () => {
        entry.quantity = qty;
        entry.proteinTotal = ProteinLogic.recalcEntryTotal(entry);
        Storage._upsertById(state.proteinEntries, entry);
      });
      if (!ok) return this._showSaveError("edit-modal-error", "保存できませんでした。記録は修正前のままです。画面上部の案内を確認してください。");
      UI.renderHome();
      this._openTodayListModal(state);
    });
  },

  _openEditMealModal(state, entry) {
    UI.showModal(`
      <p class="modal-title">食事の記録を修正</p>
      <label class="form-field">
        <span>食事／食品名</span>
        <input type="text" id="edit-meal-name" value="${escapeHtml(entry.sourceName || "")}" />
      </label>
      <label class="form-field">
        <span>Protein (g)</span>
        <input type="number" id="edit-meal-protein" step="0.1" value="${entry.proteinTotal}" />
      </label>
      <label class="form-field">
        <span>メモ（任意）</span>
        <input type="text" id="edit-meal-memo" value="${escapeHtml(entry.memo || "")}" />
      </label>
      <p class="form-error" id="edit-modal-error" hidden></p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="close-generic">キャンセル</button>
        <button class="btn-primary" id="edit-confirm-btn">保存</button>
      </div>`);
    document.getElementById("edit-confirm-btn").addEventListener("click", () => {
      const name = document.getElementById("edit-meal-name").value.trim();
      const proteinG = parseFloat(document.getElementById("edit-meal-protein").value);
      const memo = document.getElementById("edit-meal-memo").value.trim();
      const range = VALIDATION_RANGES.mealProteinG;
      const err = document.getElementById("edit-modal-error");
      if (!name) {
        err.textContent = "食事／食品名を入力してください。";
        err.hidden = false;
        return;
      }
      if (Number.isNaN(proteinG) || proteinG < range.min || proteinG > range.max) {
        err.textContent = `Proteinは${range.min}〜${range.max}gの範囲で入力してください。`;
        err.hidden = false;
        return;
      }
      const ok = this._saveEntries(state, () => {
        entry.sourceName = name;
        entry.memo = memo;
        entry.proteinTotal = Calc.round1(proteinG);
        Storage._upsertById(state.proteinEntries, entry);
      });
      if (!ok) return this._showSaveError("edit-modal-error", "保存できませんでした。記録は修正前のままです。画面上部の案内を確認してください。");
      UI.renderHome();
      this._openTodayListModal(state);
    });
  },
};

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
