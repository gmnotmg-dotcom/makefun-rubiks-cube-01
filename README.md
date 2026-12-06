# Rubik's Cube Solver — make.fun bounty entry

[![make.fun bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/gmnotmg-dotcom/makefun-rubiks-cube-01/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/gmnotmg-dotcom/makefun-rubiks-cube-01/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver for the [make.fun bounty "Build the best Rubik's Cube solver, 6 December 2026"](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206).

## How it works

Herbert Kociemba's two-phase algorithm, implemented from scratch in a single file
(`main.ts`, no dependencies):

- **Phase 1** drives the cube into the subgroup G1 = ⟨U, D, R2, F2, L2, B2⟩ (all
  corners and edges oriented, the four middle-slice edges in the slice), using the
  twist / flip / slice coordinates with pruning tables built at startup.
- **Phase 2** solves inside G1 by iterative deepening, with pruning tables over the
  corner-permutation, edge-permutation and slice-permutation coordinates.
- The search is a deterministic depth-first search bounded by a **fixed node budget
  per cube** (never by the clock), so two runs write byte-identical answers. It keeps
  searching after its first solution and returns the shortest one the budget finds.
- The whole search runs on **three phase-1 axes** (U/D, F/B, R/L, via whole-cube
  rotations) and keeps the shortest solution of the three.

## Local results (practice set, official kit scorer)

| | score (of 1,000,000) | mean moves |
|---|---|---|
| This solver | **682,179** | 19.4 |
| House baseline (two-phase 1.0.0) | 585,405 | 21.9 |

All 10 practice instances solved, deterministic (two runs byte-identical), ~16 s
for the whole set (limit 60 s).

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/cube.txt` (54-letter Kociemba facelet string) and writes
`/output/<id>/solution.txt` for each instance.

## License

MIT — see `LICENSE`.
