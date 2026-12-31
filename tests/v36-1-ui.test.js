// v36.1: プラセンタの画面と、Protein カードの2ボタン化。DOM は最小の代役。すべてダミー。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadEnv, sampleState, clone } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");
const D = (day, h = 12, m = 0) => new Date(2026, 11, day, h, m, 0);
const TODAY = "2026-12-21";

// 描いた HTML から、id と data-* を持つ代役の要素を作る
function makeRoot() {
  let html = "";
  let elements = [];
  const root = {
    hidden: false,
    querySelectorAll(sel) {
      const wanted = [...sel.matchAll(/\[(data-[a-z-]+)(?:="([^"]*)")?\]/g)];
      return elements.filter((el) => wanted.some(([, n, v]) => n in el.attrs && (v === undefined || el.attrs[n] === v)));
    },
    byId: (id) => elements.find((el) => el.attrs.id === id) || null,
  };
  Object.defineProperty(root, "innerHTML", {
    get: () => html,
    set: (v) => {
      html = v;
      elements = [...v.matchAll(/<(button|details|input|select|textarea|p)\b([^>]*)>/g)].map((m) => {
        const [whole, tag, raw] = m;
        const attrs = {};
        for (const [, k, val] of raw.replace(/\saria-label="[^"]*"/g, "").matchAll(/([a-z][a-z-]*)(?:="([^"]*)")?/g)) attrs[k] = val === undefined ? "" : val;
        const dataset = {};
        for (const [k, val] of Object.entries(attrs)) if (k.startsWith("data-")) dataset[k.slice(5).replace(/-(.)/g, (_, c) => c.toUpperCase())] = val;
        let value = attrs.value || "";
        if (tag === "select") {
          const body = v.slice(m.index + whole.length, v.indexOf("</select>", m.index));
          value = (body.match(/<option value="([^"]*)" selected/) || [, ""])[1];
        }
        if (tag === "textarea") {
          const from = m.index + whole.length;
          value = v.slice(from, v.indexOf("</textarea>", from)).replace(/^\n/, "");
        }
        return {
          attrs,
          dataset,
          value,
          textContent: "",
          hidden: "hidden" in attrs,
          disabled: "disabled" in attrs,
          handlers: {},
          addEventListener(type, fn) {
            this.handlers[type] = fn;
          },
          click() {
            if (!this.disabled && this.handlers.click) this.handlers.click();
          },
          set(next) {
            this.value = next;
            for (const t of ["input", "change"]) if (this.handlers[t]) this.handlers[t]();
          },
        };
      });
    },
  });
  return root;
}

function setup({ entries = [], now = D(21, 9) } = {}) {
  const env = loadEnv();
  const s = sampleState(env);
  s.placentaEntries = entries.map((e, i) => ({ id: i + 1, time: null, productName: "ラエンネック", memo: "", source: "app", externalKey: null, createdAt: `2026-12-0${i + 1}T00:00:00.000Z`, updatedAt: `2026-12-0${i + 1}T00:00:00.000Z`, ...e }));
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  const card = makeRoot();
  const modal = makeRoot();
  const records = makeRoot();
  vm.runInContext(
    `function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c]));}
     function fmt(v,d){ return v == null || Number.isNaN(v) ? "—" : v.toFixed(d); }
     function todayISODate(){ return "${TODAY}"; }
     const setTimeout = () => 1;
     const clearTimeout = () => {};
     const __t = { home: 0, open: false, screens: [], card: null, modal: null, records: null };
     const UI = { lineIcon(){ return ""; }, showModal(h){ __t.open = true; __t.modal.innerHTML = h; }, hideModal(){ __t.open = false; __t.modal.innerHTML = ""; }, switchScreen(n){ __t.screens.push(n); }, renderHome(){ __t.home++; __t.render(); } };
     const document = {
       querySelector(sel){ if (sel === ".placenta-card") return __t.card; if (sel === '[data-screen="records"]') return { hidden: !__t.onRecords }; return null; },
       querySelectorAll(){ return []; },
       getElementById(id){ return id === "placenta-root" ? __t.records : __t.modal.byId(id); },
     };`,
    env.ctx
  );
  for (const f of ["done-logic.js", "ui-done.js", "ui-placenta.js"]) vm.runInContext(read("js/" + f), env.ctx, { filename: f });
  const ui = env.get("PlacentaUI");
  const t = env.get("__t");
  Object.assign(t, { card, modal, records });
  const clock = { t: now.getTime() };
  ui._now = () => new Date(clock.t);
  ui._nowMs = () => clock.t;
  env.get("DoneLogic")._now = () => clock.t;
  t.render = () => {
    card.innerHTML = ui.cardInnerHtml(s);
    ui.bindCard(s);
  };
  t.render();
  const press = (root, sel) => root.querySelectorAll(sel)[0].click();
  const x = {
    env,
    s,
    ui,
    t,
    card,
    modal,
    records,
    clock,
    open: () => press(card, '[data-placenta="record"]'),
    ok: () => modal.byId("placenta-ok").click(),
    choose: (n) => modal.byId("placenta-ampoules").set(String(n)),
    undo: () => press(card, "[data-done-undo]"),
    wait: (ms = 2000) => {
      clock.t += ms;
      t.render();
    },
    stored: () => JSON.parse(env.ls.map.get(env.STORAGE_KEY)),
    html: () => card.innerHTML.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "),
    renderRecords() {
      t.onRecords = true;
      ui.renderRecords(s);
    },
  };
  return x;
}

const others = (state) => {
  const c = clone(state);
  delete c.placentaEntries;
  return c;
};

test("履歴が無いとき: 量は未選択で、本人が選ぶまで記録できない", () => {
  const x = setup();
  assert.match(x.html(), /まだ記録がありません/);
  x.open();
  assert.equal(x.modal.byId("placenta-ampoules").value, "");
  assert.equal(x.modal.byId("placenta-ok").disabled, true);
  assert.equal(x.modal.byId("placenta-name").value, "ラエンネック");
  assert.equal(x.modal.byId("placenta-date").value, TODAY);
  x.ok();
  assert.equal(x.s.placentaEntries.length, 0);
  x.choose(2);
  assert.equal(x.modal.byId("placenta-ok").disabled, false);
  x.ok();
  assert.equal(x.s.placentaEntries.length, 1);
  assert.equal(x.s.placentaEntries[0].ampoules, 2);
});

test("前回があるとき: 前回の日付・製剤名・A数と今月の回数・合計を出し、確認画面は前回の量を初期値にする（変更できる）", () => {
  const x = setup({ entries: [{ date: "2026-11-30", ampoules: 1 }, { date: "2026-12-01", ampoules: 2 }, { date: "2026-12-14", ampoules: 3 }] });
  assert.match(x.html(), /前回 12\/14 7日前・ラエンネック 3A/);
  assert.match(x.html(), /今月：記録2件・5A/);
  x.open();
  assert.equal(x.modal.byId("placenta-ampoules").value, "3");
  x.choose(4);
  x.ok();
  assert.equal(x.s.placentaEntries.at(-1).ampoules, 4);
  assert.match(x.html(), /今月：記録3件・9A/);
});

test("2タップで記録し、Recorded と Undo を出す。注射・在庫・Protein などほかの記録は変わらない", () => {
  const x = setup({ entries: [{ date: "2026-12-14", ampoules: 2 }] });
  const before = others(x.s);
  x.open(); // 1タップ目
  assert.equal(x.s.placentaEntries.length, 1, "確認画面を開いただけでは保存しない");
  x.ok(); // 2タップ目
  assert.equal(x.s.placentaEntries.length, 2);
  assert.equal(x.stored().placentaEntries.length, 2);
  assert.match(x.html(), /Recorded/);
  assert.equal(x.card.querySelectorAll('[data-placenta="record"]').length, 0, "記録直後は記録ボタンを出さない");
  assert.deepEqual(others(x.s), before);
  assert.equal(x.s.schemaVersion, 11);
});

test("連打: 「記録する」を続けて押しても1件。記録直後のボタンは短時間押せない", () => {
  const x = setup({ entries: [{ date: "2026-12-14", ampoules: 2 }] });
  x.open();
  const ok = x.modal.byId("placenta-ok");
  ok.click();
  ok.click();
  assert.equal(x.s.placentaEntries.length, 2);
  x.undo(); // ロック中は効かない
  assert.equal(x.s.placentaEntries.length, 2);
});

test("取り消す: 直前の1件だけを戻して保存する。ほかで変わった後は戻さない", () => {
  const x = setup({ entries: [{ date: "2026-12-14", ampoules: 2 }] });
  const before = clone(x.s.placentaEntries);
  x.open();
  x.ok();
  x.wait();
  x.undo();
  assert.deepEqual(x.s.placentaEntries, before);
  assert.deepEqual(x.stored().placentaEntries, before);

  x.wait();
  x.open();
  x.ok();
  x.s.placentaEntries[0].memo = "あとで直した";
  x.wait();
  assert.equal(x.card.querySelectorAll("[data-done-undo]").length, 0, "変わった後は Undo を出さない");
  assert.equal(x.s.placentaEntries.length, 2);
});

test("保存に失敗したら、記録は増えず、Recorded も Undo も出さず、エラーを示す", () => {
  const x = setup({ entries: [{ date: "2026-12-14", ampoules: 2 }] });
  x.open();
  x.env.ls.failAllSet = true;
  x.ok();
  assert.equal(x.s.placentaEntries.length, 1);
  assert.equal(x.stored().placentaEntries.length, 1);
  assert.equal(x.modal.byId("placenta-error").hidden, false);
  assert.equal(x.env.get("DoneLogic").peek("placenta"), null);
  x.env.ls.failAllSet = false;
  x.ok(); // 同じ画面からやり直せる
  assert.equal(x.s.placentaEntries.length, 2);
});

test("同じ内容は確認してから。内容を変えたら確認し直す", () => {
  const x = setup({ entries: [{ date: TODAY, ampoules: 2 }] });
  assert.match(x.html(), /もう1回記録する/);
  x.open();
  x.ok();
  assert.equal(x.s.placentaEntries.length, 1);
  assert.match(x.modal.byId("placenta-error").textContent, /もう一度押すと記録します/);
  x.choose(2); // 入力し直すと確認は取り消し
  x.ok();
  assert.equal(x.s.placentaEntries.length, 1);
  x.ok();
  assert.equal(x.s.placentaEntries.length, 2);
});

test("保存すると自動バックアップへの通知が出る（記録・取り消しとも）。書き出しにも含まれる", () => {
  const x = setup({ entries: [{ date: "2026-12-14", ampoules: 2 }] });
  let saved = 0;
  x.env.Storage.onSaved = () => saved++;
  x.open();
  x.ok();
  assert.equal(saved, 1);
  assert.match(x.env.Backup.serialize(x.s, D(21)), /"2026-12-21"/);
  x.wait();
  x.undo();
  assert.equal(saved, 2);
});

test("読み取り専用のときは、記録画面を開かず、保存もしない", () => {
  const x = setup({ entries: [{ date: "2026-12-14", ampoules: 2 }] });
  x.env.Storage.readOnly = true;
  x.t.render();
  assert.equal(x.card.querySelectorAll('[data-placenta="record"]')[0].disabled, true);
  x.ui._openSheet(x.s, null);
  assert.equal(x.t.open, false);
});

test("製剤名とメモはエスケープする", () => {
  const x = setup({ entries: [{ date: "2026-12-14", ampoules: 2, productName: '<img src=x onerror="a">', memo: "<b>m</b>" }] });
  x.renderRecords();
  for (const html of [x.card.innerHTML, x.records.innerHTML]) assert.doesNotMatch(html, /<img src=x|<b>m<\/b>/);
});

test("記録タブ: 月ごとの回数と合計。修正は同じ記録を直し、取消は確認のあとその1件だけ消す", () => {
  const x = setup({ entries: [{ date: "2026-11-30", ampoules: 1 }, { date: "2026-12-14", ampoules: 2 }] });
  x.renderRecords();
  assert.match(x.records.innerHTML, /2026年12月（1回・計2A）/);
  assert.match(x.records.innerHTML, /2026年11月（1回・計1A）/);

  x.records.querySelectorAll('[data-placenta-edit="2"]')[0].click();
  x.choose(3);
  x.ok();
  assert.equal(x.s.placentaEntries.find((e) => e.id === 2).ampoules, 3);
  assert.equal(x.s.placentaEntries.length, 2);

  x.records.querySelectorAll('[data-placenta-del="2"]')[0].click();
  assert.equal(x.s.placentaEntries.length, 2, "確認するまで消さない");
  x.modal.byId("placenta-del-ok").click();
  assert.deepEqual(x.stored().placentaEntries.map((e) => e.id), [1]);
});

test("記録タブ: 画面を開いた後で変わった記録は、直さない・消さない", () => {
  const x = setup({ entries: [{ date: "2026-12-14", ampoules: 2 }] });
  x.renderRecords();
  x.records.querySelectorAll('[data-placenta-edit="1"]')[0].click();
  x.s.placentaEntries[0].updatedAt = "2026-12-21T00:00:00.000Z";
  x.choose(5);
  x.ok();
  assert.equal(x.s.placentaEntries[0].ampoules, 2);
});

test("プラセンタの画面は注射・在庫を読み書きせず、直接保存もしない", () => {
  const code = read("js/ui-placenta.js").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(code, /injection|stock|InjectionLogic|StockLogic|localStorage|STORAGE_KEY|\.setItem\(/i);
  const html = read("index.html");
  assert.equal([...html.matchAll(/js\/ui-placenta\.js\?t=5/g)].length, 1);
  assert.match(html, /<div id="placenta-root"><\/div>/);
  assert.match(read("js/ui-highlight.js"), /"placenta-root"/);
});

// ---------- Protein ----------

function protein() {
  const env = loadEnv();
  const s = sampleState(env);
  s.proteinEntries = [];
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  vm.runInContext(
    `function escapeHtml(v){return String(v).replace(/[&<>"']/g,"_");}
     function fmt(v,d){ return v == null || Number.isNaN(v) ? "—" : v.toFixed(d); }
     function todayISODate(){ return "${TODAY}"; }
     function nowTimeString(){ return "09:00"; }
     const setTimeout = () => 1;
     const clearTimeout = () => {};
     const __t = { toasts: [], home: 0 };
     const UI = { lineIcon(){ return ""; }, showModal(){}, hideModal(){}, renderHome(){ __t.home++; } };
     const document = { querySelectorAll(){ return []; }, getElementById(){ return null; } };`,
    env.ctx
  );
  vm.runInContext(read("js/ui-protein-home.js"), env.ctx, { filename: "ui-protein-home.js" });
  const ui = env.get("ProteinHomeUI");
  const t = env.get("__t");
  ui.showToast = (m) => t.toasts.push(m);
  const press = (action, extra = {}) => ui._handleAction(s, { dataset: { proteinAction: action, date: TODAY, ...extra } });
  return { env, s, ui, t, press };
}

test("Protein: オイコスが停止中なら2つ目のボタンを出さず、ほかの食品も置かない。今日の記録があれば1行で出す", () => {
  const x = protein();
  x.s.registeredFoods.find((f) => f.id === "food-oikos").status = "archived";
  let html = x.ui.cardInnerHtml(x.s);
  assert.doesNotMatch(html, /data-food-id=|オイコス/);
  assert.equal([...html.matchAll(/class="chip-btn protein-main"/g)].length, 1);
  x.s.proteinEntries.push({ id: 1, date: TODAY, sourceType: "food", sourceId: "food-oikos", proteinTotal: 10 });
  html = x.ui.cardInnerHtml(x.s);
  assert.match(html, /オイコス ✓ 1回/);
});

test("Protein: ワンタップの保存に失敗したら、記録も確認表示も残さない", () => {
  const x = protein();
  x.env.ls.failAllSet = true;
  x.press("food-quick", { foodId: "food-oikos" });
  assert.equal(x.s.proteinEntries.length, 0);
  assert.match(x.t.toasts.join(), /保存できませんでした/);
  assert.doesNotMatch(x.t.toasts.join(), /記録しました/);
  x.env.ls.failAllSet = false;
  x.press("food-quick", { foodId: "food-oikos" });
  assert.equal(x.s.proteinEntries.length, 1, "失敗はロックを残さない");
});

test("Protein: 画面に出していた日と押した日が違うときは記録しない", () => {
  const x = protein();
  x.press("food-quick", { foodId: "food-oikos", date: "2026-12-20" });
  assert.equal(x.s.proteinEntries.length, 0);
  assert.match(x.t.toasts.join(), /日付が変わりました/);
});

test("Protein: 「詳細」に、有効な登録食品がすべて1タップで並ぶ", () => {
  const x = protein();
  x.s.registeredFoods.push({ id: "food-2", name: "テスト食品", unit: "個", proteinPerUnit: 5, status: "active" });
  const detail = x.ui._todayListHtml([], x.s);
  const active = x.env.get("ProteinLogic").activeFoods(x.s);
  assert.ok(active.length >= 2);
  for (const f of active) assert.ok(detail.includes(`data-food-id="${f.id}"`), f.id);
});

// ---------- Protein の「詳細」: 保存失敗・削除の確認・取り消し ----------

// 「詳細」と追加・修正の画面を、実際の HTML から作った代役で操作する
function detail({ entries = [] } = {}) {
  const x = protein();
  x.s.proteinEntries.push(...entries);
  x.env.ls.map.set(x.env.STORAGE_KEY, JSON.stringify(x.s));
  const modal = makeRoot();
  x.env.ctx.__modal = modal;
  vm.runInContext(
    `UI.showModal = (h) => { __modal.innerHTML = h; }; UI.hideModal = () => { __modal.innerHTML = ""; };
     document.getElementById = (id) => (id === "modal-root" ? __modal : __modal.byId(id));`,
    x.env.ctx
  );
  const clock = { t: 1000 };
  x.ui._now = () => clock.t;
  x.saved = 0;
  x.env.Storage.onSaved = () => x.saved++;
  x.modal = modal;
  x.wait = (ms = 2000) => (clock.t += ms);
  x.el = (id) => modal.byId(id);
  x.press = (sel) => modal.querySelectorAll(sel)[0].click();
  x.stored = () => JSON.parse(x.env.ls.map.get(x.env.STORAGE_KEY)).proteinEntries;
  x.detail = () => {
    x.ui._openTodayListModal(x.s);
    x.wait();
  };
  return x;
}

const base = { date: TODAY, time: "08:00", memo: null, createdAt: "2026-12-20T23:00:00.000Z", updatedAt: "2026-12-20T23:00:00.000Z" };
const oikos = () => ({ ...base, id: 1, sourceType: "food", sourceId: "food-oikos", sourceName: "オイコス", quantity: 1, unitProtein: 10, servingScoops: null, proteinTotal: 10 });
const whey = () => ({ ...base, id: 2, sourceType: "whey", sourceId: "whey-default", sourceName: "ホエイプロテイン", quantity: 3, unitProtein: 20.8, servingScoops: 3, proteinTotal: 20.8 });
const meal = () => ({ ...base, id: 3, sourceType: "meal", sourceId: null, sourceName: "サラダチキン", quantity: null, unitProtein: null, servingScoops: null, proteinTotal: 24, memo: "半分" });

const adds = [
  ["whey", "whey-confirm-btn", "whey-modal-error", { "whey-scoops-input": "2", "whey-product-select": "whey-default" }],
  ["food-custom", "food-confirm-btn", "food-modal-error", { "food-qty-input": "2", "food-select": "food-oikos" }],
  ["add-meal", "meal-confirm-btn", "meal-modal-error", { "meal-name-input": "ダミー食事", "meal-protein-input": "12", "meal-memo-input": "" }],
];
for (const [action, ok, errorId, values] of adds) {
  test(`手入力の追加（${action}）: 保存に失敗したら何も残さず、失敗を示し、送信予約もしない`, () => {
    const x = detail({ entries: [oikos()] });
    x.detail();
    x.press(`[data-protein-detail="${action}"]`);
    for (const [id, v] of Object.entries(values)) if (x.el(id)) x.el(id).value = v;
    const before = clone(x.s.proteinEntries);
    x.env.ls.failAllSet = true;
    x.el(ok).click();
    assert.deepEqual(x.s.proteinEntries, before);
    assert.deepEqual(x.stored(), before);
    assert.equal(x.saved, 0);
    assert.equal(x.el(errorId).hidden, false);
    assert.match(x.el(errorId).textContent, /保存できませんでした/);
    x.env.ls.failAllSet = false;
    x.el(ok).click(); // 入力を残したまま、やり直せる
    assert.equal(x.s.proteinEntries.length, 2);
    assert.equal(x.stored().length, 2);
    assert.equal(x.saved, 1);
  });
}

const edits = [
  ["whey", whey, { "edit-scoops-input": "4" }],
  ["food", oikos, { "edit-qty-input": "2" }],
  ["meal", meal, { "edit-meal-name": "直した食事", "edit-meal-protein": "30", "edit-meal-memo": "" }],
];
for (const [kind, entry, values] of edits) {
  test(`手入力の修正（${kind}）: 保存に失敗したら修正前に戻し、失敗を示し、送信予約もしない`, () => {
    const x = detail({ entries: [entry()] });
    x.detail();
    x.press("[data-entry-edit]");
    for (const [id, v] of Object.entries(values)) x.el(id).value = v;
    const before = clone(x.s.proteinEntries);
    const same = x.s.proteinEntries[0];
    x.env.ls.failAllSet = true;
    x.el("edit-confirm-btn").click();
    assert.deepEqual(x.s.proteinEntries, before);
    assert.equal(x.s.proteinEntries[0], same, "画面が持つ参照もそのまま");
    assert.equal(x.saved, 0);
    assert.match(x.el("edit-modal-error").textContent, /修正前のまま/);
    x.env.ls.failAllSet = false;
    x.env.Storage.save(x.s); // 別の保存が走っても、失敗した変更は混ざらない
    assert.deepEqual(x.stored(), before);
    x.el("edit-confirm-btn").click();
    assert.notDeepEqual(x.stored(), before);
  });
}

test("削除は確認してから。やめる・二度押しでは消えない", () => {
  const x = detail({ entries: [oikos(), meal()] });
  x.detail();
  x.press('[data-entry-delete="1"]');
  assert.match(x.modal.innerHTML, /この記録を削除しますか/);
  assert.equal(x.s.proteinEntries.length, 2);
  x.wait(200);
  x.el("delete-confirm-btn").click(); // 二度押し
  assert.equal(x.s.proteinEntries.length, 2);
  x.wait();
  x.el("delete-cancel-btn").click();
  assert.equal(x.s.proteinEntries.length, 2);
  assert.match(x.modal.innerHTML, /id="protein-detail"/, "詳細へ戻る");
  x.wait();
  x.press('[data-entry-delete="1"]');
  x.wait();
  x.el("delete-confirm-btn").click();
  assert.deepEqual(x.stored().map((e) => e.id), [3]);
  assert.equal(x.saved, 1);
});

test("削除: 保存に失敗したら記録を残し、失敗を示し、送信予約もしない。読み取り専用でも消さない", () => {
  for (const block of [(x) => (x.env.ls.failAllSet = true), (x) => (x.env.Storage.readOnly = true)]) {
    const x = detail({ entries: [oikos(), meal()] });
    x.detail();
    x.press('[data-entry-delete="1"]');
    x.wait();
    const before = clone(x.s.proteinEntries);
    block(x);
    x.el("delete-confirm-btn").click();
    assert.deepEqual(x.s.proteinEntries, before);
    assert.deepEqual(x.stored(), before);
    assert.equal(x.saved, 0);
    assert.match(x.el("delete-modal-error").textContent, /削除していません/);
  }
});

test("削除: 確認を開いたあとで別の記録に入れ替わっていたら（id の再利用）、消さない", () => {
  const x = detail({ entries: [oikos()] });
  x.detail();
  x.press('[data-entry-delete="1"]');
  x.s.proteinEntries[0] = { ...meal(), id: 1, createdAt: "2026-12-21T00:00:00.000Z" };
  x.wait();
  x.el("delete-confirm-btn").click();
  assert.equal(x.s.proteinEntries.length, 1);
});

test("詳細の中の「取り消す」: 追加直後の二度押しでは効かず、少し後は確認なしで直前の1件だけを戻す", () => {
  const x = detail({ entries: [meal()] });
  x.detail();
  x.press('[data-protein-action="food-quick"]');
  assert.equal(x.s.proteinEntries.length, 2);
  x.wait(200);
  x.ui._undoLast(x.s);
  assert.equal(x.s.proteinEntries.length, 2);
  x.wait();
  x.ui._undoLast(x.s);
  assert.deepEqual(x.stored().map((e) => e.id), [3]);
  assert.match(x.modal.innerHTML, /id="protein-detail"/);
});

test("取り消し: 保存に失敗したら記録を残し、失敗を知らせ、送信予約もしない", () => {
  const x = detail();
  x.ui._handleAction(x.s, { dataset: { proteinAction: "food-quick", foodId: "food-oikos", date: TODAY } });
  x.wait();
  const before = clone(x.s.proteinEntries);
  x.env.ls.failAllSet = true;
  x.ui._undoLast(x.s);
  assert.deepEqual(clone(x.s.proteinEntries), before); // vm 側で作られた記録なので、写してから比べる
  assert.deepEqual(x.stored(), before);
  assert.equal(x.saved, 1, "追加のときの1回だけ");
  assert.match(x.t.toasts.join(), /取り消していません/);
});

test("「取り消す」の知らせは、「詳細」を開いている間だけ手前に出す", () => {
  assert.match(read("css/style.css"), /#modal-root:not\(\[hidden\]\):has\(#protein-detail\) ~ \.protein-toast \{ z-index: 110;/);
  assert.match(read("index.html"), /<div id="modal-root" class="modal-root" hidden><\/div>/);
});

test("v36.2: HOME 下段の主ボタン（月経・プラセンタ・プロテイン・オイコス・体調の「記録する」）は同じ色（案B）で、文字の影は付けない", () => {
  const css = read("css/style.css").replace(/\r\n/g, "\n");
  const color = "linear-gradient(90deg, #7466b3, #a0607e)";
  const rule = css.match(/\[data-screen="home"\] \.home-lower \.cycle-home-btn,\n\[data-screen="home"\] \.home-lower \.protein-card button\.protein-main \{([^}]*)\}/)[1];
  assert.ok(rule.includes(color), rule);
  assert.match(rule, /color: #fff;/);
  assert.match(rule, /border-radius: 999px;/);
  assert.ok(css.includes(`[data-screen="home"] .home-lower .btn-primary { background: ${color}; }`));
  assert.doesNotMatch(css, /\.home-lower[^{}]*protein-main[^{}]*\{[^}]*text-shadow/);
  assert.match(css, /\.btn-primary \{[^}]*#8f82c9, #c98fae/, "HOME 以外の主ボタンの色は変えない");
});

// ---------- v36.1.2: 過去の記録の取り込み画面（ダミー） ----------

const CSV = ["日付,本数(A),周期Day,フェーズ,メモ", "2025-09-05,2,,unknown,", "2025-09-19,3,5,menstrual,", "2026-12-14,2,3,menstrual,", "2026-02-30,2,,unknown,"].join("\r\n");

function openImport(x, text = CSV) {
  x.renderRecords();
  x.records.querySelectorAll("[data-placenta-import]")[0].click();
  x.modal.byId("placenta-csv-text").value = text;
  x.modal.byId("placenta-csv-next").click();
}
const chooseName = (x, v) => x.modal.byId("placenta-import-name").set(v);

test("取り込み画面: 確認するまで保存せず、薬剤名を選ぶまで押せない。二度押ししても1回だけ入り、内訳を出す", () => {
  const x = setup({ entries: [{ date: "2026-12-14", ampoules: 2 }] });
  const before = others(x.s);
  openImport(x);
  assert.equal(x.stored().placentaEntries.length, 1, "確認画面を出しただけでは保存しない");
  const ok = x.modal.byId("placenta-import-ok");
  assert.equal(ok.disabled, true);
  chooseName(x, "__other");
  assert.equal(ok.disabled, true, "その他が空なら押せない");
  chooseName(x, "ラエンネック");
  assert.equal(ok.disabled, false);
  assert.equal(ok.textContent, "2件・5A を取り込む");
  ok.click();
  const result = x.modal.innerHTML.replace(/<[^>]+>/g, " ");
  ok.click();
  assert.equal(x.s.placentaEntries.length, 3);
  assert.match(result, /追加：2件・5A/);
  assert.match(result, /CSV：4件・9A/);
  assert.match(result, /取り込み済み 0件／同じ日で選ばなかった 1件／取り込めない 1件/);
  assert.deepEqual(others(x.s), before);
});

test("取り込み画面: 同じ日の行は、チェックした行だけが追加される", () => {
  const x = setup({ entries: [{ date: "2026-12-14", ampoules: 2 }] });
  openImport(x);
  chooseName(x, "ラエンネック");
  const box = x.modal.byId("placenta-same-0");
  box.checked = true;
  box.handlers.change();
  assert.equal(x.modal.byId("placenta-import-ok").textContent, "3件・7A を取り込む");
  x.modal.byId("placenta-import-ok").click();
  assert.equal(x.s.placentaEntries.length, 4);
});

test("取り込み画面: 表示のあとで同じ日の記録が増えたら、何も追加せず知らせる。形式違いは確認画面に進まない", () => {
  const x = setup();
  openImport(x);
  chooseName(x, "ラエンネック");
  x.s.placentaEntries = [{ id: 1, date: "2025-09-05", time: null, productName: "ラエンネック", ampoules: 2, memo: "", source: "app", externalKey: null, createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z" }];
  x.modal.byId("placenta-import-ok").click();
  assert.equal(x.s.placentaEntries.length, 1);
  assert.match(x.modal.byId("placenta-import-error").textContent, /内容が変わりました/);
  openImport(x, "a,b\n1,2");
  assert.equal(x.modal.byId("placenta-import-ok"), null);
  assert.match(x.modal.byId("placenta-csv-error").textContent, /対応していない形式/);
});

test("取り込み: 保存できない状態では開けない。取り消しの保存に失敗したら記録は残る", () => {
  const x = setup();
  openImport(x);
  chooseName(x, "ラエンネック");
  x.modal.byId("placenta-import-ok").click();
  const count = x.s.placentaEntries.length;
  x.renderRecords();
  x.records.querySelectorAll("[data-placenta-unimport]")[0].click();
  x.env.ls.failAllSet = true;
  x.modal.byId("placenta-unimport-ok").click();
  assert.equal(x.s.placentaEntries.length, count);
  x.env.ls.failAllSet = false;
  x.env.get("Storage").readOnly = true;
  x.renderRecords();
  assert.equal(x.records.querySelectorAll("[data-placenta-import]")[0].disabled, true);
  assert.equal(x.records.querySelectorAll("[data-placenta-unimport]").length, 0);
});

