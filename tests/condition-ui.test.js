// 体調・副作用: 画面層（HOMEのモード・下書き・保存手順・日付切替・エスケープ）。DOM は最小のダミーで置き換える

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { loadEnv, sampleState, clone } = require("./helpers");

const D = (day, h = 12, m = 0) => new Date(2026, 9, day, h, m, 0);

function setup(now = D(15)) {
  const env = loadEnv();
  const s = sampleState(env);
  s.conditionEntries = [];
  vm.runInContext(
    `function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c]));}
     const __t = { cardHtml: null, renderHome: 0, detailHtml: null, modals: [], screens: [], hidden: 0, h: {} };
     const __card = { set innerHTML(v){ __t.cardHtml = v; }, get innerHTML(){ return __t.cardHtml; }, querySelectorAll(){ return []; }, querySelector(){ return null; } };
     const __home = { hidden: false, contains(){ return false; } };
     const setTimeout = () => 0;
     const UI = { state: null, lineIcon(){ return ""; }, showModal(h){ __t.modals.push(h); }, hideModal(){ __t.hidden++; }, switchScreen(n){ __t.screens.push(n); }, renderHome(){ __t.renderHome++; } };
     const document = {
       activeElement: null,
       querySelector(sel){ return sel.includes(".condition-card") ? __card : sel === '[data-screen="home"]' ? __home : null; },
       querySelectorAll(){ return []; },
       getElementById(id){ return id === "condition-root" ? { set innerHTML(v){ __t.detailHtml = v; } } : { addEventListener(ev, fn){ __t.h[id] = fn; }, scrollIntoView(){} }; },
       addEventListener(){}
     };`,
    env.ctx
  );
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", "ui-condition.js"), "utf8"), env.ctx, { filename: "ui-condition.js" });
  const ui = env.get("ConditionUI");
  const t = env.get("__t");
  const L = env.get("ConditionLogic");
  let clock = now;
  ui._now = () => new Date(clock.getTime());
  env.get("UI").state = s;
  const saves = { n: 0, ok: true };
  env.Storage.save = () => {
    saves.n++;
    return saves.ok;
  };
  return { env, ui, t, L, s, saves, setNow: (d) => (clock = d) };
}
const card = (ui, s) => ui.homeCardInnerHtml(s);

test("HOME: 体調・副作用は見出しと大きな「詳しく」だけ。顔・メモ欄・記録する・直す は出さず、お通じはそのまま下に出る。保存しない", () => {
  const { ui, s, saves } = setup();
  const before = JSON.stringify(s);
  const html = card(ui, s);
  assert.match(html, /今日の体調・副作用/);
  assert.match(html, /<button type="button" class="cycle-home-btn" data-cond-act="more" aria-label="体調・副作用を詳しく">詳しく<\/button>/);
  assert.doesNotMatch(html, /data-cond-level|cond-faces|cond-memo|cond-home-save|cond-unsaved|>記録する<|>直す<|もう1回|記録済み/);
  assert.equal(JSON.stringify(s), before);
  assert.equal(saves.n, 0);
});

test("HOME: 記録タブで記録すると「記録済み（時刻）」と今日の件数が出る。時刻は最新の記録。メモ・段階は出さない。日付が変わると昨日の記録は出さない", () => {
  const { ui, s, L, setNow } = setup(D(15, 7, 30));
  L.applyAdd(s, { date: "2026-10-15", time: "07:30", level: "mild", symptoms: [], comment: "朝のメモ" }, D(15, 7, 30));
  assert.match(card(ui, s), /記録済み（07:30）</);
  ui._view = "new";
  ui._detailDraft(s);
  ui._new.level = "none";
  setNow(D(15, 21, 10));
  ui._detailSave(s);
  assert.deepEqual(clone(s.conditionEntries.map((e) => [e.level, e.time])), [["mild", "07:30"], ["none", "21:10"]], "朝の記録は残る");
  const html = card(ui, s);
  assert.match(html, /記録済み（21:10）　今日 2件/);
  assert.doesNotMatch(html, /朝のメモ/);
  setNow(D(16, 0, 0));
  assert.doesNotMatch(card(ui, s), /記録済み/);
});

