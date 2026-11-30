# RiskPath

**A diversified portfolio of 28 real ETFs, sized for a saver's goal, tested out of sample on 36 years of data.**

[Overview](https://riskpath-workbench.vercel.app/) · [Plan](https://riskpath-workbench.vercel.app/?view=plan) · [Model](https://riskpath-workbench.vercel.app/?view=model) · [Numerical tests](https://github.com/Caydenwan/RiskPath-Institutional/actions/workflows/riskpath-regression.yml)

## What it does

A saver enters what they have, what they can save each month, a goal and a horizon. RiskPath shows the chance of reaching the goal at eleven risk levels, suggests the safest level that gets there without a fall bigger than they can live with, and lists exactly which ETFs to buy and how many dollars go into each one.

| Page | What you get |
|---|---|
| **Plan** | Odds at every risk level, suggested level, ways to close a gap (save more, wait longer, more risk), what-if by monthly saving, stress tests, buy orders. Computed instantly in the browser. |
| **Model** | For any risk level and amount: every ETF with weight, dollars, what it holds and why it is there; sunburst, risk vs money, walk-forward growth with zoom, crises, economic phases per ETF, forecast range, stress tests, method and data quality. |
| **Holdings** | Enter your positions and see drift from the saved target. Stays in your browser. |

## Data

| | |
|---|---|
| Universe | 28 ETFs in 7 sleeves: cash, stocks, government bonds, corporate and EM bonds, real assets, diversifiers, listed private markets ([etf_universe.py](riskpath_quant/etf_universe.py)) |
| Real prices | Monthly total returns from each ETF's launch (QQQ 1999 to KMLM 2021), downloaded in GitHub Actions |
| Earlier months | Factor-model backfill to Jul 1990 ([backfill.py](riskpath_quant/backfill.py)): each ETF's excess return regressed on public factors that match what it holds (Ken French: market, size, value, momentum, developed, emerging, real estate; FRED: 2, 7 and 10-year Treasuries, Baa credit, CPI, trade-weighted dollar). Zero alpha, plus a real residual drawn from a shared donor month so funds keep their co-movement. 47% of fund-months are estimated. |
| Fit quality | R² per ETF is published ([etf_backfill.csv](riskpath_quant/long_history_outputs/etf_backfill.csv)) and shown on the site: strong for stocks and Treasuries (VTI 0.998, IEF 0.986), weak for gold (0.27) and managed futures (DBMF 0.19). |
| Licensing | Raw prices stay in `private_data/` (git-ignored) under the data provider's terms. Only derived results are committed: weights, statistics, portfolio-level track records and simulated wealth multipliers. |
| Economic phases | FRED: NBER recessions, CPI inflation of 4% or more, Fed funds up or down 1 point or more over 12 months, US stocks 20% or more below their high ([long_history_data.py](riskpath_quant/long_history_data.py)) |

## Model

Code: [etf_model.py](riskpath_quant/etf_model.py).

1. **Expected returns: Black-Litterman equilibrium.** Reverse optimization from a balanced reference mix (`pi = delta * Sigma * w_ref`, delta = 2.5) plus the current T-bill rate. Covariance blends 36, 60, 120 and 240-month windows with Ledoit-Wolf correlation shrinkage.
2. **How much to trust each fund's own history? Tested.** Black-Litterman can tilt toward each ETF's trailing excess return. In the walk-forward test at risk level 50, every amount of trust lowered the Sharpe ratio, so the live model uses equilibrium returns alone.

   | Trust in past returns | Return a year | Volatility | Sharpe | Biggest fall |
   |---|---:|---:|---:|---:|
   | None (used) | 7.8% | 9.7% | 0.59 | -33.5% |
   | 5% of full | 7.5% | 11.0% | 0.50 | -37.3% |
   | 25% of full | 7.2% | 11.6% | 0.46 | -36.6% |
   | Full | 7.4% | 11.2% | 0.49 | -36.2% |

3. **Guard rails per risk level.** Each level has a reference split across sleeves, blended from defensive (level 0: mostly bonds and cash) to growth (level 100: 85% stocks). Each sleeve may move 10 points from it. Core funds up to 30%, narrow satellite funds up to 10%. This replaced an unconstrained version that put 25% in QQQ and 15% in the dollar ETF at a "cautious" level.
4. **Optimization.** Mean-variance inside the guard rails. Risk aversion per level is set so that, with no views, the optimum has the reference mix's volatility: `lambda = delta * vol(w_ref) / vol(w_level)`. Positions under 2% are dropped.
5. **Simulation.** 500 futures per level from 6-month blocks of the whole history, with each ETF's average moved to its expected return (history gives the shape, the model gives the level), 15 bp a year of costs. The same draws are used for every level. Stress tests open each future with real months from one economic phase. The browser gets `A` (growth of $1 today) and `B` (value of $1 saved monthly) per path and year, so any plan is `initial * A + monthly * B`, computed instantly with no raw returns shipped.

## Results (walk-forward from Jul 1995, quarterly re-fit on past data only, 15 bp per unit traded)

| Portfolio | Return a year | Volatility | Sharpe | Biggest fall | Avg in stocks |
|---|---:|---:|---:|---:|---:|
| Risk level 30 | 6.1% | 6.5% | 0.59 | -23.0% | 32% |
| Risk level 50 | 7.8% | 9.7% | 0.59 | -33.5% | 43% |
| Risk level 70 | 8.5% | 11.2% | 0.58 | -39.1% | 55% |
| US 60/40 (VTI, IEF) | 8.7% | 9.3% | 0.69 | -28.7% | 60% |
| Global 60/40 (VTI 40, VEA 20, IEF 40) | 7.9% | 9.2% | 0.62 | -30.5% | 60% |

Honest reading: US stocks and Treasuries were the best stock and bond assets of the period, so the all-US 60/40 is hard to beat. Diversifying into credit, real assets and listed private markets did not pay off in risk-adjusted terms, and those sleeves fell with stocks in 2008. The comparison with the global 60/40 is the fairer one.

**Forecast calibration.** Each January from 1996 the level-50 model (data to that date only) gave a 90% range for the next 12 months. 6 of 30 years fell outside (below: 2001, 2008, 2022; above: 2003, 2009, 2019), against about 3 expected. Block resampling understates how crises cluster; this is the main open modeling task.

## Supporting study: five TSP funds

The earlier version of RiskPath used the five Thrift Savings Plan funds. That study is kept because it validates the Black-Litterman estimator on a fully public dataset. Report: [long_history_research.md](riskpath_quant/long_history_outputs/long_history_research.md).

### Data

Details: [public_data.md](riskpath_quant/public_data.md).


| | |
|---|---|
| Sample | Jul 1990 to Sep 2026, 435 monthly returns, covering 2000-02, 2008-09, 2020 and 2022 |
| Published TSP returns | Dec 2019 to Aug 2026 (81 months), transcribed from USPS Postal Bulletins ([details](riskpath_quant/public_data.md)) |
| Earlier months | Public proxies: Ken French Data Library (US market, size portfolios, developed ex US) and FRED Treasury yields |
| Proxy check | Correlation with the published funds over the 81 overlapping months: G 0.99, F 0.92, C 0.99, S 0.97, I 0.99 ([table](riskpath_quant/long_history_outputs/proxy_validation.csv)) |
| Refresh | GitHub Actions rebuilds the data and reruns the study monthly; raw-file SHA-256 hashes in [provenance](riskpath_quant/data/long_history_provenance.json) |

Proxy construction is in [long_history_data.py](riskpath_quant/long_history_data.py): G Fund = prior month-end Treasury yield / 12 (no price risk, like the real fund); F Fund = 7-year constant-maturity par Treasury bond; C = US market; S = 50/50 mid and small size portfolios; I = developed ex US market.

### Method

**Expected returns: Black-Litterman.** Trailing sample means are too noisy to optimize on. The prior is the return an investor holding an illustrative global 60/40 reference portfolio must expect, `pi = delta * Sigma * w_ref` (delta = 2.5). Each fund's historical excess return over the G Fund is a view, weighted by its sampling precision (`omega_i = 144 var_i / n`), so a short sample barely moves the prior and a long one moves it more. Posterior: `mu = pi + tau Sigma (tau Sigma + Omega)^-1 (q - pi)`, tau = 0.05. Code: [estimation.py](riskpath_quant/estimation.py).

**Covariance.** Blend of 36, 60, 120 and 240-month windows, each with Ledoit-Wolf shrinkage of the correlation matrix (volatilities kept at their sample values).

**Allocation.** Long-only mean-variance with fund caps and an 80% equity ceiling. A risk score of 0 to 100 sets risk aversion, capped by horizon (5-year plans cannot exceed 70).

**Goal planner.** Candidate allocations are screened on 1,000 simulated paths and confirmed on 2,000 separate paths (joint six-month block bootstrap of historical returns, monthly rebalancing, 15 bp costs). A plan is shown only if the drawdown-breach probability passes a one-sided 95% Wilson bound. Code: [goal_planner.py](riskpath_quant/goal_planner.py).

**Validation.** Walk-forward from Jul 1995, quarterly rebalancing, 15 bp per unit traded, weights from past data only. Code: [long_history_study.py](riskpath_quant/long_history_study.py).

### Results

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

## Reproduce

```bash
cd riskpath_quant
python -m pip install -r requirements.txt matplotlib yfinance
python -m pytest -q          # numerical tests (synthetic data only)
python etf_data.py           # ETF prices (private) and public factors
python backfill.py           # factor backfill to 1990
python etf_site.py           # web/data/site.json and web/data/paths.bin
```

GitHub Actions runs these monthly ([etf-data.yml](.github/workflows/etf-data.yml)) and commits only derived files.

| File | Purpose |
|---|---|
| [etf_data.py](riskpath_quant/etf_data.py) | ETF price download (private) and public factor library |
| [backfill.py](riskpath_quant/backfill.py) | Factor-model backfill with residual bootstrap, fit table |
| [etf_model.py](riskpath_quant/etf_model.py) | Black-Litterman returns, guard rails, allocation |
| [etf_site.py](riskpath_quant/etf_site.py) | Walk-forward, crises, phases, calibration, simulated wealth tables for the site |
| [etf_universe.py](riskpath_quant/etf_universe.py) | What each ETF holds and why the model might own it |
| [scenarios.py](riskpath_quant/scenarios.py) | Economic phases and phase-drawn stress paths |
| [estimation.py](riskpath_quant/estimation.py) | Window blend, correlation shrinkage, Black-Litterman |
| [long_history_data.py](riskpath_quant/long_history_data.py), [long_history_study.py](riskpath_quant/long_history_study.py) | TSP supporting study |
| [web/](web/) | Website (`index.html`, `app.js`, `styles.css`, vendored ECharts) |

## Limitations

Backfilled months are estimates; weak fits (gold, commodities, managed futures) are rough. Monthly data hides intramonth falls. The reference mixes, delta and the guard rails are judgment calls, and the risk levels are illustrative, not a suitability assessment. Calibration uses few, overlapping origins. Nothing here is investment advice.

**Author:** Yunhao (Cayden) Wan
