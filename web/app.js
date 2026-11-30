// RiskPath front end.
// Overview and Model render from precomputed data (data/site.json, built by riskpath_quant/site_data.py).
// Plan renders the precomputed default instantly and runs the Python engine (worker.js, Pyodide) for new inputs.
'use strict';

const REPO = 'https://github.com/Caydenwan/RiskPath-Institutional';
const FUNDS = [
  {key: 'TSP_G', name: 'G Fund', desc: 'Treasury securities, no price risk', color: 'var(--g)', hex: '#c7d7ea'},
  {key: 'TSP_F', name: 'F Fund', desc: 'US bonds', color: 'var(--f)', hex: '#7fa7d6'},
  {key: 'TSP_C', name: 'C Fund', desc: 'US large-company stocks', color: 'var(--c)', hex: '#0071e3'},
  {key: 'TSP_S', name: 'S Fund', desc: 'US small and mid-size stocks', color: 'var(--s)', hex: '#0a4fa3'},
  {key: 'TSP_I', name: 'I Fund', desc: 'International stocks', color: 'var(--i)', hex: '#5ac8c8'},
];
const STOCKS = ['TSP_C', 'TSP_S', 'TSP_I'];
const HORIZONS = [1, 3, 5, 10, 15, 20, 30];
// What each fund holds and how to get similar exposure outside the TSP.
const FUND_INFO = {
  TSP_G: {index: 'No index: special Treasury securities',
    holds: 'Short-term US Treasury securities issued only to the TSP. The rate is reset monthly from the average yield of Treasuries with 4 or more years to maturity, and the principal does not lose value.',
    outside: 'No true equivalent. Treasury bill and money market funds have no price risk but pay short-term rates; intermediate Treasury funds pay similar yields but their prices move.'},
  TSP_F: {index: 'Bloomberg US Aggregate Bond Index',
    holds: 'Investment-grade US bonds: Treasuries, government-related bonds, mortgage-backed securities and corporate bonds. Prices fall when rates rise.',
    outside: 'US Aggregate bond index funds, for example AGG, BND or SPAB.',
    proxy: 'Before Dec 2019, RiskPath approximates the F Fund with a 7-year Treasury bond, so mortgage and corporate credit risk are not in that part of the history.'},
  TSP_C: {index: 'S&P 500',
    holds: 'About 500 of the largest US companies, weighted by market value.',
    outside: 'S&P 500 index funds, for example FXAIX, VOO or IVV.'},
  TSP_S: {index: 'Dow Jones US Completion Total Stock Market Index',
    holds: 'US companies that are not in the S&P 500, mostly mid-size and small. Together, C and S cover the whole US stock market.',
    outside: 'FSMAX tracks the same index; VXF tracks a very similar one (S&P Completion).'},
  TSP_I: {index: 'MSCI ACWI IMI ex USA ex China ex Hong Kong (since 2024)',
    holds: 'About 5,600 large, mid and small companies in 21 developed and 23 emerging markets, excluding China and Hong Kong. Before 2024 the fund tracked MSCI EAFE (developed markets only).',
    outside: 'No exact match. Broad international funds such as FTIHX or IXUS are closest but include China and Hong Kong.',
    proxy: 'Before Dec 2019, RiskPath uses developed markets outside the US as the proxy.'},
};
const SOURCES = [
  ['FRTIB: I Fund benchmark change', 'https://www.frtib.gov/pdf/reading-room/PressRel/PR_2023-11-14_I-Fund-Benchmark-Change.pdf'],
  ['Morningstar: TSP funds and similar public funds', 'https://www.morningstar.com/personal-finance/how-your-us-thrift-savings-plan-tsp-funds-stacked-up-2025'],
];
// Heat colors: diverging (red to green around zero) or one-sided (better = greener).
function heat(value, scale, invert = false) {
  if (value === null || value === undefined || Number.isNaN(value)) return '#f1f1f5';
  let t = Math.max(-1, Math.min(1, value / scale));
  if (invert) t = -t;
  return t >= 0 ? `hsl(152 55% ${Math.round(96 - 40 * t)}%)` : `hsl(358 70% ${Math.round(96 + 38 * t)}%)`;
}
function heatText(bg) { const m = /(\d+)%\)$/.exec(bg); return m && Number(m[1]) < 66 ? '#fff' : 'var(--ink)'; }
function cell(value, text, scale, invert = false, extra = '') {
  const bg = heat(value, scale, invert);
  return `<td class="hcell" style="background:${bg};color:${heatText(bg)}" ${extra}>${text}</td>`;
}

// ---------------------------------------------------------------- formatting
const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const pct = (x, d = 1) => (100 * x).toFixed(d) + '%';
const signedPct = (x, d = 1) => (x > 0 ? '+' : '') + pct(x, d);
const whole = x => Math.round(100 * x) + '%';
const chance = x => x < .01 ? '<1%' : x > .99 ? '>99%' : whole(x);
const usd = x => '$' + Math.round(x).toLocaleString('en-US');
const usdShort = x => Math.abs(x) >= 1e6 ? '$' + (x / 1e6).toFixed(x >= 1e7 ? 0 : 1) + 'M' : Math.abs(x) >= 1e3 ? '$' + Math.round(x / 1e3) + 'k' : usd(x);
const month = ym => new Date(ym + '-01T00:00:00Z').toLocaleString('en-US', {month: 'short', year: 'numeric', timeZone: 'UTC'});
const stockShare = w => STOCKS.reduce((s, k) => s + (w[k] || 0), 0);
const riskName = s => s < 20 ? 'Capital preservation' : s < 40 ? 'Conservative' : s < 60 ? 'Balanced' : s < 80 ? 'Growth' : 'Aggressive growth';

