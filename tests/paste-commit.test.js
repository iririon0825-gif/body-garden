// v36.5.1 貼り付け一括登録: 確定処理（ImportLogic.commit の新しい4種）。設計 §5-1・§5-2・§5-3・§9。すべて架空のデータ。
// 文章の読み直しは、vm の中に差し込んだ仮の解析で行う（本物の解析を通す確かめは tests/paste-parse.test.js）。

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const H = require("./paste-helpers");
const { NOW, NOW_ISO, put, stored, clone, FIELDS, vals, srow, prow, strip, skinText, placentaText, setupPaste, skinRec } = H;

const deq = (a, b) => assert.deepEqual(clone(a), clone(b));
const PRODUCT = "架空剤";
const LATER = new Date(2031, 10, 16, 13, 0, 0);

// ---------- 案づくり（画面の役目） ----------
function skinPlan(t, rows, o = {}) {
  const input = { text: o.text !== undefined ? o.text : skinText(rows, o.parse), rows: rows.map(strip), columnCheck: o.columnCheck, priorDates: o.priorDates };
  if ("backup" in o) input.backupText = o.backup;
  const r = t.PL.makeSkinPlan(t.s, input, NOW, o.baselines || [t.raw]);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.plan;
}
function placentaPlan(t, rows, o = {}) {
  const r = t.PL.makePlacentaPlan(t.s, { productName: "productName" in o ? o.productName : PRODUCT, text: o.text !== undefined ? o.text : placentaText(rows, o.parse), rows: rows.map(strip), priorDates: o.priorDates }, NOW, o.baselines || [t.raw]);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.plan;
}
function replaceFor(t, row, target) {
  const final = t.PL._skinFinal(row, NOW);
  const entry = target || t.s.skinEntries.find((e) => e.date === final.date);
  return { ...row, action: "replace", target: clone(t.PL._ref(entry)), confirmed: t.PL.confirmationOf(entry, final), cleared: clone(t.PL.clearedKeys(entry, final)) };
}
// 置き換えの相手：手で直した Day と旧ツールの原値を持つ、取り込みの記録
const withLegacy = (s) => {
  s.skinEntries[0] = { ...s.skinEntries[0], override: { cycleDay: 5, phase: "follicular" }, legacy: { phase: "follicular", phaseOverride: 1, cycleDay: 5 }, source: "import", externalKey: "skinlog:skin:c:2031-09-03:x:0000000000000000:1", memo: "架空メモ旧" };
};
const replaceRow = (t) => replaceFor(t, srow(0, "2031-09-03", 7, { values: { ...vals(7), suibun: "" }, memo: "" }));
const pasteHooks = (t) => {
  const log = { plans: [], verifyArgs: [] };
  const origP = t.PL._planPasteSkin.bind(t.PL);
  t.PL._planPasteSkin = (...a) => {
    log.plans.push(a);
    return origP(...a);
  };
  return log;
};

// ---------- 共通の確認 ----------
function assertUntouched(t, { stateToo = true } = {}) {
  assert.equal(JSON.stringify(t.s), t.snap, "state は前のまま");
  assert.equal(t.env.saved, 0, "onSaved は0回");
  assert.equal(t.controls(), t.before, "控えは変わらない");
  assert.deepEqual([...t.env.ls.removeCalls], [], "removeItem・clear を呼ばない");
  if (stateToo) assert.equal(t.env.ls.map.get(t.env.STORAGE_KEY), t.raw, "保存データは前のまま");
}
function assertRefused(t, r, code, extra = {}) {
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.code, code, JSON.stringify(r));
  for (const [k, v] of Object.entries(extra)) assert.equal(r[k], v, `${k}: ${JSON.stringify(r)}`);
  assert.equal(t.env.ls.stateSets, 0, "setItem は0回");
  assertUntouched(t);
}

// ============ 成功 ============

test("確定（肌の追加）: setItem は1回、state は肌の配列だけ差し替え、onSaved は1回。控えは1文字も変わらない。ui は state のまま", () => {
  const t = setupPaste({ ui: { lastScreen: "records" } });
  // 保存データの ui だけが違う state（画面の状態だけが違う）。書き込む ui は state のもの
  t.env.ls.map.set(t.env.STORAGE_KEY, JSON.stringify({ ...JSON.parse(t.raw), ui: { lastScreen: "home" } }));
  t.raw = t.env.ls.map.get(t.env.STORAGE_KEY);
  const rows = [srow(0, "2031-10-01", 1), srow(1, "2031-10-08", 2), srow(2, "2031-10-15", 3, { action: "skip" })];
  const plan = skinPlan(t, rows);
  const cycleRef = t.s.cycleEntries;
  const r = t.env.IL.commit(t.s, plan);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(t.env.ls.stateSets, 1);
  assert.equal(t.env.saved, 1);
  assert.equal(t.s.skinEntries.length, 4);
  assert.equal(t.s.cycleEntries, cycleRef, "ほかの配列は差し替えない");
  const raw = t.env.ls.map.get(t.env.STORAGE_KEY);
  assert.match(raw, /^\{"schemaVersion":10,/);
  assert.equal(t.env.IL.canonicalRaw(raw), t.env.IL.canonicalState(t.s));
  deq(stored(t.env).ui, { lastScreen: "records" });
  assert.equal(t.controls(), t.before);
  assert.equal(t.env.Backup.selfCheck(t.env.Backup.serialize(stored(t.env))).ok, true);
  assert.equal(r.added, 2);
  assert.equal(r.tally.rows, 3);
  assert.equal(r.tally.notAdded.total, 1);
  const added = stored(t.env).skinEntries.slice(2);
  assert.ok(added.every((e) => e.source === "import" && e.createdAt === NOW_ISO && e.updatedAt === NOW_ISO && e.externalKey.startsWith("skinlog:skin:p:")));
});

test("確定（肌の置き換え）: 置き換えは相手1件だけが変わり、legacy・override・externalKey・createdAt・id・date は同じ。追加と一緒でも通る", () => {
  const t = setupPaste({ mutate: withLegacy });
  const before = clone(t.s.skinEntries);
  const plan = skinPlan(t, [replaceRow(t), srow(1, "2031-10-08", 2)], { baselines: [t.raw, t.raw], backup: t.backup });
  const r = t.env.IL.commit(t.s, plan);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.replaced, 1);
  assert.equal(r.added, 1);
  assert.equal(t.env.ls.stateSets, 1);
  const s = stored(t.env).skinEntries;
  assert.equal(s.length, 3);
  for (const k of ["id", "date", "createdAt", "source", "externalKey", "legacy", "override"]) assert.equal(JSON.stringify(s[0][k]), JSON.stringify(before[0][k]), k);
  deq(s[1], before[1]);
  assert.equal(s[0].updatedAt, NOW_ISO);
  assert.equal(s[0].suibun, null);
  assert.equal(s[0].memo, "");
  assert.equal(t.controls(), t.before);
  assert.equal(t.env.Backup.selfCheck(t.env.Backup.serialize(stored(t.env))).ok, true);
});

