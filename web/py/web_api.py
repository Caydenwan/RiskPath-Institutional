"""The one function the website calls in the browser (through Pyodide): plan a goal.

Input is the Plan page form; output is a small JSON-ready dict with only what the
page draws. Everything heavier (the Model page and Overview) is precomputed by
site_data.py, so the browser only runs Python when someone changes plan inputs.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from estimation import window_plan
from forecast import forecast_paths
from goal_planner import calculate_goal
from public_research import ASSETS
from scenarios import scenario_table

PLAN_DEFAULTS = dict(initial=100000, contribution=500, years=10, goal=250000, inflation=2.5, max_drawdown=20,
                     risk_limit=10, confidence=80, cost=15)
SIM_HORIZONS = (1, 3, 5, 10, 15, 20, 30)   # horizons forecast_paths accepts


SUMMARY_KEYS = ('kind', 'monthly', 'years', 'success', 'success_lower', 'risk', 'risk_upper', 'median',
                'risk_ok', 'goal_ok', 'verified')


def _summary(c: dict) -> dict:
    """Plain JSON types for one plan (current or alternative)."""
    out = {}
    for k in SUMMARY_KEYS:
        v = c.get(k)
        if isinstance(v, (bool, np.bool_)):
            v = bool(v)
        elif isinstance(v, (int, float, np.integer, np.floating)):
            v = float(v)
        out[k] = v
    return out


def plan(r: pd.DataFrame, inputs: dict, phases: pd.DataFrame | None = None) -> dict:
    """Goal planner, wealth range for the selected mix, what-if grid and economic-phase scenarios."""
    p = {**PLAN_DEFAULTS, **{k: v for k, v in inputs.items() if v is not None}}
    years = int(p['years'])
    if not 1 <= years <= 30:
        raise ValueError('Horizon must be between 1 and 30 years')
    sim_years = next(h for h in SIM_HORIZONS if h >= years)   # simulate at least that long, then cut
    as_of = (r.index[-1] + pd.offsets.MonthBegin(1)).date().isoformat()
    query = dict(profile='personal', planner=True, source='public', scenario='baseline', lookback='auto', as_of=as_of, **p)
    g = calculate_goal(r, query, public=True)

    weights = np.asarray(g['assetWeights'], dtype=float)
    windows, probs = window_plan(len(r), 'auto')
    f = forecast_paths(r.to_numpy(), weights, float(p['initial']), float(p['contribution']), sim_years, as_of,
                       cost_bps=float(p['cost']), paths=2000, seed=7, windows=windows, window_weights=probs,
                       goal=float(p['goal']), inflation=float(p['inflation']) / 100)
    yearly = slice(None, 12 * years + 1, 12)
    lo, mid, hi = (np.asarray(q)[yearly] for q in f['wealth_quantiles'])
    grid = {'years': [int(h) for h in g['horizons']], 'monthly': [float(m) for m in g['amounts']],
            'success': [[round(float(c['success']), 4) for c in row] for row in g['grid']],
            'risk_ok': [[bool(c['risk_ok']) for c in row] for row in g['grid']]}
    scenarios = None if phases is None else scenario_table(
        r, phases, weights, float(p['initial']), float(p['contribution']), years, goal=float(g['current']['target']),
        max_drawdown=float(p['max_drawdown']) / 100, cost_bps=float(p['cost']))
    return {
        'inputs': p,
        'grid': grid,
        'scenarios': scenarios,
        'as_of': as_of,
        'target_nominal': float(g['current']['target']),
        'current': _summary(g['current']),
        'alternatives': [_summary(a) for a in g['alternatives']],
        'weights': dict(zip(ASSETS, map(float, weights))),
        'range': {'year': list(range(years + 1)), 'p5': lo.round(0).tolist(), 'p50': mid.round(0).tolist(),
                  'p95': hi.round(0).tolist(), 'paid_in': np.asarray(f['paid_in'])[yearly].round(0).tolist()},
        'paths': int(g['check_paths']),
        'data': {'first': r.index[0].date().isoformat(), 'last': r.index[-1].date().isoformat(), 'months': int(len(r))},
    }
