"""Research diagnostics: same-period validation, constrained mean-variance frontier, goal scenarios."""
import numpy as np
from scipy.optimize import minimize
from engine import metrics,validate
from estimation import moments,window_plan,black_litterman
from forecast import forecast_paths
from personal import personal_allocate,personal_reference,ASSET_CAPS,SLEEVE_CAPS
from institutional import ASSETS,G,spec,allocate
from public_research import ASSETS as PUB_ASSETS, CAPS as PUB_CAPS, G as PUB_G, REFERENCE as PUB_REFERENCE, public_allocate,public_shock

def forecast_options(p,r,w,public=False):
    selection=p.get('lookback','auto')
    windows,probs=window_plan(len(r),selection)
    paths=int(p.get('paths',2000))
    if paths not in (2000,10000): raise ValueError('Use 2,000 or 10,000 simulation paths')
    goal=float(p.get('goal',0) or 0)
    inflation=float(p.get('inflation',0))/100
    return dict(r=r.iloc[-windows[-1]:].to_numpy(),w=w,initial=float(p['initial']),contribution=float(p['contribution']),years=int(p['years']),as_of=p['as_of'],cost_bps=float(p['cost']),paths=paths,windows=windows,window_weights=probs,goal=goal or None,inflation=inflation,crisis_overlay=public_shock if public else None)

def benchmark_weights(r):
    public=list(r.columns)==PUB_ASSETS
    n=r.shape[1]; eq=np.zeros(n); bond=np.zeros(n)
    eq[r.columns.get_loc('TSP_C' if public else 'VTI')]=1
    bond[r.columns.get_loc('TSP_F' if public else 'IEF')]=1
    return {'US equity proxy':eq,'60/40':.6*eq+.4*bond,'Equal weight':np.ones(n)/n}

def allocation_diagnostics(r,p,w,public=False,recipe=None,covariance_override=None):
    """Sensitivity to joint six-month circular blocks, not a forecast CI."""
    selection=p.get('lookback','auto'); w=np.asarray(w,float)
    n=window_plan(len(r),selection)[0][-1]
    _,s=moments(r.to_numpy(),selection)
    if covariance_override is not None:s=np.asarray(covariance_override,float)
    variance=float(w@s@w)
    risk=w*(s@w)/variance if variance>1e-14 else np.zeros(len(w))
    result=dict(asset_risk=risk.tolist(),effective_holdings=float(1/(w@w)),
                annual_vol=float(np.sqrt(max(variance,0))),observations=n,
                requested=48,block=6,low=None,high=None,median=None,successful=0,
                fixed_recipe=bool((recipe is not None and recipe[0] is None) or (recipe is None and p.get('profile')!='personal' and p.get('method')=='policy')))
    if p.get('profile')!='personal' and p.get('method')=='surplus':
        result['reason']='Liability-aware stability requires joint asset and liability resampling.';return result
    rng=np.random.default_rng(20261128); draws=[]
    cash=np.eye(len(w))[0]
    x=r.iloc[-n:]
    for _ in range(result['requested']):
        ids=(rng.integers(0,n,size=int(np.ceil(n/6)))[:,None]+np.arange(6))%n
        sample=x.iloc[ids.ravel()[:n]].copy(); sample.index=x.index
        try:
            if recipe is not None and recipe[0] is None: target=cash
            elif p.get('profile')=='personal':
                score,years,mix=(recipe[0],30,recipe[1]) if recipe is not None else (float(p['risk_score']),int(p['years']),1.)
                target=(public_allocate(sample,score,years,selection) if public else personal_allocate(sample,score,years,selection))[0]
                target=mix*target+(1-mix)*cash
            else: target=allocate(sample,p['mandate'],p['method'],estimation=selection)
            if np.isfinite(target).all() and abs(target.sum()-1)<1e-6:draws.append(target)
        except (RuntimeError,ValueError):continue
    result['successful']=len(draws)
    result['conditional_recipe']=recipe is not None
    if len(draws)>=24:
        lo,med,hi=np.percentile(np.asarray(draws),[10,50,90],axis=0)
        result.update(low=lo.tolist(),median=med.tolist(),high=hi.tolist(),
                      median_reallocation=float(np.median(np.abs(np.asarray(draws)-w).sum(axis=1)/2)))
    else:result['reason']='Too few resampled optimizations converged; no range reported.'
    return result

