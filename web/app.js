// RiskPath front end: Overview, Plan and Model for a portfolio of 28 real ETFs.
// Everything comes from two precomputed files built by riskpath_quant/etf_site.py:
//   data/site.json  weights per risk level, track record, phases, ETF facts
//   data/paths.bin  500 simulated futures per risk level (growth of $1 today and of $1 a month)
// Plan results for any input are computed here in JavaScript, instantly. No raw prices ship.
'use strict';

const REPO = 'https://github.com/Caydenwan/RiskPath-Institutional';
const SLEEVE_COLORS = {cash: '#8e8e93', equity: '#257de0', rates: '#00b894', credit: '#f47230', real: '#f2a600',
  diversifiers: '#6a4ce2', listed_private: '#ee7fac'};
const BENCH_COLOR = '#9a9aa0';
const MODEL_COLOR = '#257de0';
const LEVEL_NAMES = {0: 'Most cautious', 10: 'Very cautious', 20: 'Very cautious', 30: 'Cautious', 40: 'Cautious',
  50: 'Balanced', 60: 'Growth', 70: 'Growth', 80: 'Aggressive', 90: 'Aggressive', 100: 'Most aggressive'};
const FALL_LIMIT_CHANCE = 0.10;     // a plan is "within your limit" if a bigger fall has at most a 10% chance

