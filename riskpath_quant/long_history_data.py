"""Build a long monthly history of TSP-equivalent returns from public sources.

Why this exists
---------------
The published TSP fund returns checked into the repo cover only Dec 2019 to
Aug 2026 (81 months). That window is mostly a bull market for equities and a
bear market for bonds, so any model trained on it alone overstates equity
returns, understates tail risk and underweights bonds.

This script rebuilds the same five-fund universe back to July 1990 with public
proxies, so the sample includes 2000-02, 2008-09, 2020 and 2022:

    TSP_G  G Fund   previous month-end average of 5Y and 10Y Treasury yields / 12
                    (the G Fund earns a Treasury-based rate with no price risk)
    TSP_F  F Fund   total return of a 7Y constant-maturity par Treasury bond
                    (duration close to the Bloomberg US Aggregate index)
    TSP_C  C Fund   Ken French US market return (Mkt-RF + RF)
    TSP_S  S Fund   50/50 Ken French mid (Med 40) and small (Lo 30) size portfolios
    TSP_I  I Fund   Ken French Developed ex US market return (Mkt-RF + RF), USD
    TBILL           Ken French one-month T-bill return, used only for Sharpe ratios

Where the published TSP returns exist they replace the proxy values, and every
row records which source it came from. The overlap period is also used to
measure how well each proxy tracks the real fund.

Run (needs internet; GitHub Actions runs it in .github/workflows/long-history-data.yml):

    python riskpath_quant/long_history_data.py
"""
from __future__ import annotations

import hashlib
import io
import json
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
FUNDS = ['TSP_G', 'TSP_F', 'TSP_C', 'TSP_S', 'TSP_I']

FRENCH = 'https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/'
SOURCES = {
    'us_factors': FRENCH + 'F-F_Research_Data_Factors_CSV.zip',
    'developed_ex_us': FRENCH + 'Developed_ex_US_3_Factors_CSV.zip',
    'size_portfolios': FRENCH + 'Portfolios_Formed_on_ME_CSV.zip',
    'DGS5': 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS5',
    'DGS7': 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS7',
    'DGS10': 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10',
    'USREC': 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=USREC',        # NBER recession months
    'CPIAUCSL': 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCSL',  # consumer prices
    'FEDFUNDS': 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=FEDFUNDS',  # Fed funds rate
}

# Economic phases (a month can be in several). Thresholds are simple, round and fixed in advance.
HIGH_INFLATION = 0.04      # CPI up at least 4% over the past 12 months
RATE_MOVE = 0.01           # Fed funds up (down) at least 1 percentage point over 12 months
BEAR_MARKET = -0.20        # US stocks (C Fund) at least 20% below their previous high

F_FUND_MATURITY = 7.0     # years; Aggregate index duration is roughly 6
S_FUND_MID_WEIGHT = 0.5   # fixed a priori, not fitted to the overlap period


# ---------------------------------------------------------------------------
# Download
# ---------------------------------------------------------------------------

def download(url: str) -> bytes:
    request = Request(url, headers={'User-Agent': 'RiskPath research (github.com/Caydenwan)'})
    with urlopen(request, timeout=60) as response:
        return response.read()


def unzip_first_csv(blob: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(blob)) as archive:
        name = next(n for n in archive.namelist() if n.lower().endswith('.csv'))
        return archive.read(name).decode('latin-1')


# ---------------------------------------------------------------------------
# Parsers
# ---------------------------------------------------------------------------

