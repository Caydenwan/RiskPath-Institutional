"""Precompute what the website shows, so pages load without running Python in the browser.

Writes
  web/data/site.json   Overview numbers, the full Model dashboard for every risk level
                       and horizon, and the default Plan result
  web/py/*.py          Copies of the engine modules the Plan page runs in Pyodide

Run after long_history_data.py and long_history_study.py:
    python riskpath_quant/site_data.py
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

import numpy as np
import pandas as pd

from engine import metrics
from estimation import black_litterman, moments, window_plan
from forecast import forecast_paths
from long_history_study import CRISES, FIRST_TRAIN, black_litterman_allocate, fixed, walk_forward
from personal import HORIZON_CAPS
from public_research import ASSETS, REFERENCE, public_allocate
from research import allocation_diagnostics
from scenarios import PHASES, SCENARIOS, phase_table, scenario_table
from web_api import plan

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'riskpath_quant' / 'data' / 'long_history_returns.csv'
PHASE_DATA = ROOT / 'riskpath_quant' / 'data' / 'economic_phases.csv'
STUDY = ROOT / 'riskpath_quant' / 'long_history_outputs'
WEB = ROOT / 'web'
LEVELS = list(range(0, 101, 10))
FORECAST_START = 10000.0
ENGINE_MODULES = ['engine', 'estimation', 'personal', 'institutional', 'public_research', 'crisis',
                  'forecast', 'research', 'goal_planner', 'scenarios', 'web_api']
CLASSIC_6040 = [0, .4, .6, 0, 0]


def r4(x) -> float:
    return round(float(x), 4)


# ---------------------------------------------------------------------------
# Helpers on a fixed mix
# ---------------------------------------------------------------------------

def fixed_mix_returns(r: pd.DataFrame, w: np.ndarray) -> pd.Series:
    """Monthly returns of a fixed target mix, rebalanced every quarter, no costs."""
    weights, out = w.copy(), []
    for t, x in enumerate(r.to_numpy()):
        if t % 3 == 0:
            weights = w.copy()
        gross = weights @ x
        out.append(gross)
        weights = weights * (1 + x) / (1 + gross)
    return pd.Series(out, index=r.index)


def worst_12m(net: pd.Series) -> float:
    return float((1 + net).rolling(12).apply(np.prod, raw=True).min() - 1)


def crisis_replay(net: pd.Series) -> list[dict]:
    """Largest fall inside each crisis window, and months from the low back to the old high."""
    nav = (1 + net).cumprod()
    rows = []
    for name, (start, end) in CRISES.items():
        before = nav.loc[:pd.Timestamp(start) - pd.offsets.MonthEnd(1)]
        level0 = float(before.iloc[-1]) if len(before) else 1.0
        window = pd.concat([pd.Series([level0], [pd.Timestamp(start) - pd.offsets.MonthEnd(1)]), nav.loc[start:end]])
        peak = window.cummax()
        dd = window / peak - 1
        trough_date = dd.idxmin()
        old_high = float(peak.loc[trough_date])
        after = nav.loc[trough_date:]
        back = after[after >= old_high]
        months = None if back.empty else int(len(nav.loc[trough_date:back.index[0]]) - 1)
        rows.append({'name': name, 'fall': r4(dd.min()), 'low': trough_date.strftime('%b %Y'), 'recovery_months': months})
    return rows


def track_stats(net: pd.Series, turnover: pd.Series, cash: pd.Series) -> dict:
    m = metrics(net.to_numpy(), turnover.to_numpy(), cash.loc[net.index].to_numpy())
    return {'cagr': r4(m['cagr']), 'vol': r4(m['vol']), 'sharpe': r4(m['sharpe']),
            'max_drawdown': r4(m['max_drawdown']), 'worst_12m': r4(worst_12m(net))}


# ---------------------------------------------------------------------------
# Model page
# ---------------------------------------------------------------------------

def model_page(r: pd.DataFrame, cash: pd.Series, phases: pd.DataFrame) -> dict:
    x = r.to_numpy()
    s = moments(x, 'auto')[1]
    n = window_plan(len(x), 'auto')[0][-1]
    mu = black_litterman(x[-n:], s, REFERENCE, cash=0)
    as_of = (r.index[-1] + pd.offsets.MonthBegin(1)).date().isoformat()
    windows, probs = window_plan(len(r), 'auto')

    bench_net, bench_turn, _ = walk_forward(r, fixed(CLASSIC_6040), 0)
    track_dates = [d.strftime('%Y-%m') for d in bench_net.index]

    levels = {}
    for level in LEVELS:
        w, pref, _ = public_allocate(r, level, 30)          # 30-year horizon: no cap, effective = level
        risk = w * (s @ w) / (w @ s @ w)
        net = fixed_mix_returns(r, w)
        wf_net, wf_turn, wf_weights = walk_forward(r, black_litterman_allocate, level)
        stab = allocation_diagnostics(r, {'lookback': 'auto', 'profile': 'personal', 'risk_score': level, 'years': 30},
                                      w, public=True)
        levels[str(level)] = {
            'weights': {a: r4(v) for a, v in zip(ASSETS, w)},
            'phases': phase_table(r, phases, dict(zip(ASSETS, w)))['mix'],
            'expected_return': r4(pref['estimated_return']),
            'volatility': r4(pref['estimated_volatility']),
            'risk_share': {a: r4(v) for a, v in zip(ASSETS, risk)},
            'worst_12m': r4(worst_12m(net)),
            'crises': crisis_replay(net),
            'track': {'nav': [r4(v) for v in (1 + wf_net).cumprod()],
                      'stats': {**track_stats(wf_net, wf_turn, cash), 'avg_stocks': r4(wf_weights[['TSP_C', 'TSP_S', 'TSP_I']].sum(axis=1).mean())}},
            'stability': None if stab.get('low') is None else {
                'low': {a: r4(v) for a, v in zip(ASSETS, stab['low'])},
                'high': {a: r4(v) for a, v in zip(ASSETS, stab['high'])}},
        }

    forecasts, scenarios = {}, {}
    for years, cap in HORIZON_CAPS.items():
        for level in LEVELS:
            if level > cap:
                continue
            w = np.array([levels[str(level)]['weights'][a] for a in ASSETS])
            w = w / w.sum()
            f = forecast_paths(x, w, FORECAST_START, 0., years, as_of, cost_bps=15, paths=2000, seed=11,
                               windows=windows, window_weights=probs)
            lo, mid, hi = (np.asarray(q)[::12] for q in f['wealth_quantiles'])
            forecasts[f'{level}|{years}'] = {'p5': lo.round(0).tolist(), 'p50': mid.round(0).tolist(),
                                             'p95': hi.round(0).tolist(), 'loss': r4(f['loss_probability'])}
            scenarios[f'{level}|{years}'] = scenario_table(r, phases, w, FORECAST_START, 0., years)

    return {
        'horizon_caps': {str(k): v for k, v in HORIZON_CAPS.items()},
        'fund_expected_return': {a: r4(v) for a, v in zip(ASSETS, mu)},
        'fund_volatility': {a: r4(v) for a, v in zip(ASSETS, np.sqrt(np.diag(s)))},
        'levels': levels,
        'forecasts': forecasts,
        'scenarios': scenarios,
        'fund_phases': {k: v for k, v in phase_table(r, phases).items()},
        'phase_labels': PHASES,
        'phase_months': {k: int(len(r)) if k == 'all' else int(phases.reindex(r.index)[k].fillna(False).astype(bool).sum()) for k in PHASES},
        'track_dates': track_dates,
        'benchmark': {'name': 'Classic 60/40 (60% C, 40% F)', 'nav': [r4(v) for v in (1 + bench_net).cumprod()],
                      'stats': track_stats(bench_net, bench_turn, cash)},
        'method': {'risk_aversion_delta': 2.5, 'tau': 0.05, 'reference': dict(zip(ASSETS, REFERENCE.tolist())),
                   'windows': window_plan(len(r), 'auto')[0], 'window_weights': [r4(v) for v in probs],
                   'forecast_paths': 2000, 'block_months': 6, 'cost_bps': 15, 'first_out_of_sample': track_dates[0]},
    }


# ---------------------------------------------------------------------------
# Overview
# ---------------------------------------------------------------------------

def overview(model: dict) -> dict:
    sample = pd.read_csv(STUDY / 'sample_comparison.csv').set_index('fund')
    detail = pd.read_csv(STUDY / 'forecast_calibration_detail.csv')
    detail = detail[(detail.years == 1) & detail.training.str.startswith('All')]
    track = [{'label': f'Risk level {lv}', **model['levels'][str(lv)]['track']['stats']} for lv in (30, 50, 70)]
    track.append({'label': model['benchmark']['name'], **model['benchmark']['stats'], 'avg_stocks': 0.6})
    return {
        'recent_vs_full': {f: {'recent': r4(sample.loc[f, 'published_window_mean_ann']),
                               'full': r4(sample.loc[f, 'full_mean_ann'])} for f in ('TSP_C', 'TSP_F')},
        'mixes': [{'level': lv, 'weights': model['levels'][str(lv)]['weights']} for lv in (30, 50, 70)],
        'track': track,
        'calibration': [{'year': int(o[:4]) + 1, 'miss': bool(b)} for o, b in zip(detail.origin, detail.below)],
    }


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> None:
    data = pd.read_csv(DATA, index_col=0, parse_dates=True)
    r, cash = data[ASSETS], data['TBILL']
    published = data.index[data.source == 'tsp_published']

    phases = pd.read_csv(PHASE_DATA, index_col=0, parse_dates=True)
    model = model_page(r, cash, phases)
    site = {
        'meta': {'first': r.index[0].strftime('%Y-%m'), 'last': r.index[-1].strftime('%Y-%m'), 'months': int(len(r)),
                 'published_first': published[0].strftime('%Y-%m'), 'published_last': published[-1].strftime('%Y-%m'),
                 'first_out_of_sample': r.index[FIRST_TRAIN].strftime('%Y-%m')},
        'overview': overview(model),
        'model': model,
        'plan_default': plan(r, {}, phases),
    }
    (WEB / 'data').mkdir(exist_ok=True)
    (WEB / 'data' / 'site.json').write_text(json.dumps(site, separators=(',', ':')) + '\n')

    py = WEB / 'py'
    py.mkdir(exist_ok=True)
    for name in ENGINE_MODULES:
        shutil.copyfile(ROOT / 'riskpath_quant' / f'{name}.py', py / f'{name}.py')
    (py / 'manifest.json').write_text(json.dumps([f'{n}.py' for n in ENGINE_MODULES]) + '\n')
    print(f"site.json: {len(json.dumps(site)) / 1024:.0f} KB, {len(model['forecasts'])} forecasts, {len(LEVELS)} levels")


if __name__ == '__main__':
    main()