// ---------------------------------------------------------------- shared pieces
function mixBar(w) {
  return '<div class="mixbar">' + FUNDS.map(f => w[f.key] > .004
    ? `<i style="width:${(100 * w[f.key]).toFixed(1)}%;background:${f.color}" title="${f.name} ${whole(w[f.key])}">${w[f.key] >= .09 ? whole(w[f.key]) : ''}</i>` : '').join('') + '</div>';
}
function legend() {
  return '<div class="legend">' + FUNDS.map(f => `<span><i style="background:${f.color}"></i>${f.name} · ${esc(f.desc)}</span>`).join('') + '</div>';
}
function niceStep(span, target = 5) {
  const raw = span / target, pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map(k => k * pow).find(k => k >= raw) || 10 * pow;
}

// Fan chart: shaded 5th–95th band, median line, optional goal and paid-in lines.
function fanChart({years, p5, p50, p95, goal = null, paid = null, label, width = 460}) {
  const W = width, H = 300, L = 60, R = W - 12, T = 16, B = 258;
  const vals = [...p5, ...p95, ...(goal ? [goal] : []), ...(paid || [])];
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const step = niceStep(hi - lo);
  lo = Math.max(0, Math.floor(lo / step) * step); hi = Math.ceil(hi / step) * step;
  const X = i => L + (years.length > 1 ? i / (years.length - 1) : 0) * (R - L);
  const Y = v => B - (v - lo) / (hi - lo) * (B - T);
  const line = arr => arr.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(v).toFixed(1)).join('');
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">`;
  for (let v = lo; v <= hi + step / 2; v += step)
    svg += `<line x1="${L}" x2="${R}" y1="${Y(v)}" y2="${Y(v)}" stroke="#ececf0"/><text class="axis" x="${L - 8}" y="${Y(v) + 4}" text-anchor="end">${usdShort(v)}</text>`;
  const band = p95.map((v, i) => (i ? 'L' : 'M') + X(i) + ',' + Y(v)).join('') + p5.map((v, i) => 'L' + X(p5.length - 1 - i) + ',' + Y(p5[p5.length - 1 - i])).join('') + 'Z';
  svg += `<path d="${band}" fill="#0071e31f"/>`;
  if (paid) svg += `<path d="${line(paid)}" fill="none" stroke="#a1a1a6" stroke-width="1.6" stroke-dasharray="4 5"/>`;
  if (goal) svg += `<line x1="${L}" x2="${R}" y1="${Y(goal)}" y2="${Y(goal)}" stroke="#a16a16" stroke-width="1.6" stroke-dasharray="7 5"/>`;
  svg += `<path d="${line(p50)}" fill="none" stroke="#0071e3" stroke-width="2.6" stroke-linejoin="round"/>`;
  const ticks = [...new Set([0, Math.round((years.length - 1) / 2), years.length - 1])];
  ticks.forEach(i => svg += `<text class="axis" x="${X(i)}" y="${H - 14}" text-anchor="${i === 0 ? 'start' : i === years.length - 1 ? 'end' : 'middle'}">Year ${years[i]}</text>`);
  svg += '</svg><div class="chart-key"><span><i style="background:#0071e3"></i>Middle outcome</span><span><i style="background:#0071e340;height:9px"></i>90% of simulations</span>' +
    (goal ? '<span><i style="background:#a16a16"></i>Goal</span>' : '') + (paid ? '<span><i style="background:#a1a1a6"></i>Money you put in</span>' : '') + '</div>';
  return svg;
}

// Growth-of-$1 lines on a log scale.
function growthChart(dates, series, label) {
  const W = 1000, H = 330, L = 52, R = 986, T = 14, B = 296;
  const all = series.flatMap(s => s.values);
  const lo = Math.log(Math.min(...all) * .95), hi = Math.log(Math.max(...all) * 1.05);
  const X = i => L + i / (dates.length - 1) * (R - L);
  const Y = v => B - (Math.log(v) - lo) / (hi - lo) * (B - T);
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">`;
  [1, 2, 3, 4, 6, 8, 10, 15, 20].filter(v => Math.log(v) > lo && Math.log(v) < hi).forEach(v =>
    svg += `<line x1="${L}" x2="${R}" y1="${Y(v)}" y2="${Y(v)}" stroke="#ececf0"/><text class="axis" x="${L - 8}" y="${Y(v) + 4}" text-anchor="end">$${v}</text>`);
  dates.forEach((d, i) => { if (d.endsWith('-01') && Number(d.slice(0, 4)) % 5 === 0)
    svg += `<text class="axis" x="${X(i)}" y="${H - 12}" text-anchor="middle">${d.slice(0, 4)}</text>`; });
  series.forEach(s => svg += `<path d="${s.values.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(v).toFixed(1)).join('')}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}"/>`);
  return svg + '</svg><div class="chart-key">' + series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('') + '</div>';
}

