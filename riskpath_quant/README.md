# RiskPath research engine

Python code behind the website and the long-history study. One dataset: monthly returns of the five TSP funds, Jul 1990 to the latest completed month (published TSP returns from Dec 2019, public index proxies before). See the [project README](../README.md) for results.

## Run

```bash
python -m pip install -r requirements.txt matplotlib
python -m pytest -q                 # numerical tests
python long_history_study.py        # walk-forward, risk-matched test, calibration, report
python site_data.py                 # website data and browser engine copies
python long_history_data.py         # optional: rebuild the dataset from the sources (needs internet)
```

## Modules

| File | What it does |
|---|---|
| [long_history_data.py](long_history_data.py) | Downloads Ken French and FRED data, builds the fund proxies, checks them against published TSP returns, splices, writes `data/` |
| [long_history_study.py](long_history_study.py) | Out-of-sample study and report in `long_history_outputs/` |
| [site_data.py](site_data.py) | Precomputes `web/data/site.json` (Overview, Model dashboard, default plan) and copies engine modules to `web/py/` |
| [web_api.py](web_api.py) | `plan()`: the function the Plan page runs in Pyodide |
| [estimation.py](estimation.py) | Window blend, Ledoit-Wolf correlation shrinkage, Black-Litterman expected returns |
| [public_research.py](public_research.py) | Five-fund allocator used by the website |
| [personal.py](personal.py) | Risk score to risk aversion mapping |
| [goal_planner.py](goal_planner.py) | Goal search with bootstrap screening, confirmation and Wilson bounds |
| [forecast.py](forecast.py) | Block-bootstrap wealth simulation |
| [research.py](research.py) | Frontier, same-period validation and scenario diagnostics shown on the Research tab |
| [crisis.py](crisis.py) | Optional stress overlays (hypothetical, labeled as such on the site) |
| [factor_analytics.py](factor_analytics.py) | Factor-proxy regression shown on the Research tab |
| [engine.py](engine.py), [institutional.py](institutional.py) | Shared helpers (validation, metrics, sleeve definitions) imported by the modules above |

## Notes

- `data/long_history_returns.csv` is the only input. Each row has a `source` column: `tsp_published` or `proxy`.
- [public_data.md](public_data.md) documents both parts of the dataset.
- Earlier versions (28-ETF private data, CSV upload, synthetic demos, institutional experiment outputs) are preserved on the `archive/etf-api-institutional-ui` branch.
