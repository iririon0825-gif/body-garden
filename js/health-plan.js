// Body Garden — 健診の予定とフォローの案内（v36.9.3）。読むだけで、何も書き換えない。
// - 次回健診の目安は保存せず、前回の1年後を毎回計算する
// - 再検査・要受診の期限は、入力された日付だけを使う。アプリで期限や診断を作らない

const HealthPlan = {
  CHECKUP_TYPES: ["定期健診", "人間ドック"],

  // 目安・催促の停止・結果登録済に使う健診（取消でも予定でもない）
  validExam(exam) {
    return !!exam && !exam.voidedAt && exam.status !== "予定";
  },
  exam(data, id) {
    return data.exams.find((e) => e.examId === id) || null;
  },

  // n か月後（前）。月末をはみ出す日は、その月の末日にする
  addMonths(date, n) {
    const [y, m, d] = date.split("-").map(Number);
    const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
    const x = new Date(Date.UTC(y, m - 1 + n, Math.min(d, last)));
    return x.toISOString().slice(0, 10);
  },

  today(now) {
    const p = (v) => String(v).padStart(2, "0");
    return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  },

  checkups(data) {
    return data.exams.filter((e) => this.validExam(e) && this.CHECKUP_TYPES.includes(e.type)).sort((a, b) => b.date.localeCompare(a.date));
  },

  isOpen(f) {
    return !f.voidedAt && f.status !== "完了" && f.status !== "取りやめ";
  },

  // その予定より新しい健診が受診済みか。元の健診が無い・取消のときは判断しない
  superseded(data, f) {
    if (f.kind !== "定期健診") return false;
    const source = this.exam(data, f.sourceExamId);
    return this.validExam(source) && this.checkups(data).some((e) => e.date > source.date);
  },

  hasResults(data, examId) {
    return this.validExam(this.exam(data, examId)) && data.results.some((r) => r.examId === examId && !r.voidedAt);
  },

  // 次回健診。planned があれば目安より優先
  next(data) {
    const base = this.checkups(data)[0] || null;
    const planned = data.followups.filter((f) => f.kind === "定期健診" && this.isOpen(f) && !this.superseded(data, f));
    return { base, estimate: base ? this.addMonths(base.date, 12) : null, planned: planned[planned.length - 1] || null };
  },

  // 2か月前・1か月前の予約の案内。予約済なら呼ばない
  bookingNote(due, today) {
    if (today > due) return "目安の日を過ぎています。予約の状況を確認してください。";
    if (today >= this.addMonths(due, -1)) return "予約の目安（1か月前）になりました。";
    if (today >= this.addMonths(due, -2)) return "予約の目安（2か月前）になりました。";
    return `予約の目安は ${this.addMonths(due, -2)} からです。`;
  },

  guidance(data, f, today) {
    if (!this.isOpen(f)) return [];
    const out = [];
    const source = f.sourceExamId ? this.exam(data, f.sourceExamId) : null;
    if (f.sourceExamId && !this.validExam(source)) out.push("元の健診は取消か予定の状態です。内容を確認してください。");
    if (this.superseded(data, f)) return [...out, "新しい健診の記録があります。確認して「完了」にできます。"];
    if (f.linkedExamId && !this.validExam(this.exam(data, f.linkedExamId))) out.push("紐付けた健診は取消か予定の状態です。");
    if (f.status === "未対応") {
      if (f.kind === "定期健診") out.push(f.dueDate ? this.bookingNote(f.dueDate, today) : "予定日が未入力です。");
      else if (!f.dueDate) out.push("期限の指定はありません。");
      else out.push(today > f.dueDate ? `${f.dueSource}の日（${f.dueDate}）を過ぎています。` : `${f.dueSource}の日: ${f.dueDate}`);
    } else if (f.status === "予約済") {
      out.push(today <= f.reservedDate ? "受診前: 予約の内容、前回の結果、指示を確認してください。" : "予約日を過ぎました。受診したら「受診済」にしてください。");
      if (f.kind !== "定期健診" && f.dueDate && f.reservedDate > f.dueDate) out.push(`予約日が${f.dueSource}の日（${f.dueDate}）より後です。`);
    } else if (f.status === "受診済") {
      out.push(this.hasResults(data, f.linkedExamId) ? "結果登録済です。確認して「完了」にできます。" : "受診後: 原本を保管し、結果を登録して紐付けてください。次の指示があれば、予定を追加してください。");
    }
    return out;
  },
};
