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
const usd = x => '$' + Math.round(x).toLocaleString('en-US');
const short$ = x => Math.abs(x) >= 1e6 ? '$' + (x / 1e6).toFixed(x >= 1e7 ? 0 : 1) + 'M' : Math.abs(x) >= 1e3 ? '$' + Math.round(x / 1e3) + 'k' : usd(x);
const num = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
function shade(hex, i, n) {           // lighter steps of a sleeve color for its tickers
  const t = n <= 1 ? 0 : (i / (n - 1)) * 0.5;
  const c = [1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16));
  return '#' + c.map(v => Math.round(v + (255 - v) * t).toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- data
let SITE = null, PATHS = null, pathsPromise = null;
const state = {level: 50, amount: 10000, horizon: 10, phase: 'recession', log: false};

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
function holdingsOf(level) {
  const w = SITE.levels[String(level)].weights;
  return SITE.order.filter(t => w[t] > 0).map(t => ({t, w: w[t], ...SITE.tickers[t]}));
}
function fitQuality(r2, t) {
  if (t === 'BIL') return ['Strong', 'good'];
  return r2 >= .8 ? ['Strong', 'good'] : r2 >= .5 ? ['Moderate', 'warn'] : ['Weak', 'bad'];
}
function sunburstOption(level, amount) {
  const hs = holdingsOf(level);
  const data = Object.keys(SITE.sleeves).map(g => ({
    name: SITE.sleeves[g].label, itemStyle: {color: SLEEVE_COLORS[g]},
    children: hs.filter(h => h.sleeve === g).map(h => ({name: h.t, value: h.w, itemStyle: {color: SITE.colors[h.t]}})),
  })).filter(d => d.children.length);
  return {
    tooltip: {...TIP, formatter: p => {
      const v = p.value || p.data.children?.reduce((s, c) => s + c.value, 0) || 0;
      const info = SITE.tickers[p.name];
      return `<b>${esc(p.name)}</b>${info ? '<br>' + esc(info.name) : ''}<br>${pct(v)} · ${usd(v * amount)}`;
    }},
    series: [{type: 'sunburst', radius: ['16%', '94%'], data, sort: null, nodeClick: 'rootToNode',
      itemStyle: {borderColor: '#fff', borderWidth: 2},
      emphasis: {focus: 'ancestor'},
      levels: [{}, {r0: '16%', r: '50%', label: {rotate: 'tangential', fontSize: 11, color: '#fff', fontWeight: 600}},
        {r0: '50%', r: '94%', label: {rotate: 'radial', fontSize: 11, color: '#1d1d1f', minAngle: 6}}]}],
  };
}
function holdingsTable(level, amount, monthly = null) {
  const hs = holdingsOf(level);
  const rows = Object.keys(SITE.sleeves).flatMap(g => hs.filter(h => h.sleeve === g).sort((a, b) => b.w - a.w));
  return `<div class="scroll-x"><table class="table holdings">
    <thead><tr><th>ETF</th><th class="left">What it is</th><th>Weight</th><th>${monthly === null ? 'Amount' : 'Buy now'}</th>${monthly === null ? '' : '<th>Each month</th>'}</tr></thead>
    <tbody>${rows.map(h => `<tr class="hrow" data-ticker="${h.t}" tabindex="0">
      <td><i class="swatch" style="background:${SITE.colors[h.t]}"></i><b>${h.t}</b><div class="tiny">${esc(SITE.sleeves[h.sleeve].label)}</div></td>
      <td class="left"><div>${esc(h.name)}</div><div class="tiny">${esc(h.role)}</div></td>
      <td>${pct(h.w)}<div class="bar"><i style="width:${Math.min(100, h.w / .3 * 100)}%;background:${SITE.colors[h.t]}"></i></div></td>
      <td><b>${usd(h.w * amount)}</b></td>${monthly === null ? '' : `<td>${usd(h.w * monthly)}</td>`}</tr>
      <tr class="detail" data-for="${h.t}" hidden><td colspan="${monthly === null ? 4 : 5}">${tickerDetail(h.t)}</td></tr>`).join('')}
    </tbody></table></div>
    <p class="note">Tap a row for details. Positions under 2% are dropped, so every fund is worth buying.</p>`;
}
function tickerDetail(t) {
  const x = SITE.tickers[t], [q, cls] = fitQuality(x.r2, t);
  const ph = Object.entries(SITE.phase_labels).filter(([k]) => k !== 'all' && x.phases[k])
    .map(([k, label]) => `<span class="chip">${esc(label)} <b class="${x.phases[k].return >= 0 ? 'good' : 'bad'}">${signed(x.phases[k].return, 0)}</b></span>`).join('');
  return `<div class="tdetail"><div><p><b>Holds:</b> ${esc(x.holds)}</p><p><b>Job in the portfolio:</b> ${esc(x.role)}</p>
    <p class="tiny">Model expected return ${pct(x.expected_return)} a year, volatility ${pct(x.volatility)}. Position limit ${pct(x.cap, 0)}.</p></div>
    <div><p><b>Data:</b> real prices since ${esc(x.real_start)}${x.backfilled_share > 0 ? `; earlier months estimated from ${x.factors.map(esc).join(', ')}
      (fit quality <span class="${cls}">${q}</span>, R² ${x.r2.toFixed(2)})` : ''}.</p>
    <p class="tiny">Average yearly return in each economic phase, 1990 to now:</p><div class="chips">${ph}</div></div></div>`;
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
  return `<div class="scroll-x"><table class="table">
    <thead><tr><th>If the future…</th><th>Typical</th><th>Bad case (5%)</th><th>Chance of ending below what you put in</th>${goal ? '<th>Chance of reaching goal</th>' : ''}<th>Typical biggest fall</th></tr></thead>
    <tbody>${rows.map(r => `<tr${r.k === 'history' ? ' class="base"' : ''}><td>${esc(r.label)}</td><td>${usd(r.p50)}</td><td>${usd(r.p5)}</td><td>${chance(r.loss)}</td>
      ${goal ? `<td class="${r.success >= .8 ? 'good' : r.success >= .5 ? 'warn' : 'bad'}">${chance(r.success)}</td>` : ''}<td>${pct(-r.fall, 0)}</td></tr>`).join('')}</tbody></table></div>`;
}
function levelSlider(id, value) {
  return `<label for="${id}">Risk level</label><div class="level"><strong id="${id}-v">${value}</strong><span id="${id}-n">${LEVEL_NAMES[value]}</span></div>
    <input id="${id}" type="range" min="0" max="100" step="10" value="${value}" list="${id}-ticks">
    <div class="ticks"><span>Safer</span><span>More growth</span></div>`;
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
  document.title = 'RiskPath Model: what to buy at each risk level';
  const m = SITE.meta;
  $('#app').innerHTML = `
  <section class="hero"><span class="pill">Model · data to ${esc(m.last)}</span><h1>What to buy, and why.</h1>
    <p>Pick a risk level and an amount. Every chart below updates. Hover or tap any chart for exact numbers; click legend items to hide a line.</p></section>
  <div class="card controls">
    <div>${levelSlider('lvl', state.level)}</div>
    <div><label for="amt">Amount to invest</label><input id="amt" class="money-in" type="number" min="100" step="100" value="${state.amount}"></div>
  </div>
  <div class="kpis" id="kpis"></div>

  <div class="card"><h2>What to buy</h2><p class="sub" id="buy-sub"></p>
    <div class="buy"><div><div id="sun" class="chart"></div><p class="note center">Click a sleeve to zoom in, click the center to zoom out.</p></div><div id="hold"></div></div></div>

  <div class="card"><h2>Where the risk comes from</h2><p class="sub">Money is not risk. A small stake in a volatile fund can carry a big share of the ups and downs, and a hedge can carry negative risk.</p>
    <div id="riskbar" class="chart"></div></div>

  <div class="card"><div class="row-head"><div><h2>How it would have done</h2><p class="sub" id="track-sub"></p></div>
    <div class="segs" id="scale"><button class="seg ${state.log ? '' : 'on'}" data-log="0">Dollars</button><button class="seg ${state.log ? 'on' : ''}" data-log="1">Log scale</button></div></div>
    <div id="growth" class="chart"></div><div id="trackstats"></div></div>

  <div class="card"><h2>Crises</h2><p class="sub">Largest fall inside each crisis, out-of-sample model vs the 60/40. Hover for how long it took to recover.</p><div id="crisis" class="chart"></div></div>

  <div class="card"><h2>Economic phases</h2><p class="sub">Average yearly return of today's mix in the months of each phase since 1990. A month can be in several phases.</p>
    <div id="phasemix" class="chart"></div>
    <h3 class="mt">Which ETFs helped?</h3><p class="sub">Pick a phase. Bars show each ETF's average yearly return in that phase; faded bars are funds this mix does not hold.</p>
    <div class="segs" id="phasepick">${Object.entries(SITE.phase_labels).filter(([k]) => k !== 'all').map(([k, l]) =>
      `<button class="seg ${k === state.phase ? 'on' : ''}" data-phase="${k}">${esc(l)}</button>`).join('')}</div>
    <div id="phasetickers" class="chart"></div></div>

  <div class="card"><div class="row-head"><div><h2>What could happen next</h2><p class="sub" id="fan-sub"></p></div>
    <div class="segs" id="hz">${[1, 3, 5, 10, 20, 30].map(y => `<button class="seg ${y === state.horizon ? 'on' : ''}" data-h="${y}">${y}y</button>`).join('')}</div></div>
    <div id="fan" class="chart"><p class="loading">Loading simulations…</p></div>
    <h3 class="mt">Stress tests</h3><p class="sub">Each row replays real months from one economic phase at the start, then history as usual.</p><div id="scen"></div></div>

  <div class="card"><h2>Method and data</h2>${methodHtml()}</div>`;

  $('#lvl').addEventListener('input', e => { state.level = Number(e.target.value); updateModel(); });
  $('#amt').addEventListener('input', e => { state.amount = num(e.target.value, 0, 1e9, 10000); updateModel(true); });
  $('#scale').addEventListener('click', e => { const b = e.target.closest('[data-log]'); if (!b) return; state.log = b.dataset.log === '1';
    $('#scale').querySelectorAll('.seg').forEach(s => s.classList.toggle('on', s === b)); drawGrowth(); });
  $('#phasepick').addEventListener('click', e => { const b = e.target.closest('[data-phase]'); if (!b) return; state.phase = b.dataset.phase;
    $('#phasepick').querySelectorAll('.seg').forEach(s => s.classList.toggle('on', s === b)); drawPhaseTickers(); });
  $('#hz').addEventListener('click', e => { const b = e.target.closest('[data-h]'); if (!b) return; state.horizon = Number(b.dataset.h);
    $('#hz').querySelectorAll('.seg').forEach(s => s.classList.toggle('on', s === b)); drawForecast(); });
  drawCalibration(); drawFits();
  updateModel();
  loadPaths().then(drawForecast).catch(err => { $('#fan').innerHTML = `<p class="status error">${esc(err.message)}</p>`; });
}

function updateModel(amountOnly = false) {
  const L = SITE.levels[String(state.level)], st = L.track.stats;
  $('#lvl-v').textContent = state.level; $('#lvl-n').textContent = LEVEL_NAMES[state.level];
  const n = Object.keys(L.weights).length;
  $('#kpis').innerHTML = [
    ['Expected return', pct(L.expected_return), 'a year, before inflation'],
    ['Volatility', pct(L.volatility), 'typical yearly swing'],
    ['Worst 12 months', pct(st.worst_12m), 'out-of-sample, since ' + SITE.meta.first_out_of_sample.slice(0, 4)],
    ['ETFs', n, `${pct(L.sleeves.equity, 0)} stocks · ${pct(L.sleeves.rates + L.sleeves.cash, 0)} bonds and cash`],
  ].map(([a, b, c]) => `<div class="kpi"><span>${a}</span><strong>${b}</strong><small>${c}</small></div>`).join('');
  $('#buy-sub').textContent = `${n} ETFs for ${usd(state.amount)} at risk level ${state.level}. Inner ring: sleeves. Outer ring: ETFs.`;
  draw('sun', sunburstOption(state.level, state.amount), narrow() ? 320 : 380);
  $('#hold').innerHTML = holdingsTable(state.level, state.amount);
  bindHoldingRows($('#hold'));
  if (amountOnly) { drawGrowth(); if (PATHS) drawForecast(); return; }
  drawRisk(); drawGrowth(); drawCrises(); drawPhaseMix(); drawPhaseTickers();
  if (PATHS) drawForecast();
}

function drawRisk() {
  const L = SITE.levels[String(state.level)], hs = holdingsOf(state.level).sort((a, b) => a.w - b.w);
  draw('riskbar', {
    grid: {left: 8, right: 24, top: 30, bottom: 8, containLabel: true},
    legend: {top: 0, left: 0, textStyle: {color: '#6e6e73'}},
    tooltip: {...TIP, trigger: 'axis', axisPointer: {type: 'shadow'}, valueFormatter: v => pct(v)},
    xAxis: {type: 'value', ...AXIS, axisLabel: {color: '#6e6e73', formatter: v => Math.round(v * 100) + '%'}},
    yAxis: {type: 'category', data: hs.map(h => h.t), ...AXIS},
    series: [
      {name: 'Share of money', type: 'bar', data: hs.map(h => h.w), itemStyle: {color: '#c7d4e6', borderRadius: [0, 4, 4, 0]}, barGap: '10%'},
      {name: 'Share of risk', type: 'bar', data: hs.map(h => ({value: L.risk_share[h.t], itemStyle: {color: SITE.colors[h.t]}})), itemStyle: {borderRadius: [0, 4, 4, 0]}},
    ],
  }, Math.max(220, hs.length * 44 + 50));
}

function drawGrowth() {
  const L = SITE.levels[String(state.level)], b = SITE.benchmark, d = SITE.track_dates, a = state.amount || 10000;
  $('#track-sub').textContent = `Growth of ${usd(a)} since ${d[0]}. Every quarter the model re-picked risk level ${state.level} using only data it could have seen. 15 bp costs included.`;
  const crisisAreas = [['Dot-com', '2000-04', '2002-10'], ['2008', '2007-11', '2009-02'], ['COVID', '2020-01', '2020-03'], ['2022', '2022-01', '2022-10']]
    .map(([n, s, e]) => [{name: n, xAxis: s}, {xAxis: e}]);
  draw('growth', {
    grid: {left: 8, right: 16, top: 36, bottom: 56, containLabel: true},
    legend: {top: 0, left: 0, textStyle: {color: '#6e6e73'}},
    tooltip: {...TIP, trigger: 'axis', valueFormatter: v => usd(v)},
    dataZoom: [{type: 'inside'}, {type: 'slider', height: 22, bottom: 8, borderColor: '#e6e6eb', fillerColor: '#257de018', handleStyle: {color: '#257de0'}}],
    xAxis: {type: 'category', data: d, boundaryGap: false, ...AXIS},
    yAxis: {type: state.log ? 'log' : 'value', scale: true, ...AXIS, axisLabel: {color: '#6e6e73', formatter: short$}},
    series: [
      {name: `Risk level ${state.level}`, type: 'line', data: L.track.nav.map(v => v * a), symbol: 'none', lineStyle: {width: 2.5, color: MODEL_COLOR}, itemStyle: {color: MODEL_COLOR},
        markArea: {silent: true, itemStyle: {color: '#f2f2f5'}, label: {color: '#86868b', fontSize: 10}, data: crisisAreas}},
      {name: b.name, type: 'line', data: b.nav.map(v => v * a), symbol: 'none', lineStyle: {width: 1.5, color: BENCH_COLOR}, itemStyle: {color: BENCH_COLOR}},
    ],
  }, narrow() ? 300 : 380);
  const rows = [[`Risk level ${state.level}`, L.track.stats, L.track.avg_stocks], [b.name, b.stats, .6]];
  $('#trackstats').innerHTML = `<div class="scroll-x"><table class="table"><thead><tr><th></th><th>Return a year</th><th>Volatility</th><th>Sharpe</th><th>Biggest fall</th><th>Worst 12 months</th><th>Avg in stocks</th></tr></thead>
    <tbody>${rows.map(([n, s, k]) => `<tr><td>${esc(n)}</td><td>${pct(s.cagr)}</td><td>${pct(s.vol)}</td><td>${s.sharpe.toFixed(2)}</td><td>${pct(s.max_drawdown)}</td><td>${pct(s.worst_12m)}</td><td>${pct(k, 0)}</td></tr>`).join('')}</tbody></table></div>
    <p class="note">Before each ETF launched, its returns are estimated, so early years of this test lean on estimates. Gray bands mark crises.</p>`;
}

function drawCrises() {
  const L = SITE.levels[String(state.level)], b = SITE.benchmark;
  const names = L.track.crises.map(c => c.name);
  const rec = m => m === null ? 'not yet recovered' : `${m} months to recover`;
  draw('crisis', {
    grid: {left: 8, right: 16, top: 30, bottom: 8, containLabel: true},
    legend: {top: 0, left: 0, textStyle: {color: '#6e6e73'}},
    tooltip: {...TIP, trigger: 'axis', axisPointer: {type: 'shadow'}, formatter: ps => {
      const i = ps[0].dataIndex, m = L.track.crises[i], x = b.crises[i];
      return `<b>${esc(names[i])}</b><br>Risk level ${state.level}: ${pct(m.fall)} (low ${m.low}, ${rec(m.recovery_months)})<br>${esc(b.name)}: ${pct(x.fall)} (low ${x.low}, ${rec(x.recovery_months)})`;
    }},
    xAxis: {type: 'category', data: names, ...AXIS},
    yAxis: {type: 'value', max: 0, ...AXIS, axisLabel: {color: '#6e6e73', formatter: v => Math.round(v * 100) + '%'}},
    series: [
      {name: `Risk level ${state.level}`, type: 'bar', data: L.track.crises.map(c => c.fall), itemStyle: {color: MODEL_COLOR, borderRadius: [0, 0, 4, 4]},
        label: {show: true, position: 'bottom', formatter: p => pct(p.value, 0), color: '#424245', fontSize: 11}},
      {name: b.name, type: 'bar', data: b.crises.map(c => c.fall), itemStyle: {color: BENCH_COLOR, borderRadius: [0, 0, 4, 4]},
        label: {show: true, position: 'bottom', formatter: p => pct(p.value, 0), color: '#424245', fontSize: 11}},
    ],
  }, 300);
}

function drawPhaseMix() {
  const L = SITE.levels[String(state.level)], b = SITE.benchmark;
  const keys = Object.keys(SITE.phase_labels);
  const label = k => `${SITE.phase_labels[k]}\n${SITE.phase_months[k]} mo`;
  draw('phasemix', {
    grid: {left: 8, right: 16, top: 30, bottom: 8, containLabel: true},
    legend: {top: 0, left: 0, textStyle: {color: '#6e6e73'}},
    tooltip: {...TIP, trigger: 'axis', axisPointer: {type: 'shadow'}, formatter: ps => {
      const k = keys[ps[0].dataIndex], m = L.phases[k], x = b.phases[k];
      return `<b>${esc(SITE.phase_labels[k])}</b> (${SITE.phase_months[k]} months)<br>Risk level ${state.level}: ${signed(m.return)} a year, volatility ${pct(m.vol)}, worst month ${pct(m.worst_month)}<br>${esc(b.name)}: ${signed(x.return)} a year, worst month ${pct(x.worst_month)}`;
    }},
    xAxis: {type: 'category', data: keys.map(label), ...AXIS, axisLabel: {color: '#6e6e73', interval: 0, fontSize: narrow() ? 9 : 11}},
    yAxis: {type: 'value', ...AXIS, axisLabel: {color: '#6e6e73', formatter: v => Math.round(v * 100) + '%'}},
    series: [
      {name: `Risk level ${state.level}`, type: 'bar', data: keys.map(k => L.phases[k]?.return ?? null), itemStyle: {color: MODEL_COLOR, borderRadius: 4}},
      {name: b.name, type: 'bar', data: keys.map(k => b.phases[k]?.return ?? null), itemStyle: {color: BENCH_COLOR, borderRadius: 4}},
    ],
  }, 300);
}

function drawPhaseTickers() {
  const held = SITE.levels[String(state.level)].weights, k = state.phase;
  const rows = SITE.order.filter(t => SITE.tickers[t].phases[k]).map(t => ({t, v: SITE.tickers[t].phases[k].return, vol: SITE.tickers[t].phases[k].vol}))
    .sort((a, b) => a.v - b.v);
  draw('phasetickers', {
    grid: {left: 8, right: 40, top: 8, bottom: 8, containLabel: true},
    tooltip: {...TIP, trigger: 'item', formatter: p => {
      const r = rows[p.dataIndex], x = SITE.tickers[r.t];
      return `<b>${r.t}</b> · ${esc(x.name)}<br>${esc(SITE.phase_labels[k])}: ${signed(r.v)} a year, volatility ${pct(r.vol)}<br>${held[r.t] ? 'In this mix: ' + pct(held[r.t]) : 'Not in this mix'}`;
    }},
    xAxis: {type: 'value', ...AXIS, axisLabel: {color: '#6e6e73', formatter: v => Math.round(v * 100) + '%'}},
    yAxis: {type: 'category', data: rows.map(r => r.t), ...AXIS, axisLabel: {color: '#424245', fontSize: 11,
      formatter: t => held[t] ? `{b|${t}}` : t, rich: {b: {fontWeight: 700, color: '#1d1d1f'}}}},
    series: [{type: 'bar', data: rows.map(r => ({value: r.v, itemStyle: {color: SITE.colors[r.t], opacity: held[r.t] ? 1 : .3,
      borderRadius: r.v >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4]}})), barWidth: '62%',
      label: {show: true, position: 'right', formatter: p => held[rows[p.dataIndex].t] ? pct(held[rows[p.dataIndex].t], 0) + ' held' : '', color: '#6e6e73', fontSize: 10}}],
  }, rows.length * 22 + 30);
}

