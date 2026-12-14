"""RiskPath v4: one risk budget per level, spread across five asset classes. See docs/v4_protocol.md.

Assets (monthly, from v4_data.py; real index data from 1975, nothing backfilled)
    EQ US stocks   INTL developed ex-US stocks   T10 10-year Treasury   T20 20-year Treasury   GOLD gold
    CASH T-bills (whatever is not invested)

Each month end, using only data up to that month end, for risk level L:

1. Risk forecast. Iterated EWMA (Johansson, Ogut, Pelger, Schmelzer and Boyd 2023): volatility per
   asset first, then the correlation of volatility-scaled returns (24-month half-life).
2. Inflation stress (optional). When last year's CPI inflation is 4% or more, stock-Treasury
   correlations are floored at +0.3 (Campbell, Pflueger and Viceira 2020: in inflationary regimes
   bonds stop hedging stocks).
3. Trend. An asset is held only if its return over months t-12..t-1 beat cash (12-1 time-series
   momentum; Moskowitz, Ooi and Pedersen 2012).
4. Anchor. Equal risk contribution or hierarchical risk parity among the assets that pass.
5. Fragility (optional). If the absorption ratio jumps (Kritzman, Li, Page and Rigobon 2011),
   spend only 75% of the budget that month.
6. Final weights. If the anchor scaled to the budget fits in 100% of capital, hold it plus T-bills.
   If not, stay fully invested and shift from the anchor toward its stock sleeve until the budget is
   used (protocol amendment 1). No leverage, no shorting.

The budget for level L is the long-run volatility of L% US stocks and (100 - L)% 10-year Treasuries,
the same as v3, so level 60 takes the risk of a 60/40 but spreads it over five assets.
"""
from __future__ import annotations

from dataclasses import dataclass, replace

import numpy as np
import pandas as pd
from scipy.cluster.hierarchy import leaves_list, linkage
from scipy.spatial.distance import squareform

from asset_model import FEE, TRADE_COST, target_vol

ASSETS = ['EQ', 'INTL', 'T10', 'T20', 'GOLD']
STOCKS, TREASURIES = ('EQ', 'INTL'), ('T10', 'T20')
LEVELS = list(range(0, 101, 10))
CORR_HALFLIFE = 24
GOLD_AVG_SCALE = 1.5 ** .5     # monthly-average prices understate volatility by about sqrt(2/3)
STRESS_INFLATION, STRESS_FLOOR = 0.04, 0.3
FRAGILITY_WINDOW, FRAGILITY_HISTORY, FRAGILITY_Z, FRAGILITY_CUT = 12, 60, 1.0, 0.75
VOL_FLOOR = 0.01


@dataclass(frozen=True)
class Params:
    risk: str = 'slow'          # 'fast': daily realized vol for EQ/T10/T20, 3-month EWMA for INTL/GOLD; 'slow': 6-month EWMA for all
    anchor: str = 'erc'         # 'erc' or 'hrp'
    stress: bool = False        # inflation-regime correlation floor
    fragility: bool = False     # absorption-ratio budget cut
    trend: bool = True          # protocol: always on; off only for the static risk-parity benchmark
    lag: int = 0                # robustness only: act on signals this many months late

    def label(self) -> str:
        on = [n for n, f in (('stress', self.stress), ('fragility', self.fragility)) if f]
        return f'risk={self.risk} anchor={self.anchor}' + (' +' + '+'.join(on) if on else '') + ('' if self.trend else ' no-trend')

    def complexity(self) -> tuple:
        return (int(self.stress) + int(self.fragility), self.anchor == 'hrp', self.risk == 'fast')


GRID = [Params(risk=r, anchor=a, stress=s, fragility=f)
        for r in ('slow', 'fast') for a in ('erc', 'hrp') for s in (False, True) for f in (False, True)]


# ---------------------------------------------------------------------------------------------
# Inputs known at each month end
# ---------------------------------------------------------------------------------------------

def ewma(x: np.ndarray, halflife: float, init: int) -> np.ndarray:
    """EWMA of rows of x; row t uses x[0..t]. The first `init` rows seed it with their plain mean."""
    lam = 0.5 ** (1 / halflife)
    out = np.full_like(x, np.nan, dtype=float)
    m = np.nanmean(x[:init], axis=0)
    for t in range(len(x)):
        m = lam * m + (1 - lam) * x[t] if t >= init else np.nanmean(x[:t + 1], axis=0)
        out[t] = m
    return out


