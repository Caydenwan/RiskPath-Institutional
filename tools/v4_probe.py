"""One-off probe of candidate v4 data sources. Prints what each source returns; saves raw files to probe/."""
import io, zipfile, sys
from pathlib import Path
from urllib.request import Request, urlopen
F = 'https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/'
FRED = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id='
BB = 'https://api.statistiken.bundesbank.de/rest/download/BBEX3/'
C = {
    'intl_indices': F + 'F-F_International_Indices_CSV.zip',
    'intl_indices_b': F + 'F-F_International_Indices.zip',
    'gold_bb_daily': BB + 'D.XAU.USD.EA.AC.C05?format=csv&lang=en',
    'gold_bb_month': BB + 'M.XAU.USD.EA.AC.C06?format=csv&lang=en',
    'ice_corp_tr': FRED + 'BAMLCC0A0CMTRIV',
    'ice_bbb_tr': FRED + 'BAMLCC0A4CBBBTRIV',
    'dbaa': FRED + 'DBAA',
    'baa': FRED + 'BAA',
    'nareit_xls': 'https://www.reit.com/sites/default/files/returns/MonthlyHistoricalReturns.xls',
    'nareit_xlsx': 'https://www.reit.com/sites/default/files/returns/MonthlyHistoricalReturns.xlsx',
}
out = Path('probe'); out.mkdir(exist_ok=True)
for k, url in C.items():
    try:
        r = urlopen(Request(url, headers={'User-Agent': 'RiskPath research (github.com/Caydenwan)'}), timeout=90)
        b = r.read(); (out / k).write_bytes(b)
        print(f'=== {k} OK {len(b)} bytes {r.headers.get("Content-Type")}')
        if b[:2] == b'PK':
            z = zipfile.ZipFile(io.BytesIO(b)); print('zip:', z.namelist()[:10])
            t = z.read(z.namelist()[0]).decode('latin-1').splitlines()
            print('\n'.join(t[:25])); print('...'); 
            heads = [i for i, l in enumerate(t) if l.strip() and not l.strip()[0].isdigit()]
            print('non-numeric lines:', len(heads)); print('\n'.join(t[i] for i in heads[:80]))
            print('tail:', '\n'.join(t[-3:]))
        else:
            t = b.decode('utf-8', 'replace').splitlines(); print('\n'.join(t[:8])); print('tail:', '\n'.join(t[-3:]))
    except Exception as e:
        print(f'=== {k} FAIL {e!r}')
