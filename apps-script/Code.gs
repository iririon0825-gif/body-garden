/**
 * Body Garden — Google Sheets 自動バックアップの受け皿（Apps Script Web App）
 *
 * ・接続キー（BG_SYNC_KEY）と対象スプレッドシートのID（SPREADSHEET_ID）は「スクリプト プロパティ」に置く。
 *   このファイルには書かない（GitHub に載せない）。
 * ・書き込む前に、本文の形式・接続キー・分割した JSON の完全性（SHA-256）を検証する。
 *   どれか1つでも合わなければ、シートには何も書かない。
 * ・latest_snapshot は最新1世代だけ（成功時に置き換え）。backup_log は1回の同期につき1行追記する（完全JSONは入れない）。
 * ・応答（{ok:true} など）は、ブラウザが読める環境では、アプリが「受け付けを確認できた」の根拠にする。
 *   読めない環境（no-cors）では、アプリは確認できたとは扱わない。応答の内容は、動作確認（手動実行・ログ）にも使える。
 * ・古い世代の送信（snapshotCreatedAt が、いま保存されている世代以下で内容が違うもの）は、latest_snapshot を書き換えない。
 * ・これまで受け付けた版（schemaVersion）より古い版の送信は、何も書かない（スクリプト プロパティ BG_SCHEMA_FLOOR と、
 *   latest_snapshot の schemaVersion 行の大きい方が下限）。意図して戻すときだけ、プロパティを削除して latest_snapshot の行を空にする。
 * ・上書き保護（guard 2。v35.4 以降のアプリ）：送り手が知っている内容（画面の状態 ui を除く SHA-256）と、いまの内容が
 *   一致するときだけ書く。一致しなければ base_mismatch（何も書かない）。利用者が相手側を確認して置き換えるときは、
 *   replaceToken（いまのシートの内容に対応する値）を付ける。置き換えと版が上がる書き込みの前には、latest_snapshot を
 *   archive_日時 のタブへ複製する（複製できなければ書かない）。
 *   guard 付きの送信を一度受け付けたら、guard の無い旧版アプリの送信は書かない（BG_REQUIRE_BASE）。
 *   BG_CURRENT_CONTENT_SHA は、シートが空・読めないときに「いまの内容」として使う。
 *   アプリを旧版に戻すときは BG_REQUIRE_BASE を削除する。シートを手で空にして最初からやり直すときは
 *   BG_CURRENT_CONTENT_SHA も削除する。
 */

var SHEET_SNAPSHOT = "latest_snapshot";
var SHEET_LOG = "backup_log";
var SNAPSHOT_HEADER = ["key", "chunk_index", "chunk_count", "json_chunk", "updated_at"];
var LOG_HEADER = [
  "synced_at", "schema_version", "latest_record_date", "daily_records", "protein_entries",
  "condition_entries", "cycle_entries", "injections", "snapshot_sha256", "source",
];

var PAYLOAD_VERSION = 1;
var MAX_BODY_CHARS = 5 * 1024 * 1024; // アプリ側のバックアップの上限（5MB）と同じ
var MAX_ROWS = 2000;
var MAX_CHUNKS_PER_KEY = 1000;
var MAX_CHUNK_CHARS = 45000; // アプリは35,000文字で分割する。1セルの上限（50,000文字）に余裕を残す
var KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
var DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
var SHA_PATTERN = /^[0-9a-f]{64}$/;
var GENERATION_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/; // snapshotCreatedAt（端末が付ける世代。文字列のまま大小を比べられる形）
var MAX_FUTURE_MS = 10 * 60 * 1000; // 世代が、サーバーの現在時刻よりこれ以上先なら拒否（時計のずれ・不正で、以後の更新が止まらないように）
var MIN_SECRET_LENGTH = 16;
var SCHEMA_FLOOR_PROPERTY = "BG_SCHEMA_FLOOR";
var REQUIRE_BASE_PROPERTY = "BG_REQUIRE_BASE";
var CONTENT_SHA_PROPERTY = "BG_CURRENT_CONTENT_SHA";
var GUARD_VERSION = 2;
var MAX_BASES = 32;
var ARCHIVE_PREFIX = "archive_";