def risk_inputs(h: pd.DataFrame, risk: str) -> np.ndarray:
    """Annualized covariance forecast for next month, one 5x5 matrix per month end."""
    x = (h[ASSETS].to_numpy() - h[['CASH']].to_numpy())
    gold = ASSETS.index('GOLD')
    x[h['GOLD_AVG'].to_numpy().astype(bool), gold] *= GOLD_AVG_SCALE
    T, n = x.shape
    slow = np.sqrt(ewma(x ** 2, 6.0, 12) * 12)
    if risk == 'slow':
        vol = slow
    else:
        vol = np.sqrt(ewma(x ** 2, 3.0, 12) * 12)
        for i, a in enumerate(ASSETS):
            if f'VOL1m_{a}' in h:
                daily = h[f'VOL1m_{a}'].to_numpy()
                vol[:, i] = np.where(np.isnan(daily), vol[:, i], daily)
    vol = np.maximum(vol, VOL_FLOOR)
    # whiten each month's return by the volatility forecast made the month before
    prev = np.vstack([vol[:1], vol[:-1]]) / 12 ** .5
    z = x / prev
    zz = np.einsum('ti,tj->tij', z, z).reshape(T, n * n)
    c = ewma(zz, CORR_HALFLIFE, 24).reshape(T, n, n)
    d = np.sqrt(np.einsum('tii->ti', c))
    corr = c / d[:, :, None] / d[:, None, :]
    cov = corr * vol[:, :, None] * vol[:, None, :]
    cov[:23] = np.nan                         # warm-up: fewer than 24 months behind the correlation estimate
    return cov


def stress_corr(cov: np.ndarray, floor: float = STRESS_FLOOR) -> np.ndarray:
    """Floor stock-Treasury correlations, then repair to the nearest positive semidefinite matrix."""
    v = np.sqrt(np.diag(cov))
    c = cov / np.outer(v, v)
    for a in STOCKS:
        for b in TREASURIES:
            i, j = ASSETS.index(a), ASSETS.index(b)
            c[i, j] = c[j, i] = max(c[i, j], floor)
    w, q = np.linalg.eigh(c)
    c = q @ np.diag(np.maximum(w, 1e-6)) @ q.T
    d = np.sqrt(np.diag(c))
    c = c / np.outer(d, d)
    return c * np.outer(v, v)


def trend_on(h: pd.DataFrame) -> np.ndarray:
    """1 where the asset's return over months t-12..t-1 beat cash's (known at the end of month t)."""
    idx = (1 + h[ASSETS]).cumprod()
    cash = (1 + h['CASH']).cumprod()
    sig = idx.shift(1).div(idx.shift(13)).sub(cash.shift(1) / cash.shift(13), axis=0)
    return (sig > 0).astype(float).where(sig.notna(), 1.0).to_numpy()


def absorption_cut(h: pd.DataFrame) -> np.ndarray:
    """0.75 in months when the absorption ratio's standardized shift is above 1, else 1."""
    r = h[ASSETS].to_numpy()
    T = len(r)
    ar = np.full(T, np.nan)
    for t in range(FRAGILITY_WINDOW - 1, T):
        c = np.corrcoef(r[t - FRAGILITY_WINDOW + 1:t + 1].T)
        ev = np.linalg.eigvalsh(c)
        ar[t] = ev[-1] / ev.sum()
    cut = np.ones(T)
    for t in range(T):
        past = ar[max(0, t - FRAGILITY_HISTORY):t]
        past = past[~np.isnan(past)]
        if len(past) < FRAGILITY_HISTORY or np.isnan(ar[t]):
            continue
        sd = past.std()
        if sd > 0 and (ar[t] - past.mean()) / sd > FRAGILITY_Z:
            cut[t] = FRAGILITY_CUT
    return cut


# ---------------------------------------------------------------------------------------------
# Portfolio construction
# ---------------------------------------------------------------------------------------------

