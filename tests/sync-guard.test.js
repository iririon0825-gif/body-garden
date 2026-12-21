// v35.4: Google Sheets の上書き保護。実際のアプリ側と Apps Script のコードを、偽のスプレッドシートでつないで確かめる（通信しない）。
// 設計：body-garden-docs/v35.4-sync-guard-design.md

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { sampleState, clone } = require("./helpers");
const { setupClient, readable, loadAppsScript, waitFor, ROOT } = require("./sheets-helpers");

const START = Date.now() - 6 * 60 * 60 * 1000;

// 端末1台。skewMin は時計のずれ（分）。legacyClient=true は v35.3 のアプリ（保護の項目を送らない）
function device(gs, { skewMin = 0, legacyClient = false } = {}) {
  const c = setupClient();
  if (legacyClient) {
    const src = fs.readFileSync(path.join(ROOT, "tests", "fixtures", "sheets-sync-v35.3.js"), "utf8").replace("const SheetsSync =", "var SheetsSyncLegacy =");
    vm.runInContext(src, c.env.ctx);
    const L = c.env.get("SheetsSyncLegacy");
    L._now = () => c.clock.t;
    c.S = L;
  }
  const S = c.S;
  c.gs = gs;
  c.min = 0;
  c.clock.t = START + skewMin * 60000;
  c.tick = (m = 1) => (c.clock.t += m * 60000);
  c.serve = () => (c.net.impl = async (_u, o) => readable(c.gs.post(o.body)));
  c.serve();
  c.put = (s) => c.env.ls.map.set(c.env.STORAGE_KEY, JSON.stringify(s));
  c.save = async (s) => {
    c.tick();
    c.put(s);
    S._onSaved();
    await S._stamping;
  };
  c.saveFlush = async (s) => {
    await c.save(s);
    return S.flush();
  };
  c.state = () => JSON.parse(c.env.ls.getItem(c.env.STORAGE_KEY));
  c.bodies = () => c.fetches.map((f) => JSON.parse(f.opts.body));
  return c;
}

const sheetState = (gs, S) => {
  const rows = gs.snapshot.dataRows().map((r) => ({ key: r[0], chunk_index: Number(r[1]), chunk_count: Number(r[2]), json_chunk: r[3] }));
  return S.reconstruct(rows).state || null;
};
const dates = (gs, S) => (sheetState(gs, S)?.dailyRecords || []).map((d) => d.date);
const add = (s, date) => {
  const n = clone(s);
  n.dailyRecords.push({ date, weight: 65, comment: "" });
  return n;
};
const freeze = (gs) => JSON.stringify(gs.snapshot.rows);

// 端末Aと、Aの内容を一度確認した端末B
async function pair(gs = loadAppsScript(), bOptions = {}) {
  const a = device(gs);
  const b = device(gs, bOptions);
  const s0 = sampleState(a.env);
  assert.equal((await a.saveFlush(s0)).confirmed, true);
  b.clock.t = a.clock.t;
  assert.equal((await b.saveFlush(s0)).confirmed, true);
  return { gs, a, b, s0 };
}

test("1台で連続して記録・画面の切り替えをしても、すべて受け付けられ、競合は出ない", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  let s = sampleState(a.env);
  for (let i = 1; i <= 6; i++) {
    s = add(s, `2026-10-0${i + 1}`);
    assert.equal((await a.saveFlush(s)).confirmed, true, `記録 ${i}`);
    s.ui.lastScreen = i % 2 ? "records" : "home";
    await a.saveFlush(s);
    assert.equal(a.S.conflictInfo(), null);
  }
  assert.equal((await a.S.sendNow()).confirmed, true, "今すぐ送信（中身が同じで画面の状態だけ違っても断られない）");
  assert.equal(a.S.status().record, "confirmed");
  assert.equal(a.S.status().guard, "1");
  assert.equal(gs.props.BG_REQUIRE_BASE, "1");
  assert.equal(gs.book.copies.length, 0, "通常の記録では控えタブを作らない");
});

