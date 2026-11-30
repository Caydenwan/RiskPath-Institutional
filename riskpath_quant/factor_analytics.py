"""Descriptive factor-proxy regression on a static target, not realized performance.

All proxy returns are built from the same aligned monthly data already available.
No third-party factor history is claimed. Arithmetic attribution reconciles in
percentage points, before costs; no causal or out-of-sample alpha interpretation.
"""
import numpy as np
from estimation import window_plan

PUBLIC=[('Market','TSP_C','TSP_G'),('Bond','TSP_F','TSP_G'),
        ('Small-cap tilt','TSP_S','TSP_C'),('International tilt','TSP_I','TSP_C')]
ADVANCED=[('Market','VTI','BIL'),('Treasury','IEF','BIL'),
          ('Credit tilt','LQD','IEF'),('Gold','GLD','BIL'),
          ('Value tilt','VTV','VTI'),('Size tilt','IWM','VTI')]

def factor_analytics(r,w,selection='auto',public=False):
    n=window_plan(len(r),selection)[0][-1]
    r=r.iloc[-n:]
    specs=PUBLIC if public else ADVANCED
    cash='TSP_G' if public else 'BIL'
    w=np.asarray(w,float)
    if len(w)!=r.shape[1] or not np.isfinite(w).all() or not np.isclose(w.sum(),1) or (w<-1e-8).any():
        raise ValueError('Invalid target weights')
    if not np.isfinite(r.to_numpy()).all():raise ValueError('Invalid factor sample')
    base=dict(months=n,first=str(r.index[0].date()),last=str(r.index[-1].date()),cash=cash,
              method='OLS on ETF/TSP return-spread proxies; static monthly target before costs')
    if n<max(36,5*(len(specs)+1)):return dict(base,available=False,reason='Insufficient monthly observations.')
    x=np.column_stack([r[a].to_numpy()-r[b].to_numpy() for _,a,b in specs])
    y=r.to_numpy()@w-r[cash].to_numpy()
    scale=x.std(axis=0)
    if np.any(scale<1e-10):return dict(base,available=False,reason='At least one factor proxy has negligible variance.')
    z=(x-x.mean(axis=0))/scale
    design=np.column_stack([np.ones(n),z])
    cond=float(np.linalg.cond(design))
    if not np.isfinite(cond) or cond>1000 or np.linalg.matrix_rank(design)<design.shape[1]:
        return dict(base,available=False,reason='Factor proxies are too collinear for a stable regression.')
    fit=np.linalg.lstsq(design,y,rcond=None)[0]
    beta=fit[1:]/scale
    alpha=float(fit[0]-x.mean(axis=0)@beta)
    residual=y-alpha-x@beta
    ss=float(np.sum((y-y.mean())**2))
    r2=None if ss<1e-20 else float(np.clip(1-np.sum(residual**2)/ss,0,1))
    factors=[dict(name=name,proxy=a+' − '+c,beta=float(b),contribution=float(12*b*x[:,i].mean()))
             for i,((name,a,c),b) in enumerate(zip(specs,beta))]
    cash_return=float(12*r[cash].mean())
    residual_mean=float(12*residual.mean())
    total=float(12*(r.to_numpy()@w).mean())
    return dict(base,available=True,factors=factors,intercept=12*alpha,residual=residual_mean,
                cash_return=cash_return,total=total,r2=r2,condition=cond,
                residual_vol=float(np.std(residual,ddof=1)*np.sqrt(12)))
