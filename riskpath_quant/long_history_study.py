"""Long-history study: does the public model hold up on 35+ years of data?

Three questions, all answered with the same monthly data set
(riskpath_quant/data/long_history_returns.csv, built by long_history_data.py):

1. Sample bias. How different is the 81-month published TSP window from the full
   history (return, volatility, drawdown)?
2. Expected returns. Walk-forward, out-of-sample comparison of the old estimator
   (trailing sample means, 81-month style shrinkage) against Black-Litterman,
   with identical rebalance dates, constraints and costs.
3. Forecast calibration. If the model says "90% of outcomes fall in this band",
   how often did the realized outcome actually land in the band? Compared for a
   model trained on 81 months versus one trained on all history to date.

Run:  python riskpath_quant/long_history_study.py [--data PATH] [--out DIR]
Outputs: CSV tables, PNG charts and long_history_research.md in --out.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.optimize import minimize

from engine import metrics
from estimation import black_litterman, moments, window_plan
from forecast import forecast_paths
from goal_planner import calculate_goal
from personal import robust_terms
from public_research import ASSETS, CAPS, REFERENCE, public_allocate

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DATA = ROOT / 'riskpath_quant' / 'data' / 'long_history_returns.csv'
DEFAULT_OUT = ROOT / 'riskpath_quant' / 'long_history_outputs'

SHORT_WINDOW = 81            # length of the published TSP sample (Dec 2019 to Aug 2026)
FIRST_TRAIN = 60             # months of history before the first out-of-sample month
COST = 15 / 10000            # per unit of gross turnover
HORIZON_YEARS = 10           # risk horizon passed to the allocator (no horizon cap)
SCORES = (30, 50, 70)
CRISES = {
    'Dot-com 2000-02': ('2000-04-30', '2002-10-31'),
    'GFC 2007-09': ('2007-11-30', '2009-02-28'),
    'COVID 2020': ('2020-01-31', '2020-03-31'),
    'Rates 2022': ('2022-01-31', '2022-10-31'),
}


# ---------------------------------------------------------------------------
# Allocators
# ---------------------------------------------------------------------------

def legacy_allocate(train: pd.DataFrame, score: float) -> np.ndarray:
    """The previous public model, kept verbatim for comparison.

    Trailing sample means (equity means shrunk 75% to their average), a
    mean-uncertainty penalty, and risk aversion 1000 * 0.0005^(score/100).
    """
    x = train.to_numpy()
    mu, s = moments(x, 'auto')
    mu[2:] = .25 * mu[2:] + .75 * mu[2:].mean()
    n = window_plan(len(x), 'auto')[0][-1]
    lam = 1000 * 0.0005 ** (score / 100)

    def objective(w):
        return 100 * (.5 * lam * (w @ s @ w) - mu @ w + robust_terms(w, s, n)[0])

    def gradient(w):
        return 100 * (lam * (s @ w) - mu + robust_terms(w, s, n)[1])

    sol = minimize(objective, np.eye(5)[0], jac=gradient, method='SLSQP',
                   bounds=list(zip(np.zeros(5), CAPS)),
                   constraints=[{'type': 'eq', 'fun': lambda w: w.sum() - 1},
                                {'type': 'ineq', 'fun': lambda w: .8 - w[2:].sum()}],
                   options={'ftol': 1e-11, 'maxiter': 1000})
    w = np.maximum(sol.x, 0)
    return w / w.sum()


def black_litterman_allocate(train: pd.DataFrame, score: float) -> np.ndarray:
    return public_allocate(train, score, HORIZON_YEARS)[0]


def fixed(weights):
    weights = np.asarray(weights, dtype=float)
    return lambda train, score: weights


STRATEGIES = {
    'Black-Litterman': black_litterman_allocate,
    'Sample means (previous model)': legacy_allocate,
}
BENCHMARKS = {
    'Reference 60/40 (G0 F40 C36 S8 I16)': fixed(REFERENCE),
    'Classic 60/40 (C60 F40)': fixed([0, .4, .6, 0, 0]),
}


TARGET_VOLS = (0.04, 0.08, 0.12)


def sample_mean_returns(train: pd.DataFrame) -> np.ndarray:
    """Previous estimator: blended trailing means, equity means shrunk 75% to their average."""
    mu = moments(train.to_numpy(), 'auto')[0]
    mu[2:] = .25 * mu[2:] + .75 * mu[2:].mean()
    return mu


def bl_returns(train: pd.DataFrame) -> np.ndarray:
    x = train.to_numpy()
    s = moments(x, 'auto')[1]
    n = window_plan(len(x), 'auto')[0][-1]
    return black_litterman(x[-n:], s, REFERENCE, cash=0)


def max_return_at_vol(train: pd.DataFrame, target_vol: float, estimator) -> np.ndarray:
    """Maximize expected return subject to ex-ante volatility <= target.

    Same covariance, caps and equity ceiling for every estimator, so differences in
    realized results come from the expected-return estimate alone.
    """
    mu = estimator(train)
    s = moments(train.to_numpy(), 'auto')[1]
    cons = [{'type': 'eq', 'fun': lambda w: w.sum() - 1, 'jac': lambda w: np.ones(5)},
            {'type': 'ineq', 'fun': lambda w: .8 - w[2:].sum(), 'jac': lambda w: -np.r_[0, 0, 1, 1, 1.]},
            {'type': 'ineq', 'fun': lambda w: target_vol ** 2 - w @ s @ w, 'jac': lambda w: -2 * s @ w}]
    sol = minimize(lambda w: -100 * mu @ w, np.eye(5)[0], jac=lambda w: -100 * mu, method='SLSQP',
                   bounds=list(zip(np.zeros(5), CAPS)), constraints=cons, options={'ftol': 1e-12, 'maxiter': 1000})
    w = np.maximum(sol.x, 0)
    return w / w.sum()


def run_risk_matched(r: pd.DataFrame, cash: pd.Series):
    rows, curves = [], {}
    for vol in TARGET_VOLS:
        for name, estimator in [('Black-Litterman', bl_returns), ('Sample means', sample_mean_returns)]:
            allocator = lambda train, _score, est=estimator, v=vol: max_return_at_vol(train, v, est)
            net, turnover, weights = walk_forward(r, allocator, 0)
            stats = metrics(net.to_numpy(), turnover.to_numpy(), cash.loc[net.index].to_numpy())
            rows.append({'target_vol': vol, 'estimator': name, **stats,
                         'avg_equity': float(weights[['TSP_C', 'TSP_S', 'TSP_I']].sum(axis=1).mean()),
                         'avg_G': float(weights['TSP_G'].mean()), 'avg_F': float(weights['TSP_F'].mean())})
            curves[f'{name}, {vol:.0%} vol target'] = (1 + net).cumprod()
    return pd.DataFrame(rows), pd.DataFrame(curves)


# ---------------------------------------------------------------------------
# Walk-forward backtest
# ---------------------------------------------------------------------------

def walk_forward(r: pd.DataFrame, allocator, score: float, max_train: int | None = None):
    """Quarterly rebalanced, out-of-sample. Weights use only data before each month."""
    w = np.zeros(r.shape[1])
    net, turnover, weights = [], [], []
    for i in range(FIRST_TRAIN, len(r)):
        traded = 0.
        if (i - FIRST_TRAIN) % 3 == 0:
            start = 0 if max_train is None else max(0, i - max_train)
            target = allocator(r.iloc[start:i], score)
            traded = np.abs(target - w).sum()
            w = target
        x = r.iloc[i].to_numpy()
        gross = w @ x
        net.append((1 - traded * COST) * (1 + gross) - 1)
        turnover.append(traded)
        weights.append(w.copy())
        w = w * (1 + x) / (1 + gross)
    idx = r.index[FIRST_TRAIN:]
    return pd.Series(net, idx), pd.Series(turnover, idx), pd.DataFrame(weights, idx, r.columns)


def drawdown_in(net: pd.Series, start: str, end: str) -> float:
    window = net.loc[start:end]
    nav = np.r_[1., np.cumprod(1 + window.to_numpy())]
    return float((nav / np.maximum.accumulate(nav) - 1).min())


def run_backtests(r: pd.DataFrame, cash: pd.Series):
    rows, crisis_rows, curves = [], [], {}
    for score in SCORES:
        for name, allocator in {**STRATEGIES, **BENCHMARKS}.items():
            if name in BENCHMARKS and score != SCORES[0]:
                continue                               # benchmarks do not depend on score
            label = name if name in BENCHMARKS else f'{name}, score {score}'
            net, turnover, weights = walk_forward(r, allocator, score)
            stats = metrics(net.to_numpy(), turnover.to_numpy(), cash.loc[net.index].to_numpy())
            worst12 = float((1 + net).rolling(12).apply(np.prod, raw=True).min() - 1)
            rows.append({'strategy': label, 'score': None if name in BENCHMARKS else score, **stats,
                         'worst_12m': worst12, 'avg_equity': float(weights[['TSP_C', 'TSP_S', 'TSP_I']].sum(axis=1).mean()),
                         'avg_G': float(weights['TSP_G'].mean()), 'avg_F': float(weights['TSP_F'].mean())})
            crisis_rows.append({'strategy': label, **{c: drawdown_in(net, *d) for c, d in CRISES.items()}})
            curves[label] = (1 + net).cumprod()
    return pd.DataFrame(rows), pd.DataFrame(crisis_rows), pd.DataFrame(curves)


# ---------------------------------------------------------------------------
# Forecast calibration
# ---------------------------------------------------------------------------

def realized_nav(future: pd.DataFrame, w: np.ndarray) -> float:
    """Same rules as the simulator: quarterly rebalance to target, no costs."""
    nav, weights = 1., w.copy()
    for t, x in enumerate(future.to_numpy()):
        if t % 3 == 0:
            weights = w.copy()
        gross = weights @ x
        nav *= 1 + gross
        weights = weights * (1 + x) / (1 + gross)
    return nav


def calibration(r: pd.DataFrame, years: int, weights: np.ndarray, short: bool, paths: int = 2000):
    """Rolling-origin check of the 5th-95th percentile band of terminal NAV."""
    months = 12 * years
    rows = []
    for origin in range(120, len(r) - months + 1, 12):
        train = r.iloc[max(0, origin - SHORT_WINDOW):origin] if short else r.iloc[:origin]
        windows, probs = window_plan(len(train), 'auto')
        f = forecast_paths(train.to_numpy(), weights, 1., 0., years, train.index[-1], cost_bps=0,
                           paths=paths, seed=origin, windows=windows, window_weights=probs)
        lo, med, hi = (q[-1] for q in f['nav_quantiles'])
        actual = realized_nav(r.iloc[origin:origin + months], weights)
        rows.append({'origin': train.index[-1].date().isoformat(), 'p5': lo, 'p50': med, 'p95': hi, 'actual': actual})
    out = pd.DataFrame(rows)
    out['inside'] = (out.actual >= out.p5) & (out.actual <= out.p95)
    out['below'] = out.actual < out.p5
    out['above'] = out.actual > out.p95
    return out


def run_calibration(r: pd.DataFrame):
    summary, detail = [], []
    for years in (1, 3):
        for short in (True, False):
            label = f'Last {SHORT_WINDOW} months only' if short else 'All history to date (up to 240 months)'
            c = calibration(r, years, REFERENCE, short)
            c.insert(0, 'training', label)
            c.insert(0, 'years', years)
            detail.append(c)
            summary.append({'horizon_years': years, 'training': label, 'origins': len(c),
                            'inside_5_95': float(c.inside.mean()), 'below_5th': float(c.below.mean()),
                            'above_95th': float(c.above.mean()),
                            'median_band_width': float((c.p95 - c.p5).median())})
    return pd.DataFrame(summary), pd.concat(detail, ignore_index=True)


# ---------------------------------------------------------------------------
# Sample comparison and current allocations
# ---------------------------------------------------------------------------

def describe(r: pd.DataFrame) -> pd.DataFrame:
    nav = (1 + r).cumprod()
    return pd.DataFrame({
        'mean_ann': r.mean() * 12,
        'vol_ann': r.std() * np.sqrt(12),
        'max_drawdown': (nav / nav.cummax() - 1).min(),
        'worst_12m': (1 + r).rolling(12).apply(np.prod, raw=True).min() - 1,
    })


def sample_comparison(r: pd.DataFrame, published: pd.Series) -> pd.DataFrame:
    """Full history vs the months covered by the published TSP file."""
    full, short = describe(r), describe(r[published])
    out = pd.concat({'full': full, 'published_window': short}, axis=1)
    out.columns = [f'{a}_{b}' for a, b in out.columns]
    return out.rename_axis('fund').reset_index()


def current_allocations(r: pd.DataFrame) -> pd.DataFrame:
    rows = []
    for score in SCORES:
        for label, w in [('Previous model, last 81 months', legacy_allocate(r.iloc[-SHORT_WINDOW:], score)),
                         ('Black-Litterman, full history', black_litterman_allocate(r, score))]:
            rows.append({'score': score, 'model': label, **dict(zip(ASSETS, w))})
    return pd.DataFrame(rows)


EXAMPLE_PLAN = dict(initial=100000, contribution=500, years=10, goal=250000, inflation=2.5, max_drawdown=20,
                    risk_limit=10, confidence=80)


def example_plan(r: pd.DataFrame) -> dict:
    """The website's default goal-planner case, computed on the same data for the home page."""
    as_of = (r.index[-1] + pd.offsets.MonthBegin(1)).date().isoformat()
    p = dict(profile='personal', planner=True, source='public', cost=15, scenario='baseline', lookback='auto',
             as_of=as_of, **EXAMPLE_PLAN)
    g = calculate_goal(r, p, public=True)
    keep = ('kind', 'monthly', 'years', 'success', 'risk', 'median', 'verified')
    return {'inputs': EXAMPLE_PLAN, 'as_of': as_of, 'target_nominal': g['current']['target'],
            'current': {k: g['current'].get(k) for k in keep},
            'weights': dict(zip(ASSETS, map(float, g['assetWeights']))),
            'alternatives': [{k: a.get(k) for k in keep} for a in g['alternatives']]}