test("記録タブの編集: 同じ記録のまま更新し、触っていない症状・改行のあるメモ・severe・作成日時は保つ。症状つきを「なし」にする保存と、保存失敗は何も変えない", () => {
  const { ui, s, saves } = setup();
  s.conditionEntries = [{ id: 1, date: "2026-10-15", time: "08:00", level: "severe", symptoms: ["nausea"], comment: "1行目\n2行目", createdAt: D(15, 8).toISOString() }];
  ui._startEdit(s, 1);
  ui._edit.time = "08:30";
  ui._detailSave(s);
  const e = s.conditionEntries[0];
  assert.equal(s.conditionEntries.length, 1);
  assert.deepEqual(clone([e.id, e.time, e.level, e.symptoms, e.comment, e.createdAt]), [1, "08:30", "severe", ["nausea"], "1行目\n2行目", D(15, 8).toISOString()]);
  const before = JSON.stringify(s);
  ui._startEdit(s, 1);
  ui._edit.level = "none";
  ui._detailSave(s);
  assert.equal(JSON.stringify(s), before);
  assert.match(ui._detailMsg, /症状が選ばれているため/);
  ui._edit.level = "mild";
  saves.ok = false;
  ui._detailSave(s);
  assert.equal(JSON.stringify(s), before);
  assert.match(ui._detailMsg, /何も変更していません/);
});

test("日付切替: 変わったことを検出したらHOMEを描き直す。HOMEで入力中は描き直さず、次の確認で更新する。HOMEが非表示なら描かない", () => {
  const { env, ui, t, setNow } = setup(D(14, 23, 50));
  ui._lastDate = "2026-10-14";
  assert.equal(ui.checkDateChange(), false, "同じ日なら何もしない");
  setNow(D(15, 0, 1));
  env.get("document").activeElement = { tagName: "INPUT" };
  env.get("__home").contains = () => true;
  assert.equal(ui.checkDateChange(), false);
  assert.equal(t.renderHome, 0);
  env.get("document").activeElement = null;
  assert.equal(ui.checkDateChange(), true);
  assert.equal(t.renderHome, 1);
  assert.equal(ui._lastDate, "2026-10-15");
  env.get("__home").hidden = true;
  setNow(D(16, 0, 1));
  assert.equal(ui.checkDateChange(), true);
  assert.equal(t.renderHome, 1);
  assert.equal(ui._lastDate, "2026-10-16");
});

test("エスケープ: メモ・症状・時刻・日付に入っていたタグは、HOME・履歴ともに文字として出る", () => {
  const { ui, s } = setup();
  const evil = '<img src=x onerror=alert(1)>"\'&';
  s.conditionEntries = [
    { id: 1, date: "2026-10-15", time: "<i>", level: "mild", symptoms: ["nausea", "<b>x</b>"], comment: evil, createdAt: D(15, 8).toISOString() },
    { id: 2, date: "2026-10-14", time: "<i>", level: "none", symptoms: [], comment: evil, createdAt: D(14, 8).toISOString() },
  ];
  const home = card(ui, s);
  ui.renderDetail(s);
  ui._view = "history";
  const dh = ui._detailHtml(s);
  ui._view = "edit";
  ui._edit = ui._detailFromEntry(s.conditionEntries[0]);
  const eh = ui._detailHtml(s);
  // 顔アイコン自体の <img src="assets/body-garden/condition-*.png" ...> は正規の表示なので許容し、
  // 貼り付け由来の <img src=x onerror=...> だけが出ていないことを確認する
  const evilImg = /<img src=x/;
  assert.match(eh, /&lt;img/, "編集フォームの値もエスケープされる");
  assert.doesNotMatch(eh, evilImg);
  for (const html of [home, dh]) {
    assert.doesNotMatch(html, evilImg);
    assert.doesNotMatch(html, /<b>x/);
    assert.doesNotMatch(html, /<i>/);
  }
  assert.match(home, /記録済み（&lt;i&gt;）/);
  assert.match(dh, /&lt;img/);
});

