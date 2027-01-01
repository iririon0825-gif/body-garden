// Body Garden — 健診データ専用のバックアップと復元（v36.9.0）。本体のバックアップとは別のファイル。
// - 取り込み前に全体を検査し、知らない項目や参照切れがあれば中止する
// - 利用者が違う／空の端末／記録が戻る場合は、本人の確認が無ければ書かない
// - 書く前に控えを作り、作れなければ中止。書いた後は読み戻し、失敗したら元に戻す

const HealthBackup = {
  KIND: "health-backup",
  FORMAT: 1,
  MAX_CHARS: 3000000,

  serialize(data, now) {
    const file = {
      app: HealthLogic.APP,
      kind: this.KIND,
      formatVersion: this.FORMAT,
      healthSchema: data.healthSchema,
      exportedAt: now.toISOString(),
      profile: { profileId: data.profile.profileId, label: data.profile.label },
      counts: HealthLogic.counts(data),
      data,
    };
    const text = JSON.stringify(file);
    const check = this.parse(text);
    if (!check.ok) throw new Error(check.message);
    return text;
  },

  fileName(now) {
    const p = (n) => String(n).padStart(2, "0");
    return `body-garden-health-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.json`;
  },

  parse(text) {
    const fail = (code, message) => ({ ok: false, code, message });
    if (typeof text !== "string" || !text.trim()) return fail("EMPTY", "ファイルが空です。");
    if (text.length > this.MAX_CHARS) return fail("TOO_LARGE", "ファイルが大きすぎます。");
    let f;
    try {
      f = JSON.parse(text.replace(/^﻿/, ""));
    } catch (_) {
      return fail("BAD_JSON", "ファイルを読み取れません（JSONの形式ではありません）。");
    }
    if (!HealthLogic.isPlain(f)) return fail("BAD_FORMAT", "健診のバックアップではありません。");
    if (f.app === "body-garden") return fail("MAIN_FILE", "これは Body Garden 本体のバックアップです。設定タブの「バックアップ」から復元してください。");
    if (f.app !== HealthLogic.APP || f.kind !== this.KIND) return fail("BAD_FORMAT", "健診のバックアップではありません。");
    if (f.formatVersion !== this.FORMAT || !HealthLogic.VERSIONS.includes(f.healthSchema)) return fail("VERSION", "新しい版で作られたファイルです。アプリを更新してください。");
    if (!HealthLogic.isPlain(f.data) || f.data.healthSchema !== f.healthSchema) return fail("INVALID", "ファイルの内容に問題があります（版が一致しません）。");
    const known = ["app", "kind", "formatVersion", "healthSchema", "exportedAt", "profile", "counts", "data"];
    if (Object.keys(f).some((k) => !known.includes(k))) return fail("UNKNOWN", "知らない項目があるため、中止しました。");
    const errors = HealthLogic.validate(f.data);
    if (errors.length) return fail("INVALID", `ファイルの内容に問題があります（${errors[0]}）。`);
    const counts = HealthLogic.counts(f.data);
    if (!HealthLogic.isPlain(f.counts) || Object.keys(counts).some((k) => f.counts[k] !== counts[k])) return fail("COUNTS", "ファイルの件数が一致しません。");
    if (!HealthLogic.isPlain(f.profile) || f.profile.profileId !== f.data.profile.profileId) return fail("PROFILE", "利用者の情報が一致しません。");
    // 件数は元の形で確かめてから、新しい版の形にする
    return { ok: true, data: HealthLogic.upgrade(f.data), fromSchema: f.healthSchema, exportedAt: f.exportedAt, counts };
  },

  // いまのデータから incoming に置き換えると失われる・戻るもの
  compare(current, incoming) {
    const out = { missing: 0, older: 0, voidReverted: 0, confirmReverted: 0, historyLost: 0, verificationLost: 0 };
    for (const list of ["items", "exams", "results"]) {
      const key = HealthLogic.ID_KEY[list];
      const map = new Map(incoming[list].map((r) => [r[key], r]));
      for (const cur of current[list]) {
        const inc = map.get(cur[key]);
        if (!inc) {
          out.missing += 1;
          continue;
        }
        if (inc.rev < cur.rev || (inc.rev === cur.rev && JSON.stringify(inc) !== JSON.stringify(cur))) out.older += 1;
        if (cur.voidedAt && !inc.voidedAt) out.voidReverted += 1;
        if (cur.verification && !inc.verification) out.verificationLost += 1;
        if (list === "results" && HealthLogic.isConfirmed(cur) && !HealthLogic.isConfirmed(inc)) out.confirmReverted += 1;
      }
    }
    // 予定・フォローは、混ぜずに別に数える
    const follow = new Map((incoming.followups || []).map((f) => [f.followupId, f]));
    out.followupsLost = 0;
    for (const cur of current.followups || []) {
      const inc = follow.get(cur.followupId);
      if (!inc) out.followupsLost += 1;
      else if (inc.rev < cur.rev || (inc.rev === cur.rev && JSON.stringify(inc) !== JSON.stringify(cur))) out.older += 1;
      if (inc && cur.voidedAt && !inc.voidedAt) out.voidReverted += 1;
    }
    const ids = new Set(incoming.history.map((h) => h.id));
    out.historyLost = current.history.filter((h) => !ids.has(h.id)).length;
    out.risky = out.followupsLost + out.missing + out.older + out.voidReverted + out.confirmReverted + out.historyLost + out.verificationLost > 0;
    return out;
  },

  // 復元の前に本人へ見せる内容と、必要な確認
  preview(store, data) {
    const current = store.status === "ok" ? store.data : null;
    const otherProfile = !!current && current.profile.profileId !== data.profile.profileId;
    const diff = current && !otherProfile ? this.compare(current, data) : null;
    return {
      label: data.profile.label,
      counts: HealthLogic.counts(data),
      period: HealthLogic.period(data),
      needProfile: !current, // 空・壊れた端末では「この人の記録として使う」を本人が選ぶ
      otherProfile,
      currentLabel: current ? current.profile.label : "",
      currentFollowups: current ? current.followups.length : 0,
      diff,
      needLoss: !!diff && diff.risky,
    };
  },

  // accept: { profile, replaceOther, loss }
  restore(store, data, accept) {
    const fail = (code, message) => ({ ok: false, code, message });
    if (store.status === "unreadable") return fail("UNREADABLE", "保存領域を読めないため、復元できません。");
    if (store.status === "newer") return fail("NEWER", "新しい版の健診データがあります。アプリを更新してください。");
    if (store.SCHEMA !== HealthLogic.SCHEMA) return fail("MIXED", "アプリの更新が途中です。開き直してから復元してください。");
    data = HealthLogic.upgrade(data);
    if (!store.unchanged()) return fail("STALE", "ほかの画面で健診データが変わりました。「読み込み直す」を押してください。");
    const p = this.preview(store, data);
    if (p.needProfile && !accept.profile) return fail("NEED_PROFILE", "この人の記録として使うことを確認してください。");
    if (p.otherProfile && !accept.replaceOther) return fail("NEED_REPLACE", "別の利用者のデータです。置き換える場合は確認してください。");
    if (p.needLoss && !accept.loss) return fail("NEED_LOSS", "失われる・戻る記録があります。確認してください。");

    const json = JSON.stringify(data);
    const prev = store.raw;
    const prevPre = localStorage.getItem(store.PRE_KEY);
    const revertPre = () => {
      try {
        if (prevPre === null) localStorage.removeItem(store.PRE_KEY);
        else localStorage.setItem(store.PRE_KEY, prevPre);
      } catch (_) {
        // 控えは戻せなくても、本データは変えていない
      }
    };
    try {
      const copy = store.v1CopyPlan();
      const pairs = [[store.KEY, json], ...(copy ? [copy] : []), ...(prev !== null ? [[store.PRE_KEY, prev]] : [])];
      if (!store.fitsAll(pairs) || (copy && !store._writeKey(copy[0], copy[1]))) {
        return fail("PRE_FAILED", "復元前の控えを作れないため、中止しました（保存容量の不足など）。何も変更していません。先に書き出してください。");
      }
      if (prev !== null && !store._writeKey(store.PRE_KEY, prev)) {
        return fail("PRE_FAILED", "復元前の控えを作れないため、中止しました（保存容量の不足など）。何も変更していません。先に書き出してください。");
      }
      if (!store.fits(store.KEY, json) || !store._writeKey(store.KEY, json)) {
        revertPre();
        return fail("WRITE_FAILED", "復元を書き込めませんでした。元のデータのままです。");
      }
    } catch (_) {
      revertPre();
      return fail("WRITE_FAILED", "復元を書き込めませんでした。元のデータのままです。");
    }
    store.load();
    return { ok: true };
  },

  // 復元前の控え。使えなければ null
  preData(store) {
    let raw;
    try {
      raw = localStorage.getItem(store.PRE_KEY);
    } catch (_) {
      return null;
    }
    if (raw === null) return null;
    return store.parseState(raw).data;
  },
};
