// Body Garden — Goal達成判定・BMIガードレール判定
// 体重保存のたびにafterWeightSave()を呼び、表示すべきモーダルのキューを受け取る。
// 判定に伴うstateの更新（achievedAt等）はここで行うが、永続化(Storage.save)は
// 呼び出し側の責務とする。

const Logic = {
  // 戻り値: [{ type: 'bmi21Alert' } | { type: 'bmi20Alert' }]
  // Goal達成はブロッキングモーダルにしない（HOME上のバナーで表示する方針のため）。
  // ここではachievedAt等のstate更新のみ行い、表示はrenderHome側がgoal.achievedAt &&
  // !goal.postAchievementChoiceを見て判断する。
  afterWeightSave(state, record) {
    const modals = [];
    if (record.weight == null) return modals;

    const { profile, goals, guardrails } = state;
    const currentWeight = record.weight;

    const goalKey = goals.activeGoal === 2 ? "goal2" : "goal1";
    const goal = goals[goalKey];
    // 目標を変えた日より前の日付の記録では、新しい目標の達成にしない
    const beforeTarget = goal && goal.targetSetOn && record.date < goal.targetSetOn;
    if (goal && !goal.achievedAt && !beforeTarget && Calc.isGoalAchieved(currentWeight, goal, profile.heightCm)) {
      goal.achievedAt = record.date;
      goals.goalHistory.push({
        id: nextSequentialId(goals.goalHistory),
        timestamp: new Date().toISOString(),
        type: "achieved",
        goalKey,
        // 達成したときの目標値を残す（後で目標を変えても分かるように）
        detail: { date: record.date, weight: currentWeight, targetType: goal.type, targetValue: goal.value, targetWeightKg: this.targetKg(goal, profile.heightCm) },
      });
    }

    const currentBmi = Calc.bmi(currentWeight, profile.heightCm);
    if (currentBmi == null) return modals;

    if (
      goals.mode === "reduction" &&
      currentBmi <= profile.bmiMaintenanceAlert &&
      guardrails.bmi21.acknowledgedForDate !== record.date
    ) {
      modals.push({ type: "bmi21Alert" });
    }

    if (currentBmi <= profile.bmiLowerLine && !guardrails.bmi20.acknowledgedAt) {
      modals.push({ type: "bmi20Alert" });
    }

    return modals;
  },

  // BMI21アラートを閉じる。choice: 'later' | 'viewPrep'
  resolveBmi21Alert(state, record, choice) {
    state.guardrails.bmi21.acknowledgedForDate = record.date;
    if (choice === "viewPrep") {
      this._enterMaintenancePrep(state, "bmi21");
    }
  },

  // BMI20アラートを閉じる。choice: 'viewPrep' | 'close'
  resolveBmi20Alert(state, choice) {
    state.guardrails.bmi20.acknowledgedAt = new Date().toISOString();
    if (choice === "viewPrep") {
      this._enterMaintenancePrep(state, "bmi20");
    }
  },

  // reduction中のみ維持準備へ遷移する（すでにprep/maintenanceならreasonは変更しない）
  _enterMaintenancePrep(state, reason) {
    if (state.goals.mode === "reduction") {
      this._setMode(state, "maintenancePrep", reason);
    }
  },

  // 維持準備画面の［維持モードへ切り替える］
  confirmMaintenanceMode(state) {
    this._setMode(state, "maintenance", state.goals.maintenanceReason);
  },

  // ---- 目標・モードの履歴（過去の分は作らない） ----
  targetKg(goal, heightCm) {
    const kg = Calc.goalToWeightKg(goal, heightCm);
    return kg == null || !Number.isFinite(kg) ? null : Math.round(kg * 100) / 100;
  },

  _addHistory(goals, type, detail, goalKey) {
    const entry = { id: nextSequentialId(goals.goalHistory), timestamp: new Date().toISOString(), type, detail };
    if (goalKey) entry.goalKey = goalKey;
    goals.goalHistory.push(entry);
  },

  // mode を書き換える唯一の場所。実際に変わるときだけ、切り替えた日を残す
  _setMode(state, mode, reason) {
    const goals = state.goals;
    if (goals.mode !== mode) {
      this._addHistory(goals, "edited", { field: "mode", on: todayISODate(), from: goals.mode, to: mode, reason: reason || null });
      goals.mode = mode;
    }
    goals.maintenanceReason = reason || null;
  },

  // 本人が型か値を変え、目標体重も変わるときだけ「目標の変更」。身長だけの違いは含めない
  isTargetChange(before, after, heightCm) {
    if (!before || !after) return !!before !== !!after;
    if (before.type === after.type && before.value === after.value) return false;
    return this.targetKg(before, heightCm) !== this.targetKg(after, heightCm);
  },

  // 設定で目標を保存するとき、書き換えたあとの state と、書き換える前の goals を渡す。
  // 変えた目標は改めて判定する。過去の達成は履歴に残る
  applyGoalChange(state, beforeGoals, beforeHeightCm) {
    const goals = state.goals;
    const height = state.profile.heightCm;
    const on = todayISODate();
    const shot = (g, h) => ({ type: g.type, value: g.value, targetWeightKg: this.targetKg(g, h) });
    const changed = {};
    for (const key of ["goal1", "goal2"]) {
      const before = beforeGoals[key];
      const after = goals[key];
      if (!this.isTargetChange(before, after, height)) continue;
      const from = before ? { ...shot(before, beforeHeightCm), achievedAt: before.achievedAt || null, postAchievementChoice: before.postAchievementChoice || null } : null;
      this._addHistory(goals, "edited", { field: "target", on, from, to: after ? shot(after, height) : null }, key);
      if (!after) continue;
      after.achievedAt = null;
      after.postAchievementChoice = null;
      after.targetSetOn = on;
      changed[key] = true;
    }
    // 変えた目標が判定されるように、判定する目標を合わせる（mode は変えない）
    if (changed.goal1 || changed.goal2) {
      if (!goals.goal1.achievedAt) goals.activeGoal = 1;
      else if (changed.goal2) goals.activeGoal = 2;
    }
  },

  // 保存に失敗したら、目標・案内・プロフィールを元に戻す。戻り値は保存できたか
  saveOrRevert(state, mutate) {
    const keys = ["goals", "guardrails", "profile"];
    const before = JSON.parse(JSON.stringify(keys.map((k) => state[k])));
    mutate();
    if (Storage.save(state)) return true;
    keys.forEach((k, i) => (state[k] = before[i]));
    return false;
  },

  // Goal達成後の選択。choice: 'nextGoal' | 'maintain'
  resolveGoalChoice(state, goalKey, choice) {
    const goal = state.goals[goalKey];
    if (!goal) return;
    goal.postAchievementChoice = choice;
    state.goals.goalHistory.push({
      id: nextSequentialId(state.goals.goalHistory),
      timestamp: new Date().toISOString(),
      type: "choiceMade",
      goalKey,
      detail: { choice },
    });

    if (choice === "nextGoal" && goalKey === "goal1" && state.goals.goal2) {
      state.goals.activeGoal = 2;
    } else if (choice === "maintain") {
      this._setMode(state, "maintenance", "goalChoice");
    }
  },
};
