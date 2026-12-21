// v35.4: HOME の知らせ。異常のときだけ出る／閉じても同期の保護は変わらない／新しい異常はあらためて知らせる。通信しない。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { sampleState, clone } = require("./helpers");
const { setupClient, readable, loadAppsScript, ROOT } = require("./sheets-helpers");

const lf = (s) => s.replace(/\r\n/g, "\n");
const read = (f) => lf(fs.readFileSync(path.join(ROOT, f), "utf8"));

function device(gs) {
  const c = setupClient();
  const S = c.S;
  for (const f of ["ui-sheets-sync.js", "ui-home-notice.js"]) vm.runInContext(read(`js/${f}`), c.env.ctx, { filename: f });
  c.env.ctx.escapeHtml = (v) => String(v);
  // 実際の localStorage にある length / key(i)
  Object.defineProperty(c.env.ls, "length", { get: () => c.env.ls.map.size, configurable: true });
  c.env.ls.key = (i) => [...c.env.ls.map.keys()][i] ?? null;
  c.N = c.env.get("HomeNotice");
  c.ui = c.env.get("SheetsSyncUI");
  c.clock.t = Date.now() - 6 * 60 * 60 * 1000;
  c.tick = (m = 1) => (c.clock.t += m * 60000);
  c.net.impl = async (_u, o) => readable(gs.post(o.body));
  c.saveFlush = async (s) => {
    c.tick();
    c.env.ls.map.set(c.env.STORAGE_KEY, JSON.stringify(s));
    S._onSaved();
    await S._stamping;
    return S.flush();
  };
  c.texts = () => Array.from(c.N.items(), (n) => n.text);
  return c;
}
const add = (s, date) => {
  const n = clone(s);
  n.dailyRecords.push({ date, weight: 65, comment: "" });
  return n;
};

// 端末Aの内容がある所へ、知らない端末Bが送って断られた状態
async function conflicted() {
  const gs = loadAppsScript();
  const a = device(gs);
  const b = device(gs);
  const s0 = sampleState(a.env);
  await a.saveFlush(s0);
  b.clock.t = a.clock.t;
  await b.saveFlush(add(s0, "2026-10-09"));
  return { gs, a, b, s0 };
}

test("正常なときは、知らせを何も出さない", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  assert.deepEqual(a.texts(), []);
  await a.saveFlush(sampleState(a.env));
  assert.deepEqual(a.texts(), []);
});

test("競合すると「バックアップが止まっています」を出す。閉じても、保護と自動送信の停止は変わらない", async () => {
  const { gs, b, s0 } = await conflicted();
  assert.deepEqual(b.texts(), ["Google Sheetsへのバックアップが止まっています"]);
  const before = JSON.stringify(gs.snapshot.rows);
  const conflict = b.env.ls.getItem(b.S.META.conflict);
  const base = b.env.ls.getItem(b.S.META.base);
  const sent = b.fetches.length;
  b.N.dismiss("backup");
  assert.deepEqual(b.texts(), []);
  assert.equal(b.env.ls.getItem(b.S.META.conflict), conflict);
  assert.equal(b.env.ls.getItem(b.S.META.base), base);
  assert.equal(b.S.status().record, "conflict", "設定画面には、異常が残る");
  assert.match(b.ui.conflictHtml(b.S.status(), s0), /HOMEの知らせは閉じています/);
  assert.equal((await b.saveFlush(add(s0, "2026-10-10"))).skipped, "conflict", "自動では送らない");
  assert.equal(b.fetches.length, sent);
  assert.equal(JSON.stringify(gs.snapshot.rows), before);
});

test("同じ異常は出し直さず、Sheets の内容が変わった競合・解決後の新しい競合は、あらためて知らせる", async () => {
  const { a, b, s0 } = await conflicted();
  b.N.dismiss("backup");
  b.tick();
  await b.S.sendNow();
  assert.deepEqual(b.texts(), [], "同じ相手の内容なら、閉じたまま");
  a.tick(5);
  await a.saveFlush(add(s0, "2026-10-11"));
  await b.S.sendNow();
  assert.equal(b.texts().length, 1, "Sheets の内容が変わった");
  b.N.dismiss("backup");
  assert.equal((await b.S.replaceRemote(b.S.conflictInfo().replaceToken)).confirmed, true);
  assert.deepEqual(b.texts(), []);
  assert.equal(b.env.ls.getItem(b.S.META.noticeSeen), null);
  a.tick(30);
  assert.equal((await a.saveFlush(add(s0, "2026-10-12"))).serverError, "base_mismatch");
  assert.equal(a.texts().length, 1);
});

test("版の下限の管理設定が壊れたときも、知らせを出して閉じられる", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s0 = sampleState(a.env);
  await a.saveFlush(s0);
  gs.props.BG_SCHEMA_FLOOR = "abc";
  await a.saveFlush(add(s0, "2026-10-02"));
  assert.deepEqual(a.texts(), ["Google Sheetsへのバックアップが止まっています"]);
  assert.match(a.ui.conflictHtml(a.S.status(), s0), /管理する人の対応が必要です[\s\S]*sheets-notice-seen/);
  a.N.dismiss("backup");
  assert.deepEqual(a.texts(), []);
});

test("自動バックアップを使っていないときは、同期の知らせを出さない", async () => {
  const { b } = await conflicted();
  b.S.setEnabled(false);
  assert.deepEqual(b.texts(), []);
});

test("保存データを読み込めなかったときは知らせる。閉じても控えと説明は残り、新しい控えはあらためて知らせる", () => {
  const a = device(loadAppsScript());
  a.env.ls.map.set(a.env.STORAGE_KEY, "{broken");
  a.env.Storage.load();
  assert.deepEqual(a.texts(), ["保存データを読み込めず、初期状態で開きました"]);
  assert.match(a.N.dataDetailHtml(), /data-notice-seen/);
  const keys = [...a.env.ls.map.keys()].filter((k) => k.includes(".corrupted."));
  const state = a.env.ls.getItem(a.env.STORAGE_KEY);
  a.N.dismiss("data");
  assert.deepEqual(a.texts(), []);
  assert.match(a.N.dataDetailHtml(), /読み込めなかったことがあります[\s\S]*HOMEの知らせは閉じています/);
  assert.equal(a.env.ls.getItem(a.env.STORAGE_KEY), state);
  assert.deepEqual([...a.env.ls.map.keys()].filter((k) => k.includes(".corrupted.")), keys);
  a.env.ls.map.set(`${a.env.STORAGE_KEY}.corrupted.${Date.now() + 1000}`, "{again");
  assert.equal(a.texts().length, 1);
});

test("HOME の描画の最後に知らせを描き直し、index.html は app.js より前に読み込む。CSS は知らせ専用の規則だけを足す", () => {
  assert.match(read("js/ui.js"), /CycleHomeUI\.bindCard\(this\.state\);\n\s*if \(typeof HomeNotice !== "undefined"\) HomeNotice\.update\(\);/);
  const html = read("index.html");
  assert.ok(html.indexOf("js/ui-home-notice.js?t=1") > 0 && html.indexOf("js/ui-home-notice.js") < html.indexOf("js/app.js"));
  const css = read("css/style.css");
  const start = css.indexOf("v35.4：異常があるときだけ出る");
  const next = css.indexOf("/* ============", start);
  const block = css.slice(start, next < 0 ? undefined : next);
  for (const m of block.matchAll(/^([^{}\n\/][^{}\n]*)\{/gm)) assert.match(m[1], /^\.home-notice/, m[1]);
});