test("確定（Placenta の追加・時刻）: 時刻は保存し、無ければ null。今ある記録は変わらない。setItem は1回", () => {
  const t = setupPaste({ mutate: (s) => (s.placentaEntries = [{ id: 1, date: "2031-09-01", time: null, productName: "別の架空剤", ampoules: 2, memo: "", source: "app", externalKey: null, createdAt: "2031-09-01T00:00:00.000Z", updatedAt: "2031-09-01T00:00:00.000Z" }]) });
  const before = clone(t.s.placentaEntries);
  const plan = placentaPlan(t, [prow(0, "2031-10-01", 2, { time: "21:30" }), prow(1, "2031-10-08", 3)]);
  const r = t.env.IL.commit(t.s, plan);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(t.env.ls.stateSets, 1);
  const list = stored(t.env).placentaEntries;
  deq(list[0], before[0]);
  deq(list.slice(1).map((e) => e.time), ["21:30", null]);
  deq(r.ampoules, { before: 2, after: 7 });
  assert.equal(t.controls(), t.before);
});

test("確定（取り消し）: 肌も Placenta も、直した記録と置き換えた記録は残す。2種とも setItem は1回", () => {
  const t = setupPaste();
  const added = t.env.IL.commit(t.s, skinPlan(t, [srow(0, "2031-10-01", 1), srow(1, "2031-10-08", 2)]));
  assert.equal(added.ok, true);
  t.s.skinEntries[3] = { ...t.s.skinEntries[3], total: 99, updatedAt: "2031-11-05T00:00:00.000Z" };
  const raw = JSON.stringify(t.s);
  t.env.ls.map.set(t.env.STORAGE_KEY, raw);
  t.raw = raw;
  t.before = t.controls();
  t.reset();
  const made = t.PL.makeUndoPlan(t.s, "undoPasteSkin", NOW_ISO, [raw]);
  const r = t.env.IL.commit(t.s, made.plan);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(t.env.ls.stateSets, 1);
  deq(stored(t.env).skinEntries.map((e) => e.date), ["2031-09-03", "2031-09-26", "2031-10-08"]);
  assert.equal(t.controls(), t.before);
  // Placenta
  const p = setupPaste();
  assert.equal(p.env.IL.commit(p.s, placentaPlan(p, [prow(0, "2031-10-01", 2, { time: "21:30" }), prow(1, "2031-10-08", 3)])).ok, true);
  const rawP = JSON.stringify(p.s);
  p.env.ls.map.set(p.env.STORAGE_KEY, rawP);
  p.reset();
  const u = p.env.IL.commit(p.s, p.PL.makeUndoPlan(p.s, "undoPastePlacenta", NOW_ISO, [rawP]).plan);
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.equal(p.env.ls.stateSets, 1);
  assert.equal(stored(p.env).placentaEntries.length, 0);
  // 取り消しの数え直し：違えば STALE_PREVIEW（preview）
  const q = setupPaste();
  assert.equal(q.env.IL.commit(q.s, skinPlan(q, [srow(0, "2031-10-01", 1)])).ok, true);
  const rawQ = JSON.stringify(q.s);
  q.env.ls.map.set(q.env.STORAGE_KEY, rawQ);
  q.raw = rawQ;
  q.snap = JSON.stringify(q.s);
  q.reset();
  const plan = q.PL.makeUndoPlan(q.s, "undoPasteSkin", NOW_ISO, [rawQ]).plan;
  assertRefused(q, q.env.IL.commit(q.s, { ...plan, expected: { remove: 2, keep: 0 } }), "STALE_PREVIEW", { against: "preview" });
});

// ============ 種類の表 ============

