// Body Garden — 健診の貼り付け・CSV 取り込み（v36.9.1）。画面と保存先には依存しない。
// - 全行を検査し、1行でも読めなければ何も取り込まない。読めない値は推測しない
// - 取り込んだ結果はすべて未確認。ファイル側の「確認」は信用しない
// - 照合は本人が選んだ健診の中だけ。同じ内容は飛ばし、違う内容は本人が選ぶ（自動で上書きしない）
// - 取り消した結果は、取り込みで復活させない

const HealthImport = {
  MAX_CHARS: 200000,
  MAX_ROWS: 500,

  COLUMNS: {
    recordId: ["recordid", "記録id"],
    rev: ["rev", "版"],
    examId: ["examid"],
    examDate: ["examdate", "健診日", "検査日"],
    examType: ["examtype", "種類"],
    facility: ["facility", "施設", "医療機関"],
    rawName: ["rawname", "項目名", "項目"],
    rawValue: ["rawvalue", "値", "結果"],
    rawUnit: ["rawunit", "単位"],
    rawRefText: ["rawreftext", "基準値"],
    rawJudgement: ["rawjudgement", "判定"],
    state: ["state", "状態"],
    pdfCheck: ["pdfcheck", "aicheck", "原本照合"],
    writeCheck: ["writecheck", "書込確認", "書き込み確認"],
    checkNote: ["checknote", "照合メモ"],
    confirm: ["confirm", "確認"],
    voided: ["voided", "取消"],
    sourceDoc: ["sourcedoc", "原本"],
    note: ["note", "メモ"],
  },
  CONTENT: ["rawName", "rawValue", "rawUnit", "rawRefText", "rawJudgement", "state"],

  PROMPT:
    "添付した検査結果を、次の見出しの Markdown の表にしてください。1項目を1行にします。\n" +
    "記録ID,健診日,施設,項目名,値,単位,基準値,判定,状態,原本照合,照合メモ\n" +
    "・値、単位、基準値、判定は原本の表記のまま写す（換算や要約をしない）\n" +
    "・健診日は 2026-11-01 の形で書く。健診日が違うものは、表を分ける\n" +
    "・欄の中では「|」を使わない。ほかの見出しを足さない\n" +
    "・読めないところは推測せず、状態を「読取不能」にする\n" +
    "・状態は 測定／未実施／記載なし／読取不能 のどれか\n" +
    "・記録ID は1行ごとに違う番号にし、同じ原本を作り直すときは同じ番号にする\n" +
    "・原本照合は、表を作った後に原本をもう一度見直した行だけ「一致」か「不一致」を書く。見直していない行は空欄\n" +
    "・照合メモは、不一致や読みにくかった点だけを短く書く\n" +
    "・氏名、生年月日、保険番号は出力しない",

  // 照合の列の値。空・未照合・未確認は「していない」。ほかの語は読まない（null）
  _check(v, none) {
    const s = this._norm(v);
    if (["", "未照合", "未確認"].includes(s)) return none;
    if (s === "一致") return "一致";
    return s === "不一致" || s === "要確認" ? "不一致" : null;
  },

  _norm(v) {
    return String(v === undefined || v === null ? "" : v).normalize("NFKC").trim();
  },

  // 区切りを見出しの行で決める：タブ、Markdown の表、カンマ（CSV）
  _cells(text) {
    const lines = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n").filter((l) => !/^\s*```/.test(l));
    const firstPipe = lines.findIndex((l) => /^\s*\|.*\|\s*$/.test(l));
    if (firstPipe >= 0) {
      const table = lines.filter((l) => /^\s*\|.*\|\s*$/.test(l));
      const outside = lines.filter((l) => l.trim() && !/^\s*\|.*\|\s*$/.test(l)).length;
      const rows = table
        .map((l) => l.trim().slice(1, -1).split("|").map((c) => c.trim()))
        .filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c)));
      return { rows, outside };
    }
    const body = lines.join("\n");
    const head = lines.find((l) => l.trim()) || "";
    const sep = head.includes("\t") ? "\t" : ",";
    const rows = [];
    let row = [];
    let cell = "";
    let quoted = false;
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      if (quoted) {
        if (c === '"' && body[i + 1] === '"') {
          cell += '"';
          i++;
        } else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"' && cell.trim() === "") {
        quoted = true;
        cell = "";
      } else if (c === sep) {
        row.push(cell.trim());
        cell = "";
      } else if (c === "\n") {
        row.push(cell.trim());
        rows.push(row);
        row = [];
        cell = "";
      } else cell += c;
    }
    if (quoted) return { rows: [], outside: 0, broken: "引用符（\"）が閉じていません。" };
    row.push(cell.trim());
    rows.push(row);
    return { rows: rows.filter((r) => r.some((c) => c !== "")), outside: 0 };
  },

  _date(v) {
    const m = /^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?$/.exec(this._norm(v));
    if (!m) return null;
    const d = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    return HealthLogic.isDate(d) ? d : null;
  },

  // 成功: {ok:true, rows, date, facility, examType, sourceDoc, notes} ／ 失敗: {ok:false, errors}
  parse(text) {
    const fail = (errors) => ({ ok: false, errors: errors.slice(0, 10) });
    if (!String(text || "").trim()) return fail(["取り込む内容がありません。"]);
    if (text.length > this.MAX_CHARS) return fail(["内容が大きすぎます。健診ごとに分けてください。"]);
    if (text.includes("\uFFFD")) return fail(["文字が壊れています。CSV は UTF-8 で保存してください。"]);
    const table = this._cells(text);
    if (table.broken) return fail([table.broken]);
    if (table.rows.length < 2) return fail(["見出しの行と、結果の行が必要です。"]);
    if (table.rows.length - 1 > this.MAX_ROWS) return fail([`一度に取り込めるのは${this.MAX_ROWS}行までです。`]);

    const keys = [];
    for (const h of table.rows[0]) {
      const n = this._norm(h).toLowerCase().replace(/\s/g, "");
      const key = Object.keys(this.COLUMNS).find((k) => this.COLUMNS[k].includes(n));
      if (!key) return fail([`知らない列「${h}」があります。氏名などの列は消してから、取り込んでください。`]);
      if (keys.includes(key)) return fail([`列「${h}」が重なっています。`]);
      keys.push(key);
    }
    if (!keys.includes("rawName") || !keys.includes("rawValue")) return fail(["「項目名」と「値」の列が必要です。"]);

    const errors = [];
    const rows = [];
    const ids = new Set();
    const seen = { date: new Set(), facility: new Set(), examType: new Set(), sourceDoc: new Set() };
    let notes = 0;
    table.rows.slice(1).forEach((cells, i) => {
      const at = `${i + 1}行目`;
      if (cells.length !== keys.length) return errors.push(`${at}の列の数が見出しと違います。`);
      const c = {};
      keys.forEach((k, j) => (c[k] = cells[j].trim()));
      if (Object.values(c).some((v) => v.length > HealthLogic.MAX_TEXT)) return errors.push(`${at}に長すぎる欄があります。`);
      if (!c.rawName) return errors.push(`${at}の項目名が空です。`);
      let state = c.state || "";
      let rawValue = c.rawValue || "";
      if (this._norm(rawValue) === "読取不能" && !state) {
        state = "読取不能";
        rawValue = "";
      }
      if (!state && rawValue) state = "測定";
      if (!state) return errors.push(`${at}は値が空です。状態（未実施・記載なし・読取不能）を書いてください。`);
      if (!HealthLogic.RESULT_STATES.includes(state)) return errors.push(`${at}の状態「${state}」は使えません。`);
      if (state === "測定" && !rawValue) return errors.push(`${at}は「測定」なのに値がありません。`);
      let sourceRev = null;
      if (c.rev) {
        sourceRev = Number(this._norm(c.rev));
        if (!Number.isInteger(sourceRev) || sourceRev < 1) return errors.push(`${at}の版は1以上の整数にしてください。`);
      }
      const recordId = c.recordId || null;
      if (recordId) {
        if (ids.has(recordId)) return errors.push(`${at}の記録IDがほかの行と重なっています。`);
        ids.add(recordId);
      }
      if (c.examDate) {
        const d = this._date(c.examDate);
        if (!d) return errors.push(`${at}の健診日「${c.examDate}」を読めません。`);
        seen.date.add(d);
      }
      for (const k of ["facility", "examType", "sourceDoc"]) if (c[k]) seen[k].add(c[k]);
      if (c.note) notes++;
      const pdf = this._check(c.pdfCheck, "未照合");
      const write = this._check(c.writeCheck, "未確認");
      if (pdf === null || write === null) return errors.push(`${at}の照合の列は、一致・不一致・要確認・空欄のどれかにしてください。`);
      const checked = pdf !== "未照合" || write !== "未確認";
      if (checked && !c.examDate) return errors.push(`${at}は照合の記録があるため、健診日が必要です。`);
      const voided = !["", "false", "0", "no", "いいえ"].includes(this._norm(c.voided).toLowerCase());
      rows.push({
        recordId,
        sourceRev,
        voided,
        rawName: c.rawName,
        rawValue,
        rawUnit: c.rawUnit || "",
        rawRefText: c.rawRefText || "",
        rawJudgement: c.rawJudgement || "",
        state,
        verification: checked ? { pdf, write, note: c.checkNote || "" } : null,
      });
    });
    if (seen.date.size > 1) errors.push("健診日が複数あります。健診日ごとに分けて取り込んでください。");
    if (errors.length) return fail(errors);
    const one = (s) => (s.size === 1 ? [...s][0] : "");
    return { ok: true, rows, date: one(seen.date), facility: one(seen.facility), examType: one(seen.examType), sourceDoc: one(seen.sourceDoc), notes, outside: table.outside };
  },

  fingerprint(r) {
    return JSON.stringify(this.CONTENT.map((k) => this._norm(r[k])));
  },

  // 各行が、選んだ健診の中でどう扱えるか。options の先頭が初期値。"" は本人が選ぶまで取り込まない
  plan(data, examId, rows) {
    const exam = examId ? data.exams.find((e) => e.examId === examId) : null;
    const existing = exam ? HealthLogic.resultsOf(data, examId) : [];
    const used = new Set();
    const out = rows.map((row) => ({ row, status: null, target: null, options: null }));
    const take = (p, status, target, options) => {
      Object.assign(p, { status, target, options });
      if (target) used.add(target.resultId);
    };
    const free = (r) => !used.has(r.resultId);
    const print = (r) => this.fingerprint(r);
    for (const p of out) {
      if (!p.row.voided) continue;
      const hitById = p.row.recordId ? existing.find((r) => r.source && r.source.recordId === p.row.recordId && !r.voidedAt) : null;
      Object.assign(p, { status: "voidedRow", target: hitById || null, options: ["skip"] });
    }
    // 同じ内容（いまの内容か、前に取り込んだ内容）
    for (const p of out) {
      if (p.status) continue;
      const fp = print(p.row);
      const now = existing.find((r) => free(r) && !r.voidedAt && print(r) === fp);
      const hit = now || existing.find((r) => free(r) && !r.voidedAt && r.source && r.source.fingerprint === fp && (!p.row.recordId || r.source.recordId === p.row.recordId));
      // 照合の結果だけの反映は、いまの値が行と同じで、本人が未確認の場合だけ
      if (hit) take(p, "same", hit, now && this._canVerify(p.row, now) ? ["skip", "verify"] : ["skip"]);
    }
    for (const p of out) {
      if (p.status) continue;
      const byId = p.row.recordId ? existing.find((r) => free(r) && r.source && r.source.recordId === p.row.recordId) : null;
      if (byId && !byId.voidedAt) {
        const rev = byId.source.sourceRev;
        if (rev !== null && p.row.sourceRev !== null && p.row.sourceRev < rev) take(p, "oldRev", byId, ["skip"]);
        else if (rev !== null && p.row.sourceRev === rev) take(p, "conflict", byId, ["skip"]);
        else take(p, "change", byId, ["", "skip", "replace", "add"]);
        continue;
      }
      if (byId) {
        take(p, "voided", byId, ["skip", "add"]);
        continue;
      }
      const name = this._norm(p.row.rawName);
      const sameName = existing.filter((r) => free(r) && this._norm(r.rawName) === name);
      const active = sameName.filter((r) => !r.voidedAt);
      if (active.length === 1) take(p, "change", active[0], ["", "skip", "replace", "add"]);
      else if (active.length > 1) take(p, "ambiguous", null, ["", "skip", "add"]);
      else if (sameName.some((r) => print(r) === print(p.row))) take(p, "voided", sameName.find((r) => print(r) === print(p.row)), ["skip", "add"]);
      else take(p, "new", null, ["add", "skip"]);
    }
    return out;
  },

  _canVerify(row, r) {
    const v = row.verification;
    if (!v || HealthLogic.isConfirmed(r)) return false;
    const rev = r.source ? r.source.sourceRev : null;
    if (rev !== null && row.sourceRev !== null && row.sourceRev < rev) return false;
    const cur = r.verification;
    // 不一致は版が変わっても残るため、内容で比べる。一致は版が合うときだけ有効
    const valid = cur && (cur.rev === r.rev || cur.pdf === "不一致" || cur.write === "不一致");
    return !valid || cur.pdf !== v.pdf || cur.write !== v.write;
  },

  _item(data, name) {
    const n = this._norm(name);
    return data.items.find((i) => !i.hidden && this._norm(i.name) === n) || null;
  },

  _valueType(item, row) {
    if (item) return item.valueType;
    if (HealthLogic.parseNumber(row.rawValue).valueNum !== null) return "num";
    return /^(\(?[-+±−]{1,4}\)?|陰性|陽性|疑陽性)$/.test(this._norm(row.rawValue)) ? "qual" : "text";
  },

  // 見比べるときの印（値は直さない）
  flags(data, row) {
    const out = [];
    const item = this._item(data, row.rawName);
    if (item && item.defaultUnit && row.rawUnit && this._norm(item.defaultUnit) !== this._norm(row.rawUnit)) out.push("登録した単位と違います");
    const now = HealthLogic.parseNumber(row.rawValue).valueNum;
    const past = data.results
      .filter((r) => HealthLogic.isComparable(data, r) && this._norm(r.rawName) === this._norm(row.rawName) && r.valueNum !== null)
      .sort((a, b) => data.exams.find((e) => e.examId === b.examId).date.localeCompare(data.exams.find((e) => e.examId === a.examId).date))[0];
    if (past) {
      if (past.rawUnit && row.rawUnit && this._norm(past.rawUnit) !== this._norm(row.rawUnit)) out.push("前の記録と単位が違います");
      if (now !== null && now > 0 && past.valueNum > 0 && (now / past.valueNum >= 5 || now / past.valueNum <= 0.2)) out.push("前の記録と大きく違います");
    }
    return out;
  },

  // data（保存前の写し）を書き換える。target は {examId} か {newExam:{type,date,facility,originalRef}}
  apply(data, target, parsed, choices, now) {
    const examId = target.examId || null;
    if (examId) {
      const exam = data.exams.find((e) => e.examId === examId);
      if (!exam) throw new Error("取り込み先の健診が見つかりません");
      if (exam.voidedAt) throw new Error("取り消した健診には取り込めません");
      if (parsed.date && parsed.date !== exam.date) throw new Error(`健診日が違います（ファイルは ${parsed.date}、取り込み先は ${exam.date}）`);
    } else if (parsed.date && parsed.date !== target.newExam.date) {
      throw new Error(`健診日が違います（ファイルは ${parsed.date}、入力は ${target.newExam.date}）`);
    }
    const plan = this.plan(data, examId, parsed.rows);
    plan.forEach((p, i) => {
      const c = choices[i] === undefined ? p.options[0] : choices[i];
      if (c === "") throw new Error(`${i + 1}行目（${p.row.rawName}）の扱いを選んでください`);
      if (!p.options.includes(c)) throw new Error("内容が変わりました。もう一度「内容を確認」をしてください");
      p.choice = c;
    });
    const done = plan.filter((p) => p.choice !== "skip");
    if (!done.length) throw new Error("取り込む行がありません（すべて飛ばす扱いです）");
    const id = examId || HealthLogic.addExam(data, Object.assign({ status: "受診済", note: "" }, target.newExam), now).examId;
    const importId = HealthLogic.newId("m");
    let added = 0;
    let replaced = 0;
    let verified = 0;
    for (const p of done) {
      const row = p.row;
      // 照合の記録だけ。source（取り込みの回）は書き換えない
      if (p.choice === "verify") {
        HealthLogic.setVerification(data, p.target.resultId, row.verification, now);
        verified++;
        continue;
      }
      const source = { importId, recordId: row.recordId, sourceRev: row.sourceRev, fingerprint: this.fingerprint(row) };
      const content = {};
      for (const k of this.CONTENT) content[k] = row[k];
      if (p.choice === "replace") {
        const old = data.results.find((r) => r.resultId === p.target.resultId);
        const sameRef = this._norm(old.rawRefText) === this._norm(row.rawRefText);
        const input = Object.assign(content, {
          itemId: old.itemId,
          valueType: old.valueType,
          method: old.method,
          refLow: sameRef ? old.refLow : null,
          refHigh: sameRef ? old.refHigh : null,
          checked: false,
        });
        // history の reason に importId を残し、「追加」と「置き換え」を区別する
        const r = HealthLogic.updateResult(data, old.resultId, input, now, importId);
        data.history[data.history.length - 1].action = "import";
        r.source = source;
        delete r.verification;
        if (row.verification) HealthLogic.attachVerification(r, row.verification, now);
        replaced++;
      } else {
        const item = this._item(data, row.rawName);
        const r = HealthLogic.addResult(data, id, Object.assign(content, { itemId: item ? item.itemId : null, valueType: this._valueType(item, row), checked: false }), now);
        r.source = source;
        if (row.verification) HealthLogic.attachVerification(r, row.verification, now);
        added++;
      }
    }
    return { examId: id, importId, added, replaced, verified, skipped: plan.length - done.length };
  },

  // この健診に、取り込みで追加か置き換えをした結果があるか
  hasImport(data, examId) {
    return HealthLogic.resultsOf(data, examId).some((r) => r.source && r.source.importId);
  },

  // この健診への取り込みのうち、追加した結果がまだ残っている回（新しい順）
  importsOf(data, examId) {
    const replaced = new Set(data.history.filter((h) => h.action === "import").map((h) => `${h.reason}/${h.targetId}`));
    const map = new Map();
    for (const r of HealthLogic.resultsOf(data, examId)) {
      const m = r.source && r.source.importId;
      if (!m || r.voidedAt || replaced.has(`${m}/${r.resultId}`)) continue;
      if (!map.has(m)) map.set(m, []);
      map.get(m).push(r.resultId);
    }
    return [...map.entries()].map(([importId, resultIds]) => ({ importId, resultIds })).reverse();
  },

  // その回に追加した結果をまとめて取り消す（置き換えた結果は戻さない）
  voidImport(data, examId, importId, now) {
    const hit = this.importsOf(data, examId).find((x) => x.importId === importId);
    if (!hit) throw new Error("取り消せる結果がありません");
    for (const id of hit.resultIds) HealthLogic.setVoided(data, "results", id, true, now, "取り込みの取消");
    return hit.resultIds.length;
  },
};