test("経路1: 古い内容の端末が記録しても、Sheets は置き換わらない。双方の内容が残り、自動送信は止まる", async () => {
  const { gs, a, b, s0 } = await pair();
  await a.saveFlush(add(s0, "2026-10-02"));
  b.tick(30);
  const mine = add(s0, "2026-10-03");
  const r = await b.saveFlush(mine);
  assert.equal(r.serverError, "base_mismatch");
  assert.ok(dates(gs, a.S).includes("2026-10-02"));
  assert.ok(!dates(gs, a.S).includes("2026-10-03"));
  assert.deepEqual(b.state().dailyRecords, mine.dailyRecords, "端末の記録は残る");
  assert.equal(b.S.status().record, "conflict");
  assert.equal(b.S.conflictInfo().counts.dailyRecords, 4);

  const count = b.fetches.length;
  assert.equal((await b.saveFlush(add(mine, "2026-10-04"))).skipped, "conflict", "次に記録しても自動では送らない（経路2）");
  await b.S._startupCheck();
  assert.equal((await b.S.flush()).skipped, "conflict");
  assert.equal(b.fetches.length, count);
  assert.equal((await b.S.sendNow()).serverError, "base_mismatch", "「今すぐ送信」でも書けない");
  assert.ok(dates(gs, a.S).includes("2026-10-02"));
});

test("経路3: 新しい端末で、復元より先に自動バックアップを有効にしても、空の内容で置き換わらない", async () => {
  const { gs, a } = await pair();
  const before = freeze(gs);
  const n = device(gs, { skewMin: 30 });
  n.env.Storage.load(); // 初期状態の作成
  const r = await n.S.flush();
  assert.equal(r.serverError, "base_mismatch");
  assert.equal(freeze(gs), before);
  assert.equal(a.S.conflictInfo(), null);
});

test("経路4: 保存データが壊れて初期状態で起動しても、Sheets は置き換わらない", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  await a.saveFlush(sampleState(a.env));
  const before = freeze(gs);
  a.env.ls.map.set(a.env.STORAGE_KEY, "{broken");
  a.tick(10);
  a.env.Storage.load();
  assert.equal(a.S.status().enabled, true);
  await a.S._startupCheck();
  assert.equal((await a.S.flush()).serverError, "base_mismatch");
  assert.equal(freeze(gs), before);
  assert.equal(a.S.status().record, "conflict");
});

test("新しい版の受け皿だけを先に入れた期間: v35.3 のアプリは、これまでどおり送れる", async () => {
  const gs = loadAppsScript();
  const a = device(gs, { legacyClient: true });
  const s = sampleState(a.env);
  assert.equal((await a.saveFlush(s)).confirmed, true);
  assert.equal((await a.saveFlush(add(s, "2026-10-02"))).confirmed, true);
  assert.equal((await a.S.flush({ force: true })).confirmed, true);
  assert.equal(gs.props.BG_REQUIRE_BASE, undefined);
  assert.deepEqual(Object.keys(gs.post(a.fetches[a.fetches.length - 1].opts.body)).sort(), ["duplicate", "ok"], "旧版への応答の形は変えない");
});

test("v35.3 → v35.4 の更新: 確認済みの端末は、操作なしで続けて書ける。その後、更新していない旧版の端末は書けない", async () => {
  const gs = loadAppsScript();
  const a = device(gs, { legacyClient: true });
  const old = device(gs, { legacyClient: true });
  const s = sampleState(a.env);
  await a.saveFlush(s);
  // 同じ端末を、新しいアプリに入れ替える（localStorage はそのまま）
  const up = device(gs);
  up.env.ls.map = new Map(a.env.ls.map);
  up.clock.t = a.clock.t;
  const r = await up.saveFlush(add(s, "2026-10-02"));
  assert.equal(r.confirmed, true);
  assert.equal(up.bodies()[0].guard, 2);
  assert.equal(up.S.conflictInfo(), null);
  assert.equal(gs.props.BG_REQUIRE_BASE, "1");
  old.clock.t = up.clock.t + 60 * 60000;
  const before = freeze(gs);
  assert.equal((await old.saveFlush(add(s, "2026-10-03"))).serverError, "base_required");
  assert.equal(freeze(gs), before);
});

