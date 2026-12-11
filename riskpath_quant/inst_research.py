"""Institutional lab research: design stage, frozen choice, holdout comparison (docs/institutional_protocol.md).

    python inst_research.py design     # grid on 2000-07..2012-12 only -> long_history_outputs/inst_design.json
    python inst_research.py holdout    # frozen choice, every period -> long_history_outputs/inst_research.json
"""
from __future__ import annotations

import json
import sys
from dataclasses import asdict
from pathlib import Path

import numpy as np
import pandas as pd

import inst_model as M
from asset_model import stats
from asset_research import drawdown_gain_pvalue, sharpe_gain_pvalue, window_drawdown
from v4_research import deflated_sharpe, pbo_cscv

OUT = Path(__file__).resolve().parent / 'long_history_outputs'
PERIODS = {'full': (M.LAB_START, None), 'design': (M.LAB_START, M.DESIGN_END), 'holdout': (M.HOLDOUT_START, None)}
CRISES = {'2000-02 dot-com': ('2000-07-31', '2002-10-31'), '2007-09 GFC': ('2007-11-30', '2009-03-31'),
          '2020 COVID': ('2020-01-31', '2020-04-30'), '2022 inflation': ('2022-01-31', '2022-10-31')}

# Frozen 2026-12-11 after the design stage (inst_design.json), before any holdout number was computed.
CHOSEN = {"halflife": 3, "trend": "12-1", "anchor": "yale"}


def _r(x):
    return None if x is None or (isinstance(x, float) and np.isnan(x)) else round(float(x), 6)


def all_targets(h, p):
    prep = M.Prepared(h, p)
    return {tv: M.run(h, tv, p, prep) for tv in M.TARGETS}, prep


def design() -> None:
    h, _ = M.load()
    cash = h['CASH']
    rows, perf = [], []
    for p in M.GRID:
        runs, _ = all_targets(h, p)
        srs = {}
        for tv, m in runs.items():
            r = m['ret'].loc[M.LAB_START:M.DESIGN_END]
            srs[tv] = stats(r, cash)
        score = float(np.mean([srs[tv]['sharpe'] for tv in M.SCORE_TARGETS]))
        rows.append({'params': asdict(p), 'label': p.label(), 'score': score,
                     'by_target': {f'{int(tv * 100)}': {k: _r(v) for k, v in s.items()} for tv, s in srs.items()}})
        r8 = runs[0.08]['ret'].loc[M.LAB_START:M.DESIGN_END]
        perf.append((r8 - cash.reindex(r8.index)).to_numpy())
    best = max(rows, key=lambda r: (round(r['score'], 6), tuple(not x for x in M.Params(**r['params']).simplicity())))
    perf = np.array(perf).T
    trial_srs = perf.mean(0) / perf.std(0, ddof=1)
    bi = [r['label'] for r in rows].index(best['label'])
    out = {'protocol': 'docs/institutional_protocol.md', 'window': [M.LAB_START, M.DESIGN_END],
           'variants': rows, 'chosen': best['params'], 'chosen_label': best['label'],
           'pbo_8pct': pbo_cscv(perf), 'dsr_8pct': deflated_sharpe(perf[:, bi], trial_srs)}
    (OUT / 'inst_design.json').write_text(json.dumps(out, indent=1))
    for r in sorted(rows, key=lambda r: -r['score']):
        print(f"{r['score']:.3f}  {r['label']}")
    print('chosen:', best['label'], 'PBO', out['pbo_8pct']['pbo'], 'DSR', out['dsr_8pct']['dsr'])


def matched(ours: dict, inst: pd.Series, lo: str, hi: str | None, cash: pd.Series) -> dict:
    """Our highest target whose realized volatility over the same months is not above the institution's."""
    b = inst.loc[lo:hi].dropna()
    sb = stats(b, cash)
    best = None
    for tv, m in sorted(ours.items()):
        r = m['ret'].reindex(b.index)
        if r.std() * 12 ** .5 <= sb['vol'] + 1e-9:
            best = tv
    if best is None:
        best = min(ours)
    r = ours[best]['ret'].reindex(b.index)
    sm = stats(r, cash)
    return {'target': best, 'ours': {k: _r(v) for k, v in sm.items()}, 'inst': {k: _r(v) for k, v in sb.items()},
            'months': len(b), 'from': str(b.index[0].date()),
            'p_sharpe': _r(sharpe_gain_pvalue(r, b, cash)), 'p_drawdown': _r(drawdown_gain_pvalue(r, b)),
            'turnover': _r(ours[best]['turnover'].reindex(b.index).mean() * 12)}


def holdout() -> None:
    assert CHOSEN is not None, 'run the design stage and freeze CHOSEN first'
    h, funds = M.load()
    cash = h['CASH']
    p = M.Params(**CHOSEN)
    ours, prep = all_targets(h, p)
    pts, notes = M.institutions(h, funds)
    res = {'chosen': CHOSEN, 'chosen_label': p.label(), 'last_month': str(h.index[-1].date()),
           'notes': notes, 'periods': {}, 'crises': {}}
    for name, (lo, hi) in PERIODS.items():
        per = {'ours': {}, 'inst': {}, 'matched': {}}
        for tv, m in ours.items():
            per['ours'][f'{int(round(tv * 100))}'] = {k: _r(v) for k, v in stats(m['ret'].loc[lo:hi], cash).items()}
        for k, r in pts.items():
            rr = r.loc[lo:hi].dropna()
            per['inst'][k] = {k2: _r(v) for k2, v in stats(rr, cash).items()}
            per['matched'][k] = matched(ours, r, lo, hi, cash)
        res['periods'][name] = per
    for c, (lo, hi) in CRISES.items():
        res['crises'][c] = {'ours': {f'{int(round(tv * 100))}': _r(window_drawdown(m['ret'], lo, hi)) for tv, m in ours.items()},
                            'inst': {k: _r(window_drawdown(r.dropna(), lo, hi)) for k, r in pts.items()}}
    res['average_weights'] = {}
    for name, (lo, hi) in PERIODS.items():
        res['average_weights'][name] = {f'{int(round(tv * 100))}': {a: _r(v) for a, v in m.loc[lo:hi, M.ASSETS + ['CASH']].mean().items()}
                                        for tv, m in ours.items()}
    res['variants'] = []
    for q in M.GRID:
        runs = ours if q == p else all_targets(h, q)[0]
        res['variants'].append({'params': asdict(q), 'label': q.label(), 'chosen': q == p,
                                'periods': {name: {f'{int(round(tv * 100))}': {k: _r(v) for k, v in stats(m['ret'].loc[lo:hi], cash).items()}
                                                   for tv, m in runs.items()} for name, (lo, hi) in PERIODS.items()}})
    res['weights_now'] = {f'{int(round(tv * 100))}': M.weights_now(h, tv, p, prep) for tv in M.TARGETS}
    (OUT / 'inst_research.json').write_text(json.dumps(res, indent=1))
    for k, v in res['periods']['holdout']['matched'].items():
        o, i = v['ours'], v['inst']
        print(f"{k:14s} tv{int(v['target']*100):>3} ours {o['cagr']:.3f}/{o['vol']:.3f}/{o['sharpe']:.2f}/{o['max_drawdown']:.2f}"
              f"  inst {i['cagr']:.3f}/{i['vol']:.3f}/{i['sharpe']:.2f}/{i['max_drawdown']:.2f}  p {v['p_sharpe']} {v['p_drawdown']}")


if __name__ == '__main__':
    {'design': design, 'holdout': holdout}[sys.argv[1]]()
