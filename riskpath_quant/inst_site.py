"""Website data for the institutional lab: web/data/lab.json (reads inst_research.json, reruns returns).

    python inst_site.py
"""
from __future__ import annotations

import json
from pathlib import Path

import pandas as pd

import inst_model as M
from inst_research import CHOSEN, CRISES, PERIODS

ROOT = Path(__file__).resolve().parents[1]
RES = Path(__file__).resolve().parent / 'long_history_outputs' / 'inst_research.json'
DESIGN = Path(__file__).resolve().parent / 'long_history_outputs' / 'inst_design.json'
OUT = ROOT / 'web' / 'data' / 'lab.json'

ROWS = [   # display rows: (key, label, sleeves)
    ('us', 'US stocks', ['US_L', 'US_M', 'US_S', 'US_TOTAL']),
    ('nonus', 'Non-US stocks', ['DEV', 'EM', 'INTL_TOTAL']),
    ('agg', 'US bonds', ['AGG']),
    ('intlb', 'Non-US bonds', ['INTLB']),
    ('tips', 'TIPS', ['TIPS']),
    ('reit', 'REITs', ['REIT']),
    ('ltt', 'Long Treasuries', ['LTT']),
    ('itt', 'Intermediate Treasuries', ['ITT']),
    ('cmdty', 'Commodities', ['CMDTY']),
    ('gold', 'Gold', ['GOLD']),
    ('cash', 'Cash (T-bills)', ['CASH']),
]
VANGUARD_W = {20: (.12, .08, .56, .24), 40: (.24, .16, .42, .18), 60: (.36, .24, .28, .12), 80: (.48, .32, .14, .06)}


def rows_of(w: dict) -> dict:
    return {k: round(sum(w.get(s, 0) or 0 for s in ss), 4) for k, _, ss in ROWS}


def r6(x):
    return None if pd.isna(x) else round(float(x), 6)


def main() -> None:
    res = json.loads(RES.read_text())
    des = json.loads(DESIGN.read_text())
    h, funds = M.load()
    p = M.Params(**CHOSEN)
    prep = M.Prepared(h, p)
    ours = {tv: M.run(h, tv, p, prep) for tv in M.TARGETS}
    pts, notes = M.institutions(h, funds)
    idx = h.loc[M.LAB_START:].index
    style = notes['blackrock_style']

    inst = []
    for t, eq in M.BLACKROCK.items():
        inst.append({'id': f'blackrock_{eq}', 'group': 'blackrock', 'ticker': t, 'equity': eq,
                     'name': f'BlackRock {t} ({eq}/{100 - eq})', 'kind': 'real fund from 2008-12, reconstruction before',
                     'holdings': rows_of(style[t]['weights']), 'holdings_note': 'estimated from the fund\'s returns (style analysis)',
                     'style': style[t]})
    for t, eq in M.VANGUARD.items():
        us, nonus, agg, intlb = VANGUARD_W[eq]
        inst.append({'id': f'vanguard_{eq}', 'group': 'vanguard', 'ticker': t, 'equity': eq,
                     'name': f'Vanguard {t} ({eq}/{100 - eq})', 'kind': 'real fund',
                     'holdings': rows_of({'US_TOTAL': us, 'INTL_TOTAL': nonus, 'AGG': agg, 'INTLB': intlb}),
                     'holdings_note': 'published target weights'})
    inst.append({'id': 'yale', 'group': 'yale', 'ticker': 'Yale-style', 'equity': 70, 'name': 'Yale-style endowment',
                 'kind': 'public recipe, rebuilt from index funds', 'holdings': rows_of(M.YALE),
                 'holdings_note': 'Swensen, Unconventional Success (2005)'})
    inst.append({'id': 'all_weather', 'group': 'all_weather', 'ticker': 'All Weather-style', 'equity': 30,
                 'name': 'All Weather-style', 'kind': 'public approximation, rebuilt from index funds',
                 'holdings': rows_of(M.ALL_WEATHER), 'holdings_note': 'public version (Robbins 2014), not Bridgewater\'s fund'})
    inst.append({'id': 'us_6040', 'group': 'us_6040', 'ticker': '60/40', 'equity': 60, 'name': 'US 60/40',
                 'kind': 'rebuilt from index funds', 'holdings': rows_of(M.US_6040), 'holdings_note': 'VTSMX 60%, VBMFX 40%'})

    tg = [f'{int(round(tv * 100))}' for tv in M.TARGETS]
    out = {
        'meta': {'last': str(h.index[-1].date()), 'first': str(idx[0].date()), 'chosen': CHOSEN, 'chosen_label': p.label(),
                 'name': 'Endowment Trend', 'protocol': 'docs/institutional_protocol.md'},
        'periods': {k: [str(pd.Timestamp(lo).date()), str(pd.Timestamp(hi).date()) if hi else str(h.index[-1].date())] for k, (lo, hi) in PERIODS.items()},
        'rows': [[k, label] for k, label, _ in ROWS],
        'sleeves': {s: {'fund': f, 'label': lab} for s, (f, lab) in M.SLEEVES.items()},
        'targets': tg,
        'institutions': inst,
        'stats': res['periods'],
        'crises': {c: {'window': list(CRISES[c]), **v} for c, v in res['crises'].items()},
        'ours_now': {t: {'rows': rows_of(w), 'sleeves': {a: round(w[a], 4) for a in M.ASSETS + ['CASH']}, 'trend_on': w['trend_on']}
                     for t, w in res['weights_now'].items()},
        'ours_avg': {per: {t: rows_of(w) for t, w in v.items()} for per, v in res['average_weights'].items()},
        'variants': [{'label': v['label'], 'chosen': v['chosen'],
                      'periods': {per: {t: [s['vol'], s['cagr'], s['sharpe'], s['max_drawdown']] for t, s in x.items()}
                                  for per, x in v['periods'].items()}} for v in res['variants']],
        'design': {'scores': [{'label': v['label'], 'score': round(v['score'], 4)} for v in des['variants']],
                   'pbo': round(des['pbo_8pct']['pbo'], 3), 'dsr': round(des['dsr_8pct']['dsr'], 3)},
        'dates': [str(d.date()) for d in idx],
        'returns': {**{f'ours_{t}': [r6(x) for x in ours[tv]['ret'].reindex(idx)] for t, tv in zip(tg, M.TARGETS)},
                    **{k: [r6(x) for x in r.reindex(idx)] for k, r in pts.items()}},
        'cash': [r6(x) for x in h['CASH'].reindex(idx)],
    }
    OUT.write_text(json.dumps(out, separators=(',', ':')))
    print(OUT, OUT.stat().st_size)


if __name__ == '__main__':
    main()
