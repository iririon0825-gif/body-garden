// v36.5.1: 肌の画面（SkinUI）の「まとめて貼り付ける」の入口と、貼り付け画面の表示。画像の貼り付けは結びつけない。DOM は最小の代役、PasteUI は代役。すべて架空の値。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadEnv, sampleState } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");
const NOW = new Date(2030, 3, 20, 12, 0, 0);
const AT = "2030-02-01T09:00:00.000Z";
const skin = (o = {}) => ({ id: 1, date: "2030-02-10", total: 72, skinAge: 34, shimi: 68, shiwa: 74, kime: 70, suibun: 66, kusumi: 71, keana: 63, danryoku: 75, hariShita: 69, hariUe: 73, memo: "架空のメモ", override: null, source: "app", externalKey: null, createdAt: AT, updatedAt: AT, ...o });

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
      elements = [...v.matchAll(/<(button|details|input|select|textarea|p|span|div|b)\b([^>]*)>/g)].map((m) => {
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
     const PasteUI = { opened: 0, bound: [], draft: false, hasDraft(){ return this.draft; }, open(k){ this.opened++; }, html(k, s){ return '<section class="card" data-paste-stub>' + k + '</section>'; }, bind(k, r){ this.bound.push(k); } };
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
  env.get("UI").state = s;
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


const vmGet = (x, expr) => vm.runInContext(expr, x.env.ctx);

test("入口: 「記録する」の画面に「まとめて貼り付ける」。押すと貼り付け画面へ。「直す」の途中・保存できないときは出さない／押せない", () => {
  const x = setup({ skins: [skin()] });
  x.show("input");
  assert.equal(x.screen.querySelectorAll("[data-skin-paste]").length, 1);
  assert.match(x.text(), /まとめて貼り付ける/);
  x.press("[data-skin-paste]");
  assert.equal(x.ui._view, "paste");
  assert.match(x.screen.innerHTML, /data-paste-stub/);
  assert.equal(vmGet(x, "PasteUI.opened"), 1);
  // 一覧から「直す」を開いている間は、入口を出さない
  x.show("list");
  x.press("[data-skin-row]");
  x.press("[data-skin-edit]");
  assert.equal(x.screen.querySelectorAll("[data-skin-paste]").length, 0);
  // 保存できないとき
  const y = setup();
  y.env.Storage.readOnly = true;
  y.show("input");
  assert.equal(y.screen.querySelectorAll("[data-skin-paste]")[0].disabled, true);
});

test("貼り付け画面: 「記録する」のタブを選んだ表示のまま。タブ・もどるは使え、画像の貼り付け（paste）は結びつけない", () => {
  const x = setup();
  x.show("paste");
  const tabs = x.screen.querySelectorAll("[data-skin-tab]");
  assert.equal(tabs.length, 2);
  assert.match(tabs[0].attrs.class, /is-active/);
  assert.equal(x.screen.querySelectorAll("[data-skin-back]").length, 1);
  assert.equal(x.t.listeners, 0, "画像の貼り付けを受けない");
  assert.equal(x.t.paste, null);
  assert.deepEqual(Array.from(vmGet(x, "PasteUI.bound")), ["skin"]);
  assert.equal(x.screen.querySelectorAll("[data-skin-save]").length, 0, "9項目の入力欄は出さない");
  // 一覧へ移り、記録するへ戻る
  x.press('[data-skin-tab="list"]');
  assert.equal(x.ui._view, "list");
  x.press('[data-skin-tab="input"]');
  assert.equal(x.ui._view, "input");
});

test("open: 入口から開く view は list と paste だけ。それ以外は input。保存できないときは paste を開かない", () => {
  const x = setup();
  x.ui.open("paste");
  assert.equal(x.ui._view, "paste");
  x.ui.open("list");
  assert.equal(x.ui._view, "list");
  x.ui.open("other");
  assert.equal(x.ui._view, "input");
  x.env.Storage.readOnly = true;
  x.ui.open("paste");
  assert.equal(x.ui._view, "input");
});

test("閉じる: closePaste は記録する画面に戻る", () => {
  const x = setup();
  x.show("paste");
  x.ui.closePaste();
  assert.equal(x.ui._view, "input");
  assert.equal(x.screen.querySelectorAll("[data-skin-paste]").length, 1);
});

test("入口: 貼り付けの途中があれば、ボタンに「（途中があります）」と出る", () => {
  const x = setup();
  x.show("input");
  assert.doesNotMatch(x.text(), /途中があります/);
  vmGet(x, "PasteUI.draft = true");
  x.show("input");
  assert.match(x.text(), /まとめて貼り付ける（途中があります）/);
});
