# RiskPath research engine

Python code behind the website. See the [project README](../README.md) for method and results.

## Run

```bash
python -m pip install -r requirements.txt matplotlib yfinance
python -m pytest -q
python etf_data.py      # ETF prices to private_data/ (never committed) and data/factors.csv
python backfill.py      # private_data/etf_backfilled_returns.csv, long_history_outputs/etf_backfill.csv
python etf_site.py      # ../web/data/site.json and ../web/data/paths.bin
```

For local front-end work without the private prices, point `RISKPATH_SITE_OUT` at a scratch folder so nothing under `web/data` is overwritten.

## Modules

| File | What it does |
|---|---|
| [etf_data.py](etf_data.py) | yfinance monthly total returns (private) and the public factor library |
| [backfill.py](backfill.py) | Per-ETF factor regression, zero-alpha backfill with shared-donor residuals |
| [etf_model.py](etf_model.py) | Black-Litterman expected returns, sleeve guard rails, mean-variance allocation |
| [etf_site.py](etf_site.py) | Everything the site shows, plus the simulated wealth tables |
| [etf_universe.py](etf_universe.py) | ETF names, holdings and roles |
| [scenarios.py](scenarios.py) | Economic phase tables and phase-drawn stress paths |
| [estimation.py](estimation.py) | Window blend, Ledoit-Wolf correlation shrinkage, Black-Litterman |
| [long_history_data.py](long_history_data.py) | Public Ken French and FRED data, TSP proxies, economic phases |
| [long_history_study.py](long_history_study.py) | TSP supporting study (walk-forward, risk-matched estimator test, calibration) |
| Other modules | Shared helpers and the TSP planner used by the supporting study |
