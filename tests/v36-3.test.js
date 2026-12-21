// v36.3: 年ごとの比較（共通の集計部品・画面部品と、プラセンタの指標定義）。すべて架空のデータ
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadEnv, sampleState, clone } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");

const PREF_KEY = "bodyGarden.viewPrefs";
const TODAY = "2027-05-18";

// ui-yearly.js が使う範囲だけの偽 DOM。innerHTML の data-y-* を拾って、押せるようにする
function makeBox() {
  const box = {
    _html: "",
    nodes: [],
    focused: null,
    extra: {},
    set innerHTML(v) {
      this._html = v;
      this.nodes = [];
      this.extra = {};
    },
    get innerHTML() {
      return this._html;
    },
    querySelectorAll(sel) {
      const [, attr, value] = /^\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(sel) || [];
      if (!attr) return [];
      const found = [];
      const re = new RegExp(`<(\\w+)[^>]*?\\s${attr}(?:="([^"]*)")?[^>]*>`, "g");
      let m;
      while ((m = re.exec(this._html))) {
        if (value !== undefined && m[2] !== value) continue;
        const key = m.index; // 同じ要素は、どの選び方でも同じもの
        let node = this.nodes.find((n) => n.key === key);
        if (!node) {
          const dataset = {};
          for (const a of m[0].matchAll(/\sdata-([a-z-]+)="([^"]*)"/g)) dataset[a[1].replace(/-(\w)/g, (_, c) => c.toUpperCase())] = a[2];
          node = { key, dataset, disabled: /\sdisabled[\s>]/.test(m[0]), open: /\sopen[\s>]/.test(m[0]), handlers: {}, addEventListener(t, f) { this.handlers[t] = f; }, click() { if (!this.disabled && this.handlers.click) this.handlers.click(); } };
          this.nodes.push(node);
        }
        found.push(node);
      }
      return found;
    },
    querySelector(sel) {
      if (sel === "[data-y-readout]" || sel === "[data-y-hl]") {
        if (!this.extra[sel]) this.extra[sel] = { innerHTML: "", attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
        return this.extra[sel];
      }
      return { focus: () => (this.focused = sel) };
    },
  };
  return box;
}

function setup() {
  const env = loadEnv();
  vm.runInContext(`function escapeHtml(s){return String(s).replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c]));}`, env.ctx);
  for (const f of ["yearly-logic.js", "yearly-specs.js", "ui-yearly.js"]) vm.runInContext(read("js/" + f), env.ctx, { filename: f });
  return { env, Logic: env.get("YearlyLogic"), UI: env.get("YearlyUI"), group: env.get("PlacentaYearly").group };
}

let nextId = 0;
const rec = (date, ampoules, extra = {}) => ({ id: ++nextId, date, time: null, productName: "ラエンネック", ampoules, memo: "", source: "app", externalKey: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", ...extra });
const stateWith = (env, entries) => {
  const s = sampleState(env);
  s.placentaEntries = entries;
  return s;
};
const ampoules = (group) => group.measures[0];
const count = (group) => group.measures[1];
const statuses = (model, y) => clone(model.cells[y]).map((c) => c.status);
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

// 2026年2月開始（8月は記録なし）＋2027年1〜5月
const SAMPLE = () => [
  rec("2026-02-02", 3),
  rec("2026-02-16", 4),
  rec("2026-03-10", 4),
  rec("2026-04-12", 2),
  rec("2026-05-01", 4),
  rec("2026-06-01", 4),
  rec("2026-07-01", 4),
  rec("2026-09-01", 4),
  rec("2026-10-01", 4),
  rec("2026-11-01", 4),
  rec("2026-12-01", 4),
  rec("2027-01-05", 5),
  rec("2027-02-05", 5),
  rec("2027-03-05", 6),
  rec("2027-04-05", 6),
  rec("2027-05-06", 3),
];

test("月の状態: 記録開始前・記録上0・今月（途中）・これからを区別する", () => {
  const { env, Logic, group } = setup();
  const model = Logic.build(ampoules(group), stateWith(env, SAMPLE()), TODAY);
  assert.deepEqual(clone(model.years), [2026, 2027]);
  assert.equal(model.startMonth, "2026-02");
  assert.deepEqual(statuses(model, 2026), ["before", "value", "value", "value", "value", "value", "value", "zero", "value", "value", "value", "value"]);
  assert.deepEqual(statuses(model, 2027), ["value", "value", "value", "value", "value", "future", "future", "future", "future", "future", "future", "future"]);
  assert.equal(model.cells[2027][4].partial, true);
  assert.equal(model.cells[2027][3].partial, false);
  assert.equal(model.cells[2026][1].value, 7);
  assert.equal(Logic.build(count(group), stateWith(env, SAMPLE()), TODAY).cells[2026][1].value, 2, "同じ月の2件は2回");
});

test("月の状態: 今月に記録がまだ無ければ「記録上0（途中）」。未来の日付と形の崩れた記録は使わない", () => {
  const { env, Logic, UI, group } = setup();
  const s = stateWith(env, [rec("2027-03-01", 4), rec("2027-05-19", 9), rec("2027-13-01", 9), rec("2028-01-01", 9)]);
  const model = Logic.build(ampoules(group), s, TODAY);
  assert.deepEqual(clone(model.years), [2027]);
  assert.equal(model.cells[2027][4].status, "zero");
  assert.equal(UI.cellText(ampoules(group), model.cells[2027][4]), "記録上0A（途中）");
  assert.equal(UI.cellText(count(group), model.cells[2027][3]), "記録0件");
  assert.equal(UI.cellText(ampoules(group), model.cells[2027][0]), "記録開始前");
  assert.equal(UI.cellText(ampoules(group), model.cells[2027][5]), "これから");
  assert.equal(Logic.build(ampoules(group), stateWith(env, []), TODAY), null);
});

test("集計: 合計は今月分を含み、月平均は終わった月だけ（記録上0の月を含み、記録開始前は含まない）。1回平均は本数÷件数", () => {
  const { env, Logic, group } = setup();
  const s = stateWith(env, SAMPLE());
  const model = Logic.build(ampoules(group), s, TODAY);
  const y26 = Logic.summary(ampoules(group), model, 2026);
  assert.equal(y26.total, 41);
  assert.equal(y26.completed.length, 11, "2〜12月（8月の0を含む）");
  assert.equal(y26.average, 41 / 11);
  assert.equal(y26.count, 11);
  assert.equal(y26.perEvent, 41 / 11);
  const y27 = Logic.summary(ampoules(group), model, 2027);
  assert.equal(y27.total, 25);
  assert.deepEqual(clone(y27.completed), [1, 2, 3, 4]);
  assert.equal(y27.partialMonth, 5);
  assert.equal(y27.average, 22 / 4);
  assert.equal(y27.perEvent, 25 / 5);
  const c = Logic.summary(count(group), Logic.build(count(group), s, TODAY), 2027);
  assert.equal(c.total, 5);
  assert.equal(c.average, 1);
  assert.equal(c.perEvent, 5, "指標が回数でも、1回平均は本数で出す");
});

test("同じ月どうし: 選んだ年すべてで終わっていて記録がある月だけを合計する。そろう月が無ければ出さない", () => {
  const { env, Logic, group } = setup();
  const s = stateWith(env, SAMPLE());
  const model = Logic.build(ampoules(group), s, TODAY);
  const same = Logic.sameMonths(ampoules(group), model, [2026, 2027]);
  assert.deepEqual(clone(same.months), [2, 3, 4], "1月は2026年が開始前、5月は途中");
  assert.deepEqual(clone(same.values), { 2026: 13, 2027: 17 });
  const none = Logic.build(ampoules(group), stateWith(env, [rec("2026-12-01", 4), rec("2027-01-05", 4)]), TODAY);
  assert.deepEqual(clone(Logic.sameMonths(ampoules(group), none, [2026, 2027]).months), []);
  assert.equal(Logic.monthsLabel([1, 2, 3, 4]), "1〜4月");
  assert.equal(Logic.monthsLabel([1, 3]), "1・3月");
  assert.equal(Logic.monthsLabel([4]), "4月");
});

test("年: 初期は当年と前年のうち記録のある年だけ。記録が1年だけなら1年。最大3年・最小1年", () => {
  const { env, Logic, group } = setup();
  const build = (entries, today = TODAY) => Logic.build(ampoules(group), stateWith(env, entries), today);
  assert.deepEqual(clone(Logic.defaultYears(build(SAMPLE()))), [2026, 2027]);
  assert.deepEqual(clone(Logic.defaultYears(build([rec("2027-01-05", 4)]))), [2027], "前年が無ければ0として足さない");
  assert.deepEqual(clone(Logic.defaultYears(build([rec("2026-03-05", 4)], "2027-01-10"))), [2026], "当年に記録が無ければ前年だけ");
  assert.deepEqual(clone(Logic.defaultYears(build([rec("2024-03-05", 4)]))), [2024]);
  assert.deepEqual(clone(Logic.defaultYears(build([rec("2024-03-05", 4), rec("2027-03-05", 4)]))), [2027]);
  assert.deepEqual(clone(Logic.toggleYear([2025, 2026, 2027], 2024)), { ok: false, reason: "max", years: [2025, 2026, 2027] });
  assert.deepEqual(clone(Logic.toggleYear([2027], 2027)), { ok: false, reason: "min", years: [2027] });
  assert.deepEqual(clone(Logic.toggleYear([2027], 2025).years), [2025, 2027]);
  assert.deepEqual(clone(Logic.pickYears(build(SAMPLE()), [2023])), [2026, 2027], "無くなった年は初期値に戻す");
});

test("色は年に固定し、4年離れた年が重なるときは古い方を空いている色にする", () => {
  const { Logic } = setup();
  assert.deepEqual(clone(Logic.colorSlots([2026, 2027])), { 2026: 0, 2027: 1 });
  assert.deepEqual(clone(Logic.colorSlots([2027])), { 2027: 1 }, "選び方で色は変わらない");
  const clash = Logic.colorSlots([2023, 2026, 2027]);
  assert.equal(clash[2027], 1);
  assert.equal(new Set(Object.values(clone(clash))).size, 3);
});

test("縦軸: 合計の指標は0から。記録のある全部の年で決めるので、年を出し入れしても変わらない。0から始めない指標にも対応する", () => {
  const { env, Logic, group } = setup();
  const s = stateWith(env, [rec("2025-03-01", 30), rec("2027-03-01", 4)]);
  const axis = Logic.axis(ampoules(group), Logic.build(ampoules(group), s, TODAY));
  assert.equal(axis.min, 0);
  assert.ok(axis.max >= 30 && axis.max % axis.step === 0);
  const one = Logic.axis(count(group), Logic.build(count(group), s, TODAY));
  assert.ok(Number.isInteger(one.step) && one.step >= 1, "回数の目盛りは整数");
  const weight = { aggregate: "mean", zeroBased: false, records: () => [{ date: "2027-01-01", value: 54.2 }, { date: "2027-02-01", value: 58.1 }] };
  const w = Logic.axis(weight, Logic.build(weight, {}, TODAY));
  assert.ok(w.min > 0 && w.min < 54.2 && w.max > 58.1);
});

test("平均の指標（体重など。今は画面に出さない）: 日数が足りない月は記録なし。折れ線だけになる", () => {
  const { env, Logic, UI } = setup();
  const days = [
    ["2027-01-01", 60], ["2027-01-01", 62], ["2027-01-02", 58], ["2027-01-03", 57],
    ["2027-02-01", 56],
    ["2027-04-01", 55], ["2027-04-02", 55], ["2027-04-03", 55],
  ];
  const weight = { id: "w", label: "体重", axisLabel: "体重（kg）", unit: "kg", aggregate: "mean", minDays: 3, zeroBased: false, records: () => days.map(([date, value]) => ({ date, value })) };
  const model = Logic.build(weight, {}, TODAY);
  assert.equal(model.cells[2027][0].value, (61 + 58 + 57) / 3, "同じ日は先に平均する");
  assert.equal(model.cells[2027][1].status, "missing");
  assert.equal(model.cells[2027][1].few, true);
  assert.equal(model.cells[2027][2].few, false);
  assert.equal(UI.cellText(weight, model.cells[2027][2]), "記録なし");
  const s = Logic.summary(weight, model, 2027);
  assert.deepEqual(clone(s.completed), [1, 4]);
  assert.equal(s.average, (model.cells[2027][0].value + 55) / 2);
  assert.equal(s.total, null);
  env.ls.map.set(PREF_KEY, JSON.stringify({ yearly: { w: { type: "bar" } } }));
  const html = UI.html({ id: "w", title: "体重", measures: [weight] }, {}, TODAY);
  assert.match(html, /data-y-type="bar" aria-pressed="false" disabled/);
  assert.match(html, /data-y-type="line" aria-pressed="true"/);
  assert.doesNotMatch(html, /data-bar=/);
});

test("画面: 表示内容。記録が無ければ何も出さない。指標の文言・対象の期間・分母を示す", () => {
  const { env, UI, group } = setup();
  assert.equal(UI.html(group, stateWith(env, []), TODAY), "");
  const html = UI.html(group, stateWith(env, SAMPLE()), TODAY);
  const t = text(html);
  assert.match(html, /data-yearly="placenta"/);
  assert.match(t, /年ごとの比較/);
  assert.match(t, /（A）/);
  assert.doesNotMatch(t, /縦軸：/);
  assert.match(t, /同じ月どうし（2〜4月）の合計 .*2027年 17A .*2026年 13A/);
  assert.match(t, /2027年 1〜5月 5月は途中 25A 5\.5A 4か月 1〜4月 5\.0A 記録5件/);
  assert.match(t, /2026年 2〜12月 41A 3\.7A 11か月 2〜12月 3\.7A 記録11件/);
  assert.match(t, /年で期間が違うときは「同じ月どうし」で比べてください/);
  assert.match(t, /月平均は、終わった月の平均です。記録0件の月も0Aとして含みます。/);
  assert.match(t, /記録上0A/);
  assert.match(t, /記録0件/);
  assert.match(t, /記録開始前/);
  assert.match(t, /6〜12月 これから/);
  assert.equal((html.match(/data-y-detail=/g) || []).length, 2);
  assert.doesNotMatch(html, /<details[^>]* open/, "内訳は最初は閉じる");
  assert.doesNotMatch(t, /打っていない|未投与|投与なし/, "投与が無かったとは断定しない");
});

test("画面: 記録が1年だけなら、その年だけを出し、前年を0として描かない", () => {
  const { env, UI, group } = setup();
  const html = UI.html(group, stateWith(env, [rec("2026-02-02", 3), rec("2026-03-02", 4)]), "2026-12-21");
  assert.equal((html.match(/data-y-year=/g) || []).length, 1);
  assert.doesNotMatch(html, /2025年/);
  assert.doesNotMatch(html, /同じ月どうし/);
});

function mount(entries, today = TODAY) {
  const x = setup();
  const s = stateWith(x.env, entries);
  const box = makeBox();
  box.innerHTML = x.UI.html(x.group, s, today);
  x.UI.bind(box, x.group, s, today);
  const press = (sel) => box.querySelectorAll(sel)[0].click();
  return { ...x, s, box, press };
}

test("操作: 指標とグラフの形は端末に残し、記録（bodyGarden.state）は読むだけ。年の選択は残さない", () => {
  const x = mount(SAMPLE());
  const before = JSON.stringify(x.s);
  x.press('[data-y-type="line"]');
  x.press('[data-y-measure="count"]');
  x.press('[data-y-year="2026"]');
  assert.match(x.box.innerHTML, /data-y-type="line" aria-pressed="true"/);
  assert.match(x.box.innerHTML, />（回）<\/text>/);
  assert.match(x.box.innerHTML, /data-y-year="2026" aria-pressed="false"/);
  assert.equal(JSON.stringify(x.s), before);
  assert.deepEqual(clone(x.env.ls.setCalls.filter((k) => k !== PREF_KEY)), []);
  assert.deepEqual(JSON.parse(x.env.ls.map.get(PREF_KEY)), { yearly: { placenta: { type: "line", measure: "count" } } });
  // 開き直し（別の起動）でも、指標と形は戻る。年は当年と前年から
  const y = setup();
  y.env.ls.map.set(PREF_KEY, x.env.ls.map.get(PREF_KEY));
  const html = y.UI.html(y.group, stateWith(y.env, SAMPLE()), TODAY);
  assert.match(html, /data-y-measure="count" aria-pressed="true"/);
  assert.match(html, /data-y-type="line" aria-pressed="true"/);
  assert.equal((html.match(/data-y-year="\d+" aria-pressed="true"/g) || []).length, 2);
});

test("操作: 表示の好みが壊れている・保存できないときも表示と切り替えができる", () => {
  const x = setup();
  for (const broken of ["{", "null", "[]", '"a"', '{"yearly":{"placenta":{"measure":"no","type":"pie"}}}']) {
    x.env.ls.map.set(PREF_KEY, broken);
    const html = x.UI.html(x.group, stateWith(x.env, SAMPLE()), TODAY);
    assert.match(html, /data-y-measure="ampoules" aria-pressed="true"/, broken);
    assert.match(html, /data-y-type="bar" aria-pressed="true"/, broken);
  }
  const y = mount(SAMPLE());
  y.env.ls.failAllSet = true;
  y.press('[data-y-type="line"]');
  assert.match(y.box.innerHTML, /data-y-type="line" aria-pressed="true"/);
});

test("操作: 月を押すと値を文章で出す。4年目は断る。内訳の開閉は描き直しても残る", () => {
  const x = mount([...SAMPLE(), rec("2024-03-01", 4), rec("2025-03-01", 4)]);
  x.press('[data-y-month="8"]');
  assert.match(text(x.box.querySelector("[data-y-readout]").innerHTML), /8月 .*2027年 これから .*2026年 記録上0A/);
  assert.ok(Number(x.box.querySelector("[data-y-hl]").attrs.x) > 0);
  x.press('[data-y-year="2025"]');
  x.press('[data-y-year="2024"]');
  assert.match(x.box.innerHTML, /比べられるのは3年までです/);
  assert.match(x.box.innerHTML, /data-y-year="2024" aria-pressed="false"/);
  const d = x.box.querySelectorAll("[data-y-detail]")[0];
  d.open = true;
  d.handlers.toggle();
  x.press('[data-y-type="line"]');
  assert.match(x.box.innerHTML, /data-y-detail="2027" open/);
});

test("折れ線の区切り: 続く月は実線、記録のない月をまたぐ線は破線、今月へは点線。記録のない月は点にせず、これからへは延ばさない", () => {
  const { env, Logic, group } = setup();
  const model = Logic.build(ampoules(group), stateWith(env, SAMPLE()), TODAY);
  const style = (y) => Logic.lineSeries(model, y).segments.map((g) => `${g.from.month}-${g.to.month}:${g.style}`);
  assert.deepEqual(clone(style(2026)), ["2-3:solid", "3-4:solid", "4-5:solid", "5-6:solid", "6-7:solid", "7-9:gap", "9-10:solid", "10-11:solid", "11-12:solid"]);
  assert.deepEqual(clone(style(2027)), ["1-2:solid", "2-3:solid", "3-4:solid", "4-5:partial"]);
  assert.deepEqual(clone(Logic.lineSeries(model, 2026).empty), [8]);
  assert.equal(Math.max(...Logic.lineSeries(model, 2027).points.map((p) => p.month)), 5, "今月より先は無い");
  const line = (entries, y = 2027) => {
    const series = Logic.lineSeries(Logic.build(ampoules(group), stateWith(env, entries), TODAY), y);
    return { segs: clone(series.segments.map((g) => g.style)), empty: clone(series.empty), points: series.points.length };
  };
  // 今月に記録がまだ無い：0へ線を下ろさない
  assert.deepEqual(line([rec("2027-03-01", 4), rec("2027-04-01", 4)]), { segs: ["solid"], empty: [5], points: 2 });
  // 抜けた後が今月：またぐ線は破線
  assert.deepEqual(line([rec("2027-03-01", 4), rec("2027-05-01", 4)]), { segs: ["gap"], empty: [4], points: 2 });
  // 最後の記録より後が空いていても、線は延ばさない
  assert.deepEqual(line([rec("2027-01-01", 4)]), { segs: [], empty: [2, 3, 4, 5], points: 1 });
});

test("グラフ: 縦棒は値・途中・記録上0・開始前を描き分ける。折れ線の凡例は破線の意味を示す", () => {
  const x = mount(SAMPLE());
  const n = (re) => (x.box.innerHTML.match(re) || []).length;
  assert.equal(n(/data-bar="value"/g), 10 + 4);
  assert.equal(n(/data-bar="zero"/g), 1);
  assert.equal(n(/data-bar="partial"/g), 1);
  assert.equal(n(/data-blank/g), 1, "2026年1月だけ");
  x.press('[data-y-type="line"]');
  assert.equal(n(/data-point="/g), 10 + 5);
  assert.equal(n(/data-point="partial"/g), 1);
  assert.equal(n(/data-seg="solid"/g), 8 + 3);
  assert.equal(n(/data-seg="gap"/g), 1);
  assert.equal(n(/data-seg="partial"/g), 1);
  assert.equal(n(/data-bar="zero"/g), 1);
  assert.equal(n(/data-blank/g), 1);
  assert.match(x.box.innerHTML, /data-seg="gap"[^>]*stroke-dasharray="7 4"/);
  const key = text(/<ul class="yearly-key"[\s\S]*?<\/ul>/.exec(x.box.innerHTML)[0]).trim();
  assert.equal(key, "実線：実測 破線：記録なし 点線：集計途中", "主表示の凡例はこの3つだけ");
  assert.match(text(x.box.innerHTML), /破線は前後の記録をつないだ線で、間の値は推測していません。/);
});

test("年ボタン: 選択中と未選択を、印と aria-pressed で区別する", () => {
  const x = mount(SAMPLE());
  x.press('[data-y-year="2026"]');
  assert.match(x.box.innerHTML, /data-y-year="2027" aria-pressed="true"><span class="yearly-check" aria-hidden="true">✓/);
  assert.match(x.box.innerHTML, /data-y-year="2026" aria-pressed="false"><span class="yearly-check" aria-hidden="true">＋/);
  assert.match(read("css/style.css"), /\.yearly-chip\[aria-pressed="false"\] \{ border: 2px dashed/);
});

test("レビュー指摘: 同じ月どうしの合計と月平均が0のときも「記録上0A」「記録0件」", () => {
  const { env, UI, group } = setup();
  const s = stateWith(env, [rec("2025-03-02", 2), rec("2026-01-05", 1), rec("2026-12-01", 1)]);
  const t = text(UI.html(group, s, "2026-12-21"));
  assert.match(t, /同じ月どうし（3〜11月）の合計 .*2026年 記録上0A .*2025年 2A/);
  env.ls.map.set(PREF_KEY, JSON.stringify({ yearly: { placenta: { measure: "count" } } }));
  assert.match(text(UI.html(group, s, "2026-12-21")), /2026年 記録0件 .*2025年 1回/);
  const only = text(UI.html(group, stateWith(env, [rec("2026-12-01", 4)]), "2027-01-10"));
  assert.doesNotMatch(only, / 0(\.0)?[回A]/);
  const zeroAverage = text(UI.html(group, stateWith(env, [rec("2025-12-01", 4), rec("2026-12-02", 4)]), "2026-12-21"));
  assert.match(zeroAverage, /記録0件 11か月/);
});

test("レビュー指摘: 指標ごとに記録のある年・開始月が違っても、内訳の表が壊れない", () => {
  const { env, UI } = setup();
  const measure = (id, rows) => ({ id, label: id, column: id, axisLabel: id, unit: "u", aggregate: "mean", zeroBased: false, records: () => rows.map(([date, value]) => ({ date, value })) });
  const weight = measure("w", [["2026-03-01", 55], ["2027-01-01", 54]]);
  for (const other of [measure("f", [["2027-03-01", 25]]), measure("f", [])]) {
    const html = UI.html({ id: "body", title: "体組成", measures: [weight, other] }, {}, TODAY);
    assert.doesNotMatch(html, /エラーが起きました/);
    assert.equal((html.match(/data-y-detail=/g) || []).length, 2);
  }
  env.ls.map.set(PREF_KEY, JSON.stringify({ yearly: { body: { measure: "f" } } }));
  const t = text(UI.html({ id: "body", title: "体組成", measures: [weight, measure("f", [["2027-03-01", 25]])] }, {}, TODAY));
  assert.match(t, /3月 記録なし 25\.0u 1日/);
});

test("レビュー指摘: 範囲外の本数・日付は使わない。開始月の数え方と、今月の線の説明を示す", () => {
  const { env, Logic, UI, group } = setup();
  const s = stateWith(env, [rec("1900-01-01", 4), rec("2027-01-05", 0), rec("2027-01-06", -3), rec("2027-02-05", 100), rec("2027-03-05", 2)]);
  const model = Logic.build(ampoules(group), s, TODAY);
  assert.equal(model.startMonth, "2027-03");
  assert.equal(model.cells[2027][2].value, 2);
  const t = text(UI.html(group, s, TODAY));
  assert.match(t, /記録開始の2027年3月は、途中からでも1か月と数えます/);
  env.ls.map.set(PREF_KEY, JSON.stringify({ yearly: { placenta: { type: "line" } } }));
  const html = UI.html(group, s, TODAY);
  assert.match(text(html), /今月の直前が記録なしのときは、今月への線も破線です/);
  assert.match(html, /<details class="yearly-info" data-y-info>/, "説明は閉じた状態で始まる");
  // 説明の文は ⓘ の中だけに置く
  const outside = html.replace(/<details[\s\S]*?<\/details>/g, "");
  assert.doesNotMatch(outside, /推測していません|終わった月の平均|1か月と数えます|yearly-note/);
});

test("レビュー指摘: 別の指標に記録の無い年は、記録開始前・これからを正しく示す", () => {
  const { env, UI } = setup();
  const measure = (id, rows) => ({ id, label: id, column: id, axisLabel: id, unit: "u", aggregate: "mean", zeroBased: false, records: () => rows.map(([date, value]) => ({ date, value })) });
  const group = { id: "body", title: "体組成", measures: [measure("w", [["2026-01-01", 55], ["2027-01-01", 54]]), measure("f", [["2027-03-01", 25]])] };
  const html = UI.html(group, {}, TODAY);
  const table = (y) => text(html.split(`data-y-detail="${y}"`)[1].split("</details>")[0]);
  assert.match(table(2026), /1月 55\.0u 記録開始前 1日/);
  assert.match(table(2027), /6〜12月 これから/);
});

test("読み込み: 新しい JS は index.html に1回だけ、app.js より前。保存の処理を呼ばない", () => {
  const html = read("index.html");
  for (const f of ["yearly-logic", "yearly-specs", "ui-yearly"]) {
    assert.equal([...html.matchAll(new RegExp(`js/${f}\\.js\\?t=\\d+`, "g"))].length, 1, f);
    assert.ok(html.indexOf(`js/${f}.js`) < html.indexOf("js/app.js"), f);
    const code = read(`js/${f}.js`).split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.doesNotMatch(code, /Storage\.save|STORAGE_KEY|sessionStorage|indexedDB/, f);
    if (f !== "ui-yearly") assert.doesNotMatch(code, /localStorage|document\./, f);
  }
  assert.equal([...read("js/ui-yearly.js").matchAll(/localStorage\.setItem\(/g)].length, 1, "書くのは表示の好みの1か所だけ");
});

test("プラセンタの画面: 記録タブのカード内、履歴より上に出る。部品が失敗してもほかの部分は出る", () => {
  const x = setup();
  vm.runInContext(`const UI = { lineIcon(){ return ""; } }; const __root = { innerHTML: "", querySelectorAll(){ return []; } }; const document = { getElementById(){ return __root; } };`, x.env.ctx);
  for (const f of ["done-logic.js", "ui-done.js", "ui-placenta.js"]) vm.runInContext(read("js/" + f), x.env.ctx, { filename: f });
  const ui = x.env.get("PlacentaUI");
  ui._now = () => new Date(2027, 4, 18, 9);
  const s = stateWith(x.env, SAMPLE());
  ui.renderRecords(s);
  const root = x.env.get("__root");
  assert.ok(root.innerHTML.indexOf('data-yearly="placenta"') > 0);
  assert.ok(root.innerHTML.indexOf('data-yearly="placenta"') < root.innerHTML.indexOf("これまでの記録を見る"));
  x.env.get("YearlyLogic").build = () => {
    throw new Error("boom");
  };
  ui.renderRecords(s);
  assert.match(root.innerHTML, /年ごとの比較の表示でエラーが起きました/);
  assert.match(root.innerHTML, /これまでの記録を見る/);
});
