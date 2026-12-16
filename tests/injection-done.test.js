// v35.3: HOME の DONE!・確認画面の記録・即時 Undo（10分・メモリのみ）。設計：body-garden-docs/v35.2-design.md §4
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadEnv } = require("./helpers");
const { loadDoneUi, todayState, done, core, D, stateWith, admin, sched, clone } = require("./injection-done-helpers");

const make = (opts, start) => {
  const env = loadEnv();
  const ui = loadDoneUi(env, start);
  return { env, ui, s: todayState(env, opts) };
};
const card = (ui, s) => ui.Done.cardInnerHtml(s);
const stockView = (ui, s) => clone({ summary: ui.Stock.summary(s, "2026-10-14"), breakdown: ui.Stock.breakdown(s), forecast: ui.Stock.forecast(s, D(2026, 10, 14, 12, 0)) });

// ---------- DONE! を出す条件 ----------

test("DONE! は今日の予定にだけ出る。予定日の前・打ち忘れ・提案のみ・予定なし・長期中断・読み取り専用では出ない", () => {
  const { env, ui, s } = make();
  assert.match(card(ui, s), /data-inj-done[^>]*>2\.5mg DONE!</);
  const check = (state, label, now) => {
    if (now) ui.clock.t = now;
    assert.equal(ui.Done.target(state, ui.Done._now()), null, label);
    assert.doesNotMatch(card(ui, state), /data-inj-done/, label);
    assert.match(card(ui, state), /注射タブへ ›/, "注射タブへのリンクは残る");
    ui.clock.t = D(2026, 10, 14, 12, 0);
  };
  check(s, "予定日の前日", D(2026, 10, 13, 12, 0));
  check(s, "打ち忘れ（翌日）", D(2026, 10, 15, 12, 0));
  const proposal = stateWith(env);
  admin(env, proposal, "2026-10-07", "09:00");
  check(proposal, "提案のみ");
  check(stateWith(env, { regular: false }), "未設定");
  const long = stateWith(env);
  admin(env, long, "2026-09-09", "09:00");
  sched(env, long, "2026-10-14", "09:00", { scheduleVersionId: 1 });
  check(long, "28日以上の中断");
  env.Storage.readOnly = true;
  check(s, "読み取り専用");
  env.Storage.readOnly = false;
});

test("結び付けずに今日の分を先に記録した状態では、DONE! を出さない（ALREADY_RECORDED になるため）", () => {
  const { env, ui, s } = make();
  admin(env, s, "2026-10-14", "08:00");
  assert.equal(ui.Done.target(s, ui.Done._now()), null);
});

// ---------- 用量の初期選択（R5） ----------

test("用量の初期選択: 一致・不一致・基準のみ・前回のみ・両方なし。手動記録の defaultDose は変わらない", () => {
  const env = loadEnv();
  const ui = loadDoneUi(env);
  const cases = [
    [{ prevDose: 5, base: 5 }, 5, 5],
    [{ prevDose: 2.5, base: 5 }, null, 5],
    [{ prevDose: null, base: 7.5 }, 7.5, 7.5],
    [{ prevDose: 10, base: null }, 10, 10],
    [{ prevDose: null, base: null }, null, 2.5],
  ];
  for (const [opts, expected, manual] of cases) {
    const s = todayState(env, opts);
    assert.equal(ui.Done.doseForDone(s), expected, JSON.stringify(opts));
    assert.equal(ui.L.defaultDose(s, ui.Done._now()), manual, `defaultDose は従来どおり ${JSON.stringify(opts)}`);
    assert.match(card(ui, s), expected === null ? /DONE!（用量を選ぶ）/ : new RegExp(`${String(expected).replace(".", "\\.")}mg DONE!`));
  }
});

test("用量を選ぶまで記録できない（両方なし・不一致）。選んだ用量は、既存の確認（初回・基準と違う）を通す", () => {
  for (const [opts, pick] of [[{ prevDose: null, base: null }, 2.5], [{ prevDose: 2.5, base: 5 }, 5]]) {
    const { ui, s } = make(opts);
    const before = core(s);
    assert.equal(done(ui, s).code, "NO_DOSE");
    assert.deepEqual(core(s), before);
    assert.equal(done(ui, s, { dose: pick }).code, "CONFIRM");
    assert.deepEqual(core(s), before, "確認前は何も変えない");
    assert.equal(done(ui, s, { dose: pick, confirmDose: true }).code, "OK");
    assert.equal(s.injections.at(-1).dose, pick);
  }
});

