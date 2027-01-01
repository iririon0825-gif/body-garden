// v36.5.1 まとめて入力の画面（PasteUI）：確認・置き換え・バックアップ照合・件数・区切りの進行・失敗 F1〜F3・取り消し・更新との関係。
// 偽の画面（innerHTML と押した操作）で動かす。すべて架空のデータ（2031年・「架空メモ」）。実データ・本番の保存領域には触れない。

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const U = require("./paste-ui-helpers");

const { setupUI, read, SKIN_LINE, SKIN_HEADER } = U;
const flush = () => new Promise((r) => setTimeout(r, 5));
const colOn = (x) => x.change({ pasteCol: "1" }, { checked: true, type: "checkbox" });
// 文章を貼り、確認画面まで進め、形B の並びの確認も済ませる
function toConfirm(x, lines, { col = true } = {}) {
  x.check(Array.isArray(lines) ? lines.join("\n") : lines);
  if (col && x.s().parsed && x.s().parsed.columnCheckRow) colOn(x);
  x.draw();
  return x;
}
const ymd = (i) => {
  const d = new Date(2031, 0, 1 + i);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const manyLines = (n, mod = 20) => Array.from({ length: n }, (_, i) => SKIN_LINE(ymd(i), i % mod));

// ---------- P1 貼り付け ----------

test("P1: 文章が空のうちは「内容を確認」を押せない。貼ると押せる。受け付ける形は ⓘ の中（初めは閉じている）", () => {
  const x = setupUI();
  x.draw();
  assert.match(x.html(), /data-paste-act="check"[^>]* disabled/);
  assert.match(x.html(), /<details class="bowel-details import-info" data-paste-open="forms">/);
  assert.doesNotMatch(x.html(), /data-paste-open="forms" open/);
  x.type(SKIN_LINE("2031-11-10", 1));
  x.draw();
  assert.doesNotMatch(x.html(), /data-paste-act="check"[^>]* disabled/);
  assert.match(x.text(), /まとめて貼り付ける/);
});

test("P1: 保存できない状態では確認へ進めない", () => {
  const x = setupUI();
  x.env.Storage.readOnly = true;
  x.type(SKIN_LINE("2031-11-10", 1));
  x.draw();
  assert.match(x.html(), /data-paste-act="check"[^>]* disabled/);
  x.act("check");
  assert.equal(x.s().stage, "input");
  assert.match(x.text(), /いまは変更を保存できません/);
});

test("P1: 読めない文章は理由を出して貼り付け画面に残る（旧ツールの CSV・タブ区切り）", () => {
  const x = setupUI();
  x.type("日付, 季節, 肌スコア\n2031-11-10, 夏, 70");
  x.draw();
  x.act("check");
  assert.equal(x.s().stage, "input");
  assert.ok(x.s().msg.length > 0);
  x.draw();
  assert.match(x.html(), /form-error/);
});

// ---------- P2 確認（保存しない）・追加 ----------

test("P2: 確認画面までは何も保存しない。新規の行は初めから「追加する」。押すまで保存データは変わらない", () => {
  const x = setupUI();
  const before = x.rawNow();
  toConfirm(x, [SKIN_LINE("2031-11-10", 1), SKIN_LINE("2031-11-11", 2)]);
  assert.equal(x.s().stage, "confirm");
  assert.match(x.text(), /確認（まだ保存していません）/);
  assert.deepEqual(Array.from(x.s().rows.map((r) => r.action)), ["addNew", "addNew"]);
  assert.equal(x.rawNow(), before);
  assert.equal(x.env.ls.stateSets, 0);
});

test("P2: 形B は並びの確認を入れるまで押せない（押しても保存しない）。入れると押せて、登録される", () => {
  const x = setupUI();
  toConfirm(x, [SKIN_LINE("2031-11-10", 1)], { col: false });
  assert.match(x.text(), /並びの確認/);
  assert.match(x.text(), /見出しが無いので、並びが正しいかをアプリでは確かめられません/);
  assert.match(x.html(), /data-paste-act="commit"[^>]* disabled/);
  assert.match(x.text(), /並びを確認してください/);
  const before = x.rawNow();
  x.act("commit");
  assert.equal(x.rawNow(), before, "押せない状態では保存しない");
  assert.equal(x.s().stage, "confirm");
  colOn(x);
  x.draw();
  assert.doesNotMatch(x.html(), /data-paste-act="commit"[^>]* disabled/);
  x.act("commit");
  assert.equal(x.s().stage, "result");
  assert.equal(x.state.skinEntries.length, 3);
});

test("P2: 見出しの順が違う文章は、形B の行を追加できない", () => {
  const x = setupUI();
  const bad = "日付, 肌年齢, 肌スコア, シミ, シワ, キメ, 水分, くすみ, 毛穴, 弾力, 下顔ハリ, 上顔ハリ, メモ";
  toConfirm(x, [bad, SKIN_LINE("2031-11-10", 1)], { col: false });
  assert.equal(x.s().parsed.headerOrderBad, true);
  assert.deepEqual(Array.from(x.s().rows.map((r) => r.action)), ["skip"]);
  assert.match(x.text(), /見出しの順が違います/);
  assert.match(x.text(), /追加する行がありません/);
  assert.match(x.html(), /data-paste-act="commit"[^>]* disabled/);
});

test("結果（Q3）: 登録のあと、登録した・追加しなかった・まだ登録していないの3つと、前後の件数・照合を出す", () => {
  const x = setupUI();
  const e = x.state.skinEntries[0];
  toConfirm(x, [SKIN_LINE("2031-11-10", 1), SKIN_LINE(e.date, 7)]); // 2行目は同じ日 → 初めは追加しない
  assert.deepEqual(Array.from(x.s().rows.map((r) => r.action)), ["addNew", "skip"]);
  x.act("commit");
  x.draw();
  const t = x.text();
  assert.match(t, /登録しました/);
  assert.match(t, /1 登録した 1 追加しなかった 0 まだ登録していない/);
  assert.match(t, /肌の記録 2 → 3件/);
  assert.match(t, /確認画面の内容と一致/);
  assert.match(t, /追加しなかった1件/);
  assert.match(t, /同じ日の記録がある1/);
  assert.equal(x.state.skinEntries.length, 3);
});

test("履歴: 登録した回が「取り消す」つきで並ぶ。保存できないときは押せない", () => {
  const x = setupUI();
  assert.equal(x.PU.historyHtml("skin", x.ui.state), "");
  toConfirm(x, [SKIN_LINE("2031-11-10", 1)]);
  x.act("commit");
  const h = x.PU.historyHtml("skin", x.ui.state);
  assert.match(h, /data-paste-act="undo-open"/);
  assert.match(h.replace(/<[^>]+>/g, " "), /まとめて登録/);
  x.env.Storage.readOnly = true;
  assert.match(x.PU.historyHtml("skin", x.ui.state), /data-paste-act="undo-open"[^>]* disabled/);
});

// ---------- 読めなかった項目・編集 ----------

test("読めなかった項目: 初めは「追加しない」。「空にする」か「空のまま追加する」を選ぶまで追加できない。選ぶとその欄は空で保存される", () => {
  const x = setupUI();
  toConfirm(x, "2031-11-10 肌スコア 70 肌年齢 30 水分 xx", { col: false });
  const r = x.s().rows[0];
  assert.equal(r.action, "skip");
  assert.equal(r.issues.length, 1);
  assert.match(x.text(), /水分が読めません/);
  assert.match(x.text(), /空のまま追加する/);
  assert.match(x.html(), /data-paste-sel="0"[^>]* disabled/);
  // 選ぶ前に「追加する」にしても、追加へは進めない
  x.change({ pasteSel: "0" }, { checked: true, value: "addNew", type: "checkbox" });
  x.draw();
  const before = x.rawNow();
  x.act("commit");
  assert.equal(x.rawNow(), before);
  x.act("issue-empty", { pasteRow: "0", pasteIssue: "0" });
  x.draw();
  assert.equal(r.issues[0].resolution, "empty");
  assert.doesNotMatch(x.html(), /data-paste-sel="0"[^>]* disabled/);
  x.change({ pasteSel: "0" }, { checked: true, value: "addNew", type: "checkbox" });
  x.draw();
  x.act("commit");
  assert.equal(x.s().stage, "result");
  const saved = x.state.skinEntries.find((e) => e.date === "2031-11-10");
  assert.equal(saved.total, 70);
  assert.equal(saved.suibun, null);
});

test("編集: 値を直すと、本人の入力操作の分だけ editedKeys に入り、直した値が保存される。元に戻せば外れる", () => {
  const x = setupUI();
  toConfirm(x, "2031-11-10 肌スコア 70 肌年齢 30");
  x.field(0, "total", "75");
  assert.deepEqual(Array.from(x.s().rows[0].edited), ["total"]);
  x.field(0, "total", "70");
  assert.deepEqual(Array.from(x.s().rows[0].edited), []);
  x.field(0, "total", "75");
  x.draw();
  assert.match(x.text(), /直した項目：肌スコア/);
  x.act("commit");
  assert.equal(x.s().stage, "result");
  assert.equal(x.state.skinEntries.find((e) => e.date === "2031-11-10").total, 75);
});

test("編集: 範囲外の値・未来の日付の行は追加できない（押せない理由が出る）", () => {
  const x = setupUI();
  toConfirm(x, "2031-11-10 肌スコア 70");
  x.field(0, "total", "999");
  x.draw();
  assert.match(x.html(), /data-paste-act="commit"[^>]* disabled/);
  assert.match(x.text(), /直すまで追加できません/);
  assert.match(x.text(), /肌スコアは0〜100で入力してください/);
  const before = x.rawNow();
  x.act("commit");
  assert.equal(x.rawNow(), before);
});

test("押した時点の読み直し（M4）: 画面の欄がメモリと違えば、保存せずに名前を出して止める。もう一度押すと、その内容で進む", () => {
  const x = setupUI();
  toConfirm(x, "2031-11-10 肌スコア 70");
  x.draw();
  // input が来なかった欄（日本語入力の途中など）の代役
  x.root.fields = [{ dataset: { pasteF: "total", pasteRow: "0" }, value: "73" }];
  const before = x.rawNow();
  x.act("commit");
  assert.equal(x.rawNow(), before);
  assert.match(x.s().notice, /内容が変わりました。確かめてから、もう一度押してください/);
  assert.match(x.s().notice, /肌スコア/);
  x.draw();
  assert.match(x.text(), /内容が変わりました/);
  x.act("commit");
  assert.equal(x.s().stage, "result");
  assert.equal(x.state.skinEntries.find((e) => e.date === "2031-11-10").total, 73);
});

// ---------- 置き換え（K3・K4） ----------

function replaceFlow({ text } = {}) {
  const x = setupUI();
  const e = x.state.skinEntries[0];
  toConfirm(x, text || `${e.date} 肌スコア 75 肌年齢 35`);
  x.change({ pasteSel: "0" }, { value: "replace", type: "radio" });
  x.draw();
  return { x, e };
}

test("置き換え(K3): 消える項目を、項目名と今の値つきで明示する。2つのチェックがそろうまで先へ進めない", () => {
  const { x } = replaceFlow();
  assert.equal(x.s().rows[0].action, "replace");
  assert.equal(x.s().rows[0].target.id, 1, "相手が1件なら自動で選ぶ");
  x.act("replace-open", { pasteRow: "0" });
  x.draw();
  const t = x.text();
  assert.match(t, /今の記録を置き換えますか/);
  assert.match(t, /消える項目/);
  assert.match(t, /シミ（今の値：51）/);
  assert.match(t, /メモ（今の内容：架空メモ0）/);
  assert.match(x.html(), /data-paste-act="replace-done"[^>]* disabled/);
  x.change({ pasteAck: "replace" }, { checked: true, type: "checkbox" });
  x.draw();
  assert.match(x.html(), /data-paste-act="replace-done"[^>]* disabled/, "消える項目の確認が残っている");
  x.change({ pasteAck: "clear" }, { checked: true, type: "checkbox" });
  x.draw();
  assert.doesNotMatch(x.html(), /data-paste-act="replace-done"[^>]* disabled/);
  assert.ok(x.s().rows[0].confirmed);
  assert.ok(x.s().rows[0].cleared.includes("shimi"));
  assert.equal(x.env.ls.stateSets, 0, "確認の間は保存しない");
});

test("置き換え(K3): 置き換えを選んでも、確認が済むまで先へ進めない。「やめる」は追加しないに戻す", () => {
  const { x } = replaceFlow();
  assert.match(x.html(), /data-paste-act="to-backup"[^>]* disabled/);
  assert.match(x.text(), /置き換えの確認が1件残っています/);
  x.act("replace-open", { pasteRow: "0" });
  x.act("replace-cancel");
  assert.equal(x.s().rows[0].action, "skip");
  assert.equal(x.s().stage, "confirm");
});

test("置き換え(K4): 置き換えが1件でもあれば、バックアップの書き出し→選び直して照合が済むまで登録できない。違うファイルでは進めない", async () => {
  const { x } = replaceFlow();
  x.act("replace-open", { pasteRow: "0" });
  x.change({ pasteAck: "clear" }, { checked: true, type: "checkbox" });
  x.change({ pasteAck: "replace" }, { checked: true, type: "checkbox" });
  x.act("replace-done");
  assert.equal(x.s().stage, "backup");
  x.draw();
  assert.match(x.text(), /置き換えの前のバックアップ（必須）/);
  assert.match(x.html(), /data-paste-act="commit"[^>]* disabled/);
  const before = x.rawNow();
  // 照合が済んでいない状態で押しても、保存しない
  x.act("commit");
  assert.equal(x.rawNow(), before);
  assert.equal(x.env.ls.stateSets, 0);
  // 書き出す
  x.act("backup-export");
  await flush();
  assert.equal(x.exported.length, 1);
  // 違う内容のファイル
  const other = JSON.parse(JSON.stringify(x.state));
  other.skinEntries = other.skinEntries.slice(1);
  x.PU._checkBackup("skin", x.env.Backup.serialize(other));
  x.draw();
  assert.equal(x.s().backup.status, "diff");
  assert.match(x.text(), /今の内容と違うファイルです/);
  assert.match(x.html(), /data-paste-act="commit"[^>]* disabled/);
  x.act("commit");
  assert.equal(x.rawNow(), before);
  // 読めないファイル
  x.PU._checkBackup("skin", "{ not json");
  assert.equal(x.s().backup.status, "invalid");
  // 同じ内容
  x.PU._checkBackup("skin", x.backupText());
  x.draw();
  assert.match(x.text(), /✓ 今の内容と同じです/);
  assert.doesNotMatch(x.html(), /data-paste-act="commit"[^>]* disabled/);
  x.act("commit");
  assert.equal(x.s().stage, "result");
  const row = x.state.skinEntries.find((s) => s.id === 1);
  assert.equal(row.total, 75);
  assert.equal(row.shimi, null);
  assert.equal(x.s().backup.text, null, "照合したファイルは、登録が済んだら捨てる");
});

test("置き換えの結果: 置き換えた記録の前の値を、閉じるまで表示する。閉じるときは取り消しでは戻らないと分かる", async () => {
  const { x } = replaceFlow();
  x.act("replace-open", { pasteRow: "0" });
  x.change({ pasteAck: "clear" }, { checked: true, type: "checkbox" });
  x.change({ pasteAck: "replace" }, { checked: true, type: "checkbox" });
  x.act("replace-done");
  x.PU._checkBackup("skin", x.backupText());
  x.act("commit");
  x.draw();
  const t = x.text();
  assert.match(t, /うち置き換え 1件/);
  assert.match(t, /置き換えた1件の、前の値/);
  assert.match(t, /肌スコア61/);
  assert.match(t, /シミ51/);
  assert.equal(x.PU.hasDraft(), true, "前の値を出している間は、更新の再読み込みの前に確認を出す");
  x.act("close-anyway");
  assert.equal(x.PU._ss.skin, null);
  assert.equal(x.PU.hasDraft(), false);
});

test("置き換え: 置き換えをやめて追加だけにできる（バックアップの画面から）", () => {
  const { x } = replaceFlow({ text: undefined });
  x.act("replace-open", { pasteRow: "0" });
  x.change({ pasteAck: "clear" }, { checked: true, type: "checkbox" });
  x.change({ pasteAck: "replace" }, { checked: true, type: "checkbox" });
  x.act("replace-done");
  x.act("drop-replace");
  assert.equal(x.s().stage, "confirm");
  assert.equal(x.s().rows[0].action, "skip");
});

test("置き換え: 確認したあとで値を直すと、確認が外れる（前と後を見直す）", () => {
  const { x } = replaceFlow();
  x.act("replace-open", { pasteRow: "0" });
  x.change({ pasteAck: "clear" }, { checked: true, type: "checkbox" });
  x.change({ pasteAck: "replace" }, { checked: true, type: "checkbox" });
  assert.ok(x.s().rows[0].confirmed);
  x.act("replace-done");
  x.act("drop-replace");
  x.change({ pasteSel: "0" }, { value: "replace", type: "radio" });
  x.field(0, "total", "76");
  assert.equal(x.s().rows[0].confirmed, null);
  x.draw();
  assert.match(x.text(), /置き換えの確認が1件残っています/);
});

// ---------- 区切りの進行・件数（§5-6・§6） ----------

test("区切り: 100件を超えると分ける。はじめの区切りを登録し、「残りを続ける」で次へ。件数は3つに分けて、合計が合う", () => {
  const x = setupUI();
  x.type([SKIN_HEADER, ...manyLines(120)].join("\n"));
  x.draw();
  x.act("check");
  x.draw();
  assert.equal(x.s().stage, "overLimit");
  assert.match(x.text(), /120件あります/);
  assert.match(x.text(), /一度に登録できるのは100件までです/);
  assert.match(x.text(), /はじめの100件を確認する/);
  assert.equal(x.env.ls.stateSets, 0);
  x.act("start-chunks");
  colOn(x);
  x.draw();
  assert.match(x.text(), /1／2回目（100件・残り20件）/);
  x.act("commit");
  x.draw();
  assert.equal(x.s().stage, "result");
  const t = x.text();
  assert.match(t, /100件まで進みました/);
  assert.match(t, /全部で120件/);
  assert.match(t, /100 登録した 0 追加しなかった 20 まだ登録していない/);
  assert.match(t, /残り20件を続ける/);
  assert.match(t, /取り消すときも、それぞれ行います/);
  assert.equal(x.state.skinEntries.length, 102);
});

test("区切りの進行(P2): 追加も置き換えも無い区切りは、保存せずに「追加しないで進む」で先へ。履歴には残らず、最後の区切りで閉じられる", () => {
  const x = setupUI();
  x.type([SKIN_HEADER, ...manyLines(120)].join("\n"));
  x.draw();
  x.act("check");
  x.act("start-chunks");
  colOn(x);
  x.draw();
  // 1つ目の区切りは、すべて追加しない
  x.s().rows.forEach((r) => (r.action = "skip"));
  x.draw();
  assert.match(x.text(), /追加する行はありません/);
  assert.match(x.text(), /この100件は追加しないで、残り20件へ進む/);
  assert.match(x.text(), /保存は行いません。履歴にも残りません/);
  const before = x.rawNow();
  x.act("advance");
  assert.equal(x.rawNow(), before, "保存しない");
  assert.equal(x.env.ls.stateSets, 0);
  assert.equal(x.s().stage, "confirm");
  assert.equal(x.s().i, 1);
  assert.equal(x.s().tallies.length, 1);
  colOn(x);
  x.draw();
  x.s().rows.forEach((r) => (r.action = "skip"));
  x.draw();
  assert.match(x.text(), /追加しないで終える/);
  x.act("advance");
  assert.equal(x.s().stage, "result");
  x.draw();
  assert.match(x.text(), /追加しないで終えました/);
  assert.match(x.text(), /0 登録した 120 追加しなかった 0 まだ登録していない/);
  assert.equal(x.PU.historyHtml("skin", x.ui.state), "");
  assert.equal(x.env.ls.stateSets, 0);
});

test("区切り: 上限を超えた文章で、見出しの順が違うときは、はじめから分かる（形B は追加できない）", () => {
  const x = setupUI();
  const bad = "日付, 肌年齢, 肌スコア, シミ, シワ, キメ, 水分, くすみ, 毛穴, 弾力, 下顔ハリ, 上顔ハリ, メモ";
  x.type([bad, ...manyLines(120)].join("\n"));
  x.draw();
  x.act("check");
  x.draw();
  assert.equal(x.s().stage, "overLimit");
  assert.match(x.text(), /見出しの順が違います/);
});

test("区切り: 閉じようとすると、残りの文章があれば確認を出す。「残りの文章をコピー」と「このまま閉じる」", async () => {
  const x = setupUI();
  x.type([SKIN_HEADER, ...manyLines(120)].join("\n"));
  x.draw();
  x.act("check");
  x.act("start-chunks");
  colOn(x);
  x.act("commit");
  assert.equal(x.PU.hasDraft(), true);
  x.act("close");
  x.draw();
  assert.match(x.text(), /残り20件は、まだ登録していません/);
  assert.match(x.text(), /残りの文章をコピー/);
  assert.equal(x.closed || 0, 0);
  let copied = null;
  x.env.ctx.navigator.clipboard = { writeText: async (t) => (copied = t) };
  x.act("copy-rest");
  await flush();
  assert.ok(copied.startsWith(SKIN_HEADER), "見出しの行も一緒に入る");
  assert.equal(copied.split("\n").length, 21);
  assert.match(copied, new RegExp(ymd(100)));
  x.act("close-anyway");
  assert.equal(x.closed, 1);
  assert.equal(x.PU.hasDraft(), false);
});

// ---------- 失敗 F1〜F3（§5-5） ----------

test("失敗の文言(F1): 登録しなかった理由ごとに、画面の見出し・理由・ボタンが決まる", () => {
  const PU = setupUI().PU;
  const info = (f, ctx) => PU.failInfo(f, ctx);
  assert.equal(info({ code: "NOT_WRITTEN", quota: true }).head, "登録しませんでした");
  assert.match(info({ code: "NOT_WRITTEN", quota: true }).reason, /保存容量が足りません/);
  assert.deepEqual(Array.from(info({ code: "NOT_WRITTEN", quota: true }).buttons.map((b) => b.act)), ["storage", "back-confirm"]);
  assert.match(info({ code: "NOT_WRITTEN" }).reason, /保存できませんでした/);
  assert.match(info({ code: "ROLLED_BACK" }).reason, /前の内容に戻しました/);
  assert.match(info({ code: "SYNC_BUSY" }).reason, /同期の送信中/);
  assert.match(info({ code: "VERIFY_FAILED" }).reason, /照合が合いませんでした/);
  assert.match(info({ code: "STALE_PREVIEW", against: "backup" }).reason, /バックアップのあとで記録が変わりました/);
  assert.deepEqual(Array.from(info({ code: "STALE_PREVIEW", against: "backup" }).buttons.map((b) => b.act)), ["to-backup"]);
  assert.deepEqual(Array.from(info({ code: "STALE_PREVIEW", against: "preview" }).buttons.map((b) => b.act)), ["rebuild"]);
  assert.deepEqual(Array.from(info({ code: "PLAN_INVALID", reason: "BACKUP_REQUIRED" }).buttons.map((b) => b.act)), ["to-backup"]);
  assert.match(info({ code: "READ_ONLY" }).reason, /いまは変更を保存できません/);
  // 取り消しの失敗は「取り消しませんでした」
  assert.equal(info({ code: "NOT_WRITTEN" }, { undo: true }).head, "取り消しませんでした");
  assert.deepEqual(Array.from(info({ code: "STALE_PREVIEW", against: "preview" }, { undo: true }).buttons.map((b) => b.act)), ["undo-rebuild"]);
  // 途中の区切りで失敗: 前に登録した分は残っていると言う。別のタブで保存できないときは言い切らない
  const mid = info({ code: "NOT_WRITTEN" }, { mid: true, hasPrior: true, rows: 20, prior: 100, chunkTotal: 100 });
  assert.equal(mid.head, "今回の20件は、登録しませんでした");
  assert.match(mid.line, /前に登録した100件は、そのまま残っています/);
  const tab = info({ code: "READ_ONLY", staleTab: true }, { mid: true, hasPrior: true, rows: 20, prior: 100, chunkTotal: 100 });
  assert.match(tab.line, /別のタブの変更で変わっているかもしれません/);
  assert.doesNotMatch(tab.line, /そのまま残っています/);
  // F2
  const f2 = info({ code: "STATE_MISMATCH" }, {});
  assert.equal(f2.f2, true);
  assert.match(f2.head, /保存済みの内容と、画面の内容が違います/);
});

test("F1: 容量不足で書けないときは、記録は変わらず、直した値も残ったまま「もう一度確認する」で戻れる", () => {
  const x = setupUI();
  toConfirm(x, "2031-11-10 肌スコア 70");
  x.field(0, "total", "71");
  x.draw();
  const before = x.rawNow();
  x.env.ls.setHook = () => "throw";
  x.act("commit");
  assert.equal(x.s().stage, "fail");
  x.draw();
  const t = x.text();
  assert.match(t, /登録しませんでした/);
  assert.match(t, /記録は変わっていません/);
  assert.match(t, /保存容量が足りません/);
  assert.match(t, /貼り付けた文章をコピー/);
  assert.equal(x.rawNow(), before);
  x.env.ls.setHook = null;
  x.act("back-confirm");
  assert.equal(x.s().stage, "confirm");
  assert.equal(x.s().rows[0].values.total, "71", "直した値は残る");
  x.draw();
  x.act("commit");
  assert.equal(x.s().stage, "result");
});

test("F2: 保存データと画面の内容が違うとき（別のタブ）は、保存せず、書き出すまで再読み込みを押せない", async () => {
  const x = setupUI();
  toConfirm(x, "2031-11-10 肌スコア 70");
  const raw = x.rawNow();
  x.env.ls.getHook = (k, n) => (n === 3 ? { value: JSON.stringify({ ...JSON.parse(raw), profile: {} }) } : undefined);
  x.reset();
  x.act("commit");
  assert.equal(x.s().stage, "fail");
  x.draw();
  assert.match(x.text(), /保存済みの内容と、画面の内容が違います/);
  assert.match(x.html(), /data-paste-act="reload"[^>]* disabled/);
  x.env.ls.getHook = null;
  x.act("f2-export");
  await flush();
  assert.equal(x.exported.length, 1);
  x.draw();
  assert.doesNotMatch(x.html(), /data-paste-act="reload"[^>]* disabled/);
  assert.equal(x.PU.hasDraft(), false, "書き出したあとは、更新の確認は要らない");
});

test("F2: 書き出す前は、更新の再読み込みの前に確認を出す状態", () => {
  const x = setupUI();
  toConfirm(x, "2031-11-10 肌スコア 70");
  x.env.ls.map.set(x.env.STORAGE_KEY, JSON.stringify({ ...JSON.parse(x.rawNow()), profile: {} }));
  x.act("commit");
  assert.equal(x.s().stage, "fail");
  assert.equal(x.PU.hasDraft(), true);
});

test("F3: 書き込みのあとで保存データを確かめられないときは、登録の言い回しで F3 を出す。区切りの途中なら、残りの文章のコピーも出す", async () => {
  const x = setupUI();
  x.type([SKIN_HEADER, ...manyLines(120)].join("\n"));
  x.draw();
  x.act("check");
  x.act("start-chunks");
  colOn(x);
  x.draw();
  x.reset();
  x.env.ls.getHook = (k, n) => (n === 3 ? { value: "" } : undefined);
  x.act("commit");
  assert.equal(x.s().stage, "f3");
  const html = x.f3.innerHTML;
  assert.match(html, /保存データを確かめられません/);
  assert.match(html, /登録のあと、保存データを安全に確認できませんでした/);
  assert.match(html, /登録する前のデータを書き出す/);
  assert.doesNotMatch(html, /取り込みのあと/);
  assert.match(html, /今回の100件が登録できたかは、確かめられません/);
  assert.match(html, /残りの文章をコピー/);
  x.draw();
  assert.match(x.text(), /画面の上に出ている案内に従って/);
  assert.equal(x.PU.hasDraft(), false);
});

test("F3: v36.5 の取り込み・取り消しの F3 の言い回しは変わらない", () => {
  const x = setupUI();
  x.IU.openF3("import", "{}");
  assert.match(x.f3.innerHTML, /取り込みのあと、保存データを安全に確認できませんでした/);
  assert.match(x.f3.innerHTML, /取り込み前のデータを書き出す/);
  x.IU.openF3("undo", "{}");
  assert.match(x.f3.innerHTML, /取り消しのあと、保存データを安全に確認できませんでした/);
  assert.match(x.f3.innerHTML, /取り消す前のデータを書き出す/);
  x.IU.openF3("undoPasteSkin", "{}");
  assert.match(x.f3.innerHTML, /取り消しのあと/);
  x.IU.openF3("pasteSkin", "{}", { withBackup: true });
  assert.match(x.f3.innerHTML, /登録のあと/);
});

test("F3: 外から呼んだときの残りの文章のコピーは、コピーできなければ欄に出す", async () => {
  const x = setupUI();
  x.IU.openF3("pasteSkin", "{}", { copy: async () => ({ ok: false, text: "残りの架空文章" }), note: "今回の100件が登録できたかは、確かめられません。" });
  assert.match(x.f3.innerHTML, /今回の100件が登録できたかは/);
  x.IU._act("f3-copy-rest", { dataset: {} });
  await flush();
  assert.match(x.f3.innerHTML, /残りの架空文章/);
  assert.match(x.f3.innerHTML, /コピーできなかったため/);
});

// ---------- 取り消し ----------

test("取り消しの確認: 消える記録・直したので残す記録を出す。取り消すと、直していない記録だけが消える", () => {
  const x = setupUI();
  toConfirm(x, [SKIN_LINE("2031-11-10", 1), SKIN_LINE("2031-11-11", 2)]);
  x.act("commit");
  const createdAt = x.s().result.res.createdAt;
  // 登録したあとで1件を直す
  const edited = x.state.skinEntries.find((e) => e.date === "2031-11-10");
  edited.total = 99;
  edited.updatedAt = "2031-11-16T11:00:00.000Z";
  x.env.ls.map.set(x.env.STORAGE_KEY, JSON.stringify(x.state));
  x.PU.openUndo("skin", createdAt);
  x.draw();
  assert.equal(x.s().stage, "undoConfirm");
  const t = x.text();
  assert.match(t, /登録を取り消しますか/);
  assert.match(t, /消える記録 1件/);
  assert.match(t, /直したので残す記録 1件/);
  assert.match(t, /置き換えた記録は、取り消しても戻りません/);
  assert.equal(x.state.skinEntries.length, 4, "確認の間は保存しない");
  x.act("undo-commit");
  assert.equal(x.s().stage, "undoResult");
  x.draw();
  assert.match(x.text(), /取り消しました/);
  assert.match(x.text(), /消えた記録 1件/);
  assert.match(x.text(), /残した記録 1件/);
  assert.equal(x.state.skinEntries.length, 3);
  assert.ok(x.state.skinEntries.find((e) => e.date === "2031-11-10"));
});

test("取り消し: 確認のあとで記録が変わったら、取り消さずに「もう一度確認する」へ（F1）。取り消しの F3 は取り消しの言い回し", () => {
  const x = setupUI();
  toConfirm(x, [SKIN_LINE("2031-11-10", 1)]);
  x.act("commit");
  x.PU.openUndo("skin", x.s().result.res.createdAt);
  const e = x.state.skinEntries.find((s) => s.date === "2031-11-10");
  e.memo = "あとで直した";
  e.updatedAt = "2031-11-16T11:30:00.000Z";
  x.env.ls.map.set(x.env.STORAGE_KEY, JSON.stringify(x.state));
  x.act("undo-commit");
  assert.equal(x.s().stage, "fail");
  x.draw();
  assert.match(x.text(), /取り消しませんでした/);
  assert.match(x.text(), /記録は変わっていません/);
  assert.match(x.text(), /確認したあとで、記録が変わりました/);
  x.act("undo-rebuild");
  assert.equal(x.s().stage, "undoConfirm");
});

test("取り消し: 保存できないときは取り消せない", () => {
  const x = setupUI();
  toConfirm(x, [SKIN_LINE("2031-11-10", 1)]);
  x.act("commit");
  x.PU.openUndo("skin", x.s().result.res.createdAt);
  x.env.Storage.readOnly = true;
  x.draw();
  assert.match(x.html(), /data-paste-act="undo-commit"[^>]* disabled/);
  const before = x.rawNow();
  x.act("undo-commit");
  assert.equal(x.rawNow(), before);
});

// ---------- Placenta（部品。入口・履歴の配線は C2） ----------

function placentaUI() {
  const x = setupUI({ kind: "placenta" });
  x.draw("placenta");
  return x;
}
const placentaConfirm = (x, product, text) => {
  if (product !== undefined) x.change({ pasteProduct: "" }, { value: product }, "placenta");
  x.type(text, "placenta");
  x.draw("placenta");
  x.act("check", {}, "placenta");
  x.draw("placenta");
};

test("Placenta: 薬剤名を選ぶまで確認へ進めない。確認では薬剤名・本数・時刻を出し、同じ日は2択（置き換えは無い）", () => {
  const x = placentaUI();
  assert.match(x.html(), /data-paste-act="check"[^>]* disabled/);
  assert.match(x.text("placenta"), /薬剤名を選ぶと進めます/);
  x.type("2031-11-10 21:30 2A 架空メモ", "placenta");
  x.act("check", {}, "placenta");
  assert.equal(x.s("placenta").stage, "input", "薬剤名が無いと進まない");
  placentaConfirm(x, "ラエンネック", "2031-11-10 21:30 2A 架空メモ\n2031-11-11 1A\n2031-11-12 abc");
  assert.equal(x.s("placenta").stage, "confirm");
  const t = x.text("placenta");
  assert.match(t, /薬剤名：ラエンネック/);
  assert.match(t, /2031\/11\/10 21:30 2A/);
  assert.match(t, /時刻 時刻なし/);
  assert.match(t, /読めない行（3行目）/);
  assert.match(t, /2件・3Aを追加/);
  assert.doesNotMatch(x.html(), /value="replace"/);
});

test("Placenta: 登録すると記録と合計Aが増え、結果と履歴に出る。取り消しの確認も同じ部品で開ける", () => {
  const x = placentaUI();
  placentaConfirm(x, "ラエンネック", "2031-11-10 21:30 2A 架空メモ\n2031-11-11 1A");
  const before = x.state.placentaEntries.length;
  x.act("commit", {}, "placenta");
  assert.equal(x.s("placenta").stage, "result");
  assert.equal(x.state.placentaEntries.length, before + 2);
  x.draw("placenta");
  const t = x.text("placenta");
  assert.match(t, /記録 0 → 2件/);
  assert.match(t, /合計 0 → 3A/);
  assert.match(t, /うち時刻あり 1件/);
  assert.match(x.PU.historyHtml("placenta", x.ui.state), /data-paste-act="undo-open"/);
  assert.match(x.PU.historyHtml("placenta", x.ui.state).replace(/<[^>]+>/g, " "), /文章でまとめて入力/);
  x.PU.openUndo("placenta", x.s("placenta").result.res.createdAt);
  x.draw("placenta");
  assert.match(x.text("placenta"), /消える記録 2件・3A/);
  x.act("undo-commit", {}, "placenta");
  assert.equal(x.s("placenta").stage, "undoResult");
  assert.equal(x.state.placentaEntries.length, before);
  x.draw("placenta");
  assert.match(x.text("placenta"), /合計 3 → 0A/);
});

test("Placenta: 同じ日は初めは追加しない。選んで別に追加できる", () => {
  const x = placentaUI();
  placentaConfirm(x, "ラエンネック", "2031-11-10 2A");
  x.act("commit", {}, "placenta");
  x.PU._ss.placenta = null;
  placentaConfirm(x, "ラエンネック", "2031-11-10 3A");
  assert.equal(x.s("placenta").rows[0].action, "skip");
  assert.match(x.text("placenta"), /同じ日の記録があります/);
  x.change({ pasteSel: "0" }, { value: "addAnother", type: "radio" }, "placenta");
  assert.equal(x.s("placenta").rows[0].action, "addAnother");
});

// ---------- 更新との関係（hasDraft） ----------

test("更新: 貼り付けた文章・編集中の確認があれば確認を出す。文章を消すか、閉じれば出さない", () => {
  const x = setupUI();
  assert.equal(x.PU.hasDraft(), false);
  x.type(SKIN_LINE("2031-11-10", 1));
  assert.equal(x.PU.hasDraft(), true);
  x.type("");
  assert.equal(x.PU.hasDraft(), false);
  toConfirm(x, [SKIN_LINE("2031-11-10", 1)]);
  assert.equal(x.PU.hasDraft(), true);
  x.act("commit");
  assert.equal(x.s().stage, "result");
  assert.equal(x.PU.hasDraft(), false, "全部登録したあとは、確認は要らない");
});

test("更新: ui-update.js の _hasDraft は PasteUI.hasDraft() も見る", () => {
  assert.match(read("js/ui-update.js"), /PasteUI\.hasDraft\(\)/);
});

// ---------- 配線・版・見た目 ----------

test("ui-paste.js: console に出さない・保存領域に直接触れない・危険な呼び出しがない・エスケープを通す", () => {
  const src = read("js/ui-paste.js");
  assert.doesNotMatch(src, /console\./);
  assert.doesNotMatch(src.replace(/\/\/.*$/gm, ""), /localStorage|sessionStorage/);
  assert.doesNotMatch(src, /Storage\.save\(|RecordLogic\.commit\(|cutLineage|applyRestore|_restoreRaw|\.removeItem\(/);
  assert.doesNotMatch(src.replace(/\/\/.*$/gm, ""), /\beval\(|new Function\(|document\.write/);
  assert.match(src, /escapeHtml/);
});

test("エスケープ: 貼り付けた文章に含まれる < > は、画面にそのまま出ない", () => {
  const x = setupUI();
  toConfirm(x, "2031-11-10 肌スコア 70 メモ <img src=x onerror=alert(1)>");
  x.draw();
  assert.doesNotMatch(x.html(), /<img src=x/);
  x.type("<script>alert(1)</script>");
  x.s().stage = "input";
  x.draw();
  assert.doesNotMatch(x.html(), /<script>/);
});

test("版: 36.7.4。index.html は paste-logic.js・ui-paste.js を ?t= 付きで1回だけ、依存の順に読み込む", () => {
  const html = read("index.html");
  assert.match(html, /<meta name="app-version" content="36\.10\.0"/);
  assert.match(read("js/update-logic.js"), /const APP_VERSION = "36\.10\.0";/);
  assert.match(read("service-worker.js"), /const CACHE_VERSION = "body-garden-v36\.10\.0";/);
  for (const f of ["paste-logic", "ui-paste"]) assert.equal([...html.matchAll(new RegExp(`js/${f}\\.js\\?t=\\d+`, "g"))].length, 1, f);
  const pos = (f) => html.indexOf(`js/${f}.js`);
  assert.ok(pos("import-logic") < pos("paste-logic") && pos("paste-logic") < pos("ui-skin"));
  assert.ok(pos("ui-import") < pos("ui-paste") && pos("ui-paste") < pos("ui-update"));
  assert.ok(pos("ui-paste") < pos("app"));
});

test("バックアップの帯: 取り込みだけでなく登録（取り消し）のあとも、と読める", () => {
  assert.match(read("js/ui-backup.js"), /記録の取り込み・登録（取り消し）のあと、保存データを/);
});

test("375px・390px: 貼り付けの CSS は固定幅を使わず、折り返し・縮小を許し、タップ領域は44px以上", () => {
  const css = read("css/style.css").replace(/\r\n/g, "\n");
  const start = css.indexOf("まとめて入力（v36.5.1");
  assert.ok(start > 0);
  const block = css.slice(start);
  assert.match(block, /\.paste-root \{[^}]*min-width: 0/);
  assert.match(block, /overflow-wrap: anywhere/);
  assert.match(block, /\.paste-stats \{[^}]*flex-wrap: wrap/);
  assert.match(block, /\.paste-area \{[^}]*max-width: 100%/);
  assert.match(block, /\.paste-table \{[^}]*max-width: 100%/);
  assert.doesNotMatch(block, /(?<![-a-z])width:\s*\d{3,}px/, "300px 以上の固定幅を使わない");
  assert.doesNotMatch(block, /min-width:\s*[1-9]\d{2,}px/);
  assert.doesNotMatch(block, /font-family|prefers-color-scheme/);
  assert.match(block, /min-height: 44px/);
});

// ---------- 2026-12-24 照合のファイル欄：選んだ名前を出す（v36.5 と同じ形） ----------

const namedFile = (name, s) => ({ name, size: s.length, text: async () => s });

test("バックアップ照合: 選んだファイル名が出る。選び直すと替わり、選ばずに閉じると前のまま、やめて戻ると消える", async () => {
  const { x } = replaceFlow();
  x.act("replace-open", { pasteRow: "0" });
  x.change({ pasteAck: "clear" }, { checked: true, type: "checkbox" });
  x.change({ pasteAck: "replace" }, { checked: true, type: "checkbox" });
  x.act("replace-done");
  x.draw();
  assert.match(x.text(), /まだ選んでいません/);
  assert.match(x.html(), />ファイルを選ぶ<input type="file" class="import-file" data-paste-file="backup"/);
  await x.PU._onBackupFile("skin", { files: [namedFile("<b>backup-a.json", "{ not json")], value: "x" });
  x.draw();
  assert.match(x.html(), /選んだファイル：&lt;b&gt;backup-a\.json/); // 読めなくても、どれを選んだかは出る
  assert.match(x.html(), />選び直す<input/);
  await x.PU._onBackupFile("skin", { files: [namedFile("backup-b.json", x.backupText())], value: "x" });
  x.draw();
  assert.match(x.text(), /選んだファイル：backup-b\.json/);
  assert.doesNotMatch(x.text(), /backup-a/);
  assert.match(x.text(), /✓ 今の内容と同じです/);
  await x.PU._onBackupFile("skin", { files: [], value: "" });
  x.draw();
  assert.match(x.text(), /選んだファイル：backup-b\.json/);
  x.act("drop-replace"); // 照合をやり直すときは、選んだ名前も消える
  assert.equal(x.s().backup.name, undefined);
  assert.equal(x.s().backup.status, null);
});

test("保存容量: 貼り付け画面は設定とは別の画面で、設定を開くたびに容量の表示を作り直す", () => {
  const index = read("index.html");
  const settings = index.slice(index.indexOf('data-screen="settings"'));
  assert.match(settings, /id="backup-root"/);
  assert.doesNotMatch(settings.slice(0, settings.indexOf("</section>")), /id="(skin|placenta)-root"/);
  assert.match(read("js/ui-settings.js"), /BackupUI\.render\(state\);/);
  assert.match(read("js/ui.js"), /if \(screenName === "settings"\) \{\s*SettingsUI\.render\(this\.state\);/);
});

// ---------- 2026-12-24 容量不足の失敗画面：容量の欄へ移り、確認画面へ戻れる ----------

test("容量不足: 「保存容量を見る」で設定画面へ移って欄を開く。何も保存せず、戻ると文章と直した値が残り、空きができれば登録できる", () => {
  const x = setupUI();
  const moves = [];
  x.env.ctx.UI.switchScreen = (n) => moves.push(`screen:${n}`);
  x.env.ctx.__moves = moves;
  vm.runInContext("ImportUI._showStorage = () => __moves.push('open-storage');", x.env.ctx);
  const text = `${SKIN_LINE("2026-03-01", 3)}\n${SKIN_LINE("2026-03-02", 4)}`;
  toConfirm(x, text);
  const before = x.rawNow();
  x.env.ls.limit = 10; // 架空の容量不足
  x.act("commit");
  x.draw();
  assert.equal(x.s().stage, "fail");
  assert.equal(x.rawNow(), before);
  assert.match(x.text(), /登録しませんでした/);
  assert.match(x.text(), /記録は変わっていません/);
  assert.match(x.text(), /保存容量が足りません/);
  assert.match(x.text(), /貼り付けた文章と、画面で直した値は残っています/);
  assert.match(x.html(), /data-paste-act="storage"/);
  assert.match(x.html(), /data-paste-act="back-confirm"[^>]*>確認画面にもどる</);
  x.act("storage");
  assert.deepEqual(moves, ["screen:settings", "open-storage"]);
  assert.equal(x.rawNow(), before);
  assert.equal(x.s().stage, "fail", "戻ったときも、失敗の画面のまま");
  assert.equal(x.s().text, text);
  x.act("back-confirm");
  x.draw();
  assert.equal(x.s().stage, "confirm");
  assert.equal(x.s().rows.length, 2);
  x.env.ls.limit = null; // 空きを作ったあと
  x.act("commit");
  assert.equal(x.s().stage, "result");
});

test("容量不足(取り消し): 取り消しの確認にもどるボタンが出る", () => {
  const PU = setupUI().PU;
  const i = PU.failInfo({ code: "NOT_WRITTEN", quota: true }, { undo: true });
  assert.deepEqual(Array.from(i.buttons.map((b) => [b.act, b.label]).flat()), ["storage", "保存容量を見る", "undo-rebuild", "取り消しの確認にもどる"]);
});
