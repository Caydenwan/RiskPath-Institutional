# RiskPath

**Goal-based portfolio planning and multi-asset allocation, tested out of sample on 36 years of data.**

[Overview](https://riskpath-workbench.vercel.app/) · [Plan](https://riskpath-workbench.vercel.app/?view=plan) · [Model](https://riskpath-workbench.vercel.app/?view=model) · [Long-history study](riskpath_quant/long_history_outputs/long_history_research.md) · [Numerical tests](https://github.com/Caydenwan/RiskPath-Institutional/actions/workflows/riskpath-regression.yml)

## Question

A saver gives a goal, a monthly contribution, a horizon and the largest drawdown they can live with. Which allocation gives the best chance of reaching the goal without breaking that drawdown limit, and how far can the model's probabilities be trusted?

The public version uses the five funds of the US Thrift Savings Plan (G, F, C, S, I): a small, real universe that anyone can check.

## Data

Details: [public_data.md](riskpath_quant/public_data.md).


| | |
|---|---|
| Sample | Jul 1990 to Sep 2026, 435 monthly returns, covering 2000-02, 2008-09, 2020 and 2022 |
| Published TSP returns | Dec 2019 to Aug 2026 (81 months), transcribed from USPS Postal Bulletins ([details](riskpath_quant/public_data.md)) |
| Earlier months | Public proxies: Ken French Data Library (US market, size portfolios, developed ex US) and FRED Treasury yields |
| Proxy check | Correlation with the published funds over the 81 overlapping months: G 0.99, F 0.92, C 0.99, S 0.97, I 0.99 ([table](riskpath_quant/long_history_outputs/proxy_validation.csv)) |
| Refresh | GitHub Actions rebuilds the data and reruns the study monthly; raw-file SHA-256 hashes in [provenance](riskpath_quant/data/long_history_provenance.json) |

Proxy construction is in [long_history_data.py](riskpath_quant/long_history_data.py): G Fund = prior month-end Treasury yield / 12 (no price risk, like the real fund); F Fund = 7-year constant-maturity par Treasury bond; C = US market; S = 50/50 mid and small size portfolios; I = developed ex US market.

## Method

**Expected returns: Black-Litterman.** Trailing sample means are too noisy to optimize on. The prior is the return an investor holding an illustrative global 60/40 reference portfolio must expect, `pi = delta * Sigma * w_ref` (delta = 2.5). Each fund's historical excess return over the G Fund is a view, weighted by its sampling precision (`omega_i = 144 var_i / n`), so a short sample barely moves the prior and a long one moves it more. Posterior: `mu = pi + tau Sigma (tau Sigma + Omega)^-1 (q - pi)`, tau = 0.05. Code: [estimation.py](riskpath_quant/estimation.py).

**Covariance.** Blend of 36, 60, 120 and 240-month windows, each with Ledoit-Wolf shrinkage of the correlation matrix (volatilities kept at their sample values).

**Allocation.** Long-only mean-variance with fund caps and an 80% equity ceiling. A risk score of 0 to 100 sets risk aversion, capped by horizon (5-year plans cannot exceed 70).

**Goal planner.** Candidate allocations are screened on 1,000 simulated paths and confirmed on 2,000 separate paths (joint six-month block bootstrap of historical returns, monthly rebalancing, 15 bp costs). A plan is shown only if the drawdown-breach probability passes a one-sided 95% Wilson bound. Code: [goal_planner.py](riskpath_quant/goal_planner.py).

**Validation.** Walk-forward from Jul 1995, quarterly rebalancing, 15 bp per unit traded, weights from past data only. Code: [long_history_study.py](riskpath_quant/long_history_study.py).

## Results

**1. The published 81-month window is not a typical period.** A model trained on it alone chases the recent equity run and writes off bonds.

| Annualized | Published window (Dec 2019 to Aug 2026) | Full sample (1990 to 2026) |
|---|---:|---:|
| C Fund return | 16.2% | 11.7% |
| F Fund return | 1.0% | 4.7% |
| I Fund return | 12.4% | 7.6% |
| C Fund max drawdown | -23.9% | -50.3% |

**2. Black-Litterman beats trailing means at the same risk.** Each estimator maximizes expected return under the same ex-ante volatility target, covariance and caps, so only the return forecast differs.

| Volatility target | Estimator | CAGR | Sharpe | Max drawdown | Turnover / yr |
|---|---|---:|---:|---:|---:|
| 4% | Black-Litterman | 5.6% | 0.74 | -10.6% | 34% |
| 4% | Sample means | 5.2% | 0.65 | -11.6% | 65% |
| 8% | Black-Litterman | 7.8% | 0.64 | -28.4% | 30% |
| 8% | Sample means | 7.0% | 0.56 | -29.5% | 70% |
| 12% | Black-Litterman | 9.1% | 0.58 | -41.0% | 31% |
| 12% | Sample means | 8.1% | 0.52 | -37.6% | 62% |

![Risk-matched walk-forward](riskpath_quant/long_history_outputs/risk_matched_8pct.png)

**3. What a user gets now.** With the previous model a "moderate" score of 50 was 90% G Fund. Now it is about 55% equity and 45% G Fund. The F Fund still gets no weight today: the G Fund pays a similar Treasury yield without price risk, a feature specific to the TSP.

**4. Known gap: crash tails.** In a rolling check from 2000, the realized 1-year outcome fell below the forecast 5th percentile in 5 of 26 years (2001, 2002, 2008, 2009, 2022) instead of about 1 in 20. Six-month block resampling with fixed weights understates how losses cluster in crises. This is the next modeling task (stationary blocks, volatility scaling or a regime component).

![Forecast calibration](riskpath_quant/long_history_outputs/forecast_calibration.png)

Full tables, crisis drawdowns and current allocations: [long_history_research.md](riskpath_quant/long_history_outputs/long_history_research.md).

## One dataset, real market data only

The site and the study use only the dataset above. Earlier options (a private 28-ETF feed with an API key, CSV upload, synthetic demo data and the synthetic institutional experiment) were removed to keep one consistent, checkable source; they are preserved on the `archive/etf-api-institutional-ui` branch. The site has four pages: **Overview** (how the model works and how well), **Plan** (goal check, runs the Python engine in the browser), **Model** (precomputed dashboard for every risk level and horizon) and **Holdings** (compare your positions with a saved plan, stored only in your browser).

## Limitations

Proxies are not the funds (see the overlap table). Monthly data hides intramonth drawdowns. The reference portfolio, delta and tau are fixed assumptions, and the risk-score mapping is illustrative, not a suitability assessment. Calibration uses a small number of overlapping origins. Nothing here is investment advice.

## Reproduce

```bash
cd riskpath_quant
python -m pip install -r requirements.txt matplotlib
python -m pytest -q                 # numerical tests
python long_history_study.py        # uses data/long_history_returns.csv
python site_data.py                 # rebuild web/data/site.json and web/py/
python long_history_data.py         # optional: re-download sources (needs internet)
```

| File | Purpose |
|---|---|
| [long_history_data.py](riskpath_quant/long_history_data.py) | Download, proxy construction, validation, splicing |
| [long_history_study.py](riskpath_quant/long_history_study.py) | Walk-forward, risk-matched test, calibration, report |
| [estimation.py](riskpath_quant/estimation.py) | Window blend, correlation shrinkage, Black-Litterman |
| [public_research.py](riskpath_quant/public_research.py) | Five-fund allocator |
| [goal_planner.py](riskpath_quant/goal_planner.py) | Goal search with bootstrap screening and confirmation |
| [forecast.py](riskpath_quant/forecast.py) | Block-bootstrap wealth simulation |
| [site_data.py](riskpath_quant/site_data.py) | Precomputes the Overview and the Model dashboard for every risk level and horizon |
| [web_api.py](riskpath_quant/web_api.py) | The Plan function the site runs in the browser (Pyodide) |
| [web/](web/) | Website: `index.html`, `app.js`, `styles.css`, `worker.js`; data in `web/data/site.json` |
| [legacy/](legacy/) | Original notebook version |

**Author:** Yunhao (Cayden) Wan
