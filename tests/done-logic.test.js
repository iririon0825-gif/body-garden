// v35.2: 共通部品（DoneLogic／DoneUI）と、月経の adapter（CycleHomeUI）。
// 共通化するのは操作体験。データ操作の責任は各機能（adapter）が持つ。
// 保存・同期の経路は本物（Storage.save → onSaved）。localStorage・通信はすべてメモリ上のダミー。

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { loadEnv, sampleState } = require("./helpers");

const JS = (f) => fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8");
const D = (y, m, d, h = 12, mi = 0) => new Date(y, m - 1, d, h, mi, 0);
const MIN = 60 * 1000;

function setup({ now = D(2026, 12, 15, 9, 0) } = {}) {
  const env = loadEnv();
  const s = sampleState(env);
  s.cycleEntries = [];
  vm.runInContext(
    `function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c]));}
     const __t = { renders: 0, screens: [] };
     const UI = { state: null, lineIcon(){return "";}, renderHome(){ __t.renders++; }, switchScreen(n){ __t.screens.push(n); } };
     const document = { querySelector(){ return null; } };`,
    env.ctx
  );
  for (const f of ["done-logic.js", "ui-done.js", "ui-cycle-home.js"]) vm.runInContext(JS(f), env.ctx, { filename: f });
  const ui = env.get("CycleHomeUI");
  const DL = env.get("DoneLogic");
  const clock = { t: now.getTime() };
  ui._now = () => new Date(clock.t);
  ui._nowMs = () => clock.t;
  ui.LOCK_MS = 0; // 連打の抑止は、専用のテストで確かめる（ほかのテストは続けて操作する）
  DL._now = () => clock.t;
  const saved = { n: 0 };
  env.Storage.onSaved = () => saved.n++; // Sheets 送信の予約（本物の保存の経路が呼ぶ連絡先）
  return { env, ui, DL, s, clock, saved, t: env.get("__t"), L: env.get("CycleLogic"), html: () => ui.cardInnerHtml(s) };
}

const snap = (o) => JSON.parse(JSON.stringify(o));
const withoutCycle = (s) => {
  const c = snap(s);
  delete c.cycleEntries;
  return c;
};

// ---------- DoneLogic 単体（データの中身を読まない） ----------

function fakeAdapter(initial = "A") {
  const a = {
    data: initial,
    saveOk: true,
    ro: false,
    restores: [],
    saves: 0,
    fingerprint: () => a.data,
    restore: (snapshot) => {
      a.restores.push(snapshot);
      a.data = snapshot;
    },
    save: () => {
      a.saves++;
      return a.saveOk;
    },
    readOnly: () => a.ro,
  };
  return a;
}

test("DoneLogic: 取り消せる時間は10分。10分ちょうどで切れ、押した時点でも判定する", () => {
  const { DL, clock } = setup();
  DL.issue("k", { before: "A", after: "B", fingerprint: "B" });
  assert.ok(DL.peek("k"));
  clock.t += 10 * MIN - 1;
  assert.ok(DL.peek("k"), "9分59秒999は有効");
  clock.t += 1;
  assert.equal(DL.peek("k"), null, "10分で切れる");
  const a = fakeAdapter("B");
  assert.deepEqual(snap(DL.undo("k", a)), { ok: false, code: "EXPIRED" });
  assert.equal(a.restores.length, 0, "期限切れのあとは何も戻さない");
});

test("DoneLogic: 画面に出した時は有効でも、押した時点で期限を過ぎていれば実行しない", () => {
  const { DL, clock } = setup();
  DL.issue("k", { before: "A", after: "B", fingerprint: "B" });
  const a = fakeAdapter("B");
  assert.ok(DL.canUndo("k", a), "画面に出してよい");
  clock.t += 10 * MIN; // 画面はそのまま、時間だけ過ぎた
  assert.deepEqual(snap(DL.undo("k", a)), { ok: false, code: "EXPIRED" });
  assert.equal(a.data, "B");
  assert.equal(a.saves, 0);
});

test("DoneLogic: 操作のあとでデータが変わっていたら実行できず、チケットは消える（古い Undo は二度と実行できない）", () => {
  const { DL } = setup();
  DL.issue("k", { before: "A", after: "B", fingerprint: "B" });
  const a = fakeAdapter("C"); // 別の操作で変わった
  assert.equal(DL.canUndo("k", a), false);
  assert.deepEqual(snap(DL.undo("k", a)), { ok: false, code: "CHANGED" });
  assert.equal(a.restores.length, 0);
  a.data = "B"; // たまたま同じ状態に戻っても、もう実行できない
  assert.deepEqual(snap(DL.undo("k", a)), { ok: false, code: "EXPIRED" });
});

