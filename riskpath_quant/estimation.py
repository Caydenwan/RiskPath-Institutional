"""Multi-horizon shrinkage estimates; fixed research weights, not an optimized window."""
import numpy as np

WINDOWS=(36,60,120,240)
BASE_WEIGHTS=(.15,.25,.35,.25)

def window_plan(n, selection='auto'):
    if selection=='auto':
        if n<36: raise ValueError('Need at least 36 complete monthly returns')
        windows=[x for x in WINDOWS if x<=n]
        weights=list(BASE_WEIGHTS[:len(windows)])
        longest=min(n,240)
        if longest>windows[-1]:
            windows.append(longest); weights.append(BASE_WEIGHTS[len(weights)])
        weights=np.asarray(weights,dtype=float); weights/=weights.sum()
        return windows,weights
    k=int(selection)
    if k not in WINDOWS or n<k: raise ValueError(f'{k}-month window unavailable: only {n} complete returns')
    return [k],np.array([1.])

def correlation_shrinkage(sample):
    """Ledoit-Wolf intensity on standardized active columns, then restore sample volatilities.
    Unlike shrinkage of raw covariance toward a common variance, this preserves cash/bond/equity scales.
    """
    x=np.asarray(sample,float)
    n,p=x.shape
    if n<2: raise ValueError('At least two rows required')
    centered=x-x.mean(axis=0)
    sd=np.sqrt(np.mean(centered**2,axis=0))
    active=sd>1e-14
    z=centered[:,active]/sd[active]
    q=z.shape[1]
    raw=centered.T@centered/(n-1)
    alpha=0.
    if q>1:
        c=z.T@z/n
        delta=np.sum((c-np.eye(q))**2)/q
        beta=(np.sum((z*z).T@(z*z))/n-np.sum(c*c))/(q*n)
        alpha=float(np.clip(beta/delta,0,1)) if delta>1e-15 else 1.
    return (1-alpha)*raw+alpha*np.diag(np.diag(raw)),alpha

def moments(x,selection='auto'):
    x=np.asarray(x,dtype=float)
    if x.ndim!=2 or not np.isfinite(x).all(): raise ValueError('Invalid estimation sample')
    windows,weights=window_plan(len(x),selection)
    mean=np.zeros(x.shape[1]); cov=np.zeros((x.shape[1],x.shape[1]))
    for n,a in zip(windows,weights):
        sample=x[-n:]; m=sample.mean(axis=0)*12; s,_=correlation_shrinkage(sample)
        mean+=a*m; cov+=a*s*12
    return mean,cov+np.eye(x.shape[1])*1e-7

def estimate_meta(n,selection='auto',returns=None):
    ws,weights=window_plan(n,selection)
    result=dict(selection=str(selection),windows=ws,weights=weights.tolist(),common_months=n,longest=ws[-1],tail_observations=ws[-1]*.05,covariance_method='Ledoit-Wolf correlation shrinkage')
    if returns is not None: result['shrinkage']=[correlation_shrinkage(np.asarray(returns)[-k:])[1] for k in ws]
    return result


def black_litterman(sample, cov, reference, cash=0, risk_aversion=2.5, tau=0.05, view_weight=1.0):
    """Annual expected returns: equilibrium prior, updated by the sample's own excess means.

    Why: raw trailing means are very noisy, and mean-variance optimizers amplify that
    noise (a fund with a bad recent run gets zero weight, a hot one gets the cap).

    Steps
    1. Prior (reverse optimization): an investor holding `reference` with risk aversion
       delta must expect excess returns  pi = delta * Sigma * w_ref.
    2. Views: each asset's historical mean return in excess of the cash asset, q.
       View uncertainty is the sampling variance of an annualized mean,
       omega_i = 144 * var(monthly excess_i) / n, so short samples barely move the prior
       and long samples move it more.
    3. Posterior (P = identity):  mu = pi + tau*Sigma (tau*Sigma + Omega)^-1 (q - pi).
    4. Add back the current cash rate (average of the last 12 monthly cash returns).
    """
    x = np.asarray(sample, dtype=float)
    cov = np.asarray(cov, dtype=float)
    w_ref = np.asarray(reference, dtype=float)
    n, p = x.shape
    if n < 12 or cov.shape != (p, p) or w_ref.shape != (p,) or not np.isclose(w_ref.sum(), 1):
        raise ValueError('Black-Litterman needs >=12 months, matching covariance and reference weights')

    excess = x - x[:, [cash]]
    views = 12 * excess.mean(axis=0)
    view_var = np.maximum(144 * excess.var(axis=0, ddof=1) / n, 1e-10)

    prior = risk_aversion * cov @ w_ref
    prior = prior - prior[cash]                      # excess over cash; cash itself is zero
    scaled = tau * cov
    if view_weight > 0:                              # < 1 trusts the views less; 0 = prior only
        posterior = prior + scaled @ np.linalg.solve(scaled + np.diag(view_var / view_weight), views - prior)
    else:
        posterior = prior

    cash_rate = 12 * x[-12:, cash].mean()
    mu = cash_rate + posterior
    mu[cash] = cash_rate
    return mu