def parse_french_monthly(text: str) -> pd.DataFrame:
    """Return the first monthly (YYYYMM) table in a Ken French CSV file, in decimals.

    Ken French files contain several tables one after another (monthly, annual,
    equal-weighted ...). Each table starts with a header row beginning with a
    comma. We keep the first table whose rows start with a six-digit YYYYMM date.
    """
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if not line.strip().startswith(','):
            continue
        header = [c.strip() for c in line.strip().split(',')[1:]]
        rows = []
        for row in lines[i + 1:]:
            fields = [f.strip() for f in row.split(',')]
            if not (fields[0].isdigit() and len(fields[0]) == 6):
                break
            rows.append(fields)
        if rows:
            dates = pd.to_datetime([r[0] for r in rows], format='%Y%m') + pd.offsets.MonthEnd(0)
            values = np.array([[float(v) for v in r[1:len(header) + 1]] for r in rows])
            values[values <= -99.99] = np.nan   # Ken French missing-value codes
            return pd.DataFrame(values / 100, index=dates, columns=header)
    raise ValueError('No monthly YYYYMM table found')


def parse_fred(text: str) -> pd.Series:
    """FRED graph CSV -> daily yield series in decimals. Missing values are '.'."""
    frame = pd.read_csv(io.StringIO(text))
    date_col = frame.columns[0]           # 'observation_date' (newer) or 'DATE' (older)
    value_col = frame.columns[1]
    values = pd.to_numeric(frame[value_col], errors='coerce') / 100
    series = pd.Series(values.to_numpy(), index=pd.to_datetime(frame[date_col]), name=value_col)
    return series.dropna()


def month_end_values(daily: pd.Series) -> pd.Series:
    """Last available observation in each calendar month, indexed at month end."""
    monthly = daily.groupby(daily.index.to_period('M')).last()
    monthly.index = monthly.index.to_timestamp('M')
    return monthly


# ---------------------------------------------------------------------------
# Proxy construction
# ---------------------------------------------------------------------------

def par_bond_price(coupon: np.ndarray, yld: np.ndarray, years: float) -> np.ndarray:
    """Price per 1 face of a semiannual bond with `years` to maturity."""
    periods = 2 * years
    discount = (1 + yld / 2) ** (-periods)
    with np.errstate(divide='ignore', invalid='ignore'):
        annuity = np.where(np.abs(yld) > 1e-12, (1 - discount) / (yld / 2), periods)
    return coupon / 2 * annuity + discount


def par_bond_returns(month_end_yield: pd.Series, maturity: float) -> pd.Series:
    """Monthly total return of rolling a constant-maturity par bond.

    Buy a par bond at the end of month t-1 (coupon = yield then). One month
    later it has maturity - 1/12 years left and is repriced at the new yield.
    Return = price change + one month of coupon.
    """
    y_prev = month_end_yield.shift(1)
    price = par_bond_price(y_prev.to_numpy(), month_end_yield.to_numpy(), maturity - 1 / 12)
    returns = pd.Series(price - 1 + y_prev.to_numpy() / 12, index=month_end_yield.index)
    return returns.dropna()


def parse_fred_monthly(text: str) -> pd.Series:
    """Monthly FRED series (values as published, not divided by 100), indexed at month end."""
    frame = pd.read_csv(io.StringIO(text))
    values = pd.to_numeric(frame[frame.columns[1]], errors='coerce')
    index = pd.to_datetime(frame[frame.columns[0]]) + pd.offsets.MonthEnd(0)
    return pd.Series(values.to_numpy(), index=index, name=frame.columns[1]).dropna()


def economic_phases(usrec: pd.Series, cpi: pd.Series, fedfunds: pd.Series, stocks: pd.Series) -> pd.DataFrame:
    """One row per month, one True/False column per phase.

    stocks: monthly US stock returns (C Fund series), used for the bear-market flag.
    NBER recession dates are decided after the fact; they describe history, they are not signals.
    """
    idx = stocks.index
    inflation = (cpi / cpi.shift(12) - 1).reindex(idx)
    rate_change = ((fedfunds - fedfunds.shift(12)) / 100).reindex(idx)
    nav = (1 + stocks).cumprod()
    out = pd.DataFrame(index=idx)
    out['recession'] = usrec.reindex(idx).fillna(0).astype(int) == 1
    out['expansion'] = ~out['recession']
    out['high_inflation'] = inflation >= HIGH_INFLATION
    out['rising_rates'] = rate_change >= RATE_MOVE
    out['falling_rates'] = rate_change <= -RATE_MOVE
    out['bear_market'] = nav / nav.cummax() - 1 <= BEAR_MARKET
    out['inflation_yoy'] = inflation.round(4)
    out['fedfunds_change_12m'] = rate_change.round(4)
    return out