def erc(cov: np.ndarray, iters: int = 100) -> np.ndarray:
    """Equal risk contribution weights (sum 1). Newton's method on Spinu's (2013) convex problem
    min 0.5 y'Cy - sum(log y) / n, whose solution has equal risk contributions; w = y / sum(y)."""
    n = len(cov)
    if n == 1:
        return np.ones(1)
    cov = cov / np.mean(np.diag(cov))           # scale-free; the solution's direction does not change
    b = np.full(n, 1 / n)
    y = 1 / np.sqrt(np.diag(cov))
    y *= np.sqrt(1 / (y @ cov @ y))
    f = lambda y: 0.5 * y @ cov @ y - b @ np.log(y)
    for _ in range(iters):
        g = cov @ y - b / y
        if np.abs(g).max() < 1e-12:
            break
        step = np.linalg.solve(cov + np.diag(b / y ** 2), g)
        t = 1.0
        while (y - t * step <= 0).any() or f(y - t * step) > f(y) - 1e-4 * t * g @ step:
            t /= 2
            if t < 1e-12:
                break
        y = y - t * step
    return y / y.sum()


def hrp(cov: np.ndarray) -> np.ndarray:
    """Hierarchical risk parity (Lopez de Prado 2016): single linkage, quasi-diagonal order, bisection."""
    n = len(cov)
    if n == 1:
        return np.ones(1)
    v = np.sqrt(np.diag(cov))
    corr = np.clip(cov / np.outer(v, v), -1, 1)
    dist = np.sqrt(np.clip((1 - corr) / 2, 0, None))
    np.fill_diagonal(dist, 0)
    order = list(leaves_list(linkage(squareform(dist, checks=False), 'single')))
    w = np.ones(n)
    clusters = [order]
    while clusters:
        clusters = [c[j:k] for c in clusters for j, k in ((0, len(c) // 2), (len(c) // 2, len(c))) if len(c) > 1]
        for i in range(0, len(clusters), 2):
            left, right = clusters[i], clusters[i + 1]
            vl, vr = (_cluster_var(cov, c) for c in (left, right))
            alpha = 1 - vl / (vl + vr)
            w[left] *= alpha
            w[right] *= 1 - alpha
    return w / w.sum()


def _cluster_var(cov: np.ndarray, idx: list[int]) -> float:
    sub = cov[np.ix_(idx, idx)]
    ivp = 1 / np.diag(sub)
    ivp /= ivp.sum()
    return float(ivp @ sub @ ivp)


def final_weights(cov: np.ndarray, anchor: np.ndarray, budget: float) -> np.ndarray:
    """Spend the budget without borrowing (protocol amendment 1).

    If the anchor scaled to the budget fits in 100% of capital, hold it and keep the rest in T-bills.
    Otherwise stay fully invested and move money from the anchor toward the growth sleeve (the anchor's
    stock holdings, or the most volatile asset held if no stock passes the trend rule) until forecast
    volatility reaches the budget, or the growth sleeve is all that is left.
    """
    vol = lambda w: float(np.sqrt(max(w @ cov @ w, 0.0)))
    vol_a = vol(anchor)
    if vol_a <= 0:
        return np.zeros_like(anchor)
    if budget <= vol_a:
        return anchor * budget / vol_a
    growth = np.zeros_like(anchor)
    for a in STOCKS:
        growth[ASSETS.index(a)] = anchor[ASSETS.index(a)]
    if growth.sum() <= 0:
        held = np.flatnonzero(anchor > 0)
        growth[held[np.argmax(np.diag(cov)[held])]] = 1.0
    growth /= growth.sum()
    if vol(growth) <= budget:
        return growth
    lo, hi = 0.0, 1.0                       # vol((1-th) a + th g) is convex in th; find where it meets the budget
    for _ in range(60):
        mid = (lo + hi) / 2
        if vol((1 - mid) * anchor + mid * growth) < budget:
            lo = mid
        else:
            hi = mid
    return (1 - lo) * anchor + lo * growth


# ---------------------------------------------------------------------------------------------
# Walk forward
# ---------------------------------------------------------------------------------------------

class Prepared:
    """Everything that does not depend on the risk level, computed once per variant."""

    def __init__(self, h: pd.DataFrame, p: Params):
        self.h, self.p = h, p
        cov = risk_inputs(h, p.risk)
        if p.stress:
            infl = h['INFLATION'].shift(1).to_numpy()      # CPI is published about a month later
            cov = np.array([stress_corr(c) if (not np.isnan(i) and i >= STRESS_INFLATION and not np.isnan(c).any()) else c
                            for c, i in zip(cov, infl)])
        self.cov = cov
        self.on = trend_on(h) if p.trend else np.ones((len(h), len(ASSETS)))
        self.cut = absorption_cut(h) if p.fragility else np.ones(len(h))
        self.anchor = np.zeros((len(h), len(ASSETS)))
        for t in range(len(h)):
            act = self.on[t] > 0
            if not act.any() or np.isnan(cov[t]).any():
                continue
            sub = cov[t][np.ix_(act, act)]
            self.anchor[t, act] = hrp(sub) if p.anchor == 'hrp' else erc(sub)


def run(h: pd.DataFrame, level: float, p: Params, start: str | None = '1977-01-31',
        trade_cost: float = TRADE_COST, prep: Prepared | None = None,
        budget_history: pd.DataFrame | None = None) -> pd.DataFrame:
    """Row t holds the weights chosen at the end of month t-1 and month t's net return."""
    prep = prep or Prepared(h, p)
    tv = target_vol(budget_history if budget_history is not None else h, level).reindex(h.index)
    x = h[ASSETS].to_numpy()
    cash = h['CASH'].to_numpy()
    dates = h.index
    first = max(1, dates.searchsorted(pd.Timestamp(start))) if start else 1
    rows, w_prev = [], np.zeros(len(ASSETS))
    for t in range(first, len(h)):
        s = max(t - 1 - p.lag, 0)
        budget = tv.iloc[s] * prep.cut[s]
        if np.isnan(tv.iloc[s]):
            continue   # no risk budget yet (needs 36 months of the budget history): not reported as performance
        if np.isnan(prep.cov[s]).any():
            w = np.zeros(len(ASSETS))
        else:
            w = final_weights(prep.cov[s], prep.anchor[s], budget)
        traded = np.abs(w - w_prev).sum()
        gross = w @ x[t] + (1 - w.sum()) * cash[t]
        net = gross - FEE / 12 - traded * trade_cost
        rows.append((dates[t], net, traded, *w))
        drift = np.r_[w * (1 + x[t]), (1 - w.sum()) * (1 + cash[t])] / (1 + gross)
        w_prev = drift[:len(ASSETS)]
    out = pd.DataFrame(rows, columns=['date', 'ret', 'turnover', *ASSETS]).set_index('date')
    out['CASH'] = 1 - out[ASSETS].sum(axis=1)
    return out


def fixed_mix_returns(h: pd.DataFrame, weights: dict[str, float]) -> pd.Series:
    """Monthly-rebalanced fixed mix, charged the same fund and trading costs."""
    cols = list(weights)
    w = np.array([weights[c] for c in cols])
    x = h[cols].to_numpy()
    gross = x @ w
    drift = w * (1 + x) / (1 + gross)[:, None]
    turnover = np.r_[0, np.abs(w - drift[:-1]).sum(axis=1)]
    return pd.Series(gross - FEE / 12 - turnover * TRADE_COST, h.index)


def weights_now(h: pd.DataFrame, level: float, p: Params, budget_history: pd.DataFrame | None = None) -> dict:
    """Weights for next month, from data up to the last month end."""
    prep = Prepared(h, p)
    tv = target_vol(budget_history if budget_history is not None else h, level).reindex(h.index)
    t = len(h) - 1
    budget = tv.iloc[t] * prep.cut[t]
    w = final_weights(prep.cov[t], prep.anchor[t], budget)
    vol = float(np.sqrt(w @ prep.cov[t] @ w))
    return {**{a: float(x) for a, x in zip(ASSETS, w)}, 'CASH': float(1 - w.sum()), 'budget': float(budget),
            'forecast_vol': vol, 'trend_on': {a: bool(o) for a, o in zip(ASSETS, prep.on[t])},
            'fragility_cut': bool(prep.cut[t] < 1)}


def with_lag(p: Params, lag: int) -> Params:
    return replace(p, lag=lag)
