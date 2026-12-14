"""RiskPath v3 allocation model: a risk budget per level, spent on stocks and Treasuries.

Assets (monthly, from asset_history.py; real index data from 1962, nothing backfilled)
    CASH  T-bills        EQ  US stock market        T10  10-year Treasury

Benchmark for risk level L (0 to 100): L% stocks and (100 - L)% 10-year Treasuries,
rebalanced monthly. Level 60 is the classic 60/40.

The model, at the start of each month, using only information available at the prior month end:

1. Risk budget. The level's target volatility is the benchmark's own long-run volatility,
   measured on its returns up to the prior month (expanding window). Same risk, by construction.
2. Risk forecast. Volatilities are the average of the last one and three months of realized daily
   volatility; the stock-bond correlation is the last three months' realized correlation, shrunk 50%
   toward its long-run mean. Daily data make the forecast fast enough to matter.
3. Trend. An asset is held only while its trailing 12-month return beats cash (time-series
   momentum; Moskowitz, Ooi and Pedersen 2012). If stocks fail and Treasuries pass, Treasuries may
   fill the portfolio up to the risk budget; if Treasuries fail, stocks stay at most at their benchmark
   weight and the rest goes to T-bills (see spend_budget).
4. Spending the budget. Hold the benchmark's stock share. If the forecast risk of that mix is above
   the budget, scale it down and hold T-bills for the rest. Never borrow, never short.

Params' defaults are the chosen model (CHOSEN in asset_research.py). The other settings, among them
a tilt of up to 20 points from bonds to stocks while forecast risk is below the budget, were tried in
the design stage and not chosen.

Every rule is fixed in advance and the few settings were chosen on 1965-1999 only
(see asset_research.py); 2000 onward is a holdout.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

RISKY = ['EQ', 'T10']
LEVELS = list(range(0, 101, 10))
FEE = 0.0010          # 10 bp a year of fund costs, charged to model and benchmark alike
TRADE_COST = 0.0010   # 10 bp per unit of one-way turnover (ETF spread and commissions)
VOL_FLOOR = 0.01


@dataclass(frozen=True)
class Params:
    """Model settings. The defaults are the model chosen on 1965-1999 (asset_research.CHOSEN)."""
    trend: str = 'tsmom12'      # 'none', 'tsmom12' (12m return vs cash), 'sma10' (price vs 10m average)
    bond_trend: bool = True     # apply the trend rule to Treasuries too
    vol: str = 'blend'          # 'none' (no risk scaling), '1m', '3m' or 'blend' realized-vol window
    tilt: float = 0.0           # how far the stock share may move from the benchmark's (design grid: 0 or 0.2)
    corr_shrink: float = 0.5    # shrink the 3-month correlation toward its long-run mean
    band: float = 0.0           # skip a trade unless some weight moves by more than this
    lag: int = 0                # robustness only: act on signals this many months late

    def label(self) -> str:
        return (f'trend={self.trend}{"" if self.bond_trend else "(stocks only)"} vol={self.vol} tilt={self.tilt:g}'
                + (f' band={self.band:g}' if self.band else ''))


def benchmark_weights(level: float) -> np.ndarray:
    e = level / 100
    return np.array([e, 1 - e])


def bench_returns(h: pd.DataFrame, level: float) -> pd.Series:
    w = benchmark_weights(level)
    gross = h[RISKY].to_numpy() @ w
    # monthly rebalancing back to fixed weights: turnover from drift
    x = h[RISKY].to_numpy()
    drift = w * (1 + x) / (1 + gross)[:, None]
    turnover = np.r_[0, np.abs(w - drift[:-1]).sum(axis=1)]
    return pd.Series(gross - FEE / 12 - turnover * TRADE_COST, h.index)


def trend_on(h: pd.DataFrame, p: Params) -> pd.DataFrame:
    """1 if the asset may be held next month, from data up to this month end."""
    on = pd.DataFrame(1.0, index=h.index, columns=RISKY)
    if p.trend == 'none':
        return on
    for a in RISKY:
        if a == 'T10' and not p.bond_trend:
            continue
        idx = (1 + h[a]).cumprod()
        if p.trend == 'tsmom12':
            cash = (1 + h['CASH']).cumprod()
            sig = idx / idx.shift(12) - cash / cash.shift(12)
        elif p.trend == 'sma10':
            sig = idx - idx.rolling(10).mean()
        else:
            raise ValueError(p.trend)
        on[a] = (sig > 0).astype(float).where(sig.notna(), 1.0)
    return on


def risk_forecast(h: pd.DataFrame, p: Params) -> tuple[pd.DataFrame, pd.Series]:
    """Annualized vol of EQ and T10 and their correlation, known at each month end."""
    if p.vol == 'none':
        vol = pd.DataFrame({a: h[f'VOL3m_{a}'] for a in RISKY})
    elif p.vol == 'blend':
        vol = pd.DataFrame({a: .5 * h[f'VOL1m_{a}'] + .5 * h[f'VOL3m_{a}'] for a in RISKY})
    else:
        vol = pd.DataFrame({a: h[f'VOL{p.vol}_{a}'] for a in RISKY})
    rho = h['CORR3m_EQ_T10']
    long_run = rho.expanding(min_periods=12).mean().fillna(rho)
    rho = (1 - p.corr_shrink) * rho + p.corr_shrink * long_run
    return vol.clip(lower=VOL_FLOOR), rho.clip(-.95, .95)


def portfolio_vol(e: float, b: float, ve: float, vb: float, rho: float) -> float:
    return float(np.sqrt(max((e * ve) ** 2 + (b * vb) ** 2 + 2 * e * b * ve * vb * rho, 0)))


def spend_budget(level: float, target: float, on: np.ndarray, ve: float, vb: float, rho: float,
                 tilt: float) -> np.ndarray:
    """Stock and bond weights (the rest is T-bills) that use at most `target` volatility."""
    e0 = level / 100
    eq_on, bd_on = bool(on[0]), bool(on[1])
    if eq_on and bd_on:
        lo, hi = max(0., e0 - tilt), min(1., e0 + tilt)
        grid = np.linspace(lo, hi, 81)
        vols = np.array([portfolio_vol(e, 1 - e, ve, vb, rho) for e in grid])
        fits = grid[vols <= target + 1e-12]
        if len(fits):
            # the stock share closest to (and not riskier than) the budget, nearest the benchmark
            best = fits[np.argmin(np.abs(vols[vols <= target + 1e-12] - target) + 1e-6 * np.abs(fits - e0))]
            return np.array([best, 1 - best])
        e = lo                                      # still too risky at the lowest stock share: scale down
        k = target / max(portfolio_vol(e, 1 - e, ve, vb, rho), 1e-9)
        return np.array([e, 1 - e]) * min(k, 1.)
    if eq_on:
        e = min(e0 + tilt, 1., target / ve)
        return np.array([e, 0.])
    if bd_on:
        b = min(1., target / vb)
        return np.array([0., b])
    return np.zeros(2)


def target_vol(h: pd.DataFrame, level: float, min_months: int = 36) -> pd.Series:
    """Benchmark's long-run volatility, expanding window, known at each month end."""
    r = bench_returns(h, level)
    return (r.expanding(min_periods=min_months).std() * 12 ** .5)


