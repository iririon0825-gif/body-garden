// v35.3: 確認画面の操作、「直す」、履歴の「予定に戻す」、同期（モックのみ）、版番号と読み込み。
// DOM は最小の代役。通信は sheets-helpers の偽の fetch と偽のサーバーだけ（実際の Google には一切つながない）
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadEnv } = require("./helpers");
const { setupClient, loadAppsScript, readable } = require("./sheets-helpers");
const { loadDoneUi, todayState, done, core, admin, clone } = require("./injection-done-helpers");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");

// ---------- 確認画面（DOM の代役） ----------

function fakeDom(ui) {
  let modal = "";
  const els = new Map();
  const node = (id) => ({
    id, innerHTML: "", textContent: "", value: "", disabled: false, checked: false, dataset: {}, attrs: {}, handlers: {},
    addEventListener(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); },
    setAttribute(k, v) { this.attrs[k] = v; },
    fire(type) { (this.handlers[type] || []).forEach((fn) => fn({ target: this })); },
    querySelectorAll(sel) {
      const attr = sel === "[data-dose]" ? "dose" : sel === "[data-site]" ? "site" : null;
      if (!attr) return [];
      const source = attr === "dose" ? modal : this.innerHTML;
      this._children = [...source.matchAll(new RegExp(`data-${attr}="([^"]+)"`, "g"))].map((m) => Object.assign(node(`${attr}-${m[1]}`), { dataset: { [attr]: m[1] } }));
      return this._children;
    },
    querySelector: () => null,
  });
  const has = (id) => modal.includes(`id="${id}"`) || [...els.values()].some((e) => e.innerHTML.includes(`id="${id}"`));
  ui.env.ctx.document = {
    getElementById(id) {
      if (!has(id)) return null;
      if (!els.has(id)) {
        const el = node(id);
        // チェックボックスは、注意欄を描き直すたびに作り直される
        if (id === "inj-done-notes") {
          let html = "";
          Object.defineProperty(el, "innerHTML", {
            get: () => html,
            set: (v) => {
              html = v;
              els.delete("inj-done-cdose");
              els.delete("inj-done-cint");
            },
          });
        }
        els.set(id, el);
      }
      return els.get(id);
    },
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  const UI = ui.env.get("UI");
  UI.showModal = (h) => {
    modal = h;
    els.clear();
    ui.calls.modal.push(h);
  };
  return { el: (id) => ui.env.ctx.document.getElementById(id), modal: () => modal };
}

function sheet(opts) {
  const env = loadEnv();
  const ui = loadDoneUi(env);
  const s = todayState(env, opts);
  env.get("UI").state = s;
  const dom = fakeDom(ui);
  ui.Done._openSheet(s);
  return { env, ui, s, dom };
}

test("確認画面: 通常は用量を見出しに出し、部位は未選択。「記録する」で記録して閉じ、HOME を描き直す", () => {
  const { ui, s, dom } = sheet();
  assert.equal(dom.el("inj-done-title").textContent, "2.5mg を記録");
  assert.match(dom.el("inj-done-summary").textContent, /今の時刻で記録（10\/14（水） 12:00）/);
  assert.doesNotMatch(dom.el("inj-done-site").innerHTML, /aria-checked="true"/);
  assert.equal(dom.el("inj-done-ok").textContent, "記録する");
  assert.equal(dom.el("inj-done-ok").disabled, false);
  assert.doesNotMatch(dom.modal(), /data-dose/);
  dom.el("inj-done-ok").fire("click");
  assert.equal(s.injections.at(-1).status, "administered");
  assert.equal(s.injections.at(-1).site, null);
  assert.equal(ui.calls.hidden, 1);
  assert.equal(ui.calls.renderHome, 1);
});

