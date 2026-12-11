"""v4 research, in the order fixed by docs/v4_protocol.md.

    python v4_research.py design      16 variants on 1977-1999, selection, PBO and deflated Sharpe
    python v4_research.py holdout     the frozen variant, once, on 2000 onward, against every benchmark

The design grid is run once by hand and its result frozen in CHOSEN below. CI only reruns `holdout`
on the frozen variant as new months arrive.
"""
from __future__ import annotations

import json
import sys
from dataclasses import asdict
from itertools import combinations
from math import comb
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import norm

import asset_model as v3
from asset_model import stats
from asset_research import (CRISES, drawdown_gain_pvalue, max_drawdown, sharpe_gain_pvalue, window_drawdown)
from v4_model import ASSETS, GRID, LEVELS, Params, Prepared, fixed_mix_returns, run

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'riskpath_quant' / 'data'
OUT = ROOT / 'riskpath_quant' / 'long_history_outputs'
START, DESIGN_END, HOLDOUT_START = '1977-01-31', '1999-12-31', '2000-01-31'
CHOICE_LEVELS = [20, 30, 40, 50, 60, 70, 80]
CSCV_BLOCKS = 16
CHOSEN: dict | None = {"risk": "slow", "anchor": "erc", "stress": True, "fragility": True}   # frozen 2026-12-11 from `design`
V3_CHOSEN = None                # read from v3_research.json at run time
GLOBAL_6040 = {'EQ': .36, 'INTL': .24, 'T10': .40}


def load() -> tuple[pd.DataFrame, pd.DataFrame]:
    h = pd.read_csv(DATA / 'v4_history.csv', index_col=0, parse_dates=True)
    bh = pd.read_csv(DATA / 'asset_history.csv', index_col=0, parse_dates=True)
    return h, bh


def us_bench(h: pd.DataFrame, level: float) -> pd.Series:
    return fixed_mix_returns(h, {'EQ': level / 100, 'T10': 1 - level / 100})


def level_runs(h, bh, p: Params, levels) -> dict[int, pd.DataFrame]:
    prep = Prepared(h, p)
    return {lv: run(h, lv, p, start=START, prep=prep, budget_history=bh) for lv in levels}


# ------------------------------------------------------------------------------------------------
# Statistics
# ------------------------------------------------------------------------------------------------

def lo_sharpe(r: pd.Series, cash: pd.Series, q: int = 12) -> float:
    """Annualized Sharpe ratio with Lo's (2002) correction for serial correlation in monthly returns."""
    ex = (r - cash.reindex(r.index)).to_numpy()
    sr = ex.mean() / r.std(ddof=1)
    x = ex - ex.mean()
    rho = [np.dot(x[:-k], x[k:]) / np.dot(x, x) for k in range(1, q)]
    eta = q / np.sqrt(q + 2 * sum((q - k) * rho[k - 1] for k in range(1, q)))
    return float(sr * eta)


