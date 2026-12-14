// RiskPath front end: Overview, Plan, Model and Compare (institutions vs our rule). Four planner models share one risk budget per level:
//   core         v3: US stocks (VTI) and 10-year Treasuries (IEF), trend and risk rules, T-bills (BIL) otherwise
//   diversified  v4: VTI, VEA, IEF, TLT, GLD in equal risk, trend rule on each, inflation and fragility overlays
//   parity       the same five assets in equal risk, always held
//   classic      L% VTI and the rest IEF, no model
// Precomputed files (riskpath_quant/asset_site.py and models_site.py):
//   data/site.json + paths.bin                   core
//   data/models/<id>.json + <id>.paths.bin        the others
//   data/compare.json                             every model on common dates since 1977
// Plan results for any input are computed here in JavaScript, instantly. No raw prices ship.
'use strict';

const REPO = 'https://github.com/Caydenwan/RiskPath-Institutional';
const SLEEVE_COLORS = {equity: '#257de0', intl: '#6a4ce2', rates: '#00b894', gold: '#d9a21b', cash: '#a1a1a6'};
const MODELS = [['core', 'Core trend'], ['diversified', 'Diversified trend'], ['parity', 'Risk parity'], ['classic', 'Classic mix']];
const MODEL_ABOUT = {
  core: 'US stocks (VTI) and 10-year Treasuries (IEF), a trend rule on each, and a risk budget. 3 funds. Best record at the same risk.',
  diversified: 'Five asset classes (VTI, VEA, IEF, TLT, GLD) in equal risk, a trend rule on each, inflation and fragility overlays. 6 funds.',
  parity: 'The same five assets in equal risk, scaled to the risk budget and always held. No trend rule. 6 funds.',
  classic: 'L% US stocks and the rest in 10-year Treasuries, rebalanced monthly. No model: the benchmark. 2 funds.',
};
const COMPARE_COLORS = {core: '#257de0', diversified: '#6a4ce2', parity: '#d9a21b', classic: '#9a9aa0', global: '#1d1d1f'};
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
let SITE = null, PATHS = null, pathsPromise = null, COMPARE = null, LAB = null;
const CACHE = {};
const state = {level: 60, amount: 100000, horizon: 10, bench: 'level', log: true, model: 'core', period: 'holdout', cmode: 'lab', lper: 'holdout', lview: 'ret', lpick: 'blackrock_60', ltarget: '9', lvariants: false};

