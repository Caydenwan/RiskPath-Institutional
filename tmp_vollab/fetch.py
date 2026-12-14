"""Temporary data pull for the VolLab project (branch deleted afterwards)."""
import json, urllib.request
from pathlib import Path
import pandas as pd
import yfinance as yf
out = Path('tmp_vollab/data'); out.mkdir(parents=True, exist_ok=True)
for t in ['^GSPC', '^VIX', '^IRX', '^VIX9D', '^VIX3M', 'SPY']:
    df = yf.download(t, start='1989-12-01', auto_adjust=False, progress=False)
    df.columns = [c[0] if isinstance(c, tuple) else c for c in df.columns]
    df.to_csv(out / f"{t.strip('^')}.csv")
    print(t, df.index[0].date(), df.index[-1].date(), len(df))
try:
    req = urllib.request.Request('https://cdn.cboe.com/api/global/delayed_quotes/options/SPY.json', headers={'User-Agent': 'Mozilla/5.0'})
    raw = urllib.request.urlopen(req, timeout=60).read()
    (out / 'cboe_spy_chain.json').write_bytes(raw)
    print('cboe ok', len(raw))
except Exception as e:
    print('cboe failed', e)
try:
    tk = yf.Ticker('SPY'); rows = []
    for exp in tk.options:
        ch = tk.option_chain(exp)
        for kind, d in (('C', ch.calls), ('P', ch.puts)):
            d = d.assign(expiration=exp, kind=kind); rows.append(d)
    pd.concat(rows).to_csv(out / 'yahoo_spy_chain.csv', index=False)
    print('yahoo chain ok', sum(len(r) for r in rows))
except Exception as e:
    print('yahoo chain failed', e)
