// Embed the public long-history dataset and the study's headline findings into web/index.html.
// Inputs (written by riskpath_quant/long_history_data.py and long_history_study.py):
//   web/public-long-history-returns.csv
//   riskpath_quant/data/long_history_returns.csv            (source column)
//   riskpath_quant/long_history_outputs/{sample_comparison,forecast_calibration,walk_forward}.csv
// Every number shown on the page comes from those files; nothing is typed by hand.
import {readFileSync, writeFileSync, existsSync} from 'node:fs';

const root = new URL('../', import.meta.url);
const read = rel => readFileSync(new URL(rel, root), 'utf8');
const exists = rel => existsSync(new URL(rel, root));

function splitCsvLine(line) {
  // Handles quoted fields such as "Black-Litterman, score 50".
  const out = [];
  let field = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (quoted && line[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted;
    } else if (c === ',' && !quoted) { out.push(field); field = ''; } else field += c;
  }
  out.push(field);
  return out;
}

function parseCsv(text) {
  const [head, ...rows] = text.trim().split(/\r?\n/);
  const cols = splitCsvLine(head);
  return rows.map(line => Object.fromEntries(splitCsvLine(line).map((v, i) => [cols[i], v])));
}

const monthName = iso => new Date(iso + 'T00:00:00Z').toLocaleString('en-US', {month: 'short', year: 'numeric', timeZone: 'UTC'});
const pct = (x, d = 1) => (100 * Number(x)).toFixed(d) + '%';
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));

function replaceBetween(html, start, end, content) {
  const a = html.indexOf(start), b = html.indexOf(end);
  if (a < 0 || b < a) throw Error('Marker not found: ' + start);
  return html.slice(0, a + start.length) + content + html.slice(b);
}

let html = read('web/index.html');

// 1. Dataset
const csv = read('web/public-long-history-returns.csv').trim() + '\n';
const rows = parseCsv(csv);
const literal = /const PUBLIC_CSV=("(?:[^"\\]|\\.)*")/;
if (!literal.test(html)) throw Error('PUBLIC_CSV literal not found');
html = html.replace(literal, 'const PUBLIC_CSV=' + JSON.stringify(csv));

const sources = parseCsv(read('riskpath_quant/data/long_history_returns.csv'));
const published = sources.filter(r => r.source === 'tsp_published');
const note = `5 TSP funds · ${rows.length} months · ${monthName(rows[0].date)}–${monthName(rows.at(-1).date)}. ` +
  `Published TSP returns ${monthName(published[0].date)}–${monthName(published.at(-1).date)}; Ken French and FRED proxies before. No API key.`;
html = replaceBetween(html, '<!--public-data-note-->', '<!--/public-data-note-->', esc(note));

// 2. Findings band
const out = 'riskpath_quant/long_history_outputs/';
let findings = '';
if (['sample_comparison.csv', 'forecast_calibration_detail.csv', 'risk_matched.csv'].every(f => exists(out + f))) {
  const sample = Object.fromEntries(parseCsv(read(out + 'sample_comparison.csv')).map(r => [r.fund, r]));
  const detail = parseCsv(read(out + 'forecast_calibration_detail.csv'))
    .filter(r => r.years === '1' && r.training.startsWith('All'));
  const misses = detail.filter(r => r.below === 'True').map(r => Number(r.origin.slice(0, 4)) + 1);
  const matched = parseCsv(read(out + 'risk_matched.csv')).filter(r => Number(r.target_vol) === 0.08);
  const bl = matched.find(r => r.estimator === 'Black-Litterman');
  const sm = matched.find(r => r.estimator === 'Sample means');
  const shortKey = 'published_window_mean_ann';
  const tiles = [
    ['The 2019–2026 window was unusual',
      `US equity (C) returned ${pct(sample.TSP_C[shortKey])}/yr in the published TSP months vs ${pct(sample.TSP_C.full_mean_ann)} over the full sample; ` +
      `bonds (F) ${pct(sample.TSP_F[shortKey])} vs ${pct(sample.TSP_F.full_mean_ann)}. Models trained on it alone chase that run.`],
    ['Black-Litterman vs sample means, same risk',
      `At an 8% volatility target, walk-forward since ${monthName(rows[60].date)}: Sharpe ${Number(bl.sharpe).toFixed(2)} vs ${Number(sm.sharpe).toFixed(2)}, ` +
      `turnover ${pct(bl.annual_turnover, 0)} vs ${pct(sm.annual_turnover, 0)} a year.`],
    ['Known gap: crash tails',
      `1-year outcomes fell below the forecast 5th percentile in ${misses.length} of ${detail.length} years (${misses.join(', ')}), ` +
      'about 1 in 20 expected. Block resampling understates how losses cluster.'],
  ];
  const study = 'https://github.com/Caydenwan/RiskPath-Institutional/blob/main/riskpath_quant/long_history_outputs/long_history_research.md';
  findings = '<style>' +
    '.rp-findings{background:#fff;border:1px solid #e6e6eb;border-radius:22px;padding:22px 24px;margin:0 0 30px}' +
    '.rp-findings h2{font-size:20px;letter-spacing:-.02em;margin:4px 0 14px}' +
    '.rp-findings .rp-f-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}' +
    '.rp-findings .rp-f{background:#f6f6f8;border-radius:14px;padding:14px 16px;font-size:13px;line-height:1.5;color:#424245}' +
    '.rp-findings .rp-f strong{display:block;color:#1d1d1f;font-size:14px;margin-bottom:4px}' +
    '.rp-findings .rp-f-links{font-size:13px;margin-top:12px}.rp-findings .rp-f-links a{margin-right:16px}' +
    '@media(max-width:850px){.rp-findings .rp-f-grid{grid-template-columns:1fr}}</style>' +
    '<section class="rp-findings" aria-label="Research findings">' +
    `<div class="sectionLabel">Research summary · ${rows.length} months of data</div>` +
    `<h2>Tested out of sample on ${Math.floor(rows.length / 12)} years of data</h2><div class="rp-f-grid">` +
    tiles.map(([t, b]) => `<div class="rp-f"><strong>${esc(t)}</strong>${esc(b)}</div>`).join('') +
    `</div><div class="rp-f-links"><a href="${study}" target="_blank" rel="noopener">Full study ↗</a>` +
    '<a href="https://github.com/Caydenwan/RiskPath-Institutional#readme" target="_blank" rel="noopener">Methodology ↗</a></div></section>';
}
html = replaceBetween(html, '<!--findings-->', '<!--/findings-->', findings);

writeFileSync(new URL('web/index.html', root), html, 'utf8');
console.log(`Embedded ${rows.length} months; findings ${findings ? 'updated' : 'skipped (no study outputs)'}`);
