"""Temporary CI experiment: compare allocator variants walk-forward on the real ETF data."""
import numpy as np, pandas as pd
from institutional import ASSETS, G, GROUPS
from long_history_study import walk_forward
from engine import metrics
from personal import personal_allocate
from etf_model import allocate

r = pd.read_csv('private_data/etf_backfilled_returns.csv', index_col=0, parse_dates=True)[ASSETS]
cash = r['BIL']
def stats(net, turn):
    m = metrics(net.to_numpy(), turn.to_numpy(), cash.loc[net.index].to_numpy())
    return f"cagr {m['cagr']:.2%} vol {m['vol']:.2%} sharpe {m['sharpe']:.2f} mdd {m['max_drawdown']:.1%} turn {m['annual_turnover']:.2f}"
b = np.array([.6 if a == 'VTI' else .4 if a == 'IEF' else 0 for a in ASSETS])
n, t, _ = walk_forward(r, lambda tr, _: b, 0); print('60/40', stats(n, t))
g = np.array([.5 if a == 'VTI' else .2 if a=='VEA' else .3 if a == 'IEF' else 0 for a in ASSETS])
n, t, _ = walk_forward(r, lambda tr, _: g, 0); print('global 50/20/30', stats(n, t))
variants = {
    'old personal': lambda tr, lv: personal_allocate(tr, lv, 30, estimation='auto')[0],
    'bands vw=1': lambda tr, lv: allocate(tr, lv, 1.0),
    'bands vw=.25': lambda tr, lv: allocate(tr, lv, .25),
    'bands vw=0 (prior)': lambda tr, lv: allocate(tr, lv, 1e-6),
}
for name, f in variants.items():
    for lv in (30, 50, 70):
        n, t, w = walk_forward(r, f, lv)
        print(f'{name:20s} L{lv}', stats(n, t), 'stocks', f"{(w.to_numpy() @ G.T)[:, 1].mean():.0%}")
    w = f(r, 50); print('   now L50:', {a: round(v, 3) for a, v in zip(ASSETS, w) if v > .005})
