// Body Garden — 健診の「予定」の画面（v36.9.3）。案内の組み立ては health-plan.js。保存は HealthUI が行う

const HealthPlanUI = {
  _examOptions(data, selected) {
    const list = HealthLogic.examsSorted(data).filter((e) => !e.voidedAt || e.examId === selected);
    return [["", "なし"], ...list.map((e) => [e.examId, `${e.date} ${e.type}${e.voidedAt ? "（取消済み）" : ""}`])];
  },

  checkupPrefill(data) {
    const n = HealthPlan.next(data);
    return { kind: "定期健診", dueDate: n.estimate, dueSource: n.estimate ? "本人" : "", sourceExamId: n.base ? n.base.examId : null };
  },

  _row(data, f, today) {
    const id = escapeHtml(f.followupId);
    const source = f.sourceExamId ? HealthPlan.exam(data, f.sourceExamId) : null;
    const done = HealthPlan.hasResults(data, f.linkedExamId) ? "結果登録済" : "";
    const facts = [
      f.targets ? `対象: ${f.targets}` : "",
      f.instruction ? `指示: ${f.instruction}` : "",
      f.dueDate ? `${f.kind === "定期健診" ? "予定日" : "期限"} ${f.dueDate}（${f.dueSource}）` : "",
      f.reservedDate ? `予約日 ${f.reservedDate}` : "",
      source ? `元の健診 ${source.date}` : "",
      done,
    ].filter(Boolean);
    return `<li class="care-row health-result"><div><b>${escapeHtml(f.kind)}　${escapeHtml(f.voidedAt ? "取消済み" : f.status)}</b>
        <span class="cond-note">${escapeHtml(facts.join("・"))}</span>
        ${f.note ? `<span class="cond-note health-pre">${escapeHtml(f.note)}</span>` : ""}
        ${HealthPlan.guidance(data, f, today).map((t) => `<span class="cond-note health-pre">${escapeHtml(t)}</span>`).join("")}</div>
        <div class="cond-actions">${f.voidedAt
          ? `<button type="button" class="btn-text" data-h="unvoidFollow" data-id="${id}">取消を解除</button>`
          : `<button type="button" class="btn-text" data-h="editFollow" data-id="${id}">変更</button>
             <button type="button" class="btn-text" data-h="voidFollow" data-id="${id}">取消</button>`}</div></li>`;
  },

  html(data, now) {
    const today = HealthPlan.today(now || new Date());
    const n = HealthPlan.next(data);
    const next = n.planned
      ? `<p class="cond-note">次回の予定を下の一覧に登録しています。${n.planned.status === "予約済" ? "予約済のため、予約の案内は出しません。" : ""}</p>`
      : n.estimate
        ? `<p class="care-slot">次回の目安: ${escapeHtml(n.estimate)}</p>
           <p class="cond-note">前回（${escapeHtml(n.base.date)}）の1年後です。${escapeHtml(HealthPlan.bookingNote(n.estimate, today))}</p>
           <div class="cond-actions"><button type="button" class="btn-secondary" data-h="planCheckup">予定日を決める・予約した</button></div>`
        : `<p class="cond-note">定期健診か人間ドックの記録があると、1年後を次回の目安として表示します。</p>`;
    // 開いている予定を、日付の早い順に。閉じたものは後ろ
    const key = (f) => `${HealthPlan.isOpen(f) ? 0 : 1}${f.reservedDate || f.dueDate || "9999-99-99"}`;
    const rows = [...data.followups].sort((a, b) => key(a).localeCompare(key(b))).map((f) => this._row(data, f, today));
    return `<section class="card"><p class="card-title">次回の健診</p>${next}</section>
      <section class="card"><p class="card-title">予定とフォロー</p>
        <p class="cond-note">期限は、医師や施設の指示、ご自分で決めた日だけを使います。通知は出ないので、この画面で確認してください。</p>
        <div class="cond-actions"><button type="button" class="btn-primary" data-h="newFollow">再検査・要受診・予定を追加</button></div>
        ${rows.length ? `<ul class="care-list">${rows.join("")}</ul>` : `<p class="cond-note">登録はまだありません。</p>`}
      </section>`;
  },

  formHtml(data, followupId, prefill) {
    const f = data.followups.find((x) => x.followupId === followupId) || Object.assign({ kind: "再検査", sourceExamId: null, targets: "", instruction: "", dueDate: null, dueSource: "", reservedDate: null, status: "未対応", linkedExamId: null, note: "" }, prefill || {});
    const U = HealthUI;
    const pairs = (list) => list.map((v) => [v, v || "指定なし"]);
    return `<section class="card">
        ${U._select("種類", "h-fkind", pairs(HealthLogic.FOLLOW_KINDS), f.kind)}
        ${U._select("状態", "h-fstatus", pairs(HealthLogic.FOLLOW_STATUS), f.status)}
        ${U._field("対象の項目", "h-ftargets", f.targets)}
        ${U._field("医師・施設の指示", "h-finstruction", f.instruction)}
        ${U._field("期限・予定日（指示やご自分で決めた日）", "h-fdue", f.dueDate || "", "date")}
        ${U._select("その日を決めた人", "h-fsource-by", pairs(HealthLogic.DUE_SOURCES), f.dueSource)}
        ${U._field("予約日（予約済のとき）", "h-freserved", f.reservedDate || "", "date")}
        ${U._select("元になった健診", "h-fsource", this._examOptions(data, f.sourceExamId), f.sourceExamId || "")}
        ${U._select("結果を紐付ける健診（受診後）", "h-flinked", this._examOptions(data, f.linkedExamId), f.linkedExamId || "")}
        <label class="care-field">メモ<textarea id="h-fnote" rows="2">${escapeHtml(f.note)}</textarea></label>
        ${followupId ? U._field("変更の理由（任意）", "h-reason", "") : ""}
        <div class="cond-actions"><button type="button" class="btn-primary" data-h="saveFollow">保存</button>
          <button type="button" class="btn-text" data-h="tab" data-v="plan">やめる</button></div>
      </section>`;
  },

  readForm(val) {
    return {
      kind: val("h-fkind"), status: val("h-fstatus"), targets: val("h-ftargets"), instruction: val("h-finstruction"), dueDate: val("h-fdue"),
      dueSource: val("h-fsource-by"), reservedDate: val("h-freserved"), sourceExamId: val("h-fsource") || null, linkedExamId: val("h-flinked") || null, note: val("h-fnote"),
    };
  },
};
