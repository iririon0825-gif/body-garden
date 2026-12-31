// v36.4: 肌の記録の画面（記録タブのカード・入力・一覧・編集・削除・スクショの一時表示）。DOM は最小の代役。すべて架空の値。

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

// ---------- 記録タブのカード ----------

test("カード: 記録が無いときは案内と「記録する」。最新があれば日付・肌スコア・肌年齢と「一覧を見る」", () => {
  const x = setup();
  x.renderCard();
  assert.match(x.text(x.card), /肌の記録/);
  assert.match(x.text(x.card), /まだ記録がありません/);
  assert.equal(x.card.querySelectorAll("[data-skin-open]").length, 1);
  assert.equal(x.card.querySelectorAll('[data-skin-open="input"]').length, 1);
  const y = setup({ skins: [skin(), skin({ id: 2, date: "2030-03-18", total: 61, skinAge: null })] });
  y.renderCard();
  assert.match(y.text(y.card), /最新：2030-03-18/);
  assert.match(y.text(y.card), /肌スコア 61/);
  assert.match(y.text(y.card), /肌年齢 —/);
  assert.equal(y.card.querySelectorAll('[data-skin-open="list"]').length, 1);
});

test("カード: ボタンで肌の画面を開く（内部画面。下のメニューは増やさない）。読み取り専用なら「記録する」を押せない", () => {
  const x = setup({ skins: [skin()] });
  x.renderCard();
  x.press('[data-skin-open="list"]', x.card);
  assert.deepEqual(Array.from(x.t.screens), ["skin"]);
  assert.equal(x.ui._view, "list");
  x.press('[data-skin-open="input"]', x.card);
  assert.equal(x.ui._view, "input");
  x.env.Storage.readOnly = true;
  x.renderCard();
  assert.equal(x.card.querySelectorAll('[data-skin-open="input"]')[0].disabled, true);
  assert.match(x.text(x.card), /いまは変更を保存できません/);
});