test("復元した古い内容は自動では書かない。確認して置き換えると、前の内容は控えタブに残る", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s0 = sampleState(a.env);
  await a.saveFlush(s0);
  const s1 = add(s0, "2026-10-02");
  await a.saveFlush(s1);
  a.tick();
  assert.equal(a.env.Backup.applyRestore(clone(s0)).ok, true);
  await a.S._startupCheck(); // 復元後の再読み込み
  assert.equal((await a.S.flush()).serverError, "base_mismatch");
  assert.ok(dates(gs, a.S).includes("2026-10-02"));

  const token = a.S.conflictInfo().replaceToken;
  a.tick();
  const r = await a.S.replaceRemote(token);
  assert.equal(r.confirmed, true);
  assert.ok(!dates(gs, a.S).includes("2026-10-02"));
  assert.equal(gs.book.copies.length, 1);
  assert.match(gs.book.copies[0].name, /^archive_\d{8}T\d{9}$/);
  assert.ok(gs.book.copies[0].rows.some((row) => row && String(row[3]).includes("2026-10-02")), "置き換え前の内容が控えにある");
  assert.equal(a.S.conflictInfo(), null);
  assert.equal((await a.saveFlush(add(s0, "2026-10-05"))).confirmed, true, "置き換えた後は、通常どおり");
});

test("Sheets と同じ内容を復元した場合と、「復元前に戻す」で同じ内容へ戻した場合は、競合にならない", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s0 = sampleState(a.env);
  await a.saveFlush(s0);
  a.tick();
  assert.equal(a.env.Backup.applyRestore(clone(s0)).ok, true);
  assert.equal((await a.S.flush()).confirmed, true);
  assert.equal(a.env.Backup.rollbackToPreRestore().ok, true);
  assert.equal(a.env.ls.getItem(a.S.META.base), "none", "戻すときも、知っている内容を捨てる");
  await a.S._startupCheck();
  assert.equal((await a.S.flush()).confirmed, true);
  assert.equal((await a.saveFlush(add(s0, "2026-10-02"))).confirmed, true);
});

test("見せた後に Sheets が変わったら、置き換えはもう一度断られる", async () => {
  const { gs, a, b, s0 } = await pair();
  await a.saveFlush(add(s0, "2026-10-02"));
  await b.saveFlush(add(s0, "2026-10-03"));
  const token = b.S.conflictInfo().replaceToken;
  await a.saveFlush(add(add(s0, "2026-10-02"), "2026-10-05"));
  b.tick(60);
  const before = freeze(gs);
  assert.equal((await b.S.replaceRemote(token)).serverError, "base_mismatch");
  assert.equal(freeze(gs), before);
  assert.notEqual(b.S.conflictInfo().replaceToken, token);
});

test("控えタブを作れないときは、置き換えない", async () => {
  const { gs, a, b, s0 } = await pair();
  await a.saveFlush(add(s0, "2026-10-02"));
  await b.saveFlush(add(s0, "2026-10-03"));
  gs.book.failCopy = true;
  const before = freeze(gs);
  const r = await b.S.replaceRemote(b.S.conflictInfo().replaceToken);
  assert.equal(r.serverError, "archive_failed");
  assert.equal(freeze(gs), before);
  assert.ok(b.S.conflictInfo(), "競合の表示は残る");
});

test("版が上がる書き込みの前にも控えを作る。作れなければ書かない", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s = sampleState(a.env);
  await a.saveFlush(s);
  const p = a.bodies()[0];
  const next = { ...s, schemaVersion: s.schemaVersion + 1 };
  const rows = a.S.buildRows(next);
  const payload = { ...p, schemaVersion: s.schemaVersion + 1, rows, sha256: await a.S.sha256Hex(a.S.canonicalJSON(next)), snapshotCreatedAt: new Date(a.clock.t + 1000).toISOString(), baseContentSha256: [await a.S.contentShaOf(s)] };
  gs.book.failCopy = true;
  assert.equal(gs.post(payload).error, "archive_failed");
  assert.equal(gs.props.BG_SCHEMA_FLOOR, String(s.schemaVersion), "下限も上げない");
  gs.book.failCopy = false;
  assert.equal(gs.post(payload).ok, true);
  assert.equal(gs.book.copies.length, 1);
});

test("送信中に復元しても、遅れて届いた確認が「知っている内容」を戻さない", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s0 = sampleState(a.env);
  await a.saveFlush(s0);
  let release;
  a.net.impl = (_u, o) => new Promise((resolve) => (release = () => resolve(readable(gs.post(o.body)))));
  await a.save(add(s0, "2026-10-02"));
  const flying = a.S.flush();
  await waitFor(() => release);
  a.env.Backup.applyRestore(clone(s0));
  release();
  assert.equal((await flying).skipped, "lineageChanged");
  assert.equal(a.env.ls.getItem(a.S.META.base), "none");
  a.serve();
  a.tick();
  assert.equal((await a.S.flush()).serverError, "base_mismatch", "復元した古い内容は、自動では書かない");
  assert.ok(dates(gs, a.S).includes("2026-10-02"));
});

