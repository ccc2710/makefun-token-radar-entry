# Token Launch Radar

[![token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/c/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/ccc2710/makefun-token-radar-entry/rank.svg)](https://make.fun/c/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/ccc2710/makefun-token-radar-entry/reward.svg)](https://make.fun/c/token-radar-01)

A token launch radar for [make.fun's Build the best token launch radar](https://make.fun/c/token-radar-01) bounty. It reads the sealed DefiLlama snapshot (2026-11-14), ranks every pre-token protocol by an implied value it derives from the snapshot's own figures, and gives each one a concrete farm plan.

## The model

```
implied_value_usd = TVL × category multiple × growth factor × age factor
```

- **Category multiple**: the median mcap/TVL of the token-bearing protocols in the same category (whole-field median where a category has too few comparables). Token-bearing protocols are the yardstick only — they are never ranked.
- **Growth factor**: `1 + 0.6 × clamp(change_7d, −30, +30) / 100`, from the protocol's own seven-day TVL change. The +4448% outlier is clamped, not chased.
- **Age factor**: `1 + min(age_days, 1500) / 1500 × 0.5`, so a protocol that has run longer with no token carries more pent-up launch value, capped at +50%. A missing `listed_at` takes the watchlist's median age.

The board ranks every launch candidate (198 on this snapshot): all 40 watchlist protocols plus the pre-token protocols below the floor that pass the same rule — no wrapped, staked or bridged product of a token that already trades, no version fork, no exchange. Each row also carries two drivers: the snapshot facts that put it at its rank.

## The dashboard

`dashboard/` is a static page with no network and no framework: a sortable, filterable board, a detail view per protocol (value breakdown, drivers, farm plan with gas cost and time), and a yardstick panel showing where every multiple comes from.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

Requires Node.js 22.18 or later. The program runs twice and writes the same bytes both times: no clocks, no randomness, no network. It writes `board.json`, `data.js`, `dashboard/` and `screenshots/` into the output directory, then `dossier.json`.

## License

MIT