function drawForecast() {
  if (!PATHS || !$('#fan')) return;
  const a = state.amount || 10000, f = fan(state.level, state.horizon, a, 0);
  const T = state.horizon, end = f.p50.length - 1;
  $('#fan-sub').textContent = `${usd(a)} invested today at risk level ${state.level}, no further saving. After ${T} year${T > 1 ? 's' : ''}: typically ${usd(f.p50[end])}; 1 in 20 futures end below ${usd(f.p5[end])}.`;
  draw('fan', fanOption(f), narrow() ? 300 : 360);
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

function updatePlan() {
  if (!PATHS) return;
  const p = {...plan, initial: num(plan.initial, 0, 1e9, 0), monthly: num(plan.monthly, 0, 1e7, 0), goal: num(plan.goal, 1, 1e10, 1),
    years: Math.round(num(plan.years, 1, 30, 10)), inflation: num(plan.inflation, 0, 10, 2.5), maxfall: num(plan.maxfall, 5, 60, 25),
    confidence: num(plan.confidence, 50, 95, 80)};
  const q = new URLSearchParams({view: 'plan', ...Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, String(v)]))});
  history.replaceState(null, '', '?' + q);
  const {target, rows} = evaluateLevels(p), rec = choose(rows, p);
  const level = p.pick === 'auto' ? rec.level : Number(p.pick), row = rows.find(r => r.level === level);
  const good = row.success >= p.confidence / 100, safe = row.fallRisk <= FALL_LIMIT_CHANCE;
  const head = good && safe ? `<span class="good">On track.</span> ${chance(row.success)} chance of reaching your goal.`
    : good ? `<span class="warn">Reachable, but bumpy.</span> ${chance(row.success)} chance, with a ${chance(row.fallRisk)} chance of a fall bigger than ${p.maxfall}%.`
    : `<span class="bad">Not there yet.</span> ${chance(row.success)} chance of reaching your goal.`;
  const reason = p.pick !== 'auto' ? 'You picked this level.' : rec.why === 'meets' ? `The safest level that reaches your goal with at least ${p.confidence}% confidence while keeping a fall bigger than ${p.maxfall}% unlikely (${Math.round(FALL_LIMIT_CHANCE * 100)}% chance or less).`
    : rec.why === 'best' ? `No level reaches ${p.confidence}% confidence within your fall limit, so this is the level with the best odds that stays within it.`
    : `Every level has more than a ${Math.round(FALL_LIMIT_CHANCE * 100)}% chance of a fall bigger than ${p.maxfall}%, so this is the safest one. Consider a longer horizon or a higher fall limit.`;
  const f = fan(level, p.years, p.initial, p.monthly), paid = p.initial + p.monthly * 12 * p.years;

  const ways = [];
  if (!good) {
    const m = neededMonthly(level, p, target), y = neededYears(level, p);
    const better = rows.filter(r => r.success >= p.confidence / 100);
    if (m !== null) ways.push(['Save more', usd(m) + ' a month', `instead of ${usd(p.monthly)}, at risk level ${level}.`, {monthly: m}]);
    if (y !== null) ways.push(['Give it longer', y + ' years', `instead of ${p.years}, saving the same.`, {years: y}]);
    if (better.length) ways.push(['Take more risk', 'Level ' + better[0].level, `${chance(better[0].fallRisk)} chance of a fall over ${p.maxfall}%.`, {pick: String(better[0].level)}]);
    if (!ways.length) ways.push(['Lower the goal', usd(row.median / Math.pow(1 + p.inflation / 100, p.years)), 'is the typical outcome in today\'s money.', {goal: Math.round(row.median / Math.pow(1 + p.inflation / 100, p.years) / 1000) * 1000}]);
  }

  $('#plan-out').innerHTML = `
  <div class="card verdict"><span class="pill">Risk level ${level} · ${LEVEL_NAMES[level]}</span><h2>${head}</h2>
    <p class="sub">${esc(reason)}</p>
    <div class="pair"><div><small>Goal in future dollars</small><div class="big">${usd(target)}</div><small>${usd(p.goal)} today, ${p.inflation}% inflation</small></div>
      <div><small>Typical outcome</small><div class="big">${usd(row.median)}</div><small>You put in ${usd(paid)}</small></div></div>
    ${ways.length ? `<h3 class="mt">Ways to get to ${p.confidence}%</h3><div class="ways">${ways.map((w, i) => `<div class="way"><span class="tag">${w[0]}</span><strong>${w[1]}</strong><p>${esc(w[2])}</p>
      <button class="btn secondary" data-way="${i}">Try this</button></div>`).join('')}</div>` : ''}</div>

  <div class="card"><h2>Your odds at every risk level</h2><p class="sub">Click a bar to pick that level. Blue: chance of reaching the goal. Gray: chance of a fall bigger than ${p.maxfall}% along the way.</p>
    <div id="levels" class="chart"></div></div>

  <div class="card"><h2>Range of outcomes</h2><p class="sub">Risk level ${level}. Half of the futures end above the blue line; 1 in 20 ends below the lower edge.</p><div id="pfan" class="chart"></div></div>

  <div class="card"><h2>What if I save a different amount?</h2><p class="sub">Chance of reaching ${usd(p.goal)} (today's money) at risk level ${level}, by monthly saving and horizon.</p><div id="whatif" class="chart"></div></div>

  <div class="card"><h2>Stress tests</h2><p class="sub">Your plan at risk level ${level} if the next years look like past economic phases.</p>${scenarioTable(scenarioRows(level, p.years, p.initial, p.monthly, target), target)}</div>

  <div class="card"><h2>How to buy it</h2><p class="sub">Orders for ${usd(p.initial)} today and ${usd(p.monthly)} every month at risk level ${level}.</p>
    <div id="orders"></div>
    <ol class="steps">
      <li>Open a brokerage account that offers commission-free ETFs and fractional shares (most large US brokers do). Use a tax-advantaged account (IRA, 401(k) brokerage window) first if you have room.</li>
      <li>Buy each ETF by ticker for the dollar amount in "Buy now". With fractional shares you can buy exact dollar amounts.</li>
      <li>Set up an automatic monthly investment with the "Each month" amounts, or put the whole monthly amount into the fund that is furthest below its weight.</li>
      <li>Once a year, or when a sleeve drifts more than 5 points from its target, rebalance back to the weights. Use the Holdings page to check drift.</li>
    </ol>
    <div class="actions"><button class="btn primary" id="save-target">Save as my target for Holdings</button><span class="status" id="save-status"></span></div>
    <p class="note">RiskPath does not place trades or connect to a broker. Check each fund's fees, taxes and your own situation before investing.</p></div>`;

  $('#orders').innerHTML = holdingsTable(level, p.initial, p.monthly);
  bindHoldingRows($('#orders'));
  $('#plan-out').querySelectorAll('[data-way]').forEach(b => b.addEventListener('click', () => {
    const change = ways[Number(b.dataset.way)][3];
    Object.assign(plan, change);
    for (const [k, v] of Object.entries(change)) { const el = $('#p-' + k); if (el) el.value = v; }
    updatePlan();
  }));
  $('#save-target').addEventListener('click', () => saveTarget(level, p, good && safe));

  const levels = rows.map(r => r.level);
  draw('levels', {
    grid: {left: 8, right: 16, top: 30, bottom: 26, containLabel: true},
    legend: {top: 0, left: 0, textStyle: {color: '#6e6e73'}},
    tooltip: {...TIP, trigger: 'axis', axisPointer: {type: 'shadow'}, formatter: ps => {
      const r = rows[ps[0].dataIndex];
      return `<b>Risk level ${r.level}</b> · ${LEVEL_NAMES[r.level]}<br>Chance of reaching goal: <b>${chance(r.success)}</b><br>Chance of a fall over ${p.maxfall}%: ${chance(r.fallRisk)}<br>Typical outcome: ${usd(r.median)}`;
    }},
    xAxis: {type: 'category', data: levels.map(String), name: 'Risk level', nameLocation: 'middle', nameGap: 26, ...AXIS},
    yAxis: {type: 'value', max: 1, ...AXIS, axisLabel: {color: '#6e6e73', formatter: v => Math.round(v * 100) + '%'}},
    series: [
      {name: 'Reach goal', type: 'bar', data: rows.map(r => ({value: r.success, itemStyle: {color: r.level === level ? '#0a4fa3' : '#257de0', opacity: r.fallRisk > FALL_LIMIT_CHANCE ? .45 : 1}})),
        itemStyle: {borderRadius: [4, 4, 0, 0]}, markLine: {symbol: 'none', silent: true, lineStyle: {color: '#167a53'}, label: {formatter: p.confidence + '%', color: '#167a53', position: 'insideEndTop'}, data: [{yAxis: p.confidence / 100}]}},
      {name: `Fall over ${p.maxfall}%`, type: 'bar', data: rows.map(r => r.fallRisk), itemStyle: {color: '#c9c9ce', borderRadius: [4, 4, 0, 0]}},
    ],
  }, 300)?.on('click', e => { plan.pick = String(levels[e.dataIndex]); $('#p-pick').value = plan.pick; updatePlan(); });

  draw('pfan', fanOption(f, {paid: true, goal: target}), narrow() ? 300 : 360);

  const top = Math.max(1000, Math.ceil(Math.max(p.monthly * 2.5, 500) / 100) * 100), xs = Array.from({length: 21}, (_, i) => Math.round(top * i / 20));
  const horizons = [...new Set([Math.max(1, p.years - 5), p.years, Math.min(30, p.years + 5)])];
  draw('whatif', {
    grid: {left: 8, right: 16, top: 30, bottom: 26, containLabel: true},
    legend: {top: 0, left: 0, textStyle: {color: '#6e6e73'}},
    tooltip: {...TIP, trigger: 'axis', valueFormatter: v => chance(v), axisPointer: {type: 'line'}},
    xAxis: {type: 'category', data: xs.map(x => usd(x)), name: 'Monthly saving', nameLocation: 'middle', nameGap: 28, boundaryGap: false, ...AXIS},
    yAxis: {type: 'value', max: 1, ...AXIS, axisLabel: {color: '#6e6e73', formatter: v => Math.round(v * 100) + '%'}},
    series: horizons.map((y, i) => ({name: `${y} years`, type: 'line', smooth: true, symbol: 'circle', symbolSize: 5, showSymbol: false,
      lineStyle: {width: y === p.years ? 3 : 1.5, color: ['#9ab7dd', '#257de0', '#0a4fa3'][horizons.length === 1 ? 1 : i]},
      itemStyle: {color: ['#9ab7dd', '#257de0', '#0a4fa3'][horizons.length === 1 ? 1 : i]},
      data: xs.map(x => successAt(level, y, p.initial, x, p.goal * Math.pow(1 + p.inflation / 100, y))),
      markLine: y === p.years ? {symbol: 'none', silent: true, lineStyle: {color: '#167a53'}, label: {formatter: p.confidence + '%', color: '#167a53', position: 'insideEndTop'}, data: [{yAxis: p.confidence / 100}]} : undefined})),
  }, 300);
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