test("書き込んだ後にサーバーが失敗を返しても、次の送信は競合にならない", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s0 = sampleState(a.env);
  await a.saveFlush(s0);
  const original = gs.log.getRange.bind(gs.log);
  gs.log.getRange = () => {
    throw new Error("log failed");
  };
  const s1 = add(s0, "2026-10-02");
  assert.equal((await a.saveFlush(s1)).serverError, "internal");
  gs.log.getRange = original;
  assert.equal((await a.saveFlush(add(s1, "2026-10-03"))).confirmed, true);
});

test("応答が失われた内容を再送して busy になっても、その内容は忘れない", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s0 = sampleState(a.env);
  await a.saveFlush(s0);
  const s1 = add(s0, "2026-10-02");
  a.net.impl = async (_u, o) => {
    gs.post(o.body);
    throw new TypeError("Failed to fetch");
  };
  await a.saveFlush(s1); // 書けたが、応答が届かない
  a.serve();
  gs.lock.ok = false;
  a.tick(10);
  assert.equal((await a.S.sendNow()).serverError, "busy");
  gs.lock.ok = true;
  assert.equal((await a.saveFlush(add(s1, "2026-10-03"))).confirmed, true);
});

test("版の行が読めないシートでも、内容を確認して置き換えられる（版の下限は守る）", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s0 = sampleState(a.env);
  await a.saveFlush(s0);
  gs.snapshot.rows.find((r) => r && r[0] === "schemaVersion")[3] = "x";
  assert.equal((await a.saveFlush(add(s0, "2026-10-02"))).serverError, "unknown_schema_floor");
  const info = a.S.conflictInfo();
  assert.equal(info.code, "unknown_schema_floor");
  const low = { ...a.bodies()[a.fetches.length - 1], replaceToken: info.replaceToken };
  const lowState = { ...a.state(), schemaVersion: 7 };
  Object.assign(low, { schemaVersion: 7, rows: a.S.buildRows(lowState), sha256: await a.S.sha256Hex(a.S.canonicalJSON(lowState)) });
  assert.equal(gs.post(low).error, "schema_downgrade");
  a.tick();
  assert.equal((await a.S.replaceRemote(info.replaceToken)).confirmed, true);
});

test("世代が読めないシートも、確認して置き換えられる", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s0 = sampleState(a.env);
  await a.saveFlush(s0);
  gs.snapshot.rows[1][4] = "";
  assert.equal((await a.saveFlush(add(s0, "2026-10-02"))).serverError, "unknown_generation");
  a.tick();
  assert.equal((await a.S.replaceRemote(a.S.conflictInfo().replaceToken)).confirmed, true);
});

test("シートが空になっても、古い端末は書けない。いつもの端末は書き直せる", async () => {
  const { gs, a, b, s0 } = await pair();
  const s1 = add(s0, "2026-10-02");
  await a.saveFlush(s1);
  gs.snapshot.rows.length = 1; // 読み戻しの失敗などで空になった
  assert.equal((await b.saveFlush(add(s0, "2026-10-03"))).serverError, "base_mismatch");
  assert.equal(gs.snapshot.dataRows().length, 0);
  assert.equal((await a.saveFlush(add(s1, "2026-10-05"))).confirmed, true);
});

test("空のシートで受け取った replaceToken は、その後の書き込みを経て再び空になったら使えない", async () => {
  const { gs, a, b, s0 } = await pair();
  await a.saveFlush(add(s0, "2026-10-02"));
  gs.snapshot.rows.length = 1;
  await b.saveFlush(add(s0, "2026-10-03"));
  const token = b.S.conflictInfo().replaceToken;
  await a.saveFlush(add(add(s0, "2026-10-02"), "2026-10-05"));
  gs.snapshot.rows.length = 1;
  b.tick(60);
  assert.equal((await b.S.replaceRemote(token)).serverError, "base_mismatch");
  assert.equal(gs.snapshot.dataRows().length, 0);
});

