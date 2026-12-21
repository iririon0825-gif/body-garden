// 公開前の必須テスト: 新旧のファイルが混ざらないこと（版番号・?t=・キャッシュの整合）。
// 混ざると、v9 の復元で新しい項目が捨てられるなど、データが失われうる。
// 基準は「公開中の版」= origin/main。毎回 git から読むので、基準が古いまま合格することはない。
// git や origin/main が使えない場合は、飛ばさずに失敗する。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const BASE = "origin/main";
const git = (...args) => execFileSync("git", args, { cwd: ROOT, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
git("rev-parse", "--verify", BASE);

const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const publishedFiles = new Set(git("ls-tree", "-r", "--name-only", BASE).toString("utf8").split("\n"));
const published = (f) => (publishedFiles.has(f) ? git("show", `${BASE}:${f}`) : null);
const comparable = (f, buf) => (/\.(js|css|html|json)$/.test(f) ? Buffer.from(buf.toString("utf8").replace(/\r\n/g, "\n")) : buf);
const differs = (f) => !publishedFiles.has(f) || !comparable(f, published(f)).equals(comparable(f, fs.readFileSync(path.join(ROOT, f))));

const assets = (html) => [...html.matchAll(/(?:src|href)="((?:js|css)\/[^"]+)"/g)].map((m) => m[1]);
const tMap = (urls) => new Map(urls.map((u) => [u.split("?")[0], u.match(/\?t=(\d+)$/)]));
const versionOf = (html) => html.match(/<meta name="app-version" content="([\d.]+)"/)[1];

const html = read("index.html");
const refs = assets(html);
const byFile = tMap(refs);
const version = versionOf(html);
const releasedHtml = published("index.html").toString("utf8");
const releasedT = tMap(assets(releasedHtml));
const releasedVersion = versionOf(releasedHtml);

const sw = read("service-worker.js");
const ctx = vm.createContext({});
vm.runInContext(read("js/update-logic.js"), ctx);
const UpdateLogic = vm.runInContext("UpdateLogic", ctx);
const staticUrls = vm.runInContext(sw.match(/const STATIC_URLS = (\[[\s\S]*?\n\]);/)[1], ctx);

// 利用者の端末に配られるファイル全部
const delivered = [...new Set(["index.html", "service-worker.js", ...staticUrls.filter((u) => u !== "./"), ...byFile.keys()])];
const changed = delivered.filter(differs);

test("読み込むすべての js/css に ?t= があり、js/ のファイルはすべて1回だけ読み込まれる", () => {
  for (const [f, t] of byFile) assert.ok(t, `${f} に ?t= が無い`);
  assert.equal(refs.length, byFile.size, "同じファイルを2回読み込んでいない");
  for (const f of fs.readdirSync(path.join(ROOT, "js"))) assert.ok(byFile.has(`js/${f}`), `js/${f} が index.html に無い`);
});

test("公開中の版から内容が変わったファイルは、?t= が上がっている", () => {
  for (const [f, t] of byFile) {
    const before = releasedT.get(f);
    if (!before) continue;
    if (!differs(f)) assert.ok(Number(t[1]) >= Number(before[1]), `${f} の ?t= が下がっている`);
    else assert.ok(Number(t[1]) > Number(before[1]), `${f} は内容が変わったのに ?t=${t[1]} のまま（公開中は ${before[1]}）`);
  }
});

test("配るファイルが1つでも変わっていれば版番号が上がり、画面・更新判定・キャッシュの版がそろう", () => {
  if (changed.length) assert.equal(UpdateLogic.compare(version, releasedVersion), 1, `版番号 ${version} が公開中の ${releasedVersion} より新しくない（変更: ${changed.join(", ")}）`);
  assert.match(read("js/update-logic.js"), new RegExp(`const APP_VERSION = "${version.replace(/\./g, "\\.")}";`));
  assert.match(sw, new RegExp(`const CACHE_VERSION = "body-garden-v${version.replace(/\./g, "\\.")}";`));
});

test("Service Worker は、index.html の ?t= 付きの URL をそのまま事前キャッシュする", () => {
  const pattern = sw.match(/html\.matchAll\((\/.+\/g)\)/);
  assert.ok(pattern, "事前キャッシュの一覧は index.html から読み取る");
  const urls = [...html.matchAll(vm.runInContext(pattern[1], ctx))].map((m) => m[1]);
  assert.deepEqual(urls, refs);
  assert.doesNotMatch(sw, /ignoreSearch\s*:\s*true/, "?t= を無視した照合をしない");
});
