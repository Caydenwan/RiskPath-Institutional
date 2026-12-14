"""Research protocol for the v3 model. Written before any result was looked at.

Sample      1962-02 to the latest month, real index data (asset_history.py)
Start       1965-01 (three years of history for the risk budget and the trend signal)
Design      1965-01 to 1999-12. Every setting is chosen here and only here.
Holdout     2000-01 to the latest month. Looked at once, for the chosen setting, after the
            design stage is frozen. All variants are reported there too, for transparency,
            but none is chosen on it.

Benchmarks  one per level: L% US stocks, (100 - L)% 10-year Treasuries, monthly rebalanced,
            same fund fee and trading cost as the model.

Choice rule (design period): the variant with the highest average Sharpe-ratio gain over its
            benchmark across levels 20 to 80, among variants whose max drawdown is no deeper than
            the benchmark's at every one of those levels. Ties go to the simpler variant.

Significance: one-sided p-value of the Sharpe-ratio gain from a stationary block bootstrap
            (mean block 12 months, 5,000 resamples) of paired monthly returns.

    python asset_research.py design     # grid on 1965-1999 only
    python asset_research.py holdout    # the frozen choice on 2000+, plus the full table
"""
from __future__ import annotations

import itertools
import json
import sys
from dataclasses import asdict
from pathlib import Path

import numpy as np
import pandas as pd

from asset_model import LEVELS, Params, bench_returns, run, stats

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'riskpath_quant' / 'data' / 'asset_history.csv'
OUT = ROOT / 'riskpath_quant' / 'long_history_outputs'
START, DESIGN_END, HOLDOUT_START = '1965-01-31', '1999-12-31', '2000-01-31'
CHOICE_LEVELS = [20, 30, 40, 50, 60, 70, 80]

# Round 1 (30 variants): trend x bond trend x vol window x tilt.
# Round 2 (added after round 1, design period only): no risk scaling, and a 5-point no-trade band.
GRID = [Params(trend=t, bond_trend=bt, vol=v, tilt=tl, band=bd)
        for t, bt, v, tl, bd in itertools.product(['none', 'tsmom12', 'sma10'], [True, False],
                                                  ['none', '1m', '3m', 'blend'], [0.0, 0.2], [0.0, 0.05])
        if not (t == 'none' and not bt) and not (v == 'none' and (tl > 0 or t == 'none'))]
COMPLEXITY = {'none': 0, 'tsmom12': 1, 'sma10': 1}

# Frozen after the design stage. Do not edit after looking at the holdout.
CHOSEN: dict | None = {"trend": "tsmom12", "bond_trend": True, "vol": "blend", "tilt": 0.0, "corr_shrink": 0.5, "band": 0.0}


def load() -> pd.DataFrame:
    return pd.read_csv(DATA, index_col=0, parse_dates=True)


def sharpe(r: np.ndarray, c: np.ndarray) -> float:
    ex = r - c
    return float(ex.mean() / r.std(ddof=1) * 12 ** .5)


def _stationary_index(rng, T: int, block: int) -> np.ndarray:
    idx = np.empty(T, dtype=int)
    j = rng.integers(T)
    for k in range(T):
        if k and rng.random() < 1 / block:
            j = rng.integers(T)
        else:
            j = (j + 1) % T if k else j
        idx[k] = j
    return idx


def sharpe_gain_pvalue(m: pd.Series, b: pd.Series, cash: pd.Series, n: int = 5000, block: int = 12,
                       seed: int = 7) -> float:
    """P(gain <= 0) under a stationary bootstrap of the paired months (Politis-Romano)."""
    rng = np.random.default_rng(seed)
    x = np.c_[m.to_numpy(), b.to_numpy(), cash.reindex(m.index).to_numpy()]
    T = len(x)
    gains = np.empty(n)
    for i in range(n):
        s = x[_stationary_index(rng, T, block)]
        gains[i] = sharpe(s[:, 0], s[:, 2]) - sharpe(s[:, 1], s[:, 2])
    return float((gains <= 0).mean())


