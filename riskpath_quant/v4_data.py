"""Monthly history for the v4 multi-asset model, 1975 onward (see docs/v4_protocol.md).

    CASH, EQ, T10, T20   from data/asset_history.csv (Ken French and FRED, built by asset_history.py)
    INTL                 Ken French international index, all countries at EAFE weights, US dollar
                         returns (MSCI data), 1975-01 to 1990-06; then Ken French Developed ex US
                         market (the INTL column of asset_history.csv), 1990-07 onward
    GOLD                 World Bank monthly average gold price (via the public-domain datasets/gold-prices
                         package) less 0.40% a year, 1975-01 to 2004-11; GLD total return from 2004-12
    GOLD_AVG             True where GOLD comes from monthly averages (risk estimates correct for it)
    VOL1m_EQ/T10/T20     daily realized volatility over the last month, from asset_history.csv
    INFLATION            CPI inflation over the prior 12 months, from asset_phases.csv

Run (needs internet; GitHub Actions runs it in .github/workflows/v4.yml):

    cd riskpath_quant && python v4_data.py
"""
from __future__ import annotations

import hashlib
import io
import json
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from long_history_data import FRENCH, download

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'riskpath_quant' / 'data'
SOURCES = {
    'intl_indices': FRENCH + 'F-F_International_Indices.zip',
    'gold_monthly': 'https://raw.githubusercontent.com/datasets/gold-prices/main/data/monthly.csv',
}
FIRST = '1975-01-31'
GLD_START = '2004-12-31'      # first full month of GLD total returns
GLD_FEE = 0.0040              # GLD expense ratio, taken off the bullion series before GLD existed
ASSETS = ['EQ', 'INTL', 'T10', 'T20', 'GOLD']


def parse_french_intl(blob: bytes, member: str = 'Ind_all.Dat') -> pd.Series:
    """Mkt column of the first table (value-weight US dollar returns) of a Ken French international file."""
    text = zipfile.ZipFile(io.BytesIO(blob)).read(member).decode('latin-1').splitlines()
    start = next(i for i, line in enumerate(text) if line.split()[:1] == ['Mkt']) + 1
    rows = []
    for line in text[start:]:
        parts = line.split()
        if not parts or not (parts[0].isdigit() and len(parts[0]) == 6):
            break
        rows.append((parts[0], float(parts[1])))
    idx = pd.to_datetime([r[0] for r in rows], format='%Y%m') + pd.offsets.MonthEnd(0)
    return pd.Series([r[1] / 100 for r in rows], index=idx, name='INTL_FF')


def parse_gold_average(text: str) -> pd.Series:
    g = pd.read_csv(io.StringIO(text))
    g.index = pd.to_datetime(g['Date'], format='%Y-%m') + pd.offsets.MonthEnd(0)
    return g['Price'].astype(float)


def gld_monthly_returns() -> pd.Series:
    import yfinance as yf
    px = yf.download('GLD', start='2004-11-01', auto_adjust=True, progress=False)['Close']
    px = px.squeeze()
    month_end = px.groupby(px.index.to_period('M')).last()
    month_end.index = month_end.index.to_timestamp('M')
    # drop the current month if it has not ended yet
    today = pd.Timestamp(datetime.now(timezone.utc).date())
    month_end = month_end[month_end.index <= today]
    return month_end.pct_change().dropna()


def build(intl_ff: pd.Series, gold_avg_price: pd.Series, gld: pd.Series) -> tuple[pd.DataFrame, dict]:
    h = pd.read_csv(DATA / 'asset_history.csv', index_col=0, parse_dates=True)
    ph = pd.read_csv(DATA / 'asset_phases.csv', index_col=0, parse_dates=True)
    out = h[['CASH', 'EQ', 'T10', 'T20']].loc[FIRST:].copy()
    dev = h['INTL']
    out['INTL'] = intl_ff.reindex(out.index).where(out.index < pd.Timestamp('1990-07-01'), dev.reindex(out.index))

    avg_ret = gold_avg_price.pct_change() - GLD_FEE / 12
    gold = avg_ret.reindex(out.index).where(out.index < pd.Timestamp(GLD_START), gld.reindex(out.index))
    out['GOLD'] = gold
    out['GOLD_AVG'] = out.index < pd.Timestamp(GLD_START)
    for a in ('EQ', 'T10', 'T20'):
        out[f'VOL1m_{a}'] = h[f'VOL1m_{a}'].reindex(out.index)
    out['INFLATION'] = ph['inflation_yoy'].reindex(out.index)
    out = out.dropna(subset=ASSETS + ['CASH'])

    both = pd.concat([intl_ff, dev], axis=1, keys=['ff', 'dev']).dropna()
    check = {
        'intl_overlap_months': int(len(both)),
        'intl_overlap_correlation': round(float(both['ff'].corr(both['dev'])), 4),
        'intl_overlap_mean_gap_bp_month': round(float((both['ff'] - both['dev']).mean() * 1e4), 2),
        'gold_avg_vs_gld_months': int(len(pd.concat([avg_ret, gld], axis=1).dropna())),
        'gold_avg_vs_gld_vol_ratio': round(float(avg_ret.reindex(gld.index).std() / gld.std()), 4),
    }
    return out, check


def main() -> None:
    raw = {k: download(u) for k, u in SOURCES.items()}
    intl_ff = parse_french_intl(raw['intl_indices'])
    gold_avg = parse_gold_average(raw['gold_monthly'].decode('utf-8'))
    gld = gld_monthly_returns()
    out, check = build(intl_ff, gold_avg, gld)
    out.round(6).to_csv(DATA / 'v4_history.csv', index_label='date')
    prov = {
        'built_utc': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'first': str(out.index[0].date()), 'last': str(out.index[-1].date()), 'months': len(out),
        'sources': {k: {'url': SOURCES[k], 'sha256': hashlib.sha256(v).hexdigest()} for k, v in raw.items()},
        'gld': {'source': 'Yahoo Finance adjusted close, month-end', 'months': int(len(gld))},
        'checks': check,
    }
    (DATA / 'v4_history_provenance.json').write_text(json.dumps(prov, indent=2))
    print(json.dumps(prov, indent=2))


if __name__ == '__main__':
    main()
