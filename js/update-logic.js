// Body Garden — アプリの版の判定と、更新の流れ（画面は ui-update.js）。
// localStorage には一切触れない（記録・バックアップ設定は更新で変わらない）。
//
// 版は3か所で一致させる（テストで強制）: この APP_VERSION／index.html の <meta name="app-version">／
// service-worker.js の CACHE_VERSION。公開のたびに3か所と、index.html の ?t= を上げること。
// このファイルの ?t= は、版の「.」を除いた数字にする（34.1 → ?t=341。テストで強制）。
//
// 「新版があるか」は、Service Worker の導入イベントではなく、公開中の index.html の版と
// 実行中の APP_VERSION を比べて決める。公開中の版が大きいときだけ案内するので、最新版では案内が出ない。

const APP_VERSION = "36.10.0";

const UpdateLogic = {
  // この問い合わせは Service Worker が素通しする（保存しない・オフラインで古い応答を返さない）
  CHECK_URL: "index.html?version-check=1",
  AUTO_INTERVAL_MS: 60 * 1000, // 自動の確認は、前回の成功からこの時間は繰り返さない
  FETCH_TIMEOUT_MS: 10000,
  INSTALL_TIMEOUT_MS: 20000,
  MAX_ATTEMPTS: 2, // 再読み込みしても同じ古い版のままのとき、繰り返せる上限
  ATTEMPT_KEY: "bodyGarden.updateAttempt", // sessionStorage

  parseVersion(s) {
    if (typeof s !== "string" || !/^\d+(\.\d+)*$/.test(s)) return null;
    return s.split(".").map(Number);
  },

  // a が b より新しければ 1、古ければ -1、同じなら 0。読めないときは null
  compare(a, b) {
    const x = this.parseVersion(a);
    const y = this.parseVersion(b);
    if (!x || !y) return null;
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] || 0) - (y[i] || 0);
      if (d !== 0) return d > 0 ? 1 : -1;
    }
    return 0;
  },

  versionFromHtml(html) {
    const m = String(html || "").match(/<meta\s+name="app-version"\s+content="([^"]*)"/);
    return m && this.parseVersion(m[1]) ? m[1] : null;
  },

  // 依存（通信・時刻・再読み込みなど）はすべて外から渡す
  createController(deps) {
    const L = this;
    const timeout = deps.setTimeout || ((fn, ms) => setTimeout(fn, ms));
    const cancel = deps.clearTimeout || ((t) => clearTimeout(t));
    const current = deps.current;

    const s = {
      current,
      latest: null, // 公開中の版（確認できたもの）
      available: false, // 更新がある
      mixed: false, // 読み込んだ画面（HTML）と JavaScript の版が違う
      result: null, // 直近の確認: "latest" | "update" | "offline" | "failed"
      checkedAt: null, // 最後に確認できた時刻
      dismissed: null, // 「あとで」を押した版（この起動の間だけ）
      phase: null, // null | "checking" | "confirm" | "applying"
      error: null, // 更新できなかった理由: "offline" | "install"
      stuck: false, // 再読み込みを繰り返しても切り替わらない
      attempts: 0,
      blockedNotice: false, // 再読み込みを断った（データの書き出しが先: v36.5。force でも断る）
    };
    let inflight = null;
    let applying = false;

    const emit = () => {
      try {
        if (deps.onChange) deps.onChange(view());
      } catch (_) {
        // 表示の失敗で、確認や更新の流れを止めない
      }
    };
    // 再読み込みを止めるか（v36.5: 保存データを確かめられない間は、先にデータを書き出してもらう）。
    // 判定が例外になるときは、止める側に倒す。無ければ止めない
    const blocked = () => {
      if (typeof deps.isBlocked !== "function") return false;
      try {
        return !!deps.isBlocked();
      } catch (_) {
        return true;
      }
    };
    const view = () => ({ ...s, blockedNotice: s.blockedNotice && blocked(), noticeVisible: s.available && s.dismissed !== s.latest });

    const readAttempt = () => {
      try {
        const a = JSON.parse(deps.session.getItem(L.ATTEMPT_KEY));
        return a && typeof a.target === "string" && Number.isInteger(a.count) ? a : null;
      } catch (_) {
        return null;
      }
    };
    const writeAttempt = (a) => {
      try {
        if (a) deps.session.setItem(L.ATTEMPT_KEY, JSON.stringify(a));
        else deps.session.removeItem(L.ATTEMPT_KEY);
      } catch (_) {
        // 記録できなくても、再読み込みは利用者がボタンを押したときだけなので、自動の繰り返しは起きない
      }
    };

    const withTimeout = (promise, ms) =>
      new Promise((resolve, reject) => {
        const t = timeout(() => reject(new Error("timeout")), ms);
        Promise.resolve(promise).then(
          (v) => {
            cancel(t);
            resolve(v);
          },
          (e) => {
            cancel(t);
            reject(e);
          }
        );
      });

    const applyRemote = (latest) => {
      s.latest = latest;
      s.checkedAt = deps.now();
      const page = deps.pageVersion;
      s.mixed = !!page && page !== current;
      s.available = L.compare(latest, current) === 1 || s.mixed;
      s.result = s.available ? "update" : "latest";
      s.error = null; // 確認できたので、前の失敗の表示は残さない
      const a = readAttempt();
      if (!s.available) {
        writeAttempt(null);
        s.attempts = 0;
        s.stuck = false;
        s.phase = s.phase === "confirm" ? null : s.phase;
      } else {
        s.attempts = a && a.target === latest ? a.count : 0;
        s.stuck = s.attempts >= L.MAX_ATTEMPTS;
      }
    };

    const runCheck = async () => {
      if (!deps.isOnline()) {
        s.result = "offline"; // すでに見つけた更新の有無は変えない。新しくは知らせない
        return;
      }
      try {
        const html = await withTimeout(deps.fetchText(L.CHECK_URL), L.FETCH_TIMEOUT_MS);
        const latest = L.versionFromHtml(html);
        if (!latest) {
          s.result = "failed";
          return;
        }
        applyRemote(latest);
      } catch (_) {
        s.result = deps.isOnline() ? "failed" : "offline";
      }
    };

    // manual: 利用者が押した確認（間隔の制限を受けず、「あとで」を取り消す）
    const check = ({ manual = false } = {}) => {
      if (manual) s.dismissed = null;
      if (inflight) return inflight;
      if (!manual && s.checkedAt !== null && s.result !== "offline" && s.result !== "failed" && deps.now() - s.checkedAt < L.AUTO_INTERVAL_MS) {
        return Promise.resolve(view());
      }
      if (s.phase === null) s.phase = "checking";
      emit();
      inflight = runCheck().then(() => {
        inflight = null;
        if (s.phase === "checking") s.phase = null;
        emit();
        return view();
      });
      return inflight;
    };

    // 新しい Service Worker（オフライン用の一式）が入り終わるのを待つ。失敗・時間切れは false
    const prepareWorker = async () => {
      let reg = null;
      try {
        reg = await withTimeout(deps.getRegistration(), L.FETCH_TIMEOUT_MS);
      } catch (_) {
        return false;
      }
      if (!reg) return true; // Service Worker が無い環境では、読み直すだけでよい
      try {
        await withTimeout(reg.update(), L.FETCH_TIMEOUT_MS);
      } catch (_) {
        return false;
      }
      const worker = reg.installing || reg.waiting;
      if (!worker) return true;
      try {
        await withTimeout(
          new Promise((resolve, reject) => {
            const look = () => {
              if (worker.state === "activated") resolve();
              else if (worker.state === "redundant") reject(new Error("install failed"));
            };
            worker.addEventListener("statechange", look);
            look();
          }),
          L.INSTALL_TIMEOUT_MS
        );
      } catch (_) {
        return false;
      }
      return true;
    };

    // 「更新する」。force: 未保存の入力があると知らせたうえで、利用者が破棄を選んだ
    const apply = async ({ force = false } = {}) => {
      if (applying) return view();
      // 1か所め: 最初。force（入力を破棄して更新）でも断る
      if (blocked()) {
        s.blockedNotice = true;
        s.dismissed = null;
        s.phase = null;
        emit();
        return view();
      }
      applying = true;
      try {
        s.blockedNotice = false;
        s.error = null;
        s.phase = "applying";
        s.dismissed = null;
        emit();
        await check({ manual: true });
        if (s.result === "offline" || s.result === "failed") {
          s.error = "offline";
          s.phase = null;
          return view();
        }
        if (!s.available || s.stuck) {
          s.phase = null;
          return view();
        }
        if (!force && deps.isEditing()) {
          s.phase = "confirm";
          return view();
        }
        if (!(await prepareWorker())) {
          s.error = "install";
          s.phase = null;
          return view();
        }
        // 準備を待つ間に入力が始まった場合も、勝手に読み直さない
        if (!force && deps.isEditing()) {
          s.phase = "confirm";
          return view();
        }
        // 2か所め: 再読み込みの直前（準備を待つ間に、断る状態になった場合も）
        if (blocked()) {
          s.blockedNotice = true;
          s.phase = null;
          return view();
        }
        writeAttempt({ target: s.latest, count: s.attempts + 1 });
        deps.reload();
        return view();
      } finally {
        applying = false;
        emit();
      }
    };

    return {
      view,
      check,
      apply,
      later() {
        s.dismissed = s.latest;
        s.phase = null;
        s.error = null;
        emit();
      },
      cancelConfirm() {
        s.phase = null;
        emit();
      },
    };
  },
};