// ---------------------------------------------------------------- Overview
function renderOverview(site) {
  const o = site.overview, m = site.meta, plan = site.plan_default;
  const years = Math.floor(m.months / 12);
  const cur = plan.current, inp = plan.inputs;
  const ways = plan.alternatives.map(wayText);
  const waysText = ways.length > 1 ? ways.slice(0, -1).join(', ') + ' or ' + ways.at(-1) : ways.join('');
  const trackRows = o.track.map(t => `<tr><td>${esc(t.label)}</td><td>${pct(t.cagr)}</td><td>${pct(t.worst_12m)}</td><td>${pct(t.max_drawdown)}</td><td>${whole(t.avg_stocks)}</td></tr>`).join('');
  const misses = o.calibration.filter(c => c.miss).length;
  return `
  <section class="hero"><span class="pill">Overview</span>
    <h1>Plan your TSP savings with a model you can check.</h1>
    <p>RiskPath turns a savings goal into a mix of the five TSP funds. It shows how likely the plan is to reach the goal and how far it could fall on the way.
    Everything runs on ${years} years of real market data, in your browser.</p>
    <div class="cta"><a class="btn primary" href="./?view=plan">Check my plan →</a><a class="btn secondary" href="#how">How the model works</a></div>
  </section>

  <section class="section" id="how"><h2>How it works</h2><p class="sub">Three steps, from data to a plan.</p>
    <div class="grid3">
      <div class="card"><span class="step">1</span><h3>Real market history</h3>
        <p>Monthly returns for the G, F, C, S and I funds from ${month(m.first)} to ${month(m.last)}. The 2000–02 and 2008 crashes, COVID and the 2022 bond sell-off are all in it.
        Published TSP returns since ${month(m.published_first)}; earlier months rebuilt from public index data.</p>
        <div class="callout">Why so long? Since ${month(m.published_first)}, US stocks returned ${pct(o.recent_vs_full.TSP_C.recent)} a year and bonds ${pct(o.recent_vs_full.TSP_F.recent)}.
        Over the full history it is ${pct(o.recent_vs_full.TSP_C.full)} and ${pct(o.recent_vs_full.TSP_F.full)}. A model that only sees recent years expects the recent run to continue.</div></div>
      <div class="card"><span class="step">2</span><h3>A fund mix for your risk level</h3>
        <p>Expected returns start from what a typical diversified investor must expect, then move toward history only as far as the data support (Black-Litterman).
        The model picks the mix with the best expected return for your risk level, within fund limits.</p>
        ${o.mixes.map(x => `<div class="note" style="margin:10px 0 4px">Risk level ${x.level} · ${whole(stockShare(x.weights))} stocks</div>${mixBar(x.weights)}`).join('')}
        ${legend()}</div>
      <div class="card"><span class="step">3</span><h3>Thousands of possible futures</h3>
        <p>It builds ${plan.paths.toLocaleString('en-US')} futures from real six-month stretches of history, adds your monthly savings and trading costs,
        then counts how often you reach the goal and how often the plan falls more than you said you can accept.</p>
        <div class="callout">A plan is shown only if the chance of breaking your loss limit stays under your threshold, checked on a separate set of simulations.</div></div>
    </div></section>

  <section class="section"><h2>What you can do</h2><p class="sub">Three tools, one dataset.</p>
    <div class="grid3">
      <a class="card tool" href="./?view=plan"><span class="tag">Plan</span><h3>Can I reach my goal?</h3>
        <p>Your starting amount, monthly saving, horizon, goal and the largest fall you can live with.</p>
        <div class="example"><strong>Example.</strong> ${usd(inp.initial)} today, ${usd(inp.contribution)} a month, ${usd(inp.goal)} in ${inp.years} years (today's dollars), at most a ${inp.max_drawdown}% fall.
        Chance of reaching it: <strong>${whole(cur.success)}</strong>.${ways.length ? ` To get above ${inp.confidence}%: ${esc(waysText)}.` : ''}</div><em>Check my plan →</em></a>
      <a class="card tool" href="./?view=model"><span class="tag">Model</span><h3>What does the model hold, and why?</h3>
        <p>Pick a risk level and horizon. See the fund mix and its reasons, the range of outcomes, how the mix did in past crises and its track record since ${month(m.first_out_of_sample)}.</p><em>Explore the model →</em></a>
      <a class="card tool" href="./holdings.html"><span class="tag">Holdings</span><h3>How far is my account from the plan?</h3>
        <p>Enter what you hold and compare it with a saved plan. Nothing leaves your browser.</p><em>Check holdings →</em></a>
    </div></section>

  <section class="section"><h2>How well it works</h2><p class="sub">Each past decision uses only the data available at that time.</p>
    <div class="grid2">
      <div class="card"><h3>If you had followed it since ${month(m.first_out_of_sample)}</h3><p>Rebalanced every quarter, after 15 bp trading costs.</p>
        <div class="scroll-x"><table class="table"><thead><tr><th></th><th>Return / yr</th><th>Worst 12 months</th><th>Largest fall</th><th>Avg. stocks</th></tr></thead><tbody>${trackRows}</tbody></table></div>
        <p class="note">Lower risk levels give up return for smaller falls. Past results do not guarantee future ones.</p></div>
      <div class="card"><h3>Know its limits</h3>
        <p>Each year we asked for a range covering 90% of next year's outcomes, then checked. The result was worse than the range in <strong>${misses} of ${o.calibration.length}</strong> years,
        not the 1 in 20 you would expect. Crashes are worse than the simulations suggest, so read the downside numbers as optimistic.</p>
        <div class="years">${o.calibration.map(c => `<span class="${c.miss ? 'miss' : ''}" title="${c.year}">’${String(c.year).slice(2)}</span>`).join('')}</div>
        <div class="legend"><span><i style="background:#eef8f2;border:1px solid var(--green)"></i>Within or above the range</span><span><i style="background:var(--red)"></i>Worse than the range</span></div></div>
    </div></section>`;
}

// ---------------------------------------------------------------- Plan
const PLAN_FIELDS = ['initial', 'contribution', 'goal', 'years', 'max_drawdown', 'inflation', 'confidence', 'risk_limit', 'cost'];
function wayText(a) {
  return a.kind === 'contribution' ? `save ${usd(a.monthly)} a month (${whole(a.success)})`
    : a.kind === 'timeline' ? `wait ${a.years} years (${whole(a.success)})`
    : `save ${usd(a.monthly)} a month for ${a.years} years (${whole(a.success)})`;
}
function option(v, label, selected) { return `<option value="${v}"${String(v) === String(selected) ? ' selected' : ''}>${label}</option>`; }

