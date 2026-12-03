"""Monthly asset-class history from 1962, built only from public index-level sources.

Why this exists
---------------
The 28-ETF model needed a factor backfill for almost half of its data, because many of the
funds are young (some start in 2017-2021). Backfilled returns are a model's guess, not history.

This file replaces that with five asset classes whose real history goes back to the early 1960s.
Every value is computed from published data. Nothing is simulated or backfilled.

    CASH   one-month Treasury bill                      Ken French RF
    EQ     US stock market, total return                 Ken French Mkt-RF + RF
    T5     5-year constant-maturity Treasury, rolled     FRED DGS5 (daily, month-end value)
    T10    10-year constant-maturity Treasury, rolled    FRED DGS10
    T20    20-year constant-maturity Treasury, rolled    FRED DGS20; 1987-01 to 1993-09, when the
                                                         20-year series was not published, DGS30
    INTL   Developed markets ex US (reference only,      Ken French Developed ex US Mkt-RF + RF
           from 1990-07; not used before it exists)

Bond returns use the month-end yield of the daily series. FRED's monthly GS series are monthly
averages of daily yields; returns built from averages are smoothed and autocorrelated, which
would flatter any trend rule, so they are not used.

Each asset maps to a fund an investor can buy today (see ASSET_FUNDS in asset_model.py).

Run (needs internet; GitHub Actions runs it in .github/workflows/asset-history.yml):

    python riskpath_quant/asset_history.py
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

from long_history_data import (FRENCH, HIGH_INFLATION, RATE_MOVE, BEAR_MARKET, download, economic_phases,
                               month_end_values, par_bond_returns, parse_fred, parse_fred_monthly,
                               parse_french_monthly, unzip_first_csv)

ROOT = Path(__file__).resolve().parents[1]
FRED = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id='
SOURCES = {
    'us_factors': FRENCH + 'F-F_Research_Data_Factors_CSV.zip',
    'us_factors_daily': FRENCH + 'F-F_Research_Data_Factors_daily_CSV.zip',
    'developed_ex_us': FRENCH + 'Developed_ex_US_3_Factors_CSV.zip',
    **{k: FRED + k for k in ('DGS5', 'DGS10', 'DGS20', 'DGS30', 'USREC', 'CPIAUCSL', 'FEDFUNDS')},
}
ZIPPED = ('us_factors', 'us_factors_daily', 'developed_ex_us')
ASSETS = ['CASH', 'EQ', 'T5', 'T10', 'T20']
FIRST = '1962-02-28'          # first month with a prior month-end daily yield


def build(texts: dict[str, str]) -> tuple[pd.DataFrame, pd.Series]:
    us = parse_french_monthly(texts['us_factors'])
    dev = parse_french_monthly(texts['developed_ex_us'])
    y = {k: month_end_values(parse_fred(texts[k])) for k in ('DGS5', 'DGS10', 'DGS20', 'DGS30')}
    gap = y['DGS20'].index.union(y['DGS30'].index)
    y20 = y['DGS20'].reindex(gap)
    used30 = y20.isna() & y['DGS30'].reindex(gap).notna()
    y20 = y20.fillna(y['DGS30'].reindex(gap)).dropna()
    out = pd.DataFrame({
        'CASH': us['RF'],
        'EQ': us['Mkt-RF'] + us['RF'],
        'T5': par_bond_returns(y['DGS5'], 5.0),
        'T10': par_bond_returns(y['DGS10'], 10.0),
        'T20': par_bond_returns(y20, 20.0),
    })
    out = out.loc[FIRST:].dropna()
    out['INTL'] = (dev['Mkt-RF'] + dev['RF']).reindex(out.index)
    yields = pd.DataFrame({'Y5': y['DGS5'], 'Y10': y['DGS10'], 'Y20': y20}).reindex(out.index)
    out = out.join(yields)
    t20_source = pd.Series('DGS20', index=out.index)
    t20_source[used30.reindex(out.index).fillna(False).to_numpy()] = 'DGS30'
    return out, t20_source


def parse_french_daily(text: str) -> pd.DataFrame:
    """First daily (YYYYMMDD) table of a Ken French CSV file, in decimals."""
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if not line.strip().startswith(','):
            continue
        header = [c.strip() for c in line.strip().split(',')[1:]]
        rows = []
        for row in lines[i + 1:]:
            fields = [f.strip() for f in row.split(',')]
            if not (fields[0].isdigit() and len(fields[0]) == 8):
                break
            rows.append(fields)
        if rows:
            idx = pd.to_datetime([r[0] for r in rows], format='%Y%m%d')
            vals = [[float(v) for v in r[1:len(header) + 1]] for r in rows]
            return pd.DataFrame(vals, index=idx, columns=header) / 100
    raise ValueError('No daily YYYYMMDD table found')


def daily_bond_returns(yld: pd.Series, maturity: float) -> pd.Series:
    """Daily return of a constant-maturity par bond: carry minus modified duration x yield change."""
    y = yld.shift(1)
    duration = (1 - (1 + y / 2) ** (-2 * maturity)) / y
    return (y / 252 - duration * yld.diff()).dropna()


RISK_WINDOWS = {'1m': 21, '3m': 63}


def realized_risk(texts: dict[str, str], y20_daily: pd.Series) -> pd.DataFrame:
    """Realized volatility and correlation at each month end, from the trailing 21 / 63 trading days.

    These are risk forecasts the model may use at the start of the next month: they only look back.
    """
    eq = parse_french_daily(texts['us_factors_daily'])
    daily = pd.DataFrame({
        'EQ': eq['Mkt-RF'] + eq['RF'],
        'T5': daily_bond_returns(parse_fred(texts['DGS5']), 5.0),
        'T10': daily_bond_returns(parse_fred(texts['DGS10']), 10.0),
        'T20': daily_bond_returns(y20_daily, 20.0),
    }).dropna()
    month_ends = daily.groupby(daily.index.to_period('M')).apply(lambda g: g.index[-1])
    rows = {}
    for period, last in month_ends.items():
        upto = daily.loc[:last]
        row = {}
        for tag, n in RISK_WINDOWS.items():
            win = upto.iloc[-n:]
            vol = win.std() * 252 ** .5
            for a in daily.columns:
                row[f'VOL{tag}_{a}'] = vol[a]
            if tag == '3m':
                c = win.corr()
                for i, a in enumerate(daily.columns):
                    for b in daily.columns[i + 1:]:
                        row[f'CORR3m_{a}_{b}'] = c.loc[a, b]
        rows[period.to_timestamp('M')] = row
    return pd.DataFrame.from_dict(rows, orient='index')


def main() -> None:
    raw = {name: download(url) for name, url in SOURCES.items()}
    texts = {k: unzip_first_csv(v) if k in ZIPPED else v.decode('utf-8') for k, v in raw.items()}
    history, t20_source = build(texts)
    d20, d30 = parse_fred(texts['DGS20']), parse_fred(texts['DGS30'])
    y20_daily = d20.reindex(d20.index.union(d30.index)).fillna(d30).dropna()
    risk = realized_risk(texts, y20_daily).reindex(history.index)
    history = history.join(risk.round(6))

    now = pd.Timestamp(datetime.now(timezone.utc).date())
    last_complete = (now.to_period('M') - 1).to_timestamp('M')
    history = history[history.index <= last_complete]
    months = history.index.to_period('M')
    if (months[1:].asi8 - months[:-1].asi8 != 1).any():
        raise ValueError('History is not a consecutive monthly series')

    phases = economic_phases(parse_fred_monthly(texts['USREC']), parse_fred_monthly(texts['CPIAUCSL']),
                             parse_fred_monthly(texts['FEDFUNDS']), history['EQ'])
    data = ROOT / 'riskpath_quant' / 'data'
    history.to_csv(data / 'asset_history.csv', float_format='%.6f', index_label='date', date_format='%Y-%m-%d')
    phases.to_csv(data / 'asset_phases.csv', index_label='date', date_format='%Y-%m-%d')
    provenance = {
        'retrieved_at_utc': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'first_month': history.index[0].date().isoformat(),
        'last_month': history.index[-1].date().isoformat(),
        'months': int(len(history)),
        't20_months_from_dgs30': int((t20_source.loc[history.index] == 'DGS30').sum()),
        'intl_first_month': history['INTL'].first_valid_index().date().isoformat(),
        'sources': {k: {'url': SOURCES[k], 'sha256': hashlib.sha256(v).hexdigest()} for k, v in raw.items()},
        'method': {
            'CASH': 'Ken French RF (one-month Treasury bill)',
            'EQ': 'Ken French US Mkt-RF + RF (value-weighted CRSP market, total return)',
            'T5/T10/T20': 'constant-maturity par bond bought at the prior month-end yield, repriced at this '
                          'month-end yield with 1/12 year less to maturity, plus one month of coupon',
            'T20': 'FRED DGS20; DGS30 where DGS20 was not published (1987-01 to 1993-09)',
            'INTL': 'Ken French Developed ex US Mkt-RF + RF, USD; reference only',
            'Y5/Y10/Y20': 'month-end yields (decimals) used for the bond returns',
            'VOL1m_* / VOL3m_*': 'annualized realized volatility over the last 21 / 63 trading days up to month end; '
                                 'stocks from Ken French daily factors, bonds from daily FRED yields '
                                 '(carry minus modified duration x yield change)',
            'CORR3m_*': 'realized correlation over the last 63 trading days up to month end',
        },
        'phases': {
            'recession': 'FRED USREC = 1',
            'high_inflation': f'CPI up at least {HIGH_INFLATION:.0%} over 12 months',
            'rising_rates / falling_rates': f'Fed funds up / down at least {RATE_MOVE * 100:.0f} point over 12 months',
            'bear_market': f'US stocks at least {-BEAR_MARKET:.0%} below their previous high',
        },
    }
    (data / 'asset_history_provenance.json').write_text(json.dumps(provenance, indent=2) + '\n')
    ann = history[ASSETS].agg(lambda s: (1 + s).prod() ** (12 / len(s)) - 1)
    vol = history[ASSETS].std() * 12 ** .5
    print(pd.DataFrame({'cagr': ann, 'vol': vol}).round(4).to_string())
    print(f"{provenance['months']} months, {provenance['first_month']} to {provenance['last_month']}")


if __name__ == '__main__':
    main()
