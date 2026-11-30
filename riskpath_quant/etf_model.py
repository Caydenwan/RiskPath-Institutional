"""The 28-ETF allocation model used by the website.

Three layers, each easy to explain:

1. Expected returns: Black-Litterman. The prior is a balanced market reference mix
   (market_reference); the views are each ETF's own trailing excess return, trusted in
   proportion to how much history backs them.
2. A guard rail per risk level: each level has a reference split across the seven sleeves,
   blended from a defensive mix (level 0) to a growth mix (level 100). The optimizer may move
   each sleeve up to BAND (10 points) away from it. So a cautious investor always owns mostly
   bonds and cash, and an aggressive one mostly stocks, whatever the recent past looked like.
3. Position limits: broad core funds up to 30%, narrow satellite funds (one sector, one
   strategy, one commodity, the dollar) up to 10%, cash unlimited.

Inside those limits the mix maximizes expected return minus a risk penalty (mean-variance).
The penalty is set per level so that, with no views, the best mix has the same volatility
as that level's reference mix.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from scipy.optimize import minimize

from estimation import black_litterman, moments, window_plan
from institutional import ASSETS, GROUPS, G

SLEEVE_NAMES = list(GROUPS)
DEFENSIVE = {'cash': .20, 'equity': .10, 'rates': .55, 'credit': .10, 'real': .03, 'diversifiers': .02}
GROWTH = {'equity': .85, 'real': .07, 'listed_private': .05, 'diversifiers': .03}
BAND = 0.10
DELTA = 2.5                       # Black-Litterman market risk aversion
CORE = {'VTI', 'VEA', 'SHY', 'IEF', 'TIP', 'BNDX', 'LQD'}
CORE_CAP, SATELLITE_CAP = 0.30, 0.10
# Inside each sleeve, the reference leans on the broad core funds (roughly by market size),
# with smaller stakes in the narrow ones.
WITHIN = {
    'BIL': 1.,
    'VTI': .40, 'VEA': .25, 'VWO': .10, 'IWM': .08, 'QQQ': .09, 'VTV': .08,
    'SHY': .20, 'IEF': .35, 'TLT': .15, 'TIP': .15, 'BNDX': .15,
    'LQD': .45, 'HYG': .25, 'EMB': .15, 'BKLN': .15,
    'GLD': .30, 'DBC': .15, 'VNQ': .35, 'IGF': .20,
    'DBMF': .30, 'KMLM': .20, 'BTAL': .10, 'QAI': .25, 'UUP': .05, 'TAIL': .10,
    'PSP': .50, 'BIZD': .50,
}
WITHIN_W = np.array([WITHIN[a] for a in ASSETS])
assert np.allclose(G @ WITHIN_W, 1)
# Equilibrium (market) reference: the balanced pension split across sleeves.
MARKET_SLEEVES = np.array([.05, .35, .25, .12, .12, .06, .05])
CAPS = np.array([1. if a == 'BIL' else CORE_CAP if a in CORE else SATELLITE_CAP for a in ASSETS])


def sleeve_reference(level: float) -> np.ndarray:
    a = float(level) / 100
    return np.array([(1 - a) * DEFENSIVE.get(g, 0) + a * GROWTH.get(g, 0) for g in SLEEVE_NAMES])


def sleeve_bounds(level: float) -> tuple[np.ndarray, np.ndarray]:
    ref = sleeve_reference(level)
    return np.clip(ref - BAND, 0, 1), np.clip(ref + BAND, 0, 1)


def expected_returns(r: pd.DataFrame, view_weight: float = 1.0):
    """Black-Litterman returns and the shrunk covariance. view_weight < 1 trusts history less."""
    x = r.to_numpy()
    s = moments(x, 'auto')[1]
    n = window_plan(len(x), 'auto')[0][-1]
    mu = black_litterman(x[-n:], s, market_reference(), cash=ASSETS.index('BIL'), view_weight=view_weight)
    return mu, s


def level_reference(level: float) -> np.ndarray:
    """The level's sleeve split, spread evenly across the funds in each sleeve."""
    return (G.T @ sleeve_reference(level)) * WITHIN_W


def market_reference() -> np.ndarray:
    return (G.T @ MARKET_SLEEVES) * WITHIN_W


def risk_aversion(level: float, s: np.ndarray) -> float:
    """Set so that, with no views, the optimal mix carries the risk of the level's reference.

    With prior returns pi = delta * S * w_p, the unconstrained optimum is (delta / lambda) * w_p,
    whose volatility is (delta / lambda) * vol(w_p). Matching vol(w_level) gives
    lambda = delta * vol(w_p) / vol(w_level).
    """
    wp, wl = market_reference(), level_reference(level)
    return float(DELTA * np.sqrt(wp @ s @ wp) / max(np.sqrt(wl @ s @ wl), 1e-4))


def allocate(r: pd.DataFrame, level: float, view_weight: float = 1.0, mu=None, s=None) -> np.ndarray:
    if list(r.columns) != ASSETS:
        raise ValueError('Need the 28 ETFs in order')
    if mu is None:
        mu, s = expected_returns(r, view_weight)
    lo, hi = sleeve_bounds(level)
    w0 = level_reference(level)
    lam = risk_aversion(level, s)
    sol = minimize(lambda w: 100 * (.5 * lam * w @ s @ w - mu @ w), w0,
                   jac=lambda w: 100 * (lam * s @ w - mu), method='SLSQP',
                   bounds=list(zip(np.zeros(len(ASSETS)), CAPS)),
                   constraints=[{'type': 'eq', 'fun': lambda w: w.sum() - 1, 'jac': lambda w: np.ones(len(w))},
                                {'type': 'ineq', 'fun': lambda w: hi - G @ w, 'jac': lambda w: -G},
                                {'type': 'ineq', 'fun': lambda w: G @ w - lo, 'jac': lambda w: G}],
                   options={'ftol': 1e-11, 'maxiter': 1000})
    w = sol.x
    tol = 1e-6
    if not sol.success or abs(w.sum() - 1) > tol or np.any(w < -tol) or np.any(w > CAPS + tol) \
            or np.any(G @ w > hi + tol) or np.any(G @ w < lo - tol):
        raise RuntimeError(f'Allocation failed at level {level}: {sol.message}')
    w = np.maximum(w, 0)
    return w / w.sum()
