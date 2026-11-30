import numpy as np
import pandas as pd
from factor_analytics import factor_analytics
from public_research import ASSETS
from institutional import simulate

def public_sample():
    rng=np.random.default_rng(7)
    x=rng.normal(.005,.025,(72,5))
    x[:,0]=rng.normal(.002,.0001,72)
    return pd.DataFrame(x,index=pd.date_range('2020-01-31',periods=72,freq='ME'),columns=ASSETS)

def test_exact_market_exposure_and_attribution():
    r=public_sample()
    out=factor_analytics(r,[.4,0,.6,0,0],'auto',True)
    assert out['available']
    np.testing.assert_allclose([f['beta'] for f in out['factors']],[.6,0,0,0],atol=1e-10)
    assert abs(out['r2']-1)<1e-10
    assert abs(out['total']-(out['cash_return']+out['intercept']+out['residual']+sum(f['contribution'] for f in out['factors'])))<1e-12

def test_cash_has_no_excess_variance():
    out=factor_analytics(public_sample(),[1,0,0,0,0],public=True)
    assert out['available'] and out['r2'] is None
    np.testing.assert_allclose([f['beta'] for f in out['factors']],0,atol=1e-12)

def test_collinearity_explicitly_unavailable():
    r=public_sample()
    r['TSP_S']=r['TSP_C']
    out=factor_analytics(r,[.4,0,.6,0,0],public=True)
    assert not out['available']

def test_advanced_attribution_reconciles():
    r,_=simulate(months=70)
    w=np.full(len(r.columns),1/len(r.columns))
    out=factor_analytics(r,w)
    assert out['available'] and len(out['factors'])==6
    assert abs(out['total']-(out['cash_return']+out['intercept']+out['residual']+sum(f['contribution'] for f in out['factors'])))<1e-12
