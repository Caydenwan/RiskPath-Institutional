"""ETF prices (private) and long-history public factors.

ETF prices come from Yahoo Finance through yfinance. The provider's terms do not allow
redistributing them, so the monthly returns are written to riskpath_quant/private_data/
(git-ignored) and only derived results are published. This script runs in GitHub Actions.

Factors are public (Ken French Data Library, FRED) and start in Jul 1990 or earlier. They are
used to estimate each ETF's returns before the ETF existed (see backfill.py).

    python riskpath_quant/etf_data.py
"""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from long_history_data import (FRENCH, download, month_end_values, par_bond_returns, parse_french_monthly,
                               parse_fred, parse_fred_monthly, unzip_first_csv)

ROOT = Path(__file__).resolve().parents[1]
PRIVATE = ROOT / 'riskpath_quant' / 'private_data'
PUBLIC_OUT = ROOT / 'riskpath_quant' / 'long_history_outputs'
DATA = ROOT / 'riskpath_quant' / 'data'

FACTOR_SOURCES = {
    'us3': FRENCH + 'F-F_Research_Data_Factors_CSV.zip',
    'mom': FRENCH + 'F-F_Momentum_Factor_CSV.zip',
    'dev': FRENCH + 'Developed_ex_US_3_Factors_CSV.zip',
    'em': FRENCH + 'Emerging_5_Factors_CSV.zip',
    'ind49': FRENCH + '49_Industry_Portfolios_CSV.zip',
    'DGS2': 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS2',
    'DGS7': 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS7',
    'DGS10': 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10',
    'BAA': 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=BAA',
    'CPIAUCSL': 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCSL',
    'DTWEXM': 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DTWEXM',
    'DTWEXBGS': 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DTWEXBGS',
}
FACTOR_DESCRIPTIONS = {
    'MKT': 'US stock market minus T-bills (Ken French)',
    'SMB': 'Small minus big stocks (Ken French)',
    'HML': 'Value minus growth stocks (Ken French)',
    'MOM': 'Recent winners minus losers, momentum (Ken French)',
    'DEV': 'Developed markets outside the US minus T-bills (Ken French)',
    'EM': 'Emerging markets minus T-bills (Ken French)',
    'REIT': 'US real estate industry minus T-bills (Ken French 49 industries)',
    'SHORT': '2-year Treasury bond return minus T-bills (FRED DGS2)',
    'TERM': '7-year Treasury bond return minus T-bills (FRED DGS7)',
    'LONG': '10-year Treasury bond return minus T-bills (FRED DGS10)',
    'CREDIT': 'Baa corporate bond return minus 10-year Treasury return (FRED BAA, DGS10)',
    'INFL': 'Monthly change in consumer prices (FRED CPIAUCSL)',
    'USD': 'Monthly change in the trade-weighted US dollar (FRED DTWEXM, then DTWEXBGS)',
}


def fetch_etf_returns(tickers: list[str]) -> pd.DataFrame:
    """Monthly total returns from adjusted closes; only completed months; no filling."""
    import yfinance as yf
    px = yf.download(tickers, start='1993-01-01', interval='1mo', auto_adjust=True, progress=False,
                     group_by='column', threads=True)['Close']
    px.index = pd.to_datetime(px.index).to_period('M').to_timestamp('M')
    px = px.groupby(level=0).last()
    this_month = pd.Timestamp(datetime.now(timezone.utc).date()).to_period('M').to_timestamp('M')
    px = px[px.index < this_month]
    r = px.pct_change(fill_method=None)
    return r.reindex(columns=tickers)


def fetch_factors() -> pd.DataFrame:
    raw = {k: download(u) for k, u in FACTOR_SOURCES.items()}
    us = parse_french_monthly(unzip_first_csv(raw['us3']))
    mom = parse_french_monthly(unzip_first_csv(raw['mom']))
    dev = parse_french_monthly(unzip_first_csv(raw['dev']))
    em = parse_french_monthly(unzip_first_csv(raw['em']))
    ind = parse_french_monthly(unzip_first_csv(raw['ind49']))
    y = {k: month_end_values(parse_fred(raw[k].decode())) for k in ('DGS2', 'DGS7', 'DGS10')}
    baa = parse_fred_monthly(raw['BAA'].decode()) / 100           # monthly average yield, percent -> decimal
    cpi = parse_fred_monthly(raw['CPIAUCSL'].decode())
    usd_old = month_end_values(parse_fred(raw['DTWEXM'].decode()))       # daily series -> month end
    usd_new = month_end_values(parse_fred(raw['DTWEXBGS'].decode()))
    usd = pd.concat([usd_old.pct_change().loc[:'2006-01'], usd_new.pct_change().loc['2006-02':]])   # new index starts Jan 2006

    rf = us['RF']
    for name, series in {'us': us, 'mom': mom, 'dev': dev, 'em': em, 'ind': ind, 'baa': baa, 'cpi': cpi, 'usd': usd}.items():
        if not series.index.is_unique:
            raise ValueError(f'{name}: duplicate months')
    f = pd.DataFrame({
        'MKT': us['Mkt-RF'], 'SMB': us['SMB'], 'HML': us['HML'], 'MOM': mom.iloc[:, 0],
        'DEV': dev['Mkt-RF'], 'EM': em['Mkt-RF'], 'REIT': ind['RlEst'] - rf,
        'SHORT': par_bond_returns(y['DGS2'], 2.0) - rf,
        'TERM': par_bond_returns(y['DGS7'], 7.0) - rf,
        'LONG': par_bond_returns(y['DGS10'], 10.0) - rf,
        'CREDIT': par_bond_returns(baa, 20.0) - par_bond_returns(y['DGS10'], 10.0),
        'INFL': cpi.pct_change(),
        'USD': usd,
        'RF': rf,
    })
    return f.loc['1990-07-31':].dropna()


def main() -> None:
    from institutional import ASSETS
    PRIVATE.mkdir(exist_ok=True)
    PUBLIC_OUT.mkdir(exist_ok=True)
    DATA.mkdir(exist_ok=True)

    factors = fetch_factors()
    factors.to_csv(DATA / 'factors.csv', float_format='%.6f', index_label='date', date_format='%Y-%m-%d')

    etf = fetch_etf_returns(ASSETS)
    etf.to_csv(PRIVATE / 'etf_monthly_returns.csv', float_format='%.6f', index_label='date', date_format='%Y-%m-%d')
    coverage = pd.DataFrame({
        'first_month': [etf[t].first_valid_index() for t in ASSETS],
        'last_month': [etf[t].last_valid_index() for t in ASSETS],
        'months': [int(etf[t].notna().sum()) for t in ASSETS],
        'gaps': [int(etf[t].loc[etf[t].first_valid_index():].isna().sum()) if etf[t].notna().any() else None for t in ASSETS],
    }, index=pd.Index(ASSETS, name='ticker'))
    coverage.to_csv(PUBLIC_OUT / 'etf_coverage.csv', date_format='%Y-%m')
    print(coverage.to_string())
    print(f'factors: {len(factors)} months, {factors.index[0]:%Y-%m} to {factors.index[-1]:%Y-%m}')


if __name__ == '__main__':
    main()
