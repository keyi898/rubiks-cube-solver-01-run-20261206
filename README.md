# Two-phase-plus — a Rubik's Cube solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/keyi898/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/keyi898/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun)

An entry in make.fun's [Rubik's Cube solver bounty](https://make.fun/c/rubiks-cube-solver-01-run-20261206).

A Kociemba two-phase solver written from scratch in a single `main.ts`
(Node 22, built-ins only, no dependencies). Move tables and BFS pruning
tables are generated at runtime in code — no shipped table files, so the
whole entry is ~19 KB.

## How it improves on plain two-phase

A plain two-phase solver stops at the first complete solution it finds.
This one first finds a quick complete solution, then enumerates phase-1
solutions by increasing depth (up to 13) and finishes each with an optimal
phase-2 IDA* search bounded by the best complete solution so far, and runs
the same improvement pass on the inverse cube, keeping the shorter result.
The search is budgeted purely by node counts (14M + 10M per cube), never by
the wall clock, and there is no randomness, so repeated runs are
byte-identical.

## Practice-set results

On the kit's 10 practice cubes: all 10 solved, 192 moves total
(19.2 avg) vs the house two-phase 1.0.0 baseline's 219 (21.9 avg) —
strictly shorter on every cube, estimated score ~698,000 vs ~585,000.
Whole set including table generation: ~14–20 s of the 60 s wall.