def run(h: pd.DataFrame, level: float, p: Params, start: str | None = None,
        trade_cost: float = TRADE_COST) -> pd.DataFrame:
    """Walk forward. Row t holds the weights chosen at the end of month t-1 and month t's return."""
    on = trend_on(h, p)
    vol, rho = risk_forecast(h, p)
    tv = target_vol(h, level)
    x = h[RISKY].to_numpy()
    cash = h['CASH'].to_numpy()
    rows, w_prev = [], np.zeros(2)
    dates = h.index
    first = 1 if start is None else max(1, dates.searchsorted(pd.Timestamp(start)))
    for t in range(first, len(h)):
        s = dates[max(t - 1 - p.lag, 0)]          # decide with data up to the prior month end
        if p.vol == 'none':
            w = benchmark_weights(level) * on.loc[s].to_numpy()
        elif np.isnan(tv.loc[s]) or vol.loc[s].isna().any() or np.isnan(rho.loc[s]):
            w = benchmark_weights(level)
        else:
            w = spend_budget(level, tv.loc[s], on.loc[s].to_numpy(), vol.loc[s, 'EQ'], vol.loc[s, 'T10'],
                             rho.loc[s], p.tilt)
        if p.band and t > first and np.abs(w - w_prev).max() <= p.band and (w > 0).tolist() == (w_prev > 1e-9).tolist():
            w = w_prev                               # inside the no-trade band: let it drift
        traded = np.abs(w - w_prev).sum()          # dollars of stocks and bonds bought or sold
        gross = w @ x[t] + (1 - w.sum()) * cash[t]
        net = gross - FEE / 12 - traded * trade_cost
        rows.append((dates[t], net, traded, w[0], w[1]))
        drift = np.r_[w * (1 + x[t]), (1 - w.sum()) * (1 + cash[t])] / (1 + gross)
        w_prev = drift[:2]
    out = pd.DataFrame(rows, columns=['date', 'ret', 'turnover', 'EQ', 'T10']).set_index('date')
    out['CASH'] = 1 - out['EQ'] - out['T10']
    return out


def weights_now(h: pd.DataFrame, level: float, p: Params) -> dict:
    """Weights for next month, from data up to the last month end."""
    on = trend_on(h, p).iloc[-1].to_numpy()
    vol, rho = risk_forecast(h, p)
    tv = target_vol(h, level).iloc[-1]
    if p.vol == 'none':
        w = benchmark_weights(level) * on
        return {'EQ': float(w[0]), 'T10': float(w[1]), 'CASH': float(1 - w.sum()),
                'target_vol': float(tv), 'trend_on': dict(zip(RISKY, map(bool, on)))}
    w = spend_budget(level, tv, on, vol.iloc[-1]['EQ'], vol.iloc[-1]['T10'], rho.iloc[-1], p.tilt)
    return {'EQ': float(w[0]), 'T10': float(w[1]), 'CASH': float(1 - w.sum()),
            'target_vol': float(tv), 'trend_on': dict(zip(RISKY, map(bool, on)))}


def stats(r: pd.Series, cash: pd.Series) -> dict:
    nav = (1 + r).cumprod()
    years = len(r) / 12
    ex = r - cash.reindex(r.index)
    return {
        'cagr': float(nav.iloc[-1] ** (1 / years) - 1),
        'vol': float(r.std() * 12 ** .5),
        'sharpe': float(ex.mean() / r.std() * 12 ** .5),
        'max_drawdown': float((nav / nav.cummax().clip(lower=1.0) - 1).min()),   # starts from the initial $1
        'worst_12m': float((1 + r).rolling(12).apply(np.prod, raw=True).min() - 1),
    }
