"""One-off probe of candidate v4 data sources. Prints what each source returns; saves raw files to probe/."""
import io, zipfile, sys
from pathlib import Path
from urllib.request import Request, urlopen
F = 'https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/'
FRED = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id='
BB = 'https://api.statistiken.bundesbank.de/rest/download/BBEX3/'
C = {
    'gold_pm': FRED + 'GOLDPMGBD228NLBM',
    'gold_am': FRED + 'GOLDAMGBD228NLBM',
    'intl_indices_b': F + 'F-F_International_Indices.zip',
}
out = Path('probe'); out.mkdir(exist_ok=True)
for k, url in C.items():
    try:
        r = urlopen(Request(url, headers={'User-Agent': 'RiskPath research (github.com/Caydenwan)'}), timeout=90)
        b = r.read(); (out / k).write_bytes(b)
        print(f'=== {k} OK {len(b)} bytes {r.headers.get("Content-Type")}')
        if b[:2] == b'PK':
            z = zipfile.ZipFile(io.BytesIO(b)); print('zip:', z.namelist()[:10])
            t = z.read('Ind_all.Dat' if 'Ind_all.Dat' in z.namelist() else z.namelist()[0]).decode('latin-1').splitlines()
            rows = [l for l in t if l.strip()[:6].isdigit() and len(l.split()[0]) == 6]
            print('monthly rows', len(rows), 'first', rows[0][:30], 'last', rows[-1][:30])
            print('\n'.join(t[:25])); print('...'); 
            heads = [i for i, l in enumerate(t) if l.strip() and not l.strip()[0].isdigit()]
            print('non-numeric lines:', len(heads)); print('\n'.join(t[i] for i in heads[:80]))
            print('tail:', '\n'.join(t[-3:]))
        else:
            t = b.decode('utf-8', 'replace').splitlines(); print('\n'.join(t[:8])); print('tail:', '\n'.join(t[-3:]))
    except Exception as e:
        print(f'=== {k} FAIL {e!r}')

try:
    import yfinance as yf
    d = yf.download('GLD', start='2004-11-01', auto_adjust=True, progress=False)
    print('GLD rows', len(d), d.index[0], d.index[-1])
except Exception as e:
    print('yfinance FAIL', e)