function renderPlanShell(site) {
  const p = site.plan_default.inputs;
  const yearOpts = Array.from({length: 30}, (_, i) => option(i + 1, i + 1, p.years)).join('');
  const fallOpts = [10, 15, 20, 25, 30, 35, 40, 50].map(v => option(v, v + '%', p.max_drawdown)).join('');
  return `
  <section class="hero"><span class="pill">Plan</span><h1>Can I reach my goal?</h1>
    <p>Fill in the sentence. RiskPath looks for the TSP fund mix with the best chance of reaching your goal without breaking your loss limit, and tells you what to change if it cannot.</p></section>
  <form class="card" id="planForm" novalidate>
    <div class="sentence">I have <span class="money">$<input id="initial" type="number" min="1" step="1000" value="${p.initial}" aria-label="Starting amount"></span> today
      and can save <span class="money">$<input id="contribution" type="number" min="0" step="50" value="${p.contribution}" aria-label="Monthly saving"></span> a month.
      I want <span class="money">$<input id="goal" type="number" min="1" step="1000" value="${p.goal}" aria-label="Goal in today's dollars"></span> in today's dollars
      in <select id="years" aria-label="Years">${yearOpts}</select> years, and I can live with a fall of at most <select id="max_drawdown" aria-label="Largest acceptable fall">${fallOpts}</select>.</div>
    <details class="advanced"><summary>Advanced settings</summary><div class="adv-grid">
      <label>Inflation per year (%)<input id="inflation" type="number" min="0" max="20" step=".1" value="${p.inflation}"></label>
      <label>How sure do you want to be?<select id="confidence">${[50, 60, 70, 80, 90, 95].map(v => option(v, v + '%', p.confidence)).join('')}</select></label>
      <label>Accept this chance of a bigger fall<select id="risk_limit">${[5, 10, 20, 30].map(v => option(v, v + '%', p.risk_limit)).join('')}</select></label>
      <label>Trading cost (basis points)<input id="cost" type="number" min="0" max="50" step="1" value="${p.cost}"></label>
    </div></details>
    <div class="actions"><button class="btn primary" type="submit" id="runPlan">Check my plan</button><span class="status" id="planStatus" role="status">Showing the example plan. Change anything and press the button.</span></div>
  </form>
  <div id="planResult"></div>`;
}

function renderPlanResult(res) {
  const c = res.current, p = res.inputs;
  const state = c.verified ? ['good', 'Your plan works.', `You have a ${whole(c.success)} chance of reaching your goal and stay within your loss limit.`]
    : c.risk_ok ? ['warn', 'Your plan needs a change.', `With this plan the chance of reaching your goal is ${whole(c.success)}; you asked for ${p.confidence}%. Here are ways to get there.`]
    : ['bad', 'Too risky for your loss limit.', 'No mix reaches the goal while keeping the chance of a bigger fall under your limit. Try a longer horizon or a smaller goal.'];
  const meter = (value, mark, color) => `<div class="meter"><i style="width:${Math.min(100, 100 * value)}%;background:${color}"></i><b style="left:${100 * mark}%"></b></div>`;
  const titles = {contribution: 'Save more', timeline: 'Give it more time', combined: 'A bit of both'};
  const ways = res.alternatives.length ? `<div class="card"><h2>${c.verified ? 'Other plans that also work' : 'Ways to get there'}</h2><p class="sub">Each option keeps your loss limit and reaches your ${p.confidence}% target.</p><div class="ways">` +
    res.alternatives.map((a, i) => `<div class="way"><span class="tag">${titles[a.kind] || 'Option ' + (i + 1)}</span>
      <strong>${usd(a.monthly)}<small style="font-size:14px;color:var(--muted)"> / month · ${a.years} years</small></strong>
      <p>Reach goal ${whole(a.success)} · Bigger fall ${chance(a.risk)}</p>
      <button class="btn secondary" type="button" data-use="${a.monthly}|${a.years}">Use this plan</button></div>`).join('') + '</div></div>' : '';
  const what = res.grid ? whatIfHeatmap(res) : '';
  const scen = res.scenarios ? planScenarios(res) : '';
  const buy = howToBuy(res);
  const w = res.weights;
  const rows = FUNDS.map(f => `<tr><td><span class="swatch" style="background:${f.color}"></span>${f.name} <span class="desc">· ${esc(f.desc)}</span></td><td>${whole(w[f.key])}</td></tr>`).join('');
  const r = res.range;
  return `
  <div class="card verdict"><span class="pill">Result</span><h2 class="${state[0]}">${state[1]}</h2><p class="sub" style="margin:0">${state[2]}</p>
    <div class="pair">
      <div><span class="note" style="margin:0">Chance of reaching your goal</span><div class="big ${c.success * 100 >= p.confidence ? 'good' : 'warn'}">${whole(c.success)}</div>
        ${meter(c.success, p.confidence / 100, 'var(--blue)')}<small>Your target: ${p.confidence}%</small></div>
      <div><span class="note" style="margin:0">Chance of falling more than ${p.max_drawdown}% along the way</span><div class="big ${c.risk_ok ? '' : 'bad'}">${chance(c.risk)}</div>
        ${meter(c.risk, p.risk_limit / 100, '#86868b')}<small>Your limit: ${p.risk_limit}%</small></div>
    </div>
    <p class="note">Goal in future dollars: ${usd(res.target_nominal)} (${p.inflation}% inflation) · middle outcome ${usd(c.median)} · ${res.paths.toLocaleString('en-US')} simulations.</p></div>
  ${ways}
  ${what}
  <div class="grid2">
    <div class="card"><h2>Your fund mix</h2><p class="sub">${whole(stockShare(w))} in stocks. Chosen to give the best chance of reaching the goal within your loss limit.</p>
      ${mixBar(w)}<table class="table" style="margin-top:10px"><tbody>${rows}</tbody></table>
      <div class="actions" style="position:static;margin-top:10px"><button class="btn link" type="button" id="saveTarget">Save as my target for Holdings</button><span class="status" id="saveStatus"></span></div></div>
    <div class="card"><h2>Range of outcomes</h2><p class="sub">What your account could be worth each year, in future dollars.</p>
      ${fanChart({years: r.year, p5: r.p5, p50: r.p50, p95: r.p95, goal: res.target_nominal, paid: r.paid_in, label: 'Range of account values by year'})}
      <p class="note">Real crashes have landed below this range more often than the model expects (see Overview), so treat the low end as optimistic.</p></div>
  </div>
  ${scen}
  ${buy}
  <details class="card method"><summary>Assumptions</summary>
    <ul><li>Data: monthly returns of the five TSP funds, ${month(res.data.first)} to ${month(res.data.last)} (${res.data.months} months). Published TSP returns since Dec 2019, public index proxies before.</li>
    <li>Simulations resample six-month stretches of that history, weighted toward the last 3 to 20 years. Money is added monthly and the mix is rebalanced to target every month, with ${p.cost} bp trading costs.</li>
    <li>The goal is grown by ${p.inflation}% a year. The chance of a bigger fall is checked on a separate set of simulations, with a statistical margin.</li>
    <li>Research and education, not investment advice.</li></ul></details>`;
}