// ---------------------------------------------------------------- formatting
const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const pct = (x, d = 1) => x === null || x === undefined ? '–' : (100 * x).toFixed(d) + '%';
const signed = (x, d = 1) => (x > 0 ? '+' : '') + pct(x, d);
const chance = x => x < .01 ? '<1%' : x > .99 ? '>99%' : Math.round(100 * x) + '%';
const usd = x => (Math.round(x) < 0 ? '−' : '') + '$' + Math.abs(Math.round(x)).toLocaleString('en-US');
const short$ = x => Math.abs(x) >= 1e6 ? '$' + (x / 1e6).toFixed(x >= 1e7 ? 0 : 1) + 'M' : Math.abs(x) >= 1e3 ? '$' + Math.round(x / 1e3) + 'k' : usd(x);
const num = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
function shade(hex, i, n) {           // lighter steps of a sleeve color for its tickers
  const t = n <= 1 ? 0 : (i / (n - 1)) * 0.5;
  const c = [1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16));
  return '#' + c.map(v => Math.round(v + (255 - v) * t).toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- data
let SITE = null, PATHS = null, pathsPromise = null;
const state = {level: 50, amount: 100000, horizon: 10, bench: 'global', log: false};

async function loadSite() {
  const res = await fetch('./data/site.json', {cache: 'no-cache'});
  if (!res.ok) throw Error('Could not load data/site.json');
  SITE = await res.json();
  SITE.colors = {};
  for (const g of Object.keys(SITE.sleeves)) {
    const names = SITE.order.filter(t => SITE.tickers[t].sleeve === g);
    names.forEach((t, i) => SITE.colors[t] = shade(SLEEVE_COLORS[g], i, names.length));
  }
}
function loadPaths() {
  if (!pathsPromise) pathsPromise = fetch('./data/paths.bin').then(r => {
    if (!r.ok) throw Error('Could not load simulated paths');
    return r.arrayBuffer();
  }).then(buf => {
    const m = SITE.paths, L = m.levels.length, Y = m.years, P = m.paths;
    let off = 0;
    const f32 = n => { const a = new Float32Array(buf, off, n); off += 4 * n; return a; };
    const u8 = n => { const a = new Uint8Array(buf, off, n); off += n; return a; };
    const out = {L, Y, P, A: f32(L * Y * P), B: f32(L * Y * P), F: u8(L * Y * P), S: {}};
    for (const k of m.scenario_order) {
      const ky = SITE.scenarios[k].months / 12;
      out.S[k] = {ky, A: f32(L * ky * P), B: f32(L * ky * P), F: u8(L * P)};
    }
    if (off !== buf.byteLength) throw Error('Simulated paths file does not match site.json');
    PATHS = out;
    return out;
  });
  return pathsPromise;
}
const levelIndex = level => SITE.paths.levels.indexOf(level);

// Wealth on every simulated path after T years:  initial x A + monthly x B.
// A scenario replaces the first k years with months drawn from one economic phase.
function simulate(level, T, initial, monthly, scenario = null) {
  const {Y, P, A, B, F} = PATHS, l = levelIndex(level), unit = SITE.paths.fall_unit;
  const w = new Float64Array(P), fall = new Float64Array(P);
  const s = scenario ? PATHS.S[scenario] : null;
  for (let p = 0; p < P; p++) {
    if (!s) {
      const i = (l * Y + T - 1) * P + p;
      w[p] = initial * A[i] + monthly * B[i]; fall[p] = F[i] * unit;
    } else if (T <= s.ky) {
      const j = (l * s.ky + T - 1) * P + p;
      w[p] = initial * s.A[j] + monthly * s.B[j]; fall[p] = s.F[l * P + p] * unit;
    } else {
      const j = (l * s.ky + s.ky - 1) * P + p, i = (l * Y + T - s.ky - 1) * P + p;
      const start = initial * s.A[j] + monthly * s.B[j];
      w[p] = start * A[i] + monthly * B[i]; fall[p] = Math.max(s.F[l * P + p], F[i]) * unit;
    }
  }
  return {w, fall};
}
function quantile(arr, q) {
  const s = Float64Array.from(arr).sort(), x = q * (s.length - 1), i = Math.floor(x);
  return i + 1 < s.length ? s[i] + (s[i + 1] - s[i]) * (x - i) : s[i];
}
const share = (arr, f) => { let n = 0; for (const v of arr) if (f(v)) n++; return n / arr.length; };
function fan(level, years, initial, monthly) {
  const out = {year: [0], p5: [initial], p50: [initial], p95: [initial], paid: [initial]};
  for (let t = 1; t <= years; t++) {
    const {w} = simulate(level, t, initial, monthly);
    out.year.push(t); out.p5.push(quantile(w, .05)); out.p50.push(quantile(w, .5)); out.p95.push(quantile(w, .95));
    out.paid.push(initial + monthly * 12 * t);
  }
  return out;
}

// ---------------------------------------------------------------- charts
const charts = new Map();
function draw(id, option, height) {
  const el = document.getElementById(id);
  if (!el || !window.echarts) return null;
  if (height) el.style.height = height + 'px';
  let c = charts.get(id);
  if (!c || c.getDom() !== el) { if (c) c.dispose(); c = echarts.init(el, null, {renderer: 'canvas'}); charts.set(id, c); }
  c.setOption({textStyle: {fontFamily: '-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif'}, animationDuration: 300,
    ...option}, true);
  return c;
}
window.addEventListener('resize', () => charts.forEach(c => c.resize()));
const AXIS = {axisLine: {lineStyle: {color: '#d2d2d7'}}, axisLabel: {color: '#6e6e73'}, splitLine: {lineStyle: {color: '#f0f0f3'}}};
const TIP = {backgroundColor: '#fff', borderColor: '#e6e6eb', textStyle: {color: '#1d1d1f', fontSize: 12}, extraCssText: 'box-shadow:0 4px 18px #0000001a;border-radius:10px;'};
const narrow = () => window.innerWidth < 640;

function fanOption(f, opts = {}) {
  const lines = [
    {name: 'Bad case (5%)', data: f.p5, color: '#b9c7da'}, {name: 'Typical', data: f.p50, color: MODEL_COLOR},
    {name: 'Good case (95%)', data: f.p95, color: '#b9c7da'}];
  const series = [
    {name: 'base', type: 'line', data: f.p5, stack: 'band', symbol: 'none', lineStyle: {opacity: 0}, tooltip: {show: false}, silent: true},
    {name: 'Range', type: 'line', data: f.p95.map((v, i) => v - f.p5[i]), stack: 'band', symbol: 'none', lineStyle: {opacity: 0},
      areaStyle: {color: '#257de022'}, tooltip: {show: false}, silent: true},
    ...lines.map(l => ({name: l.name, type: 'line', data: l.data, symbol: 'circle', symbolSize: 6, showSymbol: false,
      lineStyle: {width: l.name === 'Typical' ? 3 : 1.5, color: l.color, type: l.name === 'Typical' ? 'solid' : 'dashed'}, itemStyle: {color: l.color}})),
  ];
  if (opts.paid) series.push({name: 'Money you put in', type: 'line', data: f.paid, symbol: 'none', lineStyle: {width: 1.5, color: '#1d1d1f', type: 'dotted'}, itemStyle: {color: '#1d1d1f'}});
  if (opts.goal) series[2].markLine = {symbol: 'none', silent: true, lineStyle: {color: '#167a53', type: 'solid', width: 1.5},
    label: {formatter: 'Goal ' + short$(opts.goal), color: '#167a53', position: 'insideEndTop'}, data: [{yAxis: opts.goal}]};
  return {
    grid: {left: 8, right: 16, top: 36, bottom: 8, containLabel: true},
    legend: {top: 0, left: 0, data: ['Typical', 'Bad case (5%)', 'Good case (95%)', ...(opts.paid ? ['Money you put in'] : [])], textStyle: {color: '#6e6e73'}, icon: 'roundRect', itemHeight: 4},
    tooltip: {...TIP, trigger: 'axis', valueFormatter: v => usd(v), formatter: ps => {
      const i = ps[0].dataIndex;
      return `<b>After ${f.year[i]} year${f.year[i] === 1 ? '' : 's'}</b><br>Good case: ${usd(f.p95[i])}<br>Typical: <b>${usd(f.p50[i])}</b><br>Bad case: ${usd(f.p5[i])}` +
        (opts.paid ? `<br>Put in: ${usd(f.paid[i])}` : '');
    }},
    xAxis: {type: 'category', data: f.year.map(y => y === 0 ? 'Now' : y + 'y'), boundaryGap: false, ...AXIS},
    yAxis: {type: 'value', ...AXIS, axisLabel: {color: '#6e6e73', formatter: short$}},
    series,
  };
}

// ---------------------------------------------------------------- shell
function setNav(view) {
  document.querySelectorAll('.tabs a[data-view]').forEach(a => a.toggleAttribute('aria-current', a.dataset.view === view));
  document.querySelectorAll('.tabs a[data-view]').forEach(a => { if (a.dataset.view === view) a.setAttribute('aria-current', 'page'); });
}
function footer() {
  const m = SITE.meta;
  $('#foot').innerHTML = `Monthly data ${m.first} to ${m.last}. ETF prices are real from each fund's launch; earlier months are estimated
    from public factors (Ken French Data Library, FRED). For education and research, not investment advice.
    <a href="${REPO}" target="_blank" rel="noopener">Source code and method</a>.`;
}
function route() {
  const v = new URLSearchParams(location.search).get('view') || 'overview';
  const view = {portfolio: 'plan', research: 'model'}[v] || v;
  for (const c of charts.values()) c.dispose();
  charts.clear();
  setNav(view);
  if (view === 'plan') renderPlan();
  else if (view === 'model') renderModel();
  else renderOverview();
  window.scrollTo(0, 0);
}
document.addEventListener('click', e => {
  const a = e.target.closest('a[data-view], a[data-nav]');
  if (!a || e.metaKey || e.ctrlKey) return;
  e.preventDefault();
  history.pushState(null, '', a.getAttribute('href'));
  route();
});
window.addEventListener('popstate', route);

// ---------------------------------------------------------------- shared pieces
const SLEEVE_ORDER = () => Object.keys(SITE.sleeves);
const bench = () => state.bench === 'global' && SITE.benchmark_global?.nav ? SITE.benchmark_global : SITE.benchmark;
const benchShort = () => state.bench === 'global' && SITE.benchmark_global?.nav ? 'Global 60/40' : 'US 60/40';
function holdingsOf(level) {
  const L = SITE.levels[String(level)];
  return SITE.order.filter(t => L.weights[t] > 0).map(t => ({t, w: L.weights[t], risk: L.risk_share[t] ?? 0, ...SITE.tickers[t]}));
}
function sleeveSummary(level) {
  const hs = holdingsOf(level), b = SITE.sleeve_bounds?.[String(level)] || {};
  return SLEEVE_ORDER().map(g => {
    const rows = hs.filter(h => h.sleeve === g);
    return {g, label: SITE.sleeves[g].label, w: rows.reduce((s, h) => s + h.w, 0), risk: rows.reduce((s, h) => s + h.risk, 0),
      er: rows.reduce((s, h) => s + h.w * h.expected_return, 0), rows: rows.sort((a, c) => c.w - a.w), band: b[g] || [0, 1]};
  });
}
function fitQuality(r2, t) {
  if (t === 'BIL') return ['Strong', 'good'];
  return r2 >= .8 ? ['Strong', 'good'] : r2 >= .5 ? ['Moderate', 'warn'] : ['Weak', 'bad'];
}
// Probability vs a target: blue at or above, red below, softer as it gets closer.
const vsTarget = (s, conf) => divColor(s >= conf ? .25 + .6 * (s - conf) / Math.max(1 - conf, .05) : -.75 * Math.min(1, (conf - s) / conf));
// Diverging fill: red below, gray at zero, blue above. t in [-1, 1].
function divColor(t) {
  const a = Math.min(1, Math.abs(t)), g = [239, 239, 239], hi = t >= 0 ? [27, 100, 190] : [208, 57, 58];
  const c = g.map((v, i) => Math.round(v + (hi[i] - v) * a));
  return `background:rgb(${c.join(',')});color:${a > .55 ? '#fff' : '#1d1d1f'}`;
}
function dataBadge(h) {
  if (!h.backfilled_share) return `<span class="badge good">Real data</span>`;
  const [q, cls] = fitQuality(h.r2, h.t);
  return `<span class="badge ${cls}" title="Real prices since ${esc(h.real_start)}; earlier months estimated, R² ${h.r2.toFixed(2)}">Since ${esc(h.real_start.slice(0, 4))} · ${q} fit</span>`;
}
// Factsheet-style holdings table: grouped by asset class with subtotals.
function holdingsTable(level, amount, monthly = null) {
  const sl = sleeveSummary(level).filter(s => s.rows.length), buy = monthly !== null;
  const cols = buy ? 6 : 8;
  return `<div class="scroll-x"><table class="table fact">
    <thead><tr><th>Ticker</th><th class="left">Fund</th><th>Weight</th><th>${buy ? 'Buy now' : 'Amount'}</th>${buy ? '<th>Each month</th>' : '<th>Risk share</th><th>Exp. return</th><th>Volatility</th>'}<th class="left">Data</th></tr></thead>
    <tbody>${sl.map(s => `<tr class="group"><td colspan="2"><i class="swatch" style="background:${SLEEVE_COLORS[s.g]}"></i>${esc(s.label)}</td>
        <td>${pct(s.w)}</td><td>${usd(s.w * amount)}</td>${buy ? `<td>${usd(s.w * monthly)}</td>` : `<td>${pct(s.risk)}</td><td></td><td></td>`}<td></td></tr>` +
      s.rows.map(h => `<tr class="hrow" data-ticker="${h.t}" tabindex="0"><td><b>${h.t}</b></td>
        <td class="left"><div>${esc(h.name)}</div><div class="tiny">${esc(h.role)}</div></td>
        <td>${pct(h.w)}</td><td>${usd(h.w * amount)}</td>${buy ? `<td>${usd(h.w * monthly)}</td>` : `<td>${pct(h.risk)}</td><td>${pct(h.expected_return)}</td><td>${pct(h.volatility)}</td>`}
        <td class="left">${dataBadge(h)}</td></tr>
        <tr class="detail" data-for="${h.t}" hidden><td colspan="${cols}">${tickerDetail(h.t)}</td></tr>`).join('')).join('')}
      <tr class="total"><td colspan="2">Total</td><td>100%</td><td>${usd(amount)}</td>${buy ? `<td>${usd(monthly)}</td>` : '<td>100%</td><td></td><td></td>'}<td></td></tr>
    </tbody></table></div>
    <p class="note">Click a row for what the fund holds and how it behaved in each economic regime. Positions under 2% are dropped.</p>`;
}
function tickerDetail(t) {
  const x = SITE.tickers[t];
  const ph = Object.entries(SITE.phase_labels).filter(([k]) => k !== 'all' && x.phases[k])
    .map(([k, label]) => `<span class="chip">${esc(label)} <b class="${x.phases[k].return >= 0 ? 'pos' : 'neg'}">${signed(x.phases[k].return, 0)}</b></span>`).join('');
  return `<div class="tdetail"><div><p><b>Holds:</b> ${esc(x.holds)}</p><p><b>Role:</b> ${esc(x.role)}</p>
    <p class="tiny">Position limit ${pct(x.cap, 0)}.</p></div>
    <div><p><b>Data:</b> real monthly prices since ${esc(x.real_start)}${x.backfilled_share > 0 ? `; earlier months estimated from ${x.factors.map(esc).join(', ')} (R² ${x.r2.toFixed(2)})` : ''}.</p>
    <p class="tiny">Average yearly return by regime, 1990 to now</p><div class="chips">${ph}</div></div></div>`;
}
function bindHoldingRows(root) {
  root.querySelectorAll('.hrow').forEach(r => {
    const toggle = () => { const d = root.querySelector(`.detail[data-for="${r.dataset.ticker}"]`); d.hidden = !d.hidden; r.classList.toggle('open', !d.hidden); };
    r.addEventListener('click', toggle);
    r.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  });
}
function scenarioRows(level, years, initial, monthly, goal) {
  const rows = [['history', 'History as usual']].concat(SITE.paths.scenario_order.map(k => [k, SITE.scenarios[k].label]));
  return rows.map(([k, label]) => {
    const {w, fall} = simulate(level, years, initial, monthly, k === 'history' ? null : k);
    const paid = initial + monthly * 12 * years;
    return {k, label, p50: quantile(w, .5), p5: quantile(w, .05), loss: share(w, v => v < paid),
      success: goal ? share(w, v => v >= goal) : null, fall: quantile(fall, .5)};
  });
}
function scenarioTable(rows, goal) {
  const base = rows[0];
  return `<div class="scroll-x"><table class="table">
    <thead><tr><th>Scenario</th><th>Median</th><th>vs base</th><th>5th percentile</th><th>P(below paid-in)</th>${goal ? '<th>P(reach goal)</th>' : ''}<th>Median max drawdown</th></tr></thead>
    <tbody>${rows.map(r => `<tr${r.k === 'history' ? ' class="base"' : ''}><td>${esc(r.label)}</td><td>${usd(r.p50)}</td>
      <td>${r.k === 'history' ? '–' : `<span class="cellchip" style="${divColor((r.p50 / base.p50 - 1) / .25)}">${signed(r.p50 / base.p50 - 1, 0)}</span>`}</td>
      <td>${usd(r.p5)}</td><td>${chance(r.loss)}</td>
      ${goal ? `<td>${chance(r.success)}</td>` : ''}<td>${pct(-r.fall, 0)}</td></tr>`).join('')}</tbody></table></div>`;
}
function levelSlider(id, value) {
  return `<label for="${id}">Risk level</label><div class="level"><strong id="${id}-v">${value}</strong><span id="${id}-n">${LEVEL_NAMES[value]}</span></div>
    <input id="${id}" type="range" min="0" max="100" step="10" value="${value}">
    <div class="ticks"><span>Safer</span><span>More growth</span></div>`;
}
function segs(id, items, on) {
  return `<div class="segs" id="${id}">${items.map(([v, l]) => `<button class="seg ${String(v) === String(on) ? 'on' : ''}" data-v="${v}">${esc(l)}</button>`).join('')}</div>`;
}
function bindSegs(id, fn) {
  $('#' + id).addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (!b) return;
    $('#' + id).querySelectorAll('.seg').forEach(s => s.classList.toggle('on', s === b)); fn(b.dataset.v); });
}

