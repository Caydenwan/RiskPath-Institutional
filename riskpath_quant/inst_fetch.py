"""Raw monthly prices for the institutional-portfolio lab (see docs/institutional_protocol.md).

Downloads dividend-adjusted month-end prices for index mutual funds and ETFs from Yahoo Finance,
and the current holdings files of the four iShares Core allocation ETFs. Needs internet, so it runs
in GitHub Actions (.github/workflows/institutional.yml).

    cd riskpath_quant && python inst_fetch.py
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

DATA = Path(__file__).resolve().parent / 'data'

TICKERS = {
    # sleeves: long-lived index mutual funds first, ETFs as cross-checks
    'VFINX': 'Vanguard 500 Index (US large cap)',
    'IVV': 'iShares Core S&P 500',
    'VTSMX': 'Vanguard Total Stock Market Index',
    'VIMSX': 'Vanguard Mid-Cap Index (US mid cap)',
    'IJH': 'iShares Core S&P Mid-Cap',
    'NAESX': 'Vanguard Small-Cap Index (US small cap)',
    'IJR': 'iShares Core S&P Small-Cap',
    'VDMIX': 'Vanguard Developed Markets Index',
    'VTMGX': 'Vanguard Developed Markets Index Admiral',
    'EFA': 'iShares MSCI EAFE',
    'VGTSX': 'Vanguard Total International Stock Index',
    'VEIEX': 'Vanguard Emerging Markets Stock Index',
    'EEM': 'iShares MSCI Emerging Markets',
    'VBMFX': 'Vanguard Total Bond Market Index',
    'AGG': 'iShares Core US Aggregate Bond',
    'PFORX': 'PIMCO International Bond (USD-hedged)',
    'BNDX': 'Vanguard Total International Bond (USD-hedged)',
    'VIPSX': 'Vanguard Inflation-Protected Securities',
    'TIP': 'iShares TIPS Bond',
    'VGSIX': 'Vanguard Real Estate Index',
    'VNQ': 'Vanguard Real Estate ETF',
    'VUSTX': 'Vanguard Long-Term Treasury',
    'TLT': 'iShares 20+ Year Treasury',
    'VFITX': 'Vanguard Intermediate-Term Treasury',
    'IEF': 'iShares 7-10 Year Treasury',
    'PCRIX': 'PIMCO CommodityRealReturn Strategy',
    'DBC': 'Invesco DB Commodity Index',
    'GLD': 'SPDR Gold Shares',
    'BIL': 'SPDR 1-3 Month T-Bill',
    'VFISX': 'Vanguard Short-Term Treasury',
    # real institutional products, tracked as they are
    'AOK': 'iShares Core 30/70 Conservative Allocation',
    'AOM': 'iShares Core 40/60 Moderate Allocation',
    'AOR': 'iShares Core 60/40 Balanced Allocation',
    'AOA': 'iShares Core 80/20 Aggressive Allocation',
    'VASIX': 'Vanguard LifeStrategy Income (20/80)',
    'VSCGX': 'Vanguard LifeStrategy Conservative Growth (40/60)',
    'VSMGX': 'Vanguard LifeStrategy Moderate Growth (60/40)',
    'VASGX': 'Vanguard LifeStrategy Growth (80/20)',
}

ISHARES = {'AOK': 239733, 'AOM': 239765, 'AOR': 239756, 'AOA': 239729}


def month_end_prices() -> pd.DataFrame:
    import yfinance as yf
    cols = {}
    for t in TICKERS:
        px = yf.download(t, start='1975-01-01', auto_adjust=True, progress=False)['Close'].squeeze()
        if px is None or len(px) == 0:
            print('no data', t)
            continue
        m = px.groupby(px.index.to_period('M')).last()
        m.index = m.index.to_timestamp('M')
        cols[t] = m
        print(t, m.index[0].date(), len(m))
    out = pd.DataFrame(cols).sort_index()
    today = pd.Timestamp(datetime.now(timezone.utc).date())
    return out[out.index <= today]  # the current month has not ended; dropped below


def ishares_holdings() -> dict:
    import io
    import urllib.request
    res = {}
    for t, pid in ISHARES.items():
        url = (f'https://www.ishares.com/us/products/{pid}/x/1467271812596.ajax'
               f'?fileType=csv&fileName={t}_holdings&dataType=fund')
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
            text = urllib.request.urlopen(req, timeout=30).read().decode('utf-8-sig', 'replace')
            lines = text.splitlines()
            head = next(i for i, l in enumerate(lines) if l.startswith('Ticker'))
            df = pd.read_csv(io.StringIO('\n'.join(lines[head:])), on_bad_lines='skip')
            df = df[pd.to_numeric(df['Weight (%)'], errors='coerce').notna()]
            res[t] = {'as_of': lines[1] if len(lines) > 1 else '',
                      'holdings': {str(r['Ticker']): float(r['Weight (%)']) for _, r in df.iterrows()},
                      'names': {str(r['Ticker']): str(r['Name']) for _, r in df.iterrows()}}
            print(t, res[t]['holdings'])
        except Exception as e:  # recorded, not fatal
            res[t] = {'error': repr(e)}
            print('holdings failed', t, e)
    return res


if __name__ == '__main__':
    px = month_end_prices()
    now = pd.Timestamp(datetime.now(timezone.utc).date())
    if px.index[-1].to_period('M') == now.to_period('M'):
        px = px.iloc[:-1]
    px.to_csv(DATA / 'inst_prices.csv', float_format='%.6f')
    meta = {'built_utc': datetime.now(timezone.utc).isoformat(timespec='seconds'),
            'source': 'Yahoo Finance via yfinance, auto_adjust=True (dividends reinvested), month-end close',
            'tickers': TICKERS,
            'first_month': {t: str(px[t].first_valid_index().date()) for t in px.columns},
            'ishares_holdings': ishares_holdings()}
    (DATA / 'inst_prices_provenance.json').write_text(json.dumps(meta, indent=1))