test("記録タブ: 追加で古い日付の記録を足すと、履歴に出る日数が広がり、履歴に戻る。編集の更新・削除（確認付き）も1件だけに作用する", () => {
  const { ui, s, saves } = setup();
  ui._historyDates = 1;
  const base = (date) => ({ date, time: "", level: "mild", symptoms: ["nausea"], comment: "x" });
  for (const d of ["2026-10-14", "2026-10-13"]) {
    ui._view = "new";
    ui._new = { mode: "add", source: null, ...base(d), timeAuto: false };
    ui._detailSave(s);
    assert.equal(ui._view, "history", "保存したら履歴に戻る");
    assert.equal(ui._new, null, "保存した下書きは破棄する");
  }
  assert.equal(s.conditionEntries.length, 2);
  assert.ok(ui._historyDates >= 2, "追加した日付が履歴に出る");
  // 編集は、履歴で「編集」を選んだときだけ始まる
  const e = s.conditionEntries[0];
  assert.equal(ui._edit, null);
  ui._startEdit(s, e.id);
  assert.equal(ui._view, "edit");
  ui._edit.level = "none";
  ui._edit.symptoms = [];
  ui._detailSave(s);
  assert.equal(s.conditionEntries.find((x) => x.id === e.id).level, "none");
  assert.equal(s.conditionEntries.length, 2);
  assert.equal(ui._view, "history");
  assert.equal(ui._edit, null);
  // 削除は確認モーダルを出し、OK で1件だけ消える
  const before = saves.n;
  ui._confirmDelete(s, e.id);
  assert.equal(saves.n, before, "確認を出しただけでは保存しない");
});

test("記録タブ: 「詳しく記録」は入口。既存の記録には触れず、「新しく記録する」を開く（記録済みでも編集画面は開かない）", () => {
  const { ui, s, L, t } = setup();
  L.applyAdd(s, { date: "2026-10-15", time: "07:30", level: "mild", symptoms: [], comment: "朝" }, D(15, 7, 30));
  ui._openDetailFromHome();
  assert.deepEqual(clone(t.screens), ["records"]);
  assert.equal(ui._view, "new");
  assert.equal(ui._edit, null, "既存の記録の編集は始まらない");
  assert.equal(s.conditionEntries.length, 1);
  assert.equal(s.conditionEntries[0].comment, "朝");
});

test("記録タブ: 履歴を見る → 編集は明示操作。編集中に移動すると、変更があれば確認を出し、破棄を選ぶまで編集を続けられる", () => {
  const { ui, s, L, t } = setup();
  const e = L.applyAdd(s, { date: "2026-10-14", time: "08:00", level: "mild", symptoms: ["nausea"], comment: "a" }, D(14, 8)).entry;
  ui._view = "history";
  ui._startEdit(s, e.id);
  assert.equal(ui._view, "edit");
  // 変更なしで移動 → 確認なしで移動
  ui._setView(s, "new");
  assert.equal(ui._view, "new");
  assert.equal(ui._edit, null);
  // 変更ありで移動 → 確認を出し、まだ移動しない
  ui._startEdit(s, e.id);
  ui._edit.comment = "b";
  const n = t.modals.length;
  ui._setView(s, "history");
  assert.equal(t.modals.length, n + 1);
  assert.equal(ui._view, "edit", "確認の間は編集のまま");
  assert.ok(ui._edit);
  assert.equal(s.conditionEntries[0].comment, "a", "元の記録は変わらない");
});

test("記録タブ: 新しく記録する の下書きは、履歴を見に行って戻っても消えない", () => {
  const { ui, s } = setup();
  ui._view = "new";
  ui._detailDraft(s);
  ui._new.level = "mild";
  ui._new.comment = "書きかけ";
  ui._setView(s, "history");
  ui._setView(s, "new");
  assert.equal(ui._new.comment, "書きかけ");
  assert.equal(ui._new.level, "mild");
});

test("記録タブ: 編集中の記録が別の操作で変わった・消えたら、編集を終えて履歴に戻る（古い下書きで上書きしない）", () => {
  const { ui, s, L } = setup();
  const e = L.applyAdd(s, { date: "2026-10-14", time: "08:00", level: "mild", symptoms: [], comment: "a" }, D(14, 8)).entry;
  ui._startEdit(s, e.id);
  ui._edit.comment = "編集中";
  L.applyDelete(s, e.id, L.sourceOf(e));
  L.applyAdd(s, { date: "2026-10-14", time: "21:00", level: "none", symptoms: [], comment: "別の記録" }, D(14, 21)); // id が再利用される
  ui._detailSave(s);
  assert.equal(s.conditionEntries[0].comment, "別の記録");
  assert.equal(ui._view, "history");
  assert.equal(ui._edit, null);
});