function doPost(e) {
  var lock = LockService.getScriptLock();
  var locked = false;
  try {
    var props = PropertiesService.getScriptProperties();
    var secret = props.getProperty("BG_SYNC_KEY");
    var spreadsheetId = props.getProperty("SPREADSHEET_ID");
    if (!secret || secret.length < MIN_SECRET_LENGTH || !spreadsheetId) {
      return respond_({ ok: false, error: "not_configured" });
    }

    var body = e && e.postData && e.postData.contents;
    if (typeof body !== "string" || body.length === 0 || body.length > MAX_BODY_CHARS) {
      return respond_({ ok: false, error: "bad_body" });
    }
    var payload;
    try {
      payload = JSON.parse(body);
    } catch (err) {
      return respond_({ ok: false, error: "bad_json" });
    }

    // 接続キーが合わなければ、他の検証にも進まず何も書かない
    if (!payload || typeof payload.key !== "string" || !safeEqual_(payload.key, secret)) {
      return respond_({ ok: false, error: "unauthorized" });
    }

    var checked = validatePayload_(payload);
    if (!checked.ok) return respond_({ ok: false, error: checked.error });

    locked = lock.tryLock(20000);
    if (!locked) return respond_({ ok: false, error: "busy" });

    var result = writeSheets_(spreadsheetId, checked);
    var response = responseOf_(result);
    // guard の無い旧版への応答は、これまでと同じ形のままにする
    if (checked.guard) {
      if (response.ok) response.guard = GUARD_VERSION;
      else if (result.current) response.current = result.current;
    }
    return respond_(response);
  } catch (err2) {
    console.error(String(err2));
    var msg = String((err2 && err2.message) || err2);
    return respond_({ ok: false, error: msg.indexOf("readback_mismatch") === 0 ? "readback_mismatch" : "internal" });
  } finally {
    if (locked) lock.releaseLock();
  }
}

function responseOf_(result) {
  if (result.baseRequired) return { ok: false, error: "base_required" };
  // これまで受け付けた版より古い版は、何も書かない（古いアプリのデータで、新しいバックアップが置き換わらない）
  if (result.downgrade) return { ok: false, error: "schema_downgrade" };
  // 版の下限を判断できないときも、書かない
  if (result.floorUnknown) return { ok: false, error: "unknown_schema_floor" };
  // 送り手の知らない内容がある（別の端末が書いた・手で編集した）ときは、書かない
  if (result.baseMismatch) return { ok: false, error: "base_mismatch" };
  // いま保存されている世代より古い送信は、latest_snapshot を書き換えない（遅れて届いた古い送信で最新が戻らない）
  if (result.stale) return { ok: false, error: "stale_snapshot" };
  // シートの内容の世代を読めない（手で書き換えられた等）ときは、古さを判断できないので書かない
  if (result.unknown) return { ok: false, error: "unknown_generation" };
  // 置き換え前の控えを作れないときは、書かない
  if (result.archiveFailed) return { ok: false, error: "archive_failed" };
  // すでに同じ内容が保存されている場合（再送・二重送信）は、書き直さず、受け付け済みとして返す
  if (result.duplicate) return { ok: true, duplicate: true };
  return { ok: true, rows: result.rows, syncedAt: result.syncedAt };
}

// 動作確認用（ブラウザで開いたとき）。データは返さない。
function doGet() {
  return respond_({ ok: true, service: "body-garden-backup" });
}

// ---------- 検証 ----------