function whatIfHeatmap(res) {
  const g = res.grid, p = res.inputs, target = p.confidence / 100;
  const head = '<tr><th>Monthly saving</th>' + g.years.map(y => `<th>${y} yrs</th>`).join('') + '</tr>';
  const body = g.monthly.map((m, i) => '<tr><th>' + usd(m) + '</th>' + g.years.map((y, j) => {
    const v = g.success[i][j], ok = g.risk_ok[i][j], here = m === p.contribution && y === p.years;
    const text = (ok ? whole(v) : 'risk') + (here ? ' ●' : '');
    return cell(ok ? (v - target) : null, text, .5, false, `data-try="${m}|${y}" title="${usd(m)} a month for ${y} years" ${here ? 'data-here' : ''}`);
  }).join('') + '</tr>').join('');
  return `<div class="card"><h2>What if you save more or wait longer?</h2>
    <p class="sub">Chance of reaching your goal for each combination, with the same loss limit. Green means at or above your ${p.confidence}% target. ● is your current plan. Tap a cell to try it.</p>
    <div class="scroll-x"><table class="heat">${head}${body}</table></div></div>`;
}
function planScenarios(res) {
  const p = res.inputs, base = res.scenarios[0];
  const rows = res.scenarios.map((s, i) => `<tr><th>${esc(s.label)}</th>
    ${cell(s.success - p.confidence / 100, whole(s.success), .5)}
    ${cell(-(s.fall_breach - p.risk_limit / 100), chance(s.fall_breach), .4)}
    ${cell(s.median / base.median - 1, usd(s.median), .3)}
    ${cell(s.p5 / base.p5 - 1, usd(s.p5), .3)}</tr>`).join('');
  return `<div class="card"><h2>Same plan, different starts</h2>
    <p class="sub">What if the first years look like past recessions, high inflation, rising rates or a stock bear market? Those years are drawn only from real months of that kind since 1990, then history continues as usual.</p>
    <div class="scroll-x"><table class="heat"><tr><th>Scenario</th><th>Reach goal</th><th>Fall more than ${p.max_drawdown}%</th><th>Middle outcome</th><th>Bad case (1 in 20)</th></tr>${rows}</table></div>
    <p class="note">Colors compare with your targets and with the first row. Phases come from NBER recession dates, consumer prices and the Fed funds rate (FRED).</p></div>`;
}
function howToBuy(res) {
  const p = res.inputs, w = res.weights;
  const held = FUNDS.filter(f => w[f.key] > .004);
  const rows = held.map(f => `<tr><td><span class="swatch" style="background:${f.color}"></span>${f.name}</td><td>${whole(w[f.key])}</td>
    <td>${usd(p.initial * w[f.key])}</td><td>${usd(p.contribution * w[f.key])}</td><td class="left">${esc(FUND_INFO[f.key].outside)}</td></tr>`).join('');
  return `<div class="card"><h2>How to put this plan in place</h2>
    <p class="sub"><strong>In your TSP account:</strong> use an interfund transfer to move your current balance into these percentages, and change your contribution allocation so new money follows them. Rebalance back to the targets when they drift.</p>
    <div class="scroll-x"><table class="table"><thead><tr><th>Fund</th><th>Target</th><th>Today</th><th>Each month</th><th class="left">Outside the TSP (IRA or brokerage)</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="note">Outside funds track the same or similar indexes; they are examples, not recommendations, and their fees and holdings differ from the TSP. See the Model page for what each fund holds.</p></div>`;
}