// ---------------------------------------------------------------- Overview
function renderOverview() {
  document.title = 'RiskPath: a 28-ETF portfolio sized for your goal';
  const m = SITE.meta, lv = SITE.levels, b = SITE.benchmark;
  const track = [30, 50, 70].map(l => ({label: `Risk level ${l}`, ...lv[l].track.stats, stocks: lv[l].track.avg_stocks}))
    .concat([{label: b.name, ...b.stats, stocks: .6}, {label: SITE.benchmark_global.name, ...SITE.benchmark_global.stats, stocks: .6}]);
  const cal = SITE.calibration, misses = cal.filter(c => c.below || c.above);
  $('#app').innerHTML = `
  <section class="hero"><span class="pill">28 real ETFs · ${m.first.slice(0, 4)} to ${m.last.slice(0, 4)} · updated monthly</span>
    <h1>A diversified ETF portfolio,<br>sized for your goal.</h1>
    <p>Tell RiskPath what you have, what you can save and what you want. It picks a mix of up to 28 ETFs,
    shows exactly how many dollars go into each one, and shows how that mix behaved in past crises, recessions and inflation.</p>
    <div class="cta"><a class="btn primary" data-nav href="./?view=plan">Plan my goal</a><a class="btn secondary" data-nav href="./?view=model">See the model</a></div></section>

  <div class="grid3 section">
    <a class="card tool" data-nav href="./?view=plan"><span class="tag">1 · Plan</span><h3>Will I get there?</h3>
      <p>Your chance of reaching the goal at every risk level, the level we suggest, and what to change if the odds are low.</p><em>Open Plan →</em></a>
    <a class="card tool" data-nav href="./?view=model"><span class="tag">2 · Model</span><h3>What exactly do I buy?</h3>
      <p>Every ETF, its weight, the dollars for your amount, what it holds and why it is there. Interactive charts.</p><em>Open Model →</em></a>
    <a class="card tool" href="./holdings.html"><span class="tag">3 · Holdings</span><h3>Am I still on track?</h3>
      <p>Enter what you own and see how far it has drifted from your saved target. Stays in your browser.</p><em>Open Holdings →</em></a>
  </div>

  <section class="section"><h2>How the model works</h2><p class="sub">Four steps, all rebuilt every month from public data.</p>
    <div class="grid2">
      <div class="card"><span class="step">1</span><h3>Real prices, long history</h3><p>Monthly total returns for 28 ETFs across stocks, bonds, credit,
        real assets and diversifiers. Before each ETF launched, its returns are estimated from public market factors, so the model sees
        the 1990s, the dot-com crash and 2008. ${pct(m.backfilled_share, 0)} of fund-months are estimated; fit quality is shown for every ETF.</p></div>
      <div class="card"><span class="step">2</span><h3>Careful return estimates</h3><p>Past returns are noisy, so the model uses what a
        well-diversified investor must expect given each fund's risk (Black-Litterman equilibrium), not recent winners.
        We tested how much to trust each fund's own history: not at all worked best out of sample.</p></div>
      <div class="card"><span class="step">3</span><h3>A mix for each risk level</h3><p>Eleven risk levels from 0 (most cautious) to 100 (most growth).
        Each has guard rails for stocks, bonds and the other sleeves, and position limits, so the mix stays sensible. Inside them the model
        balances return and risk.</p></div>
      <div class="card"><span class="step">4</span><h3>500 possible futures</h3><p>Each future strings together 6-month stretches of real history,
        crises included. Your plan's odds, ranges and scenario tests (recession, high inflation, rising rates, bear market) come from these.</p></div>
    </div></section>

  <section class="section"><h2>Does it hold up?</h2><p class="sub">Tested out of sample: every quarter since ${esc(m.first_out_of_sample)}, the model only saw data up to that day, picked a mix and held it. Costs included.</p>
    <div class="card"><div class="scroll-x"><table class="table"><thead><tr><th>Portfolio</th><th>Return a year</th><th>Volatility</th><th>Sharpe</th><th>Biggest fall</th><th>Worst 12 months</th><th>Average in stocks</th></tr></thead>
      <tbody>${track.map(t => `<tr><td>${esc(t.label)}</td><td>${pct(t.cagr)}</td><td>${pct(t.vol)}</td><td>${t.sharpe.toFixed(2)}</td><td>${pct(t.max_drawdown)}</td><td>${pct(t.worst_12m)}</td><td>${pct(t.stocks, 0)}</td></tr>`).join('')}</tbody></table></div>
      <p class="note">Honest reading: US stocks beat almost every other asset over this period, so the all-US 60/40 is hard to beat on return.
      The model spreads money across countries, bonds, credit and real assets; compare it with the global 60/40 and look at the falls,
      not only the return.</p></div>
    <div class="card"><h3>Were the forecast ranges honest?</h3><p class="sub">Each January the model gave a 90% range for the next 12 months at risk level 50.
      Red years fell outside it. An honest range misses about 1 year in 10.</p>
      <div class="years">${cal.map(c => `<span class="${c.below || c.above ? 'miss' : ''}" title="Range ${pct(c.p5, 0)} to ${pct(c.p95, 0)}, actual ${pct(c.actual, 1)}">${c.year}</span>`).join('')}</div>
      <p class="note">${misses.length} of ${cal.length} years outside the range (${misses.map(c => c.year).join(', ') || 'none'}). Details on the Model page.</p></div>
  </section>`;
}

