# RiskPath v4 research protocol

Committed before any v4 result was computed. Every later choice that is not written here is a
departure from the protocol and is reported as one.

## Why v4

v3 holds US stocks, 10-year Treasuries and T-bills. Its risk level is a risk budget, but with two
risky assets the budget can only be spent by moving between stocks and bonds, so in practice the
level behaves like a stock share. v4 spreads the same budget across five asset classes, the way
institutional multi-asset portfolios are built.

## What we already know (hindsight we cannot remove)

The 2000-2026 holdout has been seen through v3 and through ordinary market knowledge. We know gold
rose strongly after 2001, that non-US stocks lagged US stocks after 2010, that long Treasuries lost
heavily in 2022 and that trend rules did well in 2008 and 2022. The holdout is therefore a weaker
test than v3's was. The clean test is the live signal log, which starts when v4 is frozen.

## Assets

Only asset classes with real, public, month-end history back to the mid-1970s. Nothing is backfilled
by a model.

| Code | Asset class | History | Fund |
|---|---|---|---|
| EQ | US stock market, total return | Ken French (CRSP), 1926+ | VTI |
| INTL | Developed markets ex US, US dollars | Ken French international index (MSCI, EAFE weights) 1975-01 to 1990-06, then Ken French Developed ex US market 1990-07+ | VEA |
| T10 | 10-year Treasury, constant maturity | FRED DGS10 month-end, par-bond return | IEF |
| T20 | 20-year Treasury, constant maturity | FRED DGS20 month-end (DGS30 in 1987-1993) | TLT |
| GOLD | Gold bullion | World Bank monthly average price 1975-01 to 2004-11, less 0.40% a year; GLD total return 2004-12+ | GLD |
| CASH | One-month T-bill | Ken French RF | BIL |

Left out, and why:
- Investment-grade credit. No clean month-end total-return history before 1986 is publicly available
  (FRED now serves only three years of the ICE index; Moody's Baa yields are monthly averages before 1986).
  Economically it is Treasuries plus a slice of equity risk, and it fell with stocks in 2008.
- REITs. Nareit's index may not be redistributed, and REITs fell more than 60% with stocks in 2008.
  v2 failed partly because REITs, BDCs and high yield all fell with stocks in that crisis.
- Commodities, emerging markets, TIPS. No free real history from the mid-1970s.

Gold before December 2004 comes from monthly average prices. Averaging understates volatility (for a
random walk the variance of average-to-average returns is about two thirds of the true variance) and
creates positive lag-1 autocorrelation that would flatter a trend rule. Two fixed corrections:
1. Risk estimates multiply pre-December-2004 gold returns by sqrt(1.5) before estimation.
2. Every trend signal, for every asset, skips the latest month (12-1 momentum). The averaging
   autocorrelation sits at lag 1, so skipping one month removes it from the signal.

## Risk levels and benchmarks

Level L (0 to 100) has the same risk budget as in v3: the long-run volatility of L% US stocks and
(100 - L)% 10-year Treasuries, rebalanced monthly, measured on an expanding window up to the prior
month end. Level 60 takes the risk of a 60/40. The level is a risk budget, not a stock share.

Benchmarks, all rebalanced monthly and charged the same costs:
1. US L/(100-L): L% EQ and the rest T10 (as v3).
2. Global 60/40: 36% EQ, 24% INTL, 40% T10.
3. Static risk parity: the same five assets, equal risk contribution, scaled to the level's budget,
   no trend rule, no stress overlays. This separates what diversification adds from what the rules add.
4. v3, frozen, same level.

## The model (each month end t, using data up to t only; weights apply to month t+1)

1. Risk forecast (Johansson, Ogut, Pelger, Schmelzer and Boyd 2023, iterated EWMA).
   Volatility per asset, then the correlation of volatility-scaled returns with a 24-month half-life.
   Variant R-fast: daily realized volatility (one month) for EQ, T10, T20; monthly EWMA volatility
   with a 3-month half-life for INTL and GOLD. Variant R-slow: monthly EWMA volatility with a
   6-month half-life for all five.
2. Inflation stress (Campbell, Pflueger and Viceira 2020). Variant on/off. When CPI inflation over the
   prior 12 months, as known one month later, is 4% or more, every stock-Treasury correlation is
   floored at +0.3 and the matrix is repaired to be positive semidefinite.
3. Trend (Moskowitz, Ooi and Pedersen 2012). Always on. An asset is held next month only if its
   return from month t-12 to t-1 beats cash over the same months. Otherwise its weight is zero.
4. Anchor portfolio among the assets that pass the trend rule. Variant A-ERC: equal risk contribution.
   Variant A-HRP: hierarchical risk parity (Lopez de Prado 2016; single linkage on correlation
   distance, quasi-diagonal ordering, recursive bisection with inverse-variance splits).
5. Fragility (Kritzman, Li, Page and Rigobon 2011). Variant on/off. Absorption ratio = share of
   variance of the 12-month correlation matrix of the five assets explained by its first eigenvector.
   If its standardized shift (current value minus its mean over the prior 60 months, divided by their
   standard deviation) is above 1, the level's risk budget is multiplied by 0.75 that month.
6. Final weights (Boyd, Johansson, Kahn, Schiele and Schmelzer 2024, constrained Markowitz).
   Let a be the anchor and s = budget / vol(a). Choose w to minimize (w - s a)' S (w - s a)
   subject to w >= 0, sum(w) <= 1 (no leverage), w' S w <= budget^2, and w = 0 for assets the trend
   rule switched off. The rest is T-bills. When s <= 1 this is simply s a. When the budget needs
   leverage, it is the unlevered portfolio closest in risk to the levered anchor, which tilts toward
   the higher-volatility assets.
7. Costs: 10 bp a year of fund costs and 10 bp per dollar traded, as in v3. No trade bands.

16 variants = 2 risk forecasts x 2 anchors x inflation stress on/off x fragility on/off. No other
setting is tuned. Not included: regime models such as Princeton's statistical jump model (more
parameters than a 23-year design period can support), return forecasts of any kind.

