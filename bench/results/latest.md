# boci vs oci benchmark

2026-12-19T18:03:53.831Z · oci 3.98.0 · 10 runs/scenario · 2 CPUs · Bun 1.5.0

Times in ms (median of runs after the first; "first" = first run). RSS = peak resident memory.

| scenario                         | oci first | oci median |       boci first | boci median | speed-up | oci RSS MB | boci RSS MB | what it exercises                                                    |
| -------------------------------- | --------: | ---------: | ---------------: | ----------: | -------: | ---------: | ----------: | -------------------------------------------------------------------- |
| floor: runtime floor             |        57 |         41 |              149 |          14 |     2.9× |         10 |          10 | empty program: python3.12 vs compiled Bun binary                     |
| floor: import floor              |      7345 |       1680 |               43 |          44 |    38.0× |         90 |          31 | load the CLI's code: `import oci_cli.cli` vs the boci binary's entry |
| --version                        |      1681 |       1685 |               37 |          37 |    45.6× |         67 |          29 | pure start-up: no config, no network                                 |
| --help                           |      1763 |       1751 | differs from oci |             |        — |         68 |           — | start-up + root help rendering                                       |
| os --help                        |      2024 |       1825 |               46 |          47 |    38.8× |         71 |          32 | loads one service's command tree                                     |
| compute instance launch --help   |      8020 |       2926 |               66 |          63 |    46.2× |        151 |          37 | largest help pages (100+ options)                                    |
| usage error                      |      1841 |       1846 |               47 |          48 |    38.7× |         70 |          32 | unknown option: parse + error path                                   |
| os ns get                        |      2048 |       2035 |               56 |          55 |    37.2× |         72 |          34 | config + key load + sign + 1 request                                 |
| iam region list                  |      1956 |       1939 |               65 |          66 |    29.3× |         71 |          39 | 1 request, small list render                                         |
| os bucket list --all (20 pages)  |      2459 |       2425 |              197 |         195 |    12.4× |         78 |          45 | pagination: 20 sequential signed requests                            |
| compute instance list (5k items) |      5962 |       5855 |              631 |         650 |     9.0× |        202 |          99 | deserialize + render ~5 MB JSON                                      |
| … --query (5k items)             |      5221 |       5211 |              347 |         340 |    15.3× |        161 |          61 | JMESPath filter + projection over 5k items                           |
| … --output table (5k items)      |      5394 |       5440 |              337 |         342 |    15.9× |        160 |          59 | table rendering of 5k rows                                           |

Install footprint: oci 340 MB (Python venv) · boci 59 MB (single binary)
