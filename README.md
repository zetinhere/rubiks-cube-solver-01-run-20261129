# Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/zetinhere/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/zetinhere/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

An entry for make.fun's **"Build the best Rubik's Cube solver, 29 November 2026"** bounty
($175 in USDC): one program answers a set of 10 scrambled 3x3x3 cubes in a single run, as
short as it can, in the half-turn metric.

## How it works

My own implementation of Herbert Kociemba's two-phase algorithm, written from scratch in
`solver.mjs` (my own cubie cube, my own coordinate and table generation, my own search driver):

- **Coordinates:** corner twist (3^7), edge flip (2^11), slice-edge position (495), corner-6
  and edge-6 permutations (20,160 each), and the partial edge permutations used to merge them.
- **Tables, all generated at run time** (nothing is shipped as a lookup table, so the repo
  stays far under the 1 MiB limit): move tables for every coordinate, (flip,slice) and
  (twist,slice) phase-1 pruning tables, permutation-only lower-bound tables, and the
  (corner-6 / edge-6, slice, parity) phase-2 pruning tables.
- **Search, deterministic (node-counted, never the clock):** one ascending pass over phase-1
  depth (at most 12 — the diameter of the phase-1 problem). The first solution of at most 22
  moves comes from the smallest depth that yields one, so no cube is ever left unanswered,
  and the same pass keeps improving it as the best length shrinks, within a fixed node budget
  per cube. Phase-1 pruning is strengthened by a whole-solution bound from the permutation
  coordinates; phase-1 leaves are de-duplicated and phase-2 results memoised, so the
  iterative-deepening passes do not redo expensive phase-2 searches.

## Results (practice set, `grade-local`)

| | score |
|---|---|
| This solver | **662,300** |
| House baseline (two-phase 1.0.0) | 564,967 |

Solutions of 16–21 moves (par 14–16), every cube solved and verified against the kit's
checker. One run takes ~14 s on one CPU for a set of 10 (limit 60 s), including the ~1.7 s
of table generation shared across the set.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22+, no dependencies, no network. `main.ts` is plain JavaScript (erasable TypeScript).

## Layout

- `main.ts` — the driver: reads `/input/<id>/cube.txt`, writes `/output/<id>/solution.txt`.
- `solver.mjs` — the solver (cube, coordinates, tables, search).
- `.makefun/owner.json` — the claim file naming the entry's payout wallet.
