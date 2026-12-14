# Institutional lab: protocol (written before any strategy was run)

Frozen 2026-12-11, before the design grid below was run. The only thing looked at before writing it was
data quality: each fund series against its ETF twin (correlations 0.91 to 0.999).

## Question

Real institutions publish how they split money across asset classes. Can a rule that uses the same
building blocks, and decides each month how much risk to take and where, beat them at the same risk?

## Building blocks (monthly, dividends reinvested, net of each fund's own fees)

| Sleeve | Fund | Monthly data from |
|---|---|---|
| US large cap | Vanguard 500 Index (VFINX) | 1980 |
| US mid cap | Vanguard Mid-Cap Index (VIMSX) | 1998 |
| US small cap | Vanguard Small-Cap Index (NAESX) | 1980 |
| Developed ex-US | Vanguard Developed Markets Index (VTMGX); Ken French developed ex-US before 1999-09 | 1999 |
| Emerging markets | Vanguard Emerging Markets Index (VEIEX) | 1994 |
| US bonds | Vanguard Total Bond Market Index (VBMFX) | 1986 |
| Non-US bonds, USD hedged | PIMCO International Bond (PFORX) | 1992 |
| TIPS | Vanguard Inflation-Protected Securities (VIPSX) | 2000-06 |
| REITs | Vanguard Real Estate Index (VGSIX) | 1996 |
| Long Treasuries | Vanguard Long-Term Treasury (VUSTX) | 1986 |
| Intermediate Treasuries | Vanguard Intermediate-Term Treasury (VFITX) | 1991 |
| Commodities | PIMCO CommodityRealReturn (PCRIX) | 2002-07 |
| Gold | GLD from 2004-12, World Bank monthly average less 0.40% a year before | 1975 |
| Cash | T-bills (the CASH series of data/v4_history.csv) | 1962 |

Prices are Yahoo Finance month-end closes adjusted for dividends (`inst_fetch.py`). Lab window:
2000-07 (first full month with TIPS) to the latest month end.

## The institutions (fixed; not tuned)

1. **BlackRock iShares Core Allocation ETFs**: AOK (30/70), AOM (40/60), AOR (60/40), AOA (80/20).
   Real fund returns from 2008-12. Before that, the same mix of sleeves, with weights estimated from the
   funds' own 2008-12 onward returns by returns-based style analysis (Sharpe 1992: least squares,
   weights non-negative and summing to one, sleeves = US large, mid, small, developed, emerging, US bonds,
   non-US bonds). Labelled as a reconstruction.
2. **Vanguard LifeStrategy**: VASIX (20/80), VSCGX (40/60), VSMGX (60/40), VASGX (80/20). Real fund
   returns over the whole window.
3. **Yale-style endowment** (David Swensen, *Unconventional Success*, 2005): 30% US stocks (Vanguard Total
   Stock Market), 15% developed ex-US, 5% emerging, 20% REITs, 15% TIPS, 15% intermediate Treasuries.
   Monthly rebalanced. Before TIPS data, the TIPS share goes to intermediate Treasuries.
4. **All Weather-style** (the public approximation popularised in Tony Robbins, *Money: Master the Game*,
   2014; not Bridgewater's fund): 30% US stocks, 40% long Treasuries, 15% intermediate Treasuries,
   7.5% gold, 7.5% commodities. Before 2002-08 the commodity share is held in gold. Monthly rebalanced.
5. **US 60/40**: 60% Vanguard Total Stock Market, 40% Vanguard Total Bond Market. Monthly rebalanced.

Replicas pay 10 bp per dollar traded when they rebalance. Real funds are taken as reported.

## Our strategy

Universe: the 13 sleeves above plus cash. A sleeve is eligible once it has 24 months of data.
Each month end, using only data up to that month end:

1. **Risk forecast**: EWMA volatility per sleeve (half-life H months), EWMA correlation of
   volatility-scaled returns (24-month half-life) over the eligible sleeves.
2. **Trend**: a sleeve is held only if its trend is up. Rule T is either 12-1 momentum above cash
   (Moskowitz, Ooi and Pedersen 2012) or price above its 10-month average (Faber 2007).
3. **Anchor** (how the money is split among sleeves that pass): A is either equal risk contribution
   (risk parity; Maillard, Roncalli and Teiletche 2010) or the Yale-style weights above, renormalised.
4. **Risk budget**: scale the anchor so its forecast volatility equals the chosen target. If that
   needs more than 100% of capital, stay fully invested and shift toward the stock sleeves until the
   target is reached (as in v4 amendment 1). No leverage, no shorting. The rest sits in T-bills.
5. Costs: 10 bp per dollar traded. No extra fee (the sleeves already net their fund fees).

Risk targets: 3% to 14% volatility a year, in 1-point steps.

Grid: H in {3, 6} x T in {12-1, 10-month average} x A in {risk parity, Yale} = 8 variants.

## Choosing one variant (design period 2000-07 to 2012-12 only)

Score = mean Sharpe ratio over targets 5% to 12%. Highest score wins; ties go to the simpler
variant (risk parity before Yale, 12-1 before 10-month, H=6 before H=3). PBO by CSCV over the 8
variants (16 blocks) and the deflated Sharpe ratio are reported. The choice is frozen in code before
any holdout number is computed.

## Holdout (2013-01 onward) and the comparison

For each institutional point (every fund or mix above), take our frozen strategy at the highest
target whose realised volatility over the same months is not above the institution's. Report return,
volatility, Sharpe, max drawdown; a stationary-bootstrap p-value for the Sharpe gain and for the
drawdown gain (Politis and Romano; 12-month blocks). Also show everything for the full window and the
design window, and the 2000-02, 2008 and 2022 drawdowns.

Win is declared for a comparison only if our Sharpe is higher with p < 0.10. Anything else is
reported as it is.

## What we expect

The design window has two bear markets, where trend rules shine. The holdout is mostly a long US stock
bull market, where trend rules and risk parity usually lag a fixed stock-heavy mix on return. A result
of "lower drawdowns, similar or lower return" would be ordinary, not a failure of the test.

## Corrections after the first run (code bugs, not changes to the rules)

1. 2026-12-11, before the choice: the 12-1 trend rule subtracted the cash return across columns instead of
   rows, so it held nothing. Fixed before any variant was chosen.
2. 2026-12-14, after the holdout had been run once: a sleeve became eligible one month before it had enough
   volatility-scaled history, which left the whole month's risk forecast empty and put every variant in cash
   for one month (Jul 2002 when TIPS joined, Aug 2004 when commodities joined). Found by automated code
   review. Fixed and the design stage rerun under the same rule: the same variant is chosen (score 0.556
   against 0.556 for the 6-month version), PBO 0.85 (was 0.88), deflated Sharpe 0.94 (was 0.95). Holdout
   results are unchanged because both months are before 2013. The 2000-02 crisis losses are larger than
   first shown (target 9%: -12.5%, not -8.3%), because the bug had moved the portfolio to cash in Jul 2002.
