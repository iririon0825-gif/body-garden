// Body Garden — ケアルーティン（v36.7.4）の保存と読み取り。DOM には触れない。画面は ui-care-history.js。
// 設計：body-garden-docs/v36.7.3-care-history-design.md §2・§20（schema 11 のまま。careEvents の任意項目を使う）
//
// 守ること
//  - 「予定」は出来事から毎回求める。使った記録は毎日作らない（休みと予定外の使用だけを残す）
//  - 商品は削除しない（非表示）。出来事の行き先が無くならないように
//  - 肌の記録と測定元には触れない

const CareHistory = {
  NAME_MAX: 60,
  CATEGORY_LABELS: { cleanser: "洗顔", lotion: "化粧水", cream: "乳液・クリーム", serum: "美容液", retinol: "レチノール", sunscreen: "日焼け止め", other: "その他" },
  TYPE_LABELS: { start: "開始", change: "使い方の変更", pause: "中断", resume: "再開", stop: "終了", note: "使用感メモ", skip: "この日は休み", used: "予定外に使った" },
  SLOT_LABELS: { am: "朝", pm: "夜", other: "その他" },
  LEVEL_LABELS: { none: "なし", little: "少し", strong: "強い" },
  FREQUENCY_LABELS: { twice_daily: "1日2回", daily: "毎日", weekly_several: "週に数回", weekly: "週1回", as_needed: "必要なとき" },
  WEEKDAYS: ["日", "月", "火", "水", "木", "金", "土"],
  // 目的から観察指標の候補を出す（v36.7.5）。押したときにチェックを足すだけで、目的は保存しない
  PURPOSE_SUGGESTIONS: [
    ["保湿", ["suibun", "kime"]],
    ["透明感", ["kusumi", "shimi"]],
    ["ハリ", ["danryoku", "hariUe", "hariShita"]],
    ["毛穴ケア", ["keana", "kime"]],
    ["エイジングケア", ["shiwa", "kime", "danryoku"]],
  ],
  // 使い方（頻度・曜日）を持つ種類。pause・stop は時間帯だけ
  SETTING_TYPES: ["start", "change", "resume"],

  items(state) {
    return RecordLogic.list(state, "careItems");
  },
  watchLabels(item) {
    const keys = Array.isArray(item && item.watchKeys) ? item.watchKeys : [];
    return SKIN_FIELDS.filter((f) => keys.includes(f.key)).map((f) => f.label);
  },
  activeItems(state) {
    return this.items(state).filter((i) => i.status !== "archived");
  },
  itemById(state, id) {
    return this.items(state).find((i) => i.id === id) || null;
  },
  events(state) {
    return RecordLogic.list(state, "careEvents");
  },

  // ---------- 商品 ----------

  _itemFields(state, input, selfId) {
    const i = input || {};
    const name = typeof i.name === "string" ? i.name.trim() : "";
    if (!name || [...name].length > this.NAME_MAX) return RecordLogic.fail("INVALID_NAME", `商品名を${this.NAME_MAX}字以内で入力してください。`);
    if (this.items(state).some((x) => x.id !== selfId && x.name === name)) return RecordLogic.fail("DUPLICATE_NAME", "同じ名前の商品があります。");
    if (!CARE_CATEGORIES.includes(i.category)) return RecordLogic.fail("INVALID_CATEGORY", "カテゴリを選んでください。");
    const purpose = RecordLogic.normalizeMemo(i.purpose);
    const memo = RecordLogic.normalizeMemo(i.memo);
    const bad = RecordLogic.checkMemo(purpose) || RecordLogic.checkMemo(memo);
    if (bad) return bad;
    // 観察したい肌指標（任意）。観察の目的として持つだけで、効果の判定には使わない。渡されなければ変えない
    const fields = { name, category: i.category, purpose, memo };
    if (i.watchKeys !== undefined) {
      const known = SKIN_FIELDS.map((f) => f.key);
      if (!Array.isArray(i.watchKeys) || !i.watchKeys.every((k) => known.includes(k))) return RecordLogic.fail("INVALID_WATCH_KEYS", "観察したい肌指標の選び方を確認してください。");
      fields.watchKeys = known.filter((k) => i.watchKeys.includes(k));
    }
    return { ok: true, fields };
  },

  addItem(state, input, now = new Date()) {
    return RecordLogic.commit(state, () => {
      const r = this._itemFields(state, input, null);
      if (!r.ok) return r;
      const stamp = now.toISOString();
      if (r.fields.watchKeys && !r.fields.watchKeys.length) delete r.fields.watchKeys;
      const entry = { id: nextSequentialId([...this.items(state), ...this.events(state).map((e) => ({ id: e.itemId }))]), ...r.fields, referenceEventId: null, status: "active", createdAt: stamp, updatedAt: stamp };
      state.careItems = [...this.items(state), entry];
      return { ok: true, entry };
    });
  },

  _replaceItem(state, source, change, now) {
    return RecordLogic.commit(state, () => {
      const found = RecordLogic.find(state, "careItems", source);
      if (!found.ok) return found;
      const r = change(found.entry);
      if (!r.ok) return r;
      const entry = { ...found.entry, ...r.fields, updatedAt: now.toISOString() };
      if (entry.watchKeys && !entry.watchKeys.length) delete entry.watchKeys; // 未選択は項目を持たない
      state.careItems = this.items(state).map((x) => (x.id === entry.id ? entry : x));
      return { ok: true, entry };
    });
  },
  editItem(state, source, input, now = new Date()) {
    return this._replaceItem(state, source, (old) => this._itemFields(state, input, old.id), now);
  },
  setArchived(state, source, archived, now = new Date()) {
    return this._replaceItem(state, source, () => ({ ok: true, fields: { status: archived ? "archived" : "active" } }), now);
  },

  // ---------- 出来事 ----------

  // input.slot: "am"|"pm"|"other"|"both"|""（""＝全部の時間帯。中断・再開・終了・使用感だけ）
  // input.pattern: "daily"|"weekdays"|"times"|"as_needed"|""（使い方を持つ種類だけ）
  _eventFields(state, input, now) {
    const i = input || {};
    const fail = (code, message) => RecordLogic.fail(code, message);
    const item = this.itemById(state, i.itemId);
    if (!item) return fail("INVALID_ITEM", "商品を選んでください。");
    const type = i.type;
    if (!CARE_EVENT_TYPES.includes(type)) return fail("INVALID_TYPE", "記録する内容を選んでください。");

    let date = i.date === "" || i.date === undefined ? null : i.date;
    if (date === null) {
      if (type !== "start") return fail("INVALID_DATE", "日付を入力してください。");
    } else {
      if (!RecordLogic.isRealDate(date)) return fail("INVALID_DATE", "日付を確認してください。");
      // 予定（開始・変更・休みなど）は先の日付も可。実際に使った記録と使用感は今日まで
      if ((type === "used" || type === "note") && date > RecordLogic.ymd(now)) return fail("FUTURE_DATE", "この内容は、今日までの日付で記録してください。");
    }

    const slot = i.slot || "";
    const needsSlot = type === "start" || type === "change" || type === "skip" || type === "used";
    if (needsSlot && !slot) return fail("INVALID_SLOT", "朝・夜などの時間帯を選んでください。");
    if (slot && slot !== "both" && !CARE_SLOTS.includes(slot)) return fail("INVALID_SLOT", "時間帯を確認してください。");

    const setting = { frequency: null };
    if (this.SETTING_TYPES.includes(type)) {
      const pattern = i.pattern || "";
      if (pattern === "daily" || pattern === "as_needed") setting.frequency = pattern;
      else if (pattern === "weekdays") {
        const days = [...new Set((i.weekdays || []).map(Number))].sort((a, b) => a - b);
        if (!days.length || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return fail("INVALID_WEEKDAYS", "使う曜日を1つ以上選んでください。");
        setting.weekdays = days;
      } else if (pattern === "times") {
        const n = Number(i.timesPerWeek);
        if (!Number.isInteger(n) || n < 1 || n > 7) return fail("INVALID_TIMES", "週の回数を1〜7で選んでください。");
        setting.timesPerWeek = n;
      } else if (pattern !== "") return fail("INVALID_PATTERN", "使用頻度を確認してください。");
      else if (type !== "resume") return fail("INVALID_PATTERN", "使用頻度を選んでください。");
    }

    const level = (x) => (x === "" || x === undefined || x === null ? null : x);
    const dryness = level(i.dryness);
    const irritation = level(i.irritation);
    if (![dryness, irritation].every((x) => x === null || CARE_LEVELS.includes(x))) return fail("INVALID_LEVEL", "使用感の選び方を確認してください。");
    const memo = RecordLogic.normalizeMemo(i.memo);
    const bad = RecordLogic.checkMemo(memo);
    if (bad) return bad;
    if (type === "note" && !memo && dryness === null && irritation === null) return fail("EMPTY_NOTE", "使用感（乾燥・刺激・メモ）のどれかを入力してください。");

    const base = { itemId: item.id, type, date, ...setting, dryness, irritation, memo };
    const slots = slot === "both" ? ["am", "pm"] : [slot];
    return { ok: true, list: slots.map((s) => (s ? { ...base, slot: s } : { ...base })) };
  },

  // 「朝と夜」は2件として保存する（あとから片方だけ変えられる）
  addEvent(state, input, now = new Date()) {
    return RecordLogic.commit(state, () => {
      const r = this._eventFields(state, input, now);
      if (!r.ok) return r;
      const stamp = now.toISOString();
      let id = nextSequentialId(this.events(state));
      const added = r.list.map((f) => ({ id: id++, ...f, createdAt: stamp, updatedAt: stamp }));
      state.careEvents = [...this.events(state), ...added];
      return { ok: true, entries: added };
    });
  },

  // 入力の間違いを消す。番号が再利用されても、商品の起点が別の出来事を指さないようにする
  removeEvent(state, source, now = new Date()) {
    return RecordLogic.commit(state, () => {
      const found = RecordLogic.find(state, "careEvents", source);
      if (!found.ok) return found;
      const id = found.entry.id;
      state.careEvents = this.events(state).filter((e) => e !== found.entry && e.id !== id);
      if (this.items(state).some((x) => x.referenceEventId === id)) state.careItems = this.items(state).map((x) => (x.referenceEventId === id ? { ...x, referenceEventId: null, updatedAt: now.toISOString() } : x));
      return { ok: true };
    });
  },

  // ---------- 読み取り ----------

  // 開始日不明（null）は最初。同じ日は入力した順
  _order(a, b) {
    return String(a.date || "").localeCompare(String(b.date || "")) || String(a.createdAt).localeCompare(String(b.createdAt)) || (a.id || 0) - (b.id || 0);
  },

  // その日の時点の設定。返り値: [{item, slot, status: "active"|"paused", frequency, weekdays, timesPerWeek, since}]
  routineAt(state, date) {
    const map = new Map();
    const list = this.events(state)
      .filter((e) => e.date === null || e.date === undefined || e.date <= date)
      .sort((a, b) => this._order(a, b));
    for (const e of list) {
      const keys = e.slot ? [`${e.itemId}|${e.slot}`] : [...map.keys()].filter((k) => k.startsWith(`${e.itemId}|`));
      if (!keys.length && (e.type === "start" || e.type === "change" || e.type === "resume")) keys.push(`${e.itemId}|`);
      for (const key of keys) {
        const cur = map.get(key);
        if (e.type === "start" || e.type === "change" || e.type === "resume") {
          const own = e.frequency || e.weekdays || e.timesPerWeek;
          const from = e.type === "resume" && !own && cur ? cur : e;
          map.set(key, { itemId: e.itemId, slot: key.split("|")[1], status: "active", frequency: from.frequency || null, weekdays: from.weekdays || null, timesPerWeek: from.timesPerWeek || null, since: e.date === undefined ? null : e.date });
        } else if (e.type === "pause" && cur) map.set(key, { ...cur, status: "paused", since: e.date });
        else if (e.type === "stop") map.delete(key);
      }
    }
    return [...map.values()].map((r) => ({ ...r, item: this.itemById(state, r.itemId) })).filter((r) => r.item);
  },

  // その日の予定。planned: 使う予定／flexible: 曜日を決めていない／paused: 中断中／off: 今日は使わない曜日／extra: 予定外に使った
  planFor(state, date) {
    const [y, m, d] = date.split("-").map(Number);
    const weekday = new Date(y, m - 1, d).getDay();
    const onDay = this.events(state).filter((e) => e.date === date);
    const has = (type, itemId, slot) => onDay.some((e) => e.type === type && e.itemId === itemId && (!e.slot || !slot || e.slot === slot));
    const rows = this.routineAt(state, date).map((r) => {
      let kind = "planned";
      if (r.status === "paused") kind = "paused";
      else if (r.weekdays) kind = r.weekdays.includes(weekday) ? "planned" : "off";
      else if (r.frequency !== "daily" && r.frequency !== "twice_daily") kind = "flexible";
      return { ...r, kind, skipped: has("skip", r.itemId, r.slot), used: has("used", r.itemId, r.slot) };
    });
    const extra = onDay
      .filter((e) => e.type === "used" && !rows.some((r) => r.itemId === e.itemId && r.slot === e.slot && (r.kind === "planned" || r.kind === "flexible")))
      .map((e) => ({ itemId: e.itemId, slot: e.slot || "", item: this.itemById(state, e.itemId) }))
      .filter((r) => r.item);
    return { rows, extra };
  },

  usageText(r) {
    if (r.weekdays) return `毎週 ${r.weekdays.map((d) => this.WEEKDAYS[d]).join("・")}`;
    if (r.timesPerWeek) return `週${r.timesPerWeek}回（曜日は決めていない）`;
    return this.FREQUENCY_LABELS[r.frequency] || "頻度の指定なし";
  },

  // 新しい順
  history(state) {
    return this.events(state).slice().sort((a, b) => this._order(b, a));
  },
};