test("種類: 表が自分で持つキーだけ。constructor・__proto__・toString・配列・数値・空は、最初に PLAN_INVALID（setItem は0回）", () => {
  const t = setupPaste();
  const good = skinPlan(t, [srow(0, "2031-10-01", 1)]);
  for (const kind of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf", ["import"], ["pasteSkin"], 5, null, undefined, "", "paste", "PasteSkin", "pasteSkin ", { toString: () => "pasteSkin" }]) {
    assertRefused(t, t.env.IL.commit(t.s, { ...good, kind }), "PLAN_INVALID");
  }
  for (const plan of [null, undefined, 5, "pasteSkin", [], {}, { kind: "pasteSkin" }, { ...good, baselines: "x" }, { ...good, baselines: undefined }]) {
    assertRefused(t, t.env.IL.commit(t.s, plan), "PLAN_INVALID");
  }
  // 基準の数が合わない：肌は1つか2つ（置き換えがあるときだけ2つ）、ほかは1つ
  assertRefused(t, t.env.IL.commit(t.s, { ...good, baselines: [] }), "PLAN_INVALID");
  assertRefused(t, t.env.IL.commit(t.s, { ...good, baselines: [t.raw, t.raw, t.raw] }), "PLAN_INVALID");
  assertRefused(t, t.env.IL.commit(t.s, { ...good, baselines: [t.raw, t.raw] }), "PLAN_INVALID", { reason: "BACKUP_UNEXPECTED" });
  assertRefused(t, t.env.IL.commit(t.s, { ...placentaPlan(t, [prow(0, "2031-10-01", 2)]), baselines: [t.raw, t.raw] }), "PLAN_INVALID");
  assertRefused(t, t.env.IL.commit(t.s, { ...t.PL.makeUndoPlan(t.s, "undoPasteSkin", NOW_ISO, [t.raw, t.raw]).plan }), "PLAN_INVALID");
});

test("種類: STALE_PREVIEW の against は、バックアップ時の基準があるときだけ backup。肌の追加・Placenta・取り消しは preview", () => {
  const t = setupPaste({ mutate: withLegacy });
  const stale = "{}";
  const rep = skinPlan(t, [replaceRow(t)], { baselines: [t.raw, t.raw], backup: t.backup });
  assertRefused(t, t.env.IL.commit(t.s, { ...rep, baselines: [stale, t.raw] }), "STALE_PREVIEW", { against: "backup" });
  assertRefused(t, t.env.IL.commit(t.s, { ...rep, baselines: [t.raw, stale] }), "STALE_PREVIEW", { against: "preview" });
  const add = skinPlan(t, [srow(0, "2031-10-01", 1)]);
  assertRefused(t, t.env.IL.commit(t.s, { ...add, baselines: [stale] }), "STALE_PREVIEW", { against: "preview" });
  assertRefused(t, t.env.IL.commit(t.s, { ...placentaPlan(t, [prow(0, "2031-10-01", 2)]), baselines: [stale] }), "STALE_PREVIEW", { against: "preview" });
  assertRefused(t, t.env.IL.commit(t.s, { kind: "undoPasteSkin", baselines: [stale], createdAt: NOW_ISO, expected: { remove: 1, keep: 0 } }), "STALE_PREVIEW", { against: "preview" });
});

