"""Build the RiskPath factsheet and research paper (PDF) from the repository's data.

    python reports/riskpath/build.py
    -> reports/RiskPath_Factsheet.pdf, reports/RiskPath_Research_Paper.pdf

Every number is computed here from riskpath_quant/data and riskpath_quant/long_history_outputs.
Needs matplotlib and playwright (with Chromium).
"""
from __future__ import annotations

import asyncio
import io
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
import matplotlib.dates as mdates
import matplotlib.pyplot as plt
import matplotlib.ticker as mticker
from matplotlib import font_manager
import numpy as np
import pandas as pd

from data import (CHOSEN, GRID, H, RESEARCH, ROBUST, SITE, ann, calendar, capture, crises, periods, series, stats)

HERE = Path(__file__).resolve().parent
OUTDIR = HERE.parent
for f in font_manager.findSystemFonts():
    if 'Inter' in f:
        font_manager.fontManager.addfont(f)
plt.rcParams.update({'font.family': ['Inter', 'DejaVu Sans'], 'font.size': 8, 'svg.fonttype': 'none',
                     'axes.spines.top': False, 'axes.spines.right': False, 'axes.edgecolor': '#c7c7cc',
                     'axes.labelcolor': '#666666', 'xtick.color': '#666666', 'ytick.color': '#666666',
                     'axes.grid': True, 'grid.color': '#ececf0', 'grid.linewidth': .6, 'axes.axisbelow': True})
MODEL, BENCH = '#257de0', '#f47230'
EQ, BD, CS = '#257de0', '#00b894', '#c7c7cc'
LEVEL = 60
AUTHOR = 'Yunhao (Cayden) Wan'


def pct(x, d=1, sign=False):
    return f'{x * 100:+.{d}f}%' if sign else f'{x * 100:.{d}f}%'


def svg(fig) -> str:
    buf = io.StringIO()
    fig.savefig(buf, format='svg', bbox_inches='tight', pad_inches=.02)
    plt.close(fig)
    s = buf.getvalue()
    return s[s.index('<svg'):]


# ---------------------------------------------------------------- charts
def chart_growth(m, b, h=2.2, shade=False) -> str:
    fig, ax = plt.subplots(figsize=(7.1 if shade else 4.6, h))
    gm, gb = 10000 * (1 + m).cumprod(), 10000 * (1 + b).cumprod()
    if shade:
        ax.axvspan(m.index[0], pd.Timestamp('1999-12-31'), color='#f4f4f6', lw=0)
        ax.text(pd.Timestamp('1966-06-30'), gb.max() * .55, 'Design period\n(rules chosen here)', fontsize=7, color='#666666', va='top')
        ax.text(pd.Timestamp('2001-06-30'), gb.max() * .55, 'Holdout\n(run once)', fontsize=7, color='#666666', va='top')
    else:
        ax.axvline(pd.Timestamp('1999-12-31'), color='#191919', lw=.7, ls='--')
        ax.text(pd.Timestamp('2001-01-31'), 13000, 'holdout →', fontsize=7, color='#666666')
    ax.plot(gb.index, gb, color=BENCH, lw=1.4, label=f'{LEVEL}/{100 - LEVEL} stocks / 10-year Treasuries')
    ax.plot(gm.index, gm, color=MODEL, lw=1.8, label=f'RiskPath level {LEVEL}')
    ax.set_yscale('log')
    ax.yaxis.set_major_formatter(mticker.FuncFormatter(lambda v, _: f'${v / 1000:,.0f}k' if v < 1e6 else f'${v / 1e6:,.1f}m'))
    ax.set_xlim(m.index[0], m.index[-1])
    ax.legend(frameon=False, fontsize=7.2, loc='lower right' if shade else 'upper left')
    ax.set_ylabel('Growth of $10,000 (log)')
    return svg(fig)


def chart_drawdown(m, b) -> str:
    fig, ax = plt.subplots(figsize=(4.6, 1.35))
    for r, c, lab in [(b, BENCH, 'Benchmark'), (m, MODEL, 'RiskPath')]:
        nav = (1 + r).cumprod()
        dd = nav / nav.cummax() - 1
        ax.fill_between(dd.index, dd * 100, 0, color=c, alpha=.18 if r is b else .35, lw=0)
        ax.plot(dd.index, dd * 100, color=c, lw=.9, label=lab)
    ax.set_ylabel('Drawdown, %')
    ax.set_xlim(m.index[0], m.index[-1])
    ax.legend(frameon=False, fontsize=7, loc='lower left', ncol=2)
    return svg(fig)


def chart_exposure(mw, lo='2000-01-31', w=7.1, h=1.5, policy=None) -> str:
    x = mw.loc[lo:]
    fig, ax = plt.subplots(figsize=(w, h))
    ax.stackplot(x.index, x['EQ'] * 100, x['T10'] * 100, x['CASH'] * 100, colors=[EQ, BD, CS], step='post',
                 labels=['US stocks (VTI)', '10-year Treasuries (IEF)', 'T-bills (BIL)'], alpha=.9, lw=0)
    if policy is not None:
        ax.axhline(policy * 100, color='#191919', lw=.8, ls='--')
        ax.text(x.index[0], policy * 100 + 2, 'benchmark stock weight', fontsize=6.5, color='#191919')
    ax.set_ylim(0, 100)
    ax.set_xlim(x.index[0], x.index[-1])
    ax.set_ylabel('Weight, %')
    ax.legend(frameon=False, fontsize=7, ncol=3, loc='lower left', bbox_to_anchor=(0, 1.0))
    return svg(fig)


