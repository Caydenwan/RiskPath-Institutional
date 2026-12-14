"""Tests for the v3 model: no look-ahead, valid weights, risk budget respected, benchmark identity."""
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

import asset_model as am

DATA = Path(__file__).resolve().parent / 'data' / 'asset_history.csv'


def synthetic(n=200, seed=0) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    idx = pd.date_range('1980-01-31', periods=n, freq='ME')
    eq = rng.normal(.007, .045, n)
    t10 = rng.normal(.004, .02, n)
    h = pd.DataFrame({'CASH': .003, 'EQ': eq, 'T10': t10}, index=idx)
    for a, v in (('EQ', .15), ('T10', .07)):
        h[f'VOL1m_{a}'] = v * rng.uniform(.6, 1.6, n)
        h[f'VOL3m_{a}'] = v * rng.uniform(.7, 1.4, n)
    h['CORR3m_EQ_T10'] = rng.uniform(-.4, .4, n)
    return h


@pytest.mark.parametrize('tilt', [0.0, 0.2])
def test_weights_are_long_only_and_fully_invested(tilt):
    h = synthetic()
    out = am.run(h, 60, am.Params(trend='tsmom12', vol='blend', tilt=tilt))
    w = out[['EQ', 'T10', 'CASH']]
    assert (w >= -1e-12).all().all()
    assert np.allclose(w.sum(axis=1), 1)
    assert (out[['EQ', 'T10']].sum(axis=1) <= 1 + 1e-12).all()


def test_default_params_are_the_chosen_model():
    from asset_research import CHOSEN
    assert am.Params() == am.Params(**CHOSEN)


def test_no_look_ahead():
    """Changing the last month's data must not change any earlier decision."""
    h = synthetic()
    p = am.Params(trend='tsmom12', vol='blend')
    a = am.run(h, 60, p)
    h2 = h.copy()
    h2.iloc[-1, h2.columns.get_loc('EQ')] = -.5
    h2.iloc[-1, h2.columns.get_loc('VOL1m_EQ')] = 2.
    b = am.run(h2, 60, p)
    pd.testing.assert_frame_equal(a[['EQ', 'T10']], b[['EQ', 'T10']])


def test_no_rules_equals_benchmark_weights():
    h = synthetic()
    out = am.run(h, 40, am.Params(trend='none', vol='none'))
    assert np.allclose(out['EQ'], .4) and np.allclose(out['T10'], .6)


def test_spend_budget_respects_target():
    for level in am.LEVELS:
        w = am.spend_budget(level, .08, np.array([1., 1.]), .16, .07, .2, 0.)
        vol = am.portfolio_vol(w[0], w[1], .16, .07, .2)
        assert vol <= .08 + 1e-9
        assert w.sum() <= 1 + 1e-12 and (w >= 0).all()


def test_trend_off_moves_weight_to_cash():
    w = am.spend_budget(60, .5, np.array([0., 1.]), .16, .07, .2, 0.)
    assert w[0] == 0 and np.isclose(w[1], 1.)
    w = am.spend_budget(60, .5, np.array([0., 0.]), .16, .07, .2, 0.)
    assert w.sum() == 0


@pytest.mark.skipif(not DATA.exists(), reason='asset history not built')
def test_real_history_is_complete_and_monthly():
    h = pd.read_csv(DATA, index_col=0, parse_dates=True)
    core = h[['CASH', 'EQ', 'T5', 'T10', 'T20']]
    assert core.notna().all().all()
    months = h.index.to_period('M')
    assert (months[1:].asi8 - months[:-1].asi8 == 1).all()
    assert h.index[0] <= pd.Timestamp('1962-03-31')
    assert (h['VOL1m_EQ'].dropna() > 0).all()


def test_drawdown_counts_a_loss_in_the_first_month():
    import numpy as np
    import pandas as pd
    from asset_model import stats
    from asset_research import max_drawdown
    r = pd.Series([-0.2, 0.1], index=pd.date_range('2000-01-31', periods=2, freq='ME'))
    assert max_drawdown(r.to_numpy()) == np.float64(-0.2) or abs(max_drawdown(r.to_numpy()) + 0.2) < 1e-12
    assert abs(stats(r, r * 0)['max_drawdown'] + 0.2) < 1e-12