test("PasteLogic が読み込まれていなくても、読み込みでは壊れない。新しい種類を渡すと、例外にならず VERIFY_FAILED で止まる", () => {
  const env = H.loadImportEnv(); // paste-logic.js を読み込まない
  const s = H.baseState(env);
  put(env, s);
  const raw = env.ls.map.get(env.STORAGE_KEY);
  const r = env.IL.commit(s, { kind: "pasteSkin", baselines: [raw], text: "x", rows: [], priorDates: [], expect: "x" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "VERIFY_FAILED");
  assert.equal(env.ls.stateSets, 0);
  assert.equal(env.ls.map.get(env.STORAGE_KEY), raw);
});

// ============ 許可キー（next） ============

test("許可キー: 足りない・多い・配列でない next は、書く前に PLAN_INVALID。cycleEntries など対象外の配列は差し替えられない", () => {
  const t = setupPaste();
  const plan = skinPlan(t, [srow(0, "2031-10-01", 1)]);
  const orig = t.PL._planPasteSkin.bind(t.PL);
  const variants = {
    多い: (r) => ({ ...r, next: { ...r.next, cycleEntries: [] } }),
    足りない: (r) => ({ ...r, next: {} }),
    別のキー: (r) => ({ ...r, next: { placentaEntries: [] } }),
    配列でない: (r) => ({ ...r, next: { skinEntries: "x" } }),
    nextが無い: (r) => ({ ...r, next: undefined }),
    nextが配列: (r) => ({ ...r, next: [] }),
    nextがnull: (r) => ({ ...r, next: null }),
  };
  for (const [name, f] of Object.entries(variants)) {
    t.PL._planPasteSkin = (...a) => f(orig(...a));
    assertRefused(t, t.env.IL.commit(t.s, plan), "PLAN_INVALID");
  }
  t.PL._planPasteSkin = orig;
  assert.equal(t.env.IL.commit(t.s, plan).ok, true);
  // Placenta の許可キーは placentaEntries だけ
  const p = setupPaste();
  const pplan = placentaPlan(p, [prow(0, "2031-10-01", 2)]);
  const origP = p.PL._planPastePlacenta.bind(p.PL);
  p.PL._planPastePlacenta = (...a) => {
    const r = origP(...a);
    return { ...r, next: { ...r.next, skinEntries: [] } };
  };
  assertRefused(p, p.env.IL.commit(p.s, pplan), "PLAN_INVALID");
});

// ============ 比較元の分離・手順9 ============

test("手順9: 案を作る処理がいつも合格する照合を返しても、commit 自身が、変わった既存記録・対象外のキーを調べて止める", () => {
  const cases = {
    "追加と偽って今ある記録を変える": (t, orig) => (...a) => {
      const r = orig(...a);
      r.next.skinEntries[0] = { ...r.next.skinEntries[0], total: 99 };
      return r;
    },
    "追加と偽って別の記録を消す": (t, orig) => (...a) => {
      const r = orig(...a);
      r.next.skinEntries.splice(1, 1);
      return r;
    },
    "並べ替える": (t, orig) => (...a) => {
      const r = orig(...a);
      [r.next.skinEntries[0], r.next.skinEntries[1]] = [r.next.skinEntries[1], r.next.skinEntries[0]];
      return r;
    },
    "消して末尾に足す": (t, orig) => (...a) => {
      const r = orig(...a);
      const removed = r.next.skinEntries.shift();
      r.next.skinEntries.push({ ...removed, id: removed.id });
      return r;
    },
    "元の記録（base）を直接書き換える": (t, orig) => (base, ...a) => {
      base.skinEntries[0].total = 99; // 比較元は別に作ってあるので、書き換えは見つかる
      const r = orig(base, ...a);
      return { ...r, next: { skinEntries: [...base.skinEntries, ...r.next.skinEntries.slice(base.skinEntries.length)] } };
    },
    "対象でないキー（base の Placenta）を直接書き換える": (t, orig) => (base, ...a) => {
      base.placentaEntries.push({ id: 1, date: "2031-09-01", time: null, productName: "x", ampoules: 1, memo: "", source: "app", externalKey: null, createdAt: NOW_ISO, updatedAt: NOW_ISO });
      return orig(base, ...a);
    },
    "対象でないキー（月経）を直接書き換える": (t, orig) => (base, ...a) => {
      base.cycleEntries[0].endDate = "2031-08-30";
      return orig(base, ...a);
    },
    "ui を直接書き換える": (t, orig) => (base, ...a) => {
      base.ui = { lastScreen: "x" };
      return orig(base, ...a);
    },
  };
  for (const [name, make] of Object.entries(cases)) {
    const t = setupPaste();
    const plan = skinPlan(t, [srow(0, "2031-10-01", 1), srow(1, "2031-10-08", 2)]);
    const orig = t.PL._planPasteSkin.bind(t.PL);
    t.PL._planPasteSkin = make(t, orig);
    t.PL.verifyPasteSkin = () => []; // いつも合格する照合を返しても、使われない
    const r = t.env.IL.commit(t.s, plan);
    assertRefused(t, r, "VERIFY_FAILED");
    assert.ok(r.problems.length > 0, name);
  }
  // 照合の関数が配列以外を返したら、合格にしない
  const t = setupPaste();
  const plan = skinPlan(t, [srow(0, "2031-10-01", 1)]);
  t.PL.verifyPasteSkin = () => undefined;
  assertRefused(t, t.env.IL.commit(t.s, plan), "VERIFY_FAILED");
});

test("手順9（置き換え）: 正しい置き換え1件と一緒に別の記録が変わる・消える・並ぶ案、相手が変わっていない案は止まる。Placenta も同じ", () => {
  const cases = {
    "別の記録も変える": (r) => {
      r.next.skinEntries[1] = { ...r.next.skinEntries[1], total: 1 };
    },
    "別の記録を消す": (r) => {
      r.next.skinEntries.splice(1, 1);
    },
    "並べ替える": (r) => {
      r.next.skinEntries.reverse();
    },
    "相手が変わっていない": (r, base) => {
      r.next.skinEntries[0] = base.skinEntries[0];
    },
    "相手を消して末尾に足す": (r) => {
      const x = r.next.skinEntries.shift();
      r.next.skinEntries.push(x);
    },
  };
  for (const [name, f] of Object.entries(cases)) {
    const t = setupPaste({ mutate: withLegacy });
    const plan = skinPlan(t, [replaceRow(t), srow(1, "2031-10-08", 2)], { baselines: [t.raw, t.raw], backup: t.backup });
    const orig = t.PL._planPasteSkin.bind(t.PL);
    t.PL._planPasteSkin = (base, ...a) => {
      const r = orig(base, ...a);
      f(r, clone(t.s));
      return r;
    };
    t.PL.verifyPasteSkin = () => [];
    assertRefused(t, t.env.IL.commit(t.s, plan), "VERIFY_FAILED");
  }
  // 案を作る処理が、自分の plan から置き換えの行を隠しても、commit は plan の写しで調べる
  const t = setupPaste({ mutate: withLegacy });
  const plan = skinPlan(t, [replaceRow(t), srow(1, "2031-10-08", 2)], { baselines: [t.raw, t.raw], backup: t.backup });
  t.PL._planPasteSkin = (base, p) => {
    p.rows.forEach((r) => {
      r.action = "skip";
      delete r.target;
    });
    base.skinEntries.push({ id: 3, date: "2031-10-08", ...Object.fromEntries(FIELDS.map((k) => [k, 1])), memo: "", override: null, source: "import", externalKey: "skinlog:skin:p:x:1", createdAt: NOW_ISO, updatedAt: NOW_ISO });
    return { ok: true, next: { skinEntries: base.skinEntries }, result: {} };
  };
  t.PL.verifyPasteSkin = () => [];
  assertRefused(t, t.env.IL.commit(t.s, plan), "VERIFY_FAILED");
  // Placenta：今ある記録を1つ変える案（追加と偽る）
  const p = setupPaste({ mutate: (s) => (s.placentaEntries = [{ id: 1, date: "2031-09-01", time: null, productName: "別の架空剤", ampoules: 2, memo: "", source: "app", externalKey: null, createdAt: "2031-09-01T00:00:00.000Z", updatedAt: "2031-09-01T00:00:00.000Z" }]) });
  const pplan = placentaPlan(p, [prow(0, "2031-10-01", 2)]);
  const origP = p.PL._planPastePlacenta.bind(p.PL);
  p.PL._planPastePlacenta = (...a) => {
    const r = origP(...a);
    r.next.placentaEntries[0] = { ...r.next.placentaEntries[0], time: "21:30" }; // 今ある記録に時刻を書き足す
    return r;
  };
  p.PL.verifyPastePlacenta = () => [];
  assertRefused(p, p.env.IL.commit(p.s, pplan), "VERIFY_FAILED");
});

test("案を作る処理に渡すもの：base・plan の写し・now だけ。plan に backupText は無く、prevRaw も state も渡らない。plan を書き換えられても commit の検査は変わらない", () => {
  const t = setupPaste({ mutate: withLegacy });
  const plan = skinPlan(t, [replaceRow(t)], { baselines: [t.raw, t.raw], backup: t.backup });
  const seen = [];
  const orig = t.PL._planPasteSkin.bind(t.PL);
  t.PL._planPasteSkin = (...a) => {
    seen.push(a);
    return orig(...a);
  };
  const r = t.env.IL.commit(t.s, plan);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].length >= 3, true);
  assert.equal("backupText" in seen[0][1], false, "plan に backupText が無い");
  assert.notEqual(seen[0][1], plan, "plan の写しを渡す");
  assert.ok(!JSON.stringify(seen[0][1]).includes("bodyGarden"), "保存データの文字列は渡らない");
  assert.equal(JSON.stringify(plan).includes(t.backup.slice(10, 40)) || plan.backupText === t.backup, true);
  assert.equal(plan.backupText, t.backup, "渡した plan は書き換えない");
});

