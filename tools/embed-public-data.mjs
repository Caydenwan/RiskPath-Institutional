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
const needed = ['sample_comparison.csv', 'forecast_calibration_detail.csv', 'walk_forward.csv', 'current_allocations.csv', 'example_plan.json'];
if (needed.every(f => exists(out + f))) {
  const sample = Object.fromEntries(parseCsv(read(out + 'sample_comparison.csv')).map(r => [r.fund, r]));
  const detail = parseCsv(read(out + 'forecast_calibration_detail.csv')).filter(r => r.years === '1' && r.training.startsWith('All'));
  const misses = detail.filter(r => r.below === 'True');
  const wf = parseCsv(read(out + 'walk_forward.csv'));
  const alloc = parseCsv(read(out + 'current_allocations.csv')).filter(r => r.model.startsWith('Black'));
  const plan = JSON.parse(read(out + 'example_plan.json'));
  const years = Math.floor(rows.length / 12), first = monthName(rows[0].date), last = monthName(rows.at(-1).date);
  const oos = monthName(rows[60].date);
  const usd = x => '$' + Math.round(Number(x)).toLocaleString('en-US');
  const whole = x => Math.round(100 * Number(x)) + '%';

  const funds = [['TSP_G', 'G Fund', 'Treasury, no price risk', '#c7d7ea'], ['TSP_F', 'F Fund', 'US bonds', '#7fa7d6'],
    ['TSP_C', 'C Fund', 'US large stocks', '#0071e3'], ['TSP_S', 'S Fund', 'US small and mid stocks', '#0a4fa3'],
    ['TSP_I', 'I Fund', 'International stocks', '#5ac8c8']];
  const stack = r => '<div class="ov-stack">' + funds.map(([k, n, , c]) => Number(r[k]) > 0.005 ?
    `<i style="width:${(100 * r[k]).toFixed(1)}%;background:${c}" title="${n} ${whole(r[k])}">${Number(r[k]) > 0.09 ? whole(r[k]) : ''}</i>` : '').join('') + '</div>';
  const legend = '<div class="ov-legend">' + funds.map(([, n, d, c]) => `<span><i style="background:${c}"></i>${n} · ${esc(d)}</span>`).join('') + '</div>';
  const stocks = r => whole(Number(r.TSP_C) + Number(r.TSP_S) + Number(r.TSP_I));
  const mixes = alloc.map(r => `<div class="ov-mix"><span>Risk level ${r.score} · ${stocks(r)} stocks</span>${stack(r)}</div>`).join('');

  const track = [30, 50, 70].map(sc => [`Risk level ${sc}`, wf.find(r => r.strategy === `Black-Litterman, score ${sc}`)])
    .concat([['Classic 60/40 (60% C, 40% F), for comparison', wf.find(r => r.strategy.startsWith('Classic'))]]);
  const trackRows = track.map(([label, r]) => `<tr><td>${esc(label)}</td><td>${pct(r.cagr)}</td><td>${pct(r.worst_12m)}</td><td>${pct(r.max_drawdown)}</td><td>${whole(r.avg_equity)}</td></tr>`).join('');

  const timeline = '<div class="ov-years">' + detail.map(r => {
    const y = Number(r.origin.slice(0, 4)) + 1, miss = r.below === 'True';
    return `<span class="${miss ? 'miss' : ''}" title="${y}">&rsquo;${String(y).slice(2)}</span>`;
  }).join('') + '</div>';

  const inp = plan.inputs, cur = plan.current;
  const alt = plan.alternatives.map(a => a.kind === 'contribution' ? `save ${usd(a.monthly)} a month (${whole(a.success)})` :
    a.kind === 'timeline' ? `wait ${a.years} years (${whole(a.success)})` : `save ${usd(a.monthly)} a month for ${a.years} years (${whole(a.success)})`);
  const altText = alt.length > 1 ? alt.slice(0, -1).join(', ') + ' or ' + alt.at(-1) : alt.join('');
  const study = 'https://github.com/Caydenwan/RiskPath-Institutional/blob/main/riskpath_quant/long_history_outputs/long_history_research.md';

  const css = '.rp-findings{max-width:1080px;margin:0 auto}.ov-hero{margin:14px 0 40px}.ov-hero h1{font-size:clamp(36px,5.4vw,60px);letter-spacing:-.045em;line-height:1.03;margin:14px 0}' +
    '.ov-hero p{font-size:18px;line-height:1.55;color:#424245;max-width:760px}.ov-cta{display:flex;gap:12px;flex-wrap:wrap;margin-top:22px}' +
    '.ov-cta a{padding:13px 20px;border-radius:12px;font-weight:600;font-size:15px;text-decoration:none}.ov-cta a.primary{background:#0071e3;color:#fff}.ov-cta a.secondary{background:#e9e9ed;color:#1d1d1f}' +
    '.ov-section{margin:0 0 40px}.ov-section>h2{font-size:28px;letter-spacing:-.03em;margin:0 0 6px}.ov-section>p.ov-sub{color:#6e6e73;font-size:15px;margin:0 0 18px;max-width:760px;line-height:1.5}' +
    '.ov-steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.ov-card{background:#fff;border:1px solid #e6e6eb;border-radius:20px;padding:22px}' +
    '.ov-card h3{font-size:18px;letter-spacing:-.02em;margin:10px 0 8px}.ov-card p{font-size:14px;line-height:1.55;color:#424245;margin:0 0 10px}.ov-step{display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;border-radius:50%;background:#1d1d1f;color:#fff;font-weight:700;font-size:13px}' +
    '.ov-note{background:#f5f8fc;border:1px solid #dce8f5;border-radius:12px;padding:12px 14px;font-size:13px;line-height:1.5;color:#42556b}' +
    '.ov-mix{font-size:12px;color:#6e6e73;margin:10px 0 4px}.ov-stack{display:flex;height:22px;border-radius:7px;overflow:hidden;background:#f1f1f5;margin-top:4px}.ov-stack i{display:flex;align-items:center;justify-content:center;font-style:normal;font-size:11px;font-weight:600;color:#fff}' +
    '.ov-legend{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px;color:#6e6e73;margin-top:12px}.ov-legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}' +
    '.ov-tools{display:grid;grid-template-columns:1.4fr 1fr 1fr;gap:14px}.ov-tool{display:flex;flex-direction:column;background:#fff;border:1px solid #e6e6eb;border-radius:20px;padding:22px;color:#1d1d1f;text-decoration:none}' +
    '.ov-tool:hover{border-color:#9bcaff}.ov-tool h3{font-size:20px;margin:4px 0 8px;letter-spacing:-.02em}.ov-tool p{font-size:14px;line-height:1.55;color:#424245;margin:0 0 12px}.ov-tool ul{margin:0 0 14px;padding-left:18px;font-size:13px;color:#424245;line-height:1.7}' +
    '.ov-tool em{margin-top:auto;font-style:normal;color:#0071e3;font-weight:600;font-size:14px}.ov-tag{font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#6e6e73}' +
    '.ov-example{background:#f6f6f8;border-radius:14px;padding:14px;font-size:13px;line-height:1.55;color:#424245;margin:0 0 14px}.ov-example strong{color:#1d1d1f}' +
    '.ov-table{width:100%;border-collapse:collapse;font-size:14px}.ov-table th,.ov-table td{padding:11px 8px;border-bottom:1px solid #eee;text-align:right;font-variant-numeric:tabular-nums}.ov-table th:first-child,.ov-table td:first-child{text-align:left}.ov-table th{color:#6e6e73;font-weight:500;font-size:12px}' +
    '.ov-years{display:grid;grid-template-columns:repeat(13,minmax(0,1fr));gap:6px;margin:12px 0 8px}.ov-years span{text-align:center;font-size:12px;font-variant-numeric:tabular-nums;padding:8px 0;border-radius:8px;background:#eef8f2;color:#167a53}.ov-years span.miss{background:#b23c41;color:#fff;font-weight:700}' +
    '.ov-key{display:flex;gap:18px;flex-wrap:wrap;font-size:12px;color:#6e6e73}.ov-key i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}' +
    '.ov-two{display:grid;grid-template-columns:1.25fr 1fr;gap:14px}.ov-foot{font-size:12px;color:#6e6e73;line-height:1.6;margin:10px 4px 30px}.ov-foot a{margin-right:14px}' +
    '@media(max-width:900px){.ov-steps,.ov-tools,.ov-two{grid-template-columns:1fr}.ov-years{grid-template-columns:repeat(7,minmax(0,1fr))}.ov-table{font-size:13px}.ov-table th,.ov-table td{padding:9px 4px}}';

  findings = `<style>${css}</style><section class="rp-findings" aria-label="Overview">` +
    `<div class="ov-hero"><span class="pill">Overview</span><h1>Plan your TSP savings with a model you can check.</h1>` +
    `<p>RiskPath turns a savings goal into a mix of the five TSP funds. It shows how likely the plan is to reach the goal and how far it could fall on the way. ` +
    `Everything runs on ${years} years of real market data, in your browser.</p>` +
    `<div class="ov-cta"><a class="primary" href="./?view=portfolio">Plan a goal →</a><a class="secondary" href="#how">How the model works</a></div></div>` +

    `<div class="ov-section" id="how"><h2>How it works</h2><p class="ov-sub">Three steps, from data to a plan.</p><div class="ov-steps">` +
    `<div class="ov-card"><span class="ov-step">1</span><h3>Real market history</h3><p>Monthly returns for the G, F, C, S and I funds from ${first} to ${last}: ` +
    `the 2000–02 and 2008 crashes, COVID and the 2022 bond sell-off are all in it. Published TSP returns since Dec 2019; earlier months rebuilt from public index data.</p>` +
    `<div class="ov-note">Why so long? The years since Dec 2019 alone show US stocks at ${pct(sample.TSP_C.published_window_mean_ann)} a year and bonds at ${pct(sample.TSP_F.published_window_mean_ann)}. ` +
    `Over the full history it is ${pct(sample.TSP_C.full_mean_ann)} and ${pct(sample.TSP_F.full_mean_ann)}.</div></div>` +
    `<div class="ov-card"><span class="ov-step">2</span><h3>A fund mix for your risk level</h3><p>Expected returns start from what a typical diversified investor must expect, then move toward history only as far as the data support ` +
    `(Black-Litterman). The model then picks the mix with the best expected return for your risk level, within fund limits.</p>${mixes}${legend}</div>` +
    `<div class="ov-card"><span class="ov-step">3</span><h3>Thousands of possible futures</h3><p>It builds 2,000 futures from real six-month stretches of history, adds your monthly savings and trading costs, ` +
    `then counts how often you reach the goal and how often the plan falls more than you said you can accept.</p>` +
    `<div class="ov-note">A plan is shown only if the chance of breaking your loss limit stays under your threshold, checked on a separate set of simulations.</div></div>` +
    `</div></div>` +

    `<div class="ov-section"><h2>What you can do</h2><p class="ov-sub">Three tools, one dataset.</p><div class="ov-tools">` +
    `<a class="ov-tool" href="./?view=portfolio"><span class="ov-tag">Portfolio</span><h3>Plan a goal</h3><p>Tell it your starting amount, monthly saving, horizon, goal and the largest fall you can live with.</p>` +
    `<div class="ov-example"><strong>Example.</strong> ${usd(inp.initial)} today, ${usd(inp.contribution)} a month, a ${usd(inp.goal)} goal in ${inp.years} years (today's dollars), at most a ${inp.max_drawdown}% fall. ` +
    `Chance of reaching it: <strong>${whole(cur.success)}</strong>. To get above ${inp.confidence}%: ${esc(altText)}.</div><em>Plan a goal →</em></a>` +
    `<a class="ov-tool" href="./?view=research"><span class="ov-tag">Research</span><h3>Understand the mix</h3><p>Pick a risk level and horizon.</p>` +
    `<ul><li>Which funds the model holds</li><li>Range of outcomes over time</li><li>Risk and past crises</li><li>How stable the weights are</li></ul><em>Explore the model →</em></a>` +
    `<a class="ov-tool" href="./holdings.html"><span class="ov-tag">Holdings</span><h3>Check your account</h3><p>Enter what you hold and compare it with a saved target. Nothing leaves your browser.</p><em>Check holdings →</em></a>` +
    `</div></div>` +

    `<div class="ov-section"><h2>How well it works</h2><p class="ov-sub">Tested the honest way: each decision uses only data available at that time.</p><div class="ov-two">` +
    `<div class="ov-card"><h3>If you had followed it since ${oos}</h3><p>Rebalanced every quarter, after 15 bp trading costs.</p>` +
    `<table class="ov-table"><thead><tr><th></th><th>Return / yr</th><th>Worst 12 months</th><th>Largest fall</th><th>Avg. stocks</th></tr></thead><tbody>${trackRows}</tbody></table>` +
    `<p style="margin-top:12px;font-size:13px;color:#6e6e73">Lower risk levels give up return for smaller falls. Past results do not guarantee future ones.</p></div>` +
    `<div class="ov-card"><h3>Know its limits</h3><p>Each year we asked for a range covering 90% of next year's outcomes, then checked. The result was worse than the range in ` +
    `<strong>${misses.length} of ${detail.length}</strong> years, about 1 in ${Math.round(detail.length / Math.max(misses.length, 1))} instead of 1 in 20. ` +
    `Crashes are worse than the simulations suggest, so treat the downside numbers as optimistic.</p>${timeline}` +
    `<div class="ov-key"><span><i style="background:#eef8f2;border:1px solid #167a53"></i>Within or above the range</span><span><i style="background:#b23c41"></i>Worse than the range</span></div></div>` +
    `</div></div>` +

    `<p class="ov-foot">Data: ${rows.length} monthly returns, ${first} – ${last}. Published TSP returns from Dec 2019; earlier months use public index data ` +
    `(Ken French Data Library, FRED Treasury yields) built to match each fund. Research and education, not investment advice.<br>` +
    `<a href="${study}" target="_blank" rel="noopener">Full study ↗</a><a href="https://github.com/Caydenwan/RiskPath-Institutional#readme" target="_blank" rel="noopener">Methodology ↗</a><a href="https://github.com/Caydenwan/RiskPath-Institutional" target="_blank" rel="noopener">Source code ↗</a></p>` +
    '</section>';
}
html = replaceBetween(html, '<!--findings-->', '<!--/findings-->', findings);

writeFileSync(new URL('web/index.html', root), html, 'utf8');
console.log(`Embedded ${rows.length} months; findings ${findings ? 'updated' : 'skipped (no study outputs)'}`);