def g_fund_proxy(y5: pd.Series, y10: pd.Series) -> pd.Series:
    """G Fund rate is set from Treasury yields at the prior month end; no price risk."""
    rate = (y5 + y10) / 2
    return (rate.shift(1) / 12).dropna()


FRENCH_FILES = ('us_factors', 'developed_ex_us', 'size_portfolios')


def raw_to_text(raw_bytes: dict[str, bytes]) -> dict[str, str]:
    """Unzip the Ken French archives and decode the FRED CSV files."""
    return {name: unzip_first_csv(blob) if name in FRENCH_FILES else blob.decode('utf-8')
            for name, blob in raw_bytes.items()}


def build_proxies(texts: dict[str, str]) -> pd.DataFrame:
    """Monthly proxy returns for the five funds plus T-bills, on their common months."""
    us = parse_french_monthly(texts['us_factors'])
    dev = parse_french_monthly(texts['developed_ex_us'])
    size = parse_french_monthly(texts['size_portfolios'])
    y = {k: month_end_values(parse_fred(texts[k])) for k in ('DGS5', 'DGS7', 'DGS10')}

    proxies = pd.DataFrame({
        'TSP_G': g_fund_proxy(y['DGS5'], y['DGS10']),
        'TSP_F': par_bond_returns(y['DGS7'], F_FUND_MATURITY),
        'TSP_C': us['Mkt-RF'] + us['RF'],
        'TSP_S': S_FUND_MID_WEIGHT * size['Med 40'] + (1 - S_FUND_MID_WEIGHT) * size['Lo 30'],
        'TSP_I': dev['Mkt-RF'] + dev['RF'],
        'TBILL': us['RF'],
    })
    return proxies.dropna()


# ---------------------------------------------------------------------------
# Validation and splicing
# ---------------------------------------------------------------------------

def validate_proxies(proxies: pd.DataFrame, actual: pd.DataFrame) -> pd.DataFrame:
    """How well each proxy tracks the published fund over the common months."""
    common = proxies.index.intersection(actual.index)
    rows = []
    for fund in FUNDS:
        p, a = proxies.loc[common, fund], actual.loc[common, fund]
        diff = p - a
        rows.append({
            'fund': fund,
            'months': len(common),
            'first': common.min().date().isoformat(),
            'last': common.max().date().isoformat(),
            'correlation': float(np.corrcoef(p, a)[0, 1]) if a.std() > 0 and p.std() > 0 else np.nan,
            'beta_proxy_on_actual': float(np.cov(p, a)[0, 1] / a.var()) if a.var() > 0 else np.nan,
            'tracking_error_ann': float(diff.std() * np.sqrt(12)),
            'actual_mean_ann': float(a.mean() * 12),
            'proxy_mean_ann': float(p.mean() * 12),
        })
    return pd.DataFrame(rows)


