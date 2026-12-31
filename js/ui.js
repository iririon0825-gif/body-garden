// Body Garden — 画面レンダリング・画面遷移・モーダル基盤
// Tonight Garden の data-screen 属性パターンを踏襲（ハッシュルーティングなし）。

const SCREENS = ["home", "records", "injection", "composition", "settings"];
// ナビゲーションには出さないが switchScreen で遷移しうる内部画面
const INTERNAL_SCREENS = ["maintenance-prep", "skin", "care", "health"];

const UI = {
  state: null,
  graphRange: "30", // 体重グラフの表示期間: "7" | "30" | "all"
  _modalQueue: [],

  init(state) {
    this.state = state;
    this.bindNav();
    this.bindModalRoot();
    this.hydrateLineIcons();
    this.switchScreen(state.ui.lastScreen || "home");
  },

  // data-line-icon付きの静的プレースホルダ（Bottom Nav・体組成見出し等）へ
  // 線アイコンSVGを差し込む。動的に再描画されるカード見出し側は各自lineIcon()を呼ぶ
  hydrateLineIcons(root) {
    (root || document).querySelectorAll("[data-line-icon]").forEach((el) => {
      el.innerHTML = Icons.svg(el.dataset.lineIcon, el.dataset.iconClass || "title-icon-svg");
    });
  },

  // カード見出し用の線アイコンSVGを返す（達成エンブレム等の丸角タイルPNGとは別系統）
  lineIcon(name, className) {
    return Icons.svg(name, className || "title-icon-svg");
  },

  bindNav() {
    document.querySelectorAll("[data-nav-target]").forEach((btn) => {
      btn.addEventListener("click", () => this.switchScreen(btn.dataset.navTarget));
    });
  },

  switchScreen(screenName) {
    if (![...SCREENS, ...INTERNAL_SCREENS].includes(screenName)) screenName = "home";
    // 肌の画面を離れるとき、一時表示のスクショを手放す（入力途中の内容は残す）
    if (screenName !== "skin" && typeof SkinUI !== "undefined") SkinUI.leave();
    document.querySelectorAll("[data-screen]").forEach((el) => {
      el.hidden = el.dataset.screen !== screenName;
    });
    // 肌の画面は記録タブの中の画面なので、下のメニューは「記録」を選んだ状態にする
    const navTarget = screenName === "skin" || screenName === "care" ? "records" : screenName === "health" ? "home" : screenName;
    document.querySelectorAll("[data-nav-target]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.navTarget === navTarget);
    });
    if (SCREENS.includes(screenName)) {
      this.state.ui.lastScreen = screenName;
      Storage.save(this.state);
    }
    this.renderScreen(screenName);
  },

  renderScreen(screenName) {
    if (screenName === "home") this.renderHome();
    if (screenName === "settings") {
      SettingsUI.render(this.state);
      if (typeof CsvUI !== "undefined") CsvUI.render(this.state);
    }
    if (screenName === "records") {
      // 記録タブ上部の切替「毎日の記録／週刊／月刊」（週刊・月刊のときは、毎日の記録の4カードを隠して描かない）
      if (typeof HighlightUI !== "undefined") HighlightUI.render(this.state);
      if (typeof HighlightUI === "undefined" || HighlightUI.isDaily()) this.renderRecordsDaily();
    }
    if (screenName === "injection" && typeof InjectionUI !== "undefined") InjectionUI.render(this.state);
    if (screenName === "maintenance-prep") this.renderMaintenancePrep();
    if (screenName === "skin" && typeof SkinUI !== "undefined") SkinUI.renderScreen(this.state);
    if (screenName === "care" && typeof CareUI !== "undefined") CareUI.renderScreen(this.state);
    if (screenName === "health" && typeof HealthUI !== "undefined") HealthUI.renderScreen();
    if (screenName === "composition" && typeof CompositionUI !== "undefined") CompositionUI.render(this.state);
  },

  // 記録タブの「毎日の記録」（これまでの記録タブそのまま）
  renderRecordsDaily() {
    RecordsUI.render(this.state);
    if (typeof ProteinTrendUI !== "undefined") ProteinTrendUI.render(this.state);
    if (typeof CycleUI !== "undefined") CycleUI.render(this.state);
    if (typeof ConditionUI !== "undefined") ConditionUI.renderDetail(this.state);
    if (typeof BowelUI !== "undefined") BowelUI.renderRecords(this.state);
    if (typeof SkinUI !== "undefined") SkinUI.renderRecords(this.state);
    if (typeof CareUI !== "undefined") CareUI.renderRecords(this.state);
    if (typeof PlacentaUI !== "undefined") PlacentaUI.renderRecords(this.state);
  },

  // ============ モーダル基盤 ============
  bindModalRoot() {
    const root = document.getElementById("modal-root");
    root.addEventListener("click", (e) => {
      if (e.target === root) return; // オーバーレイ自体のクリックでは閉じない（明示的な操作を必須にする）
      const actionEl = e.target.closest("[data-modal-action]");
      if (actionEl) this._handleModalAction(actionEl.dataset.modalAction);
    });
  },

  showModal(html) {
    const root = document.getElementById("modal-root");
    root.innerHTML = `<div class="modal-overlay"><div class="modal-card">${html}</div></div>`;
    root.hidden = false;
  },

  hideModal() {
    const root = document.getElementById("modal-root");
    root.hidden = true;
    root.innerHTML = "";
  },

  // 体重保存後に呼ぶ。ガードレールのモーダルキューを積んで先頭を表示する
  enqueueGuardrailModals(modals, record) {
    this._pendingRecord = record;
    this._modalQueue = modals.slice();
    this._showNextModal();
  },

  _showNextModal() {
    const next = this._modalQueue.shift();
    if (!next) {
      this.hideModal();
      return;
    }
    if (next.type === "bmi21Alert") this.showModal(this._bmi21ModalHtml());
    if (next.type === "bmi20Alert") this.showModal(this._bmi20ModalHtml());
  },

  // 目標・モード・案内の確認を保存する。失敗したら元に戻して知らせる（案内は次の機会にまた出る）
  _commit(mutate) {
    if (Logic.saveOrRevert(this.state, mutate)) return true;
    this._modalQueue = [];
    this.showModal(`
      <p class="modal-title">保存できませんでした</p>
      <p class="modal-body">保存に失敗したため、何も変更していません。画面上部の案内を確認してください。</p>
      <div class="modal-actions"><button class="btn-primary" data-modal-action="close-generic">閉じる</button></div>`);
    return false;
  },

  _handleModalAction(action) {
    const record = this._pendingRecord;
    if (action === "bmi21-later") {
      if (!this._commit(() => Logic.resolveBmi21Alert(this.state, record, "later"))) return;
      this._showNextModal();
    } else if (action === "bmi21-view") {
      if (!this._commit(() => Logic.resolveBmi21Alert(this.state, record, "viewPrep"))) return;
      this._modalQueue = []; // 説明画面へ移るため残りのキューは打ち切る
      this.hideModal();
      this.switchScreen("maintenance-prep");
    } else if (action === "bmi20-close") {
      if (!this._commit(() => Logic.resolveBmi20Alert(this.state, "close"))) return;
      this._showNextModal();
    } else if (action === "bmi20-view") {
      if (!this._commit(() => Logic.resolveBmi20Alert(this.state, "viewPrep"))) return;
      this._modalQueue = [];
      this.hideModal();
      this.switchScreen("maintenance-prep");
    } else if (action === "goal-choice-next") {
      Logic.resolveGoalChoice(this.state, this._pendingGoalKey, "nextGoal");
      Storage.save(this.state);
      this.hideModal();
      this.renderHome();
    } else if (action === "goal-choice-maintain") {
      Logic.resolveGoalChoice(this.state, this._pendingGoalKey, "maintain");
      Storage.save(this.state);
      this.hideModal();
      this.renderHome();
    } else if (action === "profile-confirm-yes") {
      this.hideModal();
      if (this._pendingProfileConfirm) this._pendingProfileConfirm();
    } else if (action === "profile-confirm-no") {
      this.hideModal();
      SettingsUI.render(this.state); // 入力を編集前の状態に戻す
    } else if (action === "close-generic") {
      this.hideModal();
    } else if (action === "goto-protein-settings") {
      this.hideModal();
      this.switchScreen("settings");
    }
  },

  _bmi21ModalHtml() {
    return `
      <p class="modal-title">🌿 そろそろ、減らすより整える頃かも。</p>
      <p class="modal-body">
        BMIが21に達しました。<br />
        下限ライン（BMI20）が近づいています。<br />
        リバウンド対策をはじめましょう！
      </p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="bmi21-later">あとで</button>
        <button class="btn-primary" data-modal-action="bmi21-view">リバウンド対策を見る</button>
      </div>`;
  },

  _bmi20ModalHtml() {
    return `
      <p class="modal-title">LOWER LINE</p>
      <p class="modal-body">
        下限ライン（BMI20）に到達しました。<br /><br />
        Body Gardenでは、これ以上の減量を新しい目標として扱いません。<br />
        現在の体重・体調を確認しながら、維持するフェーズを意識しましょう。
      </p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="bmi20-close">閉じる</button>
        <button class="btn-primary" data-modal-action="bmi20-view">維持について見る</button>
      </div>`;
  },

  // Settings画面から呼ぶ：身長/開始日/開始体重の変更確認
  confirmProfileChange(onConfirm, body = "開始条件を変更すると、これまでの表示値も再計算されます。", title = "開始条件の変更") {
    this._pendingProfileConfirm = onConfirm;
    this.showModal(`
      <p class="modal-title">${title}</p>
      <p class="modal-body">${body}</p>
      <div class="modal-actions">
        <button class="btn-secondary" data-modal-action="profile-confirm-no">キャンセル</button>
        <button class="btn-primary" data-modal-action="profile-confirm-yes">変更する</button>
      </div>`);
  },

  // カードタイトル用のアイコン。sizeClassに"title-icon-lg"を渡すと主要状態表示サイズになる。
  // 正式アセット未配置時は絵文字にフォールバックする
  titleIcon(assetKey, fallbackEmoji, sizeClass) {
    const src = IMAGE_ASSETS[assetKey];
    const cls = sizeClass ? ` ${sizeClass}` : "";
    const fallback = fallbackEmoji ? `this.outerHTML='${fallbackEmoji}\\u00A0'` : "this.remove()";
    return `<img class="title-icon${cls}" src="${src}" alt="" onerror="${fallback}" />`;
  },

  brandIcon() {
    const src = IMAGE_ASSETS.brandSymbol;
    return `<img class="brand-icon" src="${src}" alt="" onerror="this.remove()" />`;
  },

  // src画像が読み込めない場合（placeholder未配置時）はCSSグラデーションのfallbackを表示する
  imageWithFallback(assetKey, altText, extraClass) {
    const src = IMAGE_ASSETS[assetKey];
    const cls = extraClass ? ` ${extraClass}` : "";
    return `
      <div class="bg-image-slot${cls}" data-asset="${assetKey}">
        <img src="${src}" alt="${altText}" loading="lazy"
             onerror="this.closest('.bg-image-slot').classList.add('is-fallback')" />
        <div class="bg-image-fallback" aria-hidden="true"></div>
      </div>`;
  },

  // Hero写真：モバイルは縦長(hero-morning.webp 4:5)、デスクトップは横長
  // (hero-morning-desktop.png 3:2)を<picture>で出し分ける。どちらも主被写体を
  // 切り落とさないよう、実画像の縦横比に合わせたaspect-ratioをCSS側で対応させる
  heroImageHtml() {
    const mobileSrc = IMAGE_ASSETS.heroMorning;
    const desktopSrc = IMAGE_ASSETS.heroMorningDesktop;
    return `
      <div class="bg-image-slot hero-slot" data-asset="heroMorning">
        <picture>
          <source media="(min-width: 700px)" srcset="${desktopSrc}" />
          <img src="${mobileSrc}" alt="" loading="lazy"
               onerror="this.closest('.bg-image-slot').classList.add('is-fallback')" />
        </picture>
        <div class="bg-image-fallback" aria-hidden="true"></div>
      </div>`;
  },

  // ============ HOME ============
  renderHome() {
    const el = document.querySelector('[data-screen="home"]');
    const { profile, goals, dailyRecords } = this.state;

    const latest = Calc.latestWeightRecord(dailyRecords);
    const currentWeight = latest ? latest.weight : profile.startWeight;
    const currentBmi = Calc.bmi(currentWeight, profile.heightCm);
    const changeKg = Calc.changeKg(currentWeight, profile.startWeight);
    const changePct = Calc.changePct(currentWeight, profile.startWeight);
    // HOMEの「利用開始○日目」は profile.startDate（Body Gardenの利用開始日）基準。マンジャロの初回投与日
    // （注射履歴から導出。注射タブに表示）とは別の概念で、混同しない
    const elapsedDays = Calc.elapsedDays(profile.startDate);

    const activeGoal = goals.activeGoal === 2 && goals.goal2 ? goals.goal2 : goals.goal1;
    const goalWeight = Calc.goalToWeightKg(activeGoal, profile.heightCm);
    const remaining = Calc.remainingToGoalKg(currentWeight, goalWeight);
    const isBelowLowerLine = currentBmi != null && currentBmi <= profile.bmiLowerLine;

    // 表示専用の進捗率（開始→目標の距離に対する現在地）。BMI/Goal判定ロジックには使わない
    let progressPct = 0;
    if (goalWeight != null && profile.startWeight !== goalWeight) {
      progressPct = ((profile.startWeight - currentWeight) / (profile.startWeight - goalWeight)) * 100;
      progressPct = Math.max(0, Math.min(100, progressPct));
    }

    // 375px比較試作用の切替（URLクエリ）。採用確定後に撤去する。
    //   ?palette=a|b 配色 / ?bg=magic|magic2|page|fixed|top 背景方式
    //   bg=magic（既定・新背景v3の仮配置。正式採用前）／magic2=v2背景／page・fixed・top=旧背景
    // HOME人物（yuraRi）：端末ローカル日時の曜日だけで画像を切り替える（記録内容による切替はしない）。
    // 毎回のrenderHome呼び出しで都度評価するため、日付をまたいだ再描画（ConditionUI.watchDateの仕組み）で
    // 自然に更新される。新たな常駐タイマーは追加しない
    const weekday = new Date().getDay();
    const heroPersonSrc = weekdayCharacterImage(weekday);
    const isWednesday = weekday === 3; // 水曜日画像にはエニシャが含まれるため、別のエニシャを二重に出さない

    const q = new URLSearchParams(location.search);
    el.dataset.palette = q.get("palette") === "b" ? "b" : "a";
    el.dataset.bg = ["magic2", "page", "fixed", "top"].includes(q.get("bg")) ? q.get("bg") : "magic";
    const hasWeightRecords = dailyRecords.some((r) => r.weight != null);
    // 完成モック右上の日付表示（375px夜景のみ表示）。表示専用で保存データには関与しない
    const now = new Date();
    const todayLabel = `${now.getFullYear()}.${now.getMonth() + 1}.${now.getDate()} (${"日月火水木金土"[now.getDay()]})`;

    el.innerHTML = `
      <div class="home-bg" aria-hidden="true"></div>
      <div class="hero-section">
        <div class="hero-main">
          <div class="home-title-bar">${this.brandIcon()}<span class="home-title-text"><span class="ttl-up">BODY GARDEN</span><span class="ttl-mix">Body Garden</span></span></div>
          <p class="home-tagline">整える、続ける、好きになる</p>
          <section class="card hero-stat-card">
            <img class="hero-bouquet" src="${IMAGE_ASSETS.decoWeightBouquet}" alt="" onerror="this.remove()" />
            <p class="hero-day-line">利用開始<strong>${elapsedDays ?? "—"}</strong>日目</p>
            <div class="hero-weight-row">
              <p class="current-weight">${fmt(currentWeight, 2)}<span class="unit">kg</span></p>
              <span class="hero-change-badge">${signedFmt(changeKg, 2)}kg<small>(${signedFmt(changePct, 1)}%)</small></span>
            </div>
            <div class="hero-progress-track">
              <div class="hero-progress-bar"><div class="hero-progress-fill" style="width:${progressPct}%"></div></div>
              <span class="hero-goal-bubble">目標 ${fmt(goalWeight, 2)}kg</span>
            </div>
            ${
              isBelowLowerLine
                ? `<p class="lower-line-badge">${this.titleIcon("iconLowerLine", "🪴", "title-icon-lg")}LOWER LINE 到達中 — 維持を意識するフェーズです</p>`
                : `<p class="remaining-line">目標まで ${remaining != null ? fmt(Math.abs(remaining), 1) + "kg" : "—"}</p>`
            }
            <div class="stat-row stat-row-mini">
              <div class="stat"><span class="stat-label">BMI</span><span class="stat-value">${fmt(currentBmi, 1)}</span></div>
              <div class="stat"><span class="stat-label">体重変化</span><span class="stat-value">${signedFmt(changeKg, 2)}kg</span></div>
              <div class="stat"><span class="stat-label">経過日数</span><span class="stat-value">${elapsedDays ?? "—"}日</span></div>
            </div>
          </section>
        </div>
        <img class="hero-person" src="${heroPersonSrc}" alt="" onerror="this.onerror=null;this.src='${IMAGE_ASSETS.decoYurariFigure}';" />
        ${isWednesday ? "" : `<img class="hero-enisha" src="${IMAGE_ASSETS.decoEnisha}" alt="" onerror="this.remove()" />`}
        <div class="home-date"><span class="hd-date">${todayLabel}</span><span class="hd-sub">今日も、わたしのペースで</span></div>
      </div>

      ${this._goalAchievementBannerHtml()}

      <section class="card graph-card${hasWeightRecords ? "" : " graph-card--empty"}">
        <div class="graph-head">
          <p class="card-title">${this.lineIcon("trend")}体重グラフ</p>
          <div class="chart-range-tabs" role="group" aria-label="表示期間">
            ${[["7", "7日"], ["30", "30日"], ["all", "全期間"]]
              .map(([v, label]) => `<button type="button" data-graph-range="${v}" class="${this.graphRange === v ? "is-active" : ""}">${label}</button>`)
              .join("")}
          </div>
        </div>
        <div class="chart-tools" id="chart-weight-home-tools"></div>
        <div class="chart-wrap chart-wrap-lg">
          <canvas id="chart-weight-home" height="240"></canvas>
          <p class="chart-empty-msg" id="chart-weight-home-empty">体重を記録するとグラフが表示されます</p>
        </div>
        <div class="chart-legend" id="chart-weight-home-legend"></div>
        <div class="chart-extra" id="chart-weight-home-extra"></div>
      </section>

      <div class="home-lower">
        <div class="home-col">
          <section class="card condition-card">
            ${typeof ConditionUI !== "undefined" ? ConditionUI.homeCardInnerHtml(this.state) : `<p class="card-title">${this.lineIcon("condition")}今日の体調・副作用</p>`}
          </section>

          <section class="card injection-card">
            <img class="injection-vase" src="${IMAGE_ASSETS.decoInjectionVase}" alt="" onerror="this.remove()" />
            <p class="card-title" role="heading" aria-level="2">${this.lineIcon("injection")}<span class="t-en">NEXT INJECTION</span><span class="t-jp">次回の注射</span></p>
            ${typeof InjectionUI !== "undefined" ? InjectionUI.homeCardInnerHtml(this.state) : ""}
            ${typeof InjectionDoneUI !== "undefined" ? InjectionDoneUI.cardInnerHtml(this.state) : ""}
          </section>

          ${this._goalStatusCardHtml()}
        </div>

        <div class="home-col">
          <section class="card protein-card">
            ${ProteinHomeUI.cardInnerHtml(this.state)}
          </section>
          ${typeof PlacentaUI !== "undefined" ? `<section class="card placenta-card">${PlacentaUI.cardInnerHtml(this.state)}</section>` : ""}
          ${this._skinHomeCardHtml()}
          ${typeof CycleHomeUI !== "undefined" ? `<section class="card cycle-home-card">${CycleHomeUI.cardInnerHtml(this.state)}</section>` : ""}
          ${typeof HealthUI !== "undefined" ? HealthUI.homeCardHtml() : ""}
        </div>
      </div>
    `;

    Charts.renderWeightChart("chart-weight-home", this.state, this.graphRange);
    this._bindGraphRange();
    this._bindAchievementBannerButtons();
    ProteinHomeUI.bindCard(this.state);
    if (typeof InjectionUI !== "undefined") InjectionUI.bindHomeCard();
    if (typeof InjectionDoneUI !== "undefined") InjectionDoneUI.bindCard(this.state);
    if (typeof ConditionUI !== "undefined") ConditionUI.bindHomeCard();
    if (typeof PlacentaUI !== "undefined") PlacentaUI.bindCard(this.state);
    this._bindSkinHomeCard(el);
    if (typeof HealthUI !== "undefined") el.querySelectorAll("[data-health-open]").forEach((b) => b.addEventListener("click", () => HealthUI.open()));
    if (typeof CycleHomeUI !== "undefined") CycleHomeUI.bindCard(this.state);
    if (typeof HomeNotice !== "undefined") HomeNotice.update(); // v35.4: 異常があるときだけ、最上部に知らせを足す
  },

  // v36.6: HOME の肌の記録の入口（値は出さない。記録タブのカードと同じ入口を使う）
  _skinHomeCardHtml() {
    if (typeof SkinUI === "undefined") return "";
    return `<section class="card skin-home-card">
            <p class="card-title">${this.lineIcon("trend")}肌の記録</p>
            <button type="button" class="cycle-home-btn" data-home-skin${Storage.readOnly ? " disabled" : ""}>記録する</button>
          </section>`;
  },

  _bindSkinHomeCard(el) {
    if (typeof SkinUI === "undefined" || !el.querySelectorAll) return;
    el.querySelectorAll("[data-home-skin]").forEach((b) => b.addEventListener("click", () => SkinUI.open("input")));
  },

  // 体重グラフの表示期間切替。状態はメモリ上のみ（保存データには書かない）
  _bindGraphRange() {
    const tabs = document.querySelectorAll("[data-graph-range]");
    tabs.forEach((btn) => {
      btn.addEventListener("click", () => {
        this.graphRange = btn.dataset.graphRange;
        tabs.forEach((b) => b.classList.toggle("is-active", b === btn));
        Charts.renderWeightChart("chart-weight-home", this.state, this.graphRange);
      });
    });
  },

  _goalStatusCardHtml() {
    const { profile, goals, dailyRecords } = this.state;
    const modeLabel = { reduction: "減量中", maintenancePrep: "維持準備中", maintenance: "維持モード" }[goals.mode] || "";
    const goalKey = goals.activeGoal === 2 && goals.goal2 ? "goal2" : "goal1";
    const activeGoal = goals[goalKey];
    const goalWeight = Calc.goalToWeightKg(activeGoal, profile.heightCm);
    const latest = Calc.latestWeightRecord(dailyRecords);
    const currentWeight = latest ? latest.weight : profile.startWeight;
    const remaining = Calc.remainingToGoalKg(currentWeight, goalWeight);
    return `
      <section class="card goal-status-card">
        <p class="card-title" role="heading" aria-level="2">${this.lineIcon("goal")}${goalKey === "goal2" ? "Goal 2" : "Goal 1"} / モード</p>
        <p class="goal-status-mode">${modeLabel}</p>
        <p class="goal-status-detail">目標 ${fmt(goalWeight, 2)}kg ／ 残り ${remaining != null ? fmt(Math.abs(remaining), 1) + "kg" : "—"}</p>
      </section>`;
  },

  _goalAchievementBannerHtml() {
    const { goals } = this.state;
    for (const goalKey of ["goal1", "goal2"]) {
      const goal = goals[goalKey];
      if (goal && goal.achievedAt && !goal.postAchievementChoice) {
        const hasNextGoal = goalKey === "goal1" && !!goals.goal2;
        const goalIconKey = goalKey === "goal1" ? "iconGoal1" : "iconGoal2";
        return `
          <section class="card achievement-banner" data-goal-key="${goalKey}">
            <p class="achievement-title">${this.titleIcon(goalIconKey, "🌸", "title-icon-lg")}${goalKey === "goal1" ? "Goal 1" : "Goal 2"} 達成</p>
            <p class="achievement-sub">${goal.achievedAt}に到達しました。次はどうしますか？</p>
            <div class="achievement-actions">
              ${hasNextGoal ? `<button class="btn-primary" data-achievement-action="nextGoal">次の目標へ進む</button>` : ""}
              <button class="btn-secondary" data-achievement-action="maintain">現在の体重を維持する</button>
            </div>
          </section>`;
      }
    }
    return "";
  },

  _bindAchievementBannerButtons() {
    const banner = document.querySelector(".achievement-banner");
    if (!banner) return;
    const goalKey = banner.dataset.goalKey;
    banner.querySelectorAll("[data-achievement-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const choice = btn.dataset.achievementAction === "nextGoal" ? "nextGoal" : "maintain";
        this._commit(() => Logic.resolveGoalChoice(this.state, goalKey, choice));
        this.renderHome();
      });
    });
  },

  // ============ 維持準備画面 ============
  renderMaintenancePrep() {
    const el = document.getElementById("maintenance-prep-root");
    const reasonLabel = { bmi21: "BMI21到達", bmi20: "BMI20 LOWER LINE到達", goalChoice: "Goal達成" }[
      this.state.goals.maintenanceReason
    ] || "";
    const alreadyMaintaining = this.state.goals.mode === "maintenance";

    el.innerHTML = `
      <div class="card">
        <button class="btn-text" data-maintenance-action="back">← HOMEに戻る</button>
        <p class="card-title">${this.titleIcon("iconMaintenance", "🌿", "title-icon-lg")}維持準備</p>
        ${reasonLabel ? `<p class="maintenance-reason">きっかけ：${reasonLabel}</p>` : ""}
        <ul class="maintenance-list">
          <li>これ以上減らすことだけを目的にしません</li>
          <li>体重の維持を意識して記録を続けます</li>
          <li>タンパク質摂取は引き続き記録します</li>
          <li>体組成の変化も見ていきます</li>
          <li>体調の変化に注意します</li>
          <li>必要なら注射記録も継続します</li>
        </ul>
        ${
          alreadyMaintaining
            ? `<p class="maintenance-status">現在、維持モードです。</p>`
            : `<button class="btn-primary" data-maintenance-action="confirm">維持モードへ切り替える</button>`
        }
      </div>`;

    el.querySelectorAll("[data-maintenance-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.maintenanceAction === "confirm") {
          this._commit(() => Logic.confirmMaintenanceMode(this.state));
          this.renderMaintenancePrep();
        } else {
          this.switchScreen("home");
        }
      });
    });
  },
};

function fmt(value, digits) {
  if (value == null || Number.isNaN(value)) return "—";
  return value.toFixed(digits);
}

function signedFmt(value, digits) {
  if (value == null || Number.isNaN(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)}`;
}