test("DoneLogic: 読み取り専用のときは Undo を出さず、実行もしない（チケットは残る）", () => {
  const { DL } = setup();
  DL.issue("k", { before: "A", after: "B", fingerprint: "B" });
  const a = fakeAdapter("B");
  a.ro = true;
  assert.equal(DL.canUndo("k", a), false);
  assert.deepEqual(snap(DL.undo("k", a)), { ok: false, code: "READ_ONLY" });
  assert.equal(a.restores.length, 0);
  assert.equal(a.saves, 0);
  a.ro = false;
  assert.deepEqual(snap(DL.undo("k", a)), { ok: true });
});

test("DoneLogic: Undo の保存に失敗したら Undo 前（記録済み）の状態に戻し、チケットは残す。期限内なら押し直せる", () => {
  const { DL } = setup();
  DL.issue("k", { before: "A", after: "B", fingerprint: "B" });
  const a = fakeAdapter("B");
  a.saveOk = false;
  assert.deepEqual(snap(DL.undo("k", a)), { ok: false, code: "SAVE_FAILED" });
  assert.equal(a.data, "B", "記録済みの状態に戻っている");
  assert.deepEqual(a.restores, ["A", "B"], "いったん元に戻し、保存に失敗したので記録済みに戻した");
  assert.ok(DL.peek("k"), "チケットは残る");
  assert.ok(DL.canUndo("k", a), "同じ Undo をまた出せる");
  a.saveOk = true;
  assert.deepEqual(snap(DL.undo("k", a)), { ok: true });
  assert.equal(a.data, "A");
  assert.equal(DL.peek("k"), null, "成功したらチケットは消える");
});

test("DoneLogic: メモリだけ。localStorage に何も書かない。種類ごとに独立している", () => {
  const { env, DL } = setup();
  DL.issue("a", { before: 1, after: 2, fingerprint: "2", meta: { text: "x" } });
  DL.issue("b", { before: 3, after: 4, fingerprint: "4" });
  assert.equal(env.ls.setCalls.length, 0, "localStorage への書き込みなし");
  assert.deepEqual(snap(DL.peek("a").meta), { text: "x" });
  DL.clear("a");
  assert.equal(DL.peek("a"), null);
  assert.ok(DL.peek("b"));
  const code = JS("done-logic.js").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(code, /localStorage|Storage\./, "ソースにも保存の呼び出しがない");
});

// ---------- 月経の adapter：記録の保存失敗（操作前へ戻す） ----------

test("月経開始の保存失敗: 操作前の状態に戻り、Undo は出ず、「何も変更していません」と案内する", () => {
  const { env, ui, s, t, DL, html } = setup();
  const before = snap(s);
  env.ls.failAllSet = true;
  ui._handle(s, "start");
  assert.deepEqual(snap(s), before, "状態が完全に元のまま");
  assert.equal(DL.peek("cycle"), null, "チケットを作らない");
  assert.match(ui._msg, /何も変更していません/);
  assert.match(html(), /何も変更していません/);
  assert.doesNotMatch(html(), /data-done-undo/);
  assert.ok(t.renders >= 1);
});

test("月経終了の保存失敗: 操作前の状態（月経中）に戻る", () => {
  const { env, ui, s, clock, DL } = setup();
  ui._handle(s, "start");
  DL.clearAll(); // 開始の Undo は関係ない
  clock.t += 3 * 24 * 60 * MIN;
  const before = snap(s);
  env.ls.failAllSet = true;
  ui._handle(s, "end");
  assert.deepEqual(snap(s), before);
  assert.equal(s.cycleEntries[0].endDate, null, "月経中のまま");
  assert.equal(DL.peek("cycle"), null);
  assert.match(ui._msg, /何も変更していません/);
});