async function loadSite(model = state.model) {
  if (!CACHE[model]) {
    const url = model === 'core' ? './data/site.json' : `./data/models/${model}.json`;
    const res = await fetch(url, {cache: 'no-cache'});
    if (!res.ok) throw Error('Could not load ' + url);
    const site = await res.json();
    site.colors = {};
    const bySleeve = {};
    for (const t of site.order) (bySleeve[site.tickers[t].sleeve] ||= []).push(t);
    for (const [g, ts] of Object.entries(bySleeve)) ts.forEach((t, i) => { site.colors[t] = shade(SLEEVE_COLORS[g] || '#888888', i, ts.length + 1); });
    CACHE[model] = {site, paths: null, promise: null};
  }
  state.model = model;
  SITE = CACHE[model].site; PATHS = CACHE[model].paths; pathsPromise = CACHE[model].promise;
}
async function loadCompare() {
  if (!COMPARE) {
    const res = await fetch('./data/compare.json', {cache: 'no-cache'});
    if (!res.ok) throw Error('Could not load data/compare.json');
    COMPARE = await res.json();
  }
  return COMPARE;
}
async function loadLab() {
  if (!LAB) {
    const res = await fetch('./data/lab.json', {cache: 'no-cache'});
    if (!res.ok) throw Error('Could not load data/lab.json');
    LAB = await res.json();
  }
  return LAB;
}
const isCore = () => (SITE.meta.model || 'v3') === 'v3' || SITE.meta.model === 'core';
const modelName = () => SITE.meta.model_name || 'Core trend';
const stocksOf = L => (L.sleeves.equity || 0) + (L.sleeves.intl || 0);
function loadPaths() {
  const model = state.model, file = SITE.paths.file ? './data/' + SITE.paths.file : './data/paths.bin';
  if (!pathsPromise) pathsPromise = CACHE[model].promise = fetch(file).then(r => {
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
    if (off !== buf.byteLength) throw Error('Simulated paths file does not match its model file');
    CACHE[model].paths = out;
    if (state.model === model) PATHS = out;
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
  $('#foot').innerHTML = `Monthly index data to ${m.last} from the Ken French Data Library, FRED (daily Treasury yields), the World Bank and GLD (gold); the Compare page uses fund prices from Yahoo Finance.
    Nothing is backfilled or simulated in the track record. For education and research, not investment advice.
    <a href="${REPO}" target="_blank" rel="noopener">Source code and method</a>.`;
}
async function route() {
  const q = new URLSearchParams(location.search), v = q.get('view') || 'overview';
  const view = {portfolio: 'plan', research: 'model'}[v] || v;
  const want = MODELS.some(([k]) => k === q.get('model')) ? q.get('model') : (view === 'overview' ? 'core' : state.model);
  for (const c of charts.values()) c.dispose();
  charts.clear();
  setNav(view);
  try { await loadSite(want); } catch (err) { $('#app').innerHTML = `<div class="card"><p class="status error">${esc(err.message)}</p></div>`; return; }
  if (view === 'plan') renderPlan();
  else if (view === 'model') renderModel();
  else if (view === 'compare') renderCompare();
  else renderOverview();
  window.scrollTo(0, 0);
}
function modelPicker(view) {
  return `<div class="card model-pick"><label>Model</label>${segs('mdl', MODELS, state.model)}
    <p class="sub" id="mdl-about">${esc(MODEL_ABOUT[state.model])} <a data-nav href="./?view=compare">Compare with BlackRock, Vanguard, Yale →</a></p></div>`;
}
function bindModelPicker(view) {
  bindSegs('mdl', v => {
    const q = new URLSearchParams(location.search); q.set('view', view); q.set('model', v);
    history.replaceState(null, '', '?' + q); route();
  });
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
const LV = level => SITE.levels[String(level)];
const bench = (level = state.level) => state.bench === 'classic' ? SITE.benchmark : LV(level).bench;
const benchShort = (level = state.level) => state.bench === 'classic' ? '60/40' : `${level}/${100 - level} static`;
function holdingsOf(level, all = false) {
  const L = LV(level);
  return SITE.order.filter(t => all || (L.weights[t] || 0) > 0)
    .map(t => ({t, w: L.weights[t] || 0, policy: L.policy[t] || 0, risk: L.risk_share[t] ?? 0, ...SITE.tickers[t]}));
}
function sleeveSummary(level) {
  return holdingsOf(level, true).map(h => ({g: h.sleeve, label: SITE.sleeves[h.sleeve].label, w: h.w, policy: h.policy, risk: h.risk, t: h.t}));
}
function trendBadge(level, t) {
  if (SITE.meta.trend === false) return t === 'BIL' ? `<span class="badge">Cash</span>` : `<span class="badge">Always held</span>`;
  const on = LV(level).signal.trend_on[t];
  if (on === undefined) return `<span class="badge">Cash</span>`;
  return on ? `<span class="badge good">Uptrend · held</span>` : `<span class="badge bad">Downtrend · paused</span>`;
}
// Probability vs a target: blue at or above, red below, softer as it gets closer.
const vsTarget = (s, conf) => divColor(s >= conf ? .25 + .6 * (s - conf) / Math.max(1 - conf, .05) : -.75 * Math.min(1, (conf - s) / conf));
// Diverging fill: red below, gray at zero, blue above. t in [-1, 1].
function divColor(t) {
  const a = Math.min(1, Math.abs(t)), g = [239, 239, 239], hi = t >= 0 ? [27, 100, 190] : [208, 57, 58];
  const c = g.map((v, i) => Math.round(v + (hi[i] - v) * a));
  return `background:rgb(${c.join(',')});color:${a > .55 ? '#fff' : '#1d1d1f'}`;
}
const dataBadge = () => `<span class="badge good">Real index data since ${esc(SITE.meta.data_first.slice(0, 4))}</span>`;
// Factsheet-style holdings table.
function holdingsTable(level, amount, monthly = null) {
  const buy = monthly !== null, hs = holdingsOf(level, !buy), cols = buy ? 6 : 8;
  return `<div class="scroll-x"><table class="table fact">
    <thead><tr><th>Ticker</th><th class="left">Fund</th><th>This month</th><th>${buy ? 'Buy now' : 'Amount'}</th>${buy ? '<th>Each month</th>' : '<th>Policy</th><th>Risk share</th><th class="left">Signal</th>'}<th class="left">Data</th></tr></thead>
    <tbody>${hs.map(h => `<tr class="hrow" data-ticker="${h.t}" tabindex="0"><td><i class="swatch" style="background:${SITE.colors[h.t]}"></i><b>${h.t}</b></td>
        <td class="left"><div>${esc(h.name)}</div><div class="tiny">${esc(h.role)}</div></td>
        <td><b>${pct(h.w)}</b></td><td>${usd(h.w * amount)}</td>${buy ? `<td>${usd(h.w * monthly)}</td>` : `<td>${pct(h.policy, 0)}</td><td>${pct(h.risk)}</td><td class="left">${trendBadge(level, h.t)}</td>`}
        <td class="left">${dataBadge()}</td></tr>
        <tr class="detail" data-for="${h.t}" hidden><td colspan="${cols}">${tickerDetail(h.t)}</td></tr>`).join('')}
      <tr class="total"><td colspan="2">Total</td><td>100%</td><td>${usd(amount)}</td>${buy ? `<td>${usd(monthly)}</td>` : '<td>100%</td><td>100%</td><td></td>'}<td></td></tr>
    </tbody></table></div>
    <p class="note">Click a row for what the fund holds and how its asset class did in each economic regime. Policy is the level's
    benchmark: its static stock/Treasury split. "This month" is what the model holds after its rules.</p>`;
}
function tickerDetail(t) {
  const x = SITE.tickers[t];
  const ph = Object.entries(SITE.phase_labels).filter(([k]) => k !== 'all' && x.phases[k])
    .map(([k, label]) => `<span class="chip">${esc(label)} <b class="${x.phases[k].return >= 0 ? 'pos' : 'neg'}">${signed(x.phases[k].return, 0)}</b></span>`).join('');
  return `<div class="tdetail"><div><p><b>Holds:</b> ${esc(x.holds)}</p><p><b>Role:</b> ${esc(x.role)}</p>
    <p class="tiny">Asset class since ${SITE.meta.first.slice(0, 4)}: ${pct(x.history_return)} a year, volatility ${pct(x.volatility)}.</p></div>
    <div><p><b>History used:</b> ${esc(x.source)}.</p>
    <p class="tiny">Average yearly return of the asset class by regime, ${SITE.meta.first.slice(0, 4)} to now</p><div class="chips">${ph}</div></div></div>`;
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
function periodRowFor(name, level) {
  const R = SITE.research;
  if (isCore()) return R.periods[name].table.find(r => r.level === level);
  if (R.kind === 'v4') return R.periods[name].find(r => r.level === level);
  if (!COMPARE) return null;
  const c = COMPARE.levels[String(level)], m = c[state.model]?.[name], b = c.classic?.[name];
  if (!m || !b) return null;
  return {m_cagr: m.cagr, b_cagr: b.cagr, m_vol: m.vol, b_vol: b.vol, m_sharpe: m.sharpe, b_sharpe: b.sharpe, m_max_drawdown: m.max_drawdown, b_max_drawdown: b.max_drawdown};
}
function periodRow(name, level) {
  const t = SITE.research.periods[name].table.find(r => r.level === level);
  return t;
}
function fillOverviewLab() {
  loadLab().then(L => {
    const el = $('#ov-lab-kpis'); if (!el) return;
    const M = L.stats.holdout.matched, ids = L.institutions.map(x => x.id), n = ids.length;
    const fall = ids.filter(i => M[i].ours.max_drawdown > M[i].inst.max_drawdown).length;
    const ret = ids.filter(i => M[i].ours.cagr > M[i].inst.cagr).length;
    const sig = ids.filter(i => M[i].ours.sharpe > M[i].inst.sharpe && M[i].p_sharpe < 0.10).length;
    const gaps = ids.map(i => M[i].ours.max_drawdown - M[i].inst.max_drawdown);
    el.innerHTML = `<div class="kpi"><span>Smaller biggest fall</span><strong>${fall} of ${n}</strong><small>by ${(100 * Math.min(...gaps)).toFixed(1)} to ${(100 * Math.max(...gaps)).toFixed(1)} points</small></div>
      <div class="kpi"><span>Higher return</span><strong>${ret} of ${n}</strong><small>at the same or lower volatility</small></div>
      <div class="kpi"><span>Statistically clear Sharpe win</span><strong>${sig} of ${n}</strong><small>p below 0.10, as the protocol requires</small></div>`;
  }).catch(() => { const s = $('#ov-lab'); if (s) s.remove(); });
}
function renderOverview() {
  document.title = 'RiskPath: stocks, Treasuries and a risk budget sized for your goal';
  setTimeout(fillOverviewLab, 0);
  const m = SITE.meta, R = SITE.research;
  const rows = [40, 60, 80].map(l => ({l, h: periodRow('holdout', l), f: periodRow('full', l)}));
  const cal = SITE.calibration, misses = cal.filter(c => c.below || c.above);
  const pv = R.periods.holdout.p_value;
  $('#app').innerHTML = `
  <section class="hero"><span class="pill">Real index data since ${m.data_first.slice(0, 4)} · nothing backfilled · updated monthly</span>
    <h1>The risk budget of a stock/bond mix.<br>A fraction of the falls.</h1>
    <p>RiskPath gives each risk level a risk budget: the long-run volatility of a plain stock/Treasury mix. The default Core model spends that
    budget on US stocks (VTI) and 10-year Treasuries (IEF), steps into T-bills (BIL) when an asset's trend breaks, and holds less when
    markets turn rough. Rules were fixed on 1965-1999 and tested untouched on 2000 to today. Three other models, including a six-fund diversified one, spend the same budget differently.</p>
    <div class="cta"><a class="btn primary" data-nav href="./?view=plan">Plan my goal</a><a class="btn secondary" data-nav href="./?view=compare">Compare with BlackRock and Vanguard</a></div></section>

  <section class="section"><h2>Four models, one risk budget</h2><p class="sub">Each risk level has the same risk budget in every model. The models differ in what they hold and which rules they follow. Pick one in Plan or Model, or see them side by side.</p>
    <div class="grid2">${MODELS.map(([k, name]) => `<a class="card tool" data-nav href="./?view=model&model=${k}"><span class="tag">${k === 'core' ? 'Default' : k === 'diversified' ? '6 funds' : k === 'parity' ? '6 funds, no signals' : 'Benchmark'}</span>
      <h3>${esc(name)}</h3><p>${esc(MODEL_ABOUT[k])}</p><em>Open →</em></a>`).join('')}</div>
    <p class="note"><a data-nav href="./?view=compare">Side-by-side comparison, and how RiskPath got here →</a></p></section>

  <section class="section" id="ov-lab"><h2>Against BlackRock, Vanguard and Yale</h2>
    <p class="sub">A separate test: the same trend and risk-budget idea on 13 asset classes, against real BlackRock and Vanguard allocation funds and the public Yale and All Weather recipes, at the same risk, 2013 to today. Rules frozen on 2000-2012 first.</p>
    <div class="kpis" id="ov-lab-kpis"><div class="kpi"><span>Loading…</span><strong>–</strong></div></div>
    <p class="note"><a data-nav href="./?view=compare">See the chart, the head-to-head table and what each one holds →</a></p></section>

  <section class="section"><h2>The Core model's holdout test: 2000 to ${esc(m.last)}</h2>
    <p class="sub">Nothing about the model was chosen with these years. Each row compares a risk level with its own static stock/Treasury mix, costs included.</p>
    <div class="card"><div class="scroll-x"><table class="table"><thead><tr><th>Risk level</th><th>Return a year</th><th>Benchmark</th><th>Volatility</th><th>Benchmark</th><th>Sharpe</th><th>Benchmark</th><th>Biggest fall</th><th>Benchmark</th></tr></thead>
      <tbody>${rows.map(({l, h}) => `<tr><td><b>${l}</b> <span class="tiny">vs ${l}/${100 - l}</span></td><td>${pct(h.m_cagr)}</td><td class="muted">${pct(h.b_cagr)}</td>
        <td>${pct(h.m_vol)}</td><td class="muted">${pct(h.b_vol)}</td><td><b class="pos">${h.m_sharpe.toFixed(2)}</b></td><td class="muted">${h.b_sharpe.toFixed(2)}</td>
        <td><b class="pos">${pct(h.m_max_drawdown)}</b></td><td class="muted">${pct(h.b_max_drawdown)}</td></tr>`).join('')}</tbody></table></div>
      <p class="note">Honest reading: about the same return with less risk, so a higher Sharpe ratio and much smaller falls. The Sharpe gain is
      not statistically significant on its own (bootstrap p = ${[40, 60, 80].map(l => pv[l].toFixed(2)).join(', ')}); the drawdown gap is the robust part.
      2015 to 2024 was the model's weak decade: quick rebounds after short sell-offs cost it return. Details and every variant tried are on the Model page.</p></div>
  </section>

  <div class="grid3 section">
    <a class="card tool" data-nav href="./?view=plan"><span class="tag">1 · Plan</span><h3>Will I get there?</h3>
      <p>Your chance of reaching the goal at every risk level, the level we suggest, and what to change if the odds are low.</p><em>Open Plan →</em></a>
    <a class="card tool" data-nav href="./?view=model"><span class="tag">2 · Model</span><h3>What do I hold this month?</h3>
      <p>Each fund, its weight, the dollars for your amount, why it is held or paused, and the full research record.</p><em>Open Model →</em></a>
    <a class="card tool" href="./holdings.html"><span class="tag">3 · Holdings</span><h3>Am I still on track?</h3>
      <p>Enter what you own and see how far it has drifted from your saved target. Stays in your browser.</p><em>Open Holdings →</em></a>
  </div>

  <section class="section"><h2>How the model works</h2><p class="sub">Four rules, each fixed in advance, recomputed every month from public data.</p>
    <div class="grid2">
      <div class="card"><span class="step">1</span><h3>Real history, ${m.data_first.slice(0, 4)} on</h3><p>US stocks from the Ken French Data Library (CRSP),
        Treasuries rebuilt from FRED daily yields, T-bills. Five decades include the 1970s inflation, the 1987 crash, 2000-02, 2008, 2020 and 2022.
        No fund needs an estimated history.</p></div>
      <div class="card"><span class="step">2</span><h3>A risk budget per level</h3><p>Level L's budget is the long-run volatility of an L% stocks,
        (100 - L)% Treasuries mix. The model is held to the same risk, so beating that mix means something.</p></div>
      <div class="card"><span class="step">3</span><h3>Trend: stay out of falling markets</h3><p>An asset is held only while its last 12 months beat
        T-bills (time-series momentum). Stocks in 2008 and Treasuries in 2022 were exited early in each fall.</p></div>
      <div class="card"><span class="step">4</span><h3>Risk: hold less when it's rough</h3><p>Volatility and the stock-bond correlation come from daily
        returns of the last one to three months. When forecast risk exceeds the budget, part of the mix moves to T-bills. No borrowing, no shorting.</p></div>
    </div></section>

  <section class="section"><h2>Were the forecast ranges honest?</h2>
    <div class="card"><p class="sub">Each January since ${cal[0].year}, a 90% range for the next 12 months at risk level 50, from the record up to then.
      Red years fell outside it. An honest range misses about 1 year in 10.</p>
      <div class="years">${cal.map(c => `<span class="${c.below || c.above ? 'miss' : ''}" title="Range ${pct(c.p5, 0)} to ${pct(c.p95, 0)}, actual ${pct(c.actual, 1)}">${c.year}</span>`).join('')}</div>
      <p class="note">${misses.length} of ${cal.length} years outside the range (${misses.map(c => c.year).join(', ') || 'none'}).</p></div>
  </section>`;
}

// ---------------------------------------------------------------- Model
function renderModel() {
  document.title = `RiskPath Model: ${modelName()}`;
  const m = SITE.meta;
  $('#app').innerHTML = `
  <section class="hero compact"><span class="pill">${esc(modelName())} · data to ${esc(m.last)} · positions for ${esc(m.as_of.slice(0, 7))}</span><h1>${esc(modelName())}</h1>
    <p>This month's holdings, the signals behind them, and the walk-forward record since ${m.first.slice(0, 4)} for each risk level. Hover any chart for exact values.</p></section>
  ${modelPicker('model')}
  <div class="card controls">
    <div>${levelSlider('lvl', state.level)}</div>
    <div><label for="amt">Portfolio value</label><input id="amt" class="money-in" type="number" min="100" step="1000" value="${state.amount}"></div>
    <div><label>Benchmark</label>${segs('bm', [['level', 'Same-level static mix'], ['classic', 'Classic 60/40']], state.bench)}</div>
  </div>
  <div class="kpis six" id="kpis"></div>

  <div class="card"><div class="row-head"><div><h2>This month's allocation</h2><p class="sub" id="alloc-sub"></p></div></div>
    <div id="alloc"></div>
    <h3 class="mt">How the model moved</h3><p class="sub">Weights held each month since ${m.first.slice(0, 4)} at this risk level. Drag the slider to zoom.</p><div id="glide" class="chart"></div></div>

  <div class="card"><h2>Holdings</h2><p class="sub" id="hold-sub"></p><div id="hold"></div></div>

  <div class="card"><div class="row-head"><div><h2>Performance</h2><p class="sub" id="track-sub"></p></div>${segs('scale', [['0', 'Linear'], ['1', 'Log']], state.log ? '1' : '0')}</div>
    <div id="perf" class="chart"></div><div id="trackstats"></div>
    <h3 class="mt">Calendar-year returns</h3><div id="cal"></div></div>

  <div class="card"><h2>Historical stress tests</h2><p class="sub" id="stress-sub"></p><div id="stress"></div></div>

  <div class="card"><h2>Economic regimes</h2><p class="sub">Annualized return of the walk-forward model in the months of each regime since ${m.first.slice(0, 4)} (a month can be in several), against the benchmark.</p><div id="regimes"></div></div>

  <div class="card"><div class="row-head"><div><h2>Forward-looking range</h2><p class="sub" id="fan-sub"></p></div>${segs('hz', [1, 3, 5, 10, 20, 30].map(y => [y, y + 'Y']), state.horizon)}</div>
    <div id="fan" class="chart"><p class="loading">Loading simulations…</p></div>
    <h3 class="mt">Forward stress scenarios</h3><p class="sub">Each future opens with real months from one regime, then history as usual.</p><div id="scen"></div></div>

  <div class="card"><h2>Research record</h2><p class="sub">How the rules were chosen, the holdout test, and what could break them.</p>${methodHtml()}</div>`;

  $('#lvl').addEventListener('input', e => { state.level = Number(e.target.value); updateModel(); });
  $('#amt').addEventListener('input', e => { state.amount = num(e.target.value, 0, 1e10, 10000); updateModel(); });
  bindSegs('bm', v => { state.bench = v; updateModel(); });
  bindSegs('scale', v => { state.log = v === '1'; drawPerformance(); });
  bindSegs('hz', v => { state.horizon = Number(v); drawForecast(); });
  bindModelPicker('model');
  drawCalibration(); drawResearch();
  updateModel();
  if (!isCore() && SITE.research.kind !== 'v4') loadCompare().then(() => drawPerformance()).catch(() => {});
  loadPaths().then(() => { drawKpis(); drawForecast(); }).catch(err => { $('#fan').innerHTML = `<p class="status error">${esc(err.message)}</p>`; });
}

function setLevel(level) {
  state.level = level; const s = $('#lvl'); if (s) s.value = level; updateModel();
}
function updateModel() {
  $('#lvl-v').textContent = state.level; $('#lvl-n').textContent = LEVEL_NAMES[state.level];
  drawKpis(); drawAllocation(); drawGlide();
  const n = holdingsOf(state.level).length;
  $('#hold-sub').textContent = `${n} fund${n === 1 ? '' : 's'} held for ${usd(state.amount)} at risk level ${state.level} this month.`;
  $('#hold').innerHTML = holdingsTable(state.level, state.amount);
  bindHoldingRows($('#hold'));
  drawPerformance(); drawCalendar(); drawStress(); drawRegimes();
  if (PATHS) drawForecast();
}

function drawKpis() {
  const L = LV(state.level), st = L.track.stats, bs = bench().stats;
  let varTxt = '…', varSub = 'loading simulations';
  if (PATHS) {
    const a = simulate(state.level, 1, 1, 0).w, q = quantile(a, .05) - 1;
    varTxt = pct(q); varSub = `${usd(q * state.amount)} on ${short$(state.amount)}`;
  }
  $('#kpis').innerHTML = [
    ['Return a year', pct(st.cagr), `benchmark ${pct(bs.cagr)} · since ${SITE.meta.first.slice(0, 4)}`],
    ['Volatility', pct(st.vol), `benchmark ${pct(bs.vol)}`],
    ['Sharpe ratio', st.sharpe.toFixed(2), `benchmark ${bs.sharpe.toFixed(2)}`],
    ['Biggest fall', pct(st.max_drawdown), `benchmark ${pct(bs.max_drawdown)}`],
    ['1-year VaR 95%', varTxt, varSub],
    ['Stocks this month', pct(stocksOf(L), 0), `benchmark ${pct(L.policy.VTI, 0)} · T-bills ${pct(L.sleeves.cash || 0, 0)}`],
  ].map(([a, b, c]) => `<div class="kpi"><span>${a}</span><strong>${b}</strong><small>${c}</small></div>`).join('');
}

function drawAllocation() {
  const L = LV(state.level), sig = L.signal, sl = sleeveSummary(state.level);
  const max = Math.max(...sl.map(s => Math.max(s.policy, s.w, s.risk))) || 1, x = v => Math.min(100, 100 * v / max);
  const scaled = sig.policy_forecast_vol > sig.target_vol + 1e-4;
  $('#alloc-sub').textContent = sig.target_vol == null ? `A fixed ${state.level}/${100 - state.level} mix of US stocks and 10-year Treasuries, rebalanced monthly. No signals.` :
    isCore() ? `Risk budget ${pct(sig.target_vol)} a year (the long-run volatility of a ${state.level}/${100 - state.level} mix). ` +
    `Forecast risk of the policy mix today ${pct(sig.policy_forecast_vol)}${scaled ? ', above budget, so part moves to T-bills' : ', within budget'}; of this month's mix ${pct(sig.forecast_vol)}.`
    : `Risk budget ${pct(sig.target_vol)} a year, the long-run volatility of a ${state.level}/${100 - state.level} stock/Treasury mix, spread over ${SITE.order.length - 1} asset classes. ` +
    `Forecast risk of this month's mix ${pct(sig.forecast_vol)}.${sig.fragility_cut ? ' Markets look fragile (absorption ratio jump), so only 75% of the budget is used.' : ''}`;
  $('#alloc').innerHTML = `<div class="scroll-x"><table class="table alloc-t"><thead><tr><th>Asset class</th><th>This month</th><th>Policy</th><th class="left bullet-h">Weight vs policy <span class="leg"><i class="lg-band"></i>policy <i class="lg-w"></i>this month <i class="lg-r"></i>risk</span></th><th>Risk share</th><th class="left">Signal</th></tr></thead>
    <tbody>${sl.map(s => `<tr><td><i class="swatch" style="background:${SLEEVE_COLORS[s.g]}"></i>${esc(s.label)} <span class="tiny">${s.t}</span></td><td><b>${pct(s.w)}</b></td><td>${pct(s.policy, 0)}</td>
      <td class="left"><div class="bullet" title="Policy ${pct(s.policy, 0)}, this month ${pct(s.w, 1)}">
        <span class="band" style="left:0;width:${Math.max(.6, x(s.policy))}%"></span>
        <span class="wbar" style="width:${x(s.w)}%;background:${SLEEVE_COLORS[s.g]}"></span>
        <span class="rtick" style="left:${x(Math.max(0, s.risk))}%"></span></div></td>
      <td>${pct(s.risk)}</td><td class="left">${trendBadge(state.level, s.t)}</td></tr>`).join('')}</tbody></table></div>`;
}

function drawGlide() {
  const L = LV(state.level), d = SITE.track_dates, e = L.track.exposure, ts = Object.keys(e);
  const cash = d.map((_, i) => Math.max(0, 1 - ts.reduce((a, t) => a + e[t][i], 0)));
  const ser = ts.map(t => [t, SITE.tickers[t].name.replace(/ ETF$/, ''), e[t], SITE.colors[t]]);
  if (cash.some(v => v > 1e-3)) ser.push(['BIL', 'T-bills', cash, SLEEVE_COLORS.cash]);
  draw('glide', {
    grid: {left: 4, right: 10, top: ser.length > 4 ? (narrow() ? 96 : 58) : 30, bottom: 46, containLabel: true},
    legend: {top: 0, left: 0, textStyle: {color: '#6e6e73'}},
    tooltip: {...TIP, trigger: 'axis', formatter: ps => `<b>${d[ps[0].dataIndex]}</b><br>` + ps.map(p => `${p.marker}${esc(p.seriesName)}: ${pct(p.value, 0)}`).join('<br>')},
    dataZoom: [{type: 'inside'}, {type: 'slider', height: 18, bottom: 6, borderColor: '#e6e6eb', fillerColor: '#257de014', handleStyle: {color: '#257de0'}}],
    xAxis: {type: 'category', data: d, boundaryGap: false, ...AXIS},
    yAxis: {type: 'value', max: 1, ...AXIS, axisLabel: {color: '#6e6e73', formatter: v => Math.round(v * 100) + '%'}},
    series: ser.map(([t, name, data, color]) => ({name: `${name} (${t})`, type: 'line', stack: 'w', symbol: 'none', step: 'end', lineStyle: {width: 0},
      areaStyle: {color, opacity: .9}, itemStyle: {color}, data})),
  }, ser.length > 4 ? 320 : 280);
}

function drawPerformance() {
  const L = SITE.levels[String(state.level)], b = bench(), d = SITE.track_dates, a = state.amount || 10000;
  $('#track-sub').textContent = `Walk-forward since ${d[0]}: each month level ${state.level} was set using only data up to the prior month end. ` +
    `Rules chosen on ${d[0].slice(0, 4)}-${SITE.meta.design_end.slice(0, 4)}; ${SITE.meta.holdout_start.slice(0, 4)} on is the untouched holdout. ` +
    `Net of 10 bp a year in fund fees and 10 bp per dollar traded, for model and benchmark alike. Value of ${usd(a)}.`;
  const dd = nav => { let peak = -Infinity; return nav.map(v => { peak = Math.max(peak, v); return v / peak - 1; }); };
  const crisis = [['73-74', '1973-01', '1974-09'], ['87', '1987-08', '1987-11'], ['Dot-com', '2000-04', '2002-10'], ['GFC', '2007-11', '2009-02'], ['COVID', '2020-01', '2020-03'], ['2022', '2022-01', '2022-10']]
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
        markArea: {silent: true, itemStyle: {color: '#f4f4f6'}, label: {color: '#a1a1a6', fontSize: 10}, data: crisis},
        markLine: {symbol: 'none', silent: true, lineStyle: {color: '#1d1d1f', type: 'dashed', width: 1}, label: {formatter: 'holdout →', color: '#6e6e73', position: 'insideEndTop'},
          data: [{xAxis: SITE.meta.holdout_start}]}},
      {name: bName, type: 'line', data: b.nav.map(v => v * a), symbol: 'none', lineStyle: {width: 1.5, color: BENCH_COLOR}, itemStyle: {color: BENCH_COLOR}},
      {name: mName, type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: dd(L.track.nav), symbol: 'none', lineStyle: {width: 1, color: MODEL_COLOR}, areaStyle: {color: '#257de026'}, tooltip: {show: false}},
      {name: bName, type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: dd(b.nav), symbol: 'none', lineStyle: {width: 1, color: BENCH_COLOR}, tooltip: {show: false}},
    ],
  }, narrow() ? 400 : 480);
  const L0 = LV(state.level), ms = L.track.stats, bs = b.stats, rows = [
    ['Annualized return', pct(ms.cagr), pct(bs.cagr), signed(ms.cagr - bs.cagr)],
    ['Annualized volatility', pct(ms.vol), pct(bs.vol), signed(ms.vol - bs.vol)],
    ['Sharpe ratio', ms.sharpe.toFixed(2), bs.sharpe.toFixed(2), (ms.sharpe - bs.sharpe >= 0 ? '+' : '') + (ms.sharpe - bs.sharpe).toFixed(2)],
    ['Max drawdown', pct(ms.max_drawdown), pct(bs.max_drawdown), signed(ms.max_drawdown - bs.max_drawdown)],
    ['Worst 12 months', pct(ms.worst_12m), pct(bs.worst_12m), signed(ms.worst_12m - bs.worst_12m)],
    ['Average in stocks', pct(L.track.avg_stocks, 0), pct(state.bench === 'classic' ? .6 : state.level / 100, 0), SITE.order.includes('VEA') ? 'US and developed ex-US' : ''],
    ['Trading a year', pct(L0.track.turnover, 0), '', 'of portfolio value'],
  ];
  const per = ['design', 'holdout'].map(k => ({k, t: periodRowFor(k, state.level)})).filter(x => x.t);
  $('#trackstats').innerHTML = `<div class="scroll-x"><table class="table stats"><thead><tr><th></th><th>${esc(mName)}</th><th>${esc(b.name)}</th><th>Difference</th></tr></thead>
    <tbody>${rows.map(r => `<tr><td>${r[0]}</td><td><b>${r[1]}</b></td><td>${r[2]}</td><td class="muted">${r[3]}</td></tr>`).join('')}</tbody></table></div>
    ${per.length ? `<h3 class="mt">By period, against the ${state.level}/${100 - state.level} static mix</h3>` : ''}
    <div class="scroll-x"><table class="table"><thead><tr><th>Period</th><th>Return</th><th>Benchmark</th><th>Volatility</th><th>Benchmark</th><th>Sharpe</th><th>Benchmark</th><th>Biggest fall</th><th>Benchmark</th></tr></thead>
    <tbody>${per.map(({k, t}) => `<tr${k === 'holdout' ? ' class="base"' : ''}><td>${k === 'design' ? `${isCore() || SITE.research.kind === 'v4' ? 'Design' : 'Before'} ${SITE.meta.first.slice(0, 4)}-${SITE.meta.design_end.slice(0, 4)}` : `${isCore() || SITE.research.kind === 'v4' ? 'Holdout' : 'After'} ${SITE.meta.holdout_start.slice(0, 4)}-${SITE.meta.last.slice(0, 4)}`}</td>
      <td>${pct(t.m_cagr)}</td><td class="muted">${pct(t.b_cagr)}</td><td>${pct(t.m_vol)}</td><td class="muted">${pct(t.b_vol)}</td>
      <td>${t.m_sharpe.toFixed(2)}</td><td class="muted">${t.b_sharpe.toFixed(2)}</td><td>${pct(t.m_max_drawdown)}</td><td class="muted">${pct(t.b_max_drawdown)}</td></tr>`).join('')}</tbody></table></div>
    <p class="note">Every number is real index history; nothing is backfilled. Shaded: crisis windows. Dashed line: start of the holdout.</p>`;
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
  const m = yearReturns(L.track.nav, d), k = yearReturns(b.nav, d), years = Object.keys(m).slice(-32);
  const cell = (v, scale) => { const n = Math.round(v * 100); return `<td style="${divColor(v / scale)}">${n < 0 ? '−' + -n : n}</td>`; };
  const row = (name, f, scale) => `<tr><th>${esc(name)}</th>${years.map(y => cell(f(y), scale)).join('')}</tr>`;
  $('#cal').innerHTML = `<div class="scroll-x"><table class="cal"><thead><tr><th></th>${years.map(y => `<th>${m[y].partial ? y.slice(2) + '*' : "'" + y.slice(2)}</th>`).join('')}</tr></thead>
    <tbody>${row('Level ' + state.level, y => m[y].r, .25)}${row(benchShort(), y => k[y].r, .25)}${row('Difference', y => m[y].r - k[y].r, .1)}</tbody></table></div>
    <p class="note">Percent, last 32 years. Blue positive, red negative; the difference row uses a tighter scale. * year to date.</p>`;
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
  const L = LV(state.level), b = bench();
  const keys = Object.keys(SITE.phase_labels).filter(k => k !== 'all');
  const rows = ['all', ...keys].map(k => ({k, m: L.phases[k], x: b.phases?.[k]})).filter(r => r.m);
  $('#regimes').innerHTML = `<div class="scroll-x"><table class="table"><thead><tr><th>Regime</th><th>Months</th><th>Level ${state.level}</th><th>${esc(benchShort())}</th><th>Difference</th><th>Worst month</th><th>Benchmark worst</th><th>% months up</th></tr></thead>
    <tbody>${rows.map(r => { const diff = r.x ? r.m.return - r.x.return : null;
      return `<tr${r.k === 'all' ? ' class="base"' : ''}><td>${esc(SITE.phase_labels[r.k])}</td><td>${r.m.months}</td>
        <td><span class="cellchip" style="${divColor(r.m.return / .2)}">${signed(r.m.return)}</span></td><td>${r.x ? signed(r.x.return) : '–'}</td>
        <td class="${diff >= 0 ? 'pos' : 'neg'}">${diff === null ? '–' : signed(diff)}</td><td>${pct(r.m.worst_month)}</td><td class="muted">${r.x ? pct(r.x.worst_month) : '–'}</td><td>${pct(r.m.up_share, 0)}</td></tr>`; }).join('')}</tbody></table></div>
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

function drawResearch() {
  if (!isCore()) return drawModelResearch();
  setTimeout(() => {
    const R = SITE.research, el = $('#research');
    if (!el) return;
    const lvls = [20, 30, 40, 50, 60, 70, 80];
    const hold = R.periods.holdout.table.filter(r => lvls.includes(r.level));
    const rb = R.robustness.filter(r => r.level === 60);
    const tests = [...new Set(rb.map(r => r.test))];
    el.innerHTML = `
      <h3>Holdout, ${SITE.meta.holdout_start.slice(0, 4)} to ${SITE.meta.last.slice(0, 4)}, every level</h3>
      <div class="scroll-x"><table class="table"><thead><tr><th>Level</th><th>Return</th><th>Benchmark</th><th>Sharpe</th><th>Benchmark</th><th>Biggest fall</th><th>Benchmark</th><th>Avg in T-bills</th></tr></thead>
      <tbody>${hold.map(t => `<tr><td>${t.level}</td><td>${pct(t.m_cagr)}</td><td class="muted">${pct(t.b_cagr)}</td><td>${t.m_sharpe.toFixed(2)}</td><td class="muted">${t.b_sharpe.toFixed(2)}</td>
        <td>${pct(t.m_max_drawdown)}</td><td class="muted">${pct(t.b_max_drawdown)}</td><td>${pct(t.avg_cash, 0)}</td></tr>`).join('')}</tbody></table></div>
      <p class="note">One-sided bootstrap p-values for the Sharpe gain (stationary bootstrap, 12-month blocks): holdout ${Object.entries(R.periods.holdout.p_value).map(([k, v]) => `level ${k} ${v.toFixed(2)}`).join(', ')};
      full period ${Object.entries(R.periods.full.p_value).map(([k, v]) => `level ${k} ${v.toFixed(2)}`).join(', ')}. Suggestive, not conclusive.</p>

      <h3 class="mt">Same realized risk, holdout ${SITE.meta.holdout_start.slice(0, 4)} to ${SITE.meta.last.slice(0, 4)}</h3><p class="sub">The model runs below its budget on average, so the fair comparison is a model level with the same or lower realized volatility than the benchmark.</p>
      <div class="scroll-x"><table class="table"><thead><tr><th>Benchmark</th><th>Model level</th><th>Volatility</th><th>Return</th><th>Sharpe</th><th>Biggest fall</th><th>p, Sharpe / fall</th></tr></thead>
      <tbody>${(R.equal_risk_holdout || []).map(e => `<tr><td>${e.bench_level}/${100 - e.bench_level}</td><td>${e.model_level}</td><td>${pct(e.model.vol)} <span class="muted">vs ${pct(e.bench.vol)}</span></td>
        <td><b>${pct(e.model.cagr)}</b> <span class="muted">vs ${pct(e.bench.cagr)}</span></td><td>${e.model.sharpe.toFixed(2)} <span class="muted">vs ${e.bench.sharpe.toFixed(2)}</span></td>
        <td>${pct(e.model.max_drawdown)} <span class="muted">vs ${pct(e.bench.max_drawdown)}</span></td><td>${e.p_sharpe.toFixed(2)} / ${e.p_drawdown.toFixed(2)}</td></tr>`).join('')}</tbody></table></div>
      <p class="note">One-sided stationary-bootstrap p-values (12-month blocks): the probability that the gain is zero or negative. The smaller fall is the stronger result (p about 0.1); the Sharpe gain is not significant.</p>
      <h3 class="mt">Same realized risk, ${SITE.meta.first.slice(0, 4)} to now</h3>
      <div class="scroll-x"><table class="table"><thead><tr><th>Benchmark</th><th>Model level</th><th>Volatility</th><th>Return</th><th>Sharpe</th><th>Biggest fall</th></tr></thead>
      <tbody>${R.equal_risk.map(e => `<tr><td>${e.bench_level}/${100 - e.bench_level}</td><td>${e.model_level}</td><td>${pct(e.model.vol)} <span class="muted">vs ${pct(e.bench.vol)}</span></td>
        <td><b>${pct(e.model.cagr)}</b> <span class="muted">vs ${pct(e.bench.cagr)}</span></td><td>${e.model.sharpe.toFixed(2)} <span class="muted">vs ${e.bench.sharpe.toFixed(2)}</span></td>
        <td>${pct(e.model.max_drawdown)} <span class="muted">vs ${pct(e.bench.max_drawdown)}</span></td></tr>`).join('')}</tbody></table></div>

      <h3 class="mt">Decade by decade, level 60</h3>
      <div class="scroll-x"><table class="table"><thead><tr><th>Decade</th><th>Return</th><th>60/40</th><th>Sharpe</th><th>60/40</th><th>Biggest fall</th><th>60/40</th></tr></thead>
      <tbody>${R.decades.map(x => `<tr><td>${x.decade}</td><td>${pct(x.m_cagr)}</td><td class="muted">${pct(x.b_cagr)}</td><td class="${x.m_sharpe >= x.b_sharpe ? 'pos' : 'neg'}">${x.m_sharpe.toFixed(2)}</td><td class="muted">${x.b_sharpe.toFixed(2)}</td>
        <td>${pct(x.m_dd)}</td><td class="muted">${pct(x.b_dd)}</td></tr>`).join('')}</tbody></table></div>
      <p class="note">The model lost to 60/40 in 1975-1994 and 2015-2024: markets that dipped and rebounded within months whipsawed the trend rule. It won big in
      1965-1974, 1995-2014 and every prolonged crash. That is the trade it makes.</p>

      <h3 class="mt">What could break it (level 60, Sharpe gain over the benchmark)</h3>
      <div class="scroll-x"><table class="table"><thead><tr><th>Test</th><th>Design</th><th>Holdout</th><th>Holdout, biggest fall saved</th></tr></thead>
      <tbody>${tests.map(t => { const d = rb.find(r => r.test === t && r.period === 'design'), h = rb.find(r => r.test === t && r.period === 'holdout');
        return `<tr><td>${esc(t)}</td><td class="${d.sharpe_gain >= 0 ? 'pos' : 'neg'}">${(d.sharpe_gain >= 0 ? '+' : '') + d.sharpe_gain.toFixed(2)}</td>
          <td class="${h.sharpe_gain >= 0 ? 'pos' : 'neg'}">${(h.sharpe_gain >= 0 ? '+' : '') + h.sharpe_gain.toFixed(2)}</td><td>${signed(h.dd_gain)}</td></tr>`; }).join('')}</tbody></table></div>
      <p class="note">Acting a full month late erases the design-period gain: the rule needs to be followed when the month ends. Higher trading costs shrink the gain
      but keep the drawdown protection.</p>

      <details class="method"><summary>Every variant, scored on the holdout (for transparency, none chosen here)</summary>
      <p class="sub">${R.protocol.variants} variants in ${R.protocol.rounds} rounds were scored on ${R.protocol.design[0]} to ${R.protocol.design[1]} only. Chosen: <b>${esc(R.chosen.label)}</b>.
      ${R.all_variants_holdout.filter(v => v.holdout_sharpe_gain > 0).length} of ${R.all_variants_holdout.length} beat their benchmark's Sharpe in the holdout.</p>
      <div class="scroll-x"><table class="table"><thead><tr><th class="left">Variant</th><th>Holdout Sharpe gain</th><th>No deeper falls</th></tr></thead>
      <tbody>${R.all_variants_holdout.slice().sort((a, b) => b.holdout_sharpe_gain - a.holdout_sharpe_gain).map(v => `<tr${v.label === R.chosen.label ? ' class="base"' : ''}><td class="left">${esc(v.label)}${v.label === R.chosen.label ? ' · chosen' : ''}</td>
        <td class="${v.holdout_sharpe_gain >= 0 ? 'pos' : 'neg'}">${(v.holdout_sharpe_gain >= 0 ? '+' : '') + v.holdout_sharpe_gain.toFixed(3)}</td><td>${v.holdout_dd_ok ? 'yes' : 'no'}</td></tr>`).join('')}</tbody></table></div></details>`;
  }, 0);
}

function methodHtml() {
  if (!isCore()) return modelMethodHtml();
  const R = SITE.research, md = SITE.method;
  return `<details class="method" open><summary>The rules</summary>
    <ol>
      <li><b>Benchmark and risk budget.</b> Level L is compared with L% US stocks and (100 - L)% 10-year Treasuries, rebalanced monthly. Its risk budget is that mix's
        volatility measured on all history up to the prior month.</li>
      <li><b>Trend.</b> Stocks and Treasuries are each held only while their trailing 12-month return beats T-bills (Moskowitz, Ooi and Pedersen 2012). Otherwise it is not held: if stocks fail and Treasuries pass, Treasuries may fill the portfolio up to the risk budget; if Treasuries fail, stocks stay at most at their benchmark weight and the rest goes to T-bills.</li>
      <li><b>Risk forecast.</b> Volatility is the average of the last one and three months of daily returns; the stock-bond correlation uses three months, shrunk ${pct(md.corr_shrink, 0)} toward its long-run average.
        If the forecast risk of the mix exceeds the budget, it is scaled down and the rest held in T-bills. No borrowing, no shorting.</li>
      <li><b>Costs.</b> ${Math.round(md.fee * 1e4)} bp a year in fund fees and ${Math.round(md.trade_cost * 1e4)} bp per dollar traded, charged to model and benchmark alike.</li>
    </ol></details>
    <details class="method" open><summary>How the rules were chosen</summary>
      <p>The protocol was committed to the repository before any result was seen. Data ${esc(SITE.meta.data_first)} on; the record starts ${esc(R.protocol.start)} after three years of warm-up.
      Design period ${esc(R.protocol.design[0])} to ${esc(R.protocol.design[1])}: ${R.protocol.variants} variants (trend rule, whether bonds get a trend rule, volatility window, how far the stock share may tilt,
      a no-trade band) were scored there only. Choice rule: ${esc(R.protocol.choice_rule)}. The holdout from ${esc(R.protocol.holdout_start)} was run once, after the choice was frozen.</p></details>
    <details class="method" open><summary>Results, robustness and every variant</summary><div id="research"></div></details>
    <details class="method"><summary>Were the forecast ranges honest?</summary>
      <p>Each January since ${SITE.calibration[0].year}, a 90% range for the next 12 months at risk level 50, from the model's record up to that date only.</p>
      <div id="calib" class="chart"></div></details>
    <details class="method"><summary>Data</summary>
      <p>US stocks: Ken French Data Library market return (CRSP, all NYSE, AMEX and Nasdaq stocks). Treasuries: a 10-year par bond bought at each month-end yield and repriced a month later,
      from FRED daily constant-maturity yields (monthly-average yields are not used; they would smooth returns and flatter a trend rule). T-bills: Ken French one-month rate.
      Daily stock returns and daily yields give the realized risk. IEF holds 7 to 10-year Treasuries, slightly shorter than the 10-year series. All derived data are in the repository.</p></details>
    <details class="method"><summary>Simulations and stress tests</summary>
      <p>${SITE.paths.paths} futures per risk level, each built from ${SITE.paths.block}-month stretches of the model's own walk-forward record (crises included).
      History supplies the return over T-bills; today's T-bill rate (${pct(SITE.meta.cash_now)}) is added back. Stress tests start each future with real months from one regime:
      recession (NBER), high inflation (CPI up 4% or more over 12 months), rising rates (Fed funds up 1 point or more over 12 months), stock bear market (US market 20% or more below its high).</p></details>
    <details class="method"><summary>Live record</summary>
      <p>From ${esc(SITE.signal_log[0]?.as_of || SITE.meta.as_of)}, each month's positions are appended to <code>riskpath_quant/data/v3_signal_log.csv</code> and never rewritten,
      so the model builds a true out-of-sample record going forward.</p></details>`;
}


// ---------------------------------------------------------------- Model page text for the other models
const cite = (t) => `<span class="tiny">(${t})</span>`;
function whyAssetsHtml() {
  return `<details class="method" open><summary>Why these five assets, and why not more</summary>
    <p>Diversification is about economic environments, not the number of funds. Growth surprises lift stocks; recessions and falling inflation lift
    Treasuries; inflation and currency shocks lift gold. Five asset classes cover all three:</p>
    <ul>
      <li><b>US stocks (VTI)</b> and <b>developed ex-US stocks (VEA)</b>: growth, in two economies and currency blocs, so the portfolio does not depend on the US alone.</li>
      <li><b>10-year (IEF)</b> and <b>20-year Treasuries (TLT)</b>: recessions and deflation. TLT carries more risk per dollar, so bonds can take a real share of
        the risk budget without borrowing.</li>
      <li><b>Gold (GLD)</b>: inflation and currency shocks. It moved almost independently of stocks over five decades.</li>
    </ul>
    <p>Each has real month-end history from 1975 or earlier; nothing is filled in by a model. Left out on purpose:</p>
    <ul>
      <li><b>Investment-grade credit</b>: no clean public month-end total-return history before 1986, and economically it is Treasuries plus a slice of stock
        risk. It fell with stocks in 2008.</li>
      <li><b>REITs</b>: the index may not be redistributed, and REITs fell more than 60% with stocks in 2008. The 28-fund version of RiskPath failed partly because
        REITs, BDCs and high yield all fell with stocks in that crisis.</li>
      <li><b>Commodities, emerging markets, TIPS</b>: no free real history from the 1970s, so they could not be tested over the design period.</li>
    </ul></details>`;
}
function whyReturnsHtml() {
  const A = SITE.research.assets_since_2000 || {};
  const f = (t, k) => A[t] ? pct(A[t][k]) : '–';
  return `<details class="method" open><summary>Why the diversified model earns less than you might expect</summary>
    <ul>
      <li><b>Non-US stocks lagged.</b> Since 2000, developed ex-US stocks returned ${f('VEA', 'cagr')} a year against ${f('VTI', 'cagr')} for US stocks, and the two moved
        together (correlation ${A.corr_vti_vea !== undefined ? A.corr_vti_vea.toFixed(2) : '–'}), so VEA replaced some of the better asset without cutting much risk.</li>
      <li><b>Long Treasuries failed in 2022.</b> When inflation drives rates, stocks and bonds fall together (Campbell, Pflueger and Viceira 2020). The inflation
        overlay and the trend rule cut the damage but could not remove it.</li>
      <li><b>Gold's lost decades.</b> Gold fell for most of 1980-1999, the period the rules were chosen on, then became the best of the five after 2001 (${f('GLD', 'cagr')} a year).</li>
      <li><b>Equal risk means less in stocks.</b> Treasuries and gold get the same risk as stocks, so at middle levels the model holds less in its highest-returning
        asset than a 60/40 does. That is the price of not depending on one asset.</li>
      <li><b>More trading.</b> Five trend signals switch more often than two. At level 60, buys and sells add up to about ${LV(60).track.turnover.toFixed(1)} times
        the portfolio a year, which costs a few tenths of a percent a year at 10 bp per dollar traded.</li>
    </ul>
    <p>Where it should help: long inflation, a falling dollar, or a decade in which US stocks stop leading. None of those dominated 2000-2026, which is why
    the Core model, built on US stocks and Treasuries, looks better in the record.</p></details>`;
}
function modelMethodHtml() {
  const md = SITE.method, kind = state.model, R = SITE.research;
  const costs = `<li><b>Costs.</b> ${Math.round(md.fee * 1e4)} bp a year in fund fees and ${Math.round(md.trade_cost * 1e4)} bp per dollar traded, charged to model and benchmark alike.</li>`;
  const budget = `<li><b>Risk budget.</b> Level L gets the same budget as in the Core model: the long-run volatility of L% US stocks and (100 - L)% 10-year Treasuries,
    measured on all history up to the prior month. Level 60 takes the risk of a 60/40 but spreads it across the assets below.</li>`;
  const spend = `<li><b>Spending the budget without borrowing.</b> The equal-risk portfolio is scaled to the budget and the rest held in T-bills. If the budget needs more than
    100% of the money, the model stays fully invested and shifts from the equal-risk mix toward its stocks until the budget is used. So low levels look like risk parity
    plus cash, and high levels lean toward stocks.</li>`;
  const common = `<details class="method"><summary>Were the forecast ranges honest?</summary>
      <p>Each January, a 90% range for the next 12 months at risk level 50, from the model's record up to that date only.</p><div id="calib" class="chart"></div></details>
    <details class="method"><summary>Data</summary>
      <p>US stocks: Ken French Data Library (CRSP). Developed ex-US stocks: Ken French international index (MSCI data, EAFE weights) for 1975-1990, then Ken French
      Developed ex US market (the two agree with a 0.997 correlation where they overlap). Treasuries: 10- and 20-year par bonds bought at each month-end yield and
      repriced a month later, from FRED daily yields. Gold: World Bank monthly average price less GLD's 0.40% fee until November 2004, then GLD's total return.
      Monthly averages understate gold's volatility by about a fifth, so risk estimates scale those months up by sqrt(1.5) and the trend rule skips the latest month.</p></details>
    <details class="method"><summary>Simulations and stress tests</summary>
      <p>${SITE.paths.paths} futures per risk level, each built from ${SITE.paths.block}-month stretches of this model's own walk-forward record since ${SITE.meta.first.slice(0, 4)}.
      History supplies the return over T-bills; today's T-bill rate (${pct(SITE.meta.cash_now)}) is added back.</p></details>`;
  if (kind === 'classic') return `<details class="method" open><summary>What it is</summary>
      <p>L% US stocks (VTI) and (100 - L)% 10-year Treasuries (IEF), rebalanced back to those weights every month. No signals, no risk forecast.
      It is the benchmark every other model is measured against, shown here so you can plan with it too.</p><ol>${costs}</ol></details>${common}`;
  if (kind === 'parity') return `<details class="method" open><summary>The rules</summary><ol>${budget}
      <li><b>Equal risk.</b> Weights are set so that each of the five assets contributes the same share of forecast risk (equal risk contribution; Spinu 2013).
        The risk forecast is the same as the Diversified model's (iterated EWMA, Johansson, Ogut, Pelger, Schmelzer and Boyd 2023).</li>${spend}
      <li><b>No trend rule, no overlays.</b> All five assets are always held. This is what diversification alone does, which makes it the control for the Diversified model.</li>${costs}
      </ol></details>
      <details class="method" open><summary>What it shows</summary><p>Spreading risk evenly does not protect you when the assets fall together. In 2022 stocks, Treasuries and long
      Treasuries all fell, and without a trend rule this model fell with them. Compare it with the Diversified model, which holds the same assets but steps aside
      when an asset's trend breaks.</p></details>${whyAssetsHtml()}${common}`;
  const pbo = R.pbo ? R.pbo.pbo : null;
  return `<details class="method" open><summary>The rules</summary><ol>${budget}
      <li><b>Risk forecast.</b> Volatility per asset (6-month half-life), then the correlation of volatility-scaled returns (24-month half-life): the iterated EWMA of
        Johansson, Ogut, Pelger, Schmelzer and Boyd (2023, Stanford). When last year's CPI inflation is 4% or more, stock-Treasury correlations are floored at +0.3,
        because in inflationary regimes bonds stop hedging stocks (Campbell, Pflueger and Viceira 2020, Harvard).</li>
      <li><b>Trend.</b> Each asset is held only if its return over months t-12 to t-1 beat T-bills (time-series momentum; Moskowitz, Ooi and Pedersen 2012).
        Otherwise its money goes to T-bills.</li>
      <li><b>Equal risk.</b> Among the assets that pass, weights give each the same share of forecast risk (Spinu 2013). Hierarchical risk parity (Lopez de Prado 2016)
        was tested as a variant and lost.</li>
      <li><b>Fragility.</b> When the absorption ratio (the share of risk explained by the first principal component) jumps more than one standard deviation above its
        5-year average, only 75% of the budget is used that month (Kritzman, Li, Page and Rigobon 2011, MIT).</li>${spend}${costs}
    </ol></details>
    <details class="method" open><summary>How it was tested, and the verdict</summary>
      <p>The protocol was committed to the repository before any result was computed (<a href="${REPO}/blob/main/docs/v4_protocol.md" target="_blank" rel="noopener">docs/v4_protocol.md</a>).
      ${R.design_grid ? R.design_grid.length : 16} variants (risk forecast speed, ERC or HRP, inflation overlay on or off, fragility overlay on or off) were scored on
      ${esc((R.design || ['1977', '1999'])[0].slice(0, 4))}-${esc((R.design || ['1977', '1999'])[1].slice(0, 4))} only; the 2000-${SITE.meta.last.slice(0, 4)} holdout was run once.</p>
      <p><b>Verdict.</b> In the design period every variant had a lower Sharpe ratio than the plain stock/Treasury mix, with smaller falls. The probability of backtest
      overfitting was ${pbo !== null ? pbo.toFixed(2) : '–'}, above the 0.5 the protocol allows. In the holdout it beat the US and global 60/40 at the same risk but did not beat
      the Core model. So by its own rules it did not replace Core as the default. It is offered as a choice because it depends less on US stocks and one bond market.</p></details>
    ${whyAssetsHtml()}${whyReturnsHtml()}
    <details class="method" open><summary>Results</summary><div id="research"></div></details>${common}`;
}
function drawModelResearch() {
  setTimeout(() => {
    const R = SITE.research, el = $('#research');
    if (!el || R.kind !== 'v4') return;
    const lv = [20, 30, 40, 50, 60, 70, 80], hold = R.periods.holdout.filter(r => lv.includes(r.level));
    const grid = R.design_grid.slice().sort((a, b) => b.sharpe_gain - a.sharpe_gain);
    const eqNames = {us_40_60: 'US 40/60', us_60_40: 'US 60/40', us_80_20: 'US 80/20', global_60_40: 'Global 60/40'};
    el.innerHTML = `
      <h3>Holdout, ${SITE.meta.holdout_start.slice(0, 4)} to ${SITE.meta.last.slice(0, 4)}, against each level's own stock/Treasury mix and the Core model</h3>
      <div class="scroll-x"><table class="table"><thead><tr><th>Level</th><th>Return</th><th>Mix</th><th>Core</th><th>Sharpe</th><th>Mix</th><th>Core</th><th>Biggest fall</th><th>Mix</th><th>Core</th></tr></thead>
      <tbody>${hold.map(t => `<tr><td>${t.level}</td><td>${pct(t.m_cagr)}</td><td class="muted">${pct(t.b_cagr)}</td><td class="muted">${pct(t.v3_cagr)}</td>
        <td>${t.m_sharpe.toFixed(2)}</td><td class="muted">${t.b_sharpe.toFixed(2)}</td><td class="muted">${t.v3_sharpe.toFixed(2)}</td>
        <td>${pct(t.m_max_drawdown)}</td><td class="muted">${pct(t.b_max_drawdown)}</td><td class="muted">${pct(t.v3_max_drawdown)}</td></tr>`).join('')}</tbody></table></div>
      <h3 class="mt">Same realized risk, holdout</h3><p class="sub">For each benchmark, the highest level whose realized volatility is no higher. p: one-sided stationary-bootstrap p-values for the Sharpe and drawdown gaps.</p>
      <div class="scroll-x"><table class="table"><thead><tr><th>Benchmark</th><th>Diversified</th><th>Return</th><th>Sharpe</th><th>Biggest fall</th><th>p</th><th>Core at same risk</th></tr></thead>
      <tbody>${Object.entries(R.equal_risk).map(([k, e]) => `<tr><td>${eqNames[k] || k}</td><td>level ${e.v4.model_level}</td>
        <td><b>${pct(e.v4.model.cagr)}</b> <span class="muted">vs ${pct(e.v4.bench.cagr)}</span></td><td>${e.v4.model.sharpe.toFixed(2)} <span class="muted">vs ${e.v4.bench.sharpe.toFixed(2)}</span></td>
        <td>${pct(e.v4.model.max_drawdown)} <span class="muted">vs ${pct(e.v4.bench.max_drawdown)}</span></td><td>${e.v4.p_sharpe.toFixed(2)} / ${e.v4.p_drawdown.toFixed(2)}</td>
        <td class="muted">level ${e.v3.model_level}: ${pct(e.v3.model.cagr)}, Sharpe ${e.v3.model.sharpe.toFixed(2)}, fall ${pct(e.v3.model.max_drawdown)}</td></tr>`).join('')}</tbody></table></div>
      <h3 class="mt">Crises, level 60</h3>
      <div class="scroll-x"><table class="table"><thead><tr><th>Crisis</th><th>Diversified</th><th>Core</th><th>US 60/40</th><th>Global 60/40</th></tr></thead>
      <tbody>${R.crises.map(c => `<tr><td>${esc(c.crisis)}</td><td><b>${pct(c.model)}</b></td><td>${pct(c.v3)}</td><td>${pct(c.us_60_40)}</td><td>${pct(c.global_60_40)}</td></tr>`).join('')}</tbody></table></div>
      <details class="method"><summary>All ${grid.length} variants on the design period (chosen one highlighted)</summary>
      <p class="sub">Score: mean Sharpe gain over the same-level stock/Treasury mix across levels 20-80, eligible only with no deeper fall at any of them.
      Probability of backtest overfitting ${R.pbo.pbo.toFixed(2)} (${R.pbo.combinations.toLocaleString()} train/test splits); deflated Sharpe ratio of the chosen variant ${R.dsr.dsr.toFixed(2)}.</p>
      <div class="scroll-x"><table class="table"><thead><tr><th class="left">Variant</th><th>Sharpe gain</th><th>No deeper falls</th><th>Level 60 Sharpe</th><th>Mix</th><th>Level 60 fall</th><th>Mix</th></tr></thead>
      <tbody>${grid.map(g => `<tr${g.label === R.label ? ' class="base"' : ''}><td class="left">${esc(g.label)}${g.label === R.label ? ' · chosen' : ''}</td>
        <td class="${g.sharpe_gain >= 0 ? 'pos' : 'neg'}">${(g.sharpe_gain >= 0 ? '+' : '') + g.sharpe_gain.toFixed(3)}</td><td>${g.dd_ok ? 'yes' : 'no'}</td>
        <td>${g.m_sharpe_60.toFixed(2)}</td><td class="muted">${g.b_sharpe_60.toFixed(2)}</td><td>${pct(g.m_dd_60)}</td><td class="muted">${pct(g.b_dd_60)}</td></tr>`).join('')}</tbody></table></div></details>`;
  }, 0);
}