function validatePayload_(payload) {
  if (payload.v !== PAYLOAD_VERSION) return { ok: false, error: "bad_version" };
  var gen = payload.snapshotCreatedAt;
  if (typeof gen !== "string" || !GENERATION_PATTERN.test(gen) || isNaN(Date.parse(gen))) return { ok: false, error: "bad_snapshot_created_at" };
  if (Date.parse(gen) > Date.now() + MAX_FUTURE_MS) return { ok: false, error: "future_snapshot" };
  if (typeof payload.sha256 !== "string" || !SHA_PATTERN.test(payload.sha256)) return { ok: false, error: "bad_sha" };
  var latest = payload.latestRecordDate;
  if (latest !== "" && !(typeof latest === "string" && DATE_PATTERN.test(latest))) return { ok: false, error: "bad_latest_record_date" };
  if (!Array.isArray(payload.rows) || payload.rows.length === 0 || payload.rows.length > MAX_ROWS) return { ok: false, error: "bad_rows" };

  // キーごとにチャンクを集める
  var groups = {};
  var order = [];
  for (var i = 0; i < payload.rows.length; i++) {
    var r = payload.rows[i];
    if (!r || typeof r.key !== "string" || !KEY_PATTERN.test(r.key)) return { ok: false, error: "bad_key" };
    var idx = r.chunk_index;
    var cnt = r.chunk_count;
    if (typeof idx !== "number" || typeof cnt !== "number" || idx % 1 !== 0 || cnt % 1 !== 0) return { ok: false, error: "bad_chunk_number" };
    if (idx < 1 || cnt < 1 || idx > cnt || cnt > MAX_CHUNKS_PER_KEY) return { ok: false, error: "bad_chunk_number" };
    if (typeof r.json_chunk !== "string" || r.json_chunk.length === 0 || r.json_chunk.length > MAX_CHUNK_CHARS) return { ok: false, error: "bad_chunk" };
    if (!Object.prototype.hasOwnProperty.call(groups, r.key)) {
      groups[r.key] = { count: cnt, parts: {}, seen: 0 };
      order.push(r.key);
    }
    var g = groups[r.key];
    if (g.count !== cnt || Object.prototype.hasOwnProperty.call(g.parts, idx)) return { ok: false, error: "chunk_mismatch" };
    g.parts[idx] = r.json_chunk;
    g.seen += 1;
  }

  // 結合して JSON として読み、全体の canonical JSON の SHA-256 が申告と一致することを確かめる
  var state = {};
  var rows = [];
  for (var k = 0; k < order.length; k++) {
    var key = order[k];
    var grp = groups[key];
    if (grp.seen !== grp.count) return { ok: false, error: "chunk_missing" };
    var json = "";
    for (var n = 1; n <= grp.count; n++) {
      json += grp.parts[n];
      rows.push([key, n, grp.count, grp.parts[n]]);
    }
    try {
      state[key] = JSON.parse(json);
    } catch (err) {
      return { ok: false, error: "bad_chunk_json" };
    }
  }
  if (typeof state.schemaVersion !== "number" || state.schemaVersion % 1 !== 0) return { ok: false, error: "no_schema_version" };
  if (payload.schemaVersion !== state.schemaVersion) return { ok: false, error: "schema_mismatch" };

  var computed = sha256Hex_(canonicalJSON_(state));
  if (computed !== payload.sha256) return { ok: false, error: "hash_mismatch" };

  // 上書き保護の項目（任意。v35.3 までのアプリは付けない）
  var guard = payload.guard !== undefined;
  var bases = [];
  var replaceToken = "";
  if (guard) {
    if (payload.guard !== GUARD_VERSION) return { ok: false, error: "bad_guard" };
    bases = payload.baseContentSha256;
    if (!Array.isArray(bases) || bases.length > MAX_BASES) return { ok: false, error: "bad_guard" };
    for (var h = 0; h < bases.length; h++) {
      if (typeof bases[h] !== "string" || !SHA_PATTERN.test(bases[h])) return { ok: false, error: "bad_guard" };
    }
    if (payload.replaceToken !== undefined) {
      if (typeof payload.replaceToken !== "string" || !SHA_PATTERN.test(payload.replaceToken)) return { ok: false, error: "bad_guard" };
      replaceToken = payload.replaceToken;
    }
  } else if (payload.baseContentSha256 !== undefined || payload.replaceToken !== undefined) {
    return { ok: false, error: "bad_guard" };
  }

  return {
    ok: true,
    rows: rows,
    sha256: computed,
    contentSha256: contentSha_(state),
    guard: guard,
    bases: bases,
    replaceToken: replaceToken,
    snapshotCreatedAt: gen,
    schemaVersion: state.schemaVersion,
    latestRecordDate: latest,
    counts: {
      dailyRecords: countOf_(state.dailyRecords),
      proteinEntries: countOf_(state.proteinEntries),
      conditionEntries: countOf_(state.conditionEntries),
      cycleEntries: countOf_(state.cycleEntries),
      injections: countOf_(state.injections),
    },
    source: typeof payload.source === "string" ? payload.source.slice(0, 40) : "",
  };
}

function countOf_(v) {
  return Array.isArray(v) ? v.length : "";
}

// ---------- 書き込み ----------