## Design period and selection

Data start 1975-01. The first 24 months warm up the estimates. Design period 1977-01 to 1999-12.

For each variant and each level in {20, 30, 40, 50, 60, 70, 80}: Sharpe ratio gain over benchmark 1
and maximum drawdown. Score = mean Sharpe gain across the seven levels. Eligible only if the
maximum drawdown is no deeper than benchmark 1's at every one of the seven levels. Highest score
wins; ties go to the simpler variant (fewer overlays switched on, then ERC, then R-slow).

Overfitting checks on the design period, before the holdout is run:
- Probability of backtest overfitting (Bailey, Borwein, Lopez de Prado and Zhu), combinatorially
  symmetric cross-validation, 16 contiguous blocks, on the 16 variants' level-60 monthly excess
  returns, ranked by Sharpe ratio.
- Deflated Sharpe ratio of the chosen variant at level 60 with N = 16 trials.
Gate: if PBO is above 0.5 the holdout is still run once and published, but v4 is labelled as not
supported by its design period and does not replace v3.

## Holdout, run once

2000-01 to the latest month. For every level: return, volatility, Sharpe, maximum drawdown, worst
12 months, turnover. Equal-risk comparisons against benchmarks 1 and 2 as in v3 (highest v4 level
whose realized volatility is no higher), with one-sided stationary-bootstrap p-values (12-month
mean blocks, 2,000 draws) for the Sharpe and drawdown gaps. Sharpe ratios also reported with Lo's
(2002) serial-correlation adjustment. Crisis windows as in v3.

## What replaces what

v4 replaces v3 on the website only if PBO <= 0.5 and, at equal realized risk in the holdout, v4's
maximum drawdown is no deeper than v3's at the 60/40-matched level. Otherwise v3 stays and v4 is
published as research. Either way, every number above is published.

## Expected result, written down in advance

Adding non-US stocks will likely lower return after 2010. Gold and long Treasuries should cut
drawdowns in slow bear markets and in 2008, but long Treasuries hurt in 2022. The diversified model
should be at least as smooth as v3 at the same risk; whether it earns more is open.

## Amendment 1 (made before the design grid was run)

Step 6 as first written (the unlevered portfolio closest in risk to the levered anchor) underspent the
budget at high levels. In a smoke test of one variant (R-slow, A-ERC, no overlays) on the design
period, level 90 realized 10.9% volatility against a budget near 14%, and levels 60 to 100 held
almost the same portfolio. That makes the risk levels meaningless at the top, so step 6 is replaced
before any variant is scored:

6. Final weights. If the anchor scaled to the budget fits in 100% of capital, hold it and keep the rest
   in T-bills. Otherwise stay fully invested and move money from the anchor toward its growth sleeve
   (its stock holdings; if no stock passes the trend rule, the most volatile asset it holds) until
   forecast volatility reaches the budget, or the growth sleeve is all that is left.

The smoke test also showed that variant's design-period Sharpe ratio at levels 30, 60 and 90 (about
0.44 to 0.47), and, after the change, its design-period volatility and average weights at levels 0 to
100 (to confirm the budget is now spent). No other design-period number and no holdout number was
looked at before the grid.