test("顔アイコン: 画像が未設定の間は枠と文字ラベルだけ。パスを設定すると枠の中に img が入る（絵文字は使わない）", () => {
  const { env, ui, s } = setup();
  const assets = env.get("CONDITION_FACE_ASSETS");
  const saved = { ...assets };
  // 未設定（null）の場合のフォールバック表示を確認
  assets.none = null;
  assets.mild = null;
  assets.moderate = null;
  let html = ui._detailHtml(s);
  assert.match(html, /class="cond-face" data-face="none" aria-hidden="true"><\/span>/);
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /[\u{1F300}-\u{1FAFF}☀-➿]/u, "絵文字を使わない");
  // 1件だけ設定した場合
  assets.none = "assets/body-garden/face-none.png";
  html = ui._detailHtml(s);
  assert.match(html, /<span class="cond-face" data-face="none"[^>]*><img src="assets\/body-garden\/face-none.png" alt="" onerror="this.remove\(\)" \/><\/span>/);
  Object.assign(assets, saved);
});

test("顔アイコン: 正式素材3種（none/mild/moderate）が設定済みで、記録タブの3択が img で表示され、HOMEには顔を出さない", () => {
  const { env, ui, s } = setup();
  const assets = env.get("CONDITION_FACE_ASSETS");
  assert.equal(assets.none, "assets/body-garden/condition-none.png");
  assert.equal(assets.mild, "assets/body-garden/condition-mild.png");
  assert.equal(assets.moderate, "assets/body-garden/condition-moderate.png");
  const home = card(ui, s);
  assert.doesNotMatch(home, /cond-face|condition-(none|mild|moderate)\.png/);
  ui._view = "new";
  const detail = ui._detailHtml(s);
  for (const [lv, path] of Object.entries(assets)) {
    const re = new RegExp(`data-cond-dlevel="${lv}"[^>]*><span class="cond-face" data-face="${lv}"[^>]*><img src="${path.replace(/\//g, "\\/")}" alt="" onerror="this.remove\\(\\)" />`);
    assert.match(detail, re, `記録タブ: ${lv}`);
  }
  assert.doesNotMatch(home + detail, /[\u{1F300}-\u{1FAFF}☀-➿]/u, "絵文字を使わない");
});

test("医療判断を示唆する文言（診断・治療・受診・危険・注意）を、画面に出さない。注意書きは「医療の判断や診断ではありません」", () => {
  const { ui, s } = setup();
  const html = card(ui, s) + ui._detailHtml(s);
  assert.doesNotMatch(html, /受診|危険|警告|副作用の可能性|薬を|中止|相談してください/);
  assert.match(html, /医療の判断や診断ではありません/);
});

test("severe の記録: 別の段階を選んだあとに「あり」へ戻しても severe のまま。変更なしと判定される", () => {
  const { ui, s } = setup();
  s.conditionEntries = [{ id: 1, date: "2026-10-15", time: "08:00", level: "severe", symptoms: [], comment: "", createdAt: D(15, 8).toISOString() }];
  // 記録タブ
  ui._startEdit(s, 1);
  ui._edit.level = "mild";
  ui._edit.level = ui._edit.source.level === "severe" ? "severe" : "moderate"; // クリック処理と同じ規則
  assert.equal(ui._editDirty(s), false);
});

test("記録タブ（新しく記録する）: 日付・時刻は、開いたときではなく、描くとき・保存するときの now に合わせる。本人が触った日付は動かさない", () => {
  const { ui, s, setNow } = setup(D(14, 8, 0));
  ui._view = "new";
  ui._detailDraft(s);
  assert.equal(ui._new.date, "2026-10-14");
  assert.equal(ui._new.time, "08:00");
  setNow(D(15, 21, 0)); // 翌日の夜に、また記録タブを開いて保存する
  ui._new.level = "mild";
  ui._detailSave(s);
  assert.equal(s.conditionEntries.length, 0, "入力があるまま日付が変わったら、1回目は保存しない");
  ui._detailSave(s);
  assert.equal(s.conditionEntries.length, 1);
  assert.equal(s.conditionEntries[0].date, "2026-10-15");
  assert.equal(s.conditionEntries[0].time, "21:00");
  // 日付を本人が選んだとき（過去日）は、そのまま
  ui._view = "new";
  ui._detailDraft(s);
  ui._new.date = "2026-10-10";
  ui._new.dateAuto = false;
  ui._new.time = "";
  ui._new.timeAuto = false;
  ui._new.level = "none";
  setNow(D(16, 9, 0));
  ui._detailSave(s);
  assert.equal(s.conditionEntries[1].date, "2026-10-10");
  assert.equal(s.conditionEntries[1].time, null);
});

