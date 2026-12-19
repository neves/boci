# boci vs oci benchmark

2026-12-19T05:47:53.147Z · oci 3.98.0 · 10 runs/scenario · 2 CPUs · Bun 1.5.0

Times in ms (median of runs after the first; "first" = first run). RSS = peak resident memory.

| scenario                         | oci first | oci median |       boci first | boci median | speed-up | oci RSS MB | boci RSS MB | what it exercises                                                    |
| -------------------------------- | --------: | ---------: | ---------------: | ----------: | -------: | ---------: | ----------: | -------------------------------------------------------------------- |
| floor: runtime floor             |        71 |         39 |               14 |          14 |     2.8× |         15 |          11 | empty program: python3.12 vs compiled Bun binary                     |
| floor: import floor              |     13356 |       1748 |              137 |          44 |    39.6× |         96 |          32 | load the CLI's code: `import oci_cli.cli` vs the boci binary's entry |
| --version                        |      1590 |       1540 |               37 |          37 |    41.6× |         70 |          31 | pure start-up: no config, no network                                 |
| --help                           |      1991 |       1653 | differs from oci |             |        — |         70 |           — | start-up + root help rendering                                       |
| os --help                        |      1811 |       1650 |               52 |          48 |    34.7× |         74 |          33 | loads one service's command tree                                     |
| compute instance launch --help   |      7645 |       2633 |               62 |          64 |    41.5× |        154 |          37 | largest help pages (100+ options)                                    |
| usage error                      |      1699 |       1646 |               53 |          47 |    35.0× |         75 |          33 | unknown option: parse + error path                                   |
| os ns get                        |      1865 |       1836 |               68 |          56 |    32.6× |         75 |          35 | config + key load + sign + 1 request                                 |
| iam region list                  |      1774 |       1743 |               66 |          67 |    26.0× |         74 |          40 | 1 request, small list render                                         |
| os bucket list --all (20 pages)  |      2243 |       2280 |              197 |         202 |    11.3× |         81 |          46 | pagination: 20 sequential signed requests                            |
| compute instance list (5k items) |      5425 |       5302 |              639 |         637 |     8.3× |        205 |         101 | deserialize + render ~5 MB JSON                                      |
| … --query (5k items)             |      4765 |       4695 |              336 |         349 |    13.5× |        164 |          62 | JMESPath filter + projection over 5k items                           |
| … --output table (5k items)      |      5005 |       4926 |              335 |         332 |    14.8× |        163 |          60 | table rendering of 5k rows                                           |

Install footprint: oci 340 MB (Python venv) · boci 59 MB (single binary)
