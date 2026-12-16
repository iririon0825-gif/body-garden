// v35.2 のガードテスト用：「触らない CSS」の規則だけを抜き出す（実行時に git は使わない）
const lf = (s) => s.replace(/\r\n/g, "\n");
const SELECTORS = /\.home-bg|\.hero-section|\.hero-main|\.hero-stat-card|\.hero-person|\.hero-enisha|\.hero-bouquet|\.home-title-bar|\.home-tagline|\.home-date|\.injection-vase|\.condition-card::after|\[data-bg="magic"\] \.(?:injection-card|protein-value|protein-card \.progress-fill|protein-card \.chip-btn)|(?:main|body):has\(/;
function extractUntouched(text) {
  const t = lf(text).replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(t))) {
    const sel = m[1].replace(/\s+/g, " ").trim();
    const body = m[2].replace(/\s+/g, " ").trim();
    if (SELECTORS.test(sel) || /--hp-panel\s*:/.test(body)) out.push(sel + "{" + body + "}");
  }
  return out;
}
module.exports = { extractUntouched };
