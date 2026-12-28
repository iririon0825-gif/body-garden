// v36.6.3: ケア画面。別の投与を挟む組があるときの表示。値と日付はすべて架空（2030年代）。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadEnv, sampleState } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");
const NOW = new Date(2031, 5, 30, 12, 0, 0); // 2031-06-30
const AT = "2030-01-01T09:00:00.000Z";
const plain = (v) => JSON.parse(JSON.stringify(v));

const skin = (id, date, total) => ({ id, date, total, skinAge: 34, shimi: 68, shiwa: 74, kime: total, suibun: 66, kusumi: 71, keana: 63, danryoku: 75, hariShita: 69, hariUe: 73, memo: "", override: null, source: "app", externalKey: null, createdAt: AT, updatedAt: AT });
const shot = (id, date) => ({ id, date, time: "", productName: "架空製剤", ampoules: 1, memo: "", source: "app", externalKey: null, createdAt: AT, updatedAt: AT });

function setup({ skins = [], placenta = [] } = {}) {
  const env = loadEnv();
  const s = sampleState(env);
  s.skinEntries = skins;
  s.placentaEntries = placenta;
  s.cycleEntries = [];
  vm.runInContext(`function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c]));}`, env.ctx);
  for (const f of ["care-logic.js", "yearly-logic.js", "yearly-specs.js", "ui-yearly.js", "ui-skin-graph.js"]) vm.runInContext(read("js/" + f), env.ctx, { filename: f });
  const ui = env.get("SkinGraphUI");
  ui.sub = "care";
  return { env, s, C: env.get("CareLogic"), ui };
}
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
// 折りたたみ（details）の中を除いた、開かずに見える部分
const shown = (html) => text(html.replace(/<details[\s\S]*?<\/details>/g, " "));

// 投与が5日おき：どの組も、前の記録か後の記録の間に別の投与がある
const allBetween = () =>
  setup({
    placenta: [shot(1, "2031-02-01"), shot(2, "2031-02-06"), shot(3, "2031-02-11")],
    skins: [skin(1, "2031-01-31", 60), skin(2, "2031-02-03", 62), skin(3, "2031-02-08", 64), skin(4, "2031-02-13", 90)],
  });
// 1回目と2回目は近く、3回目は離れている：一部だけが比べられる
const partly = () =>
  setup({
    placenta: [shot(1, "2031-01-10"), shot(2, "2031-01-15"), shot(3, "2031-04-10")],
    skins: [skin(1, "2031-01-08", 60), skin(2, "2031-01-13", 62), skin(3, "2031-01-18", 64), skin(4, "2031-04-08", 70), skin(5, "2031-04-12", 80)],
  });
// どの投与も離れている：重なりなし
const none = () =>
  setup({
    placenta: [shot(1, "2031-01-10"), shot(2, "2031-04-10")],
    skins: [skin(1, "2031-01-08", 60), skin(2, "2031-01-12", 66), skin(3, "2031-04-08", 70), skin(4, "2031-04-12", 74)],
  });

test("すべての組が別の投与を挟む: 前後の差は開かずに見えない。理由と日数別は見える。数値は参考として開ける", () => {
  // 最初の投与の前の記録が無いように、1回目の前は別の投与の無い記録を置かない
  const x = setup({ placenta: [shot(1, "2031-02-01"), shot(2, "2031-02-06"), shot(3, "2031-02-11")], skins: [skin(2, "2031-02-03", 62), skin(3, "2031-02-08", 64), skin(4, "2031-02-13", 90)] });
  const r = x.C.summary(x.s, NOW);
  assert.equal(r.pairCount, 2);
  assert.equal(r.clean.pairCount, 0);
  assert.equal(r.between, 2);
  assert.deepEqual(plain(r.rows.map((p) => p.between)), [true, true]);
  const html = x.ui.html(x.s, NOW);
  const v = shown(html);
  assert.match(v, /比べた組 2組は、すべて別の投与を挟んでいます/);
  assert.match(v, /投与の前後の違いとしては読めないため、前後の差はここに出しません。/);
  assert.match(v, /投与からの日数別/);
  assert.match(v, /1〜3日/);
  assert.doesNotMatch(v, /投与の前 /);
  assert.doesNotMatch(v, /差 [+−±]/);
  const t = text(html);
  assert.match(t, /参考の数値（別の投与を挟む組）/);
  assert.match(t, /投与の前後の違いを示す数字ではありません。/);
  assert.match(t, /組ごとの内訳/);
  assert.match(t, /挟む/);
  assert.doesNotMatch(t, /改善|原因|効果があ|効いて/);
});

