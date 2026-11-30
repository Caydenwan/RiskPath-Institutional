"""Tests for the 28-ETF pipeline: backfill, allocation guard rails, wealth tables. Synthetic data only."""
import numpy as np
import pandas as pd
import pytest

from backfill import FACTOR_MAP, backfill, fit
from estimation import black_litterman
from etf_model import CAPS, allocate, level_reference, market_reference, sleeve_bounds
from etf_site import clean, wealth_tables
from institutional import ASSETS, G


def synthetic(seed=0, start='1990-07-31', end='2026-09-30'):
    rng = np.random.default_rng(seed)
    idx = pd.date_range(start, end, freq='ME')
    names = sorted({c for v in FACTOR_MAP.values() for c in v})
    f = pd.DataFrame(rng.normal(0, .03, (len(idx), len(names))), idx, names)
    f['RF'] = .002
    betas = {t: {c: rng.uniform(.3, 1.2) for c in FACTOR_MAP[t]} for t in ASSETS}
    etf = pd.DataFrame({t: f['RF'] + sum(b * f[c] for c, b in betas[t].items()) + rng.normal(0, .005, len(idx)) for t in ASSETS})
    launch = {t: idx[60 + 7 * i] for i, t in enumerate(ASSETS)}
    for t in ASSETS:
        etf.loc[:launch[t] - pd.offsets.MonthEnd(1), t] = np.nan
    return etf, f, betas, launch


def test_fit_recovers_betas():
    etf, f, betas, _ = synthetic()
    t = 'LQD'
    real = etf[t].dropna().index
    out = fit(etf.loc[real, t] - f.loc[real, 'RF'], f.loc[real, FACTOR_MAP[t]])
    for c, b in betas[t].items():
        assert out['betas'][c] == pytest.approx(b, abs=.03)
    assert out['r2'] > .9


def test_backfill_keeps_real_months_and_fills_the_rest():
    etf, f, _, launch = synthetic()
    full, flags, table = backfill(etf, f)
    assert not full.isna().any().any()
    real = etf.notna().reindex(full.index, fill_value=False)
    pd.testing.assert_frame_equal(full[real].dropna(how='all'), etf.reindex(full.index)[real].dropna(how='all'))
    assert (flags == ~real).all().all()
    assert table.loc['VTI', 'real_start'] == launch['VTI'].strftime('%Y-%m')


def test_backfilled_months_are_as_noisy_as_real_ones():
    etf, f, _, _ = synthetic(1)
    full, flags, _ = backfill(etf, f)
    t = 'BIZD'
    assert full.loc[flags[t], t].std() == pytest.approx(full.loc[~flags[t], t].std(), rel=.25)


def test_black_litterman_zero_view_weight_is_the_prior():
    rng = np.random.default_rng(2)
    x = rng.normal(.005, .04, (120, len(ASSETS)))
    s = np.cov(x, rowvar=False) * 12
    w = market_reference()
    mu = black_litterman(x, s, w, cash=0, view_weight=0)
    prior = 2.5 * s @ w
    assert np.allclose(mu[1:] - mu[0], (prior - prior[0])[1:])


@pytest.mark.parametrize('level', [0, 30, 50, 70, 100])
def test_allocation_respects_guard_rails(level):
    rng = np.random.default_rng(level)
    r = pd.DataFrame(rng.normal(.006, .04, (240, len(ASSETS))), pd.date_range('2000-01-31', periods=240, freq='ME'), ASSETS)
    r['BIL'] = .002
    for vw in (0.0, 1.0):
        w = allocate(r, level, vw)
        lo, hi = sleeve_bounds(level)
        assert w.sum() == pytest.approx(1)
        assert np.all(w >= -1e-9) and np.all(w <= CAPS + 1e-6)
        assert np.all(G @ w >= lo - 1e-6) and np.all(G @ w <= hi + 1e-6)


def test_references_sum_to_one_and_stocks_rise_with_level():
    stocks = [(G @ level_reference(lv))[1] for lv in range(0, 101, 10)]
    assert all(b > a for a, b in zip(stocks, stocks[1:]))
    assert market_reference().sum() == pytest.approx(1)


def test_clean_drops_small_positions_and_sums_to_one():
    w = np.zeros(len(ASSETS)); w[:5] = [.5, .3, .15, .04, .01]
    c = clean(w)
    assert c.sum() == pytest.approx(1) and c[4] == 0 and c[3] > 0


def test_wealth_tables_match_brute_force():
    rng = np.random.default_rng(4)
    g = rng.normal(.005, .03, (3, 36))
    a, b, fall = wealth_tables(g, 3)
    for p in range(3):
        nav, saved, peak, worst = 1., 0., 1., 0.
        for m in range(36):
            nav *= 1 + g[p, m]
            saved = (saved + 1) * (1 + g[p, m])
            peak = max(peak, nav); worst = min(worst, nav / peak - 1)
            if m % 12 == 11:
                y = m // 12
                assert a[y, p] == pytest.approx(nav) and b[y, p] == pytest.approx(saved)
                assert fall[y, p] == np.minimum(np.round(-worst * 200), 255)