def max_drawdown(r: np.ndarray) -> float:
    w = np.r_[1., np.cumprod(1 + np.asarray(r))]   # include the initial $1, so a loss in month one counts
    return float((w / np.maximum.accumulate(w) - 1).min())


def drawdown_gain_pvalue(m: pd.Series, b: pd.Series, n: int = 2000, block: int = 12, seed: int = 7) -> float:
    """P(the model's maximum drawdown is not smaller than the benchmark's) under the same stationary bootstrap."""
    rng = np.random.default_rng(seed)
    x = np.c_[m.to_numpy(), b.to_numpy()]
    T = len(x)
    worse = 0
    for _ in range(n):
        s = x[_stationary_index(rng, T, block)]
        worse += max_drawdown(s[:, 0]) <= max_drawdown(s[:, 1])
    return worse / n


def evaluate(h: pd.DataFrame, p: Params, lo: str, hi: str | None, levels=LEVELS) -> pd.DataFrame:
    rows = []
    cash = h['CASH']
    for lv in levels:
        m = run(h, lv, p, start=START)
        b = bench_returns(h, lv).loc[m.index]
        mm, bb = m['ret'].loc[lo:hi], b.loc[lo:hi]
        sm, sb = stats(mm, cash), stats(bb, cash)
        rows.append({'level': lv, **{f'm_{k}': v for k, v in sm.items()}, **{f'b_{k}': v for k, v in sb.items()},
                     'turnover': float(m['turnover'].loc[lo:hi].mean() * 12),
                     'avg_eq': float(m['EQ'].loc[lo:hi].mean()), 'avg_cash': float(m['CASH'].loc[lo:hi].mean())})
    return pd.DataFrame(rows)


def score(t: pd.DataFrame) -> tuple[float, bool]:
    s = t[t.level.isin(CHOICE_LEVELS)]
    gain = float((s.m_sharpe - s.b_sharpe).mean())
    ok = bool((s.m_max_drawdown >= s.b_max_drawdown - 1e-9).all())
    return gain, ok


def design() -> None:
    h = load()
    rows = []
    for p in GRID:
        t = evaluate(h, p, START, DESIGN_END, CHOICE_LEVELS)
        gain, ok = score(t)
        rows.append({**asdict(p), 'label': p.label(), 'sharpe_gain': gain, 'dd_ok': ok,
                     'm_sharpe_60': float(t[t.level == 60].m_sharpe.iloc[0]),
                     'b_sharpe_60': float(t[t.level == 60].b_sharpe.iloc[0]),
                     'm_dd_60': float(t[t.level == 60].m_max_drawdown.iloc[0]),
                     'b_dd_60': float(t[t.level == 60].b_max_drawdown.iloc[0]),
                     'm_cagr_60': float(t[t.level == 60].m_cagr.iloc[0]),
                     'b_cagr_60': float(t[t.level == 60].b_cagr.iloc[0]),
                     'turnover_60': float(t[t.level == 60].turnover.iloc[0]),
                     'complexity': COMPLEXITY[p.trend] + (p.vol != 'none') + (p.vol == 'blend') + (p.tilt > 0) + (p.band > 0)})
    d = pd.DataFrame(rows)
    eligible = d[d.dd_ok].sort_values(['sharpe_gain', 'complexity'], ascending=[False, True])
    pick = eligible.iloc[0] if len(eligible) else d.sort_values('sharpe_gain', ascending=False).iloc[0]
    OUT.mkdir(exist_ok=True)
    d.drop(columns=['label']).to_csv(OUT / 'v3_design_grid.csv', index=False, float_format='%.4f')
    pd.set_option('display.width', 200)
    print(d.sort_values('sharpe_gain', ascending=False)[['label', 'sharpe_gain', 'dd_ok', 'm_sharpe_60', 'b_sharpe_60',
                                                         'm_cagr_60', 'b_cagr_60', 'm_dd_60', 'b_dd_60',
                                                         'turnover_60']].round(3).to_string(index=False))
    print('\nchosen on 1965-1999:', pick['label'])
    print(json.dumps({k: (bool(v) if isinstance(v, (np.bool_,)) else v) for k, v in pick.items()
                      if k in ('trend', 'bond_trend', 'vol', 'tilt', 'corr_shrink', 'band')}, default=float))


