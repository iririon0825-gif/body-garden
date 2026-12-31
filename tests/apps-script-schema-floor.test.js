// Google Sheets の受け皿: 古い版（schemaVersion）の送信で、新しいバックアップが置き換わらない

const test = require("node:test");
const assert = require("node:assert/strict");
const { sampleState, clone } = require("./helpers");
const { setupClient, loadAppsScript, CONN_KEY } = require("./sheets-helpers");

const BASE_MS = Date.now() - 60 * 60 * 1000;
const gen = (n) => new Date(BASE_MS + n * 1000).toISOString();

async function payload(c, state, at) {
  const snap = await c.S.snapshotFromRaw(JSON.stringify(state));
  return c.S.buildPayload(snap, CONN_KEY, at);
}

// v7 の形（v33 のアプリが送るもの）
function v7(c, extra = 0) {
  const s = sampleState(c.env);
  s.schemaVersion = 7;
  for (const k of ["stockProducts", "stockOrders", "stockAdjustments", "bowelEntries", "dayMarks", "placentaEntries"]) delete s[k];
  for (let i = 0; i < extra; i++) s.dailyRecords.push({ date: `2026-10-${String(2 + i).padStart(2, "0")}`, weight: 65, comment: "" });
  return s;
}
// 現行版（このアプリが送る形）
function current(c, extra = 0) {
  const s = sampleState(c.env);
  for (let i = 0; i < extra; i++) s.dailyRecords.push({ date: `2026-10-${String(2 + i).padStart(2, "0")}`, weight: 65, comment: "" });
  return s;
}
const freeze = (gs) => JSON.stringify([gs.snapshot.rows, gs.log.rows]);

test("版の下限が無い状態では v7 を受け付け、下限を記録する。v7 → 現行版の最初の更新は通る", async () => {
  const c = setupClient();
  const gs = loadAppsScript();
  assert.equal(gs.post(await payload(c, v7(c), gen(1))).ok, true);
  assert.equal(gs.props.BG_SCHEMA_FLOOR, "7");
  assert.equal(gs.post(await payload(c, v7(c, 1), gen(2))).ok, true);
  assert.equal(gs.post(await payload(c, current(c), gen(3))).ok, true);
  assert.equal(gs.props.BG_SCHEMA_FLOOR, "11");
  assert.deepEqual(gs.log.dataRows().map((r) => r[1]), [7, 7, 11]);
});

test("v8 を保存した後の v7 は、新しい世代でも拒否し、latest_snapshot と backup_log を変えない", async () => {
  const c = setupClient();
  const gs = loadAppsScript();
  assert.equal(gs.post(await payload(c, current(c), gen(1))).ok, true);
  const before = freeze(gs);
  const writes = gs.snapshot.writes;
  const r = gs.post(await payload(c, v7(c, 2), gen(99)));
  assert.deepEqual(r, { ok: false, error: "schema_downgrade" });
  assert.equal(freeze(gs), before);
  assert.equal(gs.snapshot.writes, writes);
  assert.equal(gs.calls.release, gs.calls.tryLock, "ロックの中で判定し、解放する");
});

test("下限のプロパティが無くても、シートに v8 があれば v7 を拒否する（行から読む）", async () => {
  const c = setupClient();
  const gs = loadAppsScript();
  assert.equal(gs.post(await payload(c, current(c), gen(1))).ok, true);
  delete gs.props.BG_SCHEMA_FLOOR;
  assert.equal(gs.post(await payload(c, v7(c), gen(2))).error, "schema_downgrade");
});

test("latest_snapshot の行が空になっても、下限のプロパティで v7 を拒否する", async () => {
  const c = setupClient();
  const gs = loadAppsScript();
  assert.equal(gs.post(await payload(c, current(c), gen(1))).ok, true);
  gs.snapshot.rows.length = 1;
  assert.equal(gs.post(await payload(c, v7(c), gen(2))).error, "schema_downgrade");
  assert.equal(gs.snapshot.dataRows().length, 0);
});

test("下限は書き込みの前に引き上げる（読み戻しに失敗して行が消えても、古い版が入らない）", async () => {
  const c = setupClient();
  const gs = loadAppsScript();
  assert.equal(gs.post(await payload(c, v7(c), gen(1))).ok, true);
  const original = gs.snapshot.getRange.bind(gs.snapshot);
  gs.snapshot.getRange = (r, col, nr, nc) => {
    const range = original(r, col, nr, nc);
    if (r === 2 && col === 1 && nc === 4) return { ...range, getValues: () => range.getValues().map((row) => [row[0], row[1], row[2], "changed"]) };
    return range;
  };
  assert.equal(gs.post(await payload(c, current(c), gen(2))).error, "readback_mismatch");
  gs.snapshot.getRange = original;
  assert.equal(gs.props.BG_SCHEMA_FLOOR, "11");
  assert.equal(gs.post(await payload(c, v7(c), gen(3))).error, "schema_downgrade");
  assert.equal(gs.post(await payload(c, current(c), gen(4))).ok, true);
});

test("下限や行の版を読めないときは、書かない", async () => {
  const c = setupClient();
  for (const bad of ["", "abc", "7.5", "-1"]) {
    const gs = loadAppsScript();
    assert.equal(gs.post(await payload(c, current(c), gen(1))).ok, true);
    gs.props.BG_SCHEMA_FLOOR = bad;
    const before = freeze(gs);
    assert.equal(gs.post(await payload(c, current(c, 1), gen(2))).error, "unknown_schema_floor", JSON.stringify(bad));
    assert.equal(freeze(gs), before);
  }
  const gs = loadAppsScript();
  assert.equal(gs.post(await payload(c, current(c), gen(1))).ok, true);
  gs.snapshot.rows.find((r) => r && r[0] === "schemaVersion")[3] = "x";
  const before = freeze(gs);
  assert.equal(gs.post(await payload(c, current(c, 1), gen(2))).error, "unknown_schema_floor");
  assert.equal(freeze(gs), before);
});

test("同じ版の重複・古い世代の判定は、これまでどおり", async () => {
  const c = setupClient();
  const gs = loadAppsScript();
  const first = await payload(c, current(c), gen(10));
  assert.equal(gs.post(first).ok, true);
  assert.deepEqual(gs.post(first), { ok: true, duplicate: true });
  assert.equal(gs.post(await payload(c, current(c, 1), gen(5))).error, "stale_snapshot");
});

test("旧い v7 のバックアップは、新しいアプリで復元（v8へ移行）してから送れば受け付ける", async () => {
  const c = setupClient();
  const gs = loadAppsScript();
  assert.equal(gs.post(await payload(c, current(c, 3), gen(1))).ok, true);
  const old = v7(c);
  const e = { app: "body-garden", kind: "full-backup", formatVersion: 1, schemaVersion: 7, exportedAt: "2026-10-01T00:00:00Z", counts: c.env.Backup.counts(old), state: clone(old) };
  for (const k of ["stockProducts", "stockOrders", "stockAdjustments"]) delete e.counts[k];
  const parsed = c.env.Backup.parse(JSON.stringify(e), null);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.equal(parsed.state.schemaVersion, 11);
  assert.equal(gs.post(await payload(c, parsed.state, gen(2))).ok, true);
});