// ---------------------------------------------------------------- Compare
function renderCompare() {
  document.title = 'RiskPath Compare: BlackRock, Vanguard, Yale and our rule';
  $('#app').innerHTML = `
  <section class="hero compact"><span class="pill">Real funds · public recipes · same building blocks · costs included</span><h1>Institutions vs our rule</h1>
    <p>Real BlackRock and Vanguard allocation funds, plus the public Yale endowment and All Weather recipes, against a rule built from the same index funds that decides each month where to take risk.</p>
    ${segs('cmode', [['lab', 'Institutions vs our rule'], ['models', 'Our earlier models']], state.cmode)}</section>
  <div id="cmode-body"></div>`;
  bindSegs('cmode', v => { state.cmode = v; for (const c of charts.values()) c.dispose(); charts.clear(); v === 'lab' ? renderLab() : renderModelsCompare(); });
  state.cmode === 'lab' ? renderLab() : renderModelsCompare();
}
function renderModelsCompare() {
  state.cmode = 'models';
  $('#cmode-body').innerHTML = `
  <div class="card"><h2>Our earlier models</h2><p class="sub">Four ways to spend the same risk budget (v3, v4 and two references), on the same dates. Pick a risk level and a period.</p></div>
  <div class="card controls"><div>${levelSlider('clvl', state.level)}</div>
    <div><label>Period</label><div id="cper-w"></div></div></div>
  <div id="cmp"><p class="loading">Loading comparison…</p></div>`;
  loadCompare().then(() => {
    const P = COMPARE.periods;
    $('#cper-w').innerHTML = segs('cper', [['holdout', `${P.holdout[0].slice(0, 4)}-now (holdout)`], ['design', `${P.design[0].slice(0, 4)}-${P.design[1].slice(0, 4)}`], ['full', `${P.full[0].slice(0, 4)}-now`]], state.period);
    bindSegs('cper', v => { state.period = v; drawCompare(); });
    $('#clvl').addEventListener('input', e => { state.level = Number(e.target.value); $('#clvl-v').textContent = state.level; $('#clvl-n').textContent = LEVEL_NAMES[state.level]; drawCompare(); });
    drawCompare();
  }).catch(err => { $('#cmp').innerHTML = `<p class="status error">${esc(err.message)}</p>`; });
}
function drawCompare() {
  const C = COMPARE, lv = String(state.level), per = state.period, row = C.levels[lv], keys = Object.keys(C.models);
  const [p0, p1] = C.periods[per], i0 = C.dates.indexOf(p0), dates = C.dates.slice(Math.max(0, i0));
  const navFrom = nav => { const s = nav.slice(Math.max(0, i0)), base = i0 > 0 ? nav[i0 - 1] : 1; return s.map(v => v / base); };
  const dd = nav => { let peak = 1; return nav.map(v => { peak = Math.max(peak, v); return v / peak - 1; }); };
  const best = f => keys.reduce((a, k) => f(row[k][per]) > f(row[a][per]) ? k : a, keys[0]);
  const bS = best(s => s.sharpe), bD = best(s => s.max_drawdown), bR = best(s => s.cagr);
  const g = C.global_6040[per];
  const series = keys.map(k => ({k, name: C.models[k].name, nav: navFrom(row[k].nav), color: COMPARE_COLORS[k]}))
    .concat([{k: 'global', name: 'Global 60/40', nav: navFrom(C.global_6040.nav), color: COMPARE_COLORS.global}]);
  const eq = C.equal_risk_holdout;
  $('#cmp').innerHTML = `
  <div class="card"><h2>Level ${lv}: ${esc(LEVEL_NAMES[state.level])}, ${p0.slice(0, 4)} to ${p1.slice(0, 7)}</h2>
    <p class="sub">Every model gets the same risk budget at this level: the long-run volatility of a ${lv}/${100 - lv} stock/Treasury mix. Best in each column in bold.</p>
    <div class="scroll-x"><table class="table"><thead><tr><th class="left">Model</th><th>Funds</th><th>Return a year</th><th>Volatility</th><th>Sharpe</th><th>Biggest fall</th><th>Worst 12 months</th><th></th></tr></thead>
    <tbody>${keys.map(k => { const x = row[k][per], m = C.models[k];
      return `<tr><td class="left"><i class="swatch" style="background:${COMPARE_COLORS[k]}"></i><b>${esc(m.name)}</b><div class="tiny">${m.tickers.join(', ')}</div></td><td>${m.funds}</td>
        <td>${k === bR ? '<b>' + pct(x.cagr) + '</b>' : pct(x.cagr)}</td><td>${pct(x.vol)}</td><td>${k === bS ? '<b>' + x.sharpe.toFixed(2) + '</b>' : x.sharpe.toFixed(2)}</td>
        <td>${k === bD ? '<b>' + pct(x.max_drawdown) + '</b>' : pct(x.max_drawdown)}</td><td>${pct(x.worst_12m)}</td>
        <td><a data-nav href="./?view=model&model=${k}">Model</a> · <a data-nav href="./?view=plan&model=${k}">Plan</a></td></tr>`; }).join('')}
      <tr class="muted"><td class="left"><i class="swatch" style="background:${COMPARE_COLORS.global}"></i>Global 60/40<div class="tiny">36% VTI, 24% VEA, 40% IEF, every level</div></td><td>3</td>
        <td>${pct(g.cagr)}</td><td>${pct(g.vol)}</td><td>${g.sharpe.toFixed(2)}</td><td>${pct(g.max_drawdown)}</td><td>${pct(g.worst_12m)}</td><td></td></tr></tbody></table></div>
    <p class="note">Models with rules run below their budget on average, so they often show lower volatility than the Classic mix at the same level. The table below compares them at equal realized risk.</p></div>

  <div class="card"><div class="row-head"><div><h2>Growth of $10,000</h2><p class="sub">Log scale. Drawdown from the previous high below.</p></div></div><div id="cmp-perf" class="chart"></div></div>

  <div class="card"><h2>Same realized risk, ${C.periods.holdout[0].slice(0, 4)} to now</h2>
    <p class="sub">For each benchmark, the highest level of each model whose realized volatility is no higher. This is the fair way to compare models that do not spend their whole budget.</p>
    <div class="scroll-x"><table class="table"><thead><tr><th class="left">Benchmark</th><th class="left">Model</th><th>Level</th><th>Volatility</th><th>Return</th><th>Sharpe</th><th>Biggest fall</th></tr></thead>
    <tbody>${Object.entries(eq).map(([b, e]) => [`<tr class="base"><td class="left"><b>${esc(b)}</b></td><td class="left">benchmark</td><td></td><td>${pct(e.bench.vol)}</td><td>${pct(e.bench.cagr)}</td><td>${e.bench.sharpe.toFixed(2)}</td><td>${pct(e.bench.max_drawdown)}</td></tr>`]
      .concat(Object.entries(e.models).map(([k, x]) => `<tr><td></td><td class="left"><i class="swatch" style="background:${COMPARE_COLORS[k]}"></i>${esc(C.models[k].name)}</td><td>${x.level}</td>
        <td>${pct(x.vol)}</td><td>${pct(x.cagr)}</td><td>${x.sharpe.toFixed(2)}</td><td>${pct(x.max_drawdown)}</td></tr>`)).join('')).join('')}</tbody></table></div></div>

  <div class="card"><h2>Crises, level ${lv}</h2><p class="sub">Peak-to-trough loss inside each crisis window.</p>
    <div class="scroll-x"><table class="table"><thead><tr><th class="left">Crisis</th>${keys.map(k => `<th>${esc(C.models[k].short)}</th>`).join('')}</tr></thead>
    <tbody>${row.core.crises.map((c, i) => `<tr><td class="left">${esc(c.name)}</td>${keys.map(k => { const f = row[k].crises[i]?.fall; return `<td><span class="cellchip" style="${divColor(f / .5)}">${pct(f)}</span></td>`; }).join('')}</tr>`).join('')}</tbody></table></div></div>

  <div class="grid2 section">${keys.map(k => `<div class="card"><h3><i class="swatch" style="background:${COMPARE_COLORS[k]}"></i>${esc(C.models[k].name)}</h3><p>${esc(C.models[k].about)}</p>
    <p class="tiny">${esc(MODEL_NOTES[k])}</p></div>`).join('')}</div>
  ${C.versions ? versionsHtml(C.versions) : ''}`;
  const a = 10000;
  draw('cmp-perf', {
    legend: {top: 0, left: 0, textStyle: {color: '#6e6e73'}},
    tooltip: {...TIP, trigger: 'axis', formatter: ps => `<b>${dates[ps[0].dataIndex]}</b><br>` + ps.filter(p => p.seriesIndex < series.length).map(p => `${p.marker}${esc(p.seriesName)}: ${usd(p.value)}`).join('<br>')},
    grid: [{left: 8, right: 16, top: 34, height: '54%', containLabel: true}, {left: 8, right: 16, top: '70%', bottom: 46, containLabel: true}],
    axisPointer: {link: [{xAxisIndex: 'all'}]},
    dataZoom: [{type: 'inside', xAxisIndex: [0, 1]}, {type: 'slider', xAxisIndex: [0, 1], height: 18, bottom: 6, borderColor: '#e6e6eb', fillerColor: '#257de014', handleStyle: {color: '#257de0'}}],
    xAxis: [{type: 'category', data: dates, boundaryGap: false, ...AXIS, axisLabel: {show: false}}, {type: 'category', gridIndex: 1, data: dates, boundaryGap: false, ...AXIS}],
    yAxis: [{type: 'log', min: Math.min(...series.flatMap(x => x.nav)) * a * 0.95, ...AXIS, axisLabel: {color: '#6e6e73', formatter: short$}},
      {type: 'value', gridIndex: 1, max: 0, ...AXIS, axisLabel: {color: '#6e6e73', formatter: v => Math.round(v * 100) + '%'}}],
    series: series.map(x => ({name: x.name, type: 'line', data: x.nav.map(v => v * a), symbol: 'none', lineStyle: {width: x.k === 'global' ? 1.2 : 2, color: x.color, type: x.k === 'global' ? 'dashed' : 'solid'}, itemStyle: {color: x.color}}))
      .concat(series.map(x => ({name: x.name, type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: dd(x.nav), symbol: 'none', lineStyle: {width: 1, color: x.color, type: x.k === 'global' ? 'dashed' : 'solid'}, tooltip: {show: false}}))),
  }, narrow() ? 420 : 500);
}
// ---------------------------------------------------------------- Institutions vs our rule (lab.json)
const LAB_COLORS = {ours: '#257de0', blackrock: '#1d1d1f', vanguard: '#b5332e', yale: '#6a4ce2', all_weather: '#d9a21b', us_6040: '#8e8e93', variant: '#c9d8ef'};
const LAB_GROUPS = [['blackrock', 'BlackRock AOK to AOA'], ['vanguard', 'Vanguard LifeStrategy'],
  ['yale', 'Yale-style'], ['all_weather', 'All Weather-style'], ['us_6040', 'US 60/40']];
