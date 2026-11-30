"""Economic phases and data-driven scenarios.

Phases (from economic_phases.csv): recession, expansion, high inflation, rising rates,
falling rates, stock bear market. A month can be in several.

1. phase_table: how a mix (and each fund) behaved in the months of each phase.
2. Scenarios: "what if the next stretch looks like past <phase> months, then history as
   usual". The first part of every simulated path is drawn only from real months of that
   phase, in runs of up to six consecutive months; the rest is drawn the normal way
   (six-month blocks, weighted toward recent windows). No made-up shock sizes.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from estimation import window_plan

PHASES = {
    'all': 'All months',
    'expansion': 'Expansion',
    'recession': 'Recession',
    'high_inflation': 'High inflation',
    'rising_rates': 'Rising rates',
    'falling_rates': 'Falling rates',
    'bear_market': 'Stock bear market',
}
# key: (label, phase, months at the start of the path drawn from that phase)
SCENARIOS = {
    'history': ('History as usual', None, 0),
    'recession': ('Starts with a recession (18 months)', 'recession', 18),
    'high_inflation': ('Starts with high inflation (3 years)', 'high_inflation', 36),
    'rising_rates': ('Starts with rising rates (2 years)', 'rising_rates', 24),
    'bear_market': ('Starts in a stock bear market (1 year)', 'bear_market', 12),
}
BLOCK = 6


def phase_table(r: pd.DataFrame, phases: pd.DataFrame, weights: dict | None = None) -> dict:
    """Annualized return, volatility, worst month and months per phase, for each fund and the mix."""
    series = {c: r[c] for c in r.columns}
    if weights is not None:
        w = np.array([weights[c] for c in r.columns])
        series = {'mix': pd.Series(r.to_numpy() @ w, index=r.index), **series}
    ph = phases.reindex(r.index)
    out = {}
    for name, x in series.items():
        row = {}
        for key in PHASES:
            mask = np.ones(len(x), bool) if key == 'all' else ph[key].fillna(False).astype(bool).to_numpy()
            v = x.to_numpy()[mask]
            row[key] = None if len(v) < 6 else {
                'months': int(len(v)), 'return': round(float(12 * v.mean()), 4),
                'vol': round(float(v.std(ddof=1) * np.sqrt(12)), 4), 'worst_month': round(float(v.min()), 4),
                'up_share': round(float((v > 0).mean()), 4)}
        out[name] = row
    return out


def phase_runs(flags: np.ndarray) -> list[tuple[int, int]]:
    """Contiguous [start, end) runs of True."""
    runs, start = [], None
    for i, f in enumerate(flags):
        if f and start is None:
            start = i
        if not f and start is not None:
            runs.append((start, i))
            start = None
    if start is not None:
        runs.append((start, len(flags)))
    return runs


def draw_phase_months(runs: list[tuple[int, int]], months: int, paths: int, rng: np.random.Generator) -> np.ndarray:
    """(paths, months) indices taken from phase runs in blocks of up to BLOCK consecutive months.

    A block starts at a random month of a run (runs weighted by length) and wraps around
    inside the run if it reaches the end, so every month drawn belongs to the phase.
    """
    a = np.array([x for x, _ in runs]); length = np.array([y - x for x, y in runs])
    n_blocks = int(np.ceil(months / BLOCK))
    pick = rng.choice(len(runs), size=(paths, n_blocks), p=length / length.sum())
    offset = (rng.random((paths, n_blocks)) * length[pick]).astype(int)
    steps = (offset[..., None] + np.arange(BLOCK)) % length[pick][..., None]
    return (a[pick][..., None] + steps).reshape(paths, -1)[:, :months]


def draw_normal_months(n_hist: int, months: int, paths: int, rng: np.random.Generator) -> np.ndarray:
    """(paths, months) indices: six-month blocks inside trailing windows weighted like the rest of the app."""
    windows, probs = window_plan(n_hist, 'auto')
    n_blocks = int(np.ceil(months / BLOCK))
    window = rng.choice(windows, size=(paths, n_blocks), p=probs)
    start = n_hist - window + (rng.random((paths, n_blocks)) * (window - BLOCK + 1)).astype(int)
    return (start[..., None] + np.arange(BLOCK)).reshape(paths, -1)[:, :months]


def scenario_paths(n_hist: int, phases: pd.DataFrame, scenario: str, months: int, paths: int, seed: int) -> np.ndarray:
    _, phase, k = SCENARIOS[scenario]
    rng = np.random.default_rng(seed)
    k = min(k, months) if phase else 0
    tail = draw_normal_months(n_hist, months - k, paths, rng) if months > k else np.empty((paths, 0), int)
    if not k:
        return tail
    runs = phase_runs(phases[phase].fillna(False).astype(bool).to_numpy())
    if not runs:
        raise ValueError(f'No {phase} months in the data')
    return np.concatenate([draw_phase_months(runs, k, paths, rng), tail], axis=1)


def simulate(r: pd.DataFrame, phases: pd.DataFrame, weights: np.ndarray, initial: float, monthly: float, years: int,
             scenario: str = 'history', goal: float | None = None, max_drawdown: float | None = None,
             cost_bps: float = 15, paths: int = 2000, seed: int = 3) -> dict:
    """Monthly rebalanced wealth paths under a scenario. Returns probabilities and percentiles."""
    x = r.to_numpy()
    months = 12 * years
    ids = scenario_paths(len(x), phases.reindex(r.index), scenario, months, paths, seed)
    w = np.asarray(weights, float) / np.sum(weights)
    cost = cost_bps / 10000
    wealth = np.full(paths, float(initial)) * (1 - cost)
    nav, peak, worst = np.ones(paths), np.ones(paths), np.zeros(paths)
    for t in range(months):
        ret = x[ids[:, t]]
        gross = ret @ w
        drift = (1 + ret) * w / (1 + gross)[:, None]
        turnover = np.abs(drift - w).sum(axis=1)
        growth = (1 + gross) * (1 - cost * turnover)
        wealth = wealth * growth + monthly * (1 - cost)
        nav *= growth
        peak = np.maximum(peak, nav)
        worst = np.maximum(worst, 1 - nav / peak)
    out = {'median': float(np.median(wealth)), 'p5': float(np.percentile(wealth, 5)), 'p95': float(np.percentile(wealth, 95)),
           'loss': float(np.mean(wealth < initial + monthly * months)), 'median_max_fall': float(np.median(worst))}
    if goal is not None:
        out['success'] = float(np.mean(wealth >= goal))
    if max_drawdown is not None:
        out['fall_breach'] = float(np.mean(worst >= max_drawdown))
    return out


def scenario_table(r, phases, weights, initial, monthly, years, goal=None, max_drawdown=None, cost_bps=15, paths=2000):
    return [{'key': k, 'label': SCENARIOS[k][0],
             **{a: round(b, 4) for a, b in simulate(r, phases, weights, initial, monthly, years, k, goal, max_drawdown,
                                                    cost_bps, paths).items()}}
            for k in SCENARIOS]