test("「詳しく記録」: 記録タブで編集の途中なら、その編集を続ける（未保存の編集を失わない）", () => {
  const { ui, s, L } = setup();
  const e = L.applyAdd(s, { date: "2026-10-14", time: "08:00", level: "mild", symptoms: [], comment: "a" }, D(14, 8)).entry;
  ui._startEdit(s, e.id);
  ui._edit.comment = "編集中の内容";
  ui._openDetailFromHome();
  assert.equal(ui._view, "edit");
  assert.equal(ui._edit.comment, "編集中の内容");
});

test("未知の症状が残る記録の編集フォームには、その症状のチェックボックスが出る（外せる）。値はエスケープされる", () => {
  const { ui, s } = setup();
  s.conditionEntries = [{ id: 1, date: "2026-10-14", time: null, level: "mild", symptoms: ["head<ache>"], comment: "", createdAt: D(14, 8).toISOString() }];
  ui._startEdit(s, 1);
  const html = ui._detailHtml(s);
  assert.match(html, /data-cond-symptom="head&lt;ache&gt;" checked/);
  assert.doesNotMatch(html, /head<ache>/);
});

test("削除の確定: OK で1件だけ消える。保存失敗は元に戻す。確認のあとで記録が変わっていたら消さない。読み取り専用では消さない", () => {
  const { ui, s, L, t, saves } = setup();
  const a = L.applyAdd(s, { date: "2026-10-14", time: "08:00", level: "mild", symptoms: [], comment: "a" }, D(14, 8)).entry;
  const b = L.applyAdd(s, { date: "2026-10-14", time: "21:00", level: "none", symptoms: [], comment: "b" }, D(14, 21)).entry;
  // 保存失敗 → 元に戻る
  saves.ok = false;
  ui._confirmDelete(s, b.id);
  t.h["cond-del-ok"]();
  assert.equal(s.conditionEntries.length, 2);
  assert.match(ui._detailMsg, /何も変更していません/);
  // 確認のあとで、その記録が別の操作で変わった → 消さない
  saves.ok = true;
  ui._confirmDelete(s, b.id);
  s.conditionEntries = s.conditionEntries.map((e) => (e.id === b.id ? { ...e, comment: "変更された" } : e));
  t.h["cond-del-ok"]();
  assert.equal(s.conditionEntries.length, 2);
  assert.match(ui._detailMsg, /変わりました/);
  // 読み取り専用 → 消さない
  ui._writable = () => false;
  ui._confirmDelete(s, a.id);
  const n = saves.n;
  t.h["cond-del-ok"]();
  assert.equal(s.conditionEntries.length, 2);
  assert.equal(saves.n, n);
  // 通常 → その1件だけ消える
  ui._writable = () => true;
  ui._confirmDelete(s, a.id);
  t.h["cond-del-ok"]();
  assert.deepEqual(clone(s.conditionEntries.map((e) => e.id)), [b.id]);
  assert.match(ui._detailMsg, /削除しました/);
});

test("記録タブの保存: 保存失敗は元に戻し「何も変更していません」。読み取り専用では保存しない。編集中の破棄確認で OK を押すと変更が破棄される", () => {
  const { ui, s, L, t, saves } = setup();
  ui._view = "new";
  ui._detailDraft(s);
  ui._new.level = "mild";
  saves.ok = false;
  ui._detailSave(s);
  assert.equal(s.conditionEntries.length, 0);
  assert.match(ui._detailMsg, /何も変更していません/);
  assert.equal(ui._view, "new", "失敗したときは入力画面のまま（入力は残る）");
  assert.equal(ui._new.level, "mild");
  saves.ok = true;
  ui._writable = () => false;
  const n = saves.n;
  ui._detailSave(s);
  assert.equal(saves.n, n);
  assert.equal(s.conditionEntries.length, 0);
  ui._writable = () => true;
  // 編集中の破棄確認
  const e = L.applyAdd(s, { date: "2026-10-14", time: "08:00", level: "mild", symptoms: [], comment: "a" }, D(14, 8)).entry;
  ui._startEdit(s, e.id);
  ui._edit.comment = "b";
  ui._setView(s, "history");
  t.h["cond-leave-ok"]();
  assert.equal(ui._view, "history");
  assert.equal(ui._edit, null);
  assert.equal(s.conditionEntries[0].comment, "a");
});