let worker = null, planBusy = false;
function planInputs() {
  const v = id => Number($('#' + id).value);
  const p = Object.fromEntries(PLAN_FIELDS.map(k => [k, v(k)]));
  if (!(p.initial > 0) || !(p.contribution >= 0) || !(p.goal > 0)) throw Error('Please enter a starting amount and a goal above zero.');
  if (!(p.inflation >= 0 && p.inflation <= 20) || !(p.cost >= 0 && p.cost <= 50)) throw Error('Inflation must be 0 to 20% and cost 0 to 50 bp.');
  return p;
}
function runPlan(site) {
  if (planBusy) return;
  let inputs;
  try { inputs = planInputs(); } catch (e) { setStatus(e.message, true); return; }
  planBusy = true; $('#runPlan').disabled = true;
  setStatus(worker ? 'Calculating…' : 'Loading the Python engine (first time takes 20 to 40 seconds)…');
  if (!worker) {
    worker = new Worker('./worker.js');
    worker.onmessage = e => {
      const d = e.data;
      if (d.status === 'loading') { setStatus(d.message); return; }
      planBusy = false; $('#runPlan').disabled = false;
      if (d.status === 'error') { setStatus('Something went wrong: ' + d.message, true); return; }
      lastPlan = d.result; $('#planResult').innerHTML = renderPlanResult(d.result); wirePlanResult(site);
      setStatus('Updated · ' + new Date().toLocaleTimeString());
    };
  }
  worker.postMessage({inputs});
}
let lastPlan = null;
function setStatus(text, error = false) { const s = $('#planStatus'); s.textContent = text; s.className = 'status' + (error ? ' error' : ''); }
function wirePlanResult(site) {
  document.querySelectorAll('[data-try]').forEach(c => c.onclick = () => {
    const [monthly, years] = c.dataset.try.split('|');
    $('#contribution').value = monthly; $('#years').value = years;
    window.scrollTo({top: $('#planForm').offsetTop - 80, behavior: 'smooth'});
    runPlan(site);
  });
  document.querySelectorAll('[data-use]').forEach(b => b.onclick = () => {
    const [monthly, years] = b.dataset.use.split('|');
    $('#contribution').value = monthly; $('#years').value = years;
    window.scrollTo({top: $('#planForm').offsetTop - 80, behavior: 'smooth'});
    runPlan(site);
  });
  $('#saveTarget').onclick = () => {
    try {
      const target = {version: 1, source: 'public', assets: FUNDS.map(f => f.key), weights: FUNDS.map(f => lastPlan.weights[f.key]),
        dataAsOf: new Date(Date.UTC(+site.meta.last.slice(0, 4), +site.meta.last.slice(5, 7), 0)).toISOString().slice(0, 10), savedAt: new Date().toISOString(),
        goal: lastPlan.inputs.goal, years: lastPlan.inputs.years, monthly: lastPlan.inputs.contribution, verified: !!lastPlan.current.verified};
      const total = target.weights.reduce((a, b) => a + b, 0); target.weights = target.weights.map(x => x / total);
      localStorage.setItem('riskpath.target.v1', JSON.stringify(target));
      $('#saveStatus').textContent = 'Saved on this browser. Open Holdings to compare.';
    } catch (e) { $('#saveStatus').textContent = 'Could not save: ' + e.message; }
  };
}
function renderPlan(site, root) {
  root.innerHTML = renderPlanShell(site);
  lastPlan = site.plan_default;
  $('#planResult').innerHTML = renderPlanResult(lastPlan);
  wirePlanResult(site);
  $('#planForm').addEventListener('submit', e => { e.preventDefault(); runPlan(site); });
}

// ---------------------------------------------------------------- Model
function renderModel(site, root) {
  const model = site.model, m = site.meta;
  root.innerHTML = `
  <section class="hero"><span class="pill">Model</span><h1>What the model holds, and why.</h1>
    <p>Choose a risk level and how long you will invest. Everything below comes from ${Math.floor(m.months / 12)} years of monthly data and updates instantly.</p></section>
  <div class="card controls">
    <div><label for="level">Risk level</label><div class="level"><strong id="levelNum"></strong><span id="levelName"></span></div>
      <input id="level" type="range" min="0" max="100" step="10" value="50" aria-label="Risk level"></div>
    <div><label for="horizon">Investing for</label><select id="horizon">${HORIZONS.map(h => option(h, h + (h === 1 ? ' year' : ' years'), 10)).join('')}</select>
      <div class="capnote" id="capNote"></div></div>
  </div>
  <div id="dash"></div>`;
  const update = () => {
    const chosen = Number($('#level').value), horizon = Number($('#horizon').value);
    const cap = model.horizon_caps[String(horizon)], level = Math.min(chosen, cap);
    $('#levelNum').textContent = chosen; $('#levelName').textContent = riskName(chosen);
    $('#capNote').textContent = chosen > cap ? `For ${horizon} year${horizon > 1 ? 's' : ''}, the model caps risk at ${cap}. Showing level ${cap}.` : '';
    $('#dash').innerHTML = modelDashboard(site, level, horizon);
    document.querySelectorAll('[data-metric]').forEach(b => b.onclick = () => { phaseMetric = b.dataset.metric; update(); });
  };
  $('#level').oninput = update; $('#horizon').onchange = update;
  update();
}