// ---------------------------------------------------------------- Model
function renderModel() {
  document.title = 'RiskPath Model: allocation, risk and track record';
  const m = SITE.meta;
  $('#app').innerHTML = `
  <section class="hero compact"><span class="pill">Model portfolio · data to ${esc(m.last)}</span><h1>Model portfolio</h1>
    <p>Strategic allocation, holdings, risk and out-of-sample record for each risk level. Hover any chart for exact values.</p></section>
  <div class="card controls">
    <div>${levelSlider('lvl', state.level)}</div>
    <div><label for="amt">Portfolio value</label><input id="amt" class="money-in" type="number" min="100" step="1000" value="${state.amount}"></div>
    <div><label>Benchmark</label>${segs('bm', [['us', 'US 60/40'], ['global', 'Global 60/40']], state.bench)}</div>
  </div>
  <div class="kpis six" id="kpis"></div>

  <div class="card"><div class="row-head"><div><h2>Strategic allocation</h2><p class="sub">Weight in each asset class against its policy range for this risk level, and each class's share of portfolio risk.</p></div></div>
    <div class="alloc"><div id="alloc"></div><div><h3>Allocation across risk levels</h3><p class="sub">Click to change level.</p><div id="glide" class="chart"></div></div></div></div>

  <div class="card"><h2>Holdings</h2><p class="sub" id="hold-sub"></p><div id="hold"></div></div>

  <div class="card"><div class="row-head"><div><h2>Performance</h2><p class="sub" id="track-sub"></p></div>${segs('scale', [['0', 'Linear'], ['1', 'Log']], state.log ? '1' : '0')}</div>
    <div id="perf" class="chart"></div><div id="trackstats"></div>
    <h3 class="mt">Calendar-year returns</h3><div id="cal"></div></div>

  <div class="card"><h2>Historical stress tests</h2><p class="sub" id="stress-sub"></p><div id="stress"></div></div>

  <div class="card"><h2>Economic regimes</h2><p class="sub">Annualized return of today's mix in the months of each regime since 1990 (a month can be in several). Best and worst holdings by their own return in that regime.</p><div id="regimes"></div></div>

  <div class="card"><div class="row-head"><div><h2>Forward-looking range</h2><p class="sub" id="fan-sub"></p></div>${segs('hz', [1, 3, 5, 10, 20, 30].map(y => [y, y + 'Y']), state.horizon)}</div>
    <div id="fan" class="chart"><p class="loading">Loading simulations…</p></div>
    <h3 class="mt">Forward stress scenarios</h3><p class="sub">Each future opens with real months from one regime, then history as usual.</p><div id="scen"></div></div>

  <div class="card"><h2>Method and data</h2>${methodHtml()}</div>`;

  $('#lvl').addEventListener('input', e => { state.level = Number(e.target.value); updateModel(); });
  $('#amt').addEventListener('input', e => { state.amount = num(e.target.value, 0, 1e10, 10000); updateModel(); });
  bindSegs('bm', v => { state.bench = v; updateModel(); });
  bindSegs('scale', v => { state.log = v === '1'; drawPerformance(); });
  bindSegs('hz', v => { state.horizon = Number(v); drawForecast(); });
  drawCalibration(); drawFits();
  updateModel();
  loadPaths().then(() => { drawKpis(); drawForecast(); }).catch(err => { $('#fan').innerHTML = `<p class="status error">${esc(err.message)}</p>`; });
}

function setLevel(level) {
  state.level = level; const s = $('#lvl'); if (s) s.value = level; updateModel();
}
function updateModel() {
  $('#lvl-v').textContent = state.level; $('#lvl-n').textContent = LEVEL_NAMES[state.level];
  drawKpis(); drawAllocation(); drawGlide();
  const n = holdingsOf(state.level).length;
  $('#hold-sub').textContent = `${n} ETFs for ${usd(state.amount)} at risk level ${state.level}.`;
  $('#hold').innerHTML = holdingsTable(state.level, state.amount);
  bindHoldingRows($('#hold'));
  drawPerformance(); drawCalendar(); drawStress(); drawRegimes();
  if (PATHS) drawForecast();
}

function drawKpis() {
  const L = SITE.levels[String(state.level)], st = L.track.stats, cash = SITE.tickers.BIL.expected_return;
  let varTxt = '…', varSub = 'loading simulations';
  if (PATHS) {
    const a = simulate(state.level, 1, 1, 0).w, q = quantile(a, .05) - 1;
    varTxt = pct(q); varSub = `${usd(q * state.amount)} on ${short$(state.amount)}`;
  }
  $('#kpis').innerHTML = [
    ['Expected return', pct(L.expected_return), 'annual, nominal'],
    ['Expected volatility', pct(L.volatility), 'annualized'],
    ['Sharpe (ex ante)', ((L.expected_return - cash) / L.volatility).toFixed(2), `cash at ${pct(cash)}`],
    ['1-year VaR 95%', varTxt, varSub],
    ['Max drawdown', pct(st.max_drawdown), 'walk-forward since ' + SITE.meta.first_out_of_sample.slice(0, 4)],
    ['Equity', pct(L.sleeves.equity, 0), `${holdingsOf(state.level).length} ETFs`],
  ].map(([a, b, c]) => `<div class="kpi"><span>${a}</span><strong>${b}</strong><small>${c}</small></div>`).join('');
}

function drawAllocation() {
  const sl = sleeveSummary(state.level).filter(s => s.w > 0 || s.band[1] > 0);
  const max = Math.max(...sl.map(s => Math.max(s.band[1], s.w, s.risk))) || 1, x = v => Math.min(100, 100 * v / max);
  $('#alloc').innerHTML = `<div class="scroll-x"><table class="table alloc-t"><thead><tr><th>Asset class</th><th>Weight</th><th class="left bullet-h">Weight vs policy range <span class="leg"><i class="lg-band"></i>range <i class="lg-w"></i>weight <i class="lg-r"></i>risk</span></th><th>Risk share</th></tr></thead>
    <tbody>${sl.map(s => `<tr><td><i class="swatch" style="background:${SLEEVE_COLORS[s.g]}"></i>${esc(s.label)}</td><td><b>${pct(s.w)}</b></td>
      <td class="left"><div class="bullet" title="Policy range ${pct(s.band[0], 0)} to ${pct(s.band[1], 0)}">
        <span class="band" style="left:${x(s.band[0])}%;width:${Math.max(.6, x(s.band[1]) - x(s.band[0]))}%"></span>
        <span class="wbar" style="width:${x(s.w)}%;background:${SLEEVE_COLORS[s.g]}"></span>
        <span class="rtick" style="left:${x(Math.max(0, s.risk))}%"></span></div>
        <div class="tiny">${pct(s.band[0], 0)} to ${pct(s.band[1], 0)}</div></td>
      <td>${pct(s.risk)}</td></tr>`).join('')}</tbody></table></div>`;
}

