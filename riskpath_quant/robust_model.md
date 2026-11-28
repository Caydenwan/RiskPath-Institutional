# RiskPath 2: allocation reliability

## Robust personal allocation

The personal optimizer, both public TSP and the 28-ETF universe, retains its long-only constraints, risk-preference mapping and existing mean/correlation shrinkage. It minimizes the following annualized objective:

`0.5 * lambda * w' Σ w - w' μ + sqrt(12 / n) * sqrt(w' Σ w)`

Here `n` is the longest selected training window and the last term is one approximate standard error of estimated annual mean return. The scaling is an illustrative IID approximation, not a calibrated uncertainty bound; serial dependence and model-selection effects can invalidate it. It is a fixed research choice, not tuned to the test period. This penalizes overconfident high-volatility estimates, but does not guarantee better returns or diversification. The classical efficient frontier remains an independent reference using the unpenalized estimated moments.

## Allocation sensitivity and attribution

Forty-eight deterministic six-month joint circular block resamples of the selected history are re-optimized. The displayed 10th and 90th percentiles describe allocation sensitivity; they are **not** market-return or confidence intervals. At least 24 feasible optimizations are required to report ranges. For a goal-selected candidate, the chosen score/cash-mix recipe is held fixed; this is not a full re-selection of the goal planner across resamples. A fixed-policy target is stable by design. Liability-aware ranges are withheld until aligned liability resampling is available.

The effective number of holdings is `1 / sum(w_i^2)`. Median reallocation is the median half-L1 distance from the selected target to resampled targets, not realized trading turnover. Asset-level signed variance contribution is `w_i (Σw)_i / (w'Σw)`; the shares reconcile to the total estimated variance and can be negative.

## Walk-forward comparison

On request, personal Research compares the robust strategy against an adaptive unpenalized baseline and the existing benchmarks on identical historical test dates, costs and quarterly rebalance dates. During personal robust validation only, a smooth gross-turnover penalty uses the actual previous drifted portfolio rather than a fabricated current holding. Its coefficient is four times the per-traded-dollar cost to express the quarterly cost on the annual objective scale. Entry costs and subsequent realized costs are still deducted from backtest NAV. The live target optimization does not assume an existing portfolio.

Results remain retrospective, with a short common sample, fixed-universe selection bias and no held-out model-selection period. Neither preference scores nor simulated path counts establish suitability or calibrated future probabilities. No vendor data or credentials are published; public analyses retain the dated government-published five-fund TSP data.
