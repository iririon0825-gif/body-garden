// v36.0 S7: 通し。公開中の版（schema 8）の保存データ → 起動時の移行 → 画面の操作と同じロジックで記録 →
// Sheets への送信（偽のサーバー）→ 読み戻し → 別の端末で復元。すべてダミー。実際の Google には接続しない

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadEnv, sampleState, clone } = require("./helpers");
const { setupClient, loadAppsScript, readable } = require("./sheets-helpers");

const NOW = new Date(2026, 9, 15, 12, 0, 0);
const V9 = ["bowelEntries", "dayMarks", "placentaEntries"];
const without = (state) => {
  const o = clone(state);
  for (const k of [...V9, "schemaVersion", "ui"]) delete o[k];
  return o;
};

test("移行 → 記録 → 送信 → 読み戻し → 復元を通して、元の記録は変わらず、新しい記録も一致する", async () => {
  const gs = loadAppsScript();
  const c = setupClient();
  c.net.impl = async (_u, o) => readable(gs.post(o.body));
  const env = c.env;

  const v8 = sampleState(env);
  v8.schemaVersion = 8;
  for (const k of V9) delete v8[k];
  env.ls.map.set(env.STORAGE_KEY, JSON.stringify(v8));
  const s = env.Storage.load();
  assert.equal(env.Storage.readOnly, false);
  assert.equal(s.schemaVersion, 10);
  assert.deepEqual(without(s), without(v8), "移行で既存の記録は変わらない");
  assert.ok(env.ls.getItem(`${env.STORAGE_KEY}.preMigration.v8`), "移行前の控えが残る");

  env.Storage.onSaved = () => c.S._onSaved();
  const [B, M, P, R] = ["BowelLogic", "DayMarkLogic", "PlacentaLogic", "RecordLogic"].map((n) => env.get(n));
  assert.equal(M.declare(s, "noProteinSupplement", NOW).ok, true);
  assert.equal(M.declare(s, "noBowel", NOW).ok, true);
  const b = B.add(s, { date: "2026-10-15", time: "07:30", kind: "hard", residual: true, memo: "ダミー" }, NOW).entry;
  assert.equal(B.edit(s, R.sourceOf(b), { kind: "normal" }, new Date(2026, 9, 15, 13)).ok, true);
  assert.equal(P.add(s, { date: "2026-10-14", ampoules: 2 }, NOW).ok, true);
  assert.deepEqual(without(s), without(v8), "新しい記録は、既存の記録・在庫・目標に触れない");

  // 1回目の送信は通信が失敗し、送り直して一致する
  const send = c.net.impl;
  c.net.impl = async () => {
    throw new Error("offline");
  };
  c.clock.t += 60000;
  await c.S._stamping;
  assert.notEqual((await c.S.flush()).confirmed, true);
  assert.equal(gs.snapshot === undefined ? 0 : gs.snapshot.dataRows().length, 0);
  c.net.impl = send;
  c.clock.t += 3600000;
  assert.equal((await c.S.flush()).confirmed, true);
  const rows = gs.snapshot.dataRows().map((r) => ({ key: r[0], chunk_index: Number(r[1]), chunk_count: Number(r[2]), json_chunk: r[3] }));
  const fromSheet = c.S.reconstruct(rows).state;
  assert.deepEqual(clone(fromSheet), clone(s));

  const other = loadEnv();
  const parsed = other.Backup.parse(other.Backup.serialize(clone(fromSheet)), null);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.equal(other.Backup.applyRestore(parsed.state).ok, true);
  const restored = other.Storage.load();
  assert.deepEqual(clone(restored), clone(s));
  const B2 = other.get("BowelLogic");
  assert.equal(B2.status(restored, "2026-10-15"), "present");
  assert.equal(other.get("DayMarkLogic").supplementStatus(restored, "2026-10-15"), "none");
});

// 公開直後の Sheets 側の動き: 最初の schema 9 の送信の前に schema 8 の控えができ、以後は古い端末が上書きできない。
// 送信側（js/sheets-sync.js）と受け皿（apps-script/Code.gs）は、公開中の版から変えていない
test("公開後の最初の送信: 更新前の内容が控えタブに残り、下限が10になる。v35 の端末も、別の版10の端末も上書きできない", async () => {
  const gs = loadAppsScript();
  const device = () => {
    const c = setupClient();
    c.net.impl = async (_u, o) => readable(gs.post(o.body));
    const v8 = sampleState(c.env);
    v8.schemaVersion = 8;
    for (const k of V9) delete v8[k];
    c.env.ls.map.set(c.env.STORAGE_KEY, JSON.stringify(v8));
    return c;
  };
  const send = async (c) => {
    c.clock.t += 60000;
    return c.S.flush({ force: true });
  };
  const sheet = (c) => c.S.reconstruct(gs.snapshot.dataRows().map((r) => ({ key: r[0], chunk_index: Number(r[1]), chunk_count: Number(r[2]), json_chunk: r[3] }))).state;

  const main = device();
  assert.equal((await send(main)).confirmed, true); // 公開前: schema 8 で同期できている
  assert.equal(gs.props.BG_SCHEMA_FLOOR, "8");
  const old = device(); // 同じ内容を知っている、更新していない端末
  assert.equal((await send(old)).confirmed, true);
  const copies = gs.book.copies.length;

  main.env.Storage.load(); // 更新して起動（移行）
  assert.equal((await send(main)).confirmed, true);
  assert.equal(sheet(main).schemaVersion, 10);
  assert.equal(gs.book.copies.length, copies + 1, "版が上がる書き込みの前に、控えタブを作る");
  assert.equal(gs.props.BG_SCHEMA_FLOOR, "10");
  const written = JSON.stringify(gs.snapshot.dataRows());

  const changed = JSON.parse(old.env.ls.getItem(old.env.STORAGE_KEY));
  changed.dailyRecords.push({ date: "2026-10-14", weight: 60 });
  old.env.ls.map.set(old.env.STORAGE_KEY, JSON.stringify(changed));
  assert.notEqual((await send(old)).confirmed, true, "版の下限で断る");
  const second = device();
  second.env.Storage.load(); // 別の端末も更新したが、いまの内容を知らない
  const other = second.env.Storage.load();
  other.dailyRecords.push({ date: "2026-10-13", weight: 59 });
  second.env.Storage.save(other);
  assert.notEqual((await send(second)).confirmed, true, "内容の照合で断る");
  assert.equal(JSON.stringify(gs.snapshot.dataRows()), written, "Sheets は変わらない");
});