test("日付またぎ: 昨日入れた下書きは、1回目の保存では記録せず知らせる。入力は残り、2回目で今日の日付の記録になる", () => {
  const { ui, s, t, saves, setNow } = setup(D(14, 23, 59));
  ui._view = "new";
  ui._detailDraft(s);
  Object.assign(ui._new, { level: "mild", symptoms: ["nausea"], comment: "架空のメモ" });
  setNow(D(15, 0, 1));
  ui._detailSave(s);
  assert.equal(s.conditionEntries.length, 0);
  assert.equal(saves.n, 0, "保存領域にも書かない");
  assert.equal(ui._new.date, "2026-10-15");
  assert.deepEqual([ui._new.level, Array.from(ui._new.symptoms), ui._new.comment], ["mild", ["nausea"], "架空のメモ"]);
  assert.match(t.detailHtml, /id="cond-day-note" role="status">日付が変わったので、日付を 10\/15 にしました。/);
  assert.match(t.detailHtml, /id="cond-date" value="2026-10-15"/);
  ui._detailSave(s);
  assert.equal(s.conditionEntries.length, 1);
  assert.equal(s.conditionEntries[0].date, "2026-10-15");
  assert.equal(s.conditionEntries[0].comment, "架空のメモ");
});

test("日付またぎ: 日付が同じ日や、何も入れていない下書きは、1回で保存する。本人が日付を選び直したら、そのまま保存する", () => {
  const { ui, s, t, setNow } = setup(D(14, 23, 0));
  ui._view = "new";
  ui._detailDraft(s);
  ui._new.level = "mild";
  setNow(D(14, 23, 59));
  ui._detailSave(s);
  assert.equal(s.conditionEntries.length, 1, "同じ日は確認を増やさない");
  ui._view = "new";
  ui.renderDetail(s); // 空の下書きを開いたまま日付が変わる
  setNow(D(15, 0, 1));
  ui.renderDetail(s);
  assert.match(t.detailHtml, /id="cond-day-note" role="status" hidden>/);
  ui._new.level = "none";
  ui._detailSave(s);
  assert.equal(s.conditionEntries.length, 2);
  assert.equal(s.conditionEntries[1].date, "2026-10-15");
  // 入力があって日付が変わったあと、本人が前の日を選び直した
  ui._view = "new";
  ui.renderDetail(s);
  ui._new.level = "mild";
  setNow(D(16, 0, 1));
  ui.renderDetail(s);
  t.h["cond-date"]({ target: { value: "2026-10-15" } });
  ui._detailSave(s);
  assert.equal(s.conditionEntries.length, 3);
  assert.equal(s.conditionEntries[2].date, "2026-10-15");
});

test("日付またぎ: 開いたままの入力欄は、描き直さずに日付・時刻と知らせだけを更新する（毎分の日付確認から）", () => {
  const { env, ui, s, t, setNow } = setup(D(14, 23, 59));
  ui._view = "new";
  ui._detailDraft(s);
  Object.assign(ui._new, { level: "mild", comment: "書きかけ" });
  const els = { "cond-date": { value: "2026-10-14" }, "cond-time": { value: "23:59" }, "cond-day-note": { textContent: "", hidden: true } };
  env.get("document").getElementById = (id) => els[id] || null;
  t.detailHtml = "そのまま";
  ui._lastDate = "2026-10-14";
  setNow(D(15, 0, 1));
  ui.checkDateChange();
  assert.equal(t.detailHtml, "そのまま", "描き直さない（入力途中の欄とカーソルを保つ）");
  assert.equal(els["cond-date"].value, "2026-10-15");
  assert.equal(els["cond-time"].value, "00:01");
  assert.equal(els["cond-day-note"].hidden, false);
  assert.match(els["cond-day-note"].textContent, /日付を 10\/15 にしました/);
  assert.equal(ui._new.dayHold, true);
  assert.equal(ui._new.comment, "書きかけ");
});