// ============ バックアップの証明（K4） ============

test("バックアップの証明: backupText が無い・壊れている・別の内容・別の形のファイル・基準が1つだけ → すべて断る（BACKUP_REQUIRED）。setItem は0回", () => {
  const t = setupPaste({ mutate: withLegacy });
  const rep = replaceRow(t);
  const other = clone(t.s);
  other.skinEntries.push(skinRec({ id: 9, date: "2031-09-30", total: 77 }));
  const variants = {
    "backupText が無い": { baselines: [t.raw, t.raw] },
    "backupText が数": { baselines: [t.raw, t.raw], backup: 5 },
    "backupText が null": { baselines: [t.raw, t.raw], backup: null },
    "壊れている": { baselines: [t.raw, t.raw], backup: "not json" },
    "空": { baselines: [t.raw, t.raw], backup: "" },
    "別の内容": { baselines: [t.raw, t.raw], backup: t.env.Backup.serialize(other) },
    "別の形（状態をそのまま）": { baselines: [t.raw, t.raw], backup: t.raw },
    "基準が1つだけ": { baselines: [t.raw], backup: t.backup },
  };
  for (const [name, o] of Object.entries(variants)) {
    const plan = skinPlan(t, [rep], o);
    assertRefused(t, t.env.IL.commit(t.s, plan), "PLAN_INVALID", { reason: "BACKUP_REQUIRED" });
  }
  // 合えば通る（前に書き出したファイルでも、今の内容と同じなら使える）
  assert.equal(t.env.IL.commit(t.s, skinPlan(t, [rep], { baselines: [t.raw, t.raw], backup: t.backup })).ok, true);
});

test("バックアップの証明: 追加だけなら要らない。置き換えが無いのに backupText や2つ目の基準があれば断る。置き換えをやめると外れる", () => {
  const t = setupPaste();
  const rows = [srow(0, "2031-10-01", 1)];
  assert.equal(skinPlan(t, rows).backupText, undefined);
  assertRefused(t, t.env.IL.commit(t.s, skinPlan(t, rows, { backup: t.backup })), "PLAN_INVALID", { reason: "BACKUP_UNEXPECTED" });
  assertRefused(t, t.env.IL.commit(t.s, skinPlan(t, rows, { baselines: [t.raw, t.raw] })), "PLAN_INVALID", { reason: "BACKUP_UNEXPECTED" });
  assert.equal(t.env.IL.commit(t.s, skinPlan(t, rows)).ok, true);
});

test("バックアップの証明: バックアップのあとで記録が変われば STALE_PREVIEW（backup）。後半に置き換えがあるときは、前のファイルは使えない", () => {
  const t = setupPaste({ mutate: withLegacy });
  const oldRaw = t.raw;
  const oldBackup = t.backup;
  // 前半の登録で内容が変わった（別の記録が増えた）あと、後半に置き換えがある
  const first = t.env.IL.commit(t.s, skinPlan(t, [srow(0, "2031-10-01", 1)]));
  assert.equal(first.ok, true);
  const raw2 = t.env.ls.map.get(t.env.STORAGE_KEY);
  t.raw = raw2;
  t.snap = JSON.stringify(t.s);
  t.before = t.controls();
  t.reset();
  const rep = replaceFor(t, srow(0, "2031-09-03", 7));
  // 前のファイル（前半の前の内容）と基準
  const plan = skinPlan(t, [rep], { baselines: [oldRaw, raw2], backup: oldBackup });
  assertRefused(t, t.env.IL.commit(t.s, plan), "STALE_PREVIEW", { against: "backup" });
  // 今の内容の新しいバックアップなら通る
  const fresh = skinPlan(t, [rep], { baselines: [raw2, raw2], backup: t.env.Backup.serialize(t.s) });
  assert.equal(t.env.IL.commit(t.s, fresh).ok, true);
});

// ============ 文章の読み直し（R1）と、区分のやり直し ============