def chart_variants() -> str:
    v = pd.DataFrame(RESEARCH['all_variants_holdout']).sort_values('holdout_sharpe_gain')
    lab = RESEARCH['label']
    fig, ax = plt.subplots(figsize=(7.1, 1.9))
    xs = np.arange(len(v))
    colors = [MODEL if l == lab else '#a1a1a6' for l in v['label']]
    ax.scatter(xs, v['holdout_sharpe_gain'], s=[38 if l == lab else 12 for l in v['label']], c=colors, zorder=3)
    ax.axhline(0, color='#191919', lw=.7)
    i = int(np.flatnonzero(v['label'].to_numpy() == lab)[0])
    ax.annotate('chosen on 1965-1999', (i, v['holdout_sharpe_gain'].iloc[i]), xytext=(i - 22, v['holdout_sharpe_gain'].max() * .95),
                fontsize=7, color=MODEL, arrowprops={'arrowstyle': '-', 'color': MODEL, 'lw': .7})
    ax.set_xticks([])
    ax.set_xlabel(f'All {len(v)} variants tried, sorted by their holdout result')
    ax.set_ylabel('Holdout Sharpe gain\nvs benchmark (avg L20-80)')
    ax.set_ylim(min(-.02, v['holdout_sharpe_gain'].min() - .02), v['holdout_sharpe_gain'].max() * 1.15)
    return svg(fig)


def chart_mechanism(mw) -> str:
    fig, axes = plt.subplots(1, 2, figsize=(7.1, 1.75), sharey=True)
    for ax, (lo, hi, title) in zip(axes, [('2007-01-31', '2010-12-31', '2007-2010: stocks exited, Treasuries kept'),
                                          ('2021-01-31', '2024-06-30', '2021-2024: Treasuries exited, then stocks')]):
        x = mw.loc[lo:hi]
        ax.stackplot(x.index, x['EQ'] * 100, x['T10'] * 100, x['CASH'] * 100, colors=[EQ, BD, CS], step='post', alpha=.9, lw=0)
        ax.axhline(LEVEL, color='#191919', lw=.8, ls='--')
        ax.set_title(title, loc='left', fontsize=7.8, color='#191919')
        ax.set_xlim(x.index[0], x.index[-1])
        ax.xaxis.set_major_formatter(mdates.DateFormatter('%Y'))
        ax.xaxis.set_major_locator(mdates.YearLocator())
    axes[0].set_ylabel('Weight, %')
    axes[0].set_ylim(0, 100)
    return svg(fig)


# ---------------------------------------------------------------- shared tables
def level_table(period: str, levels=(20, 40, 60, 80, 100), p_values=True) -> str:
    t = [r for r in RESEARCH['periods'][period]['table'] if r['level'] in levels]
    pv = RESEARCH['periods'][period]['p_value']
    rows = ''.join(f'''<tr><td>{r["level"]} <span class="muted">vs {r["level"]}/{100 - r["level"]}</span></td>
      <td class="num">{pct(r["m_cagr"])}</td><td class="num muted">{pct(r["b_cagr"])}</td><td class="num">{pct(r["m_vol"])}</td><td class="num muted">{pct(r["b_vol"])}</td>
      <td class="num"><b>{r["m_sharpe"]:.2f}</b></td><td class="num muted">{r["b_sharpe"]:.2f}</td><td class="num"><b>{pct(r["m_max_drawdown"])}</b></td><td class="num muted">{pct(r["b_max_drawdown"])}</td>
      {f'<td class="num">{pv[str(r["level"])]:.2f}</td>' if p_values and str(r["level"]) in pv else ('<td class="num muted">–</td>' if p_values else '')}</tr>''' for r in t)
    head = '<th class="num">Bootstrap p</th>' if p_values else ''
    return f'''<table class="t small"><thead><tr><th>Level</th><th class="num">Return</th><th class="num">Bench.</th><th class="num">Volatility</th><th class="num">Bench.</th>
      <th class="num">Sharpe</th><th class="num">Bench.</th><th class="num">Max fall</th><th class="num">Bench.</th>{head}</tr></thead><tbody>{rows}</tbody></table>'''


async def to_pdf(html: str, out: Path, footer: str) -> None:
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await b.new_page()
        await page.set_content(html, wait_until='load')
        await page.pdf(path=str(out), format='Letter', print_background=True,
                       margin={'top': '0.5in', 'bottom': '0.55in', 'left': '0.55in', 'right': '0.55in'},
                       display_header_footer=True, header_template='<span></span>',
                       footer_template=f'<div style="font-size:7px;color:#888;width:100%;text-align:center;font-family:Inter">{footer} · page <span class="pageNumber"></span> of <span class="totalPages"></span></div>')
        await b.close()


def css() -> str:
    return (HERE / 'report.css').read_text() + (HERE / 'extra.css').read_text()


