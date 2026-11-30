"""Precompute everything the website shows for the 28-ETF model.

Inputs (private, CI only)  private_data/etf_backfilled_returns.csv, etf_backfill_flags.csv
Inputs (public)            data/economic_phases.csv, long_history_outputs/etf_backfill.csv
Outputs (public)           web/data/site.json   model per risk level, track record, phases, backtests
                           web/data/paths.bin   simulated wealth multipliers for the Plan page

No raw ETF returns are written to the public outputs. The browser gets weights, summary
statistics, portfolio-level track records and simulated wealth multipliers. Plan results for
any amount are computed from those multipliers instantly in JavaScript:

    wealth after t years = initial x A[t] + monthly saving x B[t]      (per simulated path)

where A is the growth of $1 invested today and B the value of $1 saved at the start of
every month. Both depend only on the mix, so one table serves every input.

    python riskpath_quant/etf_site.py
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import numpy as np
import pandas as pd

from engine import metrics
from estimation import window_plan
from etf_universe import SLEEVES, TICKERS
from institutional import ASSETS, G, GROUPS
from long_history_study import CRISES, FIRST_TRAIN, walk_forward
import etf_model
from etf_model import BAND, CAPS, CORE_CAP, SATELLITE_CAP, expected_returns, market_reference, sleeve_bounds
from scenarios import PHASES, draw_phase_months, phase_runs, phase_table

ROOT = Path(__file__).resolve().parents[1]
PRIVATE = ROOT / 'riskpath_quant' / 'private_data'
PHASE_DATA = ROOT / 'riskpath_quant' / 'data' / 'economic_phases.csv'
FIT_TABLE = Path(os.environ.get('RISKPATH_FIT_TABLE', ROOT / 'riskpath_quant' / 'long_history_outputs' / 'etf_backfill.csv'))
WEB = Path(os.environ.get('RISKPATH_SITE_OUT', ROOT / 'web' / 'data'))   # override only for local development

LEVELS = list(range(0, 101, 10))
PATHS, YEARS, BLOCK = 500, 30, 6
COST = 0.0015                     # 15 bp a year of fund and trading costs
MIN_WEIGHT = 0.02                 # positions below 2% are dropped so the mix is easy to buy
SCENARIOS = {                     # key: (label, phase, months drawn from that phase first)
    'bear_market': ('Starts in a stock bear market (1 year)', 'bear_market', 12),
    'recession': ('Starts with a recession (1 year)', 'recession', 12),
    'rising_rates': ('Starts with rising rates (2 years)', 'rising_rates', 24),
    'high_inflation': ('Starts with high inflation (3 years)', 'high_inflation', 36),
}
BENCHMARK = {'VTI': 0.6, 'IEF': 0.4}
GLOBAL_BENCHMARK = {'VTI': 0.4, 'VEA': 0.2, 'IEF': 0.4}
SLEEVE_OF = {a: g for g, names in GROUPS.items() for a in names}


def r4(x) -> float:
    return round(float(x), 4)


def clean(w: np.ndarray) -> np.ndarray:
    """Drop positions under MIN_WEIGHT and round to 0.1%, keeping the total at 100%."""
    w = np.where(w < MIN_WEIGHT, 0, w)
    w = np.round(w / w.sum(), 3)
    w[np.argmax(w)] += 1 - w.sum()
    return np.round(w, 3)


VIEW_WEIGHT = 0.0                # walk-forward test (view_test): any trust in past returns lowered the Sharpe ratio
VIEW_TEST = (0.0, 0.05, 0.25, 1.0)


def allocate(r: pd.DataFrame, level: float, view_weight: float = VIEW_WEIGHT) -> np.ndarray:
    return etf_model.allocate(r, level, view_weight)


def model_moments(r: pd.DataFrame):
    return expected_returns(r, VIEW_WEIGHT)


def nav_stats(net: pd.Series, turnover: pd.Series, cash: pd.Series) -> dict:
    m = metrics(net.to_numpy(), turnover.to_numpy(), cash.loc[net.index].to_numpy())
    worst12 = (1 + net).rolling(12).apply(np.prod, raw=True).min() - 1
    return {'cagr': r4(m['cagr']), 'vol': r4(m['vol']), 'sharpe': r4(m['sharpe']),
            'max_drawdown': r4(m['max_drawdown']), 'worst_12m': r4(worst12)}


def crisis_replay(net: pd.Series) -> list[dict]:
    nav = (1 + net).cumprod()
    rows = []
    for name, (start, end) in CRISES.items():
        prior = nav.loc[:pd.Timestamp(start) - pd.offsets.MonthEnd(1)]
        level0 = float(prior.iloc[-1]) if len(prior) else 1.0
        window = np.r_[level0, nav.loc[start:end].to_numpy()]
        dd = window / np.maximum.accumulate(window) - 1
        trough = nav.loc[start:end].index[max(int(np.argmin(dd)) - 1, 0)]
        old_high = float(np.maximum.accumulate(window)[np.argmin(dd)])
        after = nav.loc[trough:]
        back = after[after >= old_high]
        rows.append({'name': name, 'fall': r4(dd.min()), 'low': trough.strftime('%b %Y'),
                     'recovery_months': None if back.empty else int(len(nav.loc[trough:back.index[0]]) - 1)})
    return rows


# ---------------------------------------------------------------------------
# Simulation tables for the Plan page and the Model forecast
# ---------------------------------------------------------------------------

def block_indices(n: int, months: int, paths: int, rng) -> np.ndarray:
    starts = rng.integers(0, n - BLOCK + 1, size=(paths, -(-months // BLOCK)))
    return (starts[:, :, None] + np.arange(BLOCK)).reshape(paths, -1)[:, :months]


def wealth_tables(g: np.ndarray, years: int):
    """g: (paths, months) monthly net returns. Returns A, B, max fall at each year end."""
    a = np.cumprod(1 + g, axis=1)
    a_prev = np.c_[np.ones(len(g)), a[:, :-1]]
    b = a * np.cumsum(1 / a_prev, axis=1)          # $1 at the start of every month
    fall = np.minimum.accumulate(a / np.maximum.accumulate(np.c_[np.ones(len(g)), a], axis=1)[:, 1:] - 1, axis=1)
    ends = np.arange(12, 12 * years + 1, 12) - 1
    return a[:, ends].T, b[:, ends].T, np.minimum(np.round(-fall[:, ends].T * 200), 255)


def simulation(x_adj: np.ndarray, weights: dict, phases: pd.DataFrame, index: pd.DatetimeIndex, seed: int = 11):
    """Normal paths (6-month blocks from the whole history) and scenario openings drawn from
    real months of each economic phase. The same random draws are used for every risk level,
    so differences between levels come from the mix, not from luck."""
    rng = np.random.default_rng(seed)
    idx = block_indices(len(x_adj), 12 * YEARS, PATHS, rng)
    ph = phases.reindex(index).fillna(False).astype(bool)
    shock_idx = {k: draw_phase_months(phase_runs(ph[p].to_numpy()), months, PATHS, rng)
                 for k, (_, p, months) in SCENARIOS.items()}
    A, B, F, S = [], [], [], {k: ([], [], []) for k in SCENARIOS}
    for level in LEVELS:
        w = np.array([weights[level][a] for a in ASSETS])
        port = x_adj @ w - COST / 12
        a, b, f = wealth_tables(port[idx], YEARS)
        A.append(a); B.append(b); F.append(f)
        for k, (_, _, months) in SCENARIOS.items():
            sa, sb, sf = wealth_tables(port[shock_idx[k]], months // 12)
            S[k][0].append(sa); S[k][1].append(sb); S[k][2].append(sf[-1])
    parts = [np.asarray(A, '<f4'), np.asarray(B, '<f4'), np.asarray(F, 'u1')]
    for k in SCENARIOS:
        parts += [np.asarray(S[k][0], '<f4'), np.asarray(S[k][1], '<f4'), np.asarray(S[k][2], 'u1')]
    return parts


# ---------------------------------------------------------------------------
# Forecast check: were past one-year ranges honest?
# ---------------------------------------------------------------------------

def adjusted(x: np.ndarray, mu: np.ndarray) -> np.ndarray:
    """History supplies the shape and the crises; the model supplies the average return."""
    return x - x.mean(axis=0) + mu / 12


def calibration(r: pd.DataFrame, level: int = 50, paths: int = 2000) -> list[dict]:
    rows, rng = [], np.random.default_rng(5)
    for origin in pd.date_range(r.index[FIRST_TRAIN], r.index[-13], freq='YE-DEC'):
        train = r.loc[:origin]
        w = clean(allocate(train, level))
        mu, _ = model_moments(train)
        port = adjusted(train.to_numpy(), mu) @ w - COST / 12
        sims = np.prod(1 + port[block_indices(len(port), 12, paths, rng)], axis=1) - 1
        nxt = r.loc[origin:].iloc[1:13].to_numpy() @ w
        realized = float(np.prod(1 + nxt) - 1)
        p5, p50, p95 = np.quantile(sims, [.05, .5, .95])
        rows.append({'year': origin.year + 1, 'p5': r4(p5), 'p50': r4(p50), 'p95': r4(p95), 'actual': r4(realized),
                     'below': bool(realized < p5), 'above': bool(realized > p95)})
    return rows


def view_test(r: pd.DataFrame, cash: pd.Series, level: int = 50) -> list[dict]:
    """Walk-forward at one level with different trust in past returns (0 = equilibrium only)."""
    rows = []
    for v in VIEW_TEST:
        net, turn, _ = walk_forward(r, lambda train, lv: clean(allocate(train, lv, v)), level)
        rows.append({'view_weight': v, **nav_stats(net, turn, cash)})
    return rows


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> None:
    r = pd.read_csv(PRIVATE / 'etf_backfilled_returns.csv', index_col=0, parse_dates=True)[ASSETS]
    flags = pd.read_csv(PRIVATE / 'etf_backfill_flags.csv', index_col=0, parse_dates=True)[ASSETS].astype(bool)
    phases = pd.read_csv(PHASE_DATA, index_col=0, parse_dates=True)
    fits = pd.read_csv(FIT_TABLE).set_index('ticker')
    cash = r['BIL']

    mu, s = model_moments(r)
    vol = np.sqrt(np.diag(s))
    corr = s / np.outer(vol, vol)
    x_adj = adjusted(r.to_numpy(), mu)

    bench_w = np.array([BENCHMARK.get(a, 0.) for a in ASSETS])
    bench_net, bench_turn, _ = walk_forward(r, lambda train, _: bench_w, 0)
    track_dates = [d.strftime('%Y-%m') for d in bench_net.index]
    glob_w = np.array([GLOBAL_BENCHMARK.get(a, 0.) for a in ASSETS])
    glob_net, glob_turn, _ = walk_forward(r, lambda train, _: glob_w, 0)

    weights, levels = {}, {}
    for level in LEVELS:
        w = clean(allocate(r, level))
        weights[level] = dict(zip(ASSETS, w))
        risk = w * (s @ w) / (w @ s @ w)
        net, turn, wf_w = walk_forward(r, lambda train, lv: clean(allocate(train, lv)), level)
        levels[str(level)] = {
            'weights': {a: r4(v) for a, v in zip(ASSETS, w) if v > 0},
            'risk_share': {a: r4(v) for a, v in zip(ASSETS, risk) if w[ASSETS.index(a)] > 0},
            'expected_return': r4(w @ mu), 'volatility': r4(np.sqrt(w @ s @ w)),
            'sleeves': {g: r4(v) for g, v in zip(GROUPS, G @ w)},
            'phases': phase_table(r, phases, dict(zip(ASSETS, w)))['mix'],
            'track': {'nav': [round(float(v), 3) for v in (1 + net).cumprod()],
                      'stats': nav_stats(net, turn, cash), 'crises': crisis_replay(net),
                      'avg_stocks': r4((wf_w.to_numpy() @ G.T)[:, list(GROUPS).index('equity')].mean())},
        }
        print(f'level {level}: {sum(v > 0 for v in w)} ETFs, return {w @ mu:.1%}, vol {np.sqrt(w @ s @ w):.1%}')

    parts = simulation(x_adj, weights, phases, r.index)
    WEB.mkdir(parents=True, exist_ok=True)
    blob = b''.join(p.tobytes() for p in parts)
    (WEB / 'paths.bin').write_bytes(blob)

    ticker_phase = phase_table(r, phases)
    backfilled_share = flags.mean()
    tickers = {}
    for a in ASSETS:
        name, holds, role = TICKERS[a]
        f = fits.loc[a]
        tickers[a] = {
            'name': name, 'holds': holds, 'role': role, 'sleeve': SLEEVE_OF[a],
            'expected_return': r4(mu[ASSETS.index(a)]), 'volatility': r4(vol[ASSETS.index(a)]),
            'cap': r4(CAPS[ASSETS.index(a)]),
            'real_start': str(f['real_start']), 'r2': r4(f['r2']), 'factors': str(f['factors']).split(),
            'backfilled_share': r4(backfilled_share[a]),
            'phases': {k: (None if v is None else {'return': v['return'], 'vol': v['vol']}) for k, v in ticker_phase[a].items()},
        }

    ph = phases.reindex(r.index).fillna(False).astype(bool)
    site = {
        'meta': {'first': r.index[0].strftime('%Y-%m'), 'last': r.index[-1].strftime('%Y-%m'), 'months': int(len(r)),
                 'as_of': (r.index[-1] + pd.offsets.MonthBegin(1)).date().isoformat(),
                 'backfilled_share': r4(flags.to_numpy().mean()),
                 'first_out_of_sample': track_dates[0]},
        'sleeves': {g: {'label': SLEEVES[g][0], 'about': SLEEVES[g][1]} for g in GROUPS},
        'sleeve_bounds': {str(lv): {g: [r4(a), r4(b)] for g, a, b in zip(GROUPS, *sleeve_bounds(lv))} for lv in LEVELS},
        'tickers': tickers,
        'order': ASSETS,
        'correlation': [[round(float(v), 2) for v in row] for row in corr],
        'levels': levels,
        'track_dates': track_dates,
        'benchmark': {'name': '60/40 (60% VTI, 40% IEF)', 'nav': [round(float(v), 3) for v in (1 + bench_net).cumprod()],
                      'stats': nav_stats(bench_net, bench_turn, cash), 'crises': crisis_replay(bench_net),
                      'phases': phase_table(r, phases, BENCHMARK | {a: 0. for a in ASSETS if a not in BENCHMARK})['mix']},
        'benchmark_global': {'name': 'Global 60/40 (40% VTI, 20% VEA, 40% IEF)', 'stats': nav_stats(glob_net, glob_turn, cash),
                             'crises': crisis_replay(glob_net), 'nav': [round(float(v), 3) for v in (1 + glob_net).cumprod()],
                             'phases': phase_table(r, phases, GLOBAL_BENCHMARK | {a: 0. for a in ASSETS if a not in GLOBAL_BENCHMARK})['mix']},
        'phase_labels': PHASES,
        'phase_months': {k: int(len(r)) if k == 'all' else int(ph[k].sum()) for k in PHASES},
        'scenarios': {k: {'label': v[0], 'phase': v[1], 'months': v[2]} for k, v in SCENARIOS.items()},
        'calibration': calibration(r),
        'paths': {'levels': LEVELS, 'years': YEARS, 'paths': PATHS, 'block': BLOCK, 'cost': COST,
                  'fall_unit': 0.005, 'scenario_order': list(SCENARIOS), 'bytes': len(blob)},
        'view_test': view_test(r, cash),
        'method': {'risk_aversion_delta': etf_model.DELTA, 'tau': 0.05, 'view_weight': VIEW_WEIGHT,
                   'reference': {a: r4(v) for a, v in zip(ASSETS, market_reference())},
                   'windows': window_plan(len(r), 'auto')[0], 'min_weight': MIN_WEIGHT, 'cost': COST,
                   'band': BAND, 'core_cap': CORE_CAP, 'satellite_cap': SATELLITE_CAP},
    }
    (WEB / 'site.json').write_text(json.dumps(site, separators=(',', ':')) + '\n')
    cal = site['calibration']
    print(f"site.json {len(json.dumps(site)) / 1024:.0f} KB, paths.bin {len(blob) / 1024:.0f} KB; "
          f"calibration: {sum(c['below'] for c in cal)} below p5, {sum(c['above'] for c in cal)} above p95 of {len(cal)}")


if __name__ == '__main__':
    main()
