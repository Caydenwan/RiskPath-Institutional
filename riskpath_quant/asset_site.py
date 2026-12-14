"""Precompute everything the website shows for the v3 model (asset_model.py).

Inputs (public)   data/asset_history.csv, data/asset_phases.csv  (asset_history.py)
                  long_history_outputs/v3_research.json, v3_robustness.json, v3_design_grid.csv
Outputs (public)  web/data/site.json   this month's mix per level, track record since 1965, research
                  web/data/paths.bin   simulated wealth multipliers for the Plan page
                  data/v3_signal_log.csv  one row per level per month, appended, never rewritten

Simulated futures resample the model's own walk-forward monthly returns in 6-month blocks
(crises included). History supplies the excess return over T-bills; today's T-bill rate is added
back, so the plan reflects current cash yields rather than the 1960s-2020s average.

    python riskpath_quant/asset_site.py
"""
from __future__ import annotations

import json
import os
from dataclasses import asdict
from pathlib import Path

import numpy as np
import pandas as pd

import asset_model as am
from asset_research import CHOSEN, CRISES, DESIGN_END, GRID, HOLDOUT_START, START, window_drawdown
from scenarios import PHASES, draw_phase_months, phase_runs

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'riskpath_quant' / 'data'
RESULTS = ROOT / 'riskpath_quant' / 'long_history_outputs'
WEB = Path(os.environ.get('RISKPATH_SITE_OUT', ROOT / 'web' / 'data'))

PATHS, YEARS, BLOCK = 500, 30, 6
SCENARIOS = {
    'bear_market': ('Starts in a stock bear market (1 year)', 'bear_market', 12),
    'recession': ('Starts with a recession (1 year)', 'recession', 12),
    'rising_rates': ('Starts with rising rates (2 years)', 'rising_rates', 24),
    'high_inflation': ('Starts with high inflation (3 years)', 'high_inflation', 36),
}
FUNDS = {   # asset -> (ticker, name, holds, role, sleeve, history source)
    'EQ': ('VTI', 'Vanguard Total Stock Market ETF', 'About 3,600 US companies, large to small, in proportion to their size.',
           'Growth engine. Held while US stocks are in an uptrend.', 'equity',
           'US stock market total return, Ken French Data Library (CRSP), monthly since 1926; used from 1962'),
    'T10': ('IEF', 'iShares 7-10 Year Treasury Bond ETF', 'US Treasury bonds maturing in 7 to 10 years.',
            'Ballast. Usually rises when stocks crash, and pays interest. Held while bonds are in an uptrend.', 'rates',
            '10-year constant-maturity Treasury rolled monthly, from FRED daily yields since 1962'),
    'CASH': ('BIL', 'SPDR Bloomberg 1-3 Month T-Bill ETF', 'US Treasury bills maturing in 1 to 3 months.',
             'Where money waits when the model steps aside. Earns the T-bill rate and barely moves.', 'cash',
             'One-month Treasury bill, Ken French Data Library, since 1926'),
}
TICKER = {a: f[0] for a, f in FUNDS.items()}
SLEEVES = {
    'equity': ('US stocks', 'The main growth engine. Highest long-run return, deepest falls.'),
    'rates': ('US Treasuries', 'Government bonds. Usually rise when stocks crash, but fell hard when inflation rose (1970s, 2022).'),
    'cash': ('T-bills', 'Money that waits. The model moves here when a trend breaks or markets get rough.'),
}


def r4(x) -> float:
    return round(float(x), 4)


def crisis_rows(r: pd.Series) -> list[dict]:
    rows = []
    nav = (1 + r).cumprod()
    for name, (lo, hi) in CRISES.items():
        if pd.Timestamp(lo) < r.index[0]:
            continue
        fall = window_drawdown(r, lo, hi)
        win = nav.loc[lo:hi]
        prior = nav.loc[:pd.Timestamp(lo) - pd.offsets.MonthEnd(1)]
        base = float(prior.iloc[-1]) if len(prior) else 1.
        path = np.r_[base, win.to_numpy()]
        i = int(np.argmin(path / np.maximum.accumulate(path) - 1))
        trough = win.index[max(i - 1, 0)]
        high = float(np.maximum.accumulate(path)[i])
        after = nav.loc[trough:]
        back = after[after >= high]
        rows.append({'name': name, 'fall': r4(fall), 'low': trough.strftime('%b %Y'),
                     'recovery_months': None if back.empty else int(len(nav.loc[trough:back.index[0]]) - 1)})
    return rows


