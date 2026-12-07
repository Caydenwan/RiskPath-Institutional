"""Series and statistics for the RiskPath factsheet and paper, from the repository's data only."""
from __future__ import annotations
import json
import sys
from pathlib import Path
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'riskpath_quant'))
import asset_model as am                       # noqa: E402
from asset_research import CHOSEN, START, CRISES, window_drawdown  # noqa: E402

H = pd.read_csv(ROOT / 'riskpath_quant' / 'data' / 'asset_history.csv', index_col=0, parse_dates=True)
SITE = json.loads((ROOT / 'web' / 'data' / 'site.json').read_text())
RESEARCH = json.loads((ROOT / 'riskpath_quant' / 'long_history_outputs' / 'v3_research.json').read_text())
ROBUST = json.loads((ROOT / 'riskpath_quant' / 'long_history_outputs' / 'v3_robustness.json').read_text())
GRID = pd.read_csv(ROOT / 'riskpath_quant' / 'long_history_outputs' / 'v3_design_grid.csv')
P = am.Params(**CHOSEN)
CASH = H['CASH']


def series(level: int) -> tuple[pd.DataFrame, pd.Series]:
    m = am.run(H, level, P, start=START)
    b = am.bench_returns(H, level).loc[m.index]
    return m, b


def ann(r: pd.Series) -> float:
    return float((1 + r).prod() ** (12 / len(r)) - 1)


def stats(r: pd.Series) -> dict:
    return am.stats(r, CASH)


def periods(m: pd.Series, b: pd.Series) -> list[dict]:
    end = m.index[-1]
    rows = []
    for label, months in [('1 year', 12), ('3 years', 36), ('5 years', 60), ('10 years', 120), ('20 years', 240)]:
        rows.append({'label': label, 'm': ann(m.iloc[-months:]), 'b': ann(b.iloc[-months:])})
    rows.append({'label': 'Holdout, since Jan 2000', 'm': ann(m.loc['2000-01-31':]), 'b': ann(b.loc['2000-01-31':])})
    rows.append({'label': f'Full record, since {m.index[0]:%b %Y}', 'm': ann(m), 'b': ann(b)})
    return rows


def capture(m: pd.Series, b: pd.Series) -> dict:
    up, dn = b > 0, b < 0
    beta = float(np.cov(m, b)[0, 1] / b.var())
    return {'up': float(m[up].mean() / b[up].mean()), 'down': float(m[dn].mean() / b[dn].mean()),
            'beta': beta, 'corr': float(np.corrcoef(m, b)[0, 1]), 'pos_months': float((m > 0).mean()),
            'te': float((m - b).std() * 12 ** .5)}


def calendar(m: pd.Series, b: pd.Series, years: int = 15) -> pd.DataFrame:
    y = pd.DataFrame({'m': (1 + m).groupby(m.index.year).prod() - 1, 'b': (1 + b).groupby(b.index.year).prod() - 1})
    return y.tail(years)


def crises(m: pd.Series, b: pd.Series) -> list[dict]:
    return [{'name': k, 'm': window_drawdown(m, *v), 'b': window_drawdown(b, *v)} for k, v in CRISES.items()]
