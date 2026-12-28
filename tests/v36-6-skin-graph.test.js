// v36.6: 肌のグラフ・周期の集計と、詳細・グラフ・入力の下書き。値と日付はすべて架空（2030年代）。
// 設計：body-garden-docs/v36.6-design.md §3〜§8・§12

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadEnv, sampleState, clone } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");
const NOW = new Date(2030, 3, 20, 12, 0, 0); // 2030-04-20
const TODAY = "2030-04-20";
const AT = "2030-02-01T09:00:00.000Z";

const cycle = (id, startDate, endDate) => ({ id, startDate, endDate, comment: "", createdAt: `2030-01-0${id}T00:00:00.000Z`, updatedAt: `2030-01-0${id}T00:00:00.000Z` });
const regular = () => [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-01-29", "2030-02-03"), cycle(3, "2030-02-26", "2030-03-03"), cycle(4, "2030-03-26", "2030-03-31")];
const skin = (o = {}) => ({ id: 1, date: "2030-02-10", total: 72, skinAge: 34, shimi: 68, shiwa: 74, kime: 70, suibun: 66, kusumi: 71, keana: 63, danryoku: 75, hariShita: 69, hariUe: 73, memo: "架空のメモ", override: null, source: "app", externalKey: null, createdAt: AT, updatedAt: AT, ...o });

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
    all: () => elements,
  };
  Object.defineProperty(root, "innerHTML", {
    get: () => html,
    set: (v) => {
      html = v;
      elements = [...v.matchAll(/<(button|details|input|select|textarea|p|span|div|b|canvas)\b([^>]*)>/g)].map((m) => {
        const [whole, tag, raw] = m;
        const attrs = {};
        for (const [, k, val] of raw.replace(/\saria-label="[^"]*"/g, "").matchAll(/([a-z][a-z-]*)(?:="([^"]*)")?/g)) attrs[k] = val === undefined ? "" : val;
        const dataset = {};
        for (const [k, val] of Object.entries(attrs)) if (k.startsWith("data-")) dataset[k.slice(5).replace(/-(.)/g, (_, c) => c.toUpperCase())] = val;
        let value = attrs.value === undefined ? "" : attrs.value.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
        if (tag === "select") {
          const body = v.slice(m.index + whole.length, v.indexOf("</select>", m.index));
          value = (body.match(/<option value="([^"]*)" selected/) || [, ""])[1];
        }
        if (tag === "textarea") {
          const from = m.index + whole.length;
          value = v.slice(from, v.indexOf("</textarea>", from)).replace(/^\n/, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
        }
        return {
          tag,
          attrs,
          dataset,
          value,
          textContent: "",
          hidden: "hidden" in attrs,
          disabled: "disabled" in attrs,
          children: [],
          handlers: {},
          appendChild(c) {
            this.children.push(c);
          },
          addEventListener(type, fn) {
            this.handlers[type] = fn;
          },
          focus() {},
          setSelectionRange() {},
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

function setup({ skins = [], cycles = [], now = NOW } = {}) {
  const env = loadEnv();
  const s = sampleState(env);
  s.skinEntries = skins;
  s.cycleEntries = cycles;
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(s));
  vm.runInContext(
    `function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c]));}
     const __t = { screens: [], modalOpen: false, toasts: [], created: [], revoked: [], listeners: 0, removed: 0, paste: null, card: null, screen: null, modal: null };
     const UI = { state: null, switchScreen(n){ __t.screens.push(n); }, showModal(h){ __t.modalOpen = true; __t.modal.innerHTML = h; }, hideModal(){ __t.modalOpen = false; __t.modal.innerHTML = ""; } };
     const ProteinHomeUI = { showToast(m){ __t.toasts.push(m); } };
     let __blob = 0;
     const URL = { createObjectURL(f){ const u = "blob:test/" + (++__blob); __t.created.push(u); return u; }, revokeObjectURL(u){ __t.revoked.push(u); } };
     const document = {
       getElementById(id){ if (id === "skin-root") return __t.card; if (id === "skin-screen-root") return __t.screen; return __t.screen.byId(id) || __t.modal.byId(id); },
       addEventListener(t, f){ if (t === "paste") { __t.paste = f; __t.listeners++; } },
       removeEventListener(t, f){ if (t === "paste" && __t.paste === f) { __t.paste = null; __t.removed++; } },
       createElement(tag){ return { tag, children: [], handlers: {}, appendChild(c){ this.children.push(c); }, addEventListener(t, f){ this.handlers[t] = f; } }; },
     };`,
    env.ctx
  );
  for (const f of ["ui-skin-graph.js", "ui-skin.js"]) vm.runInContext(read("js/" + f), env.ctx, { filename: f });
  const ui = env.get("SkinUI");
  const t = env.get("__t");
  const card = makeRoot();
  const screen = makeRoot();
  const modal = makeRoot();
  Object.assign(t, { card, screen, modal });
  ui._now = () => now;
  const x = {
    env,
    s,
    ui,
    t,
    card,
    screen,
    modal,
    renderCard: () => ui.renderRecords(s),
    show: (view = "input") => {
      ui._view = view;
      ui.renderScreen(s);
    },
    val: (id) => screen.byId(id).value,
    set: (id, v) => screen.byId(id).set(v),
    press: (sel, root = screen) => root.querySelectorAll(sel)[0].click(),
    row: (id) => screen.all().find((el) => "data-skin-row" in el.attrs && el.attrs["data-skin-id"] === String(id)),
    fill: (values) => {
      for (const [k, v] of Object.entries(values)) screen.byId(`skin-v-${k}`).set(v);
    },
    text: (root = screen) => root.innerHTML.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "),
    stored: () => JSON.parse(env.ls.map.get(env.STORAGE_KEY)),
    file: (type = "image/png") => ({ type, name: "x" }),
  };
  return x;
}


const plain = (v) => JSON.parse(JSON.stringify(v));
function logic({ skins = [], cycles = [] } = {}) {
  const env = loadEnv();
  const s = sampleState(env);
  s.skinEntries = skins;
  s.cycleEntries = cycles;
  return { env, s, G: env.get("SkinGraphLogic") };
}
const at = (date, o = {}) => skin({ date, memo: "", ...o });

// ---------- 値の扱い ----------

test("平均: 手計算どおり。値のある項目だけで平均して小数1桁。全部が空なら null。シミは入らない", () => {
  const { G } = logic();
  const e = skin();
  assert.deepEqual([G.metric(e, "structure"), G.metric(e, "surface"), G.metric(e, "hari"), G.metric(e, "total")], [70.5, 68.5, 71, 72]);
  assert.equal(G.metric({ ...e, shiwa: null }, "structure"), 69.3);
  assert.equal(G.metric({ ...e, suibun: null, kusumi: null }, "surface"), null);
  assert.equal(G.metric({ ...e, shimi: 0 }, "structure"), 70.5);
});

test("前回差: 両方に値があるときだけ。±0 は −0.0 にしない", () => {
  const { G } = logic();
  assert.equal(G.diff(at("2030-03-02", { total: 70.3 }), at("2030-03-01", { total: 72 }), "total"), -1.7);
  assert.equal(G.diff(at("2030-03-02", { total: null }), at("2030-03-01"), "total"), null);
  assert.equal(G.diff(at("2030-03-02"), null, "total"), null);
  assert.deepEqual([G.signed(-0.02), G.signed(2), G.signed(-1.5)], ["±0", "+2", "−1.5"]);
});

test("期間: か月前の同じ日（無ければ月末）を含む。未来の日付は対象外", () => {
  const { G, s } = logic({ skins: [at("2030-01-19", { id: 1 }), at("2030-01-20", { id: 2 }), at("2030-04-21", { id: 3 })] });
  assert.equal(G.monthsBefore("2030-05-31", 3), "2030-02-28");
  assert.equal(G.monthsBefore("2030-04-20", 6), "2029-10-20");
  assert.deepEqual(plain(G.filtered(s, NOW, { range: "3" }).list.map((e) => e.id)), [2]);
  assert.equal(G.filtered(s, NOW, { range: "all" }).total, 2);
});

test("折れ線: 30日の空きは結び、31日空くと切る。値が空の点は null", () => {
  const { G } = logic();
  const s30 = G.series([at("2030-01-01"), at("2030-01-31")], "total", "2030-01-01");
  const s31 = G.series([at("2030-01-01"), at("2030-02-01")], "total", "2030-01-01");
  assert.equal(s30.length, 2);
  assert.deepEqual(plain(s31.map((p) => p.y)), [72, null, 72]);
  assert.equal(G.series([at("2030-01-01", { total: null })], "total", "2030-01-01")[0].y, null);
});

// ---------- 件数 n ----------

test("件数: n は項目ごとに、値のある記録の数", () => {
  const { G, s } = logic({ cycles: regular(), skins: [at("2030-01-02", { id: 1 }), at("2030-01-03", { id: 2, total: null })] });
  const p = G.phaseSummary(s, NOW).phases[0];
  assert.equal(p.count, 2);
  assert.deepEqual([p.stats.total.n, p.stats.structure.n], [1, 2]);
});

test("画面: 件数が項目ごとに違うときは、項目ごとに件数を出す", () => {
  const x = setup({ cycles: regular(), skins: [at("2030-01-02", { id: 1 }), at("2030-01-03", { id: 2, total: null })] });
  const g = x.env.get("SkinGraphUI");
  g.sub = "cycle";
  x.show("graph");
  assert.match(x.text(), /72 （1件・少ない）/);
  assert.match(x.text(), /70\.5 （2件・少ない）/);
});

// ---------- 周期の割り当てと重ね合わせ ----------

test("重ね合わせ: 次の開始日の記録は次の周期の Day 1。直近3回は、記録のある周期を新しい順に数える", () => {
  const { G, s } = logic({ cycles: regular(), skins: [at("2030-01-10", { id: 1 }), at("2030-02-25", { id: 2 }), at("2030-02-26", { id: 3 }), at("2030-03-26", { id: 4 })] });
  const all = G.overlay(s, NOW, { count: "all" });
  assert.deepEqual(plain(all.series.map((c) => [c.start, c.points.map((p) => p.x)])), [
    ["2030-01-01", [10]],
    ["2030-01-29", [28]],
    ["2030-02-26", [1]],
    ["2030-03-26", [1]],
  ]);
  const three = G.overlay(s, NOW, { count: "3" });
  assert.deepEqual([three.cycleCount, three.fromStart, three.toStart, three.recordCount, three.currentCount], [3, "2030-01-29", "2030-03-26", 3, 1]);
});

test("K7: 長さが20〜45日の外の周期は外して件数を示し、残りから数える。記録は変えない", () => {
  const cycles = [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-02-20", "2030-02-25"), cycle(3, "2030-03-20", "2030-03-25")];
  const skins = [at("2030-01-10", { id: 1 }), at("2030-01-12", { id: 2 }), at("2030-02-22", { id: 3 }), at("2030-03-22", { id: 4 })];
  const { G, s } = logic({ cycles, skins });
  const before = JSON.stringify(s);
  for (const count of ["3", "6", "all"]) {
    const o = G.overlay(s, NOW, { count });
    assert.deepEqual([o.cycleCount, o.excludedCycles, o.excludedRecords, o.recordCount], [2, 1, 2, 2], count);
  }
  assert.equal(JSON.stringify(s), before);
  const x = setup({ cycles, skins });
  x.env.get("SkinGraphUI").sub = "cycle";
  x.show("graph");
  assert.match(x.text(), /長さが20〜45日の外の周期1回（2件）は入れていません/);
});

test("今の周期は Day 45 まで。後の記録は数だけ示す。今の周期に記録が無ければ、そう伝える", () => {
  const late = logic({ cycles: [cycle(1, "2030-01-01", "2030-01-06")], skins: [at("2030-02-14", { id: 1 }), at("2030-02-15", { id: 2 })] });
  const o = late.G.overlay(late.s, NOW);
  assert.deepEqual([o.recordCount, o.beyond, o.xMax], [1, 1, 45]);
  const x = setup({ cycles: regular(), skins: [at("2030-01-10", { id: 1 })] });
  x.env.get("SkinGraphUI").sub = "cycle";
  x.show("graph");
  assert.match(x.text(), /今の周期の記録はまだありません/);
});

test("4日ごとの差: 件数が1件の区分は点を出さず、件数を示す", () => {
  const { G, s } = logic({ cycles: regular(), skins: [at("2030-01-02", { id: 1, total: 70 }), at("2030-01-30", { id: 2, total: 74 }), at("2030-02-10", { id: 3 })] });
  const o = G.overlay(s, NOW, { count: "all", diff: true });
  assert.deepEqual(plain(o.series.map((c) => c.points.map((p) => p.y))), [[-2], [2, null]]);
  assert.equal(o.omitted, 1);
});

test("K8: 月経の帯の幅は直近3回の日数の中央値。そろわないときは月経期と卵胞期の帯を描かない", () => {
  const ok = logic({ cycles: regular() });
  assert.equal(ok.G.menstrualWidth(ok.s), 6);
  assert.deepEqual(plain(ok.G.overlayBands(ok.s).bands.map((b) => [b.phase, b.from, b.to])), [
    ["menstrual", 1, 6],
    ["follicular", 7, 12],
    ["ovulation", 13, 15],
    ["luteal-early", 16, 20],
    ["luteal-late", 21, 28],
  ]);
  // 推定の長さは出せる（終わった周期が3回）が、直近3回の中に終了日の無い回がある
  const missing = [{ ...cycle(5, "2029-12-04", "2029-12-09") }, ...regular()];
  missing[2].endDate = null;
  const no = logic({ cycles: missing });
  assert.equal(no.G.menstrualWidth(no.s), null);
  assert.deepEqual(plain(no.G.overlayBands(no.s).bands.map((b) => b.phase)), ["ovulation", "luteal-early", "luteal-late"]);
  const x = setup({ cycles: missing, skins: [at("2030-01-10", { id: 1 })] });
  x.env.get("SkinGraphUI").sub = "cycle";
  x.show("graph");
  assert.match(x.text(), /月経の日数がそろわないため、月経期と卵胞期の帯は描いていません/);
});

// ---------- 周期のまとめ ----------

test("まとめ: 予定日の前・当日・後。終わった周期が3回未満や範囲外では、目安を出さない", () => {
  const { G, s } = logic({ cycles: regular() });
  const sum = (d) => G.cycleSummary(s, d);
  assert.deepEqual([sum(NOW).status, sum(NOW).length, sum(NOW).nextDate, sum(NOW).due], ["ok", 28, "2030-04-23", ""]);
  assert.equal(sum(new Date(2030, 3, 23, 9)).due, "due");
  assert.equal(sum(new Date(2030, 3, 24, 9)).due, "overdue");
  assert.deepEqual(plain(sum(NOW).windows.map((w) => [w.from, w.to])), [[13, 15], [16, 20], [21, 28]]);

  const few = logic({ cycles: regular().slice(0, 3) });
  assert.equal(few.G.cycleSummary(few.s, NOW).status, "few");
  const x = setup({ cycles: regular().slice(0, 3), skins: [at("2030-01-10", { id: 1 })] });
  x.env.get("SkinGraphUI").sub = "summary";
  x.show("graph");
  assert.match(x.text(), /推定には、終わった周期が3回必要です/);
  assert.doesNotMatch(x.text(), /次回の予定/);

  const long = logic({ cycles: [cycle(1, "2029-09-01", "2029-09-05"), cycle(2, "2029-10-21", "2029-10-25"), cycle(3, "2029-12-10", "2029-12-14"), cycle(4, "2030-01-29", "2030-02-02")] });
  const out = long.G.cycleSummary(long.s, NOW);
  assert.deepEqual([out.status, out.windows.length, out.history.outOfRange], ["outOfRange", 0, 3]);
});

// ---------- 画面の流れ ----------

test("グラフの入口: 分析に含める記録が無ければ出さない", () => {
  const none = setup({ skins: [at("2030-05-02", { id: 1 })] });
  none.renderCard();
  assert.equal(none.card.querySelectorAll('[data-skin-open="graph"]').length, 0);
  const one = setup({ skins: [at("2030-04-01", { id: 1 })] });
  one.renderCard();
  assert.equal(one.card.querySelectorAll('[data-skin-open="graph"]').length, 1);
});

test("下書き: すべて空なら引き継がず今日で開く。入力途中で日付が今日でなければ、値を残して知らせる", () => {
  const x = setup();
  x.show("input");
  x.ui.leave();
  assert.equal(x.ui._draft, null);
  x.fill({ total: "70" });
  x.ui.leave();
  x.ui._now = () => new Date(2030, 3, 21, 8);
  x.show("input");
  assert.equal(x.val("skin-date"), TODAY, "日付は勝手に変えない");
  assert.equal(x.val("skin-v-total"), "70");
  assert.match(x.text(), /日付が 4\/20 のままです/);
  x.set("skin-date", "2030-04-21");
  assert.equal(x.screen.byId("skin-stale").hidden, true);
});

test("詳細から直す: 新しい記録の入力途中は残る。一覧にもどると画像を手放し、検索は保つ", () => {
  const x = setup({ skins: [at("2030-02-10", { id: 1 })] });
  x.show("input");
  x.fill({ total: "55" });
  x.press('[data-skin-tab="list"]');
  x.ui._query = "2030";
  x.ui.renderScreen(x.s);
  x.row(1).click();
  x.ui._showImage("blob:test/x");
  x.press("[data-skin-list-back]");
  assert.deepEqual(plain(x.t.revoked), ["blob:test/x"]);
  assert.equal(x.ui._query, "2030");
  x.row(1).click();
  x.press("[data-skin-edit]");
  x.press("[data-skin-cancel-edit]");
  assert.equal(x.ui._view, "detail");
  x.press("[data-skin-list-back]");
  x.press('[data-skin-tab="input"]');
  assert.equal(x.val("skin-v-total"), "55");
});

test("保存しない: グラフの全画面を開いて切り替えても、state も保存も変わらない", () => {
  const x = setup({ cycles: regular(), skins: [at("2030-01-10", { id: 1 }), at("2030-03-28", { id: 2 })] });
  const before = JSON.stringify(x.s);
  const writes = x.env.ls.setCalls.length;
  const g = x.env.get("SkinGraphUI");
  for (const sub of ["trend", "compare", "cycle", "summary"]) {
    g.sub = sub;
    x.show("graph");
    assert.doesNotMatch(x.screen.innerHTML, /undefined|NaN|null/, sub);
  }
  assert.equal(JSON.stringify(x.s), before);
  assert.equal(x.env.ls.setCalls.length, writes);
});

test("HOME の肌の入口: 見出しと「記録する」だけ。保存できないときは無効。記録タブと同じ入口", () => {
  const ui = read("js/ui.js");
  const card = ui.slice(ui.indexOf("  _skinHomeCardHtml() {"), ui.indexOf("  _bindGraphRange() {"));
  assert.match(card, /肌の記録<\/p>/);
  assert.match(card, /data-home-skin\$\{Storage\.readOnly \? " disabled" : ""\}>記録する</);
  assert.match(card, /SkinUI\.open\("input"\)/);
  assert.doesNotMatch(card, /skinEntries|前回より/);
});

// ---------- 限定レビューの必須2件 ----------

const NEXT_DAY = () => new Date(2030, 3, 21, 8);

test("日付またぎ: 開いたままの空の入力欄は今日にする。復帰の確認だけで切り替わり、今日の日付で保存される", () => {
  const x = setup();
  x.show("input");
  x.ui._now = NEXT_DAY;
  x.ui.checkDate();
  assert.equal(x.val("skin-date"), "2030-04-21");
  assert.equal(x.screen.byId("skin-stale").hidden, true);
  x.fill({ total: "70" });
  x.press("[data-skin-save]");
  assert.equal(x.s.skinEntries[0].date, "2030-04-21");
});

test("日付またぎ: 開いたままの入力途中は、日付を変えずに知らせる（復帰でも、次の入力でも）", () => {
  for (const after of [(x) => x.ui.checkDate(), (x) => x.fill({ kime: "60" })]) {
    const x = setup();
    x.show("input");
    x.fill({ total: "70" });
    x.ui._now = NEXT_DAY;
    after(x);
    assert.equal(x.val("skin-date"), TODAY);
    assert.equal(x.screen.byId("skin-stale").textContent, "日付が 4/20 のままです");
    assert.equal(x.screen.byId("skin-stale").hidden, false);
  }
});

test("日付の知らせ: 値を消して打ち直しても残る。本人が日付を変えれば消える。自分で選んだ過去日には出さない", () => {
  const x = setup();
  x.show("input");
  x.fill({ total: "70" });
  x.ui.leave();
  x.ui._now = NEXT_DAY;
  x.show("input");
  const note = () => x.screen.byId("skin-stale");
  x.fill({ total: "" });
  x.fill({ total: "71" });
  assert.equal(note().textContent, "日付が 4/20 のままです");
  x.set("skin-date", "2030-04-18");
  assert.equal(note().hidden, true);

  const y = setup();
  y.show("input");
  y.set("skin-date", "2030-04-18");
  y.fill({ total: "70" });
  y.ui._now = NEXT_DAY;
  y.ui.checkDate();
  assert.equal(y.val("skin-date"), "2030-04-18");
  assert.equal(y.screen.byId("skin-stale").textContent, "");
});

test("日付確認: ConditionUI の確認から肌の入力欄も確かめる", () => {
  assert.match(read("js/ui-condition.js"), /checkDateChange\(\) \{\n    if \(typeof SkinUI !== "undefined"\) SkinUI\.checkDate\(\);/);
});

test("重ね合わせ: 最後の区分の平均点は、横軸の右端の内側に置く", () => {
  const { G, s } = logic();
  s.cycleEntries = [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-01-30", "2030-02-04"), cycle(3, "2030-02-28", "2030-03-05")];
  s.skinEntries = [at("2030-01-29", { id: 1 }), at("2030-02-27", { id: 2 })];
  const o = G.overlay(s, NOW, { count: "all" });
  assert.equal(o.xMax, 29);
  assert.equal(o.average[o.average.length - 1].x, 29);
  assert.ok(o.average.every((p) => p.x <= o.xMax));
});

test("日付またぎ: 本人があとから過去日を選んだら、空の入力欄でも今日に戻さない", () => {
  const x = setup();
  x.show("input");
  x.set("skin-date", "2030-04-18");
  x.ui._now = NEXT_DAY;
  x.set("skin-date", TODAY);
  x.ui.checkDate();
  assert.equal(x.val("skin-date"), TODAY);
});

// ---------- 推奨指摘 R1〜R5 ----------

const graph = (x, sub, set = {}) => {
  const g = x.env.get("SkinGraphUI");
  Object.assign(g, { sub }, set);
  x.show("graph");
  return g;
};

test("R1: 今の周期の記録が Day 46 以降だけのときは、範囲外だと伝える（「まだありません」と出さない）", () => {
  const x = setup({ cycles: [cycle(1, "2030-01-01", "2030-01-06"), cycle(2, "2030-01-29", "2030-02-03")], skins: [at("2030-01-10", { id: 1 }), at("2030-03-20", { id: 2 })] });
  graph(x, "cycle");
  assert.match(x.text(), /今の周期の記録1件は Day 45 より後のため、グラフの範囲外です/);
  assert.doesNotMatch(x.text(), /今の周期の記録はまだありません/);
  // 範囲外の記録しか無くても、重ね合わせのカードで伝える
  const only = setup({ cycles: [cycle(1, "2030-01-29", "2030-02-03")], skins: [at("2030-03-20", { id: 1 })] });
  graph(only, "cycle");
  assert.match(only.text(), /Day 45 より後のため、グラフの範囲外です/);
});

for (const [name, chart, reason] of [
  ["読み込めない", undefined, /グラフの部品を読み込めませんでした。通信できる状態で、アプリを閉じて開き直してください/],
  ["描画で失敗する", "class { constructor() { throw new Error('boom'); } }", /グラフを描けませんでした。アプリを閉じて開き直しても/],
]) {
  test(`R2・R3: グラフが${name}ときは、理由と次の操作を出し、数値の表を開く`, () => {
    const x = setup({ cycles: regular(), skins: [at("2030-02-10", { id: 1 }), at("2030-03-28", { id: 2 })] });
    if (chart) vm.runInContext(`var Chart = ${chart};`, x.env.ctx);
    for (const [sub, ids] of [["trend", ["trend"]], ["compare", ["scatter"]], ["cycle", ["phase", "overlay"]]]) {
      graph(x, sub);
      for (const id of ids) {
        assert.match(x.screen.byId(`skin-chart-${id}-msg`).textContent, reason, id);
        assert.equal(x.screen.byId(`skin-chart-${id}`).hidden, true, id);
        const table = x.screen.querySelectorAll(`[data-sg-fallback="skin-chart-${id}"]`)[0];
        assert.equal(table.open, true, id);
      }
    }
  });
}

test("数値の表: 散布図は日付・水分・肌スコア、重ね合わせは区分ごとの件数と平均", () => {
  const x = setup({ cycles: regular(), skins: [at("2030-01-02", { id: 1, total: 70 }), at("2030-01-30", { id: 2, total: 75, suibun: 61 })] });
  graph(x, "compare");
  assert.match(x.screen.innerHTML, /<td>30\/1\/30<\/td><td>61<\/td><td>75<\/td>/);
  graph(x, "cycle");
  assert.match(x.screen.innerHTML, /肌スコアの平均/);
  assert.match(x.screen.innerHTML, /<td>1〜4日目<\/td><td>2件・2周期<\/td><td>72\.5<\/td>/);
});

test("R4: 肌の画面を開くと、先頭から表示する", () => {
  const x = setup();
  vm.runInContext("var window = { calls: [], scrollY: 0, scrollTo(a, b) { this.calls.push([a, b]); } };", x.env.ctx);
  x.ui.open("input");
  assert.deepEqual(plain(x.env.get("window.calls")), [[0, 0]]);
});

test("R5: 記録の件数と、選んだ項目に値がある件数を分ける。値がなければ理由を出す", () => {
  const skins = [at("2030-03-27", { id: 1, total: null }), at("2030-03-28", { id: 2, total: null, suibun: null })];
  const x = setup({ cycles: regular(), skins });
  graph(x, "cycle", { metric: "total" });
  assert.match(x.text(), /対象の記録2件に、肌スコアの値がないため、グラフは出せません/);
  assert.equal(x.screen.byId("skin-chart-overlay"), null);
  graph(x, "cycle", { metric: "surface" });
  assert.doesNotMatch(x.text(), /値がないため、グラフは出せません/);
  graph(x, "compare");
  assert.match(x.text(), /対象の記録2件に、水分と肌スコアの両方がある記録はありません/);
  graph(x, "trend", { preset: "main" });
  assert.match(x.text(), /値がある件数：肌スコア 0件／水分 1件／キメ 2件/);
  const none = setup({ skins: [at("2030-03-27", { id: 1, hariUe: null, hariShita: null })] });
  graph(none, "trend", { preset: "firm" });
  assert.match(none.text(), /選んだ項目の値がありません/);
});

for (const [how, action] of [["保存", "[data-skin-save]"], ["中止", "[data-skin-cancel-edit]"]]) {
  test(`日付またぎ: 「直す」で日付を変えて${how}しても、置いていた新しい記録の知らせは出る`, () => {
    const x = setup({ skins: [at("2030-02-10", { id: 1 })] });
    x.show("input");
    x.fill({ total: "55" });
    x.press('[data-skin-tab="list"]');
    x.row(1).click();
    x.press("[data-skin-edit]");
    x.set("skin-date", "2030-02-11");
    x.press(action);
    x.press("[data-skin-list-back]");
    x.press('[data-skin-tab="input"]');
    x.ui._now = NEXT_DAY;
    x.ui.checkDate();
    assert.equal(x.val("skin-date"), TODAY);
    assert.equal(x.val("skin-v-total"), "55");
    assert.equal(x.screen.byId("skin-stale").textContent, "日付が 4/20 のままです");
    assert.equal(x.s.skinEntries[0].date, how === "保存" ? "2030-02-11" : "2030-02-10");
  });
}

test("グラフの軸の名前は、他のグラフが設定した全体の色（白）を引き継がないように色を指定する。端の点は切れないように少しだけはみ出せる", () => {
  const g = setup().env.get("SkinGraphUI");
  const o = g._options({ x: { title: { display: true, text: "水分" } }, y: { title: { display: true, text: "肌スコア" } } });
  for (const a of [o.scales.x, o.scales.y]) assert.equal(a.title.color, a.ticks.color);
  assert.equal(o.scales.x.title.text, "水分");
  assert.equal(g._options({ x: {}, y: {} }).scales.x.title, undefined, "名前の無い軸には足さない");
  assert.equal(o.clip, 8);
});

test("HOME の右の列は、たんぱく質 → プラセンタ → 肌の記録 → 月経 の順。左の列に肌の記録は置かない", () => {
  const ui = read("js/ui.js");
  const home = ui.slice(ui.indexOf('class="home-lower"'), ui.indexOf("  _skinHomeCardHtml() {"));
  const [left, right] = home.split('<div class="home-col">').slice(1);
  assert.doesNotMatch(left, /_skinHomeCardHtml/);
  const at = ["card protein-card", "card placenta-card", "_skinHomeCardHtml()}", "card cycle-home-card"].map((k) => right.indexOf(k));
  assert.ok(at.every((v, i) => v >= 0 && (i === 0 || v > at[i - 1])), String(at));
});
