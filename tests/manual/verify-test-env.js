// v35.4: テスト専用の Apps Script（本番とは別のプロジェクト・別のスプレッドシート）を、実物のアプリの送信コードで確かめる。
// npm test の対象ではない（通信するため）。手順は body-garden-docs/v35.4-test-env-procedure.md。
//
//   node tests/manual/verify-test-env.js before        … 更新前（旧 Code.gs）の状態で
//   node tests/manual/verify-test-env.js after         … 新 Code.gs に更新したあと
//   node tests/manual/verify-test-env.js archive-fail  … テスト側だけ控えタブの作成を失敗させたあと
//
// 接続先は環境変数 BG_TEST_ENDPOINT / BG_TEST_KEY で渡す（ファイルに書かない・表示しない）。
// キーは「TEST-」で始まるものだけを受け付ける。本番の URL を誤って指定しても、本番のキーと合わないので何も書かれない。
// 送るのは、このスクリプトが作るダミーの記録だけ。

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { sampleState, clone } = require("../helpers");
const { setupClient, ROOT } = require("../sheets-helpers");

const PREFIX = "TEST-";
const LEGACY = path.join(ROOT, "tests", "fixtures", "sheets-sync-v35.3.js"); // 本番で公開中の版と同じ送信コード

class CheckFailed extends Error {}

function makeDevice({ endpoint, key, transport, legacy = false }) {
  const c = setupClient();
  if (legacy) {
    vm.runInContext(fs.readFileSync(LEGACY, "utf8").replace("const SheetsSync =", "var SheetsSyncLegacy ="), c.env.ctx);
    c.S = c.env.get("SheetsSyncLegacy");
  }
  const S = c.S;
  S._now = () => Date.now();
  c.env.ls.map.set(S.META.endpoint, endpoint);
  c.env.ls.map.set(S.META.key, key);
  c.net.impl = transport;
  c.send = async (state) => {
    await new Promise((r) => setTimeout(r, 5)); // 世代（時刻）が必ず進むように
    c.env.ls.map.set(c.env.STORAGE_KEY, JSON.stringify(state));
    S._onSaved();
    await S._stamping;
    return S.flush();
  };
  c.knows = async (state) => c.env.ls.map.set(S.META.base, await S.contentShaOf(state));
  return c;
}

const outcome = (r) => (r.confirmed ? (r.duplicate ? "受付（重複）" : "受付") : r.serverError || r.skipped || r.error || "不明");

