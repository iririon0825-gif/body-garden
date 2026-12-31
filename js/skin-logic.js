// Body Garden — 肌の記録（skinEntries）と、周期の区分。DOM には触れない。画面は ui-skin.js（v36.4）。
//
// 方針（v36.4 の設計）
//  - 1件＝1回の測定。同じ日の複数件を許す（同じ日があっても上書きしない。画面で知らせて「追加」する）
//  - 項目の定義は data.js の SKIN_FIELDS の1か所。ここでは並べ直さない
//  - 構造・表面・ハリの平均、季節、周期Day、フェーズは保存せず、表示のたびに計算する
//  - 周期は BG の月経の記録（cycleEntries）から計算する。長さの推定は CycleLogic の中央値をそのまま使い、式を複製しない
//  - 手で直した値（override）がある記録は、その値を表示する。null の側は自動
//  - 写真は扱わない（画像は画面で一時表示するだけで、ここにも保存データにも入らない）

// ============ 肌の測定元（v36.7.3、schema 11） ============
// どの診断・機器で測ったか。過去の記録は「不明」のまま（推測で埋めない）。
// 削除はしない（非表示にするだけ）。番号を使い回すと、過去の記録が別の測定元に見えるため
const SkinSources = {
  KEY: "measureSources",
  UNKNOWN: "unknown",
  METHOD_LABELS: { ai_photo: "AI肌診断（写真）", device: "機器", self: "自己評価", other: "その他" },

  list(state) {
    return RecordLogic.list(state, this.KEY);
  },
  active(state) {
    return this.list(state).filter((m) => m.status !== "archived");
  },
  byId(state, id) {
    return this.list(state).find((m) => m.id === id) || null;
  },
  idOf(entry) {
    return entry && Number.isSafeInteger(entry.measureSourceId) ? entry.measureSourceId : null;
  },
  // 比べてよい記録をまとめる鍵。測定元が無い・参照先が無い記録は「不明」
  keyOf(state, entry) {
    const id = this.idOf(entry);
    return id !== null && this.byId(state, id) ? String(id) : this.UNKNOWN;
  },
  label(state, id) {
    const m = id === null || id === undefined ? null : this.byId(state, id);
    return m ? m.name : "不明";
  },
  labelOfKey(state, key) {
    return key === this.UNKNOWN ? "不明" : this.label(state, Number(key));
  },
  defaultId(state) {
    const m = this.active(state).find((x) => x.isDefault === true);
    return m ? m.id : null;
  },
  // 番号は、記録が参照している番号より大きいものを振る
  _nextId(state) {
    const used = RecordLogic.list(state, "skinEntries").map((e) => ({ id: this.idOf(e) || 0 }));
    return nextSequentialId([...this.list(state), ...used]);
  },

  add(state, input, now = new Date()) {
    return RecordLogic.commit(state, () => {
      const i = input || {};
      const name = typeof i.name === "string" ? i.name.trim() : "";
      if (!name || [...name].length > 40) return RecordLogic.fail("INVALID_NAME", "測定元の名前を40字以内で入力してください。");
      if (this.list(state).some((m) => m.name === name)) return RecordLogic.fail("DUPLICATE_NAME", "同じ名前の測定元があります。");
      if (!MEASURE_METHODS.includes(i.method)) return RecordLogic.fail("INVALID_METHOD", "測定の方式を選んでください。");
      const stamp = now.toISOString();
      const isDefault = i.isDefault === true;
      const entry = { id: this._nextId(state), name, method: i.method, isDefault, status: "active", createdAt: stamp, updatedAt: stamp };
      const rest = isDefault ? this.list(state).map((m) => (m.isDefault ? { ...m, isDefault: false, updatedAt: stamp } : m)) : this.list(state);
      state[this.KEY] = [...rest, entry];
      return { ok: true, entry };
    });
  },
  // 新しい記録の初期値。id が null なら、初期値なし（不明）
  setDefault(state, id, now = new Date()) {
    return RecordLogic.commit(state, () => {
      const stamp = now.toISOString();
      state[this.KEY] = this.list(state).map((m) => {
        const isDefault = m.id === id && m.status !== "archived";
        return !!m.isDefault === isDefault ? m : { ...m, isDefault, updatedAt: stamp };
      });
      return { ok: true };
    });
  },
  setArchived(state, id, archived, now = new Date()) {
    return RecordLogic.commit(state, () => {
      if (!this.byId(state, id)) return RecordLogic.fail("NOT_FOUND", "測定元が見つかりません。");
      const stamp = now.toISOString();
      state[this.KEY] = this.list(state).map((m) => (m.id === id ? { ...m, status: archived ? "archived" : "active", isDefault: archived ? false : m.isDefault, updatedAt: stamp } : m));
      return { ok: true };
    });
  },

  // 記録にある測定元の鍵（記録の多い順ではなく、新しく使った順）
  keys(state, records) {
    const out = [];
    for (let i = records.length - 1; i >= 0; i--) {
      const k = this.keyOf(state, records[i]);
      if (!out.includes(k)) out.push(k);
    }
    return out;
  },
  // 分析に渡す state。選んだ測定元の記録だけを残した写しで、保存データは変えない。
  // selected が "unknown" 以外で includeUnknown のときだけ、不明の記録も一緒に数える。
  // 違う測定元どうしが一緒になることはない
  scoped(state, selected, includeUnknown = false) {
    const all = Array.isArray(state && state.skinEntries) ? state.skinEntries : [];
    const list = all.filter((e) => e && typeof e === "object" && (this.keyOf(state, e) === selected || (includeUnknown && this.keyOf(state, e) === this.UNKNOWN)));
    return list.length === all.length ? state : { ...state, skinEntries: list };
  },
};