test("時計の遅れた端末が置き換えた後も、次の記録は書ける。相手の端末は競合になる", async () => {
  const { gs, a, b, s0 } = await pair(loadAppsScript(), { skewMin: -40 });
  b.clock.t = a.clock.t - 40 * 60000;
  await a.saveFlush(add(s0, "2026-10-02"));
  await b.saveFlush(add(s0, "2026-10-03"));
  assert.equal((await b.S.replaceRemote(b.S.conflictInfo().replaceToken)).confirmed, true);
  assert.equal((await b.saveFlush(add(add(s0, "2026-10-03"), "2026-10-04"))).confirmed, true);
  assert.equal((await a.saveFlush(add(add(s0, "2026-10-02"), "2026-10-05"))).serverError, "base_mismatch");
});

test("応答を読めない環境でも、古い端末は書けない（「未確認」のまま）", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s0 = sampleState(a.env);
  await a.saveFlush(s0);
  const b = device(gs, { skewMin: 60 });
  b.net.impl = async (_u, o) => {
    if (o.mode === "cors") throw new TypeError("Failed to fetch");
    gs.post(o.body);
    return { type: "opaque" };
  };
  b.env.ls.map.delete(b.S.META.sendMode);
  const before = freeze(gs);
  await b.saveFlush(add(s0, "2026-10-03"));
  assert.equal(freeze(gs), before);
  assert.equal(b.S.status().record, "sentUnconfirmed");
  assert.equal(b.S.status().conflict, null);
});

test("接続設定を入れ直しても、知っている内容は残る。競合の表示は消える", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s0 = sampleState(a.env);
  await a.saveFlush(s0);
  a.env.ls.map.set(a.S.META.conflict, JSON.stringify({ code: "base_mismatch" }));
  assert.equal(a.S.setConnection(a.ENDPOINT, a.CONN_KEY).ok, true);
  assert.equal(a.S.conflictInfo(), null);
  assert.equal(a.env.ls.getItem(a.S.META.base), await a.S.contentShaOf(s0));
  assert.equal((await a.saveFlush(add(s0, "2026-10-02"))).confirmed, true);
});

test("受け皿が未更新のままでも送れるが、「保護は未対応」と分かる", async () => {
  const gs = loadAppsScript({ file: "tests/fixtures/code-v35.3.gs" });
  const a = device(gs);
  assert.equal((await a.saveFlush(sampleState(a.env))).confirmed, true);
  assert.equal(a.S.status().guard, "0");
});

test("書き込みの途中（余り行の消去）で失敗してシートが混ざっても、前の内容しか知らない端末は書けない", async () => {
  const gs = loadAppsScript();
  const long = sampleState(setupClient().env);
  long.registeredFoods = Array.from({ length: 900 }, (_, i) => ({ id: i + 1, name: "食品".repeat(20), proteinGrams: 1, status: "active" }));
  const { a, b } = await pair(gs);
  await a.saveFlush(long);
  b.env.ls.map.set(b.S.META.base, await a.S.contentShaOf(long)); // B は、この時点の内容を知っている
  const rowsBefore = gs.snapshot.dataRows().length;
  const original = gs.snapshot.getRange.bind(gs.snapshot);
  gs.snapshot.getRange = (r, col, nr, nc) => {
    const range = original(r, col, nr, nc);
    if (nc === 5 && r > 2) return { ...range, clearContent: () => { throw new Error("clear failed"); } };
    return range;
  };
  const short = add(sampleState(a.env), "2026-10-02");
  assert.equal((await a.saveFlush(short)).serverError, "internal");
  gs.snapshot.getRange = original;
  assert.ok(rowsBefore > a.S.buildRows(short).length, "余り行が残る状況");
  b.tick(60);
  assert.equal((await b.saveFlush(add(long, "2026-10-09"))).serverError, "base_mismatch");
  a.tick(90);
  assert.equal((await a.saveFlush(add(short, "2026-10-03"))).confirmed, true, "書いた端末は、そのまま直せる");
});

test("知っている内容を捨てるとき、\"none\" の書き込みに失敗しても、古い内容は残らない", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  await a.saveFlush(sampleState(a.env));
  const before = freeze(gs);
  a.env.ls.failSetKeys.add(a.S.META.base);
  a.env.ls.map.set(a.env.STORAGE_KEY, "{broken");
  a.tick(10);
  a.env.Storage.load();
  assert.equal(a.env.ls.getItem(a.S.META.base), null);
  await a.S._startupCheck();
  assert.equal((await a.S.flush()).serverError, "base_mismatch");
  assert.equal(freeze(gs), before);
});