function writeSheets_(spreadsheetId, c) {
  var ss = SpreadsheetApp.openById(spreadsheetId);
  var snap = getSheet_(ss, SHEET_SNAPSHOT, SNAPSHOT_HEADER);
  var log = getSheet_(ss, SHEET_LOG, LOG_HEADER);
  var now = new Date().toISOString();

  // 判定はすべてロックの中で行う（順不同・同時に届いても、ここで1件ずつ判定される）。順番は
  // 重複 → 旧版の締め出し → 置き換えの確認 → 版の下限 → 上書き保護（送り手が知っている内容か） → 世代。
  // シートが読めず、控えと同じ内容が届いたときだけは、世代を比べずに書き直す（repairing）。
  var current = readCurrent_(snap);
  var props = PropertiesService.getScriptProperties();
  // シートを読めるときは、「いまの内容」の控えをシートに合わせる（旧版のスクリプトで書いた後も、古いまま残らないように）
  var recorded = props.getProperty(CONTENT_SHA_PROPERTY) || "";
  if (current.contentSha && current.contentSha !== recorded) {
    props.setProperty(CONTENT_SHA_PROPERTY, current.contentSha);
    recorded = current.contentSha;
  }
  // ・いまシートにある内容そのもの（行を読み直したハッシュ）が同じなら、重複。ログの記録には頼らない。
  if (current.sha && current.sha === c.sha256) {
    if (c.guard) props.setProperty(REQUIRE_BASE_PROPERTY, "1");
    return { duplicate: true };
  }
  // 上書き保護の付いた送信を受け付けたことがあれば、付いていない旧版の送信は書かない
  if (!c.guard && props.getProperty(REQUIRE_BASE_PROPERTY) === "1") return { baseRequired: true };

  // 利用者に見せる相手側の情報。token は「見せた内容」に対応する値（シートの行と、控えの内容SHA）
  var info = {
    replaceToken: sha256Hex_(JSON.stringify([current.values, recorded])),
    at: current.at,
    schemaVersion: current.schemaVersion,
    counts: current.counts,
    readable: !current.hasRows || current.contentSha !== "",
  };
  var replacing = c.guard && c.replaceToken !== "" && c.replaceToken === info.replaceToken;

  // 版の下限。どちらかを読めなければ、書かない側に倒す（置き換えでは、シートの版が読めなければ控えの下限だけを使う）
  var storedFloor = parseSchemaFloor_(props.getProperty(SCHEMA_FLOOR_PROPERTY));
  // 下限のプロパティそのものが壊れているときは、置き換えもできないので、相手側の情報は返さない（管理側の対応が必要）
  if (storedFloor === null) return { floorUnknown: true };
  if (!replacing && current.hasRows && current.schemaVersion === null) return { floorUnknown: true, current: info };
  if (c.schemaVersion < Math.max(storedFloor, current.hasRows && current.schemaVersion !== null ? current.schemaVersion : 0)) return { downgrade: true };

  // シートが読めない（途中で失敗して行が混ざった・空になった）状態で、控えと同じ内容が届いたら、書き直して直す
  var repairing = c.guard && current.hasRows && !current.contentSha && recorded === c.contentSha256;
  // 置き換え（利用者が相手側を確認して選んだ）は、内容の照合も世代の比較もしない
  if (!replacing) {
    var remote = current.contentSha || recorded;
    if (c.guard) {
      var empty = !current.hasRows && !recorded;
      if (!empty && remote !== c.contentSha256) {
        if (c.bases.indexOf(remote) < 0) return { baseMismatch: true, current: info };
      } else if (current.contentSha === c.contentSha256 && current.at && c.snapshotCreatedAt <= current.at) {
        // 中身（画面の状態を除く）は同じで、世代が古い。書き直さずに受け付け済みとする
        props.setProperty(REQUIRE_BASE_PROPERTY, "1");
        return { duplicate: true };
      }
    }
    // ・内容が違い、世代が同じか古ければ、古い送信として拒否する。
    // ・シートに内容があるのに世代を読めないときは、古さを判断できないので、書かずに止める。
    if (!repairing && current.hasRows && !current.at) return { unknown: true, current: info };
    if (!repairing && current.at && c.snapshotCreatedAt <= current.at) return { stale: true };
  }

  // 置き換えと版が上がる書き込みの前に、いまの内容を別のタブへ控える
  var upgrading = current.hasRows && current.schemaVersion !== null && c.schemaVersion > current.schemaVersion;
  if (current.hasRows && (replacing || upgrading)) {
    if (!archiveSnapshot_(ss, snap, now)) return { archiveFailed: true };
  }

  // 下限は、書き込みの前に引き上げる（途中で失敗して行が空になっても、古い版が入り込まない）
  if (c.schemaVersion > storedFloor) props.setProperty(SCHEMA_FLOOR_PROPERTY, String(c.schemaVersion));
  // 「いまの内容」の控えと旧版の締め出しも、書き込みの前に更新する。どこで失敗しても、前の内容しか知らない端末は書けない。
  // 書き込みに至らずシートが元のままなら、次の要求の冒頭でシートの値にそろい直す
  props.setProperty(CONTENT_SHA_PROPERTY, c.contentSha256);
  if (c.guard) props.setProperty(REQUIRE_BASE_PROPERTY, "1");

  // latest_snapshot: 新しい内容を先に書いてから、余った古い行だけを消す（途中で失敗しても、全消しにならない）
  // updated_at には、端末が付けたスナップショットの世代（snapshotCreatedAt）を入れる。次の送信との比較に使う。
  var values = c.rows.map(function (r) {
    return [r[0], r[1], r[2], r[3], c.snapshotCreatedAt];
  });
  var n = values.length;
  if (snap.getMaxRows() < n + 1) snap.insertRowsAfter(snap.getMaxRows(), n + 1 - snap.getMaxRows());
  // JSONの断片が数値・日付・式として解釈されないように、文字の列は「書式なしテキスト」にしてから書く
  snap.getRange(2, 1, n, 1).setNumberFormat("@");
  snap.getRange(2, 4, n, 1).setNumberFormat("@");
  snap.getRange(2, 5, n, 1).setNumberFormat("@");
  snap.getRange(2, 1, n, 5).setValues(values);
  // 書いた内容を読み戻して照合する（表計算がセルの値を変えていないか）。違えば、ここで止める（ログも残さない）。
  var back = snap.getRange(2, 1, n, 4).getValues();
  for (var b = 0; b < n; b++) {
    if (
      String(back[b][0]) !== values[b][0] ||
      Number(back[b][1]) !== values[b][1] ||
      Number(back[b][2]) !== values[b][2] ||
      back[b][3] !== values[b][3]
    ) {
      // 変わってしまった内容を、最新として残さない（空にして、次の送信で書き直せるようにする）
      var written = snap.getLastRow();
      if (written >= 2) snap.getRange(2, 1, written - 1, 5).clearContent();
      SpreadsheetApp.flush();
      throw new Error("readback_mismatch");
    }
  }
  var last = snap.getLastRow();
  if (last > n + 1) snap.getRange(n + 2, 1, last - (n + 1), 5).clearContent();

  // backup_log: 1回の同期につき1行（完全なJSONは入れない）
  var row = log.getLastRow() + 1;
  if (row > log.getMaxRows()) log.insertRowsAfter(log.getMaxRows(), 1);
  log.getRange(row, 1).setNumberFormat("@");
  log.getRange(row, 3).setNumberFormat("@");
  log.getRange(row, 9).setNumberFormat("@");
  log.getRange(row, 10).setNumberFormat("@");
  log.getRange(row, 1, 1, LOG_HEADER.length).setValues([[
    now,
    c.schemaVersion,
    c.latestRecordDate,
    c.counts.dailyRecords,
    c.counts.proteinEntries,
    c.counts.conditionEntries,
    c.counts.cycleEntries,
    c.counts.injections,
    c.sha256,
    c.source,
  ]]);
  // ロックを外す前に、書いた内容をシートへ確定させる（次の送信が、反映前の古い状態を読まないように）
  SpreadsheetApp.flush();
  return { rows: n, syncedAt: now };
}