const SkinLogic = {
  KEY: "skinEntries",
  SCORE_HIGH: 70, // 色分け：70以上
  SCORE_MID: 50, // 50以上（それ未満は低め）

  // 区分の境目（Day は開始日を 1 とする。L は周期の長さ）
  FOLLICULAR_END: 16, // 卵胞期は L-16 まで
  OVULATION_END: 13, // 排卵期（目安）は L-15〜L-13
  LUTEAL_EARLY_START: 12, // 黄体前期は L-12〜L-8
  LUTEAL_LATE_START: 7, // 黄体後期は L-7〜L

  SEASON_LABELS: { spring: "春", summer: "夏", autumn: "秋", winter: "冬" },
  SORTS: [
    ["new", "新しい順"],
    ["old", "古い順"],
    ["high", "スコアが高い順"],
    ["low", "スコアが低い順"],
  ],

  // ============ 記録の追加・修正・削除 ============

  entries(state) {
    return RecordLogic.list(state, this.KEY).sort((a, b) => RecordLogic.compare(a, b));
  },

  // 未来の日付の記録（復元で入ることがある。新規登録・日付の変更では作れない）。表示はするが、分析には含めない
  isFuture(date, now = new Date()) {
    return this.isDate(date) && date > RecordLogic.ymd(now);
  },

  // 最新の記録。未来の日付の記録は「最新」にしない（分析に含めない）
  latest(state, now = new Date()) {
    const list = this.entries(state).filter((e) => !this.isFuture(e.date, now));
    return list.length ? list[list.length - 1] : null;
  },

  // 同じ日の記録（画面で知らせるために使う。保存を止めない）
  sameDay(state, date, exceptId = null) {
    return this.entries(state).filter((e) => e.date === date && e.id !== exceptId);
  },

  isDate(d) {
    return RecordLogic.isRealDate(d);
  },

  fieldOf(key) {
    return SKIN_FIELDS.find((f) => f.key === key) || null;
  },

  // 1項目の確認。null（未入力）は通す。返り値: null（問題なし）| 失敗の結果
  _checkValue(field, v) {
    if (v === null) return null;
    const ok = typeof v === "number" && Number.isFinite(v) && v >= field.min && v <= field.max;
    return ok ? null : RecordLogic.fail("INVALID_VALUE", `${field.label}は${field.min}〜${field.max}の数値で入力してください。`);
  },

  // 手で直した値。返り値: { ok:true, value: null|{cycleDay, phase} } | 失敗の結果
  _override(o) {
    if (o === undefined || o === null) return { ok: true, value: null };
    if (typeof o !== "object" || Array.isArray(o)) return RecordLogic.fail("INVALID_OVERRIDE", "手で直す値の形式が正しくありません。");
    const day = o.cycleDay === undefined || o.cycleDay === "" ? null : o.cycleDay;
    const phase = o.phase === undefined || o.phase === "" ? null : o.phase;
    if (!(day === null || (Number.isInteger(day) && day >= 1 && day <= SKIN_OVERRIDE_DAY_MAX))) {
      return RecordLogic.fail("INVALID_OVERRIDE_DAY", `周期Dayは1〜${SKIN_OVERRIDE_DAY_MAX}の整数で入力してください。`);
    }
    if (!(phase === null || SKIN_OVERRIDE_PHASES.includes(phase))) return RecordLogic.fail("INVALID_OVERRIDE_PHASE", "フェーズの値が正しくありません。");
    return { ok: true, value: day === null && phase === null ? null : { cycleDay: day, phase } };
  },

  _values(input) {
    const out = {};
    for (const f of SKIN_FIELDS) out[f.key] = input[f.key] === undefined ? null : input[f.key];
    return out;
  },

  _checkValues(values) {
    for (const f of SKIN_FIELDS) {
      const error = this._checkValue(f, values[f.key]);
      if (error) return error;
    }
    if (!SKIN_FIELDS.some((f) => values[f.key] !== null)) return RecordLogic.fail("EMPTY", "肌スコアなど、いずれかの値を入力してください。");
    return null;
  },

  _memoError(memo) {
    const ok = typeof memo === "string" && [...memo].length <= SKIN_MEMO_MAX && !/[\u0000-\u0009\u000b-\u001f\u007f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(memo);
    return ok ? null : RecordLogic.fail("INVALID_MEMO", `メモは${SKIN_MEMO_MAX}字以内で入力してください（特殊な制御文字は使えません）。`);
  },

  _build(input, now, source, externalKey) {
    const i = input || {};
    const override = this._override(i.override);
    if (!override.ok) return override;
    const record = {
      date: i.date,
      ...this._values(i),
      memo: RecordLogic.normalizeMemo(i.memo),
      override: override.value,
      source,
      externalKey,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    if (source === "import" && i.legacy && typeof i.legacy === "object") record.legacy = i.legacy; // 参考値。画面・集計には使わない
    // 測定元は、分かるときだけ持つ（無い＝不明）
    if (i.measureSourceId !== undefined && i.measureSourceId !== null) {
      if (!Number.isSafeInteger(i.measureSourceId) || i.measureSourceId < 1) return RecordLogic.fail("INVALID_SOURCE", "測定元を選び直してください。");
      record.measureSourceId = i.measureSourceId;
    }
    const error = RecordLogic.checkDate(record.date, now) || this._checkValues(record) || this._memoError(record.memo);
    return error ? error : { ok: true, record };
  },

  // 同じ日の記録があっても追加する（上書きしない）
  add(state, input, now = new Date()) {
    return RecordLogic.commit(state, () => {
      const built = this._build(input, now, "app", null);
      if (!built.ok) return built;
      if (built.record.measureSourceId !== undefined && !SkinSources.byId(state, built.record.measureSourceId)) return RecordLogic.fail("INVALID_SOURCE", "測定元を選び直してください。");
      const list = Array.isArray(state[this.KEY]) ? state[this.KEY] : [];
      const entry = { id: nextSequentialId(list), ...built.record };
      state[this.KEY] = [...list, entry];
      return { ok: true, entry };
    });
  },

  // source（app/import）・externalKey・legacy は変えない。override は patch に含めたときだけ置き換える（null＝自動に戻す）
  edit(state, source, patch, now = new Date()) {
    return RecordLogic.commit(state, () => {
      const found = RecordLogic.find(state, this.KEY, source);
      if (!found.ok) return found;
      const cur = found.entry;
      const p = patch || {};
      const changes = {};
      if ("date" in p && p.date !== cur.date) {
        const error = RecordLogic.checkDate(p.date, now);
        if (error) return error;
        changes.date = p.date;
      }
      for (const f of SKIN_FIELDS) {
        if (!(f.key in p)) continue;
        const v = p[f.key] === undefined ? null : p[f.key];
        const error = this._checkValue(f, v);
        if (error) return error;
        if (v !== (cur[f.key] === undefined ? null : cur[f.key])) changes[f.key] = v;
      }
      if ("memo" in p) {
        const memo = RecordLogic.normalizeMemo(p.memo);
        const error = this._memoError(memo);
        if (error) return error;
        if (memo !== cur.memo) changes.memo = memo;
      }
      if ("override" in p) {
        const o = this._override(p.override);
        if (!o.ok) return o;
        if (JSON.stringify(o.value) !== JSON.stringify(cur.override === undefined ? null : cur.override)) changes.override = o.value;
      }
      let clearSource = false;
      if ("measureSourceId" in p) {
        const next = p.measureSourceId === undefined ? null : p.measureSourceId;
        if (next !== SkinSources.idOf(cur)) {
          if (next === null) clearSource = true;
          else if (!SkinSources.byId(state, next)) return RecordLogic.fail("INVALID_SOURCE", "測定元を選び直してください。");
          else changes.measureSourceId = next;
        }
      }
      if (!Object.keys(changes).length && !clearSource) return { ok: true, entry: cur, unchanged: true };
      const entry = { ...cur, ...changes, updatedAt: now.toISOString() };
      if (clearSource) delete entry.measureSourceId;
      const error = this._checkValues(entry);
      if (error) return error;
      state[this.KEY] = state[this.KEY].map((e) => (e === cur ? entry : e));
      return { ok: true, entry };
    });
  },

  remove(state, source) {
    return RecordLogic.commit(state, () => {
      const found = RecordLogic.find(state, this.KEY, source);
      if (!found.ok) return found;
      state[this.KEY] = state[this.KEY].filter((e) => e !== found.entry);
      return { ok: true, entry: found.entry };
    });
  },

  // ============ 入力欄の文字 → 入力値（画面と同じ規則をテストできるように、ここに置く） ============

  // 全角の数字も受ける。空は null（未入力）。数値でないときは NaN
  parseNumber(text) {
    const s = String(text === undefined || text === null ? "" : text).normalize("NFKC").trim();
    if (s === "") return null;
    return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  },

  // raw: { date, values: {key: 文字}, memo, overrideDay: 文字, overridePhase: 文字 }。返り値: { ok:true, input } | 失敗の結果
  parseForm(raw) {
    const r = raw || {};
    const input = { date: r.date, memo: r.memo === undefined ? "" : r.memo };
    for (const f of SKIN_FIELDS) {
      const v = this.parseNumber(r.values && r.values[f.key]);
      if (Number.isNaN(v)) return RecordLogic.fail("INVALID_VALUE", `${f.label}は数字で入力してください。`);
      input[f.key] = v;
    }
    const day = this.parseNumber(r.overrideDay);
    if (Number.isNaN(day)) return RecordLogic.fail("INVALID_OVERRIDE_DAY", "周期Dayは数字で入力してください。");
    const phase = r.overridePhase === undefined || r.overridePhase === "" ? null : r.overridePhase;
    input.override = day === null && phase === null ? null : { cycleDay: day, phase };
    // 測定元の欄があるときだけ渡す（"" は不明）
    if (r.source !== undefined) input.measureSourceId = r.source === "" ? null : Number(r.source);
    return { ok: true, input };
  },

  // ============ 表示用 ============

  // 季節（月で判定）。春 3〜5 / 夏 6〜8 / 秋 9〜11 / 冬 12〜2
  season(date) {
    const m = /^\d{4}-(\d{2})-\d{2}$/.exec(date || "");
    if (!m) return null;
    const month = Number(m[1]);
    if (month >= 3 && month <= 5) return "spring";
    if (month >= 6 && month <= 8) return "summer";
    if (month >= 9 && month <= 11) return "autumn";
    return "winter";
  },

  // 色分け：70以上 high／50以上 mid／それ未満 low／未入力 none（色だけに頼らず、画面は数値も出す）
  scoreTone(total) {
    if (typeof total !== "number" || !Number.isFinite(total)) return "none";
    if (total >= this.SCORE_HIGH) return "high";
    return total >= this.SCORE_MID ? "mid" : "low";
  },

  // 検索（日付・メモ）と並べ替え。スコア順では、肌スコアが無い記録を末尾に置く
  view(state, { query = "", sort = "new" } = {}) {
    const q = String(query).normalize("NFKC").trim().toLowerCase().replace(/\//g, "-");
    let list = this.entries(state);
    if (q) list = list.filter((e) => String(e.date).includes(q) || String(e.memo || "").normalize("NFKC").toLowerCase().includes(q));
    const newer = (a, b) => String(b.date).localeCompare(String(a.date)) || (b.id || 0) - (a.id || 0);
    const hasTotal = (e) => typeof e.total === "number";
    const byScore = (dir) => (a, b) => {
      if (hasTotal(a) !== hasTotal(b)) return hasTotal(a) ? -1 : 1; // 未入力は、どちらの順でも末尾
      return (hasTotal(a) ? dir * (a.total - b.total) : 0) || newer(a, b);
    };
    const sorters = {
      new: newer,
      old: (a, b) => -newer(a, b),
      high: byScore(-1),
      low: byScore(1),
    };
    return list.sort(sorters[sort] || sorters.new);
  },

  // ============ 周期の区分（肌の画面だけの「目安」） ============

  _ymd(d) {
    return RecordLogic.ymd(d);
  },

  // date を含む周期。返り値: null（月経の記録より前・記録が無い）| { entry, next, day, menstrualDays, length, lengthSource }
  //  - length は、次の開始があればその実績（"actual"）、現在の周期は CycleLogic の推定（"estimated"。直近3回の中央値を丸めた日数）
  //  - menstrualDays は、記録した開始日〜終了日の日数。終了日が無い回は開始日〜今日（次の開始があればその前日まで）
  locate(state, date, now = new Date()) {
    if (!CycleLogic.isRealDate(date)) return null;
    const list = CycleLogic.sorted(state).filter((e) => e && CycleLogic.isRealDate(e.startDate));
    let idx = -1;
    list.forEach((e, i) => {
      if (e.startDate <= date) idx = i;
    });
    if (idx < 0) return null;
    const entry = list[idx];
    const next = list.slice(idx + 1).find((e) => e.startDate > entry.startDate) || null;
    const today = this._ymd(now);
    let last = entry.endDate && CycleLogic.isRealDate(entry.endDate) ? entry.endDate : today;
    if (next && last >= next.startDate) last = CycleLogic._addDays(next.startDate, -1);
    if (last < entry.startDate) last = entry.startDate;
    let length = null;
    let lengthSource = null;
    if (next) {
      length = CycleLogic._diffDays(entry.startDate, next.startDate);
      lengthSource = "actual";
    } else {
      const est = CycleLogic.estimateCycleLength(state);
      if (est !== null) {
        length = Math.round(est);
        lengthSource = "estimated";
      }
    }
    return {
      entry,
      next,
      day: CycleLogic._diffDays(entry.startDate, date) + 1,
      menstrualDays: CycleLogic._diffDays(entry.startDate, last) + 1,
      length,
      lengthSource,
    };
  },

  lengthInRange(length) {
    return typeof length === "number" && length >= CycleInsightLogic.CYCLE_MIN && length <= CycleInsightLogic.CYCLE_MAX;
  },

  // Day d の区分。返り値: { phase, reason }（reason は「不明」のときだけ）
  phaseOfDay(loc, d) {
    if (!loc || !Number.isInteger(d) || d < 1) return { phase: "unknown", reason: "beforeFirst" };
    if (d <= loc.menstrualDays) return { phase: "menstrual" }; // 月経期を優先する
    if (loc.length === null) return { phase: "unknown", reason: "noEstimate" };
    if (!this.lengthInRange(loc.length)) return { phase: "unknown", reason: "outOfRange" };
    if (d > loc.length) return { phase: "unknown", reason: "overdue" };
    const L = loc.length;
    if (d <= L - this.FOLLICULAR_END) return { phase: "follicular" };
    if (d <= L - this.OVULATION_END) return { phase: "ovulation" };
    if (d <= L - this.LUTEAL_LATE_START - 1) return { phase: "luteal-early" };
    return { phase: "luteal-late" };
  },

  // 自動の周期Dayと区分。月経の記録より前の日は Day も出さない
  auto(state, date, now = new Date()) {
    // 未来の日付は、周期の推定を当てはめない（予定を事実のように見せない。分析に含めない）
    if (this.isFuture(date, now)) return { day: null, phase: "unknown", reason: "future", length: null, lengthSource: null };
    const loc = this.locate(state, date, now);
    if (!loc) return { day: null, phase: "unknown", reason: "beforeFirst", length: null, lengthSource: null };
    const p = this.phaseOfDay(loc, loc.day);
    return { day: loc.day, phase: p.phase, reason: p.reason || null, length: loc.length, lengthSource: loc.lengthSource };
  },

  // 手で入れた値の原値（保存されている値そのまま）。一覧・編集・CSV・バックアップなど「データとして見せる」側はこちらを使う。
  // 分析・集計・区分の判定に使う値は resolve() だけを通す（未来日は、手で入れた値があっても使わない）
  rawOverride(entry) {
    const o = entry && entry.override && typeof entry.override === "object" ? entry.override : null;
    const cycleDay = o && o.cycleDay !== null && o.cycleDay !== undefined ? o.cycleDay : null;
    const phase = o && o.phase ? o.phase : null;
    return { cycleDay, phase };
  },

  // 分析に使う Day・区分（表示も同じ値）。返り値の source は "auto"（月経の記録からの計算）| "manual"（手で入れた値が優先）| "excluded"（未来の日付）
  //  - 過去・当日: 手で直した値がある側はその値を使う。Day だけ直したときは、その日を含む周期の L（自動と同じ求め方）で、直した Day を当てはめる
  //  - 未来の日付: 手で入れた値があっても使わず、Day なし・不明にする（excluded: true）。原値は rawOverride()／override に残る
  //  - dayOverridden・phaseOverridden・override は保存されている原値の有無（分析に使ったかどうかは source で見る）
  resolve(state, entry, now = new Date()) {
    const auto = this.auto(state, entry.date, now);
    const raw = this.rawOverride(entry);
    const dayOverridden = raw.cycleDay !== null;
    const phaseOverridden = !!raw.phase;
    const base = { season: this.season(entry.date), dayOverridden, phaseOverridden, override: raw, auto };
    if (this.isFuture(entry.date, now)) {
      return { ...base, day: null, phase: "unknown", phaseLabel: SKIN_PHASE_LABELS.unknown, source: "excluded", excluded: true };
    }
    const day = dayOverridden ? raw.cycleDay : auto.day;
    let phase = auto.phase;
    if (phaseOverridden) phase = raw.phase;
    else if (dayOverridden) phase = this.phaseOfDay(this.locate(state, entry.date, now), raw.cycleDay).phase;
    return {
      ...base,
      day,
      phase,
      phaseLabel: SKIN_PHASE_LABELS[phase] || SKIN_PHASE_LABELS.unknown,
      source: dayOverridden || phaseOverridden ? "manual" : "auto",
      excluded: false,
    };
  },

  // 入力画面の「周期の状況」。返り値: null（月経の記録より前）| { length, lengthSource, inRange, ovulationFrom, ovulationTo, lutealDays, nextDate }
  cycleContext(state, date, now = new Date()) {
    if (this.isFuture(date, now)) return null;
    const loc = this.locate(state, date, now);
    if (!loc) return null;
    const inRange = this.lengthInRange(loc.length);
    return {
      length: loc.length,
      lengthSource: loc.lengthSource,
      inRange,
      ovulationFrom: inRange ? loc.length - this.FOLLICULAR_END + 1 : null,
      ovulationTo: inRange ? loc.length - this.OVULATION_END : null,
      lutealDays: CycleLogic.LUTEAL_DAYS,
      nextDate: loc.next ? loc.next.startDate : loc.length === null ? null : CycleLogic._addDays(loc.entry.startDate, loc.length),
    };
  },
};