test("読み直し: commit に直接渡した、画面の申告と文章が合わない案は、setItem が0回のまま断る（行の落とし・形の偽り・issues・editedKeys・見出し・並びの確認）", () => {
  const cells = FIELDS.map((k) => vals(1)[k]);
  const b = srow(0, "2031-10-01", 1, { form: "B", cells });
  const unread = { kind: "unread", key: "suibun", raw: "xx", resolution: null };
  const blank = { ...vals(1), suibun: "" };
  const cases = {
    "同じ日の1件目を落とした": () => ({ rows: [srow(1, "2031-10-01", 2)], text: skinText([srow(0, "2031-10-01", 1), srow(1, "2031-10-01", 2)]) }),
    "形Bを形Aと偽った": () => ({ rows: [{ ...b, form: "A", cells: undefined }], text: skinText([b]) }),
    "読めなかった項目を空にして issues を消した": () => ({ rows: [srow(0, "2031-10-01", 1, { values: blank })], text: skinText([srow(0, "2031-10-01", 1, { values: blank, issues: [unread] })]) }),
    "editedKeys に無い値の違い": () => ({ rows: [srow(0, "2031-10-01", 1, { values: { ...vals(1), total: "55" } })], text: skinText([srow(0, "2031-10-01", 1)]) }),
    "見出しの順が違うのに columnCheck を作った": () => ({ rows: [b], columnCheck: { rowId: 0, cells }, text: skinText([b], { headerOrderBad: true }) }),
    "columnCheck の rowId が違う": () => ({ rows: [b], columnCheck: { rowId: 4, cells }, text: skinText([b]) }),
    "形Bに columnCheck が無い": () => ({ rows: [b], text: skinText([b]) }),
    "解析の結果が使えない": () => ({ rows: [srow(0, "2031-10-01", 1)], text: "STUB:" + JSON.stringify({ ok: false, message: "x" }) }),
  };
  for (const [name, make] of Object.entries(cases)) {
    const t = setupPaste();
    const c = make();
    const input = { text: c.text, rows: c.rows.map(strip), columnCheck: c.columnCheck };
    // 形の検査（makeSkinPlan）は通る案を、commit に直接渡す
    const made = t.PL.makeSkinPlan(t.s, input, NOW, [t.raw]);
    const plan = made.ok ? made.plan : { kind: "pasteSkin", baselines: [t.raw], text: c.text, rows: input.rows, columnCheck: c.columnCheck === undefined ? null : c.columnCheck, priorDates: [], expect: "x" };
    const r = t.env.IL.commit(t.s, plan);
    assertRefused(t, r, "PLAN_INVALID");
  }
  // 解析が未実装なら断る
  const t = setupPaste();
  const plan = skinPlan(t, [srow(0, "2031-10-01", 1)]);
  vm.runInContext("delete PasteLogic.parseSkin;", t.env.ctx);
  assertRefused(t, t.env.IL.commit(t.s, plan), "PLAN_INVALID");
  // Placenta
  const p = setupPaste();
  const pplan = placentaPlan(p, [prow(0, "2031-10-01", 2, { time: "21:30" })]);
  vm.runInContext("delete PasteLogic.parsePlacenta;", p.env.ctx);
  assertRefused(p, p.env.IL.commit(p.s, pplan), "PLAN_INVALID");
});

test("読み直し（Placenta）: 読めない行を落とした案・problem を消した案・時刻を変えた案・editedKeys に本数を入れた案を断る", () => {
  const unreadable = prow(0, "2031-10-01", 2, { problem: "時刻が正しくありません：25:00", action: "skip" });
  const cases = {
    "読めない行を落とした": () => ({ rows: [prow(1, "2031-10-08", 3)], text: placentaText([unreadable, prow(1, "2031-10-08", 3)]) }),
    "problem を消した": () => ({ rows: [{ ...unreadable, problem: null, action: "addNew" }, prow(1, "2031-10-08", 3)], text: placentaText([unreadable, prow(1, "2031-10-08", 3)]) }),
    "時刻を変えた": () => ({ rows: [prow(0, "2031-10-01", 2, { time: "08:00" })], text: placentaText([prow(0, "2031-10-01", 2, { time: "21:30" })]) }),
    "時刻を足した": () => ({ rows: [prow(0, "2031-10-01", 2, { time: "08:00" })], text: placentaText([prow(0, "2031-10-01", 2)]) }),
    "editedKeys に本数": () => ({ rows: [prow(0, "2031-10-01", 3, { editedKeys: ["ampoules"] })], text: placentaText([prow(0, "2031-10-01", 2)]) }),
    "replace を直接渡す": () => ({ rows: [prow(0, "2031-10-01", 2, { action: "replace" })], text: placentaText([prow(0, "2031-10-01", 2)]) }),
    "replace に target": () => ({ rows: [{ ...prow(0, "2031-10-01", 2, { action: "replace" }), target: { id: 1, createdAt: NOW_ISO, updatedAt: null }, confirmed: "x", cleared: [] }], text: placentaText([prow(0, "2031-10-01", 2)]) }),
  };
  for (const [name, make] of Object.entries(cases)) {
    const t = setupPaste();
    const c = make();
    const plan = { kind: "pastePlacenta", baselines: [t.raw], productName: PRODUCT, text: c.text, rows: c.rows, priorDates: [], expect: "x" };
    assertRefused(t, t.env.IL.commit(t.s, plan), "PLAN_INVALID");
  }
  // 薬剤名が無い・空・空白だけなら、commit が断り、「ラエンネック」が入らない
  for (const productName of [undefined, null, "", "   ", 5]) {
    const t = setupPaste();
    const plan = { ...placentaPlan(t, [prow(0, "2031-10-01", 2)]), productName };
    assertRefused(t, t.env.IL.commit(t.s, plan), "PLAN_INVALID");
    assert.ok(!t.env.ls.map.get(t.env.STORAGE_KEY).includes("ラエンネック"));
  }
});