// latest_snapshot を archive_日時 のタブへ複製する。できなければ false
function archiveSnapshot_(ss, snap, nowIso) {
  try {
    var copy = snap.copyTo(ss);
    copy.setName(ARCHIVE_PREFIX + nowIso.replace(/[^0-9T]/g, ""));
    SpreadsheetApp.flush();
    return true;
  } catch (err) {
    console.error(String(err));
    return false;
  }
}

// いまシートにある内容の世代（latest_snapshot の updated_at）と、行そのものから計算したハッシュ。
// 世代が読めなければ at は空（hasRows が true のままなので、呼び出し側で止める）。ハッシュが作れなければ空。
function readCurrent_(snap) {
  var last = snap.getLastRow();
  if (last < 2) return { hasRows: false, values: [], at: "", sha: "", contentSha: "", schemaVersion: null, counts: {} };
  var values = snap.getRange(2, 1, last - 1, 5).getValues();
  var state = snapshotState_(values);
  var counts = {};
  if (state) {
    Object.keys(state).forEach(function (k) {
      if (Array.isArray(state[k])) counts[k] = state[k].length;
    });
  }
  return {
    hasRows: true,
    values: values,
    at: normalizeGeneration_(values[0][4]),
    sha: state ? sha256Hex_(canonicalJSON_(state)) : "",
    contentSha: state ? contentSha_(state) : "",
    schemaVersion: snapshotSchema_(values),
    counts: counts,
  };
}

