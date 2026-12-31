// v35.4: オフラインの照合ツール（tools/sheets-check.html）。アプリと同じ規則で組み立てられること。すべてダミー。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const nodeCrypto = require("node:crypto");
const { sampleState, clone } = require("./helpers");
const { setupClient, readable, loadAppsScript, SNAPSHOT_HEADER, LOG_HEADER, ROOT } = require("./sheets-helpers");

const html = fs.readFileSync(path.join(ROOT, "tools", "sheets-check.html"), "utf8");

function loadTool() {
  const ctx = vm.createContext({ crypto: nodeCrypto.webcrypto, TextEncoder });
  vm.runInContext(html.match(/<script id="tool">([\s\S]*?)<\/script>/)[1], ctx);
  return vm.runInContext("SheetsCheck", ctx);
}

const cell = (v) => {
  const s = String(v === undefined ? "" : v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (header, rows) => [header, ...rows].map((r) => header.map((_, i) => cell(r[i])).join(",")).join("\r\n");

async function uploaded() {
  const c = setupClient();
  const gs = loadAppsScript();
  c.net.impl = async (_u, o) => readable(gs.post(o.body));
  const s = sampleState(c.env);
  s.dailyRecords[0].comment = 'カンマ, 引用符 " と\n改行 =SUM(A1) 🌿';
  c.env.ls.map.set(c.env.STORAGE_KEY, JSON.stringify(s));
  assert.equal((await c.S.flush()).confirmed, true);
  return { c, gs, s, snapshot: csv(SNAPSHOT_HEADER, gs.snapshot.dataRows()), log: csv(LOG_HEADER, gs.log.dataRows()) };
}

test("照合ツール: アップロードした内容と一致し、出力したJSONはアプリで復元できる", async () => {
  const { c, s, snapshot, log } = await uploaded();
  const tool = loadTool();
  const r = await tool.check(snapshot, "﻿" + log);
  assert.ok(r.matched);
  assert.equal(r.matched.latest, true);
  assert.equal(r.schemaVersion, 11);
  const parsed = c.env.Backup.parse(r.json, clone(s));
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.equal(c.S.canonicalJSON(JSON.parse(r.json).state), c.S.canonicalJSON(s));
  assert.deepEqual(JSON.parse(r.json).counts, clone(c.env.Backup.counts(s)));
  assert.deepEqual(Array.from(tool.COUNT_KEYS), Array.from(c.env.Backup.COUNT_KEYS), "件数の項目はアプリと同じ");
});

test("照合ツール: 1文字でも違えば一致とせず、JSONを出さない。形式が違うCSVは断る", async () => {
  const { gs, snapshot, log } = await uploaded();
  const tool = loadTool();
  assert.ok(snapshot.includes("67.3"));
  const r = await tool.check(snapshot.replace("67.3", "67.4"), log);
  assert.equal(r.matched, null);
  assert.equal(r.json, null);
  await assert.rejects(tool.check(log, snapshot), /列がありません/);
  await assert.rejects(tool.check(csv(SNAPSHOT_HEADER, gs.snapshot.dataRows().slice(1)), log), /schemaVersion|欠けて/);
});

test("照合ツール: 通信できない指定（CSP）を持ち、外部の読み込み・送信の処理が無い", () => {
  assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
  assert.doesNotMatch(html, /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|<link |src=|localStorage/);
});
