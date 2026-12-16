// v35.3 のテスト共通: 注射の画面側（DONE!・Undo・予定に戻す）を、DOM なしで読み込む。すべてメモリ上のダミー
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { D, stateWith, admin, sched, clone } = require("./injection-helpers");

const JS = path.join(__dirname, "..", "js");

// env に画面側のスクリプトを足す。UI は呼び出しを記録するだけの代役。ui の時計は clock.t で進める
function loadDoneUi(env, start = D(2026, 10, 14, 12, 0)) {
  const clock = { t: start };
  const calls = { renderHome: 0, modal: [], hidden: 0, screens: [], info: [], confirm: [], reRender: 0 };
  vm.runInContext(
    'function escapeHtml(s){return String(s).replace(/[&<>"\']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","\'":"&#39;"}[c]));} const UI={lineIcon(){return "";}};',
    env.ctx
  );
  for (const f of ["done-logic.js", "ui-done.js", "ui-injection.js", "ui-injection-done.js"]) {
    vm.runInContext(fs.readFileSync(path.join(JS, f), "utf8"), env.ctx, { filename: f });
  }
  const UI = env.get("UI");
  UI.renderHome = () => calls.renderHome++;
  UI.showModal = (h) => calls.modal.push(h);
  UI.hideModal = () => calls.hidden++;
  UI.switchScreen = (n) => calls.screens.push(n);
  const Done = env.get("InjectionDoneUI");
  const Inj = env.get("InjectionUI");
  const Logic = env.get("DoneLogic");
  Done._now = () => new Date(clock.t.getTime());
  Inj._now = () => new Date(clock.t.getTime());
  Logic._now = () => clock.t.getTime();
  Inj._info = (title, body) => calls.info.push({ title, body });
  Inj._confirm = (o) => calls.confirm.push(o);
  Inj._close = () => calls.hidden++;
  Inj._reRender = () => calls.reRender++;
  const advance = (ms) => (clock.t = new Date(clock.t.getTime() + ms));
  return { env, clock, advance, calls, Done, Inj, Logic, L: env.get("InjectionLogic"), Stock: env.get("StockLogic") };
}

// 前回 10/7 09:00・2.5mg、今日 10/14 09:00 の予定がある状態（定例は水曜 09:00）
function todayState(env, { prevDose = 2.5, base = null } = {}) {
  const s = stateWith(env);
  if (prevDose !== null) admin(env, s, "2026-10-07", "09:00", { dose: prevDose, scheduledAt: "2026-10-07", scheduledTime: "09:00", scheduleVersionId: 1 });
  else s.injectionSchedule.regular.effectiveFrom = "2026-10-14"; // 初回（手前の回を打ち忘れにしない）
  sched(env, s, "2026-10-14", "09:00", { scheduleVersionId: 1 });
  s.injectionSchedule.baseDoseMg = base;
  return s;
}

// DONE! → 確認画面の「記録する」まで（画面を通さない）
function done(ui, state, choice = {}) {
  const opened = ui.Done.openContext(state, ui.Done._now());
  return ui.Done.record(state, opened, { dose: ui.Done.doseForDone(state), site: null, confirmDose: false, confirmInterval: false, ...choice });
}

const core = (s) => clone({ injections: s.injections, injectionSchedule: s.injectionSchedule });
// 予定に戻した記録を DONE! 前と比べるときの、意味上の比較。updatedAt は戻らず、薬剤名の「空（null）」と「項目なし」は同じ扱い。
// この比較は「予定に戻す」のテストだけで使う（Undo の照合・完全復元の検証は、そのまま deepEqual で行う）
const semantic = (rec) => {
  const r = clone(rec);
  delete r.updatedAt;
  if (r.productId === null) delete r.productId;
  return r;
};

module.exports = { loadDoneUi, todayState, done, core, semantic, D, stateWith, admin, sched, clone };