// 画面の状態（ui）を除いた内容の SHA-256（アプリ側の contentShaOf と同じ定義）
function contentSha_(state) {
  var copy = {};
  Object.keys(state).forEach(function (k) {
    if (k !== "ui") copy[k] = state[k];
  });
  return sha256Hex_(canonicalJSON_(copy));
}

// latest_snapshot の schemaVersion の行の値。読めなければ null
function snapshotSchema_(values) {
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]) !== "schemaVersion") continue;
    var raw = String(values[i][3]);
    return /^\d{1,6}$/.test(raw) ? Number(raw) : null;
  }
  return null;
}

// スクリプト プロパティの版の下限。未設定は 0、整数として読めなければ null
function parseSchemaFloor_(v) {
  if (v === null || v === undefined) return 0;
  return /^\d{1,6}$/.test(String(v)) ? Number(v) : null;
}

function normalizeGeneration_(v) {
  // 表計算が日付に変えていた場合も読めるようにする（別のスクリプト環境の Date でも判定できる形）
  if (Object.prototype.toString.call(v) === "[object Date]") v = v.toISOString();
  return typeof v === "string" && GENERATION_PATTERN.test(v) ? v : "";
}

// latest_snapshot の行（2行目以降）を組み立て直す。壊れていれば null。
function snapshotState_(values) {
  var groups = {};
  var order = [];
  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    if (r[0] === "" && r[3] === "") continue; // 空行は読み飛ばす
    var key = String(r[0]);
    var idx = Number(r[1]);
    var cnt = Number(r[2]);
    if (!KEY_PATTERN.test(key) || typeof r[3] !== "string" || r[3] === "") return null;
    if (idx % 1 !== 0 || cnt % 1 !== 0 || idx < 1 || idx > cnt) return null;
    if (!Object.prototype.hasOwnProperty.call(groups, key)) {
      groups[key] = { count: cnt, parts: {}, seen: 0 };
      order.push(key);
    }
    var g = groups[key];
    if (g.count !== cnt || Object.prototype.hasOwnProperty.call(g.parts, idx)) return null;
    g.parts[idx] = r[3];
    g.seen += 1;
  }
  if (order.length === 0) return null;
  var state = {};
  for (var k = 0; k < order.length; k++) {
    var grp = groups[order[k]];
    if (grp.seen !== grp.count) return null;
    var json = "";
    for (var n = 1; n <= grp.count; n++) json += grp.parts[n];
    try {
      state[order[k]] = JSON.parse(json);
    } catch (err) {
      return null;
    }
  }
  return state;
}

// 受け皿のタブとヘッダーは作成済みの前提。見つからない・ヘッダーが違うときは、何も書かずに止める。
function getSheet_(ss, name, header) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error("sheet_missing:" + name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, header.length).setValues([header]);
    return sheet;
  }
  var actual = sheet.getRange(1, 1, 1, header.length).getValues()[0];
  for (var i = 0; i < header.length; i++) {
    if (String(actual[i]) !== header[i]) throw new Error("header_mismatch:" + name);
  }
  return sheet;
}

// ---------- 共通 ----------

// アプリ側（js/sheets-sync.js の canonicalJSON）と同じ規則: キーを昇順に並べた JSON
function canonicalJSON_(value) {
  if (value === null || typeof value !== "object") {
    var s = JSON.stringify(value);
    return s === undefined ? "null" : s;
  }
  if (Array.isArray(value)) {
    return "[" + value.map(function (v) {
      return v === undefined || typeof v === "function" ? "null" : canonicalJSON_(v);
    }).join(",") + "]";
  }
  var parts = [];
  Object.keys(value).sort().forEach(function (k) {
    var v = value[k];
    if (v === undefined || typeof v === "function") return;
    parts.push(JSON.stringify(k) + ":" + canonicalJSON_(v));
  });
  return "{" + parts.join(",") + "}";
}

function sha256Hex_(str) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str, Utilities.Charset.UTF_8);
  var hex = "";
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    hex += (b < 16 ? "0" : "") + b.toString(16);
  }
  return hex;
}

// 長さが違っても、最後まで比べる（先頭の一致数で時間が変わらないように）
function safeEqual_(a, b) {
  var diff = a.length ^ b.length;
  var len = Math.max(a.length, b.length);
  for (var i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function respond_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