test("日付を選んだ開始・開始日の修正の保存失敗も、操作前の状態に戻る", () => {
  const { env, ui, s, clock, DL } = setup();
  ui._handle(s, "pick-start");
  ui._picker.date = "2026-12-13";
  env.ls.failAllSet = true;
  ui._commitPicker(s);
  assert.equal(s.cycleEntries.length, 0);
  assert.equal(ui._picker.date, "2026-12-13", "日付の入力は開いたまま残り、選んだ日付を失わない");
  ui._picker = null;
  env.ls.failAllSet = false;
  ui._handle(s, "start");
  DL.clearAll();
  clock.t += 60 * MIN;
  const before = snap(s);
  ui._handle(s, "edit-start");
  ui._picker.date = "2026-12-14";
  env.ls.failAllSet = true;
  ui._commitPicker(s);
  assert.deepEqual(snap(s), before);
});

// ---------- 月経の adapter：Undo ----------

test("開始 → Undo: 状態が操作前と完全に一致する。Recorded と Undo が出て、Undo 後は消える", () => {
  const { ui, s, html, DL } = setup();
  const before = snap(s);
  ui._handle(s, "start");
  assert.equal(s.cycleEntries.length, 1);
  assert.equal(s.cycleEntries[0].startDate, "2026-12-15");
  const h = html();
  assert.match(h, /✓ Recorded/);
  assert.match(h, /data-done-undo="cycle"/);
  assert.match(h, /開始 12\/15/);
  assert.doesNotMatch(h, /data-cycle-home="end"/, "Recorded の間は同じ場所に Undo を出す");
  ui._undo(s);
  assert.deepEqual(snap(s), before, "状態が完全に一致");
  assert.equal(DL.peek("cycle"), null);
  assert.match(html(), /取り消しました/);
  assert.match(html(), /data-cycle-home="start"/);
});

test("終了 → Undo: 月経中に戻り、endDate と updatedAt も元のとおり", () => {
  const { ui, s, clock, DL } = setup();
  ui._handle(s, "start");
  DL.clearAll();
  clock.t += 4 * 24 * 60 * MIN;
  const before = snap(s);
  ui._handle(s, "end");
  assert.equal(s.cycleEntries[0].endDate, "2026-12-19");
  assert.match(ui.cardInnerHtml(s), /終了 12\/19/);
  ui._undo(s);
  assert.deepEqual(snap(s), before);
  assert.equal(s.cycleEntries[0].endDate, null);
});

test("開始日の修正 → Undo: 直す前に戻る", () => {
  const { ui, s, clock, DL } = setup();
  ui._handle(s, "start");
  DL.clearAll();
  clock.t += 60 * MIN;
  const before = snap(s);
  ui._handle(s, "edit-start");
  assert.equal(ui._picker.mode, "editStart");
  ui._picker.date = "2026-12-13";
  ui._commitPicker(s);
  assert.equal(s.cycleEntries[0].startDate, "2026-12-13");
  assert.match(ui.cardInnerHtml(s), /開始日を 12\/13 に直しました/);
  ui._undo(s);
  assert.deepEqual(snap(s), before);
});

test("Undo の保存失敗: 記録済みの状態に戻り、Undo は残る。期限内なら押し直せる", () => {
  for (const op of ["start", "end"]) {
    const { env, ui, s, clock, DL, html } = setup();
    if (op === "end") {
      ui._handle(s, "start");
      DL.clearAll();
      clock.t += 2 * 24 * 60 * MIN;
    }
    const before = snap(s);
    ui._handle(s, op);
    const recorded = snap(s);
    env.ls.failAllSet = true;
    ui._undo(s);
    assert.deepEqual(snap(s), recorded, `${op}: 記録済みの状態に戻っている`);
    assert.match(ui._msg, /保存できませんでした。何も変更していません/);
    assert.match(html(), /data-done-undo/, `${op}: Undo は残る`);
    env.ls.failAllSet = false;
    ui._undo(s);
    assert.deepEqual(snap(s), before, `${op}: 押し直すと、操作前に戻る`);
  }
});