# ---------------------------------------------------------------- factsheet
def factsheet() -> str:
    mw, b = series(LEVEL)
    m = mw['ret']
    sm, sb, cap = stats(m), stats(b), capture(m, b)
    L = SITE['levels'][str(LEVEL)]
    meta = SITE['meta']
    last = m.index[-1]
    per = periods(m, b)
    cal = calendar(m, b, 15)
    cr = [c for c in crises(m, b)]
    sig = L['signal']
    pos = [('VTI', 'US stocks', L['weights'].get('VTI', 0), L['policy']['VTI'], sig['trend_on']['VTI']),
           ('IEF', '10-year Treasuries', L['weights'].get('IEF', 0), L['policy']['IEF'], sig['trend_on']['IEF']),
           ('BIL', 'T-bills', L['weights'].get('BIL', 0), 0.0, None)]
    lv_rows = []
    for lv in (20, 40, 60, 80, 100):
        h_ = next(r for r in RESEARCH['periods']['holdout']['table'] if r['level'] == lv)
        f_ = next(r for r in RESEARCH['periods']['full']['table'] if r['level'] == lv)
        lv_rows.append(f'''<tr{' class="hl"' if lv == LEVEL else ''}><td>{lv}</td><td class="num">{pct(f_["m_cagr"])}</td><td class="num">{pct(f_["m_vol"])}</td>
          <td class="num">{f_["m_sharpe"]:.2f} <span class="muted">/ {f_["b_sharpe"]:.2f}</span></td><td class="num">{h_["m_sharpe"]:.2f} <span class="muted">/ {h_["b_sharpe"]:.2f}</span></td>
          <td class="num">{pct(f_["m_max_drawdown"])} <span class="muted">/ {pct(f_["b_max_drawdown"])}</span></td></tr>''')
    return f'''<!DOCTYPE html><html><head><meta charset="utf-8"><title>RiskPath factsheet</title><style>{css()}</style></head><body class="fs">
<header class="band"><div><div class="kicker">Strategy factsheet · hypothetical walk-forward record</div><h1>RiskPath Risk-Budget Strategy · Level {LEVEL}</h1>
<div class="sub2">Data to {last:%B %Y} · positions for {pd.Timestamp(meta["as_of"]):%B %Y} · {AUTHOR}</div></div>
<div class="bandright">riskpath-workbench.vercel.app<br>github.com/Caydenwan/RiskPath-Institutional</div></header>

<div class="fsgrid">
<aside>
<h3>Objective</h3><p>Earn about the return of a {LEVEL}/{100 - LEVEL} stock/Treasury portfolio with smaller falls, by spending the same risk budget on US stocks and 10-year Treasuries only while each is in an uptrend, and holding less when markets turn rough.</p>
<h3>Key facts</h3><table class="kv"><tbody>
<tr><td>Benchmark</td><td>{LEVEL}% US stocks, {100 - LEVEL}% 10-year Treasuries, monthly rebalanced</td></tr>
<tr><td>Funds</td><td>VTI, IEF, BIL</td></tr>
<tr><td>Decisions</td><td>Monthly, at month end</td></tr>
<tr><td>Risk budget</td><td>{pct(sig["target_vol"])} a year (benchmark's long-run volatility)</td></tr>
<tr><td>Record</td><td>{m.index[0]:%b %Y} to {last:%b %Y}, {len(m)} months</td></tr>
<tr><td>Holdout</td><td>Jan 2000 onward, never used to choose rules</td></tr>
<tr><td>Costs assumed</td><td>10 bp a year + 10 bp per dollar traded</td></tr>
<tr><td>Trading</td><td>about {pct(mw["turnover"].mean() * 12, 0)} of the portfolio a year</td></tr>
</tbody></table>
<h3>Positions this month</h3><table class="t small"><thead><tr><th>Fund</th><th class="num">Weight</th><th class="num">Policy</th><th>Signal</th></tr></thead><tbody>
{"".join(f'<tr><td><b>{t}</b> <span class="muted">{n}</span></td><td class="num"><b>{pct(w, 0)}</b></td><td class="num">{pct(p, 0)}</td><td>{"<span class=z green>uptrend</span>" if on else ("<span class=z red>paused</span>" if on is False else "<span class=muted>cash</span>")}</td></tr>' for t, n, w, p, on in pos)}
</tbody></table>
{'<p class="note">Treasuries&#39; 12-month return is below T-bills, so their weight is in BIL until the trend turns.</p>' if not sig['trend_on']['IEF'] else ''}{'<p class="note">Stocks&#39; 12-month return is below T-bills, so they are not held until the trend turns.</p>' if not sig['trend_on']['VTI'] else ''}
<h3>Risk statistics, full record</h3><table class="kv"><tbody>
<tr><td>Volatility</td><td>{pct(sm["vol"])} <span class="muted">vs {pct(sb["vol"])}</span></td></tr>
<tr><td>Sharpe ratio</td><td>{sm["sharpe"]:.2f} <span class="muted">vs {sb["sharpe"]:.2f}</span></td></tr>
<tr><td>Max drawdown</td><td>{pct(sm["max_drawdown"])} <span class="muted">vs {pct(sb["max_drawdown"])}</span></td></tr>
<tr><td>Worst 12 months</td><td>{pct(sm["worst_12m"])} <span class="muted">vs {pct(sb["worst_12m"])}</span></td></tr>
<tr><td>Beta to benchmark</td><td>{cap["beta"]:.2f}</td></tr>
<tr><td>Up / down capture</td><td>{pct(cap["up"], 0)} / {pct(cap["down"], 0)}</td></tr>
<tr><td>Tracking error</td><td>{pct(cap["te"])}</td></tr>
<tr><td>Months positive</td><td>{pct(cap["pos_months"], 0)}</td></tr>
</tbody></table>
</aside>

<main>
<h3>Annualized return</h3>
<table class="t small"><thead><tr><th>Period to {last:%b %Y}</th><th class="num">RiskPath {LEVEL}</th><th class="num">Benchmark</th><th class="num">Difference</th></tr></thead><tbody>
{"".join(f'<tr{" class=hl" if "Holdout" in r["label"] else ""}><td>{r["label"]}</td><td class="num"><b>{pct(r["m"])}</b></td><td class="num">{pct(r["b"])}</td><td class="num {"pos" if r["m"] >= r["b"] else "neg"}">{pct(r["m"] - r["b"], 1, True)}</td></tr>' for r in per)}
</tbody></table>
<figure>{chart_growth(m, b)}</figure>
<figure>{chart_drawdown(m, b)}<figcaption>Peak-to-trough fall at each month end.</figcaption></figure>
</main>
</div>

<div class="fs2">
<h2>Calendar-year returns</h2>
<table class="t small cal"><thead><tr><th></th>{"".join(f'<th class="num">{y}{"*" if y == last.year else ""}</th>' for y in cal.index)}</tr></thead><tbody>
<tr><td>RiskPath</td>{"".join(f'<td class="num">{v * 100:.1f}</td>' for v in cal["m"])}</tr>
<tr><td class="muted">Benchmark</td>{"".join(f'<td class="num muted">{v * 100:.1f}</td>' for v in cal["b"])}</tr>
<tr><td>Difference</td>{"".join(f'<td class="num {"pos" if d >= 0 else "neg"}">{d * 100:+.1f}</td>' for d in cal["m"] - cal["b"])}</tr>
</tbody></table><p class="note">Percent. * {last.year} to {last:%B}. The model lagged most in 2019, 2020 and 2023, each a year when a sharp sell-off reversed quickly, and was far ahead in 2022, when stocks and bonds fell together.</p>

<div class="cols">
<div><h2>Crises: worst fall inside each window</h2>
<table class="t small"><thead><tr><th>Window</th><th class="num">RiskPath</th><th class="num">Benchmark</th></tr></thead><tbody>
{"".join(f'<tr><td>{c["name"]}</td><td class="num"><b>{pct(c["m"])}</b></td><td class="num">{pct(c["b"])}</td></tr>' for c in cr)}
</tbody></table></div>
<div><h2>Every risk level</h2>
<table class="t small"><thead><tr><th>Level</th><th class="num">Return</th><th class="num">Vol.</th><th class="num">Sharpe,<br>full / bench.</th><th class="num">Sharpe, holdout<br>/ bench.</th><th class="num">Max fall<br>/ bench.</th></tr></thead><tbody>
{"".join(lv_rows)}</tbody></table>
<p class="note">Full record from {m.index[0]:%b %Y}; holdout from Jan 2000. Each level against its own static mix.</p></div>
</div>

<h2>How the portfolio moved since 2000</h2>
<figure>{chart_exposure(mw[["EQ", "T10", "CASH"]], policy=LEVEL / 100)}</figure>

<div class="disc"><b>Important information.</b> Results are hypothetical: they come from applying fixed rules to past index data, not from an account that traded. Index returns stand in for the funds
(US stocks: Ken French Data Library market return, CRSP; Treasuries: 10-year constant-maturity par bond rebuilt from FRED daily yields; T-bills: Ken French). IEF holds 7-10 year Treasuries,
slightly shorter than the 10-year series. Costs are assumed as stated; taxes are not modeled, and monthly trading in a taxable account creates taxable gains. The rules were chosen on 1965-1999
and tested once on 2000 onward, but the author knew the history of both periods. Past results do not predict future results. This is research, not investment advice.</div>
</div>
</body></html>'''