def phase_stats(r: pd.Series, phases: pd.DataFrame) -> dict:
    ph = phases.reindex(r.index)
    out = {}
    for key in PHASES:
        mask = np.ones(len(r), bool) if key == 'all' else ph[key].fillna(False).astype(bool).to_numpy()
        v = r.to_numpy()[mask]
        out[key] = None if len(v) < 6 else {'months': int(len(v)), 'return': r4(12 * v.mean()),
                                            'vol': r4(v.std(ddof=1) * 12 ** .5), 'worst_month': r4(v.min()),
                                            'up_share': r4((v > 0).mean())}
    return out


def wealth_tables(g: np.ndarray, years: int):
    a = np.cumprod(1 + g, axis=1)
    a_prev = np.c_[np.ones(len(g)), a[:, :-1]]
    b = a * np.cumsum(1 / a_prev, axis=1)
    fall = np.minimum.accumulate(a / np.maximum.accumulate(np.c_[np.ones(len(g)), a], axis=1)[:, 1:] - 1, axis=1)
    ends = np.arange(12, 12 * years + 1, 12) - 1
    return a[:, ends].T, b[:, ends].T, np.minimum(np.round(-fall[:, ends].T * 200), 255)


def block_indices(n: int, months: int, paths: int, rng) -> np.ndarray:
    starts = rng.integers(0, n - BLOCK + 1, size=(paths, -(-months // BLOCK)))
    return (starts[:, :, None] + np.arange(BLOCK)).reshape(paths, -1)[:, :months]


def simulation(excess: dict[int, np.ndarray], cash_now: float, flags: pd.DataFrame, seed: int = 11):
    """Same random draws for every level, so differences come from the level, not from luck."""
    rng = np.random.default_rng(seed)
    n = len(next(iter(excess.values())))
    idx = block_indices(n, 12 * YEARS, PATHS, rng)
    shock = {k: draw_phase_months(phase_runs(flags[p].to_numpy()), m, PATHS, rng) for k, (_, p, m) in SCENARIOS.items()}
    A, B, F, S = [], [], [], {k: ([], [], []) for k in SCENARIOS}
    for lv in am.LEVELS:
        g = excess[lv] + cash_now / 12
        a, b, f = wealth_tables(g[idx], YEARS)
        A.append(a); B.append(b); F.append(f)
        for k, (_, _, m) in SCENARIOS.items():
            sa, sb, sf = wealth_tables(g[shock[k]], m // 12)
            S[k][0].append(sa); S[k][1].append(sb); S[k][2].append(sf[-1])
    parts = [np.asarray(A, '<f4'), np.asarray(B, '<f4'), np.asarray(F, 'u1')]
    for k in SCENARIOS:
        parts += [np.asarray(S[k][0], '<f4'), np.asarray(S[k][1], '<f4'), np.asarray(S[k][2], 'u1')]
    return parts


def calibration(track: pd.Series, cash: pd.Series, paths: int = 2000) -> list[dict]:
    """Each December from 1974: a 90% range for the next 12 months from the model's record up to then."""
    rows, rng = [], np.random.default_rng(5)
    ex = (track - cash.reindex(track.index)).to_numpy()
    for origin in pd.date_range('1974-12-31', track.index[-13], freq='YE-DEC'):
        n = int(track.index.searchsorted(origin, side='right'))
        c = float(cash.loc[:origin].iloc[-12:].mean())
        sims = np.prod(1 + ex[:n][block_indices(n, 12, paths, rng)] + c, axis=1) - 1
        realized = float(np.prod(1 + track.iloc[n:n + 12].to_numpy()) - 1)
        p5, p50, p95 = np.quantile(sims, [.05, .5, .95])
        rows.append({'year': origin.year + 1, 'p5': r4(p5), 'p50': r4(p50), 'p95': r4(p95), 'actual': r4(realized),
                     'below': bool(realized < p5), 'above': bool(realized > p95)})
    return rows


def append_signal_log(now: dict, as_of: str) -> None:
    path = DATA / 'v3_signal_log.csv'
    log = pd.read_csv(path) if path.exists() else pd.DataFrame(columns=['as_of', 'level', 'VTI', 'IEF', 'BIL'])
    if as_of in set(log['as_of'].astype(str)):
        return
    new = pd.DataFrame([{'as_of': as_of, 'level': lv, **{TICKER[a]: r4(w[a]) for a in ('EQ', 'T10', 'CASH')}}
                        for lv, w in now.items()])
    pd.concat([log, new]).to_csv(path, index=False)


def main() -> None:
    h = pd.read_csv(DATA / 'asset_history.csv', index_col=0, parse_dates=True)
    phases = pd.read_csv(DATA / 'asset_phases.csv', index_col=0, parse_dates=True)
    research = json.loads((RESULTS / 'v3_research.json').read_text())
    robust = json.loads((RESULTS / 'v3_robustness.json').read_text())
    grid = pd.read_csv(RESULTS / 'v3_design_grid.csv')
    p = am.Params(**CHOSEN)
    cash = h['CASH']
    cash_now = float(cash.iloc[-12:].mean() * 12)
    as_of = (h.index[-1] + pd.offsets.MonthBegin(1)).date().isoformat()

    vol, rho = am.risk_forecast(h, p)
    levels, excess, now = {}, {}, {}
    track_dates = None
    for lv in am.LEVELS:
        m = am.run(h, lv, p, start=START)
        b = am.bench_returns(h, lv).loc[m.index]
        track_dates = [d.strftime('%Y-%m') for d in m.index]
        w = am.weights_now(h, lv, p)
        now[lv] = w
        wv = np.array([w['EQ'], w['T10']])
        ve, vb, rr = vol.iloc[-1]['EQ'], vol.iloc[-1]['T10'], rho.iloc[-1]
        cov = np.array([[ve * ve, rr * ve * vb], [rr * ve * vb, vb * vb]])
        pv = float(np.sqrt(wv @ cov @ wv))
        rs = wv * (cov @ wv) / pv ** 2 if pv > 1e-9 else np.zeros(2)
        pol = am.benchmark_weights(lv)
        bench_vol_now = float(np.sqrt(pol @ cov @ pol))
        excess[lv] = (m['ret'] - cash.loc[m.index]).to_numpy()
        levels[str(lv)] = {
            'weights': {TICKER[a]: r4(w[a]) for a in ('EQ', 'T10', 'CASH') if w[a] > 1e-4},
            'policy': {'VTI': r4(pol[0]), 'IEF': r4(pol[1]), 'BIL': 0.0},
            'risk_share': {'VTI': r4(rs[0]), 'IEF': r4(rs[1]), 'BIL': 0.0},
            'sleeves': {'equity': r4(w['EQ']), 'rates': r4(w['T10']), 'cash': r4(w['CASH'])},
            'signal': {'trend_on': {TICKER[a]: v for a, v in w['trend_on'].items()}, 'target_vol': r4(w['target_vol']),
                       'forecast_vol': r4(pv), 'policy_forecast_vol': r4(bench_vol_now)},
            'history': {'return': r4((1 + m['ret']).prod() ** (12 / len(m)) - 1), 'vol': r4(m['ret'].std() * 12 ** .5)},
            'expected_return': r4(cash_now + 12 * excess[lv].mean()),
            'volatility': r4(m['ret'].std() * 12 ** .5),
            'phases': phase_stats(m['ret'], phases),
            'track': {'nav': [round(float(v), 4) for v in (1 + m['ret']).cumprod()],
                      'stats': {k: r4(v) for k, v in am.stats(m['ret'], cash).items()},
                      'crises': crisis_rows(m['ret']), 'avg_stocks': r4(m['EQ'].mean()),
                      'turnover': r4(m['turnover'].mean() * 12),
                      'exposure': {'VTI': [round(float(v), 3) for v in m['EQ']], 'IEF': [round(float(v), 3) for v in m['T10']]}},
            'bench': {'name': f'{lv}/{100 - lv} stocks/Treasuries', 'nav': [round(float(v), 4) for v in (1 + b).cumprod()],
                      'stats': {k: r4(v) for k, v in am.stats(b, cash).items()}, 'crises': crisis_rows(b),
                      'phases': phase_stats(b, phases)},
        }
        print(f'level {lv}: VTI {w["EQ"]:.0%} IEF {w["T10"]:.0%} BIL {w["CASH"]:.0%}  '
              f'Sharpe {levels[str(lv)]["track"]["stats"]["sharpe"]:.2f} vs {levels[str(lv)]["bench"]["stats"]["sharpe"]:.2f}')

    track_index = pd.DatetimeIndex(pd.to_datetime(track_dates) + pd.offsets.MonthEnd(0))
    flags = phases[list(k for k in PHASES if k != 'all')].reindex(track_index).fillna(False).astype(bool)
    parts = simulation(excess, cash_now, flags)
    WEB.mkdir(parents=True, exist_ok=True)
    blob = b''.join(x.tobytes() for x in parts)
    (WEB / 'paths.bin').write_bytes(blob)

    full = h.loc[START:]
    tickers = {}
    for a, (t, name, holds, role, sleeve, source) in FUNDS.items():
        x = full[a]
        tickers[t] = {'name': name, 'holds': holds, 'role': role, 'sleeve': sleeve, 'source': source,
                      'history_return': r4((1 + x).prod() ** (12 / len(x)) - 1), 'volatility': r4(x.std() * 12 ** .5),
                      'expected_return': r4(cash_now + 12 * (x - full['CASH']).mean()),
                      'phases': {k: (None if v is None else {'return': v['return'], 'vol': v['vol']})
                                 for k, v in phase_stats(x, phases).items()}}

    track50 = am.run(h, 50, p, start=START)['ret']
    cal = calibration(track50, cash)
    append_signal_log(now, as_of)
    log = pd.read_csv(DATA / 'v3_signal_log.csv')

    chosen_label = p.label()
    design_top = grid.assign(gain=grid['sharpe_gain']).sort_values('gain', ascending=False)
    site = {
        'meta': {'model': 'v3', 'first': track_dates[0], 'last': track_dates[-1], 'months': len(track_dates),
                 'data_first': h.index[0].strftime('%Y-%m'), 'as_of': as_of, 'first_out_of_sample': HOLDOUT_START[:7],
                 'design_end': DESIGN_END[:7], 'holdout_start': HOLDOUT_START[:7], 'cash_now': r4(cash_now),
                 'backfilled_share': 0.0},
        'sleeves': {g: {'label': l, 'about': ab} for g, (l, ab) in SLEEVES.items()},
        'tickers': tickers,
        'order': ['VTI', 'IEF', 'BIL'],
        'levels': levels,
        'track_dates': track_dates,
        'benchmark': {'name': 'Classic 60/40 (60% stocks, 40% 10-year Treasuries)', **{k: levels['60']['bench'][k] for k in ('nav', 'stats', 'crises', 'phases')}},
        'phase_labels': PHASES,
        'phase_months': {k: (len(track_dates) if k == 'all' else int(flags[k].sum())) for k in PHASES},
        'scenarios': {k: {'label': v[0], 'phase': v[1], 'months': v[2]} for k, v in SCENARIOS.items()},
        'calibration': cal,
        'paths': {'levels': am.LEVELS, 'years': YEARS, 'paths': PATHS, 'block': BLOCK, 'cost': am.FEE,
                  'fall_unit': 0.005, 'scenario_order': list(SCENARIOS), 'bytes': len(blob)},
        'research': {
            'protocol': {'start': START[:7], 'design': [START[:7], DESIGN_END[:7]], 'holdout_start': HOLDOUT_START[:7],
                         'choice_rule': 'highest average Sharpe gain over the same-level benchmark across levels 20-80, '
                                        'with no deeper max drawdown at any of them; ties to the simpler variant',
                         'variants': len(GRID), 'rounds': 2},
            'chosen': {**CHOSEN, 'label': chosen_label},
            'design_top': design_top[['trend', 'bond_trend', 'vol', 'tilt', 'band', 'sharpe_gain', 'dd_ok']].head(8).to_dict('records'),
            'periods': {k: {'table': v['table'], 'p_value': v['p_value']} for k, v in research['periods'].items()},
            'all_variants_holdout': research['all_variants_holdout'],
            'robustness': robust['robustness'], 'decades': robust['decades_level60'],
            'equal_risk': robust['equal_risk_full'],
            'equal_risk_holdout': robust.get('equal_risk_holdout', []),
        },
        'method': {**asdict(p), 'fee': am.FEE, 'trade_cost': am.TRADE_COST, 'tilt': p.tilt},
        'signal_log': log.to_dict('records')[-11 * 24:],
    }
    (WEB / 'site.json').write_text(json.dumps(site, separators=(',', ':'), default=float) + '\n')
    print(f"site.json {len(json.dumps(site, default=float)) / 1024:.0f} KB, paths.bin {len(blob) / 1024:.0f} KB; "
          f"calibration: {sum(c['below'] for c in cal)} below, {sum(c['above'] for c in cal)} above of {len(cal)}")


if __name__ == '__main__':
    main()