test("Undo 待機中に別機能の記録を足しても、その記録は消えない（復元するのは cycleEntries だけ）", () => {
  const { env, ui, s } = setup();
  ui._handle(s, "start");
  // 別の機能の記録（体調・Protein・体重・注射）を、このあと保存する
  s.conditionEntries.push({ id: 99, date: "2026-12-15", time: "10:00", level: "mild", symptoms: [], comment: "待機中", createdAt: "2026-12-15T01:00:00.000Z" });
  s.proteinEntries.push({ id: 99, date: "2026-12-15", time: null, sourceType: "meal", sourceId: null, sourceName: "待機中", quantity: null, unitProtein: null, servingScoops: null, proteinTotal: 12, memo: null, createdAt: "2026-12-15T01:00:00.000Z" });
  s.dailyRecords.push({ date: "2026-12-15", weight: 60.1, bodyComposition: {}, comment: "待機中" });
  s.injections.push({ id: 99, date: "2026-12-15", dose: 2.5, status: "administered", comment: "待機中" });
  assert.ok(env.Storage.save(s));
  const others = withoutCycle(s);
  assert.match(ui.cardInnerHtml(s), /data-done-undo/, "別機能の記録では、月経の Undo は消えない");
  ui._undo(s);
  assert.equal(s.cycleEntries.length, 0, "月経は戻る");
  assert.deepEqual(withoutCycle(s), others, "ほかの記録・設定・ui は1件も変わらない");
  assert.ok(s.conditionEntries.some((e) => e.id === 99) && s.proteinEntries.some((e) => e.id === 99) && s.dailyRecords.some((r) => r.comment === "待機中") && s.injections.some((i) => i.id === 99));
});

test("月経データが変わったあとは、古い Undo を実行できない（表示も出ない）", () => {
  const { ui, s, L, DL, html } = setup();
  ui._handle(s, "start");
  // 別の経路（記録タブの編集）で月経が変わった
  const r = L.applyEdit(s, s.cycleEntries[0].id, { startDate: "2026-12-14" }, null, new Date(2026, 11, 15, 9, 5));
  assert.ok(r.ok);
  const changed = snap(s);
  assert.doesNotMatch(html(), /data-done-undo/, "Undo は出ない");
  ui._undo(s);
  assert.deepEqual(snap(s), changed, "実行されない（変わったあとの状態が残る）");
  assert.match(ui._msg, /記録が変わったため/);
  assert.equal(DL.peek("cycle"), null);
});

test("期限（10分）を過ぎたら、Undo は実行できず、画面も通常のボタンに戻る", () => {
  const { ui, s, clock, html } = setup();
  ui._handle(s, "start");
  clock.t += 10 * MIN;
  assert.doesNotMatch(html(), /data-done-undo/);
  assert.match(html(), /data-cycle-home="end"/);
  const recorded = snap(s);
  ui._undo(s);
  assert.deepEqual(snap(s), recorded);
  assert.match(ui._msg, /10分）を過ぎました/);
  // 押した時点での判定（画面は古いまま）
  const t2 = setup();
  t2.ui._handle(t2.s, "start");
  const rec2 = snap(t2.s);
  t2.clock.t += 10 * MIN + 1;
  t2.ui._undo(t2.s);
  assert.deepEqual(snap(t2.s), rec2);
});

test("読み取り専用のときは、記録も Undo も実行できない（ボタンは無効・保存に触れない）", () => {
  const { env, ui, s, saved } = setup();
  ui._handle(s, "start");
  const recorded = snap(s);
  env.Storage.readOnly = true;
  const n = env.ls.setCalls.length;
  const h = ui.cardInnerHtml(s);
  assert.doesNotMatch(h, /data-done-undo/, "読み取り専用では Undo を出さない");
  assert.match(h, /いまは変更を保存できません/);
  ui._undo(s);
  ui._handle(s, "end");
  assert.deepEqual(snap(s), recorded);
  assert.equal(env.ls.setCalls.length, n, "保存を試みていない");
  assert.match(ui.cardInnerHtml(s), /data-cycle-home="end" data-done-lock disabled/);
  assert.equal(saved.n, 1, "最初の記録の1回だけ");
});

test("Undo のあとの保存は、既存の保存の経路（Storage.save → onSaved）で1回だけ行われる。新しい保存先・項目は作らない", () => {
  const { env, ui, s, saved } = setup();
  ui._handle(s, "start");
  assert.equal(saved.n, 1);
  const writes = env.ls.setCalls.length;
  ui._undo(s);
  assert.equal(saved.n, 2, "Undo の保存で、同期の予約が1回だけ呼ばれる（記録と同じ経路）");
  assert.equal(env.ls.setCalls.length, writes + 1, "localStorage への書き込みは1回");
  assert.deepEqual([...new Set(env.ls.setCalls)], [env.STORAGE_KEY], "書くキーは既存の1つだけ");
  const stored = JSON.parse(env.ls.getItem(env.STORAGE_KEY));
  assert.deepEqual(stored.cycleEntries, [], "保存された内容も、Undo 後の状態");
  assert.equal(stored.schemaVersion, env.get("SCHEMA_VERSION"), "schema は変わらない");
});