# ---------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------

def md_table(df: pd.DataFrame, pct: tuple = (), num: tuple = ()) -> str:
    def fmt(col, v):
        if v is None or (isinstance(v, float) and np.isnan(v)):
            return ''
        if col in pct:
            return f'{100 * v:.1f}%'
        if col in num:
            return f'{v:.2f}'
        return str(v)
    head = '| ' + ' | '.join(df.columns) + ' |\n|' + '---|' * len(df.columns) + '\n'
    body = ''.join('| ' + ' | '.join(fmt(c, v) for c, v in zip(df.columns, row)) + ' |\n'
                   for row in df.itertuples(index=False))
    return head + body


def charts(curves: pd.DataFrame, calib: pd.DataFrame, out: Path, matched_curves: pd.DataFrame) -> None:
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt

    fig, ax = plt.subplots(figsize=(10, 5.2))
    keep = [c for c in curves.columns if 'score 50' in c or 'Reference' in c]
    for c in keep:
        ax.plot(curves.index, curves[c], label=c, linewidth=1.6)
    ax.set_yscale('log')
    ax.set_ylabel('Growth of $1 (log scale, net of 15 bp costs)')
    ax.set_title('Walk-forward, out-of-sample: score 50 portfolios')
    for d0, d1 in CRISES.values():
        ax.axvspan(pd.Timestamp(d0), pd.Timestamp(d1), color='#b23c41', alpha=.08)
    ax.legend(frameon=False, fontsize=9)
    ax.spines[['top', 'right']].set_visible(False)
    fig.tight_layout()
    fig.savefig(out / 'walk_forward_score50.png', dpi=160)
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(10, 5.2))
    for c, color in zip([c for c in matched_curves.columns if '8% vol' in c], ['#0071e3', '#a1a1a6']):
        ax.plot(matched_curves.index, matched_curves[c], label=c, linewidth=1.6, color=color)
    ax.set_yscale('log')
    ax.set_ylabel('Growth of $1 (log scale, net of 15 bp costs)')
    ax.set_title('Same 8% volatility target, different expected-return estimator (out of sample)')
    for d0, d1 in CRISES.values():
        ax.axvspan(pd.Timestamp(d0), pd.Timestamp(d1), color='#b23c41', alpha=.08)
    ax.legend(frameon=False, fontsize=9)
    ax.spines[['top', 'right']].set_visible(False)
    fig.tight_layout()
    fig.savefig(out / 'risk_matched_8pct.png', dpi=160)
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(8, 4.2))
    labels = [f"{r.horizon_years}Y, {r.training}" for r in calib.itertuples()]
    ax.barh(labels, 100 * calib.inside_5_95, color=['#c84c52' if 'Last' in l else '#0071e3' for l in labels])
    ax.axvline(90, color='#1d1d1f', linestyle='--', linewidth=1)
    ax.text(90.5, -0.45, 'target 90%', fontsize=9)
    ax.set_xlim(0, 100)
    ax.set_xlabel('Share of realized outcomes inside the forecast 5th-95th band (%)')
    ax.set_title('Forecast calibration, rolling yearly origins')
    ax.spines[['top', 'right']].set_visible(False)
    fig.tight_layout()
    fig.savefig(out / 'forecast_calibration.png', dpi=160)
    plt.close(fig)