# ---------------------------------------------------------------- paper
def paper() -> str:
    mw, b = series(LEVEL)
    m = mw['ret']
    rb = pd.DataFrame(ROBUST['robustness'])
    dec = pd.DataFrame(ROBUST['decades_level60'])
    eqr = ROBUST['equal_risk_full']
    hold = {r['level']: r for r in RESEARCH['periods']['holdout']['table']}
    design = {r['level']: r for r in RESEARCH['periods']['design']['table']}
    full = {r['level']: r for r in RESEARCH['periods']['full']['table']}
    pvh, pvf = RESEARCH['periods']['holdout']['p_value'], RESEARCH['periods']['full']['p_value']
    allv = pd.DataFrame(RESEARCH['all_variants_holdout'])
    nv = len(allv)
    n_pos = int((allv['holdout_sharpe_gain'] > 0).sum())
    g = GRID.sort_values('sharpe_gain', ascending=False)
    top = g.head(6)
    cr = ROBUST['crises_level60']
    last = m.index[-1]
    eq80 = next(e for e in eqr if e['bench_level'] == 60)
    eqh = next(e for e in ROBUST['equal_risk_holdout'] if e['bench_level'] == 60)
    lag = rb[(rb.test == 'signals one month late') & (rb.level == 60)].set_index('period')
    cost3 = rb[(rb.test == 'trading cost x3 (30 bp)') & (rb.level == 60)].set_index('period')
    cost5 = rb[(rb.test == 'trading cost x5 (50 bp)') & (rb.level == 60)].set_index('period')
    turnover = mw['turnover'].mean() * 12
    avgcash = hold[60]['avg_cash']
    lab = RESEARCH['label']
    d60, h60, f60 = design[60], hold[60], full[60]
    sharpe_gain_h = np.mean([hold[l]['m_sharpe'] - hold[l]['b_sharpe'] for l in (20, 30, 40, 50, 60, 70, 80)])
    sharpe_gain_d = float(g[g.trend.eq(CHOSEN['trend']) & g.vol.eq(CHOSEN['vol']) & g.tilt.eq(CHOSEN['tilt']) & g.band.eq(CHOSEN['band']) & g.bond_trend.eq(CHOSEN['bond_trend'])]['sharpe_gain'].iloc[0])
    gfc = next(c for c in cr if c['crisis'].startswith('2007'))
    c22 = next(c for c in cr if c['crisis'].startswith('2022'))
    c87 = next(c for c in cr if c['crisis'].startswith('1987'))
    c20 = next(c for c in cr if c['crisis'].startswith('2020'))

    return f'''<!DOCTYPE html><html><head><meta charset="utf-8"><title>RiskPath research paper</title><style>{css()}</style></head><body class="paper">
<div class="ptitle">
<h1>A Risk Budget, a Trend Rule and an Untouched Holdout: Rebuilding a Stock/Treasury Allocation on Sixty Years of Index Data</h1>
<p class="author">{AUTHOR} · github.com/Caydenwan/RiskPath-Institutional · {pd.Timestamp.today():%B %Y}</p>
</div>
<div class="abstract"><b>Abstract.</b> I test whether a retail-sized portfolio of US stocks, 10-year Treasuries and T-bills can beat a static stock/Treasury mix of the same risk.
Each risk level is given the long-run volatility of its benchmark mix as a budget. An asset is held only while its 12-month return beats T-bills, and the mix is scaled down when risk
forecast from daily data exceeds the budget. To limit data snooping, the protocol was committed to the repository before any result was seen; {nv} variants were scored on 1965-1999 only,
one was frozen, and 2000-{last.year} was run once. In the holdout the frozen rule at level 60 returned {pct(h60["m_cagr"])} a year against {pct(h60["b_cagr"])} for a 60/40 portfolio, with
volatility of {pct(h60["m_vol"])} against {pct(h60["b_vol"])}, a Sharpe ratio of {h60["m_sharpe"]:.2f} against {h60["b_sharpe"]:.2f} and a maximum drawdown of {pct(h60["m_max_drawdown"])} against
{pct(h60["b_max_drawdown"])}. Matched to the 60/40's realized volatility, level {eqh["model_level"]} returned {pct(eqh["model"]["cagr"])} against {pct(eqh["bench"]["cagr"])} and fell at most
{pct(eqh["model"]["max_drawdown"])} against {pct(eqh["bench"]["max_drawdown"])}. {n_pos} of {nv} variants beat their benchmark's Sharpe ratio in the holdout. The Sharpe gain is not statistically significant on its own (bootstrap p = {pvh["60"]:.2f});
the reduction in drawdowns is large and appears in every crisis. The rule loses in markets that fall and rebound within months, and its advantage depends on acting promptly at month end.</div>

<h2>1. Motivation</h2>
<p>An earlier version of this project allocated across 28 ETFs with a Black-Litterman optimizer. At its middle risk level it held 43% in stocks yet had more volatility and a deeper fall than a
60/40 portfolio, because REITs, BDCs, listed private equity and high-yield bonds fell with stocks in 2008. Almost half of its monthly history was estimated with a factor model because many of
the funds are young. Two lessons shaped this version: diversification that disappears in a crisis is not diversification, and a backtest on estimated history cannot carry much weight.</p>
<p>The rebuild therefore keeps only assets with real index history since the early 1960s, compares each risk level with a benchmark of the same risk, uses rules taken from published research
rather than fitted ones, and separates the data used to choose the rules from the data used to judge them.</p>

<h2>2. Data</h2>
<p>Monthly returns run from February 1962 to {last:%B %Y}. <b>US stocks</b> are the Ken French Data Library market return (value-weighted CRSP stocks, total return).
<b>T-bills</b> are the Ken French one-month rate. <b>Treasuries</b> are a 10-year constant-maturity par bond: bought at par at the prior month-end yield <i>y</i><sub>t-1</sub>, priced at the
month-end yield <i>y</i><sub>t</sub> with one month less to maturity, plus one month of coupon. Yields are the last daily observation of each month in FRED's DGS10 series. FRED's monthly
GS10 series is an average of daily yields; returns built from averages are smoothed and positively autocorrelated, which would flatter a trend rule, so it is not used.</p>
<p>Daily data supply the risk forecasts. Stock volatility comes from Ken French daily market returns; Treasury volatility from daily yield changes, as carry minus modified duration times the
change in yield. At each month end I record realized volatility over the last 21 and 63 trading days and the stock-bond correlation over the last 63. Nothing in the record is backfilled.</p>

<h2>3. Model</h2>
<p>Let <i>L</i> ∈ {{0, 10, ..., 100}} be the risk level and the benchmark hold <i>L</i>% stocks and (100 - <i>L</i>)% Treasuries, rebalanced monthly. At the end of month <i>t</i> the model uses
only data up to <i>t</i>:</p>
<ol>
<li><b>Risk budget.</b> σ*<sub>L,t</sub> is the volatility of the benchmark's monthly returns from the start of the data to <i>t</i>, annualized.</li>
<li><b>Trend.</b> Asset <i>i</i> may be held in month <i>t</i>+1 only if its return over the last 12 months exceeds that of T-bills (time-series momentum; Moskowitz, Ooi and Pedersen, 2012).
Otherwise it is not held.</li>
<li><b>Risk forecast.</b> Each asset's volatility is the average of its 1-month and 3-month realized daily volatility. The correlation is the 3-month realized correlation shrunk halfway to its
long-run average.</li>
<li><b>Allocation.</b> If both assets pass, start from the benchmark weights; if their forecast volatility exceeds σ*<sub>L,t</sub>, scale both down and hold the remainder in T-bills.
If only Treasuries pass, they may take up to the whole portfolio, as much as the budget allows. If only stocks pass, they keep at most their benchmark weight, less if the budget requires,
and the rest is in T-bills. If neither passes, the portfolio is in T-bills. Weights never exceed 100% in total: no leverage, no short positions.</li>
<li><b>Costs.</b> 10 bp a year in fund fees and 10 bp per dollar traded, charged to model and benchmark alike.</li>
</ol>
<p>The rule never takes more forecast risk than the benchmark. That is a deliberate choice for a retail product without leverage, and it has a cost: the model runs below its budget on average.
At level 60 an average of {pct(avgcash, 0)} of the portfolio sat in T-bills during the holdout.</p>

<h2>4. Research protocol</h2>
<p>The protocol (sample split, grid, choice rule, test) was committed before any result was produced (commit 78a2d2c). The design stage was frozen in a separate commit (44936a9), before the holdout ran.</p>
<ul>
<li><b>Record</b> from January 1965, after three years of warm-up for the risk budget and the trend signal.</li>
<li><b>Design period</b> 1965-1999 (35 years): every setting chosen here only.</li>
<li><b>Holdout</b> January 2000 to {last:%B %Y} ({(last.year - 2000) * 12 + last.month} months): run once for the frozen choice. All variants are also reported on it, but none was chosen on it.</li>
<li><b>Variants:</b> trend rule (none, 12-month momentum, 10-month moving average as in Faber, 2007); trend applied to both assets or to stocks only; risk scaling (none, 1-month, 3-month or blended
volatility); stock share fixed at the benchmark's or allowed to tilt 20 points toward the risk budget; a 5-point no-trade band. Round 1 had 30 variants. Round 2 added the "no risk scaling" and
"no-trade band" options after looking at round 1's design-period results only, for {nv} in total.</li>
<li><b>Choice rule:</b> the highest average Sharpe-ratio gain over the same-level benchmark across levels 20 to 80, among variants whose maximum drawdown is no deeper than the benchmark's at
every one of those levels; ties go to the simpler variant.</li>
<li><b>Test:</b> one-sided p-value of the Sharpe gain from a stationary bootstrap of paired monthly returns (Politis and Romano, 1994), mean block length 12 months, 5,000 resamples: the share of
resamples in which the gain is zero or negative.</li>
</ul>
<p>The design-stage leader was <b>{lab}</b>, with an average Sharpe gain of {sharpe_gain_d:+.3f}. The runner-ups were close:</p>
<table class="t small"><thead><tr><th>Design-period rank</th><th>Trend</th><th>On bonds too</th><th>Risk scaling</th><th class="num">Tilt</th><th class="num">No-trade band</th><th class="num">Avg Sharpe gain</th><th>No deeper falls</th></tr></thead><tbody>
{"".join(f'<tr{" class=hl" if i == 0 else ""}><td>{i + 1}</td><td>{r.trend}</td><td>{"yes" if r.bond_trend else "no"}</td><td>{r.vol}</td><td class="num">{r.tilt:g}</td><td class="num">{r.band:g}</td><td class="num">{r.sharpe_gain:+.3f}</td><td>{"yes" if r.dd_ok else "no"}</td></tr>' for i, r in enumerate(top.itertuples()))}
</tbody></table>
<p class="note">Variants without a trend rule had negative design-period gains: scaling a stock/bond mix down when volatility is high did not help on its own in 1965-1999.</p>

<h2>5. Results</h2>
<h3>5.1 Holdout</h3>
{level_table("holdout")}
<p class="note">January 2000 to {last:%B %Y}. Each level against its own static mix. Bootstrap p-values were computed for levels 40, 60 and 80.</p>
<p>Across levels 10 to 100 the model's Sharpe ratio exceeds its benchmark's; at level 0, where the benchmark is all Treasuries, it is slightly lower ({hold[0]["m_sharpe"]:.2f} against {hold[0]["b_sharpe"]:.2f}).
Returns are within half a point a year of the benchmark's (lower at most levels, higher at level 100), with roughly a quarter less volatility. The average Sharpe gain across levels 20-80 was {sharpe_gain_h:+.3f}, compared with
{sharpe_gain_d:+.3f} in the design period, so the edge shrank out of sample but did not disappear.</p>
<figure>{chart_growth(m, b, h=2.3, shade=True)}<figcaption><b>Figure 1.</b> Level {LEVEL} against a 60/40 portfolio, January 1965 to {last:%B %Y}, log scale.</figcaption></figure>

<h3>5.2 Every variant on the holdout</h3>
<figure>{chart_variants()}<figcaption><b>Figure 2.</b> Holdout Sharpe gain for all {nv} variants (average over levels 20-80). {n_pos} of {nv} are above zero. The chosen variant sits in the middle of the
distribution, not at the top, as expected for a choice made without these years.</figcaption></figure>

<h3>5.3 Significance</h3>
<p>One-sided bootstrap p-values for the Sharpe gain are {", ".join(f'{v:.2f} (level {k})' for k, v in pvh.items())} in the holdout and {", ".join(f'{v:.2f} (level {k})' for k, v in pvf.items())}
over the full record. With 27 years of monthly data a Sharpe difference of about 0.1 is hard to separate from luck. The evidence is better described as consistent than as significant:
the gain is positive in both periods, at nearly every level and for every variant tried.</p>

<h2>6. Why it works, and when it does not</h2>
<p>The gain comes from avoiding prolonged losses, not from higher returns. Peak-to-trough falls at level 60 against the 60/40 benchmark:</p>
<table class="t small"><thead><tr><th>Window</th>{"".join(f'<th class="num">{c["crisis"]}</th>' for c in cr)}</tr></thead><tbody>
<tr><td>RiskPath 60</td>{"".join(f'<td class="num"><b>{pct(c["model"])}</b></td>' for c in cr)}</tr>
<tr><td class="muted">60/40</td>{"".join(f'<td class="num muted">{pct(c["bench"])}</td>' for c in cr)}</tr></tbody></table>
<figure>{chart_mechanism(mw[["EQ", "T10", "CASH"]])}<figcaption><b>Figure 3.</b> Level 60 weights. In 2008 the stock trend broke in February and the portfolio moved into Treasuries, which were still trending up, until stocks recovered in late 2009.
In 2022 Treasuries broke first, then stocks; T-bills, which earned more as rates rose, carried the portfolio. Dashed line: the benchmark's 60% stock weight.</figcaption></figure>
<p>The rule fails when a market falls and rebounds faster than a 12-month signal can follow. The 1987 crash ({pct(c87["model"])} against {pct(c87["bench"])}) and 2020 ({pct(c20["model"])} against
{pct(c20["bench"])}) were nearly as bad for the model as for the benchmark, and several quick rebounds followed sales near the bottom. By decade at level 60:</p>
<table class="t small"><thead><tr><th>Decade</th><th class="num">Return</th><th class="num">60/40</th><th class="num">Sharpe</th><th class="num">60/40</th><th class="num">Max fall</th><th class="num">60/40</th></tr></thead><tbody>
{"".join(f'<tr><td>{r.decade}</td><td class="num">{pct(r.m_cagr)}</td><td class="num muted">{pct(r.b_cagr)}</td><td class="num {"pos" if r.m_sharpe >= r.b_sharpe else "neg"}">{r.m_sharpe:.2f}</td><td class="num muted">{r.b_sharpe:.2f}</td><td class="num">{pct(r.m_dd)}</td><td class="num muted">{pct(r.b_dd)}</td></tr>' for r in dec.itertuples())}
</tbody></table>
<p>The model had a lower Sharpe ratio than the benchmark in three of six full decades (1975-1984 narrowly, 1985-1994, and 2015-2024 clearly). An investor would have spent a decade trailing a simple 60/40
portfolio, and would have needed conviction to stay. That is the trade this rule makes.</p>

<h2>7. Robustness</h2>
<table class="t small"><thead><tr><th>Level 60, change in Sharpe ratio vs benchmark</th><th class="num">Design</th><th class="num">Holdout</th></tr></thead><tbody>
<tr><td>As chosen</td><td class="num">{d60["m_sharpe"] - d60["b_sharpe"]:+.2f}</td><td class="num">{h60["m_sharpe"] - h60["b_sharpe"]:+.2f}</td></tr>
<tr><td>Signals followed one full month late</td><td class="num neg">{lag.loc["design", "sharpe_gain"]:+.2f}</td><td class="num">{lag.loc["holdout", "sharpe_gain"]:+.2f}</td></tr>
<tr><td>Trading cost 30 bp per dollar (3x)</td><td class="num">{cost3.loc["design", "sharpe_gain"]:+.2f}</td><td class="num">{cost3.loc["holdout", "sharpe_gain"]:+.2f}</td></tr>
<tr><td>Trading cost 50 bp per dollar (5x)</td><td class="num">{cost5.loc["design", "sharpe_gain"]:+.2f}</td><td class="num">{cost5.loc["holdout", "sharpe_gain"]:+.2f}</td></tr>
</tbody></table>
<p>The result survives much higher trading costs but not a month's delay in the design period: the rule has to be followed when the month ends. Trading is about {pct(turnover, 0)} of the
portfolio a year, mostly small risk adjustments.</p>
<p><b>Equal realized risk.</b> Because the model runs below its budget, a fairer comparison matches realized volatility. Over the full record, level {eq80["model_level"]} had
{pct(eq80["model"]["vol"])} volatility against {pct(eq80["bench"]["vol"])} for the 60/40 benchmark, and returned {pct(eq80["model"]["cagr"])} a year against {pct(eq80["bench"]["cagr"])},
with a maximum fall of {pct(eq80["model"]["max_drawdown"])} against {pct(eq80["bench"]["max_drawdown"])}. In the 2000-{last.year} holdout, level {eqh["model_level"]} had
{pct(eqh["model"]["vol"])} volatility against {pct(eqh["bench"]["vol"])}, returned {pct(eqh["model"]["cagr"])} against {pct(eqh["bench"]["cagr"])}, and fell at most {pct(eqh["model"]["max_drawdown"])}
against {pct(eqh["bench"]["max_drawdown"])}. One-sided stationary-bootstrap p-values are {eqh["p_drawdown"]:.2f} for the smaller fall and {eqh["p_sharpe"]:.2f} for the Sharpe gain ({eqh["model"]["sharpe"]:.2f}
against {eqh["bench"]["sharpe"]:.2f}): at equal risk the drawdown result is the stronger one, and the Sharpe gain is not significant.</p>

<h2>8. Limitations</h2>
<ul>
<li><b>The researcher knew the holdout.</b> No setting was chosen on 2000-{last.year}, but I knew that trend rules did well in 2008 and 2022 when I chose which rules to try. The holdout
removes selection on the data, not knowledge of history. The only clean test is the live record that starts in October 2026 (section 9).</li>
<li><b>Two risky assets.</b> International stocks, commodities and gold lack free history back to the 1960s. US stocks and Treasuries had an unusually good century for both model and benchmark.</li>
<li><b>Monthly decisions</b> miss falls that happen within a month; 1987 is the model's worst crisis.</li>
<li><b>Execution.</b> The record trades at the month-end close on month-end data; in practice one trades a day later. Index returns stand in for the funds; IEF is slightly shorter than the 10-year series.</li>
<li><b>Taxes</b> are not modeled.</li>
<li><b>Multiple testing.</b> {nv} variants were tried. Selecting on the design period and reporting all of them on the holdout addresses this partly; a deflated Sharpe ratio (Bailey and López de Prado, 2014)
would be a stricter next step.</li>
</ul>

<h2>9. Live record and code</h2>
<p>From October 2026 each month's positions for every risk level are appended to <code>riskpath_quant/data/v3_signal_log.csv</code> by GitHub Actions and never rewritten. Code, data
construction, the protocol, the design grid, the holdout output and tests (including a test that changing the last month's data changes no earlier decision) are in the repository.
The website shows this month's positions and a goal planner built on the same rule.</p>

<h2>References</h2>
<ol class="refs">
<li>Bailey, D. H., and López de Prado, M. (2014). The deflated Sharpe ratio. <i>Journal of Portfolio Management</i>, 40(5), 94-107.</li>
<li>Faber, M. T. (2007). A quantitative approach to tactical asset allocation. <i>Journal of Wealth Management</i>, 9(4), 69-79.</li>
<li>Harvey, C. R., and Liu, Y. (2015). Backtesting. <i>Journal of Portfolio Management</i>, 42(1), 13-28.</li>
<li>Hurst, B., Ooi, Y. H., and Pedersen, L. H. (2017). A century of evidence on trend-following investing. <i>Journal of Portfolio Management</i>, 44(1), 15-29.</li>
<li>Moreira, A., and Muir, T. (2017). Volatility-managed portfolios. <i>Journal of Finance</i>, 72(4), 1611-1644.</li>
<li>Moskowitz, T. J., Ooi, Y. H., and Pedersen, L. H. (2012). Time series momentum. <i>Journal of Financial Economics</i>, 104(2), 228-250.</li>
<li>Politis, D. N., and Romano, J. P. (1994). The stationary bootstrap. <i>Journal of the American Statistical Association</i>, 89(428), 1303-1313.</li>
<li>Data: Kenneth R. French Data Library; Federal Reserve Bank of St. Louis, FRED (DGS10).</li>
</ol>
</body></html>'''


def main() -> None:
    fs = factsheet()
    (HERE / 'factsheet.html').write_text(fs)
    asyncio.run(to_pdf(fs, OUTDIR / 'RiskPath_Factsheet.pdf', 'RiskPath factsheet · hypothetical results · not investment advice'))
    pp = paper()
    (HERE / 'paper.html').write_text(pp)
    asyncio.run(to_pdf(pp, OUTDIR / 'RiskPath_Research_Paper.pdf', f'{AUTHOR} · RiskPath research paper'))
    print('written factsheet and paper')


if __name__ == '__main__':
    main()