function modelDashboard(site, level, horizon) {
  const model = site.model, L = model.levels[String(level)], f = model.forecasts[`${level}|${horizon}`], m = site.meta;
  const w = L.weights, stocks = stockShare(w), stockRisk = STOCKS.reduce((s, k) => s + L.risk_share[k], 0);
  const held = FUNDS.filter(x => w[x.key] > .004 || x.key === 'TSP_F');
  const fundRows = held.map(x => `<tr><td><span class="swatch" style="background:${x.color}"></span>${x.name} <span class="desc">· ${esc(x.desc)}</span></td>
    <td>${whole(w[x.key])}</td><td>${pct(model.fund_expected_return[x.key])}</td><td>${pct(model.fund_volatility[x.key])}</td><td>${whole(Math.max(0, L.risk_share[x.key]))}</td></tr>`).join('');
  const crisisRows = L.crises.map(c => `<tr><td>${esc(c.name)}</td><td class="bad">${pct(c.fall)}</td><td>${esc(c.low)}</td><td>${c.recovery_months === null ? 'Not yet' : c.recovery_months === 0 ? 'Immediately' : c.recovery_months + ' months'}</td></tr>`).join('');
  const t = L.track.stats, b = model.benchmark.stats;
  const statRow = (name, s) => `<tr><td>${esc(name)}</td><td>${pct(s.cagr)}</td><td>${pct(s.vol)}</td><td>${pct(s.worst_12m)}</td><td>${pct(s.max_drawdown)}</td><td>${s.sharpe.toFixed(2)}</td></tr>`;
  const stab = L.stability ? FUNDS.map(x => {
    const lo = L.stability.low[x.key], hi = L.stability.high[x.key];
    return `<div class="range-row"><span><span class="swatch" style="background:${x.color}"></span>${x.name}</span>
      <div class="range-track"><i style="left:${100 * lo}%;width:${Math.max(1, 100 * (hi - lo))}%;background:${x.color}"></i><b style="left:calc(${100 * w[x.key]}% - 1px)"></b></div>
      <span style="color:var(--muted);text-align:right">${whole(w[x.key])} · usually ${whole(lo)}–${whole(hi)}</span></div>`;
  }).join('') : '<p class="note">Not enough converged resamples to show a range.</p>';
  const end = f.p50.length - 1;
  return `
  <div class="kpis">
    <div class="kpi"><span>Expected return per year</span><strong class="blue">${pct(L.expected_return)}</strong><small>Black-Litterman estimate</small></div>
    <div class="kpi"><span>Typical swing per year</span><strong>${pct(L.volatility)}</strong><small>Volatility (one standard deviation)</small></div>
    <div class="kpi"><span>Worst 12 months, 1990–2026</span><strong class="bad">${pct(L.worst_12m)}</strong><small>This exact mix, held through history</small></div>
    <div class="kpi"><span>In stocks</span><strong>${whole(stocks)}</strong><small>C, S and I funds</small></div>
  </div>
  <div class="card"><h2>The mix and why</h2><p class="sub">Stocks are ${whole(stocks)} of the money but carry ${stockRisk > .985 ? 'almost all' : whole(stockRisk)} of the risk. The G Fund pays a Treasury yield with no price risk,
    which is why the F Fund (similar yield, more risk) usually gets little or nothing.</p>
    ${mixBar(w)}
    <div class="scroll-x"><table class="table" style="margin-top:12px"><thead><tr><th>Fund</th><th>Weight</th><th>Expected return / yr</th><th>Volatility / yr</th><th>Share of risk</th></tr></thead><tbody>${fundRows}</tbody></table></div></div>
  <div class="grid2">
    <div class="card"><h2>Range of outcomes for $10,000</h2><p class="sub">Over ${horizon} year${horizon > 1 ? 's' : ''}, after costs, no extra savings.</p>
      ${fanChart({years: f.p50.map((_, i) => i), p5: f.p5, p50: f.p50, p95: f.p95, label: 'Range of values for $10,000'})}
      <p class="note">Middle outcome ${usd(f.p50[end])}; 9 in 10 simulations between ${usd(f.p5[end])} and ${usd(f.p95[end])}. Chance of ending below $10,000: ${chance(f.loss)}.
      Real crashes have landed below this range more often than the model expects, so treat the low end as optimistic.</p></div>
    <div class="card"><h2>In past crises</h2><p class="sub">This mix held through each period, rebalanced every quarter.</p>
      <div class="scroll-x"><table class="table"><thead><tr><th>Period</th><th>Largest fall</th><th>Low point</th><th>Back to the old high</th></tr></thead><tbody>${crisisRows}</tbody></table></div>
      <p class="note">Real monthly returns, not hypothetical shocks. Falls inside a month are not visible in monthly data.</p></div>
  </div>
  <div class="card"><h2>Track record since ${month(model.track_dates[0])}</h2><p class="sub">Each quarter the mix is re-chosen using only data available at that time, after 15 bp trading costs. Growth of $1.</p>
    ${growthChart(model.track_dates, [{name: `Risk level ${level}`, values: L.track.nav, color: '#0071e3', width: 2.6}, {name: model.benchmark.name, values: model.benchmark.nav, color: '#a1a1a6'}], 'Growth of one dollar')}
    <div class="scroll-x"><table class="table" style="margin-top:8px"><thead><tr><th></th><th>Return / yr</th><th>Volatility</th><th>Worst 12 months</th><th>Largest fall</th><th>Sharpe</th></tr></thead>
    <tbody>${statRow('Risk level ' + level, t)}${statRow(model.benchmark.name, b)}</tbody></table></div></div>
  ${model.fund_phases ? phaseHeatmap(site, level) : ''}
  ${model.scenarios ? modelScenarios(site, level, horizon) : ''}
  <div class="card"><h2>How stable is this mix?</h2><p class="sub">If history had played out a little differently (shuffling six-month stretches), each weight would usually land in the shaded range. The dark mark is today's weight.</p>
    ${stab}</div>
  ${fundContents(w)}
  <details class="card method"><summary>Method details</summary>
    <ul><li><strong>Expected returns:</strong> Black-Litterman. Prior = returns implied by a reference mix (${FUNDS.map(x => x.name.split(' ')[0] + ' ' + whole(model.method.reference[x.key])).join(', ')}) with risk aversion ${model.method.risk_aversion_delta}.
      Views = each fund's historical return over the G Fund, weighted by how precisely the data estimate it (tau ${model.method.tau}).</li>
    <li><strong>Risk:</strong> covariance blended from the last ${model.method.windows.join(', ')} months (weights ${model.method.window_weights.map(x => whole(x)).join(', ')}), with Ledoit-Wolf shrinkage of correlations.</li>
    <li><strong>Mix:</strong> maximize expected return minus a risk penalty set by the risk level. Long only, fund caps (G 100%, F 85%, C 55%, S 35%, I 45%) and at most 80% in stocks. Short horizons cap the risk level.</li>
    <li><strong>Simulations:</strong> ${model.method.forecast_paths.toLocaleString('en-US')} paths from ${model.method.block_months}-month blocks of history, ${model.method.cost_bps} bp costs.</li>
    <li><strong>Data:</strong> ${m.months} months, ${month(m.first)} to ${month(m.last)}. Code and full study on <a href="${REPO}" target="_blank" rel="noopener">GitHub</a>.</li></ul></details>`;
}

