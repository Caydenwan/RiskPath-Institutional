"""Illustrative personal risk preference mapping; not a suitability assessment."""
import numpy as np
from scipy.optimize import minimize
from institutional import ASSETS, GROUPS, G, covariance
from engine import validate
from estimation import moments, window_plan, black_litterman

HORIZON_CAPS = {1:30, 3:50, 5:70, 10:100, 15:100, 20:100, 30:100}
SLEEVE_CAPS = np.array([1., .80, .85, .35, .35, .35, .10])
ASSET_CAPS = np.array([1. if a == 'BIL' else .25 for a in ASSETS])


def personal_reference():
    """Black-Litterman reference portfolio: the illustrative pension policy weights."""
    from institutional import spec
    return spec('pension')[1]


# Risk aversion is calibrated to the Black-Litterman prior: with an equity excess return
# near 4% and equity variance near 0.028, the unconstrained equity share w = excess /
# (lambda * variance) is roughly 0.8 x score / 100. So score 50 is about a 40/60 investor
# and score 100 reaches the 80% equity ceiling. Illustrative, not a suitability test.
RISK_TOLERANCE_SCALE = 1.4


def preference(score, years):
    if not np.isfinite(score) or not 0 <= score <= 100 or years not in HORIZON_CAPS:
        raise ValueError('Risk score must be 0–100 and horizon must be supported')
    effective = min(float(score), HORIZON_CAPS[years])
    target_equity_share = max(0.8 * effective / 100, 0.02)
    return effective, float(RISK_TOLERANCE_SCALE / target_equity_share)


def robust_terms(w, s, n, strength=1., prior=None, turnover_penalty=0.):
    """Annualized mean uncertainty penalty; one illustrative standard error.

    The sample-size scaling is an IID approximation, not a confidence guarantee.
    The optional smooth gross-turnover term is relative to actual drifted weights.
    """
    vol=np.sqrt(max(float(w@s@w),1e-14))
    scale=strength*np.sqrt(12/n)
    value=scale*vol; grad=scale*(s@w)/vol
    if prior is not None and turnover_penalty:
        delta=w-np.asarray(prior); smooth=np.sqrt(delta**2+1e-8)
        value+=turnover_penalty*np.sum(smooth-1e-4)
        grad+=turnover_penalty*delta/smooth
    return float(value),grad


def personal_allocate(r, score, years, estimation=None, robust_strength=0., prior=None, turnover_penalty=0.):
    """Mean-variance on Black-Litterman returns. The extra mean-uncertainty penalty is off by
    default because Black-Litterman already shrinks noisy means toward the prior."""
    validate(r)
    if list(r.columns) != ASSETS or len(r) < 12:
        raise ValueError('Require ordered 28-asset history and at least 12 months')
    effective, lam = preference(score, years)
    x = r.to_numpy()
    if estimation is None: s=covariance(x)
    else: s=moments(x,estimation)[1]
    # Fixed feasible set across scores: higher risk aversion penalizes variance more.
    n=len(r) if estimation is None else window_plan(len(r),estimation)[0][-1]
    mu = black_litterman(x[-n:], s, personal_reference(), cash=ASSETS.index('BIL'))
    def obj(w): return 100*(.5*lam*(w@s@w) - mu@w + robust_terms(w,s,n,robust_strength,prior,turnover_penalty)[0])
    def jac(w): return 100*(lam*(s@w) - mu + robust_terms(w,s,n,robust_strength,prior,turnover_penalty)[1])
    w0 = np.zeros(len(ASSETS)); w0[0] = 1
    sol = minimize(obj,w0,jac=jac,method='SLSQP',bounds=list(zip(np.zeros(len(w0)),ASSET_CAPS)),
                   constraints=[{'type':'eq','fun':lambda w:w.sum()-1,'jac':lambda w:np.ones(len(w))},
                                {'type':'ineq','fun':lambda w:SLEEVE_CAPS-G@w,'jac':lambda w:-G}],
                   options={'ftol':1e-11,'maxiter':1000})
    w = sol.x
    if not sol.success or abs(w.sum()-1)>1e-7 or np.any(w < -1e-8) or np.any(w>ASSET_CAPS+1e-7) or np.any(G@w>SLEEVE_CAPS+1e-7):
        raise RuntimeError('Personal optimization failed: '+str(sol.message))
    w = np.maximum(w,0); w/=w.sum()
    return w, {'score':float(score),'effective_score':effective,'lambda':lam,
               'horizon_cap':HORIZON_CAPS[years], 'estimated_volatility':float(np.sqrt(w@s@w)),
               'estimated_return':float(w@mu),'mean_uncertainty_penalty':robust_terms(w,s,n,robust_strength)[0]}
