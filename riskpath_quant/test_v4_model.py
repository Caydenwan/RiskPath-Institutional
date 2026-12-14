"""Checks on the v4 building blocks and on look-ahead."""
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from v4_model import ASSETS, Params, Prepared, erc, final_weights, hrp, run, trend_on, stress_corr

DATA = Path(__file__).resolve().parent / 'data'
H = pd.read_csv(DATA / 'v4_history.csv', index_col=0, parse_dates=True)
BH = pd.read_csv(DATA / 'asset_history.csv', index_col=0, parse_dates=True)


def random_cov(seed=0, n=5):
    rng = np.random.default_rng(seed)
    a = rng.normal(size=(n, n))
    v = rng.uniform(.05, .25, n)
    m = a @ a.T + n * np.eye(n)
    c = m / np.sqrt(np.outer(np.diag(m), np.diag(m)))
    return c * np.outer(v, v)


@pytest.mark.parametrize('seed', range(5))
def test_erc_equal_contributions(seed):
    c = random_cov(seed)
    w = erc(c)
    rc = w * (c @ w)
    assert w.sum() == pytest.approx(1) and (w > 0).all()
    assert np.allclose(rc / rc.sum(), 1 / len(w), atol=1e-6)


@pytest.mark.parametrize('seed', range(5))
def test_hrp_is_a_long_only_portfolio(seed):
    w = hrp(random_cov(seed))
    assert w.sum() == pytest.approx(1) and (w > 0).all()


@pytest.mark.parametrize('budget', [.02, .06, .10, .14, .30])
def test_final_weights_spend_budget_without_leverage(budget):
    c = random_cov(3)
    a = erc(c)
    w = final_weights(c, a, budget)
    vol = np.sqrt(w @ c @ w)
    assert (w >= -1e-12).all() and w.sum() <= 1 + 1e-9
    assert vol <= budget + 1e-6
    if np.sqrt(a @ c @ a) >= budget:
        assert vol == pytest.approx(budget, rel=1e-6)        # scaled anchor plus cash


def test_stress_floor_and_psd():
    c = random_cov(1)
    s = stress_corr(c)
    v = np.sqrt(np.diag(s))
    corr = s / np.outer(v, v)
    assert np.linalg.eigvalsh(s).min() > -1e-10
    assert np.allclose(v, np.sqrt(np.diag(c)))
    assert corr[ASSETS.index('EQ'), ASSETS.index('T10')] >= 0.29


def test_trend_skips_latest_month():
    on = pd.DataFrame(trend_on(H), index=H.index, columns=ASSETS)
    h2 = H.copy()
    h2.iloc[-1, h2.columns.get_loc('EQ')] = -0.5          # a crash in the latest month
    on2 = pd.DataFrame(trend_on(h2), index=H.index, columns=ASSETS)
    assert on.iloc[-1].equals(on2.iloc[-1])               # this month's signal does not use this month


def test_no_lookahead_in_walk_forward():
    p = Params(risk='slow', anchor='erc', stress=True, fragility=True)
    cut = '2010-06-30'
    full = run(H, 60, p, budget_history=BH)
    part = run(H.loc[:cut], 60, p, budget_history=BH.loc[:cut])
    pd.testing.assert_series_equal(full['ret'].loc[:cut], part['ret'], check_names=False)


def test_months_without_a_budget_are_not_reported_as_cash():
    """With only the v4 history (from 1975), the 36-month budget is not ready in 1977: skip, don't hold cash."""
    out = run(H, 60, Params())
    assert out.index[0] >= pd.Timestamp('1978-01-31')
    assert (out.loc[:'1980', 'CASH'] < 0.999).all()