def write_report(out: Path, data: pd.DataFrame, provenance: dict, tables: dict) -> None:
    validation_path = out / 'proxy_validation.csv'
    validation = pd.read_csv(validation_path) if validation_path.exists() else None
    bt, crises, calib, sample, alloc, matched, detail = (tables[k] for k in (
        'backtest', 'crises', 'calibration', 'sample', 'allocations', 'matched', 'calib_detail'))
    misses = detail[(detail.years == 1) & detail.below & detail.training.str.startswith('All')]
    miss_years = ', '.join(str(int(o[:4]) + 1) for o in misses.origin) or 'none'
    text = f"""# Long-history study

Generated by `long_history_study.py` from `data/long_history_returns.csv`.
Sample: {data.index[0]:%b %Y} to {data.index[-1]:%b %Y}, {len(data)} months
({int((data.source == 'tsp_published').sum())} published TSP months, the rest public proxies).
Data sources and proxy construction: see `long_history_data.py` and `data/long_history_provenance.json`.

## 1. The published TSP window (Dec 2019 onward) is not a typical period

{md_table(sample, pct=tuple(c for c in sample.columns if c != 'fund'))}

## 2. Proxy quality on the overlap with published TSP returns

{md_table(validation, pct=('tracking_error_ann', 'actual_mean_ann', 'proxy_mean_ann'), num=('correlation', 'beta_proxy_on_actual')) if validation is not None else 'Not available.'}

## 3. Walk-forward, out of sample

First out-of-sample month: {data.index[FIRST_TRAIN]:%b %Y}. Quarterly rebalancing, 15 bp per unit traded,
weights from data available before each month only. Sharpe uses one-month T-bills.

### 3a. Same risk, different expected-return estimator

Each month-end rebalance maximizes expected return subject to the same ex-ante volatility
target, covariance, caps and 80% equity ceiling. Only the expected-return estimate differs,
so this isolates whether Black-Litterman forecasts returns better than trailing sample means.

{md_table(matched, pct=('target_vol', 'cagr', 'vol', 'max_drawdown', 'es95_monthly', 'annual_turnover', 'avg_equity', 'avg_G', 'avg_F'), num=('sharpe',))}

### 3b. The public risk-score model, before and after

Same score, different risk levels: the previous model mapped a score of 50 to a portfolio that
was mostly G Fund. Read this table as "what a user got", not as a like-for-like estimator test.
Note that portfolios heavy in G Fund show high Sharpe ratios versus T-bills because the G Fund
pays a Treasury note yield without price risk, a feature specific to the TSP.

{md_table(bt, pct=('cagr', 'vol', 'max_drawdown', 'es95_monthly', 'annual_turnover', 'worst_12m', 'avg_equity', 'avg_G', 'avg_F'), num=('sharpe',))}

### Drawdowns in crisis windows

{md_table(crises, pct=tuple(CRISES))}

## 4. Forecast calibration

Each year from month 120 onward, simulate the fixed reference portfolio and record whether the
realized terminal NAV fell inside the 5th-95th percentile band. A calibrated model lands inside
about 90% of the time. Origins overlap for the 3-year horizon, so treat these as indicative.

{md_table(calib, pct=('inside_5_95', 'below_5th', 'above_95th', 'median_band_width'))}

Finding: neither training window is well calibrated in the downside tail. With full history the
realized 1-year outcome fell below the 5th percentile in {misses.shape[0]} of {int(calib.iloc[1].origins)} years
(years ending in {miss_years}), against about 5% expected. Six-month block resampling with fixed
weights does not reproduce how fast losses cluster in crises. Candidate fixes: longer or
stationary blocks, volatility scaling of resampled returns, or a regime component.

## 5. Allocations at the latest date (10-year horizon)

{md_table(alloc, pct=tuple(ASSETS))}

## Limitations

- Proxies are not the funds: the overlap table above shows how close they are.
- Monthly data hides intramonth drawdowns.
- Small numbers of calibration origins; overlapping windows are not independent.
- One reference portfolio and one risk-aversion mapping; results depend on both.
"""
    (out / 'long_history_research.md').write_text(text)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', default=str(DEFAULT_DATA))
    parser.add_argument('--out', default=str(DEFAULT_OUT))
    args = parser.parse_args()

    data = pd.read_csv(args.data, index_col=0, parse_dates=True)
    r, cash = data[ASSETS], data['TBILL']
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    sample = sample_comparison(r, data['source'].eq('tsp_published'))
    alloc = current_allocations(r)
    bt, crises, curves = run_backtests(r, cash)
    calib, calib_detail = run_calibration(r)
    matched, matched_curves = run_risk_matched(r, cash)

    for name, table in [('sample_comparison', sample), ('current_allocations', alloc), ('walk_forward', bt),
                        ('risk_matched', matched),
                        ('crisis_drawdowns', crises), ('forecast_calibration', calib),
                        ('forecast_calibration_detail', calib_detail)]:
        table.to_csv(out / f'{name}.csv', index=False, float_format='%.6f')
    charts(curves, calib, out, matched_curves)

    provenance_path = Path(args.data).with_name('long_history_provenance.json')
    provenance = json.loads(provenance_path.read_text()) if provenance_path.exists() else {}
    write_report(out, data, provenance, dict(backtest=bt, crises=crises, calibration=calib, sample=sample, allocations=alloc,
                                            matched=matched, calib_detail=calib_detail))

    summary = {
        'first_month': data.index[0].date().isoformat(), 'last_month': data.index[-1].date().isoformat(),
        'months': len(data),
        'walk_forward': bt.to_dict(orient='records'),
        'calibration': calib.to_dict(orient='records'),
        'risk_matched': matched.to_dict(orient='records'),
    }
    (out / 'summary.json').write_text(json.dumps(summary, indent=2, default=float) + '\n')
    (out / 'example_plan.json').write_text(json.dumps(example_plan(r), indent=2, default=float) + '\n')
    print(bt.round(4).to_string(index=False))
    print(calib.round(3).to_string(index=False))
    print(matched.round(4).to_string(index=False))


if __name__ == '__main__':
    main()
