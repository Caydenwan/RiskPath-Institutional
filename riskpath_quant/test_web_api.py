from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from public_research import ASSETS
from web_api import plan

DATA = Path(__file__).with_name('data') / 'long_history_returns.csv'
WEB_PY = Path(__file__).resolve().parents[1] / 'web' / 'py'


@pytest.fixture(scope='module')
def returns():
    return pd.read_csv(DATA, index_col=0, parse_dates=True)[ASSETS]


def test_default_plan_shape(returns):
    out = plan(returns, {})
    assert set(out) >= {'inputs', 'current', 'alternatives', 'weights', 'range', 'target_nominal'}
    assert sum(out['weights'].values()) == pytest.approx(1, abs=1e-6)
    r = out['range']
    assert len(r['p50']) == out['inputs']['years'] + 1
    assert np.all(np.array(r['p5']) <= np.array(r['p50'])) and np.all(np.array(r['p50']) <= np.array(r['p95']))
    assert 0 <= out['current']['success'] <= 1


def test_any_horizon_between_1_and_30(returns):
    out = plan(returns, {'years': 13})
    assert len(out['range']['p50']) == 14
    with pytest.raises(ValueError):
        plan(returns, {'years': 31})


def test_browser_engine_copies_match_sources():
    """web/py holds copies for Pyodide; they must match the tested modules."""
    manifest = (WEB_PY / 'manifest.json').read_text()
    import json
    for name in json.loads(manifest):
        assert (WEB_PY / name).read_text() == (Path(__file__).with_name(name)).read_text(), name