function drawGlide() {
  const lv = SITE.paths.levels, keys = SLEEVE_ORDER(), sel = lv.indexOf(state.level);
  const c = draw('glide', {
    grid: {left: 4, right: 10, top: 10, bottom: 24, containLabel: true},
    tooltip: {...TIP, trigger: 'axis', formatter: ps => `<b>Risk level ${lv[ps[0].dataIndex]}</b><br>` +
      ps.slice().reverse().filter(p => p.value > .0005).map(p => `${p.marker}${esc(p.seriesName)}: ${pct(p.value, 0)}`).join('<br>')},
    xAxis: {type: 'category', data: lv.map(String), boundaryGap: false, ...AXIS},
    yAxis: {type: 'value', max: 1, ...AXIS, axisLabel: {color: '#6e6e73', formatter: v => Math.round(v * 100) + '%'}},
    series: keys.map((g, i) => ({name: SITE.sleeves[g].label, type: 'line', stack: 'w', symbol: 'none', lineStyle: {width: 0},
      areaStyle: {color: SLEEVE_COLORS[g], opacity: .9}, itemStyle: {color: SLEEVE_COLORS[g]},
      data: lv.map(l => SITE.levels[String(l)].sleeves[g]),
      markLine: i === 0 ? {symbol: 'none', silent: true, lineStyle: {color: '#1d1d1f', width: 2, type: 'solid'}, label: {show: false}, data: [{xAxis: sel}]} : undefined})),
  }, 260);
  if (c && !c.__bound) {
    c.__bound = true;
    c.getZr().on('click', e => { const p = c.convertFromPixel({seriesIndex: 0}, [e.offsetX, e.offsetY]); if (!p) return;
      const i = Math.max(0, Math.min(lv.length - 1, Math.round(p[0]))); setLevel(lv[i]); });
  }
}

function drawPerformance() {
  const L = SITE.levels[String(state.level)], b = bench(), d = SITE.track_dates, a = state.amount || 10000;
  $('#track-sub').textContent = `Walk-forward since ${d[0]}: each quarter the model re-estimated and re-optimized level ${state.level} using only data available then. Net of 15 bp per unit traded. Value of ${usd(a)}.`;
  const dd = nav => { let peak = -Infinity; return nav.map(v => { peak = Math.max(peak, v); return v / peak - 1; }); };
  const crisis = [['Dot-com', '2000-04', '2002-10'], ['GFC', '2007-11', '2009-02'], ['COVID', '2020-01', '2020-03'], ['2022', '2022-01', '2022-10']]
    .map(([n, s, e]) => [{name: n, xAxis: s}, {xAxis: e}]);
  const mName = `Risk level ${state.level}`, bName = benchShort();
  draw('perf', {
    axisPointer: {link: [{xAxisIndex: 'all'}]},
    legend: {top: 0, left: 0, data: [mName, bName], textStyle: {color: '#6e6e73'}},
    tooltip: {...TIP, trigger: 'axis', formatter: ps => {
      const i = ps[0].dataIndex;
      return `<b>${d[i]}</b><br>${mName}: ${usd(L.track.nav[i] * a)} (drawdown ${pct(dd(L.track.nav)[i])})<br>${bName}: ${usd(b.nav[i] * a)} (drawdown ${pct(dd(b.nav)[i])})`;
    }},
    grid: [{left: 8, right: 16, top: 32, height: '52%', containLabel: true}, {left: 8, right: 16, top: '68%', bottom: 46, containLabel: true}],
    dataZoom: [{type: 'inside', xAxisIndex: [0, 1]}, {type: 'slider', xAxisIndex: [0, 1], height: 18, bottom: 6, borderColor: '#e6e6eb', fillerColor: '#257de014', handleStyle: {color: '#257de0'}}],
    xAxis: [{type: 'category', data: d, boundaryGap: false, ...AXIS, axisLabel: {show: false}},
      {type: 'category', gridIndex: 1, data: d, boundaryGap: false, ...AXIS}],
    yAxis: [{type: state.log ? 'log' : 'value', scale: true, ...AXIS, axisLabel: {color: '#6e6e73', formatter: short$}},
      {type: 'value', gridIndex: 1, max: 0, ...AXIS, name: 'Drawdown', nameTextStyle: {color: '#86868b', fontSize: 11, align: 'left'}, axisLabel: {color: '#6e6e73', formatter: v => Math.round(v * 100) + '%'}}],
    series: [
      {name: mName, type: 'line', data: L.track.nav.map(v => v * a), symbol: 'none', lineStyle: {width: 2, color: MODEL_COLOR}, itemStyle: {color: MODEL_COLOR},
        markArea: {silent: true, itemStyle: {color: '#f4f4f6'}, label: {color: '#a1a1a6', fontSize: 10}, data: crisis}},
      {name: bName, type: 'line', data: b.nav.map(v => v * a), symbol: 'none', lineStyle: {width: 1.5, color: BENCH_COLOR}, itemStyle: {color: BENCH_COLOR}},
      {name: mName, type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: dd(L.track.nav), symbol: 'none', lineStyle: {width: 1, color: MODEL_COLOR}, areaStyle: {color: '#257de026'}, tooltip: {show: false}},
      {name: bName, type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: dd(b.nav), symbol: 'none', lineStyle: {width: 1, color: BENCH_COLOR}, tooltip: {show: false}},
    ],
  }, narrow() ? 400 : 480);
  const ms = L.track.stats, bs = b.stats, rows = [
    ['Annualized return', pct(ms.cagr), pct(bs.cagr), signed(ms.cagr - bs.cagr)],
    ['Annualized volatility', pct(ms.vol), pct(bs.vol), signed(ms.vol - bs.vol)],
    ['Sharpe ratio', ms.sharpe.toFixed(2), bs.sharpe.toFixed(2), (ms.sharpe - bs.sharpe >= 0 ? '+' : '') + (ms.sharpe - bs.sharpe).toFixed(2)],
    ['Max drawdown', pct(ms.max_drawdown), pct(bs.max_drawdown), signed(ms.max_drawdown - bs.max_drawdown)],
    ['Worst 12 months', pct(ms.worst_12m), pct(bs.worst_12m), signed(ms.worst_12m - bs.worst_12m)],
    ['Average equity weight', pct(L.track.avg_stocks, 0), '60%', ''],
  ];
  $('#trackstats').innerHTML = `<div class="scroll-x"><table class="table stats"><thead><tr><th></th><th>${esc(mName)}</th><th>${esc(b.name)}</th><th>Difference</th></tr></thead>
    <tbody>${rows.map(r => `<tr><td>${r[0]}</td><td><b>${r[1]}</b></td><td>${r[2]}</td><td class="muted">${r[3]}</td></tr>`).join('')}</tbody></table></div>
    <p class="note">Before each ETF launched, its returns are factor-model estimates, so the early years of this test rely partly on estimates. Shaded: crisis windows.</p>`;
}

function yearReturns(nav, dates) {
  const out = {};
  let prev = null, prevYear = null;
  dates.forEach((d, i) => {
    const y = d.slice(0, 4), last = i === dates.length - 1 || dates[i + 1].slice(0, 4) !== y;
    if (!last) return;
    if (prev !== null) out[y] = {r: nav[i] / prev - 1, partial: !d.endsWith('-12')};
    prev = nav[i]; prevYear = y;
  });
  return out;
}
function drawCalendar() {
  const L = SITE.levels[String(state.level)], b = bench(), d = SITE.track_dates;
  const m = yearReturns(L.track.nav, d), k = yearReturns(b.nav, d), years = Object.keys(m);
  const cell = (v, scale) => { const n = Math.round(v * 100); return `<td style="${divColor(v / scale)}">${n < 0 ? '−' + -n : n}</td>`; };
  const row = (name, f, scale) => `<tr><th>${esc(name)}</th>${years.map(y => cell(f(y), scale)).join('')}</tr>`;
  $('#cal').innerHTML = `<div class="scroll-x"><table class="cal"><thead><tr><th></th>${years.map(y => `<th>${m[y].partial ? y.slice(2) + '*' : "'" + y.slice(2)}</th>`).join('')}</tr></thead>
    <tbody>${row('Level ' + state.level, y => m[y].r, .25)}${row(benchShort(), y => k[y].r, .25)}${row('Difference', y => m[y].r - k[y].r, .1)}</tbody></table></div>
    <p class="note">Percent. Blue positive, red negative; the difference row uses a tighter scale. * year to date.</p>`;
}

function drawStress() {
  const L = SITE.levels[String(state.level)], b = bench(), a = state.amount;
  $('#stress-sub').textContent = `Peak-to-trough loss inside each crisis window, walk-forward portfolio vs ${b.name}, and months from the trough back to the prior high.`;
  const rec = m => m === null ? 'not yet' : m + ' mo';
  $('#stress').innerHTML = `<div class="scroll-x"><table class="table"><thead><tr><th>Crisis</th><th>Level ${state.level}</th><th>Loss on ${short$(a)}</th><th>${esc(benchShort())}</th><th>Difference</th><th>Recovery</th><th>Benchmark recovery</th></tr></thead>
    <tbody>${L.track.crises.map((c, i) => { const x = b.crises[i], diff = c.fall - x.fall;
      return `<tr><td>${esc(c.name)}<div class="tiny">trough ${esc(c.low)}</div></td><td><span class="cellchip" style="${divColor(c.fall / .5)}">${pct(c.fall)}</span></td>
        <td>${usd(c.fall * a)}</td><td>${pct(x.fall)}</td><td class="${diff >= 0 ? 'pos' : 'neg'}">${signed(diff)}</td><td>${rec(c.recovery_months)}</td><td>${rec(x.recovery_months)}</td></tr>`; }).join('')}</tbody></table></div>`;
}