// ---------- 記録の中身 ----------

test("DONE! は予定の記録を書き換える（増やさない）。今の時刻・部位は未選択で記録できる・予定の日時と定例は変わらない", () => {
  const { env, ui, s } = make();
  const planned = clone(s.injections.at(-1));
  const schedule = clone(s.injectionSchedule);
  assert.equal(done(ui, s).code, "OK");
  assert.equal(s.injections.length, 2);
  const rec = s.injections.at(-1);
  assert.equal(rec.status, "administered");
  assert.equal(rec.administeredAt, "2026-10-14");
  assert.equal(rec.administeredTime, "12:00");
  assert.equal(rec.dose, 2.5);
  assert.equal(rec.site, null);
  for (const k of ["id", "scheduledAt", "scheduledTime", "regularDate", "kind", "scheduleVersionId"]) assert.equal(rec[k], planned[k], k);
  assert.deepEqual(clone(s.injectionSchedule), schedule);
  assert.ok(env.ls.getItem(env.STORAGE_KEY), "既存の Storage.save で保存される");
});

test("薬剤名は前回と同じものだけを選ぶ。前回が未設定なら推測せず未設定。部位は選んだものが入る", () => {
  const { ui, s } = make();
  s.stockProducts.push({ id: 1, name: "テスト薬剤A" }, { id: 2, name: "テスト薬剤B" });
  s.injections[0].productId = 2;
  assert.equal(done(ui, s, { site: "leftThigh" }).code, "OK");
  assert.equal(s.injections.at(-1).productId, 2);
  assert.equal(s.injections.at(-1).site, "leftThigh");
  const other = make();
  other.s.stockProducts.push({ id: 1, name: "テスト薬剤A" });
  assert.equal(done(other.ui, other.s).code, "OK");
  assert.equal(other.s.injections.at(-1).productId, null);
});

test("72時間未満は、本人がチェックするまで記録しない。チェックしていない項目の確認フラグは渡さない", () => {
  const { ui, s } = make();
  s.injections[0].administeredAt = "2026-10-12";
  s.injections[0].regularDate = "2026-10-07";
  const before = core(s);
  assert.equal(done(ui, s).code, "CONFIRM");
  assert.equal(done(ui, s, { confirmDose: true }).code, "CONFIRM", "用量の確認では、間隔の確認を代わりにできない");
  assert.deepEqual(core(s), before);
  assert.equal(done(ui, s, { confirmInterval: true }).code, "OK");
});

// ---------- 押した時点の再判定（M2） ----------

test("確認画面を開いたあとに、日付・定例・対象の予定が変わったら、記録しない", () => {
  const change = {
    日付またぎ: ({ ui }) => (ui.clock.t = D(2026, 10, 15, 0, 1)),
    定例時刻の変更: ({ ui, s }) => assert.equal(ui.L.applyRegularTime(s, "10:00", ui.Done._now()).ok, true),
    予定の取り消し: ({ ui, s }) => assert.equal(ui.L.applyCancelScheduled(s, s.injections.at(-1).id).ok, true),
    予定の内容の変更: ({ s }) => (s.injections.at(-1).scheduledTime = "11:00"),
    別の記録が増えた: ({ env, s }) => admin(env, s, "2026-10-14", "08:00"),
    読み取り専用: ({ env }) => (env.Storage.readOnly = true),
  };
  for (const [label, apply] of Object.entries(change)) {
    const x = make();
    const opened = x.ui.Done.openContext(x.s, x.ui.Done._now());
    apply(x);
    const before = core(x.s);
    const writes = x.env.ls.setCalls.length;
    assert.equal(x.ui.Done.record(x.s, opened, { dose: 2.5, site: null }).code, "STALE", label);
    assert.deepEqual(core(x.s), before, label);
    assert.equal(x.env.ls.setCalls.length, writes, `${label}: 保存しない`);
  }
});

// ---------- 連打（R6） ----------

