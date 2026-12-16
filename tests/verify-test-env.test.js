// v35.4: テスト環境の検証スクリプト（tests/manual/verify-test-env.js）自体を、偽のスプレッドシートで確かめる（通信しない）。
const test = require("node:test");
const assert = require("node:assert/strict");
const { run } = require("./manual/verify-test-env");
const { readable, loadAppsScript } = require("./sheets-helpers");

const KEY = "TEST-dummy-key-0000000000";
const ENDPOINT = "https://script.google.com/macros/s/TEST_DUMMY/exec";
const quiet = () => {};

test("本番と取り違えないよう、TEST- で始まらないキーでは何も送らない", async () => {
  let calls = 0;
  const transport = async () => ((calls += 1), readable({ ok: true }));
  await assert.rejects(run("after", { endpoint: ENDPOINT, key: "0123456789abcdef0123", transport, log: quiet }), /TEST-/);
  assert.equal(calls, 0);
});

test("更新前 → 更新後 → 控え作成の失敗、の3段階がすべて通る", async () => {
  const props = { BG_SYNC_KEY: KEY, SPREADSHEET_ID: "test" };
  const oldGs = loadAppsScript({ props, file: "tests/fixtures/code-v35.3.gs" });
  const serve = (gs) => async (_u, o) => readable(gs.post(o.body));
  assert.ok((await run("before", { endpoint: ENDPOINT, key: KEY, transport: serve(oldGs), log: quiet })).every((x) => x.ok));

  const gs = loadAppsScript({ props, sheets: { snapshot: oldGs.snapshot, log: oldGs.log } });
  assert.ok((await run("after", { endpoint: ENDPOINT, key: KEY, transport: serve(gs), log: quiet })).every((x) => x.ok));
  assert.equal(gs.book.copies.length, 1, "置き換え前の控えタブ");

  gs.book.failCopy = true;
  assert.ok((await run("archive-fail", { endpoint: ENDPOINT, key: KEY, transport: serve(gs), log: quiet })).every((x) => x.ok));
});