function drawRegimes() {
  const L = SITE.levels[String(state.level)], b = bench(), held = holdingsOf(state.level);
  const keys = Object.keys(SITE.phase_labels).filter(k => k !== 'all');
  const rows = ['all', ...keys].map(k => {
    const m = L.phases[k], x = b.phases?.[k];
    const ranked = held.filter(h => h.phases[k]).sort((p, q) => q.phases[k].return - p.phases[k].return);
    return {k, m, x, best: ranked.slice(0, 2), worst: ranked.slice(-2).reverse()};
  });
  const chip = h => `<span class="chip">${h.t} <b class="${h.r >= 0 ? 'pos' : 'neg'}">${signed(h.r, 0)}</b></span>`;
  $('#regimes').innerHTML = `<div class="scroll-x"><table class="table"><thead><tr><th>Regime</th><th>Months</th><th>Level ${state.level}</th><th>${esc(benchShort())}</th><th>Difference</th><th>Worst month</th><th>% months up</th><th class="left">Best holdings</th><th class="left">Worst holdings</th></tr></thead>
    <tbody>${rows.map(r => { const diff = r.x ? r.m.return - r.x.return : null;
      return `<tr${r.k === 'all' ? ' class="base"' : ''}><td>${esc(SITE.phase_labels[r.k])}</td><td>${SITE.phase_months[r.k]}</td>
        <td><span class="cellchip" style="${divColor(r.m.return / .2)}">${signed(r.m.return)}</span></td><td>${r.x ? signed(r.x.return) : '–'}</td>
        <td class="${diff >= 0 ? 'pos' : 'neg'}">${diff === null ? '–' : signed(diff)}</td><td>${pct(r.m.worst_month)}</td><td>${pct(r.m.up_share, 0)}</td>
        <td class="left nowrap">${r.best.map(h => chip({t: h.t, r: h.phases[r.k].return})).join(' ')}</td>
        <td class="left nowrap">${r.worst.map(h => chip({t: h.t, r: h.phases[r.k].return})).join(' ')}</td></tr>`; }).join('')}</tbody></table></div>
    <p class="note">Regimes from FRED: NBER recessions; CPI up 4% or more over 12 months; Fed funds up or down 1 point or more over 12 months; US stocks 20% or more below their high.</p>`;
}

function drawForecast() {
  if (!PATHS || !$('#fan')) return;
  const a = state.amount || 10000, f = fan(state.level, state.horizon, a, 0);
  const T = state.horizon, end = f.p50.length - 1;
  $('#fan-sub').textContent = `${usd(a)} at risk level ${state.level}, no further contributions. After ${T} year${T > 1 ? 's' : ''}: median ${usd(f.p50[end])}, 5th percentile ${usd(f.p5[end])}, 95th percentile ${usd(f.p95[end])}.`;
  draw('fan', fanOption(f), narrow() ? 300 : 340);
  $('#scen').innerHTML = scenarioTable(scenarioRows(state.level, T, a, 0, null), null);
}

function drawCalibration() {
  const cal = SITE.calibration;
  setTimeout(() => draw('calib', {
    grid: {left: 8, right: 16, top: 30, bottom: 8, containLabel: true},
    legend: {top: 0, left: 0, textStyle: {color: '#6e6e73'}, data: ['Forecast 90% range', 'What happened']},
    tooltip: {...TIP, trigger: 'axis', formatter: ps => { const c = cal[ps[0].dataIndex];
      return `<b>${c.year}</b><br>Range ${pct(c.p5)} to ${pct(c.p95)}, middle ${pct(c.p50)}<br>Actual ${pct(c.actual)}${c.below ? ' (below range)' : c.above ? ' (above range)' : ''}`; }},
    xAxis: {type: 'category', data: cal.map(c => c.year), ...AXIS},
    yAxis: {type: 'value', ...AXIS, axisLabel: {color: '#6e6e73', formatter: v => Math.round(v * 100) + '%'}},
    series: [
      {name: 'Forecast 90% range', type: 'candlestick', data: cal.map(c => [c.p5, c.p95, c.p5, c.p95]), barWidth: '55%',
        itemStyle: {color: '#257de033', color0: '#257de033', borderColor: '#257de0', borderColor0: '#257de0'}},
      {name: 'What happened', type: 'scatter', symbolSize: 9, data: cal.map(c => ({value: c.actual, itemStyle: {color: c.below || c.above ? '#b23c41' : '#1d1d1f'}}))},
    ],
  }, 300), 0);
}

function drawFits() {
  const rows = SITE.order.map(t => ({t, ...SITE.tickers[t]})).sort((a, b) => a.real_start.localeCompare(b.real_start));
  setTimeout(() => { const el = $('#fits'); if (el) el.innerHTML = `<div class="scroll-x"><table class="table"><thead><tr><th>ETF</th><th class="left">Real prices since</th><th class="left">Earlier months estimated from</th><th>Fit R²</th><th>Share estimated</th></tr></thead>
    <tbody>${rows.map(r => { const [q, cls] = fitQuality(r.r2, r.t); return `<tr><td><b>${r.t}</b></td><td class="left">${esc(r.real_start)}</td><td class="left">${r.factors.map(esc).join(', ')}</td>
      <td><span class="${cls}">${r.t === 'BIL' ? 'n/a' : r.r2.toFixed(2)} · ${q}</span></td><td>${pct(r.backfilled_share, 0)}</td></tr>`; }).join('')}</tbody></table></div>`; }, 0);
}