def holdout() -> None:
    if CHOSEN is None:
        raise SystemExit('Freeze CHOSEN from the design stage first.')
    h = load()
    p = Params(**CHOSEN)
    cash = h['CASH']
    report = {'chosen': CHOSEN, 'label': p.label(), 'periods': {}}
    for name, lo, hi in [('design', START, DESIGN_END), ('holdout', HOLDOUT_START, None), ('full', START, None)]:
        t = evaluate(h, p, lo, hi)
        pv = {}
        for lv in (40, 60, 80):
            m = run(h, lv, p, start=START)['ret'].loc[lo:hi]
            pv[lv] = sharpe_gain_pvalue(m, bench_returns(h, lv).loc[m.index], cash)
        report['periods'][name] = {'table': t.round(4).to_dict('records'), 'p_value': pv}
        print(f'\n== {name} ==')
        print(t[['level', 'm_cagr', 'b_cagr', 'm_vol', 'b_vol', 'm_sharpe', 'b_sharpe', 'm_max_drawdown',
                 'b_max_drawdown', 'turnover', 'avg_eq', 'avg_cash']].round(3).to_string(index=False))
        print('Sharpe gain p-values:', {k: round(v, 3) for k, v in pv.items()})
    all_rows = []
    for q in GRID:
        t = evaluate(h, q, HOLDOUT_START, None, CHOICE_LEVELS)
        all_rows.append({'label': q.label(), 'holdout_sharpe_gain': score(t)[0], 'holdout_dd_ok': score(t)[1]})
    report['all_variants_holdout'] = all_rows
    (OUT / 'v3_research.json').write_text(json.dumps(report, indent=1, default=float) + '\n')
    print(pd.DataFrame(all_rows).round(3).to_string(index=False))


CRISES = {   # peak-to-trough windows of the US stock market or of bonds
    '1973-74 oil shock': ('1973-01-31', '1974-12-31'),
    '1979-81 rate shock': ('1979-09-30', '1981-09-30'),
    '1987 crash': ('1987-08-31', '1987-12-31'),
    '2000-02 dot-com': ('2000-04-30', '2002-10-31'),
    '2007-09 GFC': ('2007-11-30', '2009-03-31'),
    '2020 COVID': ('2020-01-31', '2020-04-30'),
    '2022 inflation': ('2022-01-31', '2022-10-31'),
}


def window_drawdown(r: pd.Series, lo: str, hi: str) -> float:
    nav = np.r_[1., np.cumprod(1 + r.loc[lo:hi].to_numpy())]
    return float((nav / np.maximum.accumulate(nav) - 1).min())