test("版の下限のプロパティが壊れているときは、置き換えを案内しない", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const s0 = sampleState(a.env);
  await a.saveFlush(s0);
  gs.props.BG_SCHEMA_FLOOR = "abc";
  assert.equal((await a.saveFlush(add(s0, "2026-10-02"))).serverError, "unknown_schema_floor");
  assert.equal(a.S.conflictInfo(), null);
  assert.equal(a.S.status().record, "rejected");
});

// 余り行の消去だけを1回失敗させる
function failClearOnce(gs) {
  const original = gs.snapshot.getRange.bind(gs.snapshot);
  let armed = true;
  gs.snapshot.getRange = (r, col, nr, nc) => {
    const range = original(r, col, nr, nc);
    if (!(armed && nc === 5 && r > 2)) return range;
    return { ...range, clearContent: () => { armed = false; throw new Error("clear failed"); } };
  };
  return () => (gs.snapshot.getRange = original);
}

const bigState = (env) => {
  const s = sampleState(env);
  s.registeredFoods = Array.from({ length: 900 }, (_, i) => ({ id: i + 1, name: "食品".repeat(20), proteinGrams: 1, status: "active" }));
  return s;
};

test("余り行が残ってシートが読めなくなったあと、同じ内容の再送で書き直して直る（「重複」で済ませない）", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  await a.saveFlush(bigState(a.env));
  const restore = failClearOnce(gs);
  const short = add(sampleState(a.env), "2026-10-02");
  assert.equal((await a.saveFlush(short)).serverError, "internal");
  restore();
  assert.equal(sheetState(gs, a.S), null, "混ざって読めない");
  a.tick(90);
  const r = await a.S.sendNow();
  assert.equal(r.confirmed, true);
  assert.equal(r.duplicate, false);
  assert.deepEqual(dates(gs, a.S), short.dailyRecords.map((d) => d.date));
});

test("控えの内容の更新に失敗したら、何も書かない（前の内容を知る端末との関係は変わらない）", async () => {
  const gs = loadAppsScript();
  const { a, b, s0 } = await pair(gs);
  const before = freeze(gs);
  const original = gs.ctx.PropertiesService.getScriptProperties;
  gs.ctx.PropertiesService.getScriptProperties = () => {
    const p = original();
    const set = p.setProperty;
    p.setProperty = (k, v) => {
      if (k === "BG_CURRENT_CONTENT_SHA") throw new Error("too many times");
      return set(k, v);
    };
    return p;
  };
  assert.equal((await a.saveFlush(add(s0, "2026-10-02"))).serverError, "internal");
  gs.ctx.PropertiesService.getScriptProperties = original;
  assert.equal(freeze(gs), before);
  assert.equal((await b.saveFlush(add(s0, "2026-10-03"))).confirmed, true);
});

test("保護付きの最初の書き込みが途中で失敗しても、旧版の締め出しは始まっている", async () => {
  const gs = loadAppsScript();
  const a = device(gs);
  const original = gs.log.getRange.bind(gs.log);
  gs.log.getRange = (...x) => {
    const range = original(...x);
    if (x[0] > 1 && x[3] === 10) range.setValues = () => { throw new Error("log failed"); };
    return range;
  };
  assert.equal((await a.saveFlush(sampleState(a.env))).serverError, "internal");
  gs.log.getRange = original;
  assert.equal(gs.props.BG_REQUIRE_BASE, "1");
});

test("混ざった行がたまたま読めても、上書きは起きず、書いた端末は確認して置き換えられる", async () => {
  const gs = loadAppsScript();
  const { a, b } = await pair(gs);
  const extra = { ...bigState(a.env), zzz: ["旧"] };
  await a.saveFlush(extra);
  b.env.ls.map.set(b.S.META.base, await a.S.contentShaOf(extra));
  const restore = failClearOnce(gs);
  const short = add(sampleState(a.env), "2026-10-02");
  short.registeredFoods = extra.registeredFoods.slice(0, 1);
  assert.equal((await a.saveFlush(short)).serverError, "internal");
  restore();
  assert.equal((await b.saveFlush(add(extra, "2026-10-03"))).serverError, "base_mismatch");
  a.tick(90);
  const r = await a.S.sendNow();
  if (!r.confirmed) {
    assert.equal(r.serverError, "base_mismatch");
    a.tick();
    assert.equal((await a.S.replaceRemote(a.S.conflictInfo().replaceToken)).confirmed, true);
  }
  assert.deepEqual(dates(gs, a.S), short.dailyRecords.map((d) => d.date));
});