test("区分のやり直し: 確認のあとで同じ日の記録が増えたら、PLAN_INVALID ではなく STALE_PREVIEW（preview）。内容は書かない", () => {
  const t = setupPaste();
  const plan = skinPlan(t, [srow(0, "2031-10-01", 1)]);
  // 別の画面で、同じ日の記録が保存された
  t.s.skinEntries.push(skinRec({ id: 3, date: "2031-10-01", total: 70, memo: "架空メモ別" }));
  const raw = JSON.stringify(t.s);
  t.env.ls.map.set(t.env.STORAGE_KEY, raw);
  t.raw = raw;
  t.snap = JSON.stringify(t.s);
  // 基準はいまの内容に取り直した（確認画面が作り直されたあと）が、区分の控え（expect）は古い
  assertRefused(t, t.env.IL.commit(t.s, { ...plan, baselines: [raw] }), "STALE_PREVIEW", { against: "preview" });
  // 置き換えの確認も、今の記録が変われば外れる
  const u = setupPaste({ mutate: withLegacy });
  const rplan = skinPlan(u, [replaceRow(u)], { baselines: [u.raw, u.raw], backup: u.backup });
  u.s.skinEntries[0] = { ...u.s.skinEntries[0], total: 60, updatedAt: "2031-11-01T00:00:00.000Z" };
  const raw2 = JSON.stringify(u.s);
  u.env.ls.map.set(u.env.STORAGE_KEY, raw2);
  u.raw = raw2;
  u.snap = JSON.stringify(u.s);
  assertRefused(u, u.env.IL.commit(u.s, { ...rplan, baselines: [raw2, raw2], backupText: u.env.Backup.serialize(u.s) }), "STALE_PREVIEW", { against: "preview" });
});

// ============ 置き換えの検査（commit 経由） ============

test("置き換え（commit）: 確認が無い・cleared が足りない・多い・相手が違う日・相手が見つからない・登録済みの行の相手 → すべて断る。順番だけ違う cleared は通る", () => {
  const rep = (t) => replaceRow(t);
  const make = (mod) => {
    const t = setupPaste({ mutate: withLegacy });
    const row = mod(rep(t), t);
    // 形の検査を通らない行は、makeSkinPlan が先に断る（画面の前で止まる）。commit に直接渡す
    const plan = { kind: "pasteSkin", baselines: [t.raw, t.raw], backupText: t.backup, text: skinText([row, srow(1, "2031-10-08", 2)]), rows: [strip(row), strip(srow(1, "2031-10-08", 2))], columnCheck: null, priorDates: [], expect: "x" };
    plan.expect = t.PL.skinExpect(t.s, plan, NOW);
    return { t, plan };
  };
  const bad = {
    "confirmed を変えた": (r) => ({ ...r, confirmed: r.confirmed + " " }),
    "cleared が足りない": (r) => ({ ...r, cleared: r.cleared.slice(1) }),
    "cleared が多い": (r) => ({ ...r, cleared: [...r.cleared, "kime"] }),
    "cleared が空": (r) => ({ ...r, cleared: [] }),
    "相手が別の日の記録": (r, t) => replaceFor(t, srow(0, "2031-09-03", 7, { values: { ...vals(7), suibun: "" }, memo: "" }), t.s.skinEntries[1]),
    "相手が無い": (r) => ({ ...r, target: { ...r.target, id: 99 } }),
    "相手の updatedAt が違う": (r) => ({ ...r, target: { ...r.target, updatedAt: "2031-12-01T00:00:00.000Z" } }),
    "emptyAll": (r) => ({ ...r, issues: [{ kind: "unread", key: "suibun", raw: "xx", resolution: "emptyAll" }] }),
  };
  for (const [name, f] of Object.entries(bad)) {
    const { t, plan } = make(f);
    const r = t.env.IL.commit(t.s, plan);
    assertRefused(t, r, "PLAN_INVALID");
  }
  const ok = make((r) => ({ ...r, cleared: r.cleared.slice().reverse() }));
  assert.equal(ok.t.env.IL.commit(ok.t.s, ok.plan).ok, true);
});

test("置き換え（commit）: 作成時刻が確定の時刻と同じ記録は置き換えない。同じ相手に2行は不可", () => {
  const t = setupPaste({ mutate: (s) => ((s.skinEntries[0] = { ...s.skinEntries[0], createdAt: NOW_ISO, updatedAt: NOW_ISO }), (s.skinEntries[0].memo = "架空メモ旧")) });
  const plan = skinPlan(t, [replaceRow(t)], { baselines: [t.raw, t.raw], backup: t.backup });
  assertRefused(t, t.env.IL.commit(t.s, plan), "PLAN_INVALID");
  const u = setupPaste({ mutate: withLegacy });
  const a = replaceFor(u, srow(0, "2031-09-03", 7));
  const b = replaceFor(u, srow(1, "2031-09-03", 8));
  const planU = skinPlan(u, [a, b], { baselines: [u.raw, u.raw], backup: u.backup });
  assertRefused(u, u.env.IL.commit(u.s, planU), "PLAN_INVALID");
});

// ============ 失敗のときは、書かない・控えを触らない ============