def pbo_cscv(perf: np.ndarray, blocks: int = CSCV_BLOCKS) -> dict:
    """Probability of backtest overfitting (Bailey, Borwein, Lopez de Prado and Zhu), CSCV on Sharpe ratios.

    perf: T x N monthly excess returns of N variants.
    """
    T, N = perf.shape
    edges = np.linspace(0, T, blocks + 1).astype(int)
    parts = [np.arange(edges[i], edges[i + 1]) for i in range(blocks)]
    sr = lambda x: x.mean(axis=0) / x.std(axis=0, ddof=1)
    logits = []
    for is_blocks in combinations(range(blocks), blocks // 2):
        is_idx = np.concatenate([parts[i] for i in is_blocks])
        oos_idx = np.concatenate([parts[i] for i in range(blocks) if i not in is_blocks])
        best = int(np.argmax(sr(perf[is_idx])))
        oos = sr(perf[oos_idx])
        rank = (oos < oos[best]).sum() + 0.5 * ((oos == oos[best]).sum() - 1) + 1   # 1..N
        w = rank / (N + 1)
        logits.append(np.log(w / (1 - w)))
    logits = np.array(logits)
    return {'pbo': float((logits <= 0).mean()), 'combinations': comb(blocks, blocks // 2),
            'median_logit': float(np.median(logits))}


def deflated_sharpe(r: np.ndarray, trial_srs: np.ndarray) -> dict:
    """Deflated Sharpe ratio (Bailey and Lopez de Prado 2014), per-period (monthly) Sharpe ratios."""
    T, N = len(r), len(trial_srs)
    sr = r.mean() / r.std(ddof=1)
    g = 0.5772156649
    sr0 = np.sqrt(np.var(trial_srs, ddof=1)) * ((1 - g) * norm.ppf(1 - 1 / N) + g * norm.ppf(1 - 1 / (N * np.e)))
    z = (r - r.mean()) / r.std(ddof=0)
    skew, kurt = float((z ** 3).mean()), float((z ** 4).mean())
    dsr = norm.cdf((sr - sr0) * np.sqrt(T - 1) / np.sqrt(1 - skew * sr + (kurt - 1) / 4 * sr ** 2))
    return {'dsr': float(dsr), 'sr_monthly': float(sr), 'sr0_monthly': float(sr0), 'trials': N,
            'skew': skew, 'kurtosis': kurt}


# ------------------------------------------------------------------------------------------------
# Design stage
# ------------------------------------------------------------------------------------------------

def design() -> None:
    h, bh = load()
    cash = h['CASH']
    rows, perf60 = [], {}
    for p in GRID:
        runs = level_runs(h, bh, p, CHOICE_LEVELS)
        gains, ok = [], True
        for lv, m in runs.items():
            mm = m['ret'].loc[START:DESIGN_END]
            bb = us_bench(h, lv).loc[mm.index]
            sm, sb = stats(mm, cash), stats(bb, cash)
            gains.append(sm['sharpe'] - sb['sharpe'])
            ok &= sm['max_drawdown'] >= sb['max_drawdown'] - 1e-9
        m60 = runs[60]['ret'].loc[START:DESIGN_END]
        s60, b60 = stats(m60, cash), stats(us_bench(h, 60).loc[m60.index], cash)
        perf60[p.label()] = (m60 - cash.reindex(m60.index)).to_numpy()
        rows.append({**asdict(p), 'label': p.label(), 'sharpe_gain': float(np.mean(gains)), 'dd_ok': bool(ok),
                     'complexity': p.complexity(), 'm_sharpe_60': s60['sharpe'], 'b_sharpe_60': b60['sharpe'],
                     'm_cagr_60': s60['cagr'], 'b_cagr_60': b60['cagr'], 'm_vol_60': s60['vol'], 'b_vol_60': b60['vol'],
                     'm_dd_60': s60['max_drawdown'], 'b_dd_60': b60['max_drawdown'],
                     'turnover_60': float(runs[60]['turnover'].loc[START:DESIGN_END].mean() * 12)})
    d = pd.DataFrame(rows)
    eligible = d[d.dd_ok].copy()
    pool = eligible if len(eligible) else d
    pool = pool.assign(_c=pool.complexity.apply(lambda c: c)).sort_values(['sharpe_gain'], ascending=False)
    top = pool.sharpe_gain.max()
    tied = pool[np.isclose(pool.sharpe_gain, top, atol=1e-9)]
    pick = tied.loc[sorted(tied.index, key=lambda i: tied.loc[i, 'complexity'])[0]]
    labels = list(perf60)
    mat = np.column_stack([perf60[k] for k in labels])
    pbo = pbo_cscv(mat)
    srs = mat.mean(axis=0) / mat.std(axis=0, ddof=1)
    dsr = deflated_sharpe(perf60[pick['label']], srs)
    chosen = {k: (bool(pick[k]) if k in ('stress', 'fragility', 'trend') else pick[k])
              for k in ('risk', 'anchor', 'stress', 'fragility')}
    report = {'grid': d.drop(columns=['complexity']).to_dict('records'), 'chosen': chosen, 'label': pick['label'],
              'eligible': int(len(eligible)), 'pbo': pbo, 'deflated_sharpe_60': dsr,
              'design_period': [START, DESIGN_END]}
    OUT.mkdir(exist_ok=True)
    (OUT / 'v4_design.json').write_text(json.dumps(report, indent=1, default=float) + '\n')
    pd.set_option('display.width', 220)
    print(d.sort_values('sharpe_gain', ascending=False)[['label', 'sharpe_gain', 'dd_ok', 'm_sharpe_60', 'b_sharpe_60',
          'm_cagr_60', 'b_cagr_60', 'm_vol_60', 'b_vol_60', 'm_dd_60', 'b_dd_60', 'turnover_60']].round(3).to_string(index=False))
    print('\neligible:', len(eligible), ' chosen:', pick['label'])
    print('PBO:', pbo, '\nDSR:', dsr)
    print('CHOSEN =', json.dumps(chosen))


# ------------------------------------------------------------------------------------------------
# Holdout, run once on the frozen variant
# ------------------------------------------------------------------------------------------------

def v3_runs(bh: pd.DataFrame, levels) -> dict[int, pd.Series]:
    chosen = json.loads((OUT / 'v3_research.json').read_text())['chosen']
    p3 = v3.Params(**chosen)
    return {lv: v3.run(bh, lv, p3, start='1965-01-31')['ret'] for lv in levels}


def equal_risk(model: dict[int, pd.Series], bench: pd.Series, cash: pd.Series, with_p: bool) -> dict:
    bs = stats(bench, cash)
    ml = max((l for l in model if stats(model[l], cash)['vol'] <= bs['vol'] + 1e-9), default=min(model))
    m = model[ml]
    out = {'model_level': ml, 'model': stats(m, cash), 'bench': bs,
           'model_lo_sharpe': lo_sharpe(m, cash), 'bench_lo_sharpe': lo_sharpe(bench, cash)}
    if with_p:
        out['p_sharpe'] = sharpe_gain_pvalue(m, bench.loc[m.index], cash, n=2000)
        out['p_drawdown'] = drawdown_gain_pvalue(m, bench.loc[m.index])
    return out


def holdout() -> None:
    if CHOSEN is None:
        raise SystemExit('Freeze CHOSEN from the design stage first.')
    h, bh = load()
    cash = h['CASH']
    p = Params(**CHOSEN)
    runs = level_runs(h, bh, p, LEVELS)
    static = level_runs(h, bh, Params(risk=p.risk, anchor='erc', trend=False), LEVELS)
    v3r = v3_runs(bh, LEVELS)
    report = {'chosen': CHOSEN, 'label': p.label(), 'periods': {}}
    for name, lo, hi in [('design', START, DESIGN_END), ('holdout', HOLDOUT_START, None), ('full', START, None)]:
        rows = []
        for lv in LEVELS:
            m = runs[lv].loc[lo:hi]
            b = us_bench(h, lv).loc[m.index]
            s = static[lv]['ret'].loc[m.index]
            sm, sb, ss = stats(m['ret'], cash), stats(b, cash), stats(s, cash)
            s3 = stats(v3r[lv].loc[m.index], cash)
            rows.append({'level': lv, **{f'm_{k}': v for k, v in sm.items()}, **{f'b_{k}': v for k, v in sb.items()},
                         **{f'rp_{k}': v for k, v in ss.items()}, **{f'v3_{k}': v for k, v in s3.items()},
                         'm_lo_sharpe': lo_sharpe(m['ret'], cash), 'turnover': float(m['turnover'].mean() * 12),
                         **{f'avg_{a}': float(m[a].mean()) for a in ASSETS + ['CASH']}})
        report['periods'][name] = rows
        t = pd.DataFrame(rows)
        print(f'\n== {name} ==')
        print(t[['level', 'm_cagr', 'b_cagr', 'v3_cagr', 'rp_cagr', 'm_vol', 'b_vol', 'v3_vol', 'm_sharpe', 'b_sharpe',
                 'v3_sharpe', 'rp_sharpe', 'm_max_drawdown', 'b_max_drawdown', 'v3_max_drawdown', 'rp_max_drawdown',
                 'turnover']].round(3).to_string(index=False))
    hv = {lv: runs[lv]['ret'].loc[HOLDOUT_START:] for lv in LEVELS}
    v3h = {lv: v3r[lv].loc[HOLDOUT_START:] for lv in LEVELS}
    eq = {}
    for name, b in [('us_40_60', us_bench(h, 40)), ('us_60_40', us_bench(h, 60)), ('us_80_20', us_bench(h, 80)),
                    ('global_60_40', fixed_mix_returns(h, GLOBAL_6040))]:
        bb = b.loc[HOLDOUT_START:]
        eq[name] = {'v4': equal_risk(hv, bb, cash, True), 'v3': equal_risk(v3h, bb, cash, False)}
    report['equal_risk_holdout'] = eq
    m60 = runs[60]['ret']
    b60 = us_bench(h, 60).loc[m60.index]
    g60 = fixed_mix_returns(h, GLOBAL_6040).loc[m60.index]
    report['crises_level60'] = [{'crisis': k, 'model': window_drawdown(m60, *v), 'us_60_40': window_drawdown(b60, *v),
                                 'global_60_40': window_drawdown(g60, *v), 'v3': window_drawdown(v3r[60], *v)}
                                for k, v in CRISES.items() if pd.Timestamp(v[0]) >= pd.Timestamp(START)]
    # lagged signals and higher costs, level 60
    rob = []
    for name, q, cost in [('as chosen', p, None), ('signals one month late', Params(**{**CHOSEN, 'lag': 1}), None),
                          ('trading cost x3', p, 0.003)]:
        r = run(h, 60, q, start=START, budget_history=bh, **({} if cost is None else {'trade_cost': cost}))['ret']
        for per, lo, hi in [('design', START, DESIGN_END), ('holdout', HOLDOUT_START, None)]:
            sm, sb = stats(r.loc[lo:hi], cash), stats(b60.loc[lo:hi], cash)
            rob.append({'test': name, 'period': per, 'sharpe_gain': sm['sharpe'] - sb['sharpe'],
                        'cagr_gain': sm['cagr'] - sb['cagr'], 'dd_gain': sm['max_drawdown'] - sb['max_drawdown']})
    report['robustness_level60'] = rob
    allv = []
    for q in GRID:
        rr = level_runs(h, bh, q, CHOICE_LEVELS)
        g = np.mean([stats(rr[lv]['ret'].loc[HOLDOUT_START:], cash)['sharpe']
                     - stats(us_bench(h, lv).loc[HOLDOUT_START:], cash)['sharpe'] for lv in CHOICE_LEVELS])
        allv.append({'label': q.label(), 'holdout_sharpe_gain': float(g)})
    report['all_variants_holdout'] = allv
    (OUT / 'v4_research.json').write_text(json.dumps(report, indent=1, default=float) + '\n')
    for k, v in eq.items():
        print(k, '->', v['v4']['model_level'], {a: round(b, 3) for a, b in v['v4']['model'].items()},
              'bench', {a: round(b, 3) for a, b in v['v4']['bench'].items()},
              'p', round(v['v4']['p_sharpe'], 3), round(v['v4']['p_drawdown'], 3),
              '| v3', v['v3']['model_level'], {a: round(b, 3) for a, b in v['v3']['model'].items()})
    print(pd.DataFrame(report['crises_level60']).round(3).to_string(index=False))
    print(pd.DataFrame(rob).round(3).to_string(index=False))
    print(pd.DataFrame(allv).round(3).to_string(index=False))


if __name__ == '__main__':
    {'design': design, 'holdout': holdout}[sys.argv[1] if len(sys.argv) > 1 else 'design']()
