"""Institutional lab: real institutional allocations against our own rule, same building blocks.

See docs/institutional_protocol.md. Inputs: data/inst_prices.csv (inst_fetch.py) and data/v4_history.csv.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd
from scipy.optimize import minimize

from v4_model import erc

DATA_DIR = __import__('pathlib').Path(__file__).resolve().parent / 'data'
LAB_START = '2000-07-31'
DESIGN_END = '2012-12-31'
HOLDOUT_START = '2013-01-31'
TRADE_COST = 0.0010
MIN_MONTHS = 24
CORR_HALFLIFE = 24
VOL_FLOOR = 0.01
TARGETS = [v / 100 for v in range(3, 15)]
SCORE_TARGETS = [v / 100 for v in range(5, 13)]

SLEEVES = {   # sleeve: (fund, label)
    'US_L': ('VFINX', 'US large cap'),
    'US_M': ('VIMSX', 'US mid cap'),
    'US_S': ('NAESX', 'US small cap'),
    'DEV': ('VTMGX', 'Developed ex-US stocks'),
    'EM': ('VEIEX', 'Emerging-market stocks'),
    'AGG': ('VBMFX', 'US bonds'),
    'INTLB': ('PFORX', 'Non-US bonds (hedged)'),
    'TIPS': ('VIPSX', 'TIPS'),
    'REIT': ('VGSIX', 'REITs'),
    'LTT': ('VUSTX', 'Long Treasuries'),
    'ITT': ('VFITX', 'Intermediate Treasuries'),
    'CMDTY': ('PCRIX', 'Commodities'),
    'GOLD': ('GLD', 'Gold'),
}
ASSETS = list(SLEEVES)
STOCKS = ['US_L', 'US_M', 'US_S', 'DEV', 'EM']
US_TOTAL = 'VTSMX'

YALE = {'US_TOTAL': .30, 'DEV': .15, 'EM': .05, 'REIT': .20, 'TIPS': .15, 'ITT': .15}
ALL_WEATHER = {'US_TOTAL': .30, 'LTT': .40, 'ITT': .15, 'GOLD': .075, 'CMDTY': .075}
US_6040 = {'US_TOTAL': .60, 'AGG': .40}
BLACKROCK = {'AOK': 30, 'AOM': 40, 'AOR': 60, 'AOA': 80}
VANGUARD = {'VASIX': 20, 'VSCGX': 40, 'VSMGX': 60, 'VASGX': 80}
BLACKROCK_SLEEVES = ['US_L', 'US_M', 'US_S', 'DEV', 'EM', 'AGG', 'INTLB']
BLACKROCK_REAL_START = '2008-12-31'


# ---------------------------------------------------------------------------------------------
# Data
# ---------------------------------------------------------------------------------------------

def load() -> tuple[pd.DataFrame, pd.DataFrame]:
    """(sleeve returns incl. US_TOTAL and CASH, real fund returns), monthly, from 1990."""
    px = pd.read_csv(DATA_DIR / 'inst_prices.csv', index_col=0, parse_dates=True)
    r = px.pct_change(fill_method=None)
    v4 = pd.read_csv(DATA_DIR / 'v4_history.csv', index_col=0, parse_dates=True)
    idx = r.index[r.index >= '1990-01-31']
    h = pd.DataFrame(index=idx)
    for s, (fund, _) in SLEEVES.items():
        h[s] = r[fund].reindex(idx)
    dev_ff = v4['INTL'].reindex(idx)
    h['DEV'] = h['DEV'].where(h['DEV'].notna() | (idx >= '1999-09-30'), dev_ff)
    h['GOLD'] = v4['GOLD'].reindex(idx)     # World Bank average before 2004-12, GLD after (v4_data.py)
    h['GOLD_AVG'] = v4['GOLD_AVG'].reindex(idx).fillna(False).astype(bool)
    h['US_TOTAL'] = r[US_TOTAL].reindex(idx)
    h['CASH'] = v4['CASH'].reindex(idx)
    last = min(h['CASH'].last_valid_index(), r['VFINX'].last_valid_index())
    h = h.loc[:last]
    funds = r[list(BLACKROCK) + list(VANGUARD)].reindex(h.index)
    return h, funds


# ---------------------------------------------------------------------------------------------
# Institutions
# ---------------------------------------------------------------------------------------------

def fixed_mix(h: pd.DataFrame, weights: dict[str, float], fill: dict[str, str] | None = None) -> pd.Series:
    """Monthly-rebalanced fixed mix; a sleeve without data yet hands its weight to fill[sleeve]."""
    fill = fill or {}
    out, w_prev = [], None
    for t, row in h.iterrows():
        w = {}
        for k, v in weights.items():
            k2 = k if not np.isnan(row[k]) else fill.get(k)
            if k2 is None or np.isnan(row[k2]):
                w = None
                break
            w[k2] = w.get(k2, 0) + v
        if w is None:
            out.append(np.nan)
            w_prev = None
            continue
        keys = list(w)
        wv = np.array([w[k] for k in keys])
        x = row[keys].to_numpy(float)
        gross = float(wv @ x)
        traded = 0.0 if w_prev is None else sum(abs(w.get(k, 0) - w_prev.get(k, 0)) for k in set(w) | set(w_prev))
        out.append(gross - traded * TRADE_COST)
        w_prev = dict(zip(keys, wv * (1 + x) / (1 + gross)))
    return pd.Series(out, h.index)


def style_weights(fund: pd.Series, h: pd.DataFrame, sleeves=BLACKROCK_SLEEVES) -> dict:
    """Returns-based style analysis (Sharpe 1992): min tracking error, w >= 0, sum w = 1."""
    d = pd.concat([fund.rename('f'), h[sleeves]], axis=1).dropna()
    X, y = d[sleeves].to_numpy(), d['f'].to_numpy()
    n = len(sleeves)
    res = minimize(lambda w: ((y - X @ w) ** 2).sum(), np.full(n, 1 / n), method='SLSQP',
                   bounds=[(0, 1)] * n, constraints=[{'type': 'eq', 'fun': lambda w: w.sum() - 1}],
                   options={'ftol': 1e-14, 'maxiter': 500})
    w = res.x
    te = (y - X @ w).std(ddof=1) * 12 ** .5
    r2 = 1 - ((y - X @ w) ** 2).sum() / ((y - y.mean()) ** 2).sum()
    return {'weights': {s: float(round(x, 4)) for s, x in zip(sleeves, w)}, 'tracking_error': float(te),
            'r2': float(r2), 'months': int(len(d)), 'from': str(d.index[0].date())}


def institutions(h: pd.DataFrame, funds: pd.DataFrame) -> tuple[dict, dict]:
    """{id: monthly returns} for every institutional point, and notes (style weights, splices)."""
    pts, notes = {}, {'blackrock_style': {}}
    for t, eq in BLACKROCK.items():
        sw = style_weights(funds[t], h)
        notes['blackrock_style'][t] = sw
        rep = fixed_mix(h, sw['weights'])
        real = funds[t]
        pts[f'blackrock_{eq}'] = rep.where(h.index <= BLACKROCK_REAL_START, real)
        notes['blackrock_style'][t]['replica_vs_real_corr'] = float(pd.concat([rep, real], axis=1).dropna().corr().iloc[0, 1])
    for t, eq in VANGUARD.items():
        pts[f'vanguard_{eq}'] = funds[t]
    pts['yale'] = fixed_mix(h, YALE, fill={'TIPS': 'ITT'})
    pts['all_weather'] = fixed_mix(h, ALL_WEATHER, fill={'CMDTY': 'GOLD'})
    pts['us_6040'] = fixed_mix(h, US_6040)
    return pts, notes


# ---------------------------------------------------------------------------------------------
# Our strategy
# ---------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class Params:
    halflife: int = 6          # volatility EWMA half-life, months
    trend: str = '12-1'        # '12-1' momentum above cash, or 'sma10' price above 10-month average
    anchor: str = 'parity'     # 'parity' (equal risk contribution) or 'yale'

    def label(self) -> str:
        return f"{'Risk parity' if self.anchor == 'parity' else 'Yale weights'}, trend {self.trend}, vol half-life {self.halflife}m"

    def simplicity(self) -> tuple:
        return (self.anchor != 'parity', self.trend != '12-1', self.halflife != 6)


GRID = [Params(hl, tr, an) for an in ('parity', 'yale') for tr in ('12-1', 'sma10') for hl in (6, 3)]
CHOSEN = None   # set after the design stage; see inst_research.py


def _ewma_weights(n: int, halflife: float) -> np.ndarray:
    lam = 0.5 ** (1 / halflife)
    w = lam ** np.arange(n - 1, -1, -1)
    return w / w.sum()


class Prepared:
    """Per-month eligibility, trend, covariance and anchor (all known at the month end)."""

    def __init__(self, h: pd.DataFrame, p: Params):
        self.h, self.p = h, p
        x = h[ASSETS].to_numpy(float) - h[['CASH']].to_numpy(float)
        x[h['GOLD_AVG'].to_numpy(bool), ASSETS.index('GOLD')] *= 1.5 ** .5
        T, n = x.shape
        avail = ~np.isnan(x)
        # volatility: EWMA of squared excess returns over each sleeve's own history
        lam = 0.5 ** (1 / p.halflife)
        vol = np.full((T, n), np.nan)
        for i in range(n):
            m = np.nan
            for t in range(T):
                if not avail[t, i]:
                    continue
                m = x[t, i] ** 2 if np.isnan(m) else lam * m + (1 - lam) * x[t, i] ** 2
                vol[t, i] = max(np.sqrt(m * 12), VOL_FLOOR)
        prev = np.vstack([np.full((1, n), np.nan), vol[:-1]]) / 12 ** .5
        z = x / prev
        # eligible once the sleeve has MIN_MONTHS volatility-scaled returns, so a new sleeve never
        # leaves the joint correlation window short (which used to blank the whole month's forecast)
        self.eligible = np.cumsum(~np.isnan(z), axis=0) >= MIN_MONTHS
        self.trend = self._trend(h)
        self.cov = [None] * T
        self.anchor = np.zeros((T, n))
        for t in range(T):
            e = np.flatnonzero(self.eligible[t])
            if len(e) < 2:
                continue
            rows = np.flatnonzero(~np.isnan(z[:t + 1][:, e]).any(axis=1))
            rows = rows[-120:]
            if len(rows) < MIN_MONTHS:
                continue
            zz = z[rows][:, e]
            w = _ewma_weights(len(rows), CORR_HALFLIFE)
            c = (zz * w[:, None]).T @ zz
            d = np.sqrt(np.diag(c))
            corr = c / np.outer(d, d)
            cov = np.zeros((n, n))
            cov[np.ix_(e, e)] = corr * np.outer(vol[t, e], vol[t, e])
            self.cov[t] = cov
            on = e[self.trend[t, e] > 0]
            if len(on) == 0:
                continue
            if p.anchor == 'parity':
                self.anchor[t, on] = erc(cov[np.ix_(on, on)])
            else:
                yw = np.array([_yale_weight(ASSETS[i]) for i in on])
                if yw.sum() > 0:
                    self.anchor[t, on] = yw / yw.sum()

    def _trend(self, h: pd.DataFrame) -> np.ndarray:
        r = h[ASSETS]
        idx = (1 + r.fillna(0)).cumprod().where(r.notna())
        if self.p.trend == '12-1':
            cash = (1 + h['CASH']).cumprod()
            sig = (idx.shift(1) / idx.shift(13)).sub(cash.shift(1) / cash.shift(13), axis=0)
        else:
            sig = idx / idx.rolling(10).mean() - 1
        return (sig > 0).astype(float).where(sig.notna(), 0.0).to_numpy()


def _yale_weight(sleeve: str) -> float:
    # Yale's 30% US stocks map to the US large sleeve here (the rule uses the 13 sleeves only)
    return {'US_L': .30, 'DEV': .15, 'EM': .05, 'REIT': .20, 'TIPS': .15, 'ITT': .15}.get(sleeve, 0.0)


def final_weights(cov: np.ndarray, anchor: np.ndarray, budget: float) -> np.ndarray:
    """Scale the anchor to the budget in T-bills; if it would need more than 100%, shift to stocks."""
    vol = lambda w: float(np.sqrt(max(w @ cov @ w, 0.0)))
    va = vol(anchor)
    if va <= 0:
        return np.zeros_like(anchor)
    if budget <= va:
        return anchor * budget / va
    growth = np.zeros_like(anchor)
    for s in STOCKS:
        growth[ASSETS.index(s)] = anchor[ASSETS.index(s)]
    if growth.sum() <= 0:
        held = np.flatnonzero(anchor > 0)
        growth[held[np.argmax(np.diag(cov)[held])]] = 1.0
    growth /= growth.sum()
    if vol(growth) <= budget:
        return growth
    lo, hi = 0.0, 1.0
    for _ in range(60):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if vol((1 - mid) * anchor + mid * growth) < budget else (lo, mid)
    return (1 - lo) * anchor + lo * growth


def run(h: pd.DataFrame, target: float, p: Params, prep: Prepared | None = None,
        start: str = LAB_START) -> pd.DataFrame:
    """Row t: weights set at the end of month t-1, and month t's return after trading costs."""
    prep = prep or Prepared(h, p)
    x = h[ASSETS].to_numpy(float)
    cash = h['CASH'].to_numpy(float)
    first = h.index.searchsorted(pd.Timestamp(start))
    rows, w_prev = [], np.zeros(len(ASSETS))
    for t in range(first, len(h)):
        cov = prep.cov[t - 1]
        w = np.zeros(len(ASSETS)) if cov is None else final_weights(cov, prep.anchor[t - 1], target)
        xt = np.nan_to_num(x[t])
        traded = np.abs(w - w_prev).sum()
        gross = w @ xt + (1 - w.sum()) * cash[t]
        rows.append((h.index[t], gross - traded * TRADE_COST, traded, *w))
        w_prev = np.r_[w * (1 + xt)] / (1 + gross)
    out = pd.DataFrame(rows, columns=['date', 'ret', 'turnover', *ASSETS]).set_index('date')
    out['CASH'] = 1 - out[ASSETS].sum(axis=1)
    return out


def weights_now(h: pd.DataFrame, target: float, p: Params, prep: Prepared | None = None) -> dict:
    prep = prep or Prepared(h, p)
    t = len(h) - 1
    w = final_weights(prep.cov[t], prep.anchor[t], target)
    return {**{a: float(v) for a, v in zip(ASSETS, w)}, 'CASH': float(1 - w.sum()),
            'trend_on': {a: bool(prep.trend[t, i]) for i, a in enumerate(ASSETS)},
            'forecast_vol': float(np.sqrt(w @ prep.cov[t] @ w))}