test("失敗の前後で、控え4種は1文字も変わらず、removeItem・clear は呼ばれない（4種の確定・主な失敗）", () => {
  const scenarios = {
    成功: () => {},
    READ_ONLY: (t) => (t.env.Storage.readOnly = true),
    STALE_PREVIEW: (t) => (t.plan.baselines = ["{}"]),
    容量不足: (t) => (t.env.ls.setHook = () => "throw"),
    STALE_TAB: (t) => (t.env.ls.getHook = (k, n) => (n === 3 ? { value: JSON.stringify({ ...JSON.parse(t.raw), profile: {} }) } : undefined)),
    ROLLED_BACK: (t) => (t.env.ls.getHook = (k, n) => (n === 3 ? { value: "" } : undefined)),
    UNKNOWN_STATE: (t) => (t.env.ls.getHook = (k, n) => (n === 2 ? { value: "" } : undefined)),
    VERIFY_FAILED: (t) => (t.PL.verifyPasteSkin = () => ["x"]),
  };
  for (const kind of ["pasteSkin", "pastePlacenta", "undoPasteSkin", "undoPastePlacenta"]) {
    for (const [name, arrange] of Object.entries(scenarios)) {
      const t = setupPaste();
      if (kind.startsWith("undo")) {
        // 取り消す記録を先に足しておく
        const res = t.env.IL.commit(t.s, kind === "undoPasteSkin" ? skinPlan(t, [srow(0, "2031-10-01", 1)]) : placentaPlan(t, [prow(0, "2031-10-01", 2)]));
        assert.equal(res.ok, true);
        t.raw = t.env.ls.map.get(t.env.STORAGE_KEY);
        t.snap = JSON.stringify(t.s);
        t.before = t.controls();
        t.reset();
        t.env.saved = 0;
      }
      t.plan = kind === "pasteSkin" ? skinPlan(t, [srow(0, "2031-10-08", 2)]) : kind === "pastePlacenta" ? placentaPlan(t, [prow(0, "2031-10-08", 2)]) : t.PL.makeUndoPlan(t.s, kind, NOW_ISO, [t.raw]).plan;
      arrange(t);
      const r = t.env.IL.commit(t.s, t.plan);
      assert.equal(t.controls(), t.before, `${kind}/${name}`);
      assert.deepEqual([...t.env.ls.removeCalls], [], `${kind}/${name}`);
      assert.equal(t.env.ls.setCalls.some((k) => H.CONTROL_KEYS(k)), false, `${kind}/${name}`);
      if (name !== "成功" && name !== "VERIFY_FAILED") assert.equal(r.ok, false, `${kind}/${name}`);
      if (name === "VERIFY_FAILED" && kind === "pasteSkin") assert.equal(r.code, "VERIFY_FAILED");
    }
  }
});

test("失敗のとき state は前のまま・onSaved は0回（容量不足は NOT_WRITTEN。控えは消さない）", () => {
  const t = setupPaste();
  const plan = skinPlan(t, [srow(0, "2031-10-01", 1)]);
  t.env.ls.setHook = () => "throw";
  const r = t.env.IL.commit(t.s, plan);
  assert.equal(r.code, "NOT_WRITTEN");
  assert.equal(r.quota, true);
  assertUntouched(t);
  const u = setupPaste();
  u.env.Storage.readOnly = true;
  assertRefused(u, u.env.IL.commit(u.s, skinPlan(u, [srow(0, "2031-10-01", 1)])), "READ_ONLY");
});

// ============ 上限・形 ============

test("上限: 101件・6万字超・50万字超は、commit に直接渡しても断る。100件・6万字は通る", () => {
  const t = setupPaste();
  const many = (n) => Array.from({ length: n }, (_, i) => srow(i, `2031-${String(1 + (i % 9)).padStart(2, "0")}-${String(1 + Math.floor(i / 9)).padStart(2, "0")}`, 1 + (i % 50)));
  const rows101 = many(101);
  const plan101 = { kind: "pasteSkin", baselines: [t.raw], text: skinText(rows101), rows: rows101.map(strip), columnCheck: null, priorDates: [], expect: "x" };
  assertRefused(t, t.env.IL.commit(t.s, plan101), "PLAN_INVALID");
  const ok100 = skinPlan(t, many(100).map((r) => ({ ...r, action: "skip" })).map((r, i) => (i === 0 ? { ...r, action: "addNew" } : r)));
  assert.equal(ok100.rows.length, 100);
  const long = skinPlan(t, [srow(0, "2031-10-01", 1)], { parse: { chars: 60001 } });
  assertRefused(t, t.env.IL.commit(t.s, long), "PLAN_INVALID");
  assertRefused(t, t.env.IL.commit(t.s, { ...skinPlan(t, [srow(0, "2031-10-01", 1)]), text: "STUB:" + "x".repeat(500000) }), "PLAN_INVALID");
  assert.equal(t.env.IL.commit(t.s, skinPlan(t, [srow(0, "2031-10-01", 1)], { parse: { chars: 60000 } })).ok, true);
});

test("読み込みの順：import-logic.js の新しい種類の呼び出しは、PasteLogic の関数を名前で引く（差し替えが効く）。import・undo の動きは同じ関数を呼ぶ", () => {
  const t = setupPaste();
  const plan = skinPlan(t, [srow(0, "2031-10-01", 1)]);
  const calls = [];
  const orig = t.PL._planPasteSkin.bind(t.PL);
  t.PL._planPasteSkin = (...a) => (calls.push("plan"), orig(...a));
  const origV = t.PL.verifyPasteSkin.bind(t.PL);
  t.PL.verifyPasteSkin = (...a) => (calls.push("verify"), origV(...a));
  assert.equal(t.env.IL.commit(t.s, plan).ok, true);
  deq(calls, ["plan", "verify"]);
  // 取り込みは今まで通り _planImport を名前で引く
  const u = setupPaste();
  let hit = 0;
  const origI = u.env.IL._planImport.bind(u.env.IL);
  u.env.IL._planImport = (...a) => (hit++, origI(...a));
  const made = H.importPlan(u.env, u.s, H.appendixInput(u.env));
  assert.equal(u.env.IL.commit(u.s, made.plan).ok, true);
  assert.equal(hit, 1);
});
