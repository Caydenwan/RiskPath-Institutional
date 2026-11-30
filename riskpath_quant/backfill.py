"""Extend each ETF's real monthly returns back to Jul 1990 with a factor model.

Most of the 28 ETFs started after 2000, but the model needs the 1990s, 2000-02 and 2008 to
see full cycles. For each ETF:

  1. Fit excess return (ETF minus T-bills) on a few public factors that describe what the
     fund holds, using only months where the ETF really traded (ordinary least squares).
  2. Before the ETF existed, its return is  T-bill + factor betas x factor returns + residual.
     The intercept (alpha) is set to zero, so a short lucky track record is not projected
     back in time. The residual is a real residual from the ETF's own history, so the
     backfilled months are as noisy as the real ones, not unrealistically smooth.
  3. Residuals for all ETFs are drawn from the same donor month when that month exists for
     each ETF, which keeps the co-movement between funds that the factors do not explain.

Real returns are never changed. Every backfilled month is flagged. The R-squared of each fit
is published so readers can see where the backfill is reliable (stocks, Treasuries) and
where it is only a rough sketch (managed futures, tail hedges).

Inputs   private_data/etf_monthly_returns.csv  (from etf_data.py, never committed)
         data/factors.csv                      (public)
Outputs  private_data/etf_backfilled_returns.csv  (never committed)
         long_history_outputs/etf_backfill.csv    (public: betas, R-squared, start dates)
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

from institutional import ASSETS

ROOT = Path(__file__).resolve().parents[1]
PRIVATE = ROOT / 'riskpath_quant' / 'private_data'
DATA = ROOT / 'riskpath_quant' / 'data'
PUBLIC_OUT = ROOT / 'riskpath_quant' / 'long_history_outputs'
START = '1990-07-31'
SEED = 1990

# Factors chosen from what each fund holds, kept to a few per fund so short histories fit.
FACTOR_MAP = {
    'BIL': ['SHORT'],
    'VTI': ['MKT', 'SMB', 'HML'],
    'IWM': ['MKT', 'SMB', 'HML', 'MOM'],
    'QQQ': ['MKT', 'SMB', 'HML', 'MOM'],
    'VTV': ['MKT', 'SMB', 'HML'],
    'VEA': ['DEV', 'USD'],
    'VWO': ['EM', 'USD'],
    'SHY': ['SHORT'],
    'IEF': ['TERM', 'LONG'],
    'TLT': ['LONG', 'TERM'],
    'TIP': ['TERM', 'INFL'],
    'BNDX': ['TERM', 'LONG'],
    'LQD': ['TERM', 'LONG', 'CREDIT'],
    'HYG': ['MKT', 'SMB', 'CREDIT', 'TERM'],
    'EMB': ['EM', 'CREDIT', 'TERM', 'USD'],
    'BKLN': ['MKT', 'CREDIT', 'SHORT'],
    'GLD': ['USD', 'INFL', 'MKT'],
    'DBC': ['INFL', 'USD', 'MKT', 'EM'],
    'VNQ': ['REIT', 'MKT'],
    'IGF': ['MKT', 'DEV', 'REIT', 'LONG'],
    'DBMF': ['MOM', 'TERM', 'USD', 'MKT'],
    'KMLM': ['MOM', 'TERM', 'USD', 'MKT'],
    'BTAL': ['MKT', 'SMB', 'HML', 'MOM'],
    'QAI': ['MKT', 'DEV', 'TERM', 'CREDIT', 'USD'],
    'UUP': ['USD'],
    'TAIL': ['MKT', 'LONG'],
    'PSP': ['MKT', 'SMB', 'HML', 'DEV'],
    'BIZD': ['MKT', 'SMB', 'CREDIT'],
}
assert list(FACTOR_MAP) == ASSETS


def fit(y: pd.Series, x: pd.DataFrame) -> dict:
    """OLS with intercept. Returns betas, alpha, R-squared and residuals."""
    X = np.c_[np.ones(len(x)), x.to_numpy()]
    coef, *_ = np.linalg.lstsq(X, y.to_numpy(), rcond=None)
    fitted = X @ coef
    resid = y.to_numpy() - fitted
    ss_tot = float(((y - y.mean()) ** 2).sum())
    r2 = 1 - float(resid @ resid) / ss_tot if ss_tot > 0 else 0.0
    return {'alpha': float(coef[0]), 'betas': dict(zip(x.columns, map(float, coef[1:]))), 'r2': r2,
            'resid': pd.Series(resid, index=y.index)}


def backfill(etf: pd.DataFrame, factors: pd.DataFrame, seed: int = SEED) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """Returns (full returns, backfilled flags, fit table)."""
    last = etf.dropna(how='all').index[-1]
    idx = pd.date_range(START, last, freq='ME')
    etf = etf.reindex(idx)
    f = factors.reindex(idx)
    fits, rows = {}, []
    for t in ASSETS:
        real = etf[t].dropna()
        both = real.index.intersection(f.dropna().index)
        if len(both) < 36:
            raise ValueError(f'{t}: only {len(both)} months overlap with factors')
        cols = FACTOR_MAP[t]
        fits[t] = fit(etf.loc[both, t] - f.loc[both, 'RF'], f.loc[both, cols])
        rows.append({'ticker': t, 'real_start': real.index[0].strftime('%Y-%m'), 'real_months': int(len(real)),
                     'fit_months': int(len(both)), 'factors': ' '.join(cols), 'r2': round(fits[t]['r2'], 3),
                     'alpha_annual': round(fits[t]['alpha'] * 12, 4),
                     'resid_vol_annual': round(float(fits[t]['resid'].std() * np.sqrt(12)), 4),
                     **{f'beta_{c}': round(b, 3) for c, b in fits[t]['betas'].items()}})

    # One donor month per backfilled month, shared by every ETF that has a residual then.
    rng = np.random.default_rng(seed)
    resid = pd.DataFrame({t: fits[t]['resid'] for t in ASSETS})
    donors = resid.index[resid.notna().sum(axis=1) >= len(ASSETS) // 2]
    out, flag = etf.copy(), pd.DataFrame(False, index=idx, columns=ASSETS)
    for date in idx:
        missing = [t for t in ASSETS if pd.isna(etf.at[date, t])]
        if not missing:
            continue
        if f.loc[date].isna().any():
            raise ValueError(f'Factors missing for {date:%Y-%m}, needed to backfill {missing}')
        donor = donors[rng.integers(len(donors))]
        for t in missing:
            e = resid.at[donor, t]
            if pd.isna(e):
                own = fits[t]['resid']
                e = own.iloc[rng.integers(len(own))]
            b = fits[t]['betas']
            out.at[date, t] = f.at[date, 'RF'] + sum(b[c] * f.at[date, c] for c in b) + e
            flag.at[date, t] = True
    if out.isna().any().any():
        raise ValueError('Gaps remain after backfill')
    return out, flag, pd.DataFrame(rows).set_index('ticker')


def main() -> None:
    etf = pd.read_csv(PRIVATE / 'etf_monthly_returns.csv', index_col=0, parse_dates=True)
    factors = pd.read_csv(DATA / 'factors.csv', index_col=0, parse_dates=True)
    full, flag, table = backfill(etf[ASSETS], factors)
    full.to_csv(PRIVATE / 'etf_backfilled_returns.csv', float_format='%.6f', index_label='date', date_format='%Y-%m-%d')
    flag.to_csv(PRIVATE / 'etf_backfill_flags.csv', index_label='date', date_format='%Y-%m-%d')
    table.to_csv(PUBLIC_OUT / 'etf_backfill.csv')
    print(table[['real_start', 'fit_months', 'factors', 'r2', 'resid_vol_annual']].to_string())
    print(f'{len(full)} months {full.index[0]:%Y-%m} to {full.index[-1]:%Y-%m}; '
          f'{flag.to_numpy().mean():.0%} of ETF-months are backfilled')


if __name__ == '__main__':
    main()
