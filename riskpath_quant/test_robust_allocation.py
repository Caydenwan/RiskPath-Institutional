import numpy as np
from institutional import simulate
from personal import personal_allocate, robust_terms
from research import allocation_diagnostics


def test_robust_penalty_gradient_and_sample_size():
    w=np.array([.3,.7]); s=np.array([[.03,.01],[.01,.08]])
    prior=np.array([.6,.4]); value,gradient=robust_terms(w,s,60,prior=prior,turnover_penalty=.004)
    for i in range(2):
        e=np.eye(2)[i]*1e-6
        numeric=(robust_terms(w+e,s,60,prior=prior,turnover_penalty=.004)[0]-robust_terms(w-e,s,60,prior=prior,turnover_penalty=.004)[0])/2e-6
        assert np.isclose(gradient[i],numeric,rtol=1e-5)
    assert robust_terms(w,s,120)[0]<robust_terms(w,s,60)[0]


def test_sensitivity_reproducible_and_risk_reconciles():
    r,_=simulate(months=70)
    w,_=personal_allocate(r,80,10,'auto')
    p=dict(profile='personal',risk_score=80,years=10,lookback='auto')
    a=allocation_diagnostics(r,p,w);b=allocation_diagnostics(r,p,w)
    assert a==b and a['successful']>=24
    np.testing.assert_allclose(sum(a['asset_risk']),1)
    assert 1<=a['effective_holdings']<=28+1e-8
    assert np.all(np.array(a['low'])<=a['median']) and np.all(np.array(a['median'])<=a['high'])
    assert 0<=a['median_reallocation']<=1


def test_uncertainty_penalty_does_not_raise_estimated_volatility():
    r,_=simulate(months=70)
    _,baseline=personal_allocate(r,80,10,'auto',robust_strength=0.)
    _,robust=personal_allocate(r,80,10,'auto',robust_strength=1.)
    assert robust['mean_uncertainty_penalty']>0
    assert robust['estimated_volatility']<=baseline['estimated_volatility']+1e-7
