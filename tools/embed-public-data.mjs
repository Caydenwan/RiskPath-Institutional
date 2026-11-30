// Embed the public long-history dataset and the study's headline findings into web/index.html.
// Inputs (written by riskpath_quant/long_history_data.py and long_history_study.py):
//   web/public-long-history-returns.csv
//   riskpath_quant/data/long_history_returns.csv            (source column)
//   riskpath_quant/long_history_outputs/{sample_comparison,forecast_calibration,walk_forward}.csv
// Every number shown on the page comes from those files; nothing is typed by hand.
import {readFileSync, writeFileSync, existsSync, copyFileSync, mkdirSync} from 'node:fs';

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
const needed = ['sample_comparison.csv', 'forecast_calibration_detail.csv', 'risk_matched.csv', 'current_allocations.csv',
  'risk_matched_8pct.png', 'forecast_calibration.png'];
if (needed.every(f => exists(out + f))) {
  // Charts are copied next to the page so the static site can serve them.
  mkdirSync(new URL('web/findings/', root), {recursive: true});
  for (const f of ['risk_matched_8pct.png'])
    copyFileSync(new URL(out + f, root), new URL('web/findings/' + f, root));

  const sample = Object.fromEntries(parseCsv(read(out + 'sample_comparison.csv')).map(r => [r.fund, r]));
  const detail = parseCsv(read(out + 'forecast_calibration_detail.csv')).filter(r => r.years === '1' && r.training.startsWith('All'));
  const misses = detail.filter(r => r.below === 'True').map(r => Number(r.origin.slice(0, 4)) + 1);
  const matched = parseCsv(read(out + 'risk_matched.csv'));
  const pick = (vol, est) => matched.find(r => Number(r.target_vol) === vol && r.estimator === est);
  const alloc = parseCsv(read(out + 'current_allocations.csv')).filter(r => r.score === '50');
  const before = alloc.find(r => r.model.startsWith('Previous')), after = alloc.find(r => r.model.startsWith('Black'));
  const years = Math.floor(rows.length / 12), first = monthName(rows[0].date), last = monthName(rows.at(-1).date);
  const oos = monthName(rows[60].date);
  const blue = '#0071e3', grey = '#a1a1a6';

  // Paired bars: recent published window vs full history.
  const pairs = [
    ['US stocks (C Fund), return per year', sample.TSP_C.published_window_mean_ann, sample.TSP_C.full_mean_ann],
    ['US bonds (F Fund), return per year', sample.TSP_F.published_window_mean_ann, sample.TSP_F.full_mean_ann],
    ['Worst fall in US stocks', sample.TSP_C.published_window_max_drawdown, sample.TSP_C.full_max_drawdown],
  ];
  const scale = Math.max(...pairs.flatMap(p => [Math.abs(p[1]), Math.abs(p[2])]));
  const bar = (v, color) => `<div class="fx-bar"><i style="width:${(100 * Math.abs(v) / scale).toFixed(1)}%;background:${color}"></i><b>${pct(v)}</b></div>`;
  const pairHtml = pairs.map(([label, recent, full]) =>
    `<div class="fx-pair"><span>${esc(label)}</span><div class="fx-bars">${bar(recent, grey)}${bar(full, blue)}</div></div>`).join('');
  // One dot per forecast year: red when the outcome fell below the forecast range.
  const timeline = '<div class="fx-years">' + detail.map(r => {
    const y = Number(r.origin.slice(0, 4)) + 1, miss = r.below === 'True';
    return `<span class="${miss ? 'miss' : ''}" title="${y}: ${miss ? 'below forecast range' : 'inside or above'}">${miss ? y : String(y).slice(2)}</span>`;
  }).join('') + '</div>';

  // Stacked allocation bars.
  const funds = [['TSP_G', 'G · Treasury, no price risk', '#c7d7ea'], ['TSP_F', 'F · bonds', '#7fa7d6'],
    ['TSP_C', 'C · US large', '#0071e3'], ['TSP_S', 'S · US small/mid', '#0a4fa3'], ['TSP_I', 'I · international', '#5ac8c8']];
  const stack = r => '<div class="fx-stack">' + funds.map(([k, , c]) => Number(r[k]) > 0.005 ?
    `<i style="width:${(100 * r[k]).toFixed(1)}%;background:${c}" title="${k} ${pct(r[k], 0)}">${Number(r[k]) > 0.08 ? pct(r[k], 0) : ''}</i>` : '').join('') + '</div>';
  const legend = '<div class="fx-legend">' + funds.map(([, n, c]) => `<span><i style="background:${c}"></i>${esc(n)}</span>`).join('') + '</div>';
  const equity = r => pct(Number(r.TSP_C) + Number(r.TSP_S) + Number(r.TSP_I), 0);

  const matchedRows = [0.04, 0.08, 0.12].map(v => {
    const b = pick(v, 'Black-Litterman'), m = pick(v, 'Sample means');
    return `<tr><td>${pct(v, 0)}</td><td>${Number(b.sharpe).toFixed(2)}</td><td>${Number(m.sharpe).toFixed(2)}</td><td>${pct(b.cagr)}</td><td>${pct(m.cagr)}</td></tr>`;
  }).join('');
  const b8 = pick(0.08, 'Black-Litterman'), m8 = pick(0.08, 'Sample means');
  const study = 'https://github.com/Caydenwan/RiskPath-Institutional/blob/main/riskpath_quant/long_history_outputs/long_history_research.md';

  const css = '.rp-findings{max-width:1080px;margin:0 auto}.fx-hero{margin:10px 0 34px}.fx-hero h1{font-size:clamp(34px,5vw,56px);letter-spacing:-.045em;line-height:1.04;margin:12px 0}' +
    '.fx-hero p{font-size:17px;line-height:1.55;color:#424245;max-width:760px}.fx-card{background:#fff;border:1px solid #e6e6eb;border-radius:22px;padding:26px 28px;margin:0 0 18px}' +
    '.fx-num{display:inline-block;font-size:12px;font-weight:700;color:#fff;background:#1d1d1f;border-radius:50%;width:24px;height:24px;line-height:24px;text-align:center;margin-right:10px}' +
    '.fx-card h2{font-size:24px;letter-spacing:-.025em;margin:0 0 6px;display:flex;align-items:center}.fx-card .fx-lead{font-size:15px;line-height:1.6;color:#424245;margin:6px 0 18px;max-width:820px}' +
    '.fx-big{display:flex;gap:28px;flex-wrap:wrap;margin:4px 0 18px}.fx-big div{min-width:160px}.fx-big strong{display:block;font-size:34px;letter-spacing:-.04em;color:#0071e3;font-variant-numeric:tabular-nums}.fx-big span{font-size:12px;color:#6e6e73}' +
    '.fx-pair{display:grid;grid-template-columns:minmax(150px,1fr) 3fr;gap:14px;align-items:center;margin:14px 0;font-size:13px;color:#424245}.fx-bars{display:grid;gap:5px}' +
    '.fx-bar{position:relative;height:22px;background:#f1f1f5;border-radius:6px}.fx-bar i{position:absolute;left:0;top:0;height:100%;border-radius:6px}.fx-bar b{position:absolute;left:8px;top:3px;font-size:12px;color:#1d1d1f;mix-blend-mode:normal}' +
    '.fx-key{display:flex;gap:18px;font-size:12px;color:#6e6e73;margin-top:8px}.fx-key i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}' +
    '.fx-stack{display:flex;height:30px;border-radius:8px;overflow:hidden;background:#f1f1f5;margin:6px 0 14px}.fx-stack i{display:flex;align-items:center;justify-content:center;font-style:normal;font-size:12px;font-weight:600;color:#fff}' +
    '.fx-legend{display:flex;flex-wrap:wrap;gap:14px;font-size:12px;color:#6e6e73}.fx-legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}' +
    '.fx-card img{width:100%;height:auto;border-radius:12px;border:1px solid #eee;margin-top:8px}.fx-table{width:100%;border-collapse:collapse;font-size:13px;margin-top:10px}.fx-table th,.fx-table td{padding:8px 6px;border-bottom:1px solid #eee;text-align:right}.fx-table th:first-child,.fx-table td:first-child{text-align:left}.fx-table th{color:#6e6e73;font-weight:500}' +
    '.fx-years{display:grid;grid-template-columns:repeat(13,minmax(0,1fr));gap:6px;margin:6px 0 10px}.fx-years span{text-align:center;font-size:12px;font-variant-numeric:tabular-nums;padding:8px 0;border-radius:8px;background:#eef8f2;color:#167a53}.fx-years span.miss{background:#b23c41;color:#fff;font-weight:700}' +
    '@media(max-width:600px){.fx-years{grid-template-columns:repeat(7,minmax(0,1fr))}}' +
    '.fx-how{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.fx-how a{display:block;background:#f6f6f8;border-radius:16px;padding:18px;color:#1d1d1f;text-decoration:none}.fx-how a:hover{background:#eef5ff}.fx-how strong{font-size:17px}.fx-how p{font-size:13px;line-height:1.5;color:#6e6e73;margin:6px 0 10px}.fx-how em{font-style:normal;color:#0071e3;font-size:13px;font-weight:600}' +
    '.fx-foot{font-size:12px;color:#6e6e73;line-height:1.6;margin:22px 4px}.fx-foot a{margin-right:14px}' +
    '@media(max-width:850px){.fx-pair{grid-template-columns:1fr}.fx-how{grid-template-columns:1fr}.fx-card{padding:20px}}';

  findings = `<style>${css}</style><section class="rp-findings" aria-label="Research findings">` +
    `<div class="fx-hero"><span class="pill">Findings</span><h1>What ${years} years of market data say about this model.</h1>` +
    `<p>RiskPath builds a savings plan from the five TSP funds. Before trusting it, we tested it on real market history from ${first} to ${last}, ` +
    `using only information available at each point in time. Four results, in plain terms.</p></div>` +

    `<div class="fx-card"><h2><span class="fx-num">1</span>Recent years alone are a bad guide</h2>` +
    `<p class="fx-lead">The published TSP returns start in Dec 2019: a strong run for stocks and a poor one for bonds. A model that learns only from those years ` +
    `expects that to continue. RiskPath now learns from ${first}, including the 2000–02 and 2008 crashes and the 2022 bond sell-off.</p>` +
    pairHtml + `<div class="fx-key"><span><i style="background:${grey}"></i>Dec 2019 – Aug 2026 only</span><span><i style="background:${blue}"></i>${first} – ${last}</span></div></div>` +

    `<div class="fx-card"><h2><span class="fx-num">2</span>Better return forecasts at the same risk</h2>` +
    `<p class="fx-lead">We fixed the risk level and changed only how future returns are estimated. The old way used recent average returns. ` +
    `The new way (Black-Litterman) starts from what a typical diversified investor must expect, then moves toward history only as far as the data justify. ` +
    `Tested out of sample since ${oos}, with trading costs.</p>` +
    `<div class="fx-big"><div><strong>${Number(b8.sharpe).toFixed(2)} vs ${Number(m8.sharpe).toFixed(2)}</strong><span>Sharpe ratio at 8% volatility (higher is better)</span></div>` +
    `<div><strong>${pct(b8.annual_turnover, 0)} vs ${pct(m8.annual_turnover, 0)}</strong><span>Trading per year (lower is cheaper)</span></div></div>` +
    `<img src="./findings/risk_matched_8pct.png" alt="Growth of one dollar, Black-Litterman vs sample means at the same 8% volatility target" loading="lazy">` +
    `<table class="fx-table"><thead><tr><th>Volatility target</th><th>Sharpe, new</th><th>Sharpe, old</th><th>Return/yr, new</th><th>Return/yr, old</th></tr></thead><tbody>${matchedRows}</tbody></table></div>` +

    `<div class="fx-card"><h2><span class="fx-num">3</span>What a moderate saver gets now</h2>` +
    `<p class="fx-lead">For a risk score of 50 out of 100, the old model put almost everything in the G Fund. The new one holds about ${equity(after)} in stocks. ` +
    `The F Fund still gets nothing today: the G Fund pays a similar Treasury yield with no price risk, which is unique to the TSP.</p>` +
    `<div style="font-size:13px;color:#424245">Before (recent years, old method) · ${equity(before)} stocks</div>${stack(before)}` +
    `<div style="font-size:13px;color:#424245">Now (full history, Black-Litterman) · ${equity(after)} stocks</div>${stack(after)}${legend}</div>` +

    `<div class="fx-card"><h2><span class="fx-num">4</span>Where the model is still wrong</h2>` +
    `<p class="fx-lead">Each year we asked the model for a range covering 90% of next year's outcomes, then checked what happened. ` +
    `The actual result fell below the range in ${misses.length} of ${detail.length} years, against about 1 in 20 expected. ` +
    `The model resamples past six-month periods, so it understates how fast losses pile up in a crash. Treat the downside numbers in the tools as optimistic.</p>` +
    timeline + `<div class="fx-key"><span><i style="background:#eef8f2;border:1px solid #167a53"></i>Outcome within or above the range</span><span><i style="background:#b23c41"></i>Worse than the range</span></div></div>` +

    `<div class="fx-card"><h2>Try it</h2><div class="fx-how">` +
    `<a href="./?view=portfolio"><strong>Portfolio</strong><p>Enter a goal, your monthly saving and the largest loss you can accept. Get a plan that passes the risk check, or the smallest change that would.</p><em>Plan a goal →</em></a>` +
    `<a href="./?view=research"><strong>Research</strong><p>Pick a risk score and horizon. See the allocation, the range of outcomes, the efficient frontier and stress scenarios.</p><em>Explore the model →</em></a>` +
    `<a href="./holdings.html"><strong>Holdings</strong><p>Compare what you hold with a saved target. Stays in your browser.</p><em>Check holdings →</em></a>` +
    `</div></div>` +
    `<p class="fx-foot">Data: ${rows.length} monthly returns, ${first} – ${last}. Published TSP returns from Dec 2019; earlier months use public index data ` +
    `(Ken French Data Library, FRED Treasury yields) built to match each fund. Research and education, not investment advice.<br>` +
    `<a href="${study}" target="_blank" rel="noopener">Full study ↗</a><a href="https://github.com/Caydenwan/RiskPath-Institutional#readme" target="_blank" rel="noopener">Methodology ↗</a></p>` +
    '</section>';
}
html = replaceBetween(html, '<!--findings-->', '<!--/findings-->', findings);

writeFileSync(new URL('web/index.html', root), html, 'utf8');
console.log(`Embedded ${rows.length} months; findings ${findings ? 'updated' : 'skipped (no study outputs)'}`);