async function run(stage, { endpoint, key, transport, log = console.log }) {
  if (!endpoint || !key) throw new Error("BG_TEST_ENDPOINT と BG_TEST_KEY を指定してください。");
  if (!key.startsWith(PREFIX) || key.length < 16) throw new Error(`テスト用のキーは「${PREFIX}」で始まる16文字以上にしてください。`);
  const device = (opts) => makeDevice({ endpoint, key, transport, ...opts });
  const results = [];
  const check = (label, ok, detail) => {
    results.push({ label, ok });
    log(`${ok ? "OK " : "NG "} ${label}（${detail}）`);
    if (!ok) throw new CheckFailed(label);
  };
  const seed = sampleState(device().env);
  const version = (n) => {
    const s = clone(seed);
    for (let i = 1; i <= n; i++) s.dailyRecords.push({ date: `2026-11-${String(i).padStart(2, "0")}`, weight: 65, comment: `テスト${i}` });
    return s;
  };
  // いまのシートの「指紋」。知らない端末として送り、断られた応答から読む（書き込みは起きない）
  let probes = 0;
  const probe = async () => {
    const p = device();
    probes += 1;
    const r = await p.send(version(20 + probes));
    const info = p.S.conflictInfo();
    check("確認用の送信は断られる", r.serverError === "base_mismatch" && !!info, outcome(r));
    return { token: info.replaceToken, days: info.counts.dailyRecords };
  };

  if (stage === "before") {
    const a = device({ legacy: true });
    for (const n of [1, 2]) {
      const r = await a.send(version(n));
      check(`更新前: 現行版アプリの送信${n}を受け付ける`, r.confirmed === true, outcome(r));
    }
  } else if (stage === "after") {
    const old = device({ legacy: true });
    let r = await old.send(version(3));
    check("更新後も、現行版アプリはそのまま送れる（互換）", r.confirmed === true, outcome(r));

    const up = device(); // 現行版から更新した端末（直前に確認できた内容を知っている）
    await up.knows(version(3));
    r = await up.send(version(4));
    check("正常同期: 更新した端末が送れて、上書き保護が有効になる", r.confirmed === true && up.S.status().guard === "1", outcome(r));
    let now = await probe();
    const unchanged = async (label) => {
      const next = await probe();
      check(`${label}: シートは変わっていない`, next.token === now.token, `日ごとの記録 ${next.days}件`);
    };

    r = await old.send(version(5));
    check("保護が有効になった後の、現行版アプリは拒否される", r.serverError === "base_required", outcome(r));
    await unchanged("旧版拒否");

    const stale = device();
    await stale.knows(version(1));
    r = await stale.send(version(6));
    check("古い基準からの上書きは拒否される", r.serverError === "base_mismatch", outcome(r));
    await unchanged("古い基準");

    const empty = device();
    const blank = empty.env.get("createDefaultState()");
    r = await empty.send(blank);
    check("空のデータによる上書きは拒否される", r.serverError === "base_mismatch", outcome(r));
    await unchanged("空データ");

    const racers = [];
    for (let i = 0; i < 4; i++) {
      const d = device();
      await d.knows(version(4));
      racers.push(d);
    }
    const race = await Promise.all(racers.map((d, i) => d.send(version(7 + i))));
    const wins = race.filter((x) => x.confirmed === true).length;
    check("同時に届いた4件は、1件だけ受け付ける（排他処理）", wins === 1 && race.every((x) => x.confirmed || ["base_mismatch", "stale_snapshot", "busy"].includes(x.serverError)), race.map(outcome).join(" / "));

    const winner = racers[race.findIndex((x) => x.confirmed)];
    const lostState = version(12);
    let lose = true;
    winner.net.impl = async (url, opts) => {
      const res = await transport(url, opts);
      if (!lose) return res;
      lose = false;
      throw Object.assign(new Error("response lost"), { name: "AbortError" });
    };
    r = await winner.send(lostState);
    check("応答が届かない送信は、確認済みにしない", r.confirmed !== true, outcome(r));
    r = await winner.S.sendNow();
    check("通信失敗後の再送は、受け付け済み（重複）になる", r.confirmed === true && r.duplicate === true, outcome(r));
    now = await probe();

    const replacer = device();
    r = await replacer.send(version(2));
    check("競合: 知らない内容があると拒否して、相手側の件数を返す", r.serverError === "base_mismatch" && !!replacer.S.conflictInfo(), outcome(r));
    r = await replacer.S.replaceRemote(replacer.S.conflictInfo().replaceToken);
    check("利用者が確認して置き換えると受け付ける", r.confirmed === true, outcome(r));
    log("→ 目で確認: スプレッドシートに archive_日時 のタブができ、置き換え前の内容（日ごとの記録が多い方）が残っていること");
  } else if (stage === "archive-fail") {
    const d = device();
    let r = await d.send(version(1));
    check("置き換えの前に、相手側の情報を受け取る", r.serverError === "base_mismatch" && !!d.S.conflictInfo(), outcome(r));
    const before = await probe();
    r = await d.S.replaceRemote(d.S.conflictInfo().replaceToken);
    check("控えタブを作れないときは、置き換えない", r.serverError === "archive_failed", outcome(r));
    const after = await probe();
    check("控え作成の失敗: シートは変わっていない", after.token === before.token, `日ごとの記録 ${after.days}件`);
  } else {
    throw new Error("段階は before / after / archive-fail のどれかです。");
  }
  return results;
}

if (require.main === module) {
  run(process.argv[2], { endpoint: process.env.BG_TEST_ENDPOINT, key: process.env.BG_TEST_KEY, transport: (url, opts) => fetch(url, opts) })
    .then((results) => console.log(`\n成功: ${results.length}項目`))
    .catch((e) => {
      console.log(e instanceof CheckFailed ? `\n失敗: ${e.message}。テスト用スプレッドシートを作り直して、最初からやり直してください。` : `\n中止: ${e.message}`);
      process.exitCode = 1;
    });
}

module.exports = { run };