test("記録・Undo の直後は続けて押せない。月経の連打抑止とは互いに干渉しない", () => {
  const { env, ui, s } = make();
  assert.equal(done(ui, s).code, "OK");
  assert.equal(ui.Done.record(s, ui.Done.openContext(s, ui.Done._now()), { dose: 2.5 }).code, "LOCKED");
  assert.match(card(ui, s), /data-done-undo="injection" data-done-lock disabled/);
  ui.Done.undo(s);
  assert.equal(s.injections.at(-1).status, "administered", "直後の Undo は受け付けない");
  ui.advance(1300);
  ui.Done.undo(s);
  assert.equal(s.injections.at(-1).status, "scheduled");
  assert.match(card(ui, s), /data-inj-done data-done-lock disabled/, "Undo の直後の DONE! も押せない");
  assert.equal(done(ui, s).code, "LOCKED");
  ui.advance(1300);
  assert.equal(done(ui, s).code, "OK");
  // 月経のカードは別のロックを持つ
  const fs = require("node:fs");
  require("node:vm").runInContext(fs.readFileSync(require("node:path").join(__dirname, "..", "js", "ui-cycle-home.js"), "utf8"), env.ctx);
  const Cycle = env.get("CycleHomeUI");
  Cycle._now = ui.Done._now;
  assert.equal(Cycle._isLocked(), false, "注射の記録は、月経を押せなくしない");
  ui.advance(1300);
  Cycle._lockUntil = ui.clock.t.getTime() + 1200;
  assert.equal(ui.Done._isLocked(), false, "月経の記録は、注射を押せなくしない");
});

// ---------- 即時 Undo ----------

test("Undo は DONE! の前と完全に一致する（並び順も）。在庫・残り・最終投与予定日・薬剤別内訳・HOME の表示も戻る", () => {
  const { ui, s } = make();
  s.stockProducts.push({ id: 1, name: "テスト薬剤A" });
  s.injections[0].productId = 1;
  s.injections.reverse(); // 並べ替わっていない状態から始める
  const before = core(s);
  const stock = stockView(ui, s);
  const home = clone(ui.L.homeSummary(s, ui.Done._now()));
  assert.equal(done(ui, s).code, "OK");
  assert.notDeepEqual(stockView(ui, s), stock);
  ui.advance(2000);
  ui.Done.undo(s);
  assert.deepEqual(core(s), before);
  assert.deepEqual(stockView(ui, s), stock);
  assert.deepEqual(clone(ui.L.homeSummary(s, ui.Done._now())), home);
  assert.match(card(ui, s), /取り消しました。予定に戻しました。/);
});

test("写しは深いコピー: 記録のあとで記録の中身がその場で書き換わっても、戻し先は変わらない。他の機能の記録は消えない", () => {
  const { ui, s } = make();
  const before = core(s);
  assert.equal(done(ui, s).code, "OK");
  s.proteinEntries.push({ id: 99, date: "2026-10-14" });
  s.conditionEntries.push({ id: 98, date: "2026-10-14" });
  s.cycleEntries.push({ id: 97, startDate: "2026-10-14" });
  s.dailyRecords.push({ date: "2026-10-14", weight: 60 });
  ui.advance(2000);
  ui.Done.undo(s);
  assert.deepEqual(core(s), before);
  assert.equal(s.proteinEntries.at(-1).id, 99);
  assert.equal(s.conditionEntries.at(-1).id, 98);
  assert.equal(s.cycleEntries.at(-1).id, 97);
  assert.equal(s.dailyRecords.at(-1).weight, 60);
});