test("記録が拒否されたとき（重なり・未来日）は、理由を出し、記録タブへの導線を出す。状態は変わらず Undo も出ない", () => {
  const { ui, s, DL, html, t: tt } = setup();
  s.cycleEntries = [{ id: 1, startDate: "2026-12-10", endDate: "2026-12-14", comment: "", createdAt: "", updatedAt: "" }];
  const before = snap(s);
  ui._handle(s, "pick-start");
  ui._picker.date = "2026-12-12"; // 既存の期間と重なる
  ui._commitPicker(s);
  assert.deepEqual(snap(s), before);
  assert.match(ui._msg, /重なって/);
  assert.match(html(), /記録タブで確認/);
  assert.equal(DL.peek("cycle"), null);
  ui._handle(s, "pick-start");
  ui._picker.date = "2026-12-20"; // 未来
  ui._commitPicker(s);
  assert.match(ui._msg, /未来/);
  assert.deepEqual(snap(s), before);
  ui._handle(s, "detail");
  assert.deepEqual([...tt.screens], ["records"], "詳細は記録タブへ");
});

test("DoneUI: Recorded の行は role=status、Undo は44px以上のタップ領域のクラス。文言は escape される", () => {
  const { env } = setup();
  const h = vm.runInContext(`DoneUI.recordedHtml("cycle", { text: "<b>開始</b>", note: "n" })`, env.ctx);
  assert.match(h, /role="status"/);
  assert.doesNotMatch(h, /<div class="done-recorded" role=/, "role=status は Undo ボタンを含む領域ではなく、ラベルだけに付ける");
  assert.match(h, /✓ Recorded/);
  assert.doesNotMatch(h, /<b>開始<\/b>/);
  assert.match(h, /&lt;b&gt;/);
  const css = fs.readFileSync(path.join(__dirname, "..", "css", "style.css"), "utf8");
  assert.match(css, /\.done-undo\s*\{[^}]*min-height:\s*44px/, "Undo のタップ領域");
  assert.match(css, /\.cycle-home-btn\s*\{[^}]*min-height:\s*44px/, "主ボタンのタップ領域");
  assert.match(vm.runInContext(`DoneUI.feedbackHtml("x")`, env.ctx), /aria-live="polite"/);
});

// ---------- 追加（Opus 独立レビューの指摘への対応） ----------

test("誤連打: 記録の直後に Undo を2回押しても、2回目で別の記録が始まらない（Undo が押した場所に別のボタンが描かれるため）", () => {
  const { ui, s, clock, html } = setup();
  ui.LOCK_MS = 1200;
  ui._handle(s, "pick-start");
  ui._picker.date = "2026-12-13";
  ui._commitPicker(s);
  assert.equal(s.cycleEntries.length, 1);
  assert.match(html(), /data-done-undo="cycle"[^>]*disabled/, "直後は Undo も無効");
  ui._undo(s); // 1.2秒以内：無視される
  assert.equal(s.cycleEntries.length, 1, "取り消しも始まっていない");
  clock.t += 1200;
  assert.doesNotMatch(html(), /data-done-undo="cycle"[^>]*disabled/);
  ui._undo(s);
  assert.equal(s.cycleEntries.length, 0, "1.2秒後の Undo は実行される");
  ui._handle(s, "start"); // Undo の直後の「開始」は無視される
  assert.equal(s.cycleEntries.length, 0, "Undo の直後に、誤って別の開始が記録されない");
  assert.match(html(), /data-cycle-home="start"[^>]*disabled/);
  clock.t += 1200;
  ui._handle(s, "start");
  assert.equal(s.cycleEntries.length, 1);
});

test("誤連打: 開始を2回続けて押しても、2回目は無視される（月経中の「終了」を誤って押さない）", () => {
  const { ui, s, clock } = setup();
  ui.LOCK_MS = 1200;
  ui._handle(s, "start");
  ui._handle(s, "end");
  assert.equal(s.cycleEntries[0].endDate, null, "直後の「終了」は無視される");
  clock.t += 1200;
  ui._handle(s, "end");
  assert.equal(s.cycleEntries[0].endDate, "2026-12-15");
});