function methodHtml() {
  const md = SITE.method, vt = SITE.view_test;
  return `<details class="method" open><summary>How the mix is chosen</summary>
    <ol>
      <li><b>Expected returns (Black-Litterman).</b> Start from the returns a diversified reference investor must expect for holding each ETF
        (reverse optimization, risk aversion ${md.risk_aversion_delta}, τ = ${md.tau}).         ${md.view_weight > 0 ? `trusted at ${md.view_weight} of full weight` : 'Black-Litterman can then tilt toward each ETF\'s own past return. We tested this (below): every amount of trust in past returns lowered the out-of-sample Sharpe ratio, so the live model uses the equilibrium returns alone'}.</li>
      <li><b>Guard rails.</b> Each risk level has a reference split between sleeves (level 0: mostly bonds and cash; level 100: mostly stocks).
        The model can move each sleeve up to ${pct(md.band, 0)} away from it. Broad core funds can be up to ${pct(md.core_cap, 0)},
        narrow satellite funds up to ${pct(md.satellite_cap, 0)}.</li>
      <li><b>Optimization.</b> Inside the guard rails, maximize expected return minus a risk penalty. The penalty is set so that, with no
        views, the best mix has the same volatility as the level's reference. Positions under ${pct(md.min_weight, 0)} are dropped.</li>
      <li><b>Covariance.</b> Ledoit-Wolf shrinkage over ${md.windows.join(', ')}-month windows, blended.</li>
    </ol></details>
    ${vt ? `<details class="method"><summary>How much should history count? (tested)</summary>
      <p>Same walk-forward test at risk level 50 with different trust in past returns. Higher Sharpe is better.</p>
      <div class="scroll-x"><table class="table"><thead><tr><th>Trust in history</th><th>Return a year</th><th>Volatility</th><th>Sharpe</th><th>Biggest fall</th></tr></thead>
      <tbody>${vt.map(v => `<tr${v.view_weight === md.view_weight ? ' class="base"' : ''}><td>${v.view_weight === 0 ? 'None (equilibrium only)' : v.view_weight === 1 ? 'Full' : v.view_weight + ' of full'}${v.view_weight === md.view_weight ? ' · used' : ''}</td>
        <td>${pct(v.cagr)}</td><td>${pct(v.vol)}</td><td>${v.sharpe.toFixed(2)}</td><td>${pct(v.max_drawdown)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
    <details class="method"><summary>Were the forecast ranges honest?</summary>
      <p>Each January since ${SITE.calibration[0].year}, the model (risk level 50, data to that date only) gave a 90% range for the next 12 months.</p>
      <div id="calib" class="chart"></div></details>
    <details class="method"><summary>Data: real prices and estimated history for each ETF</summary>
      <p>Monthly total returns (dividends reinvested) from each ETF's launch. For earlier months, each ETF's excess return is regressed on a few
      public factors that match what it holds; the fit is applied to the factors' history with zero alpha, plus a real residual from the fund's
      own history so estimated months are as noisy as real ones. Strong fits (stocks, Treasuries) are reliable; weak ones (gold, managed futures)
      are rough. Raw prices are kept private under the data provider's terms; only these derived results are published.</p>
      <div id="fits"></div></details>
    <details class="method"><summary>Simulations and stress tests</summary>
      <p>${SITE.paths.paths} futures per risk level, each built from ${SITE.paths.block}-month stretches of history (crises included). The average return of each
      ETF is moved to the model's expected return, so history supplies the shape and the model supplies the level. ${pct(SITE.paths.cost * 100, 0).replace('%', '')} bp a year of costs.
      Stress tests start each future with real months from one phase: recession (NBER), high inflation (CPI up 4% or more over 12 months),
      rising rates (Fed funds up 1 point or more over 12 months), stock bear market (US market 20% or more below its high).</p></details>`;
}

// ---------------------------------------------------------------- Plan
const plan = {initial: 50000, monthly: 1000, years: 20, goal: 280000, inflation: 2.5, maxfall: 30, confidence: 80, pick: 'auto'};
function readPlanUrl() {
  const q = new URLSearchParams(location.search);
  for (const k of Object.keys(plan)) if (q.has(k)) plan[k] = k === 'pick' ? q.get(k) : Number(q.get(k));
}
function renderPlan() {
  document.title = 'RiskPath Plan: will I reach my goal?';
  readPlanUrl();
  $('#app').innerHTML = `
  <section class="hero"><span class="pill">Plan · ${SITE.paths.paths} simulated futures per risk level</span><h1>Will I reach my goal?</h1>
    <p>Change any number. Results update instantly.</p></section>
  <div class="card"><div class="sentence">
    I have <span class="money">$<input id="p-initial" type="number" min="0" step="1000" value="${plan.initial}"></span> today
    and can save <span class="money">$<input id="p-monthly" type="number" min="0" step="50" value="${plan.monthly}"></span> a month.
    I want <span class="money">$<input id="p-goal" type="number" min="1000" step="5000" value="${plan.goal}"></span> in today's money
    in <input id="p-years" type="number" min="1" max="30" step="1" value="${plan.years}"> years.</div>
    <details class="advanced"><summary>More settings</summary><div class="adv-grid">
      <label>Inflation a year (%)<input id="p-inflation" type="number" min="0" max="10" step=".1" value="${plan.inflation}"></label>
      <label>Biggest fall I can live with (%)<input id="p-maxfall" type="number" min="5" max="60" step="1" value="${plan.maxfall}"></label>
      <label>Confidence I want (%)<input id="p-confidence" type="number" min="50" max="95" step="1" value="${plan.confidence}"></label>
      <label>Risk level<select id="p-pick"><option value="auto">Suggest one for me</option>${SITE.paths.levels.map(l => `<option value="${l}">${l} · ${LEVEL_NAMES[l]}</option>`).join('')}</select></label>
    </div></details></div>
  <div id="plan-out"><p class="loading">Loading simulations…</p></div>`;
  $('#p-pick').value = plan.pick;
  for (const k of Object.keys(plan)) {
    const el = $('#p-' + k);
    if (el) el.addEventListener('input', () => { plan[k] = k === 'pick' ? el.value : Number(el.value); updatePlan(); });
  }
  loadPaths().then(updatePlan).catch(err => { $('#plan-out').innerHTML = `<p class="status error">${esc(err.message)}</p>`; });
}

function evaluateLevels(p) {
  const target = p.goal * Math.pow(1 + p.inflation / 100, p.years);
  return {target, rows: SITE.paths.levels.map(level => {
    const {w, fall} = simulate(level, p.years, p.initial, p.monthly);
    return {level, success: share(w, v => v >= target), fallRisk: share(fall, f => f > p.maxfall / 100), median: quantile(w, .5)};
  })};
}
function choose(rows, p) {
  const ok = rows.filter(r => r.fallRisk <= FALL_LIMIT_CHANCE);
  const meets = ok.filter(r => r.success >= p.confidence / 100);
  if (meets.length) return {level: meets[0].level, why: 'meets'};
  if (ok.length) return {level: ok.reduce((a, b) => b.success > a.success + 1e-9 || (Math.abs(b.success - a.success) <= 1e-9 && b.median > a.median) ? b : a).level, why: 'best'};
  return {level: 0, why: 'none'};
}
function successAt(level, years, initial, monthly, target) {
  return share(simulate(level, years, initial, monthly).w, v => v >= target);
}
function neededMonthly(level, p, target) {
  if (successAt(level, p.years, p.initial, 0, target) >= p.confidence / 100) return 0;
  let lo = 0, hi = Math.max(p.monthly, 100);
  while (successAt(level, p.years, p.initial, hi, target) < p.confidence / 100) { hi *= 2; if (hi > 1e6) return null; }
  for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (successAt(level, p.years, p.initial, mid, target) >= p.confidence / 100) hi = mid; else lo = mid; }
  return Math.ceil(hi / 10) * 10;
}
function neededYears(level, p) {
  for (let y = p.years + 1; y <= 30; y++) {
    const target = p.goal * Math.pow(1 + p.inflation / 100, y);
    if (successAt(level, y, p.initial, p.monthly, target) >= p.confidence / 100) return y;
  }
  return null;
}

function niceSteps(base, mults) {
  return [...new Set(mults.map(m => Math.max(0, Math.round(base * m / 50) * 50)))].sort((a, b) => a - b);
}
function updatePlan() {
  if (!PATHS) return;
  const p = {...plan, initial: num(plan.initial, 0, 1e9, 0), monthly: num(plan.monthly, 0, 1e7, 0), goal: num(plan.goal, 1, 1e10, 1),
    years: Math.round(num(plan.years, 1, 30, 10)), inflation: num(plan.inflation, 0, 10, 2.5), maxfall: num(plan.maxfall, 5, 60, 25),
    confidence: num(plan.confidence, 50, 95, 80)};
  const q = new URLSearchParams({view: 'plan', ...Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, String(v)]))});
  history.replaceState(null, '', '?' + q);
  const conf = p.confidence / 100, infl = y => p.goal * Math.pow(1 + p.inflation / 100, y);
  const {target, rows} = evaluateLevels(p), rec = choose(rows, p);
  const level = p.pick === 'auto' ? rec.level : Number(p.pick), row = rows.find(r => r.level === level);
  const good = row.success >= conf, safe = row.fallRisk <= FALL_LIMIT_CHANCE;
  const head = good && safe ? `<span class="good">On track.</span> ${chance(row.success)} probability of reaching the goal.`
    : good ? `<span class="warn">Reachable, with more risk than you set.</span> ${chance(row.success)} probability; ${chance(row.fallRisk)} chance of a drawdown beyond ${p.maxfall}%.`
    : `<span class="bad">Below target.</span> ${chance(row.success)} probability of reaching the goal.`;
  const reason = p.pick !== 'auto' ? 'Risk level chosen by you.' : rec.why === 'meets' ? `Lowest risk level that reaches ${p.confidence}% probability while keeping the chance of a drawdown beyond ${p.maxfall}% at or below ${Math.round(FALL_LIMIT_CHANCE * 100)}%.`
    : rec.why === 'best' ? `No level reaches ${p.confidence}% within your drawdown limit; this is the highest-probability level inside it.`
    : `Every level exceeds your drawdown limit, so this is the lowest-risk level. Consider a longer horizon or a higher limit.`;
  const f = fan(level, p.years, p.initial, p.monthly), paid = p.initial + p.monthly * 12 * p.years;

  const ways = [];
  if (!good) {
    const m = neededMonthly(level, p, target), y = neededYears(level, p);
    const better = rows.filter(r => r.success >= conf);
    if (m !== null) ways.push(['Contribute more', usd(m) + ' / month', `instead of ${usd(p.monthly)}, at level ${level}.`, {monthly: m}]);
    if (y !== null) ways.push(['Extend horizon', y + ' years', `instead of ${p.years}, same contributions.`, {years: y}]);
    if (better.length) ways.push(['Take more risk', 'Level ' + better[0].level, `${chance(better[0].fallRisk)} chance of a drawdown beyond ${p.maxfall}%.`, {pick: String(better[0].level)}]);
    if (!ways.length) ways.push(['Lower the goal', usd(row.median / Math.pow(1 + p.inflation / 100, p.years)), 'median outcome in today\'s dollars.', {goal: Math.round(row.median / Math.pow(1 + p.inflation / 100, p.years) / 1000) * 1000}]);
  }

  // What-if grid: monthly contribution x horizon at the chosen level.
  const months = niceSteps(p.monthly || 500, p.monthly ? [.5, .75, 1, 1.25, 1.5, 2, 2.5] : [0, .2, .5, 1, 1.5, 2, 3]);
  if (!months.includes(p.monthly)) { months.push(p.monthly); months.sort((a, b) => a - b); }
  const horizons = [...new Set([p.years - 10, p.years - 5, p.years - 2, p.years, p.years + 2, p.years + 5, p.years + 10].filter(y => y >= 1 && y <= 30))].sort((a, b) => a - b);
  const grid = months.map(mo => horizons.map(y => successAt(level, y, p.initial, mo, infl(y))));

  $('#plan-out').innerHTML = `
  <div class="card verdict"><span class="pill">Risk level ${level} · ${LEVEL_NAMES[level]}</span><h2>${head}</h2>
    <p class="sub">${esc(reason)}</p>
    <div class="pair"><div><small>Goal in future dollars</small><div class="big">${usd(target)}</div><small>${usd(p.goal)} today at ${p.inflation}% inflation</small></div>
      <div><small>Median outcome</small><div class="big">${usd(row.median)}</div><small>Contributed ${usd(paid)}</small></div></div>
    ${ways.length ? `<h3 class="mt">Ways to reach ${p.confidence}%</h3><div class="ways">${ways.map((w, i) => `<div class="way"><span class="tag">${w[0]}</span><strong>${w[1]}</strong><p>${esc(w[2])}</p>
      <button class="btn secondary" data-way="${i}">Apply</button></div>`).join('')}</div>` : ''}</div>

  <div class="card"><h2>How to adjust</h2><p class="sub">Probability of reaching ${usd(p.goal)} (today's dollars) at risk level ${level}, by monthly contribution and horizon. Blue cells meet your ${p.confidence}% target. Click a cell to apply it.</p>
    <div class="scroll-x"><table class="heat"><thead><tr><th>Monthly</th>${horizons.map(y => `<th${y === p.years ? ' class="cur"' : ''}>${y}Y</th>`).join('')}</tr></thead>
      <tbody>${months.map((mo, i) => `<tr><th${mo === p.monthly ? ' class="cur"' : ''}>${usd(mo)}</th>${horizons.map((y, j) => {
        const s = grid[i][j], here = mo === p.monthly && y === p.years;
        return `<td class="hcell${here ? ' here' : ''}" data-mo="${mo}" data-y="${y}" style="${vsTarget(s, conf)}">${chance(s)}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="note">Outlined: your current plan. Goal grows with inflation for longer horizons.</p></div>

  <div class="card"><h2>Risk level comparison</h2><p class="sub">Your inputs at every risk level. Click a row to use that level.</p>
    <div class="scroll-x"><table class="table levels"><thead><tr><th>Level</th><th class="left">Profile</th><th>P(reach goal)</th><th>Median</th><th>5th percentile</th><th>P(drawdown &gt; ${p.maxfall}%)</th><th>Equity</th></tr></thead>
    <tbody>${rows.map(r => { const lo = quantile(simulate(r.level, p.years, p.initial, p.monthly).w, .05);
      return `<tr class="lvrow${r.level === level ? ' sel' : ''}" data-level="${r.level}"><td><b>${r.level}</b></td>
        <td class="left">${LEVEL_NAMES[r.level]}${r.level === rec.level ? ' <span class="badge good">Suggested</span>' : ''}</td>
        <td><span class="cellchip" style="${vsTarget(r.success, conf)}">${chance(r.success)}</span></td><td>${usd(r.median)}</td><td>${usd(lo)}</td>
        <td><span class="cellchip" style="${r.fallRisk > FALL_LIMIT_CHANCE ? divColor(-Math.min(1, r.fallRisk / .6)) : ''}">${chance(r.fallRisk)}</span></td>
        <td>${pct(SITE.levels[String(r.level)].sleeves.equity, 0)}</td></tr>`; }).join('')}</tbody></table></div></div>

  <div class="card"><h2>Range of outcomes</h2><p class="sub">Risk level ${level}. Median, 5th and 95th percentiles of ${SITE.paths.paths} simulated paths.</p><div id="pfan" class="chart"></div></div>

  <div class="card"><h2>Forward stress scenarios</h2><p class="sub">Your plan at risk level ${level} if the next years resemble past economic regimes.</p>${scenarioTable(scenarioRows(level, p.years, p.initial, p.monthly, target), target)}</div>

  <div class="card"><h2>Implementation</h2><p class="sub">Orders for ${usd(p.initial)} today and ${usd(p.monthly)} each month at risk level ${level}.</p>
    <div id="orders"></div>
    <ol class="steps">
      <li>Use a brokerage account with commission-free ETFs and fractional shares. Fill tax-advantaged accounts (IRA, 401(k) brokerage window) first.</li>
      <li>Buy each ETF by dollar amount ("Buy now").</li>
      <li>Automate the monthly amounts, or direct each month's contribution to the most underweight fund.</li>
      <li>Rebalance annually, or when an asset class drifts more than 5 points from target. Track drift on the Holdings page.</li>
    </ol>
    <div class="actions"><button class="btn primary" id="save-target">Save as my target for Holdings</button><span class="status" id="save-status"></span></div>
    <p class="note">RiskPath does not place trades or connect to a broker. Check fees, taxes and your own situation before investing.</p></div>`;

  $('#orders').innerHTML = holdingsTable(level, p.initial, p.monthly);
  bindHoldingRows($('#orders'));
  const apply = change => { Object.assign(plan, change); for (const [k, v] of Object.entries(change)) { const el = $('#p-' + k); if (el) el.value = v; } updatePlan(); };
  $('#plan-out').querySelectorAll('[data-way]').forEach(b => b.addEventListener('click', () => apply(ways[Number(b.dataset.way)][3])));
  $('#plan-out').querySelectorAll('.hcell').forEach(c => c.addEventListener('click', () => apply({monthly: Number(c.dataset.mo), years: Number(c.dataset.y)})));
  $('#plan-out').querySelectorAll('.lvrow').forEach(r => r.addEventListener('click', () => apply({pick: r.dataset.level})));
  $('#save-target').addEventListener('click', () => saveTarget(level, p, good && safe));
  draw('pfan', fanOption(f, {paid: true, goal: target}), narrow() ? 300 : 340);
}

function saveTarget(level, p, verified) {
  const hs = holdingsOf(level), total = hs.reduce((s, h) => s + h.w, 0);
  const weights = hs.map(h => h.w / total);
  weights[weights.length - 1] = 1 - weights.slice(0, -1).reduce((a, b) => a + b, 0);
  const t = {version: 1, source: 'market', assets: hs.map(h => h.t), weights, dataAsOf: SITE.meta.as_of,
    savedAt: new Date().toISOString(), goal: p.goal, years: p.years, monthly: p.monthly, level, verified};
  try { localStorage.setItem('riskpath.target.v1', JSON.stringify(t)); $('#save-status').innerHTML = 'Saved. <a href="./holdings.html">Open Holdings →</a>'; }
  catch (e) { $('#save-status').textContent = 'Could not save in this browser.'; }
}

// ---------------------------------------------------------------- start
loadSite().then(() => { footer(); route(); }).catch(err => {
  $('#app').innerHTML = `<div class="card"><h2>Could not load the model</h2><p class="status error">${esc(err.message)}</p></div>`;
});
