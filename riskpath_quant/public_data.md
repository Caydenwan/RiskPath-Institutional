# Data

RiskPath uses one dataset: monthly total returns of the five TSP funds (G, F, C, S, I), Jul 1990 to the latest completed month. File: [data/long_history_returns.csv](data/long_history_returns.csv). Build script: [long_history_data.py](long_history_data.py). Download hashes: [data/long_history_provenance.json](data/long_history_provenance.json).

## Published TSP returns (Dec 2019 to Aug 2026)

The five fund columns of these USPS Postal Bulletin publications, converted from percent to decimal monthly returns with month-end dates. Values are as published and may be revised. May and June 2022 include the TSP system transition's unusual reporting periods.

- [2020 bulletin 22562](https://about.usps.com/postal-bulletin/2020/pb22562/html/po_001.htm): Dec 2019 to Oct 2020
- [2021 bulletin 22585](https://about.usps.com/postal-bulletin/2021/pb22585/html/po_001.htm): Nov 2020 to Oct 2021
- [2022 bulletin 22611](https://about.usps.com/postal-bulletin/2022/pb22611/html/po_001.htm): Nov 2021 to Oct 2022
- [2023 bulletin 22640](https://about.usps.com/postal-bulletin/2023/pb22640/html/po_001.htm): Dec 2022 to Nov 2023, plus [22635](https://about.usps.com/postal-bulletin/2023/pb22635/html/po_001.htm) for Nov 2022
- [2024 bulletin 22665](https://about.usps.com/postal-bulletin/2024/pb22665/html/po_001.htm): Dec 2023 to Nov 2024
- [2025 bulletin 22690](https://about.usps.com/postal-bulletin/2025/pb22690/html/po_001.htm): Dec 2024 to Sep 2025
- [2026 bulletin 22712](https://about.usps.com/postal-bulletin/2026/pb22712/html/po_001.htm): Oct 2025 to Aug 2026

The raw transcription is kept in [web/public-tsp-returns.csv](../web/public-tsp-returns.csv).

## Earlier months: public index proxies

| Fund | Proxy | Source |
|---|---|---|
| G | Prior month-end average of 5Y and 10Y Treasury yields / 12 (no price risk, like the fund) | FRED DGS5, DGS10 |
| F | Total return of a 7-year constant-maturity par Treasury bond | FRED DGS7 |
| C | US market return (Mkt-RF + RF) | Ken French Data Library |
| S | 50/50 mid (Med 40) and small (Lo 30) size portfolios, value weighted | Ken French Data Library |
| I | Developed ex US market return in USD (Mkt-RF + RF) | Ken French Data Library |

How close the proxies are, on the 81 months where both exist: [long_history_outputs/proxy_validation.csv](long_history_outputs/proxy_validation.csv). Correlations are 0.92 (F) to 0.99 (G, C, I). The F proxy is Treasuries only, while the real F Fund also holds mortgages and corporate bonds; the S proxy has the largest tracking error (about 6% a year).

The dataset is rebuilt monthly by the `Long-history data and study` GitHub Actions workflow.