test("終了の対象は、画面に出している記録（homeSummary の記録）。月経中が複数ある不正な状態でも、表示と操作がずれない", () => {
  const { ui, s } = setup();
  s.cycleEntries = [
    { id: 1, startDate: "2026-11-01", endDate: null, comment: "", createdAt: "", updatedAt: "" },
    { id: 2, startDate: "2026-12-10", endDate: null, comment: "", createdAt: "", updatedAt: "" },
  ];
  assert.equal(ui._openEntry(s).id, 2, "開始日が最新の月経中の記録");
  const before = snap(s);
  ui._handle(s, "end");
  // 対象は表示している記録（id 2）。もう1件の月経中の記録と重なるので、既存の検証（OVERLAP）が拒否し、データは変わらない
  assert.deepEqual(snap(s), before);
  assert.match(ui._msg, /重なって/);
  s.cycleEntries[0].endDate = "2026-11-05"; // 古い方が閉じていれば、表示している記録（id 2）が終了する
  ui._handle(s, "end");
  assert.equal(s.cycleEntries.find((e) => e.id === 2).endDate, "2026-12-15", "表示している記録が終了する");
});

test("開始日を直す: 開いたあとで同じ記録が別の経路で変わっていたら、古い日付で上書きしない（STALE_SOURCE）", () => {
  const { ui, s, L } = setup();
  ui._handle(s, "start");
  ui._handle(s, "edit-start");
  ui._picker.date = "2026-12-10";
  // 記録タブで同じ記録の開始日が直された
  assert.ok(L.applyEdit(s, s.cycleEntries[0].id, { startDate: "2026-12-08" }, null, new Date(2026, 11, 15, 9, 5)).ok);
  const changed = snap(s);
  ui._commitPicker(s);
  assert.deepEqual(snap(s), changed, "上書きされない");
  assert.match(ui._msg, /記録が変わりました|もう一度/);
});

test("日付は確定のときに入力欄の今の値を読み直す（change が届かない端末でも、選んだ日で記録される）", () => {
  const { env, ui, s } = setup();
  ui._handle(s, "pick-start");
  vm.runInContext(`document.querySelector = (sel) => (sel === "#cycle-home-date" ? { value: "2026-12-12" } : null);`, env.ctx);
  ui._commitPicker(s);
  assert.equal(s.cycleEntries[0].startDate, "2026-12-12");
});

test("Undo に成功したときの文言は、操作に合う（開始＝記録前／終了＝月経中／開始日を直す＝直す前）。aria-label は日本語として自然", () => {
  const { ui, s, clock, DL } = setup();
  ui._handle(s, "start");
  ui._undo(s);
  assert.match(ui._msg, /記録前に戻しました/);
  ui._handle(s, "start");
  DL.clearAll();
  clock.t += 24 * 60 * MIN;
  ui._handle(s, "end");
  ui._undo(s);
  assert.match(ui._msg, /月経中に戻しました/);
  ui._handle(s, "edit-start");
  ui._picker.date = "2026-12-14";
  ui._commitPicker(s);
  assert.match(ui.cardInnerHtml(s), /aria-label="直前の記録を取り消す（Undo）"/);
  ui._undo(s);
  assert.match(ui._msg, /開始日を直す前に戻しました/);
});

test("DoneUI.bindUndo: Undo ボタンに handler(kind) が結びつく。Undo 以外のボタンには結びつかない", () => {
  const { env } = setup();
  const calls = [];
  const btn = { dataset: { doneUndo: "cycle" }, listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; } };
  const root = { querySelectorAll: (sel) => (sel === "[data-done-undo]" ? [btn] : []) };
  env.ctx.__calls = calls;
  vm.runInContext(`__bind = (root) => DoneUI.bindUndo(root, (k) => __calls.push(k));`, env.ctx);
  env.ctx.__bind(root);
  btn.listeners.click();
  assert.deepEqual([...calls], ["cycle"]);
});

test("日付の入力欄を空にして確定しても、直前に選んだ日付では記録しない", () => {
  const { env, ui, s } = setup();
  ui._handle(s, "pick-start");
  ui._picker.date = "2026-12-13";
  vm.runInContext(`document.querySelector = (sel) => (sel === "#cycle-home-date" ? { value: "" } : null);`, env.ctx);
  ui._commitPicker(s);
  assert.equal(s.cycleEntries.length, 0);
  assert.match(ui._msg, /日付を確認してください/);
});
