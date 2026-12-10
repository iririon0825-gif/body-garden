// v35.0: 投与の画面の薬剤名欄の動き。DOM は、画面の HTML にある id だけを持つ最小のダミーで置き換える

const test = require("node:test");
const assert = require("node:assert/strict");
const { setup, baseState, product, loadStockUi, D, clone } = require("./stock-helpers");

const TODAY = D(2026, 12, 10, 12, 0);
const day = "2026-12-10";

function element(value = "") {
  const handlers = {};
  return {
    value,
    innerHTML: "",
    disabled: false,
    checked: false,
    addEventListener(type, fn) {
      (handlers[type] = handlers[type] || []).push(fn);
    },
    querySelectorAll() {
      return [];
    },
    fire(type) {
      (handlers[type] || []).forEach((fn) => fn());
    },
  };
}

// 画面の HTML から、id を持つ要素と初期値を作る
function parse(html) {
  const els = {};
  for (const m of html.matchAll(/id="([^"]+)"/g)) els[m[1]] = element();
  for (const m of html.matchAll(/<input[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const v = m[0].match(/\bvalue="([^"]*)"/);
    els[m[1]].value = v ? v[1] : "";
  }
  for (const m of html.matchAll(/<select id="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
    const selected = m[2].match(/<option value="([^"]*)"\s+selected/);
    const first = m[2].match(/<option value="([^"]*)"/);
    els[m[1]].value = selected ? selected[1] : first ? first[1] : "";
  }
  return els;
}

function open({ prepare, opts = {} } = {}) {
  const { env, S } = setup();
  loadStockUi(env);
  const s = baseState(env);
  const p = prepare ? prepare(s, (name) => product(S, s, name)) : null;
  let els = {};
  env.ctx.document = {
    getElementById(id) {
      // 薬剤名の候補ボタンは、注記の中に出ているときだけ存在する
      if (id === "inj-a-use-product") {
        const note = els["inj-a-product-note"];
        if (!note || !note.innerHTML.includes('id="inj-a-use-product"')) return null;
        if (els.noteHtml !== note.innerHTML) {
          els.noteHtml = note.innerHTML;
          els[id] = element();
        }
      }
      return els[id] || null;
    },
    querySelectorAll() {
      return [];
    },
  };
  env.get("UI").state = s;
  env.get("Storage").save = () => true;
  const ui = env.get("InjectionUI");
  ui._now = () => new Date(TODAY.getTime());
  let html = "";
  ui._modal = (h) => {
    html = h;
    els = parse(h);
  };
  ui._close = () => {};
  ui._reRender = () => {};
  ui._openAdminister(opts);
  const el = (id) => env.ctx.document.getElementById(id);
  const change = (id, value) => {
    el(id).value = value;
    el(id).fire("change");
  };
  return {
    s,
    p,
    el,
    change,
    html: () => html,
    note: () => (el("inj-a-product-note") ? el("inj-a-product-note").innerHTML : ""),
    save: () => el("inj-a-ok").fire("click"),
    saved: () => s.injections.find((r) => r.administeredAt === day),
  };
}

const named = (dates) => (s, add) => {
  const p = add("薬A");
  for (const r of s.injections) if (dates.includes(r.administeredAt)) r.productId = p.id;
  return p;
};

test("画面: 前回の薬剤名を選んだ状態で開き、そのことを表示する。そのまま保存すると数値で保存される", () => {
  const v = open({ prepare: named(["2026-12-03"]) });
  assert.equal(v.el("inj-a-product").value, String(v.p.id));
  assert.match(v.note(), /前回と同じ「薬A」が選ばれています。薬剤を切り替えた場合は選び直してください。/);
  v.save();
  assert.strictEqual(v.saved().productId, v.p.id);
});

test("画面: 用量や実施日を変えると判定し直す", () => {
  const v = open({ prepare: named(["2026-12-03"]) });
  v.change("inj-a-dose", "5");
  assert.equal(v.el("inj-a-product").value, "");
  assert.equal(v.note(), "");
  v.change("inj-a-dose", "2.5");
  assert.equal(v.el("inj-a-product").value, String(v.p.id));
  v.change("inj-a-date", "2026-12-09");
  assert.equal(v.el("inj-a-product").value, "");
  v.change("inj-a-date", day);
  assert.equal(v.el("inj-a-product").value, String(v.p.id));
});

test("画面: 本人が薬剤名を触った後は、日付や用量を変えても選び直さない", () => {
  const v = open({ prepare: named(["2026-12-03"]) });
  v.change("inj-a-product", "");
  v.change("inj-a-dose", "5");
  v.change("inj-a-dose", "2.5");
  assert.equal(v.el("inj-a-product").value, "");
  v.save();
  assert.strictEqual(v.saved().productId, null);
});

test("画面: 前回が未設定なら選ばず、候補のボタンを押したときだけ選ぶ", () => {
  const v = open({ prepare: named(["2026-11-26"]) });
  assert.equal(v.el("inj-a-product").value, "");
  assert.match(v.note(), /以前の投与（11\/26（木）・2\.5mg）の薬剤名：薬A/);
  v.el("inj-a-use-product").fire("click");
  assert.equal(v.el("inj-a-product").value, String(v.p.id));
  assert.equal(v.el("inj-a-use-product"), null);
  v.save();
  assert.strictEqual(v.saved().productId, v.p.id);
});

test("画面: 前回が未設定で、ボタンを押さずに保存すると未設定のまま", () => {
  const v = open({ prepare: named(["2026-11-26"]) });
  v.save();
  assert.strictEqual(v.saved().productId, null);
});

test("画面: 修正は元の薬剤名のまま開く。触らずに保存すれば、参照先の無い値も変わらない", () => {
  const edit = (productId) =>
    open({
      prepare: (s, add) => {
        const p = named(["2026-11-26"])(s, add);
        const target = s.injections.find((r) => r.administeredAt === "2026-12-03");
        if (productId !== undefined) target.productId = productId;
        return p;
      },
      opts: { editId: 10 },
    });
  const v = edit(99);
  assert.equal(v.el("inj-a-product").value, "");
  assert.equal(v.note(), "", "修正では候補も出さない");
  v.change("inj-a-dose", "2.5");
  v.save();
  assert.strictEqual(v.s.injections.find((r) => r.id === 10).productId, 99);

  const unset = edit(undefined);
  unset.save();
  assert.equal("productId" in unset.s.injections.find((r) => r.id === 10), false);

  const changed = edit(99);
  changed.change("inj-a-product", String(changed.p.id));
  changed.save();
  assert.strictEqual(changed.s.injections.find((r) => r.id === 10).productId, changed.p.id);
});

test("画面: 薬剤名が1件も登録されていなければ欄を出さず、保存しても productId を作らない", () => {
  const v = open();
  assert.doesNotMatch(v.html(), /id="inj-a-product"/);
  assert.match(v.html(), /「薬剤名の登録」で登録すると、ここで選べます/);
  v.save();
  assert.equal("productId" in clone(v.saved()), false);
});
