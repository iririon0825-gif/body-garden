// v36.11.0：健診専用アプリへの移行の印と案内。架空データのみ
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const map = new Map();
const localStorage = { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k), key: (i) => [...map.keys()][i] ?? null, get length() { return map.size; } };
const ctx = vm.createContext({ localStorage, console, escapeHtml: (s) => String(s) });
for (const f of ["js/health-logic.js", "js/health-store.js", "js/health-backup.js", "js/ui-health.js"]) vm.runInContext(read(f), ctx);
const run = (c) => vm.runInContext(c, ctx);
const L = run("HealthLogic");
const Store = run("HealthStore");
const Backup = run("HealthBackup");
const UIH = run("HealthUI");
const NOW = new Date("2027-02-01T00:00:00Z");

test("空の端末でも、移行済みの印があれば新しく始められない", () => {
  map.clear();
  map.set(Store.MOVED_KEY, NOW.toISOString());
  Store.load();
  assert.strictEqual(Store.create("架空", NOW).ok, false);
  assert.strictEqual(map.has("bgHealth.state"), false);
});

test("URL が空の間は、案内も移行の操作も出ない", () => {
  map.clear();
  Store.load();
  assert.ok(Store.create("架空", NOW).ok);
  const url = UIH.NEW_APP_URL;
  UIH.NEW_APP_URL = "";
  assert.strictEqual(UIH.movedHtml(), "");
  assert.doesNotMatch(UIH.homeCardHtml(), /<a /);
  UIH.NEW_APP_URL = url;
});

test("案内先は専用オリジンで、キーやデータを付けない", () => {
  assert.strictEqual(UIH.NEW_APP_URL, "https://enshin-note-7k2q.github.io/");
  assert.match(UIH.homeCardHtml(), /href="https:\/\/enshin-note-7k2q\.github\.io\/"/);
});

test("移行済みの間は入力できず、書き出しと復元はできる。戻せる", () => {
  map.clear();
  Store.load();
  assert.ok(Store.create("架空", NOW).ok);
  const text = Backup.serialize(Store.data, NOW);
  map.set(Store.MOVED_KEY, NOW.toISOString());
  const raw = map.get("bgHealth.state");
  const res = Store.commit((d) => L.addExam(d, { type: "定期健診", date: "2026-11-01" }, NOW));
  assert.deepStrictEqual([res.ok, map.get("bgHealth.state")], [false, raw]);
  assert.ok(Backup.restore(Store, Backup.parse(text).data, { loss: true }).ok);
  assert.match(UIH.movedHtml(), /旧アプリに戻す/);
  assert.match(UIH.html(), /移行済みです/);
  map.delete(Store.MOVED_KEY);
  assert.ok(Store.commit((d) => L.addExam(d, { type: "定期健診", date: "2026-11-01" }, NOW)).ok);
});
