# RiskPath

**A savings-goal planner and a portfolio research lab. It compares real BlackRock and Vanguard allocation funds, the public Yale endowment and All Weather recipes, and our own trend and risk-budget rules, at the same risk, on decades of real data. Every rule was written down before it was tested, and every result is published, including the ones that did not work.**

[Overview](https://riskpath-workbench.vercel.app/) · [Plan](https://riskpath-workbench.vercel.app/?view=plan) · [Model](https://riskpath-workbench.vercel.app/?view=model) · [Compare](https://riskpath-workbench.vercel.app/?view=compare) · **[Factsheet (PDF)](reports/RiskPath_Factsheet.pdf)** · **[Research paper (PDF)](reports/RiskPath_Research_Paper.pdf)** · [Numerical tests](https://github.com/Caydenwan/RiskPath-Institutional/actions/workflows/riskpath-regression.yml)

## Results at a glance

Data to October 2026. Each test was frozen before its holdout was run.

| Question | Holdout | Answer |
|---|---|---|
| Does the Core trend rule (v3, the planner's default) beat a 60/40 at the same risk? | 2000-2026 | Return 7.6% vs 6.8% a year at 8.9% vs 9.4% volatility; biggest fall -14.8% vs -28.9% (bootstrap p 0.10). The Sharpe gain (0.65 vs 0.55) is not significant (p 0.31). |
| Does a trend rule on 13 asset classes (Endowment Trend) beat BlackRock, Vanguard, Yale-style and All Weather-style at the same risk? | 2013-2026 | Smaller biggest fall than all 11 portfolios, by 2.9 to 8.2 points. Return ahead of the most cautious funds, Yale-style and All Weather-style; behind the 40/60 to 80/20 funds by 0.4 to 1.4 points a year. No Sharpe gain is significant. |
| Does adding international stocks, long Treasuries and gold (v4) improve on Core? | 2000-2026 | It beat the US and global 60/40 at the same risk, but not Core, and its design-period overfitting test failed (PBO 0.52). Offered as a choice, not the default. |

The honest summary: the rules reliably cut drawdowns. In these samples, none of them shows a return or Sharpe edge large enough to rule out luck.

## Models

| Model | Holds | Where |
|---|---|---|
| **Core trend (v3)** | US stocks, 10-year Treasuries, T-bills (VTI, IEF, BIL) | Plan, Model; default |
| **Diversified trend (v4)** | adds developed ex-US stocks, 20-year Treasuries, gold (VEA, TLT, GLD) | Plan, Model |
| **Endowment Trend** | 13 asset classes, from US small caps and emerging markets to TIPS, REITs and commodities | Compare |
| Risk parity, Classic mix | references, same assets as v4 and Core | Plan, Model, Compare |
| v1, v2 | retired; see [docs/legacy.md](docs/legacy.md) | Compare (version history) |

## Reports

* [RiskPath_Factsheet.pdf](reports/RiskPath_Factsheet.pdf): two-page fund-style factsheet for risk level 60 against a 60/40 portfolio (periods, growth, drawdowns, calendar years, crises, positions, risk statistics).
* [RiskPath_Research_Paper.pdf](reports/RiskPath_Research_Paper.pdf): five-page paper on the data, rules, pre-committed protocol, holdout, every variant tried, robustness and limitations.

Both are built from the repository's data by [reports/riskpath/build.py](reports/riskpath/build.py) (`pip install matplotlib playwright && playwright install chromium`, then `python reports/riskpath/build.py`).

## What it does

A saver enters what they have, what they can save each month, a goal and a horizon. RiskPath shows the chance of reaching the goal at eleven risk levels, suggests the safest level that gets there without a fall bigger than they can live with, and lists what to hold this month under the chosen model (three funds for Core, six for Diversified) and how many dollars go into each.

| Page | What you get |
|---|---|
| **Plan** | Odds at every risk level, suggested level, ways to close a gap, what-if by monthly saving and horizon, stress tests, buy orders. Computed instantly in the browser. |
| **Model** | This month's mix and the signal behind each position, how the model moved since 1965, walk-forward record against the same-level benchmark, crises, economic regimes, forecast range, and the full research record. |
| **Compare** | Real BlackRock and Vanguard allocation funds and the public Yale and All Weather recipes against our rule, on one return-vs-risk chart, head to head at the same risk, holdings, crises. Our earlier models and the v1 to v4 history sit behind a switch. |
| **Holdings** | Enter your positions and see drift from the saved target. Stays in your browser. |

## Institutions vs our rule (the Compare page)

Do real institutional allocations do better than a rule that uses the same building blocks? The
[Compare page](https://riskpath-workbench.vercel.app/?view=compare) puts them on one return-vs-risk chart.
Protocol written and committed before any strategy was run: [docs/institutional_protocol.md](docs/institutional_protocol.md).

**The institutions (fixed, not tuned)**

* BlackRock iShares Core Allocation ETFs AOK, AOM, AOR, AOA (30/70 to 80/20). Real fund returns from Nov 2008.
  Before that, the same sleeves with weights estimated from each fund's own returns (returns-based style
  analysis, Sharpe 1992; R² 0.90 to 0.99).
* Vanguard LifeStrategy VASIX, VSCGX, VSMGX, VASGX (20/80 to 80/20). Real fund returns, whole window.
* Yale-style endowment, the public recipe in Swensen's *Unconventional Success* (2005): 30% US stocks, 15% developed,
  5% emerging, 20% REITs, 15% TIPS, 15% intermediate Treasuries. Rebuilt from index funds, not Yale's real portfolio.
* All Weather-style, the public approximation (Robbins 2014): 30% stocks, 40% long Treasuries, 15% intermediate
  Treasuries, 7.5% gold, 7.5% commodities. Not Bridgewater's fund.
* US 60/40 (Vanguard Total Stock Market / Total Bond Market).

**Building blocks**: 13 index mutual funds (Vanguard, PIMCO) for US large, mid and small caps, developed and emerging
stocks, US and non-US bonds, TIPS, REITs, long and intermediate Treasuries, commodities, plus gold and T-bills. Each
fund was checked against its ETF twin (correlation 0.91 to 0.999). Monthly, Jul 2000 onward
([inst_fetch.py](riskpath_quant/inst_fetch.py), run in GitHub Actions).

**Our rule (Endowment Trend)**: each month, hold only the blocks whose 12-1 momentum beats T-bills, split them in
Yale-style proportions, and scale the mix to a volatility target (3% to 14%) with an EWMA risk forecast; the rest in
T-bills. No leverage, no shorting, 10 bp per dollar traded. Picked from 8 written-down variants on 2000-2012 data only
([inst_research.py](riskpath_quant/inst_research.py)), then frozen.

**Holdout, Jan 2013 to Oct 2026, at the same or lower volatility** (our rule at the highest target whose realized
volatility is not above the portfolio's):

| Portfolio | Return | Vol | Sharpe | Biggest fall | Our target | Our return | Our vol | Our Sharpe | Our biggest fall | p (Sharpe) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| BlackRock AOK (30/70) | 4.6% | 6.3% | 0.47 | -17.5% | 5% | 4.6% | 5.2% | 0.57 | -9.4% | 0.36 |
| BlackRock AOM (40/60) | 5.7% | 7.1% | 0.57 | -18.7% | 6% | 5.3% | 6.3% | 0.58 | -11.2% | 0.50 |
| BlackRock AOR (60/40) | 7.7% | 9.3% | 0.66 | -20.8% | 9% | 7.2% | 9.1% | 0.62 | -17.0% | 0.66 |
| BlackRock AOA (80/20) | 9.6% | 11.5% | 0.71 | -23.0% | 12% | 8.4% | 11.2% | 0.63 | -20.1% | 0.82 |
| Vanguard VASIX (20/80) | 3.8% | 5.2% | 0.41 | -16.7% | 5% | 4.6% | 5.2% | 0.57 | -9.4% | 0.32 |
| Vanguard VSCGX (40/60) | 5.9% | 7.0% | 0.60 | -18.8% | 6% | 5.3% | 6.3% | 0.58 | -11.2% | 0.58 |
| Vanguard VSMGX (60/40) | 7.8% | 9.2% | 0.68 | -21.1% | 9% | 7.2% | 9.1% | 0.62 | -17.0% | 0.69 |
| Vanguard VASGX (80/20) | 9.8% | 11.5% | 0.72 | -23.4% | 12% | 8.4% | 11.2% | 0.63 | -20.1% | 0.83 |
| Yale-style endowment | 7.7% | 10.4% | 0.60 | -22.5% | 10% | 7.9% | 9.9% | 0.65 | -18.4% | 0.39 |
| All Weather-style | 5.5% | 8.2% | 0.49 | -21.2% | 7% | 6.0% | 7.3% | 0.60 | -13.0% | 0.34 |
| US 60/40 | 9.2% | 9.5% | 0.79 | -20.8% | 9% | 7.2% | 9.1% | 0.62 | -17.0% | 0.87 |

What this says, plainly:

* Our rule had a smaller worst fall than every portfolio, by 2.9 to 8.2 percentage points.
* Return was mixed: ahead of the most cautious funds (Vanguard 20/80; level with BlackRock 30/70), Yale-style and
  All Weather-style; behind the 40/60, 60/40 and 80/20 funds (by 0.4 to 1.4 points a year) and the US 60/40
  (by 2.1 points) in a long US stock bull market.
* No Sharpe gain has p below 0.10, so by the protocol none counts as a win.
* Choosing among the 8 variants was not robust: PBO 0.85, deflated Sharpe 0.94. In the holdout the chosen
  variant was not the best of the 8 (all 8 are shown on the page).
* Known weakness, left in on purpose: when no stock passes the trend test and bonds alone cannot reach the target,
  the rule puts everything in the most volatile block left. In Oct 2008 that was 100% TIPS (-8.8% that month).

The earlier RiskPath models (v3 Core, v4 Diversified, risk parity, classic mix) and the version history stay on the
Compare page under "Our earlier models".

## Core, Diversified and the references: one risk budget

Every model gives risk level L the same risk budget: the long-run volatility of L% US stocks and (100 - L)% 10-year Treasuries. They differ in what they hold and which rules they follow. Pick one on the Plan or Model page, or see them side by side on the [Compare page](https://riskpath-workbench.vercel.app/?view=compare).

| Model | Funds | 2000-now return | Volatility | Sharpe | Biggest fall | Sharpe since 1977 | Biggest fall since 1977 |
|---|---|---:|---:|---:|---:|---:|---:|
| **Core trend** | VTI, IEF, BIL | 6.5% | 7.0% | 0.67 | -9.4% | 0.64 | -14.3% |
| **Diversified trend** | VTI, VEA, IEF, TLT, GLD, BIL | 7.7% | 9.3% | 0.63 | -19.2% | 0.53 | -19.2% |
| **Risk parity** | VTI, VEA, IEF, TLT, GLD, BIL | 6.0% | 10.7% | 0.42 | -34.0% | 0.47 | -34.0% |
| **Classic mix** | VTI, IEF | 6.8% | 9.4% | 0.55 | -28.9% | 0.57 | -28.9% |
| Global 60/40 (reference) | 36% VTI, 24% VEA, 40% IEF | 6.2% | 9.2% | 0.49 | -30.8% | 0.55 | -30.8% |

Level 60, costs included. Models with rules run below their budget, so the fair comparison is at equal realized risk (2000-now, highest level whose volatility is no higher than the benchmark's):

| | Level | Volatility | Return | Sharpe | Biggest fall |
|---|---:|---:|---:|---:|---:|
| US 60/40 (benchmark) | | 9.4% | 6.8% | 0.55 | -28.9% |
| Core trend | 80 | 8.9% | 7.6% | 0.65 | -14.8% |
| Diversified trend | 60 | 9.3% | 7.7% | 0.63 | -19.2% |
| Risk parity | 40 | 9.0% | 5.8% | 0.46 | -29.9% |

* **Core trend** (default, v3): US stocks and 10-year Treasuries, a trend rule on each, a risk budget. Best record at the same risk. Everything rides on the US.
* **Diversified trend** (v4): five asset classes in equal risk, a trend rule on each, inflation and fragility overlays. Depends less on one country and one bond market. Did not beat Core in its pre-registered test (below).
* **Risk parity**: the same five assets in equal risk, always held. Shows what diversification does without rules: it fell with stocks and bonds in 2022.
* **Classic mix**: L% VTI and the rest IEF. The benchmark.

### How the model evolved

Each version on its own walk-forward record, beside a 60/40 on the same dates. Earlier versions are shown for the record and are not offered in the planner.

| Version | Period | Return | Volatility | Sharpe | Biggest fall | Why it was replaced |
|---|---|---:|---:|---|---|---|
| v1 · sample-mean optimizer, score 50 | 1990-2026 | 4.0% | 2.0% | 0.81 (60/40 0.67) | -4.9% (60/40 -29.0%) | Optimizing on sample means put about 90% in the G Fund, a principal-protected fund only federal employees can buy, so the low risk did not carry over to anyone else. Its first version was fit on 81 months of a bull market. |
| v1.1 · Black-Litterman, score 50 | 1990-2026 | 6.7% | 7.6% | 0.58 (60/40 0.67) | -19.7% (60/40 -29.0%) | Equilibrium returns fixed the G Fund problem, but it was still TSP-only and had a lower Sharpe ratio than a plain 60/40. |
| v2 · 28 ETFs, Black-Litterman, level 50 | 2000-2026 | 7.0% | 9.8% | 0.54 (60/40 0.55) | -33.5% (60/40 -28.9%) | 47% of fund history was estimated by a factor model because many ETFs are young. REITs, BDCs and high yield fell with stocks in 2008, so it was more volatile and fell further than a 60/40. |
| v3 · Core trend, level 60 | 2000-2026 | 6.5% | 7.0% | 0.67 (60/40 0.55) | -9.4% (60/40 -28.9%) | Current default. Chosen on 1965-1999, tested once on 2000 onward. |
| v4 · Diversified trend, level 60 | 2000-2026 | 7.7% | 9.3% | 0.63 (60/40 0.55) | -19.2% (60/40 -28.9%) | Offered as a choice. Beat the US and global 60/40 at the same risk, but not Core; its design-period overfitting test (PBO 0.52) failed the protocol. |

## Core trend (v3): data, nothing backfilled

| Asset | Source | Fund |
|---|---|---|
| US stocks | Ken French Data Library market return (CRSP), monthly and daily | VTI |
| 10-year Treasuries | Par bond rolled monthly at FRED daily month-end yields (DGS10) | IEF |
| T-bills | Ken French one-month rate | BIL |

Monthly, February 1962 to the latest month ([asset_history.py](riskpath_quant/asset_history.py), [asset_history.csv](riskpath_quant/data/asset_history.csv)). Bond returns use month-end daily yields, not FRED's monthly averages, which would smooth returns and flatter a trend rule. Realized volatility and the stock-bond correlation at each month end come from the last 21 and 63 trading days of daily data. 5, 20-year Treasuries and developed ex-US stocks are built too, for reference.

This replaces v2's 28 ETFs, where 47% of fund-months were a factor model's estimate because funds like DBMF (2019) and KMLM (2021) are young (see [docs/legacy.md](docs/legacy.md#v2-retired-28-etf-black-litterman-model)).

## Model

Code: [asset_model.py](riskpath_quant/asset_model.py). Every decision at a month end uses only data up to that month end.

1. **Benchmark and risk budget.** Level L is compared with L% stocks and (100 - L)% 10-year Treasuries, rebalanced monthly (level 60 is the classic 60/40). The level's risk budget is that mix's volatility on all history up to the prior month.
2. **Trend.** Stocks and Treasuries are each held only while their trailing 12-month return beats T-bills (time-series momentum, Moskowitz, Ooi and Pedersen 2012). Otherwise it is not held. If stocks fail and Treasuries pass, the Treasury weight may rise up to the whole portfolio as long as its forecast volatility stays within the budget; if Treasuries fail, stocks stay at most at their benchmark weight and the rest goes to T-bills.
3. **Risk forecast.** Volatility is the average of 1-month and 3-month realized daily volatility; the correlation is the 3-month realized correlation shrunk 50% toward its long-run mean. If the forecast risk of the mix is above the budget, the mix is scaled down and the rest held in T-bills. No leverage, no shorting.
4. **Costs.** 10 bp a year in fund fees and 10 bp per dollar traded, for model and benchmark alike.

## How the rules were chosen

The protocol ([asset_research.py](riskpath_quant/asset_research.py)) was committed before any result was seen.

* **Design period, 1965-1999.** 68 variants in two rounds (trend rule: none, 12-month momentum, 10-month moving average; trend on bonds or stocks only; 1-month, 3-month or blended volatility, or none; stock share fixed or allowed to tilt 20 points; a 5-point no-trade band) scored there only ([v3_design_grid.csv](riskpath_quant/long_history_outputs/v3_design_grid.csv)).
* **Choice rule.** Highest average Sharpe gain over the same-level benchmark across levels 20 to 80, with no deeper max drawdown at any of them; ties to the simpler variant. Chosen: 12-month momentum on both assets, blended volatility, no tilt.
* **Holdout, 2000 to today.** Run once, after the choice was frozen. All 68 variants are also scored there for transparency ([v3_research.json](riskpath_quant/long_history_outputs/v3_research.json)); see Results below.

## Results

<!-- RESULTS:BEGIN generated by riskpath_quant/readme_results.py from the result files; do not edit by hand -->

Numbers as of October 2026.

**Holdout, January 2000 to October 2026** (never used to choose anything)

| Level | Return | Benchmark | Volatility | Benchmark | Sharpe | Benchmark | Biggest fall | Benchmark |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 20 | 4.2% | 4.8% | 4.8% | 6.3% | 0.49 | 0.47 | -6.4% | -19.0% |
| 40 | 5.4% | 5.9% | 5.5% | 7.1% | 0.64 | 0.57 | -6.3% | -20.0% |
| 60 | 6.5% | 6.8% | 7.0% | 9.4% | 0.67 | 0.55 | -9.4% | -28.9% |
| 80 | 7.6% | 7.6% | 8.9% | 12.3% | 0.65 | 0.51 | -14.8% | -40.5% |
| 100 | 8.6% | 8.3% | 10.9% | 15.6% | 0.64 | 0.47 | -22.2% | -50.4% |

**Full record, January 1965 to October 2026**

| Level | Return | Benchmark | Volatility | Benchmark | Sharpe | Benchmark | Biggest fall | Benchmark |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 20 | 7.0% | 6.9% | 5.2% | 7.4% | 0.49 | 0.35 | -6.7% | -19.0% |
| 40 | 7.9% | 8.0% | 6.0% | 8.2% | 0.58 | 0.45 | -9.2% | -20.9% |
| 60 | 8.8% | 9.0% | 7.6% | 10.2% | 0.58 | 0.47 | -14.3% | -30.4% |
| 80 | 9.7% | 9.8% | 9.5% | 12.7% | 0.56 | 0.46 | -19.3% | -40.5% |
| 100 | 10.4% | 10.6% | 11.5% | 15.6% | 0.54 | 0.45 | -24.2% | -50.4% |

**Crises, level 60 vs 60/40, peak to trough:** 1973-74 -4.0% vs -30.4%; 1979-81 -6.5% vs -10.3%; 1987 -14.3% vs -17.4%; 2000-02 -7.3% vs -21.0%; 2007-09 -5.1% vs -28.9%; 2020 -8.5% vs -9.4%; 2022 -7.4% vs -21.6%.

**At equal realized risk.** The model runs below its budget, so the fair test matches realized volatility: for each benchmark, the highest model level whose volatility is no higher. One-sided stationary-bootstrap p-values (12-month blocks) test whether the gap is above zero.

| Period | Model level vs benchmark | Volatility | Return a year | Sharpe | Max fall | p (Sharpe) | p (max fall) |
|---|---|---:|---:|---:|---:|---:|---:|
| 2000-2026 holdout | 60 vs 40/60 | 7.0% vs 7.1% | 6.5% vs 5.9% | 0.67 vs 0.57 | -9.4% vs -20.0% | 0.32 | 0.12 |
| 2000-2026 holdout | 80 vs 60/40 | 8.9% vs 9.4% | 7.6% vs 6.8% | 0.65 vs 0.55 | -14.8% vs -28.9% | 0.31 | 0.10 |
| 2000-2026 holdout | 100 vs 80/20 | 10.9% vs 12.3% | 8.6% vs 7.6% | 0.64 vs 0.51 | -22.2% vs -40.5% | 0.27 | 0.09 |
| 1965-2026 | 80 vs 60/40 | 9.5% vs 10.1% | 9.7% vs 9.0% | 0.56 vs 0.47 | -19.3% vs -30.4% | | |

At the same risk the model earned more and fell about half as far. The smaller fall is the stronger result (p 0.09 to 0.12); the Sharpe gain is not significant (p 0.27 to 0.32).

**Every variant in the holdout.** 66 of the 68 design-grid variants beat their benchmark's Sharpe ratio on 2000 onward (average over levels 20 to 80).

### Honest reading

* The model earns about the benchmark's return with about 26% less volatility, so its Sharpe ratio is higher at every level from 20 to 100 in the holdout (level 0 is lower: 0.22 vs 0.25; level 10 is lower: 0.356 vs 0.365), and its worst falls are 32% to 44% of the benchmark's.
* The Sharpe gain is not statistically significant on its own: one-sided stationary-bootstrap p-values (levels 40, 60, 80) are 0.23 to 0.37 in the holdout and 0.09 to 0.17 over the full record. The drawdown reduction is large and shows up in every crisis listed above.
* It has losing stretches. By decade at level 60 its Sharpe ratio was below 60/40's in 1975-1984, 1985-1994 and 2015-2024, mostly stretches when markets fell and rebounded within months and the trend rule sold near the bottom.
* It needs to act on time. With signals followed a full month late, the Sharpe gain at level 60 is -0.06 in the design period and +0.05 in the holdout. Tripling trading costs to 30 bp gives +0.08 and +0.08.
* It trades about 1.6 times the portfolio a year at level 60, mostly small risk adjustments. In a taxable account that creates taxable gains.
* Forecast calibration: each January since 1975 the level-50 model gave a 90% range for the next 12 months from its record to that date. 5 of 51 years fell outside, all above the range, against about 5 expected.

**Live record.** From October 2026, each month's positions for every level are appended to [v3_signal_log.csv](riskpath_quant/data/v3_signal_log.csv) and never rewritten (2 months so far, latest November 2026).

<!-- RESULTS:END -->

## v4: Diversified trend (research model, offered as a choice)

Protocol committed before any result: [docs/v4_protocol.md](docs/v4_protocol.md). Code: [v4_data.py](riskpath_quant/v4_data.py), [v4_model.py](riskpath_quant/v4_model.py), [v4_research.py](riskpath_quant/v4_research.py). Results: [v4_design.json](riskpath_quant/long_history_outputs/v4_design.json), [v4_research.json](riskpath_quant/long_history_outputs/v4_research.json).

**Why these five assets.** Diversification is about economic environments, not the number of funds: growth (US stocks VTI, developed ex-US stocks VEA), recession and deflation (10- and 20-year Treasuries IEF, TLT), inflation and currency shocks (gold GLD). Each has real month-end history from 1975 or earlier. TLT carries more risk per dollar than IEF, so bonds can take a real share of the budget without borrowing.

**Why not more.** Investment-grade credit has no clean public month-end total-return history before 1986 (FRED now serves three years of the ICE index; Moody's Baa yields are monthly averages before 1986), and it is Treasuries plus a slice of stock risk. REITs may not be redistributed and fell more than 60% with stocks in 2008, one reason v2 failed. Commodities, emerging markets and TIPS have no free real history from the 1970s.

**Data.** Developed ex-US: Ken French international index (MSCI data, EAFE weights) for 1975-1990, then Ken French Developed ex US; correlation 0.997 where they overlap. Gold: World Bank monthly average price less 0.40% a year until November 2004, then GLD. Averages understate gold's volatility (ratio 0.79 against GLD), so risk estimates scale those months by sqrt(1.5) and every trend signal skips the latest month.

**The model, each month end.**
1. Risk forecast: iterated EWMA (Johansson, Ogut, Pelger, Schmelzer and Boyd 2023): 6-month volatility, 24-month correlation of volatility-scaled returns. When CPI inflation is 4% or more, stock-Treasury correlations are floored at +0.3 (Campbell, Pflueger and Viceira 2020).
2. Trend: an asset is held only if its return over months t-12 to t-1 beat T-bills (Moskowitz, Ooi and Pedersen 2012).
3. Equal risk contribution among the assets that pass (Spinu 2013). HRP (Lopez de Prado 2016) was a tested variant.
4. Fragility: if the absorption ratio jumps (Kritzman, Li, Page and Rigobon 2011), use 75% of the budget.
5. Scale the equal-risk mix to the budget and hold the rest in T-bills; if the budget needs more than 100%, stay fully invested and shift toward stocks until it is used (amendment 1, made before the design grid).

**Test.** 16 variants on 1977-1999 only; the holdout was run once. Every variant had a lower Sharpe ratio than the plain stock/Treasury mix in the design period (mean gain -0.17 to -0.10), with smaller falls. Probability of backtest overfitting 0.52, above the 0.5 the protocol allows. In the holdout it beat the US and global 60/40 at the same risk but not Core, so by its own rules it did not replace Core as the default.

**Why it earns less than you might expect.** Since 2000, developed ex-US stocks returned 5.6% a year against 8.4% for US stocks, with a 0.85 correlation, so VEA replaced some of the better asset without cutting much risk. Long Treasuries fell with stocks in 2022. Gold lost value for most of 1980-1999, the design period, before returning 9.7% a year after 2000. Equal risk puts less in stocks than a 60/40 at middle levels, and five trend signals trade more than two. Where it should help: long inflation, a weak dollar, or a decade in which US stocks stop leading.

## Earlier models

v2 (a 28-ETF Black-Litterman model, retired because 47% of its history was backfilled and it carried more risk than a 60/40 at the same level) and the original five-TSP-fund study are documented in [docs/legacy.md](docs/legacy.md). Their code stays in `riskpath_quant/` for the record.

## Reproduce

```bash
cd riskpath_quant
python -m pip install -r requirements.txt
python -m pytest -q                  # numerical tests
python asset_history.py              # public data: Ken French and FRED (needs internet)
python asset_research.py design      # the design-stage grid, 1965-1999 only
python asset_research.py holdout     # the frozen choice on 2000+, plus every variant
python asset_research.py robustness  # late signals, higher costs, decades, crises, equal risk
python asset_site.py                 # web/data/site.json and web/data/paths.bin
python readme_results.py             # the Results section of this README, from the result files
```

GitHub Actions rebuilds the data, the holdout, the website and this README's results monthly ([asset-history.yml](.github/workflows/asset-history.yml)).

| File | Purpose |
|---|---|
| [asset_history.py](riskpath_quant/asset_history.py) | Monthly returns and daily realized risk from Ken French and FRED |
| [asset_model.py](riskpath_quant/asset_model.py) | Risk budget, trend, risk forecast, allocation, walk-forward |
| [asset_research.py](riskpath_quant/asset_research.py) | Protocol, design grid, holdout, bootstrap p-values, robustness |
| [asset_site.py](riskpath_quant/asset_site.py) | Website data, simulated futures, calibration, signal log |
| [readme_results.py](riskpath_quant/readme_results.py) | Writes this README's Results section from the result files |
| [test_asset_model.py](riskpath_quant/test_asset_model.py) | No look-ahead, valid weights, budget respected |
| [web/](web/) | Website (`index.html`, `app.js`, `styles.css`, vendored ECharts) |

## Limitations

* Core holds two risky assets, and US stocks and Treasuries had an unusually good century, for model and benchmark alike.
* The institutional lab starts in July 2000, when TIPS fund data begins. That gives a 12-year design period and a 14-year holdout, too short to separate a real Sharpe edge from luck.
* Before November 2008, BlackRock's track is a reconstruction. Yale-style and All Weather-style are public recipes, not those institutions' real portfolios. Index-fund returns include each fund's fees.
* Monthly decisions miss falls within a month (1987 is Core's worst crisis). The rules assume trading at the month-end close on month-end data; in practice one trades a day later.
* Simulated futures resample the model's own record, so they assume the future looks like the past.
* Risk levels are illustrative, not a suitability assessment. Nothing here is investment advice.

**Author:** Yunhao (Cayden) Wan