test("一部だけ比べられる: 挟まない組の数と対象の投与日を示し、全部の組は分けて注意を添える", () => {
  const x = partly();
  const r = x.C.summary(x.s, NOW);
  assert.equal(r.pairCount, 3);
  assert.equal(r.between, 1);
  assert.equal(r.clean.pairCount, 2);
  assert.deepEqual(plain(r.clean.days), ["2031-01-10", "2031-04-10"]);
  assert.deepEqual(plain(r.clean.total), { n: 2, before: 65, after: 71, diff: 6 });
  assert.equal(r.total.n, 3, "全部の組の集計は今までどおり");
  assert.equal(r.clean.items.find((i) => i.key === "kime").n, 2);
  const v = shown(x.ui.html(x.s, NOW));
  assert.match(v, /別の投与を挟まない組 投与の前 65 投与の後 71 差 \+6/);
  assert.match(v, /比べた組 3組のうち、別の投与を挟まない 2組（少ない）です。対象の投与日：31\/4\/10、31\/1\/10/);
  assert.match(v, /全部の組（別の投与を挟む組を含む）/);
  assert.match(v, /うち 1組は別の投与を挟んでいるため、この差は投与の前後の違いとしては読めません。/);
  assert.ok(v.indexOf("別の投与を挟まない組") < v.indexOf("全部の組"), "比べられる組を先に出す");
});

test("重なりなし: 今までの表示のまま。注意・参考の折りたたみ・内訳は出さない", () => {
  const x = none();
  const r = x.C.summary(x.s, NOW);
  assert.equal(r.clean.pairCount, r.pairCount);
  assert.deepEqual(plain(r.clean.total), plain(r.total));
  const t = text(x.ui.html(x.s, NOW));
  assert.match(t, /投与の前 65 投与の後 70 差 \+5/);
  assert.match(t, /間に別の投与がある組 0組/);
  assert.doesNotMatch(t, /挟まない組|参考の数値|組ごとの内訳|前後の差はここに出しません/);
});

test("記録不足: 組が無いときは理由だけ。重なりの表示や参考の数値は出さない", () => {
  const x = setup({ placenta: [shot(1, "2031-01-10"), shot(2, "2031-01-15")], skins: [skin(1, "2031-01-12", 60)] });
  const t = text(x.ui.html(x.s, NOW));
  assert.match(t, /比べられる肌の記録がある投与はまだありません。/);
  assert.doesNotMatch(t, /挟まない組|参考の数値|組ごとの内訳|前後の差はここに出しません/);
});

test("同じ日の扱いは変えない。表示しても記録は変わらない。日数別は重なりがあっても同じ", () => {
  const x = allBetween();
  const before = JSON.stringify(x.s);
  x.ui.html(x.s, NOW);
  assert.equal(JSON.stringify(x.s), before);
  const days = x.C.pairs(x.s, NOW);
  assert.ok(days.pairs.every((p) => !days.days.includes(p.before.date) && !days.days.includes(p.after.date)));
  assert.deepEqual(plain(x.C.daysSince(x.s, NOW).bins.map((b) => [b.id, b.n])), [["same", 0], ["1-3", 3], ["4-7", 0], ["8-14", 0], ["15-", 0]]);
});

test("挟まない組どうしは、同じ肌の記録を使わない（架空の組み合わせを総当たりで確かめる）", () => {
  let seed = 7;
  const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const day = (i) => `2031-0${1 + Math.floor(i / 28)}-${String(1 + (i % 28)).padStart(2, "0")}`;
  const x = setup();
  let cleanSeen = 0, sharedSeen = 0;
  for (let k = 0; k < 400; k++) {
    x.s.placentaEntries = Array.from({ length: 2 + rand(6) }, (_, i) => shot(i + 1, day(rand(140))));
    x.s.skinEntries = Array.from({ length: 3 + rand(14) }, (_, i) => skin(i + 1, day(rand(140)), 70));
    const r = x.C.pairs(x.s, NOW);
    const sum = x.C.summary(x.s, NOW);
    const cleanDays = new Set(plain(sum.clean.days));
    const used = r.pairs.filter((p) => cleanDays.has(p.day)).flatMap((p) => [p.before.id, p.after.id]);
    assert.equal(new Set(used).size, used.length, `seed ${k}`);
    cleanSeen += cleanDays.size > 1 ? 1 : 0;
    sharedSeen += sum.reusedCount ? 1 : 0;
    assert.ok(sum.clean.overlap <= sum.clean.pairCount);
  }
  assert.ok(cleanSeen > 20 && sharedSeen > 20, `両方の場合を通る ${cleanSeen} ${sharedSeen}`);
});

test("組の数を独立した比較と読ませない。挟まない組の差も効果とは書かない", () => {
  const x = partly();
  const v = shown(x.ui.html(x.s, NOW));
  assert.match(v, /挟まない組どうしでは、同じ肌の記録を使い回しません。/);
  assert.match(v, /この差も、投与の効果を示すものではありません。/);
  assert.match(v, /組の数は、別々に比べた回数ではありません。/);
  const all = allBetween();
  assert.match(text(all.ui.html(all.s, NOW)), /組の数は、別々に比べた回数ではありません。/);
  const clean = none();
  assert.doesNotMatch(text(clean.ui.html(clean.s, NOW)), /別々に比べた回数ではありません/);
});
