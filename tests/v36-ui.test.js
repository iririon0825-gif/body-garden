// v36.0 S6: お通じと「補給なし」の画面。DOM は最小の代役。すべてダミー。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadEnv, sampleState, clone } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");
const D = (day, h = 12, m = 0, s = 0) => new Date(2026, 9, day, h, m, s);

// 描いた HTML の data-* 属性から、押せる代役の要素を作る（要素は描くたびに1回だけ作り、どの検索でも同じものを返す）
function makeRoot() {
  let html = "";
  let elements = [];
  const has = (el, name, value) => name in el.attrs && (value === undefined || el.attrs[name] === value);
  const root = {
    querySelectorAll(sel) {
      const wanted = [...sel.matchAll(/\[(data-[a-z-]+)(?:="([^"]*)")?\]/g)];
      return elements.filter((el) => wanted.some(([, name, value]) => has(el, name, value)));
    },
  };
  Object.defineProperty(root, "innerHTML", {
    get: () => html,
    set: (v) => {
      html = v;
      elements = [...v.matchAll(/<(button|details|input|div)\b([^>]*)>/g)].map(([, tag, raw]) => {
        const attrs = {};
        for (const [, k, val] of raw.replace(/\saria-label="[^"]*"/g, "").matchAll(/([a-z][a-z-]*)(?:="([^"]*)")?/g)) attrs[k] = val === undefined ? "" : val;
        const dataset = {};
        for (const [k, val] of Object.entries(attrs)) if (k.startsWith("data-")) dataset[k.slice(5).replace(/-(.)/g, (_, c) => c.toUpperCase())] = val;
        return {
          tag,
          attrs,
          dataset,
          disabled: "disabled" in attrs,
          value: attrs.value || "",
          handlers: {},
          addEventListener(type, handler) {
            this.handlers[type] = handler;
          },
          click() {
            if (!this.disabled && this.handlers.click) this.handlers.click();
          },
          // フォームの中の検索は、同じ画面全体を対象にする（テストではフォームは1つだけ開く）
          querySelectorAll: (s) => root.querySelectorAll(s),
        };
      });
    },
  });
  return root;
}

function setup(now = D(15, 7, 30)) {
  const env = loadEnv();
  const s = sampleState(env);
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  vm.runInContext(
    `function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c]));}
     const __t = { toasts: [], home: 0, cards: 0, modals: [], screens: [], ids: {} };
     const setTimeout = () => 1;
     const clearTimeout = () => {};
     const UI = { state: null, lineIcon(){ return ""; }, showModal(h){ __t.modals.push(h); }, hideModal(){}, switchScreen(n){ __t.screens.push(n); }, renderHome(){ __t.home++; }, renderScreen(){} };
     const ConditionUI = { _refreshHomeCard(){ __t.cards++; } };
     const ProteinHomeUI = { showToast(m, u){ __t.toasts.push({ m, u }); }, _hideToast(){} };
     const document = { querySelector(){ return null; }, querySelectorAll(){ return []; }, getElementById(id){ return __t.ids[id] || null; } };`,
    env.ctx
  );
  vm.runInContext(read("js/ui-bowel.js"), env.ctx, { filename: "ui-bowel.js" });
  const ui = env.get("BowelUI");
  const t = env.get("__t");
  let clock = now;
  ui._now = () => new Date(clock.getTime());
  env.get("UI").state = s;
  const records = makeRoot();
  const marks = makeRoot();
  t.ids["bowel-root"] = records;
  t.ids["supplement-mark-root"] = marks;
  const home = () => {
    const root = makeRoot();
    root.innerHTML = ui.homeBlockHtml(s);
    ui.bindHome(root, s);
    return root;
  };
  const press = (root, sel) => {
    const el = root.querySelectorAll(sel)[0];
    assert.ok(el, `${sel} がある`);
    el.click();
    return el;
  };
  const stored = () => JSON.parse(env.ls.getItem(env.STORAGE_KEY));
  return { env, s, ui, t, records, marks, home, press, stored, setNow: (d) => (clock = d) };
}

test("HOME: 未入力の表示。押した時点の日付・時刻で記録し、知らせから取り消せる", () => {
  const x = setup();
  let h = x.home();
  assert.match(h.innerHTML, /お通じ<\/span><span class="bowel-state">未入力/);
  assert.match(h.innerHTML, /記録はまだありません/);
  assert.match(h.innerHTML, /今日はなし/);
  x.press(h, '[data-bowel-kind="hard"]');
  assert.deepEqual(x.stored().bowelEntries.map((e) => [e.date, e.time, e.kind, e.residual]), [["2026-10-15", "07:30", "hard", null]]);
  h = x.home();
  assert.match(h.innerHTML, /あり 1回/);
  assert.match(h.innerHTML, /7:30 硬便/);
  assert.doesNotMatch(h.innerHTML, /今日はなし/, "記録がある日は、なしの操作を出さない");
  x.t.toasts.at(-1).u();
  assert.equal(x.stored().bowelEntries.length, 0);
});

test("HOME: 直後の連打では増えない。時間をあければ同じ日に何度でも記録できる", () => {
  const x = setup();
  const h = x.home();
  x.press(h, '[data-bowel-kind="normal"]');
  x.press(h, '[data-bowel-kind="normal"]'); // 描き直し前の古いボタンをもう一度
  x.press(x.home(), '[data-bowel-kind="diarrhea"]'); // 描き直したボタンは無効
  assert.equal(x.stored().bowelEntries.length, 1);
  x.setNow(D(15, 7, 31));
  x.press(x.home(), '[data-bowel-kind="normal"]');
  assert.equal(x.stored().bowelEntries.length, 2);
});

test("HOME: 「今日はなし」→「取り消す」。付けた直後の二度押しでは消えない。記録すれば実績が優先", () => {
  const x = setup();
  const h = x.home();
  x.press(h, '[data-bowel-act="declare"]');
  let after = x.home();
  assert.match(after.innerHTML, /bowel-state">なし/);
  assert.match(after.innerHTML, /data-bowel-act="withdraw"[^>]*disabled/);
  x.press(after, '[data-bowel-act="withdraw"]');
  assert.equal(x.stored().dayMarks.length, 1, "直後は取り消されない");
  x.setNow(D(15, 7, 32));
  x.press(x.home(), '[data-bowel-kind="normal"]');
  assert.match(x.home().innerHTML, /あり 1回/);
  assert.equal(x.stored().dayMarks.length, 1, "宣言は残る");
  x.t.toasts.at(-1).u();
  assert.match(x.home().innerHTML, /bowel-state">なし/);
  x.setNow(D(15, 7, 34));
  x.press(x.home(), '[data-bowel-act="withdraw"]');
  assert.equal(x.stored().dayMarks.length, 0);
});

test("HOME: 日付が変わったあとの古い画面からは、何も保存しない", () => {
  const x = setup(D(15, 23, 59));
  const h = x.home();
  x.setNow(D(16, 0, 1));
  x.press(h, '[data-bowel-kind="normal"]');
  x.press(h, '[data-bowel-act="declare"]');
  assert.equal(x.stored().bowelEntries.length + x.stored().dayMarks.length, 0);
  assert.equal(x.s.bowelEntries.length + x.s.dayMarks.length, 0);
  assert.match(x.t.toasts.at(-1).m, /日付が変わりました/);
});

test("HOME: 保存に失敗したら何も増えず、知らせる。読み取り専用ではボタンを止める", () => {
  const x = setup();
  x.env.ls.failSetKeys.add(x.env.STORAGE_KEY);
  x.press(x.home(), '[data-bowel-kind="normal"]');
  assert.equal(x.s.bowelEntries.length, 0);
  assert.match(x.t.toasts.at(-1).m, /保存できませんでした/);
  assert.equal(x.t.toasts.at(-1).u, undefined);
  x.env.ls.failSetKeys.clear();
  x.env.Storage.readOnly = true;
  const h = x.home();
  assert.equal(h.querySelectorAll("[data-bowel-kind]").every((b) => b.disabled), true);
});

test("記録タブ: 詳しく入力して追加し、直し、確認してから削除する", () => {
  const x = setup();
  x.ui.renderRecords(x.s);
  x.press(x.records, '[data-bowel-fkind="diarrhea"]');
  x.press(x.records, '[data-bowel-fres="yes"]');
  const memo = x.records.querySelectorAll('[data-bowel-field="memo"]')[0];
  memo.value = "<b>朝</b>";
  memo.handlers.input();
  x.press(x.records, '[data-bowel-save="add"]');
  assert.deepEqual(x.stored().bowelEntries.map((e) => [e.kind, e.residual, e.memo, e.time]), [["diarrhea", true, "<b>朝</b>", "07:30"]]);
  assert.match(x.records.innerHTML, /&lt;b&gt;朝&lt;\/b&gt;/);
  assert.doesNotMatch(x.records.innerHTML, /<b>朝/);
  x.press(x.records, '[data-bowel-edit="1"]');
  x.ui._edit.kind = "normal";
  x.press(x.records, '[data-bowel-save="edit"]');
  assert.equal(x.stored().bowelEntries[0].kind, "normal");

  x.t.ids["bowel-del-cancel"] = { addEventListener() {} };
  let ok;
  x.t.ids["bowel-del-ok"] = { addEventListener: (_e, fn) => (ok = fn) };
  x.press(x.records, '[data-bowel-del="1"]');
  assert.equal(x.stored().bowelEntries.length, 1, "確認するまで消えない");
  ok();
  assert.equal(x.stored().bowelEntries.length, 0);
});

test("記録タブ: 古い状態からの操作（開いたあとで変わった記録）は、上書きも削除もしない", () => {
  const x = setup();
  const B = x.env.get("BowelLogic");
  const R = x.env.get("RecordLogic");
  const e = B.add(x.s, { date: "2026-10-15", time: "07:00", kind: "normal" }, D(15, 7)).entry;
  x.ui.renderRecords(x.s);
  x.press(x.records, '[data-bowel-edit="1"]');
  let ok;
  x.t.ids["bowel-del-cancel"] = { addEventListener() {} };
  x.t.ids["bowel-del-ok"] = { addEventListener: (_e, fn) => (ok = fn) };
  x.ui._confirmDelete(x.s, { id: "1", created: e.createdAt });
  B.edit(x.s, R.sourceOf(e), { memo: "別の操作" }, D(15, 7, 5));
  x.press(x.records, '[data-bowel-save="edit"]');
  assert.equal(x.stored().bowelEntries[0].memo, "別の操作");
  ok();
  assert.equal(x.stored().bowelEntries.length, 1);
  x.ui.renderRecords(x.s);
  assert.equal(x.ui._edit, null);
});

test("記録タブ: 「なし」の履歴は有効なものだけ出し、過去の日も取り消せる", () => {
  const x = setup();
  const M = x.env.get("DayMarkLogic");
  M.declare(x.s, "noBowel", D(13, 9));
  M.declare(x.s, "noProteinSupplement", D(13, 9));
  M.declare(x.s, "noProteinSupplement", D(14, 9));
  x.env.Storage.upsertProteinEntry(x.s, { ...clone(x.s.proteinEntries[0]), id: 90, date: "2026-10-14", sourceType: "whey" });
  x.ui.renderRecords(x.s);
  assert.match(x.records.innerHTML, /排便なし/);
  assert.match(x.marks.innerHTML, /「補給なし」の記録（1件）/);
  let ok;
  x.t.ids["mark-del-cancel"] = { addEventListener() {} };
  x.t.ids["mark-del-ok"] = { addEventListener: (_e, fn) => (ok = fn) };
  x.press(x.records, "[data-mark-del]");
  assert.equal(x.stored().dayMarks.length, 3, "確認するまで消えない");
  assert.match(x.t.modals.at(-1), /あとから付け直せません/);
  ok();
  x.press(x.marks, "[data-mark-del]");
  ok();
  assert.deepEqual(x.stored().dayMarks.map((m) => [m.date, m.type]), [["2026-10-14", "noProteinSupplement"]]);
  assert.equal(x.marks.innerHTML, "");
});

test("不正な文字列は、HOME・履歴・修正欄・削除の確認のどこでも、そのまま出ない", () => {
  const x = setup();
  const attack = `"'><img src=x onerror=alert(1)>`;
  x.s.bowelEntries = [{ id: 1, date: "2026-10-15", time: attack, kind: attack, residual: null, memo: attack, createdAt: attack, updatedAt: attack }];
  x.t.ids["bowel-del-cancel"] = { addEventListener() {} };
  x.t.ids["bowel-del-ok"] = { addEventListener() {} };
  x.ui._open.history = true;
  x.ui.renderRecords(x.s);
  const list = x.records.innerHTML;
  x.ui._startEdit(x.s, { id: "1", created: attack });
  const edit = x.records.innerHTML;
  x.ui._confirmDelete(x.s, { id: "1", created: attack });
  for (const [name, html] of [["HOME", x.ui.homeBlockHtml(x.s)], ["履歴", list], ["修正欄", edit], ["確認", x.t.modals.at(-1)]]) {
    assert.match(html, /&lt;img/, `${name} に表示されている`);
    assert.doesNotMatch(html, /<img src=x/, name);
    assert.doesNotMatch(html, /="[^"<>]*"'>/, name);
  }
});

test("別のタブで書き換えられて読み取り専用になったら、HOME と記録タブのボタンは止まり、何も変わらない", () => {
  const x = setup();
  x.env.get("BowelLogic").add(x.s, { date: "2026-10-14", time: "07:00", kind: "normal" }, D(14, 7));
  const before = x.env.ls.getItem(x.env.STORAGE_KEY);
  const old = x.home();
  x.env.Storage.readOnly = true;
  x.env.Storage.readOnlyReason = "staleTab";
  x.press(old, '[data-bowel-kind="normal"]'); // 切り替わる前に描いた画面から
  x.press(old, '[data-bowel-act="declare"]');
  x.ui.renderRecords(x.s);
  for (const sel of ["[data-bowel-edit]", "[data-bowel-del]"]) assert.equal(x.records.querySelectorAll(sel)[0].disabled, true, sel);
  assert.equal(x.env.ls.getItem(x.env.STORAGE_KEY), before);
  assert.equal(x.s.bowelEntries.length + x.s.dayMarks.length, 1);
});

// ---------- 補給なし（HOME の Protein カード） ----------

function protein(now) {
  const env = loadEnv();
  const s = sampleState(env);
  s.proteinEntries = [];
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  let today = "2026-10-15";
  env.ctx.todayISODate = () => today;
  env.ctx.fmt = (v) => String(v);
  env.ctx.escapeHtml = (v) => String(v);
  env.ctx.IMAGE_ASSETS = {};
  env.ctx.UI = { lineIcon: () => "", renderHome: () => {} };
  env.ctx.setTimeout = () => 1;
  env.ctx.clearTimeout = () => {};
  env.ctx.document = { getElementById: () => null, querySelectorAll: () => [] };
  vm.runInContext(read("js/ui-protein-home.js"), env.ctx, { filename: "ui-protein-home.js" });
  const ui = env.get("ProteinHomeUI");
  const toasts = [];
  ui.showToast = (m) => toasts.push(m);
  let clock = 1000000;
  ui._now = () => clock;
  ui._nowDate = () => new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)), 12);
  const press = (action, date = today) => ui._handleAction(s, { dataset: { proteinAction: action, date } });
  return { env, s, ui, toasts, press, tick: () => (clock += 5000), setToday: (d) => (today = d) };
}

test("補給なし: 未記録 → 未摂取 → 取り消すで未記録。食事の記録は補給に数えず、補給を記録すると文字リンクは出ない", () => {
  const x = protein();
  let html = x.ui.cardInnerHtml(x.s);
  assert.match(html, /今日は補給なし/);
  assert.match(html, /未記録/);
  x.press("declare-none");
  html = x.ui.cardInnerHtml(x.s);
  assert.match(html, /未摂取/);
  assert.doesNotMatch(html, /未記録/);
  assert.match(html, />取り消す</);
  x.press("withdraw-none");
  assert.equal(x.s.dayMarks.length, 1, "付けた直後の二度押しでは消えない");
  x.s.proteinEntries.push({ id: 1, date: "2026-10-15", sourceType: "meal", proteinTotal: 20 });
  assert.match(x.ui.cardInnerHtml(x.s), /未摂取/, "食事は補給に数えない");
  x.s.proteinEntries.push({ id: 2, date: "2026-10-15", sourceType: "whey", proteinTotal: 20 });
  html = x.ui.cardInnerHtml(x.s);
  assert.doesNotMatch(html, /未摂取|補給なし|data-protein-action="(declare|withdraw)-none"/);
  x.s.proteinEntries.length = 0;
  x.tick();
  x.press("withdraw-none");
  assert.equal(x.s.dayMarks.length, 0);
  assert.match(x.ui.cardInnerHtml(x.s), /今日は補給なし/);
});

test("補給なし: 日付が変わった古い画面からと、保存失敗では、何も付かない", () => {
  const x = protein();
  x.setToday("2026-10-16");
  x.press("declare-none", "2026-10-15");
  assert.equal(x.s.dayMarks.length, 0);
  assert.match(x.toasts.at(-1), /日付が変わりました/);
  x.env.ls.failSetKeys.add(x.env.STORAGE_KEY);
  x.press("declare-none");
  assert.equal(x.s.dayMarks.length, 0);
  assert.match(x.toasts.at(-1), /保存できませんでした/);
});

test("画面の置き場所: HOME は体調カード内（新しいカードもタブも増やさない）、記録タブは毎日の記録だけ", () => {
  const html = read("index.html");
  assert.equal(html.split("data-nav-target=").length - 1, 5);
  assert.match(html, /<div id="supplement-mark-root"><\/div>.*<div id="bowel-root"><\/div>/);
  assert.match(read("js/ui-condition.js"), /_conditionPartHtml\(state\) \+ \(typeof BowelUI !== "undefined" \? BowelUI\.homeBlockHtml\(state\) : ""\)/);
  assert.doesNotMatch(read("js/ui.js"), /class="card bowel/);
  assert.match(read("js/ui-highlight.js"), /"supplement-mark-root".*"bowel-root"/);
  const css = read("css/style.css");
  for (const rule of ["bowel-kind", "home-text-link", "bowel-choice"]) assert.match(css.match(new RegExp(`\\n\\.${rule} \\{[^}]+\\}`))[0], /min-height: 44px/, rule);
});
