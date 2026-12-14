"""Tests for the institutional lab (inst_model.py)."""
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

import inst_model as M

HAVE_DATA = (Path(__file__).resolve().parent / 'data' / 'inst_prices.csv').exists()


def _toy(T=60, seed=0):
    rng = np.random.default_rng(seed)
    idx = pd.date_range('2000-01-31', periods=T, freq='ME')
    h = pd.DataFrame(rng.normal(0.005, 0.03, (T, 3)), index=idx, columns=['A', 'B', 'C'])
    return h


def test_style_weights_recover_a_known_mix():
    h = _toy(120)
    fund = 0.5 * h['A'] + 0.3 * h['B'] + 0.2 * h['C']
    sw = M.style_weights(fund, h, sleeves=['A', 'B', 'C'])
    assert sw['weights'] == pytest.approx({'A': .5, 'B': .3, 'C': .2}, abs=1e-3)
    assert sw['r2'] > 0.999


def test_style_weights_are_long_only_and_sum_to_one():
    h = _toy(120, seed=3)
    fund = 1.4 * h['A'] - 0.4 * h['B']          # not reachable long-only
    w = M.style_weights(fund, h, sleeves=['A', 'B', 'C'])['weights']
    assert min(w.values()) >= -1e-9 and sum(w.values()) == pytest.approx(1, abs=1e-3)


def test_fixed_mix_fill_hands_weight_to_substitute():
    h = _toy(24)
    h.loc[h.index[:12], 'C'] = np.nan
    r = M.fixed_mix(h, {'A': .5, 'C': .5}, fill={'C': 'B'})
    first = h.iloc[0]
    assert r.iloc[0] == pytest.approx(.5 * first['A'] + .5 * first['B'])
    assert r.notna().all()


def test_final_weights_never_borrow():
    cov = np.diag([0.02, 0.04, 0.0025, 0.0025, 0, 0, 0, 0, 0, 0, 0, 0, 0]) + 1e-6 * np.eye(13)
    anchor = np.zeros(13)
    anchor[[0, 2]] = [.5, .5]
    for budget in (0.02, 0.08, 0.2, 0.5):
        w = M.final_weights(cov, anchor, budget)
        assert (w >= -1e-12).all() and w.sum() <= 1 + 1e-9


def test_final_weights_scale_down_into_cash():
    cov = np.eye(13) * 0.04
    anchor = np.zeros(13)
    anchor[0] = 1.0
    w = M.final_weights(cov, anchor, 0.10)
    assert w[0] == pytest.approx(0.5) and w.sum() == pytest.approx(0.5)


@pytest.mark.skipif(not HAVE_DATA, reason='needs data/inst_prices.csv')
def test_no_look_ahead():
    """Weights set at month t must not change when later months are removed."""
    h, _ = M.load()
    p = M.Params(3, '12-1', 'yale')
    cut = h.index.get_loc(pd.Timestamp('2015-06-30'))
    full = M.run(h, 0.09, p, start='2014-01-31')
    part = M.run(h.iloc[:cut + 1], 0.09, p, start='2014-01-31')
    a = full.loc[part.index, M.ASSETS].to_numpy()
    assert np.allclose(a, part[M.ASSETS].to_numpy(), atol=1e-10)


@pytest.mark.skipif(not HAVE_DATA, reason='needs data/inst_prices.csv')
def test_lab_window_has_every_sleeve_but_commodities_from_the_start():
    h, funds = M.load()
    lab = h.loc[M.LAB_START:]
    missing = lab[M.ASSETS + ['US_TOTAL', 'CASH']].isna().sum()
    assert set(missing[missing > 0].index) <= {'CMDTY'}
    assert lab['CMDTY'].first_valid_index() == pd.Timestamp('2002-08-31')
    assert funds['AOR'].first_valid_index() <= pd.Timestamp(M.BLACKROCK_REAL_START)


@pytest.mark.skipif(not HAVE_DATA, reason='needs data/inst_prices.csv')
def test_a_new_sleeve_never_blanks_the_forecast():
    """Once the lab starts, every month has a risk forecast (TIPS and commodities join mid-way)."""
    h, _ = M.load()
    for p in (M.Params(3, '12-1', 'yale'), M.Params(6, '12-1', 'parity')):
        prep = M.Prepared(h, p)
        first = h.index.searchsorted(pd.Timestamp(M.LAB_START)) - 1
        assert all(prep.cov[t] is not None for t in range(first, len(h)))