test("index.html: 記録タブの Placenta の上に肌のカード。内部画面を足し、下のメニューは5つのまま。JS は1回だけ読み込む", () => {
  const html = read("index.html");
  assert.ok(html.indexOf('id="skin-root"') > 0 && html.indexOf('id="skin-root"') < html.indexOf('id="placenta-root"'));
  assert.match(html, /<section data-screen="skin" hidden><div id="skin-screen-root"><\/div><\/section>/);
  assert.equal([...html.matchAll(/data-nav-target="/g)].length, 5);
  for (const f of ["skin-logic", "ui-skin"]) assert.equal([...html.matchAll(new RegExp(`js/${f}\\.js\\?t=\\d+`, "g"))].length, 1, f);
  const pos = (f) => html.indexOf(`js/${f}.js`);
  assert.ok(pos("skin-logic") > pos("cycle-insight-logic") && pos("skin-logic") < pos("csv-logic"));
  assert.ok(pos("ui-skin") < pos("app"));
  assert.match(read("js/ui-highlight.js"), /DAILY_ROOT_IDS: \[[^\]]*"skin-root", "placenta-root"\]/);
  const ui = read("js/ui.js");
  assert.match(ui, /INTERNAL_SCREENS = \["maintenance-prep", "skin", "care", "health"\]/);
  assert.match(ui, /SkinUI\.renderRecords\(this\.state\)/);
  assert.match(ui, /SkinUI\.renderScreen\(this\.state\)/);
  assert.match(ui, /SkinUI\.leave\(\)/);
});

// ---------- 入力 ----------

test("入力: 日付は端末の今日、11項目の欄・メモ・保存・クリアがある。ダークモード・文字読み取りボタンは無い", () => {
  const x = setup({ cycles: regular() });
  x.show("input");
  assert.equal(x.val("skin-date"), TODAY);
  assert.equal(x.screen.byId("skin-date").attrs.max, TODAY);
  for (const k of ["total", "skinAge", "shimi", "shiwa", "kime", "suibun", "kusumi", "keana", "danryoku", "hariShita", "hariUe"]) assert.equal(x.val(`skin-v-${k}`), "", k);
  assert.ok(x.screen.querySelectorAll("[data-skin-save]").length === 1 && x.screen.querySelectorAll("[data-skin-clear]").length === 1);
  const text = x.text();
  for (const label of ["肌スコア", "肌年齢", "シミ", "シワ", "キメ", "水分", "くすみ", "毛穴", "弾力", "下顔ハリ", "上顔ハリ"]) assert.ok(text.includes(label), label);
  assert.doesNotMatch(x.screen.innerHTML, /OCR|文字読み取り|読み取る/);
  const css = read("css/style.css");
  const skinCss = css.slice(css.indexOf("肌の記録（v36.4）"));
  assert.doesNotMatch(skinCss, /prefers-color-scheme|font-family\s*:\s*(?!inherit)/);
});

test("入力: 周期の1行は、日付を変えるたびに出し直す（月経の記録から表示のたびに計算）。説明は ⓘ の中", () => {
  const x = setup({ cycles: regular(), skins: [skin({ date: "2030-01-10" })] });
  x.show("input");
  assert.equal(x.screen.byId("skin-cycle-text").textContent || x.ui.cycleText(x.s, { date: TODAY, overrideDay: "", overridePhase: "" }), "周期 Day 26・黄体後期");
  x.set("skin-date", "2030-01-10");
  assert.equal(x.screen.byId("skin-cycle-text").textContent, "周期 Day 10・卵胞期");
  assert.match(x.screen.byId("skin-context").textContent, /周期の長さ（実績）28日・排卵期の目安 Day 13〜15・黄体期の目安 14日・次の開始 2030-01-29/);
  assert.equal(x.screen.byId("skin-sameday").textContent, "この日の記録が1件あります。保存すると別の1件として追加します（上書きしません）。");
  x.set("skin-date", "2030-01-11");
  assert.equal(x.screen.byId("skin-sameday").textContent, "");
  x.set("skin-date", "2029-12-01");
  assert.equal(x.screen.byId("skin-cycle-text").textContent, "周期 Day —・不明");
  assert.match(x.screen.byId("skin-context").textContent, /月経の記録がありません/);
  x.set("skin-date", "2030-04-10");
  assert.match(x.screen.byId("skin-context").textContent, /周期の長さ（推定）28日・排卵期の目安 Day 13〜15・黄体期の目安 14日・次回予定 2030-04-23/);
  // ⓘ の説明（排卵期の最後の1日が他の画面では黄体期になる）
  assert.match(x.screen.innerHTML, /ⓘ 周期とフェーズの出し方/);
  assert.match(x.screen.innerHTML, /周期の長さ−13日目[^<]*他の画面では黄体期/);
  assert.match(x.screen.innerHTML, /排卵日を示すものではありません/);
});

test("入力: 周期Day・フェーズを直す。直した値はそのまま表示し、「自動に戻す」で計算に戻る", () => {
  const x = setup({ cycles: regular() });
  x.show("input");
  assert.equal(x.screen.byId("skin-ov-box").hidden, true);
  x.press("[data-skin-ov-toggle]");
  assert.equal(x.screen.byId("skin-ov-box").hidden, false);
  x.set("skin-ov-day", "14");
  assert.equal(x.screen.byId("skin-cycle-text").textContent, "周期 Day 14・排卵期（目安）（手で直した値）", "Day だけ直すと区分を出し直す");
  x.set("skin-ov-phase", "luteal-late");
  assert.equal(x.screen.byId("skin-cycle-text").textContent, "周期 Day 14・黄体後期（手で直した値）");
  x.press("[data-skin-ov-reset]");
  assert.equal(x.val("skin-ov-day"), "");
  assert.equal(x.val("skin-ov-phase"), "");
  assert.equal(x.screen.byId("skin-cycle-text").textContent, "周期 Day 26・黄体後期");
  assert.equal(x.screen.byId("skin-ov-box").hidden, true);
  const phaseSelect = x.screen.innerHTML.match(/<select id="skin-ov-phase"[\s\S]*?<\/select>/)[0];
  const options = [...phaseSelect.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(options, ["", "menstrual", "follicular", "ovulation", "luteal-early", "luteal-late"], "「不明」は手で入れる値にしない");
});

test("保存: 数値の欄を読み、同じ日の記録があっても別の1件として追加する（上書きしない）。保存後は入力欄を空にして、メッセージとトーストを出す", () => {
  const x = setup({ cycles: regular(), skins: [skin({ date: TODAY, total: 50 })] });
  x.show("input");
  assert.match(x.screen.byId("skin-sameday").textContent || x.ui.sameDayText(x.s, TODAY, null), /この日の記録が1件あります/);
  x.fill({ total: "７２", skinAge: "34", shimi: "68.5" });
  x.set("skin-memo", "朝\n夜");
  x.press("[data-skin-save]");
  assert.equal(x.s.skinEntries.length, 2);
  assert.equal(x.s.skinEntries[0].total, 50, "既存の記録は変わらない");
  const e = x.s.skinEntries[1];
  assert.deepEqual([e.date, e.total, e.skinAge, e.shimi, e.shiwa, e.memo, e.source, e.override], [TODAY, 72, 34, 68.5, null, "朝\n夜", "app", null]);
  assert.equal(x.stored().skinEntries.length, 2);
  assert.match(x.text(), /4\/20 の肌の記録を保存しました/);
  assert.equal(x.t.toasts.length, 1);
  assert.equal(x.val("skin-v-total"), "", "保存後は空");
  assert.equal(x.val("skin-date"), TODAY);
});

test("保存: 入力の誤り（数字でない・範囲外・全て空）は理由を出し、何も追加しない。入力は残る", () => {
  const x = setup();
  x.show("input");
  const err = () => x.screen.byId("skin-error");
  x.press("[data-skin-save]");
  assert.match(err().textContent, /いずれかの値を入力/);
  assert.equal(err().hidden, false);
  x.fill({ total: "7a" });
  x.press("[data-skin-save]");
  assert.match(err().textContent, /肌スコアは数字で/);
  x.fill({ total: "101" });
  x.press("[data-skin-save]");
  assert.match(err().textContent, /肌スコアは0〜100/);
  x.fill({ total: "72", skinAge: "9" });
  x.press("[data-skin-save]");
  assert.match(err().textContent, /肌年齢は10〜80/);
  x.fill({ skinAge: "" });
  x.set("skin-date", "2030-05-01");
  x.press("[data-skin-save]");
  assert.match(err().textContent, /未来の日付/);
  assert.equal(x.s.skinEntries.length, 0);
  assert.equal(x.val("skin-v-total"), "72", "入力した内容は残る");
});

test("保存に失敗したら、肌の記録を操作前に戻し、入力した内容を残して理由を出す。あとで保存し直せる", () => {
  const x = setup({ skins: [skin()] });
  x.show("input");
  const before = JSON.stringify(x.s);
  x.fill({ total: "80" });
  x.env.ls.failAllSet = true;
  x.press("[data-skin-save]");
  assert.equal(JSON.stringify(x.s), before, "画面上の記録も元に戻る");
  assert.match(x.screen.byId("skin-error").textContent, /変更を保存できませんでした/);
  assert.equal(x.screen.byId("skin-error").hidden, false);
  assert.equal(x.val("skin-v-total"), "80");
  x.env.ls.failAllSet = false;
  x.press("[data-skin-save]");
  assert.equal(x.s.skinEntries.length, 2);
  assert.equal(x.stored().skinEntries.length, 2);
});

test("手で直した値は、記録に残る（Day だけ・フェーズだけ・両方）。自動のままなら override は null", () => {
  const x = setup({ cycles: regular() });
  x.show("input");
  x.fill({ total: "70" });
  x.press("[data-skin-save]");
  assert.equal(x.s.skinEntries[0].override, null);
  x.fill({ total: "70" });
  x.press("[data-skin-ov-toggle]");
  x.set("skin-ov-day", "12");
  x.press("[data-skin-save]");
  assert.deepEqual(clone(x.s.skinEntries[1].override), { cycleDay: 12, phase: null });
  x.fill({ total: "70" });
  x.set("skin-ov-phase", "ovulation");
  x.press("[data-skin-save]");
  assert.deepEqual(clone(x.s.skinEntries[2].override), { cycleDay: null, phase: "ovulation" });
  x.fill({ total: "70" });
  x.set("skin-ov-day", "0");
  x.press("[data-skin-save]");
  assert.match(x.screen.byId("skin-error").textContent, /周期Dayは1〜60/);
  assert.equal(x.s.skinEntries.length, 3);
});

test("クリア: 入力欄を初期値に戻す。入力途中は、一覧を見て戻っても残る", () => {
  const x = setup();
  x.show("input");
  x.fill({ total: "72", kime: "70" });
  x.set("skin-memo", "途中");
  x.press('[data-skin-tab="list"]');
  assert.match(x.text(), /一覧/);
  x.press('[data-skin-tab="input"]');
  assert.equal(x.val("skin-v-total"), "72");
  assert.equal(x.val("skin-memo"), "途中");
  x.press("[data-skin-clear]");
  assert.equal(x.val("skin-v-total"), "");
  assert.equal(x.val("skin-memo"), "");
  assert.equal(x.s.skinEntries.length, 0);
});

// ---------- スクショの一時表示 ----------

test("スクショ: 見ながら入力するための一時表示だけ。Blob URL を作り、差し替え・保存・クリア以外の離脱で必ず手放す", () => {
  const x = setup();
  x.show("input");
  assert.equal(x.t.listeners, 1, "貼り付けを受ける");
  x.ui._takeFile(x.file("text/plain"));
  assert.deepEqual(Array.from(x.t.created), [], "画像でないものは表示しない");
  x.ui._takeFile(x.file("image/png"));
  assert.deepEqual(Array.from(x.t.created), ["blob:test/1"]);
  assert.equal(x.ui._imageUrl, "blob:test/1");
  assert.equal(x.screen.byId("skin-shot-view").children.length, 2, "画像と「画像を閉じる」");
  x.ui._takeFile(x.file("image/jpeg"));
  assert.deepEqual(Array.from(x.t.revoked), ["blob:test/1"], "差し替えたら前のものを手放す");
  assert.equal(x.ui._imageUrl, "blob:test/2");
  // 保存したら手放す
  x.fill({ total: "70" });
  x.press("[data-skin-save]");
  assert.deepEqual(Array.from(x.t.revoked), ["blob:test/1", "blob:test/2"]);
  assert.equal(x.ui._imageUrl, null);
  assert.deepEqual(x.stored().skinEntries[0] && Object.keys(x.stored().skinEntries[0]).filter((k) => /image|photo|blob|url/i.test(k)), [], "記録に画像の情報は入らない");
  // 画面を離れたら手放し、貼り付けの受け付けも外す
  x.ui._takeFile(x.file("image/png"));
  assert.equal(x.ui._imageUrl, "blob:test/3");
  x.ui.leave();
  assert.deepEqual(Array.from(x.t.revoked), ["blob:test/1", "blob:test/2", "blob:test/3"]);
  assert.equal(x.t.paste, null);
  assert.ok(x.t.removed >= 1);
});

test("スクショ: ドラッグ＆ドロップと貼り付けで受ける。画像でない貼り付けは、そのまま入力欄に入る", () => {
  const x = setup();
  x.show("input");
  const drop = x.screen.byId("skin-shot");
  let prevented = 0;
  drop.handlers.drop({ preventDefault: () => prevented++, dataTransfer: { files: [x.file("image/png")] } });
  assert.equal(prevented, 1);
  assert.equal(x.ui._imageUrl, "blob:test/1");
  x.t.paste({ clipboardData: { files: [] }, preventDefault: () => prevented++ });
  assert.equal(prevented, 1, "画像でなければ何もしない");
  x.t.paste({ clipboardData: { files: [x.file("image/png")] }, preventDefault: () => prevented++ });
  assert.equal(prevented, 2);
  assert.equal(x.ui._imageUrl, "blob:test/2");
});

test("スクショは保存しない: localStorage・IndexedDB・Cache・Service Worker・FileReader を使わない。保存データは記録の項目だけ", () => {
  const code = read("js/ui-skin.js").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|caches\b|STORAGE_KEY|\.setItem\(|FileReader|readAsDataURL|toDataURL|serviceWorker/);
  assert.match(code, /URL\.createObjectURL/);
  assert.match(code, /URL\.revokeObjectURL/);
  const sw = read("service-worker.js");
  assert.doesNotMatch(sw, /skin|blob:|createObjectURL/i, "Service Worker に画像・肌の処理を入れない");
  const x = setup();
  x.show("input");
  x.env.ls.setCalls.length = 0;
  x.ui._takeFile(x.file("image/png"));
  x.fill({ total: "70" });
  x.press("[data-skin-save]");
  assert.deepEqual([...new Set(x.env.ls.setCalls)], [x.env.STORAGE_KEY], "保存先は本体のキーだけ");
  assert.doesNotMatch(x.env.ls.map.get(x.env.STORAGE_KEY), /blob:/);
});

// ---------- 一覧 ----------

test("一覧: 件数・並べ替え・検索・季節・周期Day・フェーズ・色分け（数値も併記）。行を開くと全項目とメモ", () => {
  const x = setup({
    cycles: regular(),
    skins: [skin({ id: 1, date: "2030-01-10", total: 72 }), skin({ id: 2, date: "2030-01-13", total: 55, memo: "夜に測定" }), skin({ id: 3, date: "2030-02-27", total: 41, skinAge: null }), skin({ id: 4, date: "2030-03-01", total: null, memo: "スコアなし" })],
  });
  x.show("list");
  assert.match(x.text(), /一覧（全4件）/);
  const order = () => [...x.screen.innerHTML.matchAll(/class="skin-date">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(order(), ["2030-03-01", "2030-02-27", "2030-01-13", "2030-01-10"]);
  const html = x.screen.innerHTML;
  assert.match(html, /tone-high">72</);
  assert.match(html, /tone-mid">55</);
  assert.match(html, /tone-low">41</);
  assert.match(html, /tone-none">—</);
  assert.match(html, /冬・Day 10・卵胞期/);
  assert.match(html, /冬・Day 13・排卵期（目安）/);
  assert.match(html, /冬・Day 2・月経期/);
  assert.match(html, /春・Day 4・月経期/);
  assert.match(html, /肌年齢 —/);
  // 並べ替え（スコア順は未入力が末尾）
  x.set("skin-sort", "high");
  assert.deepEqual(order(), ["2030-01-10", "2030-01-13", "2030-02-27", "2030-03-01"]);
  x.set("skin-sort", "low");
  assert.deepEqual(order(), ["2030-02-27", "2030-01-13", "2030-01-10", "2030-03-01"]);
  x.set("skin-sort", "old");
  assert.deepEqual(order(), ["2030-01-10", "2030-01-13", "2030-02-27", "2030-03-01"]);
  // 検索（日付・メモ）
  x.set("skin-query", "夜");
  assert.deepEqual(order(), ["2030-01-13"]);
  assert.match(x.text(), /一覧（1件／全4件）/);
  x.set("skin-query", "2030-03");
  assert.deepEqual(order(), ["2030-03-01"]);
  x.set("skin-query", "ない言葉");
  assert.match(x.text(), /一致する記録がありません/);
  x.set("skin-query", "");
  assert.match(x.screen.innerHTML, /ⓘ 季節の分け方/);
  // 行を押すと詳細画面（v36.6）
  assert.doesNotMatch(x.screen.innerHTML, /skin-detail/);
  x.row(1).click();
  assert.equal(x.ui._view, "detail");
  const detail = x.text();
  for (const s of ["シミ 68", "シワ 74", "キメ 70", "水分 66", "くすみ 71", "毛穴 63", "弾力 75", "下顔ハリ 69", "上顔ハリ 73", "メモ：架空のメモ"]) assert.ok(detail.includes(s), s);
  assert.ok(x.screen.querySelectorAll("[data-skin-edit]").length === 1 && x.screen.querySelectorAll("[data-skin-del]").length === 1);
});

test("一覧: 手で直した周期Day・フェーズは、その値を表示する", () => {
  const x = setup({ cycles: regular(), skins: [skin({ id: 1, date: "2030-01-10", override: { cycleDay: 20, phase: null } }), skin({ id: 2, date: "2030-01-12", override: { cycleDay: null, phase: "luteal-late" } })] });
  x.show("list");
  assert.match(x.screen.innerHTML, /冬・Day 20・黄体前期/);
  assert.match(x.screen.innerHTML, /冬・Day 12・黄体後期/);
});

test("編集: 開いた時点の記録を入力欄に出し、変えた内容で直す。手で直した値も戻せる（自動に戻す）", () => {
  const x = setup({ cycles: regular(), skins: [skin({ id: 1, date: "2030-01-10", override: { cycleDay: 20, phase: "luteal-early" } }), skin({ id: 2, date: "2030-01-10", total: 60 })] });
  x.show("list");
  x.row(1).click();
  x.press("[data-skin-edit]");
  assert.equal(x.ui._view, "input");
  assert.match(x.text(), /肌の記録を直す/);
  assert.equal(x.val("skin-v-total"), "72");
  assert.equal(x.val("skin-date"), "2030-01-10");
  assert.equal(x.val("skin-ov-day"), "20");
  assert.equal(x.val("skin-ov-phase"), "luteal-early");
  assert.equal(x.screen.byId("skin-ov-box").hidden, false);
  assert.equal(x.screen.querySelectorAll("[data-skin-clear]").length, 0);
  assert.match(x.screen.byId("skin-sameday").textContent || x.ui.sameDayText(x.s, "2030-01-10", 1), /ほかに1件/);
  x.fill({ total: "80" });
  x.press("[data-skin-ov-reset]");
  x.press("[data-skin-save]");
  const e = x.s.skinEntries.find((r) => r.id === 1);
  assert.deepEqual([e.total, e.override, e.source, e.createdAt], [80, null, "app", AT]);
  assert.notEqual(e.updatedAt, AT);
  assert.equal(x.s.skinEntries.length, 2, "ほかの記録は変わらない");
  assert.equal(x.ui._view, "detail");
  assert.match(x.text(), /の肌の記録を更新しました/);
  assert.equal(x.ui._editing, null);
});

test("編集: 変更なしは「変更はありません」。保存に失敗したら元に戻る。やめることもできる", () => {
  const x = setup({ skins: [skin()] });
  x.show("list");
  x.row(1).click();
  x.press("[data-skin-edit]");
  x.press("[data-skin-save]");
  assert.match(x.text(), /変更はありません/);
  x.press("[data-skin-edit]"); // 詳細に戻っている
  const before = JSON.stringify(x.s);
  x.fill({ total: "10" });
  x.env.ls.failAllSet = true;
  x.press("[data-skin-save]");
  assert.equal(JSON.stringify(x.s), before);
  assert.match(x.screen.byId("skin-error").textContent, /保存できませんでした/);
  x.env.ls.failAllSet = false;
  x.press("[data-skin-cancel-edit]");
  assert.equal(x.ui._editing, null);
  assert.equal(x.ui._view, "detail");
  assert.equal(JSON.stringify(x.s), before);
});

test("削除: 確認つき。やめれば何も消えず、削除すると開いた時点の記録だけが消える", () => {
  const x = setup({ skins: [skin({ id: 1 }), skin({ id: 2, date: "2030-02-11", total: 55 })] });
  x.show("list");
  x.row(1).click();
  x.press("[data-skin-del]");
  assert.equal(x.t.modalOpen, true);
  assert.match(x.modal.innerHTML, /この肌の記録を削除します/);
  assert.match(x.modal.innerHTML, /元に戻せません/);
  assert.equal(x.s.skinEntries.length, 2, "確認の前は消えない");
  x.modal.byId("skin-del-ok").click();
  assert.equal(x.s.skinEntries.length, 1);
  assert.equal(x.s.skinEntries[0].id, 2);
  assert.equal(x.stored().skinEntries.length, 1);
  assert.match(x.text(), /の記録を削除しました/);
  // 保存に失敗したら消えない
  x.row(2).click();
  x.press("[data-skin-del]");
  x.env.ls.failAllSet = true;
  x.modal.byId("skin-del-ok").click();
  assert.equal(x.s.skinEntries.length, 1);
  assert.match(x.text(), /保存できませんでした/);
});

test("表示する文字列は escape する（メモ・検索語に HTML があっても、そのまま出ない）", () => {
  const x = setup({ skins: [skin({ memo: '<img src=x onerror="alert(1)">' })] });
  x.show("list");
  x.row(1).click();
  assert.doesNotMatch(x.screen.innerHTML, /<img src=x/);
  assert.match(x.screen.innerHTML, /&lt;img src=x/);
  x.press("[data-skin-list-back]");
  x.set("skin-query", '"><script>');
  assert.doesNotMatch(x.screen.innerHTML, /<script>/);
});

test("書体・配色: 解星デコール1ファミリーのまま。肌の画面は記録タブと同じ背景・見出し色を使う", () => {
  const css = read("css/style.css");
  assert.match(css, /html:has\(\[data-screen="skin"\]:not\(\[hidden\]\)\) body \{\s*background: var\(--tab-page-bg\);/);
  assert.match(css, /\[data-screen="skin"\] \.card-title,/);
  const skinCss = css.slice(css.indexOf("肌の記録（v36.4）"));
  assert.doesNotMatch(skinCss, /font-family\s*:\s*(?!inherit|var\(--font)/, "新しい書体を足さない");
});

test("m1: カードから「記録する」で開いたときは、前回の「直す」途中の状態を引き継がない", () => {
  const x = setup({ skins: [skin()] });
  x.show("list");
  x.row(1).click();
  x.press("[data-skin-edit]");
  assert.ok(x.ui._editing);
  assert.equal(x.val("skin-v-total"), "72");
  x.renderCard();
  x.press('[data-skin-open="input"]', x.card);
  assert.equal(x.ui._editing, null);
  assert.equal(x.ui._draft, null);
  x.ui.renderScreen(x.s);
  assert.equal(x.val("skin-v-total"), "", "編集中の値が残らない");
  assert.match(x.text(), /肌を記録/);
  x.fill({ total: "55" });
  x.press("[data-skin-save]");
  assert.equal(x.s.skinEntries.length, 2, "直さずに、新しい1件として追加される");
  assert.equal(x.s.skinEntries[0].total, 72);
});

test("R2: 項目が欠けた記録（古い移行データなど）でも、画面に undefined を出さない", () => {
  const broken = skin();
  delete broken.shiwa;
  delete broken.total;
  const x = setup({ skins: [broken] });
  x.renderCard();
  assert.doesNotMatch(x.card.innerHTML, /undefined/);
  assert.match(x.text(x.card), /肌スコア —/);
  x.show("list");
  assert.match(x.screen.innerHTML, /tone-none">—</);
  x.row(1).click();
  assert.doesNotMatch(x.screen.innerHTML, /undefined/);
  assert.match(x.text(), /肌スコア —/);
});

test("R1 画面: 未来日の記録は一覧に未来と分かる表示で出る。メモだけ直して保存でき、最新には出ない", () => {
  const x = setup({ cycles: regular(), skins: [skin({ id: 1, date: "2030-04-10" }), skin({ id: 2, date: "2030-05-02", total: 66, memo: "" })] });
  x.renderCard();
  assert.match(x.text(x.card), /最新：2030-04-10/);
  x.show("list");
  assert.match(x.screen.innerHTML, /春・未来の日付（分析に含めません）/);
  assert.match(x.screen.innerHTML, /春・Day 16・黄体前期/);
  x.row(2).click();
  x.press("[data-skin-edit]");
  assert.match(x.screen.innerHTML, /未来の日付のため、周期は表示しません/);
  assert.match(x.screen.innerHTML, /周期 Day —・不明/);
  x.set("skin-memo", "メモだけ直す");
  x.press("[data-skin-save]");
  const e = x.s.skinEntries.find((r) => r.id === 2);
  assert.deepEqual([e.date, e.memo, e.total], ["2030-05-02", "メモだけ直す", 66]);
  assert.match(x.text(), /更新しました/);
});

test("R-B: 未来日の記録だけのとき、カードは「まだ記録がありません」を出さず、一覧ボタンを出す。最新は出さない", () => {
  const x = setup({ skins: [skin({ id: 1, date: "2030-05-02" })] });
  x.renderCard();
  assert.doesNotMatch(x.text(x.card), /まだ記録がありません/);
  assert.match(x.text(x.card), /分析に含める記録はまだありません/);
  assert.doesNotMatch(x.text(x.card), /最新：/);
  assert.equal(x.card.querySelectorAll('[data-skin-open="list"]').length, 1);
  assert.equal(x.card.querySelectorAll('[data-skin-open="input"]').length, 1);
  // 全く無いときは従来どおり
  const none = setup();
  none.renderCard();
  assert.match(none.text(none.card), /まだ記録がありません/);
  assert.equal(none.card.querySelectorAll('[data-skin-open="list"]').length, 0);
});

test("未来日の手入力: 一覧は原値を示し、分析に使わないと伝える。過去の手入力は従来どおり表示する", () => {
  const x = setup({ cycles: regular(), skins: [skin({ id: 1, date: "2030-04-10", override: { cycleDay: null, phase: "ovulation" } }), skin({ id: 2, date: "2030-05-02", override: { cycleDay: 9, phase: "luteal-late" } })] });
  x.show("list");
  assert.match(x.screen.innerHTML, /春・Day 16・排卵期（目安）/);
  assert.match(x.screen.innerHTML, /春・未来の日付（分析に含めません）/);
  x.row(2).click();
  assert.match(x.screen.innerHTML, /手で入れた値（Day 9・黄体後期）は保存してありますが、未来の日付のため分析には使いません/);
  assert.doesNotMatch(x.screen.innerHTML, /周期Day・フェーズは、手で直した値を表示しています/);
  x.press("[data-skin-list-back]");
  x.row(1).click();
  assert.match(x.screen.innerHTML, /周期Day・フェーズは、手で直した値を表示しています/);
  assert.match(x.screen.innerHTML, /春・Day 16・排卵期（目安）/);
});

test("schema 10 の案内: 設定画面に、短い主表示と ⓘ の詳細。HOME には出さず、保存先も増やさない", () => {
  const html = read("index.html");
  const settings = html.slice(html.indexOf('<section data-screen="settings"'), html.indexOf("</section>\n\n  <!-- 肌の画面"));
  assert.match(settings, /id="schema-note"/);
  const main = settings.slice(settings.indexOf('id="schema-note"'), settings.indexOf("<details", settings.indexOf('id="schema-note"')));
  assert.match(main, /記録の形式が新しくなりました（v10）。以前のバージョンには戻せません。/);
  assert.doesNotMatch(main, /読み取り専用|更新の案内|Google Sheets|バックアップ/, "詳しい説明は主表示に出さない");
  const details = settings.slice(settings.indexOf("<details", settings.indexOf('id="schema-note"')));
  assert.match(details, /ⓘ くわしく/);
  for (const w of ["更新の案内だけ", "ほかの端末", "Google Sheets", "バックアップ"]) assert.ok(details.includes(w), w);
  assert.doesNotMatch(details, /!|必ず|危険|失われ/, "煽らない");
  const home = html.slice(html.indexOf('data-screen="home"'), html.indexOf('data-screen="records"') > 0 ? html.indexOf('data-screen="records"') : undefined);
  assert.doesNotMatch(home, /schema-note/);
  assert.equal([...html.matchAll(/id="schema-note"/g)].length, 1);
  // 静的な説明だけ: JS・保存キーを足さない
  assert.doesNotMatch(read("js/ui-update.js"), /schema-note|schema10Seen/);
});

// ---------- 更新の前の「入力中」判定（v36.6） ----------

function guard(x) {
  for (const f of ["update-logic.js", "ui-update.js"]) vm.runInContext(read("js/" + f), x.env.ctx, { filename: f });
  const UI = x.env.get("AppUpdateUI");
  const doc = {
    getElementById: () => null,
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () =>
      x.screen
        .all()
        .filter((el) => ["input", "textarea", "select"].includes(el.tag) && el.attrs.type !== "file" && "data-skin-value" in el.attrs)
        .map((el) => ({ tagName: el.tag.toUpperCase(), type: el.attrs.type || "text", value: el.value, defaultValue: el.attrs.value || "", options: [], multiple: false, hasAttribute: (n) => n in el.attrs })),
  };
  return { dirty: () => UI.hasUnsavedInput(doc), doc };
}
const go = (x, view) => x.press(`[data-skin-tab="${view}"]`);

test("更新の判定: 開いただけ・日付だけの変更は「入力中」にしない。値・メモ・手直しは、一覧やほかの画面へ移っても「入力中」", () => {
  const x = setup({ cycles: regular(), skins: [skin()] });
  const g = guard(x);
  x.show("input");
  assert.equal(g.dirty(), false);
  x.set("skin-date", "2030-01-11");
  assert.equal(g.dirty(), false, "日付だけの下書きは引き継がないので数えない");
  for (const [id, v] of [["skin-v-total", "70"], ["skin-memo", "架空"], ["skin-ov-day", "5"], ["skin-ov-phase", "follicular"]]) {
    const y = setup({ cycles: regular(), skins: [skin()] });
    const gy = guard(y);
    y.show("input");
    y.set(id, v);
    assert.equal(gy.dirty(), true, id);
    go(y, "list");
    assert.equal(gy.dirty(), true, id + "（一覧）");
    y.ui.leave();
    assert.equal(gy.dirty(), true, id + "（ほかの画面）");
  }
  go(x, "list");
  assert.equal(g.dirty(), false);
});

test("更新の判定: 「直す」は、開いたままなら「入力中」にしない。値や日付を変えたら「入力中」。置いてある新しい下書きも数える", () => {
  const x = setup({ cycles: regular(), skins: [skin()] });
  const g = guard(x);
  const edit = () => {
    x.show("list");
    x.row(1).click();
    x.press("[data-skin-edit]");
  };
  edit();
  assert.equal(g.dirty(), false);
  x.set("skin-date", "2030-02-11");
  assert.equal(g.dirty(), true, "直すときの日付の変更は、記録の変更");
  x.set("skin-date", "2030-02-10");
  assert.equal(g.dirty(), false, "元に戻せば、失うものは無い");
  x.set("skin-v-total", "80");
  go(x, "list");
  assert.equal(g.dirty(), true);
  const y = setup({ cycles: regular(), skins: [skin()] });
  const gy = guard(y);
  y.show("input");
  y.set("skin-v-total", "55");
  go(y, "list");
  y.row(1).click();
  y.press("[data-skin-edit]");
  assert.equal(gy.dirty(), true, "置いてある新しい下書き");
});

test("更新の判定: 確認で「やめる」を選ぶと、再読み込みせず、入力した内容も保存済みの記録もそのまま", async () => {
  const x = setup({ cycles: regular(), skins: [skin()] });
  const g = guard(x);
  x.show("input");
  x.set("skin-v-total", "70");
  go(x, "list");
  const before = x.env.ls.map.get(x.env.STORAGE_KEY);
  let reloads = 0;
  const L = x.env.get("UpdateLogic");
  const c = L.createController({
    current: "1.0.0",
    pageVersion: "1.0.0",
    fetchText: async () => '<meta name="app-version" content="1.0.1" />',
    isOnline: () => true,
    now: () => 1000,
    getRegistration: async () => null,
    reload: () => reloads++,
    session: { getItem: () => null, setItem() {}, removeItem() {} },
    isEditing: g.dirty,
    setTimeout: () => 0,
    clearTimeout: () => {},
    onChange: () => {},
  });
  await c.apply();
  assert.equal(c.view().phase, "confirm");
  c.cancelConfirm();
  assert.equal(c.view().phase, null);
  assert.equal(reloads, 0);
  go(x, "input");
  assert.equal(x.val("skin-v-total"), "70");
  assert.equal(x.env.ls.map.get(x.env.STORAGE_KEY), before);
});