test("確認画面: 用量が未選択のときは6つを並べ、選ぶまで押せない。選ぶと確認が出て、チェックして記録できる", () => {
  const { s, dom } = sheet({ prevDose: 2.5, base: 5 });
  assert.equal(dom.el("inj-done-title").textContent, "マンジャロを記録");
  assert.equal(dom.el("inj-done-ok").disabled, true);
  assert.equal(dom.el("inj-done-ok").textContent, "用量を選んでください");
  assert.equal((dom.modal().match(/data-dose=/g) || []).length, 6);
  assert.doesNotMatch(dom.modal(), /aria-checked="true"/);
  dom.el("inj-done-ok").fire("click"); // 押せないボタンが万一届いても、記録しない
  assert.equal(s.injections.at(-1).status, "scheduled");
});

test("確認画面: 用量を選んで確認にチェックするまで記録しない", () => {
  const env = loadEnv();
  const ui = loadDoneUi(env);
  const s = todayState(env, { prevDose: 2.5, base: 5 });
  env.get("UI").state = s;
  const dom = fakeDom(ui);
  // ボタンの結び付けを捕まえてから開く
  const doc = ui.env.ctx.document;
  const get = doc.getElementById;
  let buttons = [];
  doc.getElementById = (id) => {
    const el = get(id);
    if (el && id === "inj-done-doses" && !el._wrapped) {
      el._wrapped = true;
      const q = el.querySelectorAll.bind(el);
      el.querySelectorAll = (sel) => (buttons = q(sel));
    }
    return el;
  };
  ui.Done._openSheet(s);
  buttons.find((b) => b.dataset.dose === "5").fire("click");
  assert.equal(dom.el("inj-done-title").textContent, "5mg を記録");
  assert.match(dom.el("inj-done-notes").innerHTML, /2\.5mg → 5mg/);
  assert.equal(dom.el("inj-done-ok").textContent, "確認して記録");
  assert.equal(dom.el("inj-done-ok").disabled, true);
  const box = dom.el("inj-done-cdose");
  box.checked = true;
  box.fire("change");
  assert.equal(dom.el("inj-done-ok").disabled, false);
  dom.el("inj-done-ok").fire("click");
  assert.equal(s.injections.at(-1).dose, 5);
});

test("確認画面: 保存に失敗したら閉じずに知らせ、もう一度押すと記録できる。状況が変わったら閉じて知らせる", () => {
  const { env, ui, s, dom } = sheet();
  const before = core(s);
  env.ls.failSetKeys.add(env.STORAGE_KEY);
  dom.el("inj-done-ok").fire("click");
  assert.deepEqual(core(s), before);
  assert.equal(ui.calls.hidden, 0);
  assert.match(dom.el("inj-done-notes").innerHTML, /保存できませんでした。何も変更していません。/);
  env.ls.failSetKeys.clear();
  dom.el("inj-done-ok").fire("click");
  assert.equal(s.injections.at(-1).status, "administered");

  const other = sheet();
  other.ui.advance(24 * 3600 * 1000);
  const state = core(other.s);
  other.dom.el("inj-done-ok").fire("click");
  assert.deepEqual(core(other.s), state);
  assert.equal(other.ui.calls.hidden, 1);
  assert.match(other.ui.Done.cardInnerHtml(other.s), /状況が変わったため、記録していません/);
});

test("「直す」: 同じ予定・今日・今の時刻で手動の記録画面を開く。ここでは記録しない", () => {
  const { ui, s, dom } = sheet();
  const opened = [];
  ui.Inj._openAdminister = (o) => opened.push(o);
  const before = core(s);
  dom.el("inj-done-edit").fire("click");
  assert.deepEqual(clone(opened), [{ recordId: s.injections.at(-1).id, date: "2026-10-14", time: "12:00", fromDone: true }]);
  assert.deepEqual(core(s), before);
});