def robustness() -> None:
    """Checks run after the holdout, on the frozen model. None of them changes the model."""
    h = load()
    p = Params(**CHOSEN)
    cash = h['CASH']
    out = {}
    tests = {'as chosen': (p, None), 'signals one month late': (Params(**{**CHOSEN, 'lag': 1}), None),
             'trading cost x3 (30 bp)': (p, 0.003), 'trading cost x5 (50 bp)': (p, 0.005)}
    rows = []
    for name, (q, cost) in tests.items():
        for lo, hi, per in [(START, DESIGN_END, 'design'), (HOLDOUT_START, None, 'holdout')]:
            for lv in (40, 60, 80):
                m = run(h, lv, q, start=START, **({} if cost is None else {'trade_cost': cost}))['ret'].loc[lo:hi]
                b = bench_returns(h, lv).loc[m.index]
                sm, sb = stats(m, cash), stats(b, cash)
                rows.append({'test': name, 'period': per, 'level': lv, 'sharpe_gain': sm['sharpe'] - sb['sharpe'],
                             'cagr_gain': sm['cagr'] - sb['cagr'], 'dd_gain': sm['max_drawdown'] - sb['max_drawdown']})
    out['robustness'] = rows
    # decade by decade, level 60
    m = run(h, 60, p, start=START)['ret']
    b = bench_returns(h, 60).loc[m.index]
    dec = []
    for y0 in range(1965, 2030, 10):
        lo, hi = f'{y0}-01-31', f'{y0 + 9}-12-31'
        if len(m.loc[lo:hi]) < 24:
            continue
        sm, sb = stats(m.loc[lo:hi], cash), stats(b.loc[lo:hi], cash)
        dec.append({'decade': f'{y0}-{min(y0 + 9, m.index[-1].year)}', 'm_cagr': sm['cagr'], 'b_cagr': sb['cagr'],
                    'm_sharpe': sm['sharpe'], 'b_sharpe': sb['sharpe'], 'm_dd': sm['max_drawdown'], 'b_dd': sb['max_drawdown']})
    out['decades_level60'] = dec
    out['crises_level60'] = [{'crisis': k, 'model': window_drawdown(m, *v), 'bench': window_drawdown(b, *v)} for k, v in CRISES.items()]
    # equal realized risk: for each benchmark level, the model level whose full-period vol is closest from below
    eq = []
    vols = {lv: stats(run(h, lv, p, start=START)['ret'], cash) for lv in LEVELS}
    for lv in (40, 60, 80):
        bs = stats(bench_returns(h, lv).loc[START:], cash)
        ml = max((l for l in LEVELS if vols[l]['vol'] <= bs['vol'] + 1e-9), default=0)
        eq.append({'bench_level': lv, 'model_level': ml, 'bench': bs, 'model': vols[ml]})
    out['equal_risk_full'] = eq
    # the same comparison on the untouched holdout, with bootstrap p-values for the Sharpe and drawdown gaps
    eqh = []
    hv = {lv: run(h, lv, p, start=START)['ret'].loc[HOLDOUT_START:] for lv in LEVELS}
    for lv in (40, 60, 80):
        b = bench_returns(h, lv).loc[HOLDOUT_START:]
        bs = stats(b, cash)
        ml = max((l for l in LEVELS if stats(hv[l], cash)['vol'] <= bs['vol'] + 1e-9), default=0)
        m = hv[ml]
        eqh.append({'bench_level': lv, 'model_level': ml, 'bench': bs, 'model': stats(m, cash),
                    'p_sharpe': sharpe_gain_pvalue(m, b.loc[m.index], cash),
                    'p_drawdown': drawdown_gain_pvalue(m, b.loc[m.index])})
    out['equal_risk_holdout'] = eqh
    (OUT / 'v3_robustness.json').write_text(json.dumps(out, indent=1, default=float) + '\n')
    pd.set_option('display.width', 200)
    print(pd.DataFrame(rows).round(3).to_string(index=False))
    print(pd.DataFrame(dec).round(3).to_string(index=False))
    print(pd.DataFrame(out['crises_level60']).round(3).to_string(index=False))
    for e in eq + eqh:
        print(e['bench_level'], '->', e['model_level'], {k: round(v, 3) for k, v in e['model'].items()}, {k: round(v, 3) for k, v in e['bench'].items()},
              {k: round(e[k], 3) for k in ('p_sharpe', 'p_drawdown') if k in e})


if __name__ == '__main__':
    {'design': design, 'holdout': holdout, 'robustness': robustness}[sys.argv[1] if len(sys.argv) > 1 else 'design']()