def splice(proxies: pd.DataFrame, actual: pd.DataFrame, last_complete_month: pd.Timestamp) -> pd.DataFrame:
    """Published TSP returns where available, proxies elsewhere; completed months only."""
    out = proxies.copy()
    out['source'] = 'proxy'
    common = out.index.intersection(actual.index)
    out.loc[common, FUNDS] = actual.loc[common, FUNDS].to_numpy()
    out.loc[common, 'source'] = 'tsp_published'
    # Months after the published TSP file but before the proxy end stay as proxies.
    out = out[out.index <= last_complete_month]
    months = out.index.to_period('M')
    if len(out) < 2 or np.any(np.diff(months.asi8) != 1):
        raise ValueError('Spliced history is not a consecutive monthly series')
    return out


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> None:
    raw_bytes = {name: download(url) for name, url in SOURCES.items()}
    proxies = build_proxies(raw_to_text(raw_bytes))
    actual = pd.read_csv(ROOT / 'web' / 'public-tsp-returns.csv', index_col=0, parse_dates=True)
    actual.index = actual.index + pd.offsets.MonthEnd(0)

    now = pd.Timestamp(datetime.now(timezone.utc).date())
    last_complete = (now.to_period('M') - 1).to_timestamp('M')
    spliced = splice(proxies, actual, last_complete)
    validation = validate_proxies(proxies, actual)

    data_dir = ROOT / 'riskpath_quant' / 'data'
    out_dir = ROOT / 'riskpath_quant' / 'long_history_outputs'
    data_dir.mkdir(exist_ok=True)
    out_dir.mkdir(exist_ok=True)

    spliced.to_csv(data_dir / 'long_history_returns.csv', float_format='%.6f', index_label='date', date_format='%Y-%m-%d')
    spliced[FUNDS].to_csv(ROOT / 'web' / 'public-long-history-returns.csv', float_format='%.6f', index_label='date', date_format='%Y-%m-%d')
    texts = raw_to_text(raw_bytes)
    phases = economic_phases(parse_fred_monthly(texts['USREC']), parse_fred_monthly(texts['CPIAUCSL']),
                             parse_fred_monthly(texts['FEDFUNDS']), spliced['TSP_C'])
    phases.to_csv(data_dir / 'economic_phases.csv', index_label='date', date_format='%Y-%m-%d')
    phases.to_csv(ROOT / 'web' / 'public-economic-phases.csv', index_label='date', date_format='%Y-%m-%d')
    validation.to_csv(out_dir / 'proxy_validation.csv', index=False, float_format='%.4f')

    provenance = {
        'retrieved_at_utc': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'first_month': spliced.index[0].date().isoformat(),
        'last_month': spliced.index[-1].date().isoformat(),
        'months': int(len(spliced)),
        'published_tsp_months': int((spliced['source'] == 'tsp_published').sum()),
        'sources': {k: {'url': SOURCES[k], 'sha256': hashlib.sha256(v).hexdigest()} for k, v in raw_bytes.items()},
        'method': {
            'TSP_G': 'prior month-end mean of FRED DGS5 and DGS10, divided by 12',
            'TSP_F': f'{F_FUND_MATURITY:g}-year constant-maturity par Treasury bond, month-end FRED DGS7',
            'TSP_C': 'Ken French US Mkt-RF + RF',
            'TSP_S': f'{S_FUND_MID_WEIGHT:g} x Ken French ME Med 40 + {1 - S_FUND_MID_WEIGHT:g} x ME Lo 30, value weighted',
            'TSP_I': 'Ken French Developed ex US Mkt-RF + RF (USD)',
            'TBILL': 'Ken French RF (one-month Treasury bill)',
        },
        'phases': {
            'recession': 'FRED USREC = 1 (NBER-dated recession month)',
            'high_inflation': f'CPI (FRED CPIAUCSL) up at least {HIGH_INFLATION:.0%} over 12 months',
            'rising_rates / falling_rates': f'Fed funds (FRED FEDFUNDS) up / down at least {RATE_MOVE * 100:.0f} point over 12 months',
            'bear_market': f'C Fund series at least {-BEAR_MARKET:.0%} below its previous high',
        },
    }
    (data_dir / 'long_history_provenance.json').write_text(json.dumps(provenance, indent=2) + '\n')
    print(validation.round(4).to_string(index=False))
    print(f"{provenance['months']} months, {provenance['first_month']} to {provenance['last_month']}")


if __name__ == '__main__':
    main()