test("「直す」の先（手動の記録画面）は、引き継がないことを示し、記録すると HOME も描き直す", () => {
  const src = read("js/ui-injection.js");
  assert.match(src, /if \(opts\.fromDone\) context\.push\("確認画面で選んだ用量・部位・薬剤名は引き継がれていません。/);
  assert.match(src, /if \(opts\.fromDone\) UI\.renderHome\(\);/);
});

test("手動の記録（recordId 付き）は、予定の記録を投与済みにするだけ。二重登録せず、予定の時刻を書き換えない", () => {
  const env = loadEnv();
  const ui = loadDoneUi(env);
  const s = todayState(env);
  const id = s.injections.at(-1).id;
  const r = ui.L.applyAdministration(s, { recordId: id, date: "2026-10-14", time: "11:30", dose: 2.5 }, ui.Done._now());
  assert.equal(r.ok, true);
  assert.equal(s.injections.length, 2);
  assert.equal(s.injections.at(-1).scheduledTime, "09:00");
});

// ---------- 注射タブの履歴 ----------

test("注射タブ: 「予定に戻す」は予定から作られた最新の記録の行だけ。「修正」「削除」はそのまま", () => {
  const env = loadEnv();
  const ui = loadDoneUi(env);
  const s = todayState(env);
  env.get("UI").state = s;
  assert.equal(done(ui, s).code, "OK");
  const el = { innerHTML: "" };
  env.ctx.document = { getElementById: (id) => (id === "injection-root" ? el : null), querySelectorAll: () => [], querySelector: () => null };
  require("node:vm").runInContext(read("js/ui-stock.js"), env.ctx);
  env.get("StockUI")._now = ui.Done._now;
  ui.Inj.render(s);
  const ids = [...el.innerHTML.matchAll(/data-inj-revert="(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(ids, [s.injections.at(-1).id]);
  assert.equal((el.innerHTML.match(/data-inj-edit=/g) || []).length, 2);
  assert.equal((el.innerHTML.match(/data-inj-delete=/g) || []).length, 2);
});

// ---------- 同期（モックのみ） ----------

function syncSetup() {
  const c = setupClient();
  const ui = loadDoneUi(c.env);
  const s = todayState(c.env);
  c.env.get("UI").state = s;
  c.S.init();
  const pending = () => c.active().filter((t) => t.ms === 2000);
  return { c, ui, s, pending };
}
const bodyOf = (f) => JSON.parse(f.opts.body);
const sentCore = (body) => {
  const value = (key) => {
    const rows = body.rows.filter((r) => r.key === key);
    return JSON.parse(rows.map((r) => r.json_chunk).join(""));
  };
  return { injections: value("injections"), injectionSchedule: value("injectionSchedule") };
};

test("同期: DONE! の直後（2秒以内）に Undo すると、予約は1つで、送る内容は DONE! の前", async () => {
  const { c, ui, s, pending } = syncSetup();
  const before = core(s);
  assert.equal(done(ui, s).code, "OK");
  ui.advance(1500);
  ui.Done.undo(s);
  assert.equal(pending().length, 1);
  assert.equal((await c.S.flush()).ok, true);
  assert.equal(c.fetches.length, 1);
  assert.deepEqual(sentCore(bodyOf(c.fetches[0])), before);
});

test("同期: 送信中に Undo しても、新しい世代で送り直す。遅れて届いた古い内容は、サーバーが受け付けない", async () => {
  const { c, ui, s } = syncSetup();
  const before = core(s);
  let release;
  c.net.impl = () => new Promise((resolve) => (release = () => resolve(readable({ ok: true }))));
  assert.equal(done(ui, s).code, "OK");
  const first = c.S.flush();
  while (!release) await new Promise((r) => setImmediate(r));
  c.clock.t += 1500;
  ui.advance(1500);
  ui.Done.undo(s);
  release();
  await first;
  c.net.impl = async () => readable({ ok: true });
  assert.equal((await c.S.flush()).ok, true);
  const [a, b] = c.fetches.map(bodyOf);
  assert.notDeepEqual(sentCore(a), before);
  assert.deepEqual(sentCore(b), before);
  assert.ok(Date.parse(b.snapshotCreatedAt) > Date.parse(a.snapshotCreatedAt));
  assert.equal(b.schemaVersion, a.schemaVersion);
  assert.deepEqual(Object.keys(b), Object.keys(a), "送る形式は変わらない");

  const server = loadAppsScript();
  assert.equal(server.post(b).ok, true);
  const stored = JSON.stringify(server.snapshot.rows);
  assert.equal(server.post(a).error, "base_mismatch"); // v35.4: 送った端末が知らない内容は、世代を見る前に断る
  assert.equal(JSON.stringify(server.snapshot.rows), stored);
});

test("同期: 「予定に戻す」の結果も、同じ経路で新しい世代として送る", async () => {
  const { c, ui, s } = syncSetup();
  assert.equal(done(ui, s).code, "OK");
  assert.equal((await c.S.flush()).ok, true);
  c.clock.t += 11 * 60 * 1000;
  ui.advance(11 * 60 * 1000);
  ui.Inj._revert(s.injections.at(-1).id);
  assert.equal((await c.S.flush()).ok, true);
  const [a, b] = c.fetches.map(bodyOf);
  assert.equal(sentCore(b).injections.at(-1).status, "scheduled");
  assert.deepEqual(sentCore(b), core(s));
  assert.ok(Date.parse(b.snapshotCreatedAt) > Date.parse(a.snapshotCreatedAt));
});

// ---------- 版番号・読み込み・見た目 ----------

test("版番号 35.3: 更新の判定で 35.2 より新しい。変えたファイルの ?t= を上げ、新しい JS は1回だけ読み込む", () => {
  const env = loadEnv();
  require("node:vm").runInContext(read("js/update-logic.js"), env.ctx);
  assert.equal(env.get("UpdateLogic").compare("35.3", "35.2"), 1);
  const html = read("index.html");
  for (const s of ["css/style.css?t=119", "js/ui.js?t=65", "js/injection-logic.js?t=9", "js/ui-done.js?t=3", "js/ui-injection.js?t=11", "js/ui-injection-done.js?t=2", "js/ui-cycle-home.js?t=4"]) {
    assert.equal(html.split(s).length, 2, s);
  }
  assert.ok(html.indexOf("js/ui-injection.js") < html.indexOf("js/ui-injection-done.js"));
  assert.ok(html.indexOf("js/ui-injection-done.js") < html.indexOf("js/app.js"));
  const ui = read("js/ui.js");
  assert.match(ui, /InjectionDoneUI\.cardInnerHtml\(this\.state\)/);
  assert.match(ui, /InjectionDoneUI\.bindCard\(this\.state\)/);
});

test("新しいファイルは直接保存しない。DONE! のボタンは白文字で 4.5:1 以上", () => {
  const code = read("js/ui-injection-done.js").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|STORAGE_KEY|\.setItem\(/);
  const css = read("css/style.css");
  const rule = css.match(/\.inj-done-btn \{[^}]+\}/)[0];
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const stops = rule.match(/linear-gradient\([^)]*\)/)[0].match(/#[0-9a-f]{6}/g);
  assert.equal(stops.length, 2);
  for (const c of stops) assert.ok(1.05 / (lum(c) + 0.05) >= 4.5, c);
});

// ---------- HOME のカード見出し（幅ごとの表示） ----------

test("HOME の見出し: 375px 側でも 700px 以上でも文字が出る（片方の幅専用の指定だけにしない）。月経は両方で「月経」", () => {
  const env = loadEnv();
  const ui = loadDoneUi(env);
  require("node:vm").runInContext(read("js/ui-cycle-home.js"), env.ctx);
  const card = env.get("CycleHomeUI").cardInnerHtml(todayState(env));
  const titles = [...(read("js/ui.js") + card).matchAll(/<p class="card-title"[^>]*>([\s\S]*?)<\/p>/g)].map((m) => m[1]);
  assert.ok(titles.length >= 2 && ui.Done);
  const shown = (title, hidden) => title.replace(new RegExp(`<span class="${hidden}">[^<]*</span>`, "g"), "").replace(/<[^>]+>|\$\{[^}]*\}/g, "").trim();
  for (const title of titles) {
    assert.notEqual(shown(title, "t-en"), "", `375px 側: ${title}`);
    assert.notEqual(shown(title, "t-jp"), "", `700px 以上: ${title}`);
  }
  const cycle = card.match(/<p class="card-title"[^>]*>([\s\S]*?)<\/p>/)[1];
  assert.match(shown(cycle, "t-en"), /月経/);
  assert.match(shown(cycle, "t-jp"), /月経/);
});