let phaseMetric = 'return';
function phaseHeatmap(site, level) {
  const m = site.model, labels = m.phase_labels, keys = Object.keys(labels);
  const metrics = {return: ['Return per year', .25, false, x => signedPct(x)], worst_month: ['Worst month', .15, false, x => pct(x)],
    vol: ['Volatility per year', .25, true, x => pct(x)], up_share: ['Months up', .5, false, x => whole(x)]};
  const [title, scale, invert, fmt] = metrics[phaseMetric];
  const value = s => s ? (phaseMetric === 'up_share' ? s.up_share - .5 : s[phaseMetric]) : null;
  const rowsData = [['This mix', m.levels[String(level)].phases], ...FUNDS.map(f => [f.name, m.fund_phases[f.key]])];
  const head = '<tr><th></th>' + keys.map(k => `<th>${esc(labels[k])}<small>${m.phase_months[k]} mo</small></th>`).join('') + '</tr>';
  const body = rowsData.map(([name, row], i) => `<tr${i === 0 ? ' class="mixrow"' : ''}><th>${esc(name)}</th>` + keys.map(k => {
    const s = row[k]; return s ? cell(value(s), fmt(s[phaseMetric]), scale, invert, `title="${esc(labels[k])}: ${s.months} months, return ${signedPct(s.return)}/yr, volatility ${pct(s.vol)}, worst month ${pct(s.worst_month)}"`) : '<td class="hcell">—</td>';
  }).join('') + '</tr>').join('');
  const buttons = Object.entries(metrics).map(([k, v]) => `<button type="button" class="seg${k === phaseMetric ? ' on' : ''}" data-metric="${k}">${v[0]}</button>`).join('');
  return `<div class="card" id="phaseCard"><h2>Across economic phases</h2>
    <p class="sub">How this mix and each fund did in the months of each phase since ${month(site.meta.first)}. Phases overlap, and a phase with few months tells you less.</p>
    <div class="segs">${buttons}</div>
    <div class="scroll-x"><table class="heat">${head}${body}</table></div>
    <p class="note">Recession = NBER-dated recession months. High inflation = consumer prices up 4% or more over 12 months. Rising / falling rates = Fed funds rate up / down at least 1 point over 12 months. Bear market = US stocks 20% or more below their previous high. Source: FRED.</p></div>`;
}
function modelScenarios(site, level, horizon) {
  const rows = site.model.scenarios[`${level}|${horizon}`];
  const base = rows[0];
  const body = rows.map(s => `<tr><th>${esc(s.label)}</th>${cell(s.median / base.median - 1, usd(s.median), .3)}${cell(s.p5 / base.p5 - 1, usd(s.p5), .3)}
    ${cell(-(s.loss - base.loss), chance(s.loss), .2)}${cell(-(s.median_max_fall - base.median_max_fall), pct(-s.median_max_fall, 0), .15)}</tr>`).join('');
  return `<div class="card"><h2>Scenarios for $10,000 over ${horizon} year${horizon > 1 ? 's' : ''}</h2>
    <p class="sub">The first years are drawn only from real months of that kind since 1990, then history continues as usual. Colors compare with the first row.</p>
    <div class="scroll-x"><table class="heat"><tr><th>Scenario</th><th>Middle outcome</th><th>Bad case (1 in 20)</th><th>Chance of losing money</th><th>Typical largest fall</th></tr>${body}</table></div></div>`;
}
function fundContents(w) {
  const rows = FUNDS.map(f => { const i = FUND_INFO[f.key]; return `<div class="fund-row">
    <div><span class="swatch" style="background:${f.color}"></span><strong>${f.name}</strong> <span class="desc">· ${whole(w[f.key])} of this mix</span><div class="note" style="margin:4px 0 0">${esc(i.index)}</div></div>
    <div><p>${esc(i.holds)}</p>${i.proxy ? `<p class="note" style="margin:0">${esc(i.proxy)}</p>` : ''}</div>
    <div><span class="tag">Outside the TSP</span><p>${esc(i.outside)}</p></div></div>`; }).join('');
  return `<div class="card"><h2>What is inside each fund</h2><p class="sub">The TSP funds are index funds (except G). Here is what each one holds and the closest public funds.</p>${rows}
    <p class="note">Sources: ${SOURCES.map(([t, u]) => `<a href="${u}" target="_blank" rel="noopener">${esc(t)}</a>`).join(' · ')}. Example tickers are for comparison, not recommendations.</p></div>`;
}

// ---------------------------------------------------------------- Router
function currentView() {
  const v = new URLSearchParams(location.search).get('view');
  return v === 'plan' || v === 'portfolio' ? 'plan' : v === 'model' || v === 'research' ? 'model' : 'overview';
}
async function main() {
  const view = currentView(), root = $('#app');
  document.querySelectorAll('[data-view]').forEach(a => a.setAttribute('aria-current', a.dataset.view === view ? 'page' : 'false'));
  document.title = 'RiskPath · ' + {overview: 'Overview', plan: 'Plan', model: 'Model'}[view];
  let site;
  try { site = await (await fetch('./data/site.json', {cache: 'no-cache'})).json(); }
  catch (e) { root.innerHTML = '<p class="loading">Could not load data. Please refresh.</p>'; return; }
  if (view === 'overview') root.innerHTML = renderOverview(site);
  else if (view === 'plan') renderPlan(site, root);
  else renderModel(site, root);
  $('#foot').innerHTML = `Data: ${site.meta.months} monthly returns of the five TSP funds, ${month(site.meta.first)} – ${month(site.meta.last)}. Published TSP returns since ${month(site.meta.published_first)};
    earlier months from public index data (Ken French Data Library, FRED). Research and education, not investment advice.<br>
    <a href="${REPO}/blob/main/riskpath_quant/long_history_outputs/long_history_research.md" target="_blank" rel="noopener">Full study ↗</a><a href="${REPO}#readme" target="_blank" rel="noopener">Methodology ↗</a><a href="${REPO}" target="_blank" rel="noopener">Source code ↗</a>`;
}
main();
