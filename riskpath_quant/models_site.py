"""Website data for the models a visitor can choose, and the side-by-side comparison.

    core          v3 (asset_model.py): US stocks, 10-year Treasuries, T-bills. Built by asset_site.py into
                  web/data/site.json and paths.bin; this file only reads its returns for the comparison.
    diversified   v4 (v4_model.py), frozen choice: five asset classes, trend rule, risk budget
    parity        the same five assets in equal risk, scaled to the budget, no trend rule
    classic       L% US stocks and (100 - L)% 10-year Treasuries, rebalanced monthly (no model)

Outputs   web/data/models/<id>.json and <id>.paths.bin  (same layout as site.json and paths.bin)
          web/data/compare.json                          every model and benchmark on common dates

    cd riskpath_quant && python models_site.py
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

import asset_model as am
import v4_model as v4
from asset_site import (DATA, RESULTS, SCENARIOS, WEB, YEARS, PATHS, BLOCK, block_indices, crisis_rows,
                        phase_stats, r4, simulation)
from scenarios import PHASES
from v4_research import CHOSEN as V4_CHOSEN, DESIGN_END, GLOBAL_6040, HOLDOUT_START, START as V4_START, us_bench

MODELS_DIR = WEB / 'models'
FUNDS = {   # asset -> (ticker, name, holds, role, sleeve, history source)
    'EQ': ('VTI', 'Vanguard Total Stock Market ETF', 'About 3,600 US companies, large to small, in proportion to their size.',
           'Growth engine: US companies.', 'equity', 'US stock market total return, Ken French Data Library (CRSP)'),
    'INTL': ('VEA', 'Vanguard FTSE Developed Markets ETF', 'About 4,000 companies in Europe, Japan, Canada, Australia and other developed markets outside the US.',
             'Second growth engine: other economies and currencies, so the portfolio does not depend on the US alone.', 'intl',
             'Ken French international index (MSCI data, EAFE weights) 1975-1990, then Ken French Developed ex US market'),
    'T10': ('IEF', 'iShares 7-10 Year Treasury Bond ETF', 'US Treasury bonds maturing in 7 to 10 years.',
            'Ballast. Usually rises when stocks crash, and pays interest.', 'rates',
            '10-year constant-maturity Treasury rolled monthly, from FRED daily yields'),
    'T20': ('TLT', 'iShares 20+ Year Treasury Bond ETF', 'US Treasury bonds maturing in 20 years or more.',
            'Stronger crash hedge per dollar than IEF, so bonds can carry a real share of the risk without borrowing. Hurt most when inflation rises.',
            'rates', '20-year constant-maturity Treasury rolled monthly, from FRED daily yields (30-year in 1987-1993)'),
    'GOLD': ('GLD', 'SPDR Gold Shares', 'Physical gold bullion held in London vaults.',
             'Inflation and currency hedge. Moves mostly independently of stocks and bonds.', 'gold',
             'World Bank monthly average gold price less 0.40% a year until Nov 2004, then GLD total return'),
    'CASH': ('BIL', 'SPDR Bloomberg 1-3 Month T-Bill ETF', 'US Treasury bills maturing in 1 to 3 months.',
             'Where money waits when the model steps aside. Earns the T-bill rate and barely moves.', 'cash',
             'One-month Treasury bill, Ken French Data Library'),
}
SLEEVES = {
    'equity': ('US stocks', 'Highest long-run return, deepest falls.'),
    'intl': ('Developed ex-US stocks', 'Other economies and currencies. Lagged US stocks after 2010.'),
    'rates': ('US Treasuries', 'Usually rise when stocks crash, but fell hard when inflation rose (1970s, 2022).'),
    'gold': ('Gold', 'Pays no income. Rose in the 1970s and after 2001, fell for two decades in between.'),
    'cash': ('T-bills', 'Money that waits.'),
}
SLEEVE_OF = {'EQ': 'equity', 'INTL': 'intl', 'T10': 'rates', 'T20': 'rates', 'GOLD': 'gold', 'CASH': 'cash'}
TICKER = {a: f[0] for a, f in FUNDS.items()}

MODELS = {
    'core': {'name': 'Core trend', 'short': 'Core', 'funds': 3, 'assets': ['EQ', 'T10', 'CASH'],
             'about': 'US stocks and 10-year Treasuries, a trend rule on each, and a risk budget. The original RiskPath model (v3).'},
    'diversified': {'name': 'Diversified trend', 'short': 'Diversified', 'funds': 6, 'assets': v4.ASSETS + ['CASH'],
                    'about': 'Five asset classes in equal risk, a trend rule on each, inflation and fragility overlays, and the same risk budget (v4).'},
    'parity': {'name': 'Risk parity', 'short': 'Risk parity', 'funds': 6, 'assets': v4.ASSETS + ['CASH'],
               'about': 'The same five assets in equal risk, scaled to the risk budget, always held. No trend rule.'},
    'classic': {'name': 'Classic mix', 'short': 'Classic', 'funds': 2, 'assets': ['EQ', 'T10'],
                'about': 'L% US stocks and the rest in 10-year Treasuries, rebalanced monthly. No model: the benchmark everything is measured against.'},
}


def calibration(track: pd.Series, cash: pd.Series, paths: int = 2000) -> list[dict]:
    """Each December after three years of record: a 90% range for the next 12 months from the record up to then."""
    rows, rng = [], np.random.default_rng(5)
    ex = (track - cash.reindex(track.index)).to_numpy()
    first = track.index[0] + pd.DateOffset(years=3)
    for origin in pd.date_range(first, track.index[-13], freq='YE-DEC'):
        n = int(track.index.searchsorted(origin, side='right'))
        c = float(cash.loc[:origin].iloc[-12:].mean())
        sims = np.prod(1 + ex[:n][block_indices(n, 12, paths, rng)] + c, axis=1) - 1
        realized = float(np.prod(1 + track.iloc[n:n + 12].to_numpy()) - 1)
        p5, p50, p95 = np.quantile(sims, [.05, .5, .95])
        rows.append({'year': origin.year + 1, 'p5': r4(p5), 'p50': r4(p50), 'p95': r4(p95), 'actual': r4(realized),
                     'below': bool(realized < p5), 'above': bool(realized > p95)})
    return rows


def model_runs(model: str, h: pd.DataFrame, bh: pd.DataFrame) -> tuple[dict[int, pd.DataFrame], v4.Prepared | None]:
    if model == 'classic':
        out = {}
        for lv in am.LEVELS:
            r = us_bench(h, lv).loc[V4_START:]
            w = pd.DataFrame({'ret': r, 'turnover': 0.0, 'EQ': lv / 100, 'T10': 1 - lv / 100}, index=r.index)
            out[lv] = w
        return out, None
    p = v4.Params(**V4_CHOSEN) if model == 'diversified' else v4.Params(risk=V4_CHOSEN['risk'], anchor='erc', trend=False)
    prep = v4.Prepared(h, p)
    return {lv: v4.run(h, lv, p, start=V4_START, prep=prep, budget_history=bh) for lv in am.LEVELS}, prep


def weights_now(model: str, h: pd.DataFrame, bh: pd.DataFrame, lv: int, prep) -> dict:
    if model == 'classic':
        return {'EQ': lv / 100, 'T10': 1 - lv / 100, 'CASH': 0.0, 'trend_on': {}, 'budget': None, 'forecast_vol': None,
                'cov': None}
    t = len(h) - 1
    tv = am.target_vol(bh, lv).reindex(h.index).iloc[t]
    budget = float(tv * prep.cut[t])
    w = v4.final_weights(prep.cov[t], prep.anchor[t], budget)
    out = {a: float(x) for a, x in zip(v4.ASSETS, w)}
    out.update({'CASH': float(1 - w.sum()), 'budget': budget, 'forecast_vol': float(np.sqrt(w @ prep.cov[t] @ w)),
                'trend_on': ({a: bool(o) for a, o in zip(v4.ASSETS, prep.on[t])} if prep.p.trend else {}),
                'cov': prep.cov[t], 'fragility_cut': bool(prep.cut[t] < 1)})
    return out


def build_model(model: str, h: pd.DataFrame, bh: pd.DataFrame, phases: pd.DataFrame, research: dict | None) -> dict:
    info = MODELS[model]
    cash = h['CASH']
    cash_now = float(cash.iloc[-12:].mean() * 12)
    as_of = (h.index[-1] + pd.offsets.MonthBegin(1)).date().isoformat()
    runs, prep = model_runs(model, h, bh)
    held = [a for a in info['assets'] if a != 'CASH'] + ['CASH']
    levels, excess = {}, {}
    dates = None
    for lv in am.LEVELS:
        m = runs[lv]
        b = us_bench(h, lv).loc[m.index]
        dates = [d.strftime('%Y-%m') for d in m.index]
        w = weights_now(model, h, bh, lv, prep)
        pol = {'EQ': lv / 100, 'T10': 1 - lv / 100}
        assets = [a for a in held if a != 'CASH']
        wv = np.array([w.get(a, 0.0) for a in assets])
        if w['cov'] is not None:
            cov = w['cov']
            idx = [v4.ASSETS.index(a) for a in assets]
            c = cov[np.ix_(idx, idx)]
            pv = float(np.sqrt(wv @ c @ wv))
            rs = wv * (c @ wv) / pv ** 2 if pv > 1e-9 else np.zeros(len(wv))
            pw = np.array([pol.get(a, 0.0) for a in assets])
            pol_vol = float(np.sqrt(pw @ c @ pw))
        else:
            pv, pol_vol = None, None
            rs = None
        excess[lv] = (m['ret'] - cash.loc[m.index]).to_numpy()
        sleeves = {}
        for a in held:
            sleeves[SLEEVE_OF[a]] = sleeves.get(SLEEVE_OF[a], 0) + w.get(a, 0.0)
        levels[str(lv)] = {
            'weights': {TICKER[a]: r4(w.get(a, 0.0)) for a in held if w.get(a, 0.0) > 1e-4},
            'policy': {TICKER[a]: r4(pol.get(a, 0.0)) for a in held},
            'risk_share': ({TICKER[a]: r4(x) for a, x in zip(assets, rs)} | {'BIL': 0.0}) if rs is not None else
                          {'VTI': r4(lv / 100), 'IEF': r4(1 - lv / 100)},
            'sleeves': {k: r4(v) for k, v in sleeves.items()},
            'signal': {'trend_on': {TICKER[a]: v for a, v in w['trend_on'].items()},
                       'target_vol': r4(w['budget']) if w['budget'] else None, 'forecast_vol': r4(pv) if pv else None,
                       'policy_forecast_vol': r4(pol_vol) if pol_vol else None, 'fragility_cut': w.get('fragility_cut', False)},
            'history': {'return': r4((1 + m['ret']).prod() ** (12 / len(m)) - 1), 'vol': r4(m['ret'].std() * 12 ** .5)},
            'expected_return': r4(cash_now + 12 * excess[lv].mean()),
            'volatility': r4(m['ret'].std() * 12 ** .5),
            'phases': phase_stats(m['ret'], phases),
            'track': {'nav': [round(float(v), 4) for v in (1 + m['ret']).cumprod()],
                      'stats': {k: r4(v) for k, v in am.stats(m['ret'], cash).items()},
                      'crises': crisis_rows(m['ret']),
                      'avg_stocks': r4(sum(m[a].mean() for a in ('EQ', 'INTL') if a in m)),
                      'turnover': r4(m['turnover'].mean() * 12),
                      'exposure': {TICKER[a]: [round(float(v), 3) for v in m[a]] for a in assets}},
            'bench': {'name': f'{lv}/{100 - lv} stocks/Treasuries', 'nav': [round(float(v), 4) for v in (1 + b).cumprod()],
                      'stats': {k: r4(v) for k, v in am.stats(b, cash).items()}, 'crises': crisis_rows(b),
                      'phases': phase_stats(b, phases)},
        }
    track_index = pd.DatetimeIndex(pd.to_datetime(dates) + pd.offsets.MonthEnd(0))
    flags = phases[list(k for k in PHASES if k != 'all')].reindex(track_index).fillna(False).astype(bool)
    parts = simulation(excess, cash_now, flags)
    blob = b''.join(x.tobytes() for x in parts)
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    (MODELS_DIR / f'{model}.paths.bin').write_bytes(blob)
    full = h.loc[V4_START:]
    tickers = {}
    for a in held:
        t, name, holds, role, sleeve, source = FUNDS[a]
        x = full[a]
        tickers[t] = {'name': name, 'holds': holds, 'role': role, 'sleeve': sleeve, 'source': source,
                      'history_return': r4((1 + x).prod() ** (12 / len(x)) - 1), 'volatility': r4(x.std() * 12 ** .5),
                      'expected_return': r4(cash_now + 12 * (x - full['CASH']).mean()),
                      'phases': {k: (None if v is None else {'return': v['return'], 'vol': v['vol']})
                                 for k, v in phase_stats(x, phases).items()}}
    site = {
        'meta': {'model': model, 'model_name': info['name'], 'about': info['about'], 'trend': model == 'diversified',
                 'first': dates[0], 'last': dates[-1], 'months': len(dates), 'data_first': h.index[0].strftime('%Y-%m'),
                 'as_of': as_of, 'first_out_of_sample': dates[0], 'design_end': DESIGN_END[:7],
                 'holdout_start': HOLDOUT_START[:7], 'cash_now': r4(cash_now), 'backfilled_share': 0.0},
        'sleeves': {g: {'label': SLEEVES[g][0], 'about': SLEEVES[g][1]} for g in dict.fromkeys(SLEEVE_OF[a] for a in held)},
        'tickers': tickers,
        'order': [TICKER[a] for a in held],
        'levels': levels,
        'track_dates': dates,
        'benchmark': {'name': 'Classic 60/40 (60% stocks, 40% 10-year Treasuries)',
                      **{k: levels['60']['bench'][k] for k in ('nav', 'stats', 'crises', 'phases')}},
        'phase_labels': PHASES,
        'phase_months': {k: (len(dates) if k == 'all' else int(flags[k].sum())) for k in PHASES},
        'scenarios': {k: {'label': v[0], 'phase': v[1], 'months': v[2]} for k, v in SCENARIOS.items()},
        'calibration': calibration(runs[50]['ret'], cash),
        'paths': {'levels': am.LEVELS, 'years': YEARS, 'paths': PATHS, 'block': BLOCK, 'cost': am.FEE,
                  'fall_unit': 0.005, 'scenario_order': list(SCENARIOS), 'bytes': len(blob), 'file': f'models/{model}.paths.bin'},
        'research': research or {},
        'method': {'fee': am.FEE, 'trade_cost': am.TRADE_COST},
    }
    (MODELS_DIR / f'{model}.json').write_text(json.dumps(site, separators=(',', ':'), default=float) + '\n')
    print(f'{model}: {len(json.dumps(site, default=float)) / 1024:.0f} KB, paths {len(blob) / 1024:.0f} KB')
    return {lv: runs[lv]['ret'] for lv in am.LEVELS}


def v4_research_summary() -> dict:
    d = json.loads((RESULTS / 'v4_design.json').read_text())
    r = json.loads((RESULTS / 'v4_research.json').read_text())
    return {'kind': 'v4', 'chosen': d['chosen'], 'label': d['label'], 'pbo': d['pbo'], 'dsr': d['deflated_sharpe_60'],
            'design_grid': [{k: g[k] for k in ('label', 'sharpe_gain', 'dd_ok', 'm_sharpe_60', 'b_sharpe_60', 'm_dd_60', 'b_dd_60')}
                            for g in d['grid']],
            'periods': r['periods'], 'equal_risk': r['equal_risk_holdout'], 'crises': r['crises_level60'],
            'robustness': r['robustness_level60'], 'all_variants_holdout': r['all_variants_holdout'],
            'design': d['design_period'], 'assets_since_2000': assets_since(HOLDOUT_START)}


def assets_since(lo: str) -> dict:
    h = pd.read_csv(DATA / 'v4_history.csv', index_col=0, parse_dates=True).loc[lo:]
    out = {TICKER[a]: {k: r4(v) for k, v in am.stats(h[a], h['CASH']).items()} for a in v4.ASSETS}
    out['corr_vti_vea'] = r4(h['EQ'].corr(h['INTL']))
    return out


def compare(rets: dict[str, dict[int, pd.Series]], h: pd.DataFrame) -> None:
    cash = h['CASH']
    start = pd.Timestamp(V4_START)
    common = h.loc[start:].index
    gl = v4.fixed_mix_returns(h, GLOBAL_6040).loc[common]
    periods = {'full': (V4_START, None), 'design': (V4_START, DESIGN_END), 'holdout': (HOLDOUT_START, None)}
    out = {'models': {k: {'name': v['name'], 'short': v['short'], 'funds': v['funds'], 'about': v['about'],
                          'tickers': [TICKER[a] for a in v['assets']]} for k, v in MODELS.items()},
           'dates': [d.strftime('%Y-%m') for d in common], 'periods': {k: [v[0][:7], (v[1] or str(common[-1].date()))[:7]] for k, v in periods.items()},
           'levels': {}, 'global_6040': {}}
    for name, (lo, hi) in periods.items():
        out['global_6040'][name] = {k: r4(v) for k, v in am.stats(gl.loc[lo:hi], cash).items()}
    out['global_6040']['nav'] = [round(float(v), 4) for v in (1 + gl).cumprod()]
    for lv in am.LEVELS:
        row = {}
        for k, by_level in rets.items():
            r = by_level[lv].reindex(common)
            entry = {'nav': [round(float(v), 4) for v in (1 + r).cumprod()]}
            for name, (lo, hi) in periods.items():
                s = am.stats(r.loc[lo:hi], cash)
                entry[name] = {k2: r4(v) for k2, v in s.items()}
            entry['crises'] = crisis_rows(r)
            row[k] = entry
        out['levels'][str(lv)] = row
    # same realized risk as the US 60/40 and the global 60/40, holdout
    eq = {}
    for bname, b in [('US 60/40', us_bench(h, 60)), ('Global 60/40', v4.fixed_mix_returns(h, GLOBAL_6040))]:
        bb = b.loc[HOLDOUT_START:]
        bs = am.stats(bb, cash)
        eq[bname] = {'bench': {k: r4(v) for k, v in bs.items()}, 'models': {}}
        for k, by_level in rets.items():
            if k == 'classic':
                continue
            vols = {lv: am.stats(by_level[lv].loc[HOLDOUT_START:], cash) for lv in am.LEVELS}
            ml = max((lv for lv in am.LEVELS if vols[lv]['vol'] <= bs['vol'] + 1e-9), default=0)
            eq[bname]['models'][k] = {'level': ml, **{k2: r4(v) for k2, v in vols[ml].items()}}
    out['equal_risk_holdout'] = eq
    out['versions'] = versions(rets, h)
    (WEB / 'compare.json').write_text(json.dumps(out, separators=(',', ':'), default=float) + '\n')
    print(f"compare.json {len(json.dumps(out, default=float)) / 1024:.0f} KB")


def versions(rets: dict[str, dict[int, pd.Series]], h: pd.DataFrame) -> list[dict]:
    """Every RiskPath version, each on its own published walk-forward record, beside a 60/40 on the same dates."""
    cash = h['CASH']
    wf = pd.read_csv(RESULTS / 'walk_forward.csv').set_index('strategy')
    v2 = json.loads((RESULTS / 'v2_record.json').read_text())
    lo = HOLDOUT_START
    rows = []

    def row(name, held, period, s, b, why):
        rows.append({'name': name, 'held': held, 'period': period, 'cagr': r4(s['cagr']), 'vol': r4(s['vol']),
                     'sharpe': r4(s['sharpe']), 'max_drawdown': r4(s['max_drawdown']),
                     'bench_sharpe': r4(b['sharpe']), 'bench_max_drawdown': r4(b['max_drawdown']), 'why': why})

    c6040 = wf.loc['Classic 60/40 (C60 F40)']
    tsp = 'TSP G, F, C, S and I funds'
    row('v1 · sample-mean optimizer, score 50', tsp, '1990-2026', wf.loc['Sample means (previous model), score 50'], c6040,
        'Optimizing on sample means put about 90% in the G Fund, a principal-protected fund only federal employees can buy, '
        'so the low risk did not carry over to anyone else. Its first version was fit on 81 months of a bull market.')
    row('v1.1 · Black-Litterman, score 50', tsp, '1990-2026', wf.loc['Black-Litterman, score 50'], c6040,
        'Equilibrium returns fixed the G Fund problem, but it was still TSP-only and had a lower Sharpe ratio than a plain 60/40.')
    nav = pd.Series(v2['levels']['50'], index=pd.to_datetime(v2['track_dates']) + pd.offsets.MonthEnd(0))
    r2 = nav.pct_change().loc[lo:]
    b2 = us_bench(h, 60).reindex(r2.index)
    row('v2 · 28 ETFs, Black-Litterman, level 50', '28 ETFs in 7 sleeves (stocks, bonds, REITs, BDCs, gold, managed futures and more)',
        f'{lo[:4]}-{h.index[-1].year}', am.stats(r2, cash), am.stats(b2, cash),
        f'{v2["backfilled_share"]:.0%} of fund history was estimated by a factor model because many ETFs are young. REITs, BDCs and '
        'high yield fell with stocks in 2008, so it was more volatile and fell further than a 60/40.')
    b60 = us_bench(h, 60).loc[lo:]
    row('v3 · Core trend, level 60', 'VTI, IEF, BIL', f'{lo[:4]}-{h.index[-1].year}', am.stats(rets['core'][60].loc[lo:], cash),
        am.stats(b60, cash), 'Current default. Chosen on 1965-1999, tested once on 2000 onward.')
    row('v4 · Diversified trend, level 60', 'VTI, VEA, IEF, TLT, GLD, BIL', f'{lo[:4]}-{h.index[-1].year}',
        am.stats(rets['diversified'][60].loc[lo:], cash), am.stats(b60, cash),
        'Offered as a choice. Beat the US and global 60/40 at the same risk, but not Core; its design-period overfitting test (PBO 0.52) failed the protocol.')
    return rows


def main() -> None:
    h = pd.read_csv(DATA / 'v4_history.csv', index_col=0, parse_dates=True)
    bh = pd.read_csv(DATA / 'asset_history.csv', index_col=0, parse_dates=True)
    phases = pd.read_csv(DATA / 'asset_phases.csv', index_col=0, parse_dates=True)
    rets = {}
    v3p = am.Params(**json.loads((RESULTS / 'v3_research.json').read_text())['chosen'])
    rets['core'] = {lv: am.run(bh, lv, v3p, start='1965-01-31')['ret'] for lv in am.LEVELS}
    rets['diversified'] = build_model('diversified', h, bh, phases, v4_research_summary())
    rets['parity'] = build_model('parity', h, bh, phases, {'kind': 'parity'})
    rets['classic'] = build_model('classic', h, bh, phases, {'kind': 'classic'})
    compare(rets, h)


if __name__ == '__main__':
    main()