def frontier(r,p,w,public=False):
    lookback=p.get('lookback','auto')
    s=moments(r.to_numpy(),lookback)[1]
    sample=r.to_numpy()[-window_plan(len(r),lookback)[0][-1]:]
    if public:
        mu=black_litterman(sample,s,PUB_REFERENCE,cash=0)
        cap=PUB_CAPS; a=PUB_G; lo=np.zeros(3);hi=np.array([1.,.85,.8])
    else:
        reference=personal_reference() if p.get('profile')=='personal' else spec(p['mandate'])[1]
        mu=black_litterman(sample,s,reference,cash=0)
        a=G
        if p.get('profile')=='personal': cap=ASSET_CAPS;lo=np.zeros(len(G));hi=SLEEVE_CAPS
        else:
            policy,_,cap=spec(p['mandate']);lo=np.asarray(policy['lo']);hi=np.asarray(policy['hi'])
    n=len(mu)
    def point(v):return {'vol':float(np.sqrt(max(0,v@s@v))),'ret':float(v@mu)}
    def feasible(v):
        return abs(v.sum()-1)<1e-6 and np.all(v>=-1e-7) and np.all(v<=cap+1e-7) and np.all(a@v>=lo-1e-7) and np.all(a@v<=hi+1e-7)
    start=w if feasible(w) else (spec(p['mandate'])[1] if not public and p.get('profile')!='personal' else np.eye(n)[0])
    cons=[{'type':'eq','fun':lambda v:v.sum()-1,'jac':lambda v:np.ones(n)},{'type':'ineq','fun':lambda v:np.r_[a@v-lo,hi-a@v],'jac':lambda v:np.r_[a,-a]}]
    points=[]
    for lam in [None,*np.geomspace(1e5,.001,28),0.]:
        def obj(v):return 100*(v@s@v if lam is None else .5*lam*(v@s@v)-v@mu)
        def jac(v):return 100*(2*s@v if lam is None else lam*s@v-mu)
        sol=minimize(obj,start,jac=jac,bounds=list(zip(np.zeros(n),cap)),constraints=cons,method='SLSQP',options={'ftol':1e-10,'maxiter':500})
        if sol.success and feasible(sol.x):
            start=sol.x;points.append(point(start))
    points.sort(key=lambda q:q['vol'])
    efficient=[]
    for q in points:
        if not efficient or q['ret']>efficient[-1]['ret']+1e-8: efficient.append(q)
    return {'points':efficient,'selected':point(w),'benchmarks':[dict(name=k,**point(v),feasible=bool(feasible(v))) for k,v in benchmark_weights(r).items()],'selected_feasible':bool(feasible(w)),'solver_points':len(points),'requested_points':30}

def validation(r,p,public=False):
    validate(r); n=len(r); cost=float(p['cost'])/10000
    eligible=[k for k in (36,60,120,240) if n-k>=12]
    if not eligible:return {'rows':[],'reason':'Need at least 48 monthly observations for a 36-month training window and 12-month test.'}
    # All strategies are measured from the same month, with the same costs and rebalance dates.
    start=max(eligible)
    cash=r.iloc[start:,0].to_numpy()
    methods={**{str(k)+' mo':str(k) for k in eligible},'Adaptive robust':'auto'} if p.get('profile')=='personal' else {**{str(k)+' mo':str(k) for k in eligible},'Adaptive':'auto'}
    if p.get('profile')=='personal':methods['Adaptive baseline']='auto'
    benchmarks=benchmark_weights(r); rows=[]; navs=[]
    for name,sel in [*methods.items(),*[(k,None) for k in benchmarks]]:
        w=np.zeros(r.shape[1]); nets=[]; turns=[]
        for i in range(start,n):
            t=0.
            if (i-start)%3==0:
                train=r.iloc[:i]
                if sel is None:target=benchmarks[name]
                elif public or p.get('profile')=='personal':
                    baseline=name=='Adaptive baseline'
                    kwargs=dict(robust_strength=0. if baseline else 1.,prior=None if i==start or baseline else w,turnover_penalty=0. if baseline else 4*cost)
                    allocator=public_allocate if public else personal_allocate
                    target=allocator(train,float(p['risk_score']),int(p['years']),sel,**kwargs)[0]
                else:target=allocate(train,p['mandate'],p['method'],estimation=sel)
                t=float(np.abs(target-w).sum());w=target.copy()
            realized=r.iloc[i].to_numpy();gross=float(w@realized)
            nets.append((1-t*cost)*(1+gross)-1);turns.append(t)
            w=w*(1+realized)/(1+gross)
        m=metrics(np.asarray(nets),np.asarray(turns),cash)
        rows.append(dict(name=name,**m))
        navs.append(np.r_[1.,np.cumprod(1+np.asarray(nets))].tolist())
    return dict(rows=rows,navs=navs,dates=['Start',*[str(d.date()) for d in r.index[start:]]],months=n-start,first=str(r.index[start].date()),last=str(r.index[-1].date()),windows=eligible,excluded=[k for k in (36,60,120,240) if k not in eligible])

def diagnostics(r,p,w,public=False,covariance_override=None):
    opts=forecast_options(p,r,w,public)
    scenario=p.get('scenario','baseline')
    f=forecast_paths(**opts,scenario=scenario)
    result={'forecast':f,'frontier':frontier(r,p,w,public),'allocation_quality':allocation_diagnostics(r,p,w,public,covariance_override=covariance_override)}
    if p.get('validate_model'):
        if p.get('profile')!='personal' and p.get('method')=='surplus':result['validation']={'rows':[],'reason':'Liability-aware validation requires aligned liability history.'}
        else:result['validation']=validation(r,p,public)
    if p.get('compare_scenarios'):
        # Common random numbers reduce comparison noise. Limit the secondary experiment to 2,000 paths.
        opts['paths']=2000;cases=[]
        for sc in ('baseline','recession','grey_rhino','black_swan'):
            v=forecast_paths(**opts,scenario=sc)
            cases.append(dict(scenario=sc,median=v['wealth_quantiles'][1][-1],loss=v['loss_probability'],goal=v['goal_probability'],drawdown20=v['drawdown20']))
        result['scenarios']=cases
    return result