test("DONE! のあとに次回予定の確定・記録の修正・定例の時刻変更・削除をしたら、Undo は出ず実行もできない", () => {
  const changes = {
    次回予定の確定: ({ ui, s }) => assert.equal(ui.L.applyScheduleNext(s, { date: "2026-10-21", time: "09:00" }, ui.Done._now()).ok, true),
    記録の修正: ({ ui, s }) => assert.equal(ui.L.applySetSite(s, s.injections.at(-1).id, "leftThigh", ui.Done._now()).ok, true),
    定例の時刻変更: ({ ui, s }) => assert.equal(ui.L.applyRegularTime(s, "10:00", ui.Done._now()).ok, true),
    削除: ({ ui, s }) => assert.equal(ui.L.applyDeleteHistory(s, s.injections.at(-1).id, ui.Done._now()).ok, true),
  };
  for (const [label, apply] of Object.entries(changes)) {
    const x = make();
    assert.equal(done(x.ui, x.s).code, "OK", label);
    x.ui.advance(2000);
    apply(x);
    const now = core(x.s);
    assert.doesNotMatch(card(x.ui, x.s), /data-done-undo/, label);
    x.ui.Done.undo(x.s);
    assert.deepEqual(core(x.s), now, label);
    assert.match(card(x.ui, x.s), /予定に戻す/, `${label}: 注射タブの「予定に戻す」を案内する`);
    assert.doesNotMatch(card(x.ui, x.s), /記録タブ/, label);
  }
});

test("10分を過ぎたら Undo できない（押した時点でも判定する）。読み取り専用・別タブの更新でも Undo しない", () => {
  const expired = make();
  assert.equal(done(expired.ui, expired.s).code, "OK");
  expired.ui.advance(10 * 60 * 1000);
  const state = core(expired.s);
  expired.ui.Done.undo(expired.s);
  assert.deepEqual(core(expired.s), state);
  assert.match(card(expired.ui, expired.s), /10分）を過ぎました。注射タブの履歴/);

  const ro = make();
  assert.equal(done(ro.ui, ro.s).code, "OK");
  ro.ui.advance(2000);
  ro.env.Storage.readOnly = true;
  const state2 = core(ro.s);
  assert.doesNotMatch(card(ro.ui, ro.s), /data-done-undo/);
  ro.ui.Done.undo(ro.s);
  assert.deepEqual(core(ro.s), state2);
});

test("保存失敗: DONE! は何も変えず、そのまま再試行できる。Undo は記録済みの状態に戻し、再試行できる", () => {
  const { env, ui, s } = make();
  const before = core(s);
  const opened = ui.Done.openContext(s, ui.Done._now());
  env.ls.failSetKeys.add(env.STORAGE_KEY);
  assert.equal(ui.Done.record(s, opened, { dose: 2.5, site: null }).code, "SAVE_FAILED");
  assert.deepEqual(core(s), before);
  assert.equal(ui.Logic.peek("injection"), null);
  env.ls.failSetKeys.clear();
  assert.equal(ui.Done.record(s, opened, { dose: 2.5, site: null }).code, "OK", "同じ確認画面からもう一度押せる");
  const after = core(s);
  ui.advance(2000);
  env.ls.failSetKeys.add(env.STORAGE_KEY);
  ui.Done.undo(s);
  assert.deepEqual(core(s), after);
  assert.match(card(ui, s), /保存できませんでした。何も変更していません。/);
  env.ls.failSetKeys.clear();
  ui.advance(2000);
  ui.Done.undo(s);
  assert.deepEqual(core(s), before);
});

test("取り消しの写しはメモリだけ。新しい localStorage キー・保存項目を作らない", () => {
  const { env, ui, s } = make();
  const keys = [...env.ls.map.keys()];
  assert.equal(done(ui, s).code, "OK");
  assert.deepEqual([...env.ls.map.keys()].filter((k) => !keys.includes(k)), [env.STORAGE_KEY]);
  assert.doesNotMatch(env.ls.getItem(env.STORAGE_KEY), /fingerprint|expiresAt|DoneLogic/);
});

test("既存の「履歴の削除」は予定の記録ごと消える（DONE! の取り消しに使わない理由）", () => {
  const { ui, s } = make();
  assert.equal(done(ui, s).code, "OK");
  const id = s.injections.at(-1).id;
  ui.L.applyDeleteHistory(s, id, ui.Done._now());
  assert.equal(s.injections.some((r) => r.id === id), false);
});

test("カードの操作: DONE!・Undo・「注射タブへ」は、カード全体のタップ（data-inj-go）の外にある", () => {
  const { ui, s } = make();
  const whole = ui.Inj.homeCardInnerHtml(s);
  assert.match(whole, /data-inj-go/);
  assert.doesNotMatch(whole, /data-inj-done|data-inj-tab/);
  assert.doesNotMatch(card(ui, s), /data-inj-go/);
});