const instById = id => LAB.institutions.find(x => x.id === id);
function labVerdict(m) {
  const ds = m.ours.sharpe - m.inst.sharpe;
  if (ds > 0 && m.p_sharpe < 0.10) return ['pos', 'Better, significant'];
  if (ds > 0) return ['pos', 'Ahead, p ≥ 0.10'];
  return ['neg', 'Behind'];
}
function renderLab() {
  $('#cmode-body').innerHTML = `<div id="lab"><p class="loading">Loading the lab…</p></div>`;
  loadLab().then(drawLab).catch(err => { $('#lab').innerHTML = `<p class="status error">${esc(err.message)}</p>`; });
}
function drawLab() {
  const L = LAB, per = state.lper, S = L.stats[per], [p0, p1] = L.periods[per];
  const M = S.matched, ids = L.institutions.map(x => x.id);
  const ahead = ids.filter(i => M[i].ours.sharpe > M[i].inst.sharpe).length;
  const sig = ids.filter(i => labVerdict(M[i])[1] === 'Better, significant').length;
  const shallower = ids.filter(i => M[i].ours.max_drawdown > M[i].inst.max_drawdown).length;
  const moreRet = ids.filter(i => M[i].ours.cagr > M[i].inst.cagr).length;
  const tgt = state.ltarget, avg = L.ours_avg[per][tgt], now = L.ours_now[tgt];
  const cols = ['blackrock_60', 'vanguard_60', 'yale', 'all_weather', 'us_6040'];
  const held = r => Object.entries(r).filter(([k, v]) => k !== 'cash' && v > 0.005).length;
  $('#lab').innerHTML = `
  <div class="card controls"><div><label>Period</label>${segs('lper', [['holdout', `${p0Of('holdout')}-now (holdout)`], ['design', `${p0Of('design')}-${L.periods.design[1].slice(0, 4)} (design)`], ['full', `${p0Of('full')}-now`]], per)}</div>
    <div><label>Chart</label>${segs('lview', [['ret', 'Return vs risk'], ['dd', 'Biggest fall vs risk']], state.lview)}</div></div>

  <div class="card"><div class="row-head"><div><h2>${state.lview === 'ret' ? 'Return vs risk' : 'Biggest fall vs risk'}, ${p0.slice(0, 7)} to ${p1.slice(0, 7)}</h2>
    <p class="sub">${state.lview === 'ret' ? 'Each dot is one portfolio. Further left is less risky, higher is more return, so up and to the left is better.' : 'Each dot is one portfolio. Higher means a smaller worst fall from a peak, so up and to the left is better.'}
    The blue line is our rule at risk targets from 3% to 14%. Real fund returns are net of their fees.</p></div>
    <label class="tiny nowrap"><input type="checkbox" id="lvar" ${state.lvariants ? 'checked' : ''}> show the 7 variants we did not pick</label></div>
    <div id="lab-scatter" class="chart"></div></div>

  <div class="kpis">
    <div class="kpi"><span>Higher Sharpe at the same risk</span><strong>${ahead} of ${ids.length}</strong><small>${sig} significant at 10%</small></div>
    <div class="kpi"><span>Smaller worst fall</span><strong>${shallower} of ${ids.length}</strong><small>at the same or lower volatility</small></div>
    <div class="kpi"><span>Higher return</span><strong>${moreRet} of ${ids.length}</strong><small>at the same or lower volatility</small></div>
    <div class="kpi"><span>Our rule</span><strong>${esc(L.meta.name)}</strong><small>${esc(L.meta.chosen_label)}</small></div></div>

  <div class="card"><h2>Head to head at the same risk</h2>
    <p class="sub">For each portfolio, our rule at the highest risk target whose realized volatility over the same months is not higher. p is the chance of seeing our Sharpe edge by luck (stationary bootstrap, 12-month blocks).</p>
    <div class="scroll-x"><table class="table"><thead><tr><th class="left">Portfolio</th><th>Return</th><th>Volatility</th><th>Biggest fall</th><th class="left">Our rule</th><th>Return</th><th>Volatility</th><th>Biggest fall</th><th>Sharpe them / us</th><th>p</th><th class="left">Verdict</th></tr></thead>
    <tbody>${ids.map(i => { const x = instById(i), m = M[i], [cls, txt] = labVerdict(m);
      return `<tr><td class="left"><i class="swatch" style="background:${LAB_COLORS[x.group]}"></i><b>${esc(x.name)}</b><div class="tiny">${esc(x.kind)}${m.from > p0 ? `, from ${m.from.slice(0, 7)}` : ''}</div></td>
        <td>${pct(m.inst.cagr)}</td><td>${pct(m.inst.vol)}</td><td>${pct(m.inst.max_drawdown)}</td>
        <td class="left nowrap">target ${Math.round(m.target * 100)}%</td><td class="${m.ours.cagr >= m.inst.cagr ? 'pos' : 'neg'}">${pct(m.ours.cagr)}</td><td>${pct(m.ours.vol)}</td><td class="${m.ours.max_drawdown >= m.inst.max_drawdown ? 'pos' : 'neg'}">${pct(m.ours.max_drawdown)}</td>
        <td class="nowrap">${m.inst.sharpe.toFixed(2)} / <b>${m.ours.sharpe.toFixed(2)}</b></td><td>${m.p_sharpe.toFixed(2)}</td><td class="left ${cls} nowrap">${txt}</td></tr>`; }).join('')}</tbody></table></div>
    <p class="note">BlackRock's funds start in Nov 2008; before that the same sleeves are used with weights estimated from each fund's own returns. Yale-style and All Weather-style are public recipes rebuilt from index funds, not the real Yale portfolio or Bridgewater's fund.</p></div>

  <div class="card"><div class="row-head"><div><h2>Growth of $10,000 against one portfolio</h2><p class="sub">Our rule at the matched risk target. Drawdown from the previous high below.</p></div>
    <div>${segs('lpick', [['blackrock_60', 'BlackRock AOR'], ['vanguard_60', 'Vanguard 60/40'], ['yale', 'Yale-style'], ['all_weather', 'All Weather'], ['us_6040', 'US 60/40']], state.lpick)}</div></div>
    <div id="lab-growth" class="chart"></div></div>

  <div class="card"><div class="row-head"><div><h2>What each one holds</h2><p class="sub">Share of the portfolio in each building block. Our rule changes every month; "average" is over the period chosen above, "today" is next month's weights.</p></div>
    <div><label class="tiny">Our risk target</label>${segs('ltgt', [['6', '6%'], ['9', '9%'], ['12', '12%']], tgt)}</div></div>
    <div class="scroll-x"><table class="table"><thead><tr><th class="left">Building block</th>${cols.map(c => `<th>${esc(instById(c).ticker)}</th>`).join('')}<th>Ours, average</th><th>Ours, today</th></tr></thead>
    <tbody>${L.rows.map(([k, label]) => `<tr><td class="left">${esc(label)}</td>${cols.map(c => holdCell(instById(c).holdings[k])).join('')}${holdCell(avg[k], true)}${holdCell(now.rows[k], true)}</tr>`).join('')}
      <tr class="total"><td class="left">Asset classes held</td>${cols.map(c => `<td>${held(instById(c).holdings)}</td>`).join('')}<td>${held(avg)}</td><td>${held(now.rows)}</td></tr></tbody></table></div>
    <p class="note">Today the trend test passes for ${Object.entries(now.trend_on).filter(([, v]) => v).map(([k]) => esc(L.sleeves[k].label)).join(', ')}.
    Our rule only spreads money over the Yale-style blocks that pass, so when bonds, TIPS and REITs are all in a downtrend it holds stocks and cash. Holdings for BlackRock are ${esc(instById('blackrock_60').holdings_note)}; Vanguard's are its ${esc(instById('vanguard_60').holdings_note)}.</p></div>

  <div class="card"><h2>Crises</h2><p class="sub">Peak-to-trough loss inside each window.</p>
    <div class="scroll-x"><table class="table"><thead><tr><th class="left">Crisis</th>${cols.map(c => `<th>${esc(instById(c).ticker)}</th>`).join('')}<th>Ours 6%</th><th>Ours 9%</th><th>Ours 12%</th></tr></thead>
    <tbody>${Object.entries(L.crises).map(([c, x]) => `<tr><td class="left">${esc(c)}</td>${cols.map(k => crisisCell(x.inst[k])).join('')}${['6', '9', '12'].map(t => crisisCell(x.ours[t])).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="note">The 2000-02 window starts in Jul 2000, the start of the lab data. BlackRock's numbers before Nov 2008 are the reconstruction.</p></div>

  ${labMethodHtml()}`;
  bindSegs('lper', v => { state.lper = v; drawLab(); });
  bindSegs('lview', v => { state.lview = v; drawLab(); });
  bindSegs('lpick', v => { state.lpick = v; drawLabGrowth(); });
  bindSegs('ltgt', v => { state.ltarget = v; drawLab(); });
  $('#lvar').addEventListener('change', e => { state.lvariants = e.target.checked; drawLabScatter(); });
  drawLabScatter();
  drawLabGrowth();
}
const p0Of = per => LAB.periods[per][0].slice(0, 4);
const holdCell = (v, ours = false) => !v || v < 0.0005 ? '<td class="muted">–</td>' :
  `<td><span class="cellchip" style="background:${ours ? '#257de0' : '#1d1d1f'}${Math.round(20 + 200 * Math.min(v, 1)).toString(16).padStart(2, '0')};color:${v > .45 ? '#fff' : '#1d1d1f'}">${pct(v, 0)}</span></td>`;
const crisisCell = f => f === null || f === undefined ? '<td class="muted">–</td>' : `<td><span class="cellchip" style="${divColor(f / .5)}">${pct(f)}</span></td>`;
function drawLabScatter() {
  const L = LAB, per = state.lper, S = L.stats[per], yKey = state.lview === 'ret' ? 'cagr' : 'max_drawdown';
  const pt = (s, name, extra = {}) => ({value: [s.vol * 100, s[yKey] * 100], name, s, ...extra});
  const series = [];
  if (state.lvariants) L.variants.filter(v => !v.chosen).forEach(v => series.push({name: 'Other variants', type: 'line', symbol: 'circle', symbolSize: 4, z: 1,
    lineStyle: {color: LAB_COLORS.variant, width: 1.2}, itemStyle: {color: LAB_COLORS.variant},
    data: L.targets.map(t => { const [vol, cagr, sh, dd] = v.periods[per][t]; return pt({vol, cagr, sharpe: sh, max_drawdown: dd}, v.label); })}));
  series.push({name: 'Our rule', type: 'line', symbol: 'circle', symbolSize: 7, z: 5, lineStyle: {color: LAB_COLORS.ours, width: 3}, itemStyle: {color: LAB_COLORS.ours},
    label: {show: true, position: 'top', color: LAB_COLORS.ours, fontSize: 10, formatter: p => ['3', '6', '9', '12', '14'].includes(L.targets[p.dataIndex]) ? L.targets[p.dataIndex] + '%' : ''},
    data: L.targets.map(t => pt(S.ours[t], `Our rule, target ${t}%`))});
  for (const [g, gname] of LAB_GROUPS) {
    const xs = L.institutions.filter(x => x.group === g);
    series.push({name: gname, type: xs.length > 1 ? 'line' : 'scatter', symbol: g === 'us_6040' ? 'diamond' : 'rect', symbolSize: 11, z: 4,
      lineStyle: {color: LAB_COLORS[g], width: 1.5, type: 'dashed'}, itemStyle: {color: LAB_COLORS[g]},
      label: {show: true, position: g === 'vanguard' ? 'left' : 'right', color: LAB_COLORS[g], fontSize: 11, fontWeight: 600, formatter: p => p.data.short},
      data: xs.map(x => pt(S.inst[x.id], x.name, {short: x.group === 'blackrock' || x.group === 'vanguard' ? x.ticker : x.ticker.replace('-style', '')}))});
  }
  const all = series.flatMap(s => s.data.map(d => d.value));
  const xs = all.map(v => v[0]), ys = all.map(v => v[1]);
  draw('lab-scatter', {
    legend: {top: 0, left: 0, textStyle: {color: '#6e6e73', fontSize: 11}, data: ['Our rule', ...LAB_GROUPS.map(g => g[1])]},
    tooltip: {...TIP, trigger: 'item', formatter: p => { const s = p.data.s; return `<b>${esc(p.data.name)}</b><br>Return ${pct(s.cagr)} a year<br>Volatility ${pct(s.vol)}<br>Sharpe ${s.sharpe.toFixed(2)}<br>Biggest fall ${pct(s.max_drawdown)}`; }},
    grid: {left: 8, right: 30, top: narrow() ? 104 : 56, bottom: 30, containLabel: true},
    xAxis: {type: 'value', name: 'Volatility a year', nameLocation: 'middle', nameGap: 26, min: Math.floor(Math.min(...xs)) - .5, max: Math.ceil(Math.max(...xs)) + .5, ...AXIS, axisLabel: {color: '#6e6e73', formatter: v => v + '%'}},
    yAxis: {type: 'value', name: state.lview === 'ret' ? 'Return a year' : 'Biggest fall', min: Math.floor(Math.min(...ys) - .5), max: Math.ceil(Math.max(...ys) + .5), ...AXIS, axisLabel: {color: '#6e6e73', formatter: v => v + '%'}},
    series,
  }, narrow() ? 480 : 480);
}
function drawLabGrowth() {
  const L = LAB, per = state.lper, [p0, p1] = L.periods[per], i0 = L.dates.indexOf(p0), i1 = L.dates.indexOf(p1) + 1, id = state.lpick, m = L.stats[per].matched[id];
  const t = String(Math.round(m.target * 100)), inst = instById(id);
  const ri = L.returns[id].slice(i0, i1), ro = L.returns['ours_' + t].slice(i0, i1), dates = L.dates.slice(i0, i1);
  const navOf = r => { let v = 1; return r.map(x => (v *= 1 + (x ?? 0))); };
  const dd = nav => { let pk = 1; return nav.map(v => { pk = Math.max(pk, v); return v / pk - 1; }); };
  const a = 10000, ni = navOf(ri), no = navOf(ro);
  const sr = [{name: `Our rule, target ${t}%`, nav: no, color: LAB_COLORS.ours}, {name: inst.name, nav: ni, color: LAB_COLORS[inst.group]}];
  draw('lab-growth', {
    legend: {top: 0, left: 0, textStyle: {color: '#6e6e73'}},
    tooltip: {...TIP, trigger: 'axis', formatter: ps => `<b>${dates[ps[0].dataIndex]}</b><br>` + ps.filter(p => p.seriesIndex < 2).map(p => `${p.marker}${esc(p.seriesName)}: ${usd(p.value)}`).join('<br>')},
    grid: [{left: 8, right: 16, top: 34, height: '56%', containLabel: true}, {left: 8, right: 16, top: '72%', bottom: 26, containLabel: true}],
    axisPointer: {link: [{xAxisIndex: 'all'}]},
    xAxis: [{type: 'category', data: dates, boundaryGap: false, ...AXIS, axisLabel: {show: false}}, {type: 'category', gridIndex: 1, data: dates, boundaryGap: false, ...AXIS}],
    yAxis: [{type: 'log', min: Math.min(...ni, ...no) * a * .95, ...AXIS, axisLabel: {color: '#6e6e73', formatter: short$}},
      {type: 'value', gridIndex: 1, max: 0, ...AXIS, axisLabel: {color: '#6e6e73', formatter: v => Math.round(v * 100) + '%'}}],
    series: sr.map(x => ({name: x.name, type: 'line', data: x.nav.map(v => v * a), symbol: 'none', lineStyle: {width: 2, color: x.color}, itemStyle: {color: x.color}}))
      .concat(sr.map(x => ({name: x.name, type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: dd(x.nav), symbol: 'none', lineStyle: {width: 1, color: x.color}, tooltip: {show: false}}))),
  }, narrow() ? 380 : 440);
}
function labMethodHtml() {
  const L = LAB, H = L.stats.holdout.matched, ids = L.institutions.map(x => x.id), D = L.design;
  const ddGain = ids.map(i => H[i].ours.max_drawdown - H[i].inst.max_drawdown), retGap = ids.map(i => H[i].ours.cagr - H[i].inst.cagr);
  const rng = a => `${(100 * Math.min(...a)).toFixed(1)} to ${(100 * Math.max(...a)).toFixed(1)}`;
  const sw = L.institutions.filter(x => x.group === 'blackrock').map(x => `${x.ticker} R² ${x.style.r2.toFixed(2)}`).join(', ');
  return `<div class="grid2 section">
  <div class="card"><h2>How our rule works</h2>
    <p>Same 13 building blocks the institutions use (index funds for US large, mid and small caps, developed and emerging stocks, US and non-US bonds, TIPS, REITs, long and intermediate Treasuries, commodities and gold), plus T-bills. Each month end, using only data up to then:</p>
    <ol class="tiny" style="line-height:1.6;padding-left:18px">
      <li><b>Trend.</b> A block is held only if its return over the past 12 months, skipping the last one, beat T-bills (Moskowitz, Ooi and Pedersen 2012).</li>
      <li><b>Split.</b> Money goes to the blocks that pass in Yale-style proportions (Swensen 2005), renormalised.</li>
      <li><b>Risk budget.</b> The mix is scaled so its forecast volatility equals your target (EWMA volatility with a 3-month half-life, correlations with 24 months). The rest sits in T-bills. No borrowing, no shorting.</li>
      <li><b>Costs.</b> 10 bp per dollar traded, on top of the funds' own fees.</li></ol>
    <p class="tiny">The rule was picked from 8 written-down variants (two trend tests, two ways to split, two volatility speeds) on ${L.periods.design[0].slice(0, 4)}-${L.periods.design[1].slice(0, 4)} data only, then frozen before the holdout was run. <a href="${REPO}/blob/main/${L.meta.protocol}" target="_blank" rel="noopener">Protocol</a>.</p></div>
  <div class="card"><h2>What the test found</h2>
    <p>Holdout ${L.periods.holdout[0].slice(0, 7)} to ${L.meta.last.slice(0, 7)}, at the same or lower volatility than each portfolio:</p>
    <ul class="tiny" style="line-height:1.6;padding-left:18px">
      <li><b>Smaller falls, every time.</b> Worst fall shallower by ${rng(ddGain)} percentage points.</li>
      <li><b>Return: mixed.</b> Our return minus theirs: ${rng(retGap)} points a year. Ahead of the most cautious funds, Yale-style and All Weather-style; behind the 40/60, 60/40 and 80/20 funds and the US 60/40 in a long US stock bull market.</li>
      <li><b>No win is statistically clear.</b> No Sharpe gain has p below 0.10, so by the protocol none counts as a win.</li>
      <li><b>Picking the variant was not robust.</b> Probability of backtest overfitting ${D.pbo} (above 0.5 means the in-sample best usually lands in the bottom half out of sample); deflated Sharpe ratio ${D.dsr}. In the holdout the chosen variant was not the best of the 8.</li>
      <li><b>One known weakness.</b> When no stocks pass the trend test and bonds alone cannot reach the target, the rule puts everything in the most volatile block left. In Oct 2008 that was 100% TIPS, which fell 8.8% that month. We left this in rather than fix it after seeing the result.</li></ul>
    <p class="tiny">BlackRock reconstruction before Nov 2008: weights from style analysis (Sharpe 1992) on 2008-2026 returns, ${sw}.</p></div></div>`;
}

const MODEL_NOTES = {
  core: 'Strength: the best record at the same risk, with the smallest falls. Weakness: everything rides on US stocks and US Treasuries; it lost to the plain mix in quick crash-and-rebound years.',
  diversified: 'Strength: does not depend on one country or one bond market; gold and non-US stocks help in inflation or a weak dollar. Weakness: non-US stocks lagged after 2010 and it trades more. It did not beat Core in the test.',
  parity: 'Strength: balanced risk with no signals to follow. Weakness: with no trend rule it held everything through 2022, when stocks and bonds fell together.',
  classic: 'Strength: simple, cheap, nothing to follow. Weakness: the deepest falls at every level, since nothing ever steps aside.',
};
function versionsHtml(V) {
  return `<div class="card"><h2>How the model evolved</h2><p class="sub">Each version on its own walk-forward record, beside a 60/40 on the same dates. Earlier versions are shown for the record and are not offered in the planner.</p>
    <div class="scroll-x"><table class="table"><thead><tr><th class="left">Version</th><th class="left">What it held</th><th>Period</th><th>Return</th><th>Volatility</th><th>Sharpe</th><th>60/40 Sharpe</th><th>Biggest fall</th><th>60/40 fall</th><th class="left">Why it was replaced</th></tr></thead>
    <tbody>${V.map(v => `<tr><td class="left"><b>${esc(v.name)}</b></td><td class="left tiny" style="min-width:150px">${esc(v.held)}</td><td style="white-space:nowrap">${esc(v.period)}</td><td>${pct(v.cagr)}</td><td>${pct(v.vol)}</td>
      <td class="${v.sharpe >= v.bench_sharpe ? 'pos' : 'neg'}">${v.sharpe.toFixed(2)}</td><td class="muted">${v.bench_sharpe.toFixed(2)}</td><td>${pct(v.max_drawdown)}</td><td class="muted">${pct(v.bench_max_drawdown)}</td>
      <td class="left tiny" style="min-width:260px">${esc(v.why)}</td></tr>`).join('')}</tbody></table></div>
    <p class="note">Each version on its own walk-forward record, beside a 60/40 on the same dates (TSP C 60% / F 40% for v1; VTI 60% / IEF 40% from 2000 for the others).
    v1's low volatility comes from the G Fund, which cannot lose principal and is not available outside the federal Thrift Savings Plan.</p></div>`;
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
  <section class="hero"><span class="pill">Plan · ${esc(modelName())} · ${SITE.paths.paths} simulated futures per risk level</span><h1>Will I reach my goal?</h1>
    <p>Change any number. Results update instantly.</p></section>
  ${modelPicker('plan')}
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
  bindModelPicker('plan');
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
  const q = new URLSearchParams({view: 'plan', model: state.model, ...Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, String(v)]))});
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
    <div class="scroll-x"><table class="table levels"><thead><tr><th>Level</th><th class="left">Profile</th><th>P(reach goal)</th><th>Median</th><th>5th percentile</th><th>P(drawdown &gt; ${p.maxfall}%)</th><th>Stocks</th></tr></thead>
    <tbody>${rows.map(r => { const lo = quantile(simulate(r.level, p.years, p.initial, p.monthly).w, .05);
      return `<tr class="lvrow${r.level === level ? ' sel' : ''}" data-level="${r.level}"><td><b>${r.level}</b></td>
        <td class="left">${LEVEL_NAMES[r.level]}${r.level === rec.level ? ' <span class="badge good">Suggested</span>' : ''}</td>
        <td><span class="cellchip" style="${vsTarget(r.success, conf)}">${chance(r.success)}</span></td><td>${usd(r.median)}</td><td>${usd(lo)}</td>
        <td><span class="cellchip" style="${r.fallRisk > FALL_LIMIT_CHANCE ? divColor(-Math.min(1, r.fallRisk / .6)) : ''}">${chance(r.fallRisk)}</span></td>
        <td>${pct(stocksOf(SITE.levels[String(r.level)]), 0)}</td></tr>`; }).join('')}</tbody></table></div></div>

  <div class="card"><h2>Range of outcomes</h2><p class="sub">Risk level ${level}. Median, 5th and 95th percentiles of ${SITE.paths.paths} simulated paths.</p><div id="pfan" class="chart"></div></div>

  <div class="card"><h2>Forward stress scenarios</h2><p class="sub">Your plan at risk level ${level} if the next years resemble past economic regimes.</p>${scenarioTable(scenarioRows(level, p.years, p.initial, p.monthly, target), target)}</div>

  <div class="card"><h2>Implementation</h2><p class="sub">Orders for ${usd(p.initial)} today and ${usd(p.monthly)} each month at risk level ${level}.</p>
    <div id="orders"></div>
    <ol class="steps">
      <li>Use a brokerage account with commission-free ETFs and fractional shares.</li>
      <li>Buy each fund by dollar amount ("Buy now").</li>
      <li>${SITE.meta.trend === false || state.model === 'classic' ? 'Rebalance back to these weights once a month, right after the month ends.' : 'Check the model once a month, right after the month ends. When a trend breaks or risk jumps, it moves part of the money to BIL; follow it within a few days.'}
        At level ${level} the model traded about ${pct(SITE.levels[String(level)].track.turnover, 0)} of the portfolio a year on average.</li>
      <li>Hold it in a tax-advantaged account if you can: monthly switches in a taxable account create taxable gains.</li>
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
  const t = {version: 1, source: state.model === 'core' ? 'riskpath-v3' : 'riskpath-' + state.model, assets: hs.map(h => h.t), weights, dataAsOf: SITE.meta.as_of,
    savedAt: new Date().toISOString(), goal: p.goal, years: p.years, monthly: p.monthly, level, verified};
  try { localStorage.setItem('riskpath.target.v1', JSON.stringify(t)); $('#save-status').innerHTML = 'Saved. <a href="./holdings.html">Open Holdings →</a>'; }
  catch (e) { $('#save-status').textContent = 'Could not save in this browser.'; }
}

// ---------------------------------------------------------------- start
loadSite().then(() => { footer(); route(); }).catch(err => {
  $('#app').innerHTML = `<div class="card"><h2>Could not load the model</h2><p class="status error">${esc(err.message)}</p></div>`;
});
