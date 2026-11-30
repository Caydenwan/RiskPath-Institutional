import numpy as np
import pandas as pd
import pytest

from long_history_data import (FUNDS, build_proxies, economic_phases, parse_fred_monthly, g_fund_proxy, month_end_values, par_bond_returns,
                               parse_french_monthly, parse_fred, splice, validate_proxies)

FACTORS = """This file was created using the 202609 CRSP database.
The 1-month TBill return is from Ibbotson and Associates Inc.

,Mkt-RF,SMB,HML,RF
199006,    1.00,   0.10,  -0.20,    0.50
199007,   -2.00,   0.30,   0.40,    0.60
199008,    3.00, -99.99,   0.10,    0.40

 Annual Factors: January-December
,Mkt-RF,SMB,HML,RF
  1991,   20.00,   1.00,   2.00,   5.00
"""

SIZE = """This file was created by CMPT_ME_RETS using the 202609 CRSP database.
  Value Weight Returns -- Monthly
,<= 0,Lo 30,Med 40,Hi 30,Lo 20
199006,-99.99,   2.00,   4.00,   1.00,   2.00
199007,-99.99,   -1.00,  1.00,   0.00,  -1.00
199008,-99.99,   0.00,   2.00,   3.00,   0.00

  Equal Weight Returns -- Monthly
,<= 0,Lo 30,Med 40,Hi 30,Lo 20
199006,-99.99,   9.00,   9.00,   9.00,   9.00
"""


def fred(values, name):
    rows = '\n'.join(f'{d},{v}' for d, v in values)
    return f'observation_date,{name}\n{rows}\n'


def test_french_parser_reads_first_monthly_table_in_decimals():
    f = parse_french_monthly(FACTORS)
    assert list(f.columns) == ['Mkt-RF', 'SMB', 'HML', 'RF']
    assert len(f) == 3                                     # annual table ignored
    assert f.index[0] == pd.Timestamp('1990-06-30')
    assert f.loc['1990-07-31', 'Mkt-RF'] == pytest.approx(-0.02)
    assert np.isnan(f.loc['1990-08-31', 'SMB'])           # -99.99 missing code


def test_french_parser_handles_titled_portfolio_sections():
    s = parse_french_monthly(SIZE)
    assert len(s) == 3                                     # equal-weight section ignored
    assert s.loc['1990-06-30', 'Med 40'] == pytest.approx(0.04)


def test_fred_parser_skips_missing_and_accepts_old_header():
    text = 'DATE,DGS7\n1990-06-01,8.00\n1990-06-04,.\n1990-06-29,8.10\n'
    y = parse_fred(text)
    assert len(y) == 2 and y.iloc[-1] == pytest.approx(0.081)
    m = month_end_values(y)
    assert m.index[0] == pd.Timestamp('1990-06-30') and m.iloc[0] == pytest.approx(0.081)


def test_par_bond_at_constant_yield_earns_the_coupon():
    y = pd.Series([0.05] * 4, index=pd.date_range('2000-01-31', periods=4, freq='ME'))
    r = par_bond_returns(y, 7.0)
    assert np.allclose(r, 0.05 / 12, atol=1e-12)


def test_par_bond_loses_about_duration_times_yield_change():
    y = pd.Series([0.05, 0.06], index=pd.date_range('2000-01-31', periods=2, freq='ME'))
    r = par_bond_returns(y, 7.0).iloc[0]
    # 7Y par bond at 5% has modified duration near 5.8; a +100 bp move loses about 5.6% after coupon.
    assert -0.060 < r < -0.050


def test_g_fund_proxy_uses_prior_month_rate_without_price_risk():
    idx = pd.date_range('2000-01-31', periods=3, freq='ME')
    g = g_fund_proxy(pd.Series([0.04, 0.05, 0.09], idx), pd.Series([0.06, 0.07, 0.01], idx))
    assert list(g.index) == list(idx[1:])
    assert g.iloc[0] == pytest.approx(0.05 / 12) and g.iloc[1] == pytest.approx(0.06 / 12)


def test_build_proxies_combines_sources_on_common_months():
    days = [('1990-05-31', 8.0), ('1990-06-29', 8.0), ('1990-07-31', 8.2), ('1990-08-31', 8.1)]
    texts = {'us_factors': FACTORS, 'developed_ex_us': FACTORS, 'size_portfolios': SIZE,
             'DGS5': fred(days, 'DGS5'), 'DGS7': fred(days, 'DGS7'), 'DGS10': fred(days, 'DGS10')}
    p = build_proxies(texts)
    assert list(p.columns) == FUNDS + ['TBILL']
    assert p.index[0] == pd.Timestamp('1990-06-30')
    assert p.loc['1990-07-31', 'TSP_C'] == pytest.approx(-0.02 + 0.006)
    assert p.loc['1990-06-30', 'TSP_S'] == pytest.approx(0.5 * 0.04 + 0.5 * 0.02)
    assert p.loc['1990-06-30', 'TSP_G'] == pytest.approx(0.08 / 12)


def test_validation_and_splice():
    idx = pd.date_range('2019-10-31', periods=6, freq='ME')
    rng = np.random.default_rng(0)
    proxies = pd.DataFrame(rng.normal(0, .02, (6, 5)), idx, FUNDS)
    proxies['TBILL'] = 0.001
    actual = proxies[FUNDS].iloc[2:5] * 1.0
    v = validate_proxies(proxies, actual)
    assert np.allclose(v.correlation, 1) and np.allclose(v.tracking_error_ann, 0)
    actual.iloc[0, 0] = 0.123
    s = splice(proxies, actual, idx[-1])
    assert s.loc[idx[2], 'TSP_G'] == pytest.approx(0.123)
    assert list(s.source) == ['proxy'] * 2 + ['tsp_published'] * 3 + ['proxy']
    with pytest.raises(ValueError):
        splice(proxies.drop(idx[1]), actual, idx[-1])


def test_economic_phases_flags():
    idx = pd.date_range('2000-01-31', periods=24, freq='ME')
    usrec = pd.Series([0] * 12 + [1] * 6 + [0] * 6, idx)
    cpi = pd.Series(np.r_[np.full(12, 100.), np.full(12, 105.)], idx)          # +5% a year later
    ff = pd.Series(np.r_[np.full(12, 2.), np.full(12, 0.5)], idx)               # -1.5 points
    stocks = pd.Series(np.r_[np.zeros(12), [-.1, -.1, -.05], np.zeros(9)], idx)
    ph = economic_phases(usrec, cpi, ff, stocks)
    assert ph.recession.sum() == 6 and (ph.expansion == ~ph.recession).all()
    assert ph.high_inflation.iloc[12:].all() and not ph.high_inflation.iloc[:12].any()
    assert ph.falling_rates.iloc[12:].all() and not ph.rising_rates.any()
    assert ph.bear_market.iloc[14] and not ph.bear_market.iloc[12]          # -10%, then -19%, then about -23%


def test_fred_monthly_parser_month_end():
    s = parse_fred_monthly('observation_date,USREC\n2020-03-01,1\n2020-04-01,1\n')
    assert s.index[0] == pd.Timestamp('2020-03-31') and s.iloc[1] == 1
