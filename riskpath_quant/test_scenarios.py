import numpy as np
import pandas as pd
import pytest

from scenarios import SCENARIOS, phase_runs, phase_table, scenario_paths, simulate

IDX = pd.date_range('2000-01-31', periods=120, freq='ME')


def phases():
    flags = np.zeros(120, bool)
    flags[30:40] = True
    flags[80:83] = True
    df = pd.DataFrame({k: flags for k in ('recession', 'high_inflation', 'rising_rates', 'falling_rates', 'bear_market')}, index=IDX)
    df['expansion'] = ~flags
    return df


def returns():
    rng = np.random.default_rng(0)
    x = rng.normal(.006, .03, (120, 5))
    x[:, 0] = .003
    x[30:40, 2:] -= .04                                  # stocks fall in the phase months
    return pd.DataFrame(x, IDX, ['TSP_G', 'TSP_F', 'TSP_C', 'TSP_S', 'TSP_I'])


def test_phase_runs():
    assert phase_runs(np.array([0, 1, 1, 0, 1], bool)) == [(1, 3), (4, 5)]
    assert phase_runs(np.array([1, 1], bool)) == [(0, 2)]


def test_scenario_head_comes_only_from_phase_months():
    ids = scenario_paths(120, phases(), 'recession', 60, 200, seed=1)
    k = SCENARIOS['recession'][2]
    head = ids[:, :k].ravel()
    assert np.isin(head, list(range(30, 40)) + [80, 81, 82]).all()
    assert ids.shape == (200, 60)


def test_bad_start_lowers_outcomes():
    w = np.array([0, 0, .6, .2, .2])
    base = simulate(returns(), phases(), w, 10000, 0, 5, 'history', paths=2000)
    bad = simulate(returns(), phases(), w, 10000, 0, 5, 'recession', paths=2000)
    assert bad['median'] < base['median'] and bad['median_max_fall'] > base['median_max_fall']


def test_phase_table_counts_and_mix():
    t = phase_table(returns(), phases(), {'TSP_G': .5, 'TSP_F': 0, 'TSP_C': .5, 'TSP_S': 0, 'TSP_I': 0})
    assert t['mix']['recession']['months'] == 13 and t['mix']['all']['months'] == 120
    assert t['TSP_C']['recession']['return'] < t['TSP_C']['expansion']['return']


def test_simulate_is_deterministic():
    w = np.array([.5, 0, .5, 0, 0])
    assert simulate(returns(), phases(), w, 1000, 10, 3) == simulate(returns(), phases(), w, 1000, 10, 3)
