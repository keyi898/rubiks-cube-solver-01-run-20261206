// Rubik's Cube solver: Kociemba two-phase, written from scratch for this entry.
// Strategy per cube: (1) a quick first solution (phase-1 IDA* to the subgroup
// <U,D,R2,F2,L2,B2>, then an optimal phase-2 IDA*) so a valid answer always exists;
// (2) an improvement pass that enumerates phase-1 solutions by increasing depth and
// finishes each with an optimal phase-2 search bounded by the best total so far;
// (3) the same improvement pass on the inverse cube, keeping the shorter result.
// All move and pruning tables are generated at startup from the cubie model below.
// The search is budgeted purely by node counts (no wall clock, no randomness), so
// repeated runs produce byte-identical output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------- cubie model ----------
// Corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB (0..7); edges UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR (0..11).
// A cube is {cp,co,ep,eo}: cp[i] = corner cubie sitting at position i, co[i] its twist, etc.
// The six quarter turns (U,R,F,D,L,B) as cubie permutations with orientation deltas:
const TURN = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function identity() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function clone(c) { return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() }; }
// c = c * m (apply move-cube m to cube c, in place)
function multiply(c, m) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const f = m.cp[i]; cp[i] = c.cp[f]; co[i] = (c.co[f] + m.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const f = m.ep[i]; ep[i] = c.ep[f]; eo[i] = (c.eo[f] + m.eo[i]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}
function invertCube(c) {
  const inv = identity();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}
// The 18 moves, numbered face*3+power (power 0 = quarter CW, 1 = half, 2 = quarter CCW).
const MOVES = [];
for (let face = 0; face < 6; face++) {
  let cur = identity();
  for (let p = 0; p < 3; p++) { cur = multiply(clone(cur), TURN[face]); MOVES.push(cur); }
}
const FACE_OF = (m) => (m / 3) | 0;
const MOVE_NAME = (m) => 'URFDLB'[FACE_OF(m)] + ['', '2', "'"][m % 3];
const INVERT_MOVE = (m) => FACE_OF(m) * 3 + (2 - (m % 3));

// ---------- facelet string -> cubie ----------
// Facelet layout (Kociemba order U,R,F,D,L,B, 9 per face, row by row as seen from outside,
// F at the bottom of U's picture and at the top of D's). Index = 9*faceIndex + (n-1).
const FIDX = (face, n) => 9 * 'URFDLB'.indexOf(face) + n - 1;
const CORNER_FACELETS = [
  [FIDX('U', 9), FIDX('R', 1), FIDX('F', 3)], [FIDX('U', 7), FIDX('F', 1), FIDX('L', 3)],
  [FIDX('U', 1), FIDX('L', 1), FIDX('B', 3)], [FIDX('U', 3), FIDX('B', 1), FIDX('R', 3)],
  [FIDX('D', 3), FIDX('F', 9), FIDX('R', 7)], [FIDX('D', 1), FIDX('L', 9), FIDX('F', 7)],
  [FIDX('D', 7), FIDX('B', 9), FIDX('L', 7)], [FIDX('D', 9), FIDX('R', 9), FIDX('B', 7)],
];
const EDGE_FACELETS = [
  [FIDX('U', 6), FIDX('R', 2)], [FIDX('U', 8), FIDX('F', 2)], [FIDX('U', 4), FIDX('L', 2)], [FIDX('U', 2), FIDX('B', 2)],
  [FIDX('D', 6), FIDX('R', 8)], [FIDX('D', 2), FIDX('F', 8)], [FIDX('D', 4), FIDX('L', 8)], [FIDX('D', 8), FIDX('B', 8)],
  [FIDX('F', 6), FIDX('R', 4)], [FIDX('F', 4), FIDX('L', 6)], [FIDX('B', 6), FIDX('L', 4)], [FIDX('B', 4), FIDX('R', 6)],
];
const CORNER_NAMES = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_NAMES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseFacelets(s) {
  const c = identity();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELETS[i][ori]] !== 'U' && s[CORNER_FACELETS[i][ori]] !== 'D') ori++;
    const a = s[CORNER_FACELETS[i][ori]], b = s[CORNER_FACELETS[i][(ori + 1) % 3]], d = s[CORNER_FACELETS[i][(ori + 2) % 3]];
    c.cp[i] = CORNER_NAMES.findIndex((n) => n[0] === a && n[1] === b && n[2] === d);
    c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELETS[i][0]], b = s[EDGE_FACELETS[i][1]];
    let j = EDGE_NAMES.findIndex((n) => n[0] === a && n[1] === b);
    if (j >= 0) { c.ep[i] = j; c.eo[i] = 0; }
    else { c.ep[i] = EDGE_NAMES.findIndex((n) => n[0] === b && n[1] === a); c.eo[i] = 1; }
  }
  return c;
}

// ---------- coordinates ----------
function twistCoord(c) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + c.co[i]; return t; }
function flipCoord(c) { let t = 0; for (let i = 0; i < 11; i++) t = t * 2 + c.eo[i]; return t; }
// Combinadic rank of the 4 positions holding slice edge cubies (8..11): 0..494.
const CNK = [];
for (let n = 0; n <= 12; n++) { CNK.push([]); for (let k = 0; k <= 12; k++) CNK[n].push(k === 0 || k === n ? 1 : k > n ? 0 : CNK[n - 1][k - 1] + CNK[n - 1][k]); }
function sliceCoord(c) {
  let rank = 0, seen = 0;
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) { seen++; rank += CNK[i][seen]; }
  return rank;
}
function permRank(p) { // Lehmer code of a permutation of 0..n-1
  let r = 0;
  for (let i = 0; i < p.length; i++) { let less = 0; for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) less++; r = r * (p.length - i) + less; }
  return r;
}
function permUnrank(r, n) {
  const avail = []; for (let i = 0; i < n; i++) avail.push(i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    let f = 1; for (let k = 2; k <= n - 1 - i; k++) f *= k;
    const idx = (r / f) | 0; r -= idx * f;
    out[i] = avail.splice(idx, 1)[0];
  }
  return out;
}
function cornerPermCoord(c) { return permRank(c.cp); }
function udEdgePermCoord(c) { return permRank(c.ep.slice(0, 8)); } // valid in phase 2 (slice edges in slice slots)
function slicePermCoord(c) { return permRank(c.ep.slice(8).map((v) => v - 8)); }

const GOAL_SLICE = sliceCoord(identity()); // 494 with the rank above

// Representative cubie for each coordinate value (for building move tables).
function repTwist(t) { const c = identity(); let s = 0; for (let i = 6; i >= 0; i--) { c.co[i] = t % 3; s += c.co[i]; t = (t / 3) | 0; } c.co[7] = (3 - (s % 3)) % 3; return c; }
function repFlip(f) { const c = identity(); let s = 0; for (let i = 10; i >= 0; i--) { c.eo[i] = f % 2; s += c.eo[i]; f = (f / 2) | 0; } c.eo[11] = s % 2; return c; }
function repSlice(r) {
  const c = identity();
  const pos = [];
  let rem = r;
  for (let k = 4; k >= 1; k--) { let i = k - 1; while (CNK[i + 1][k] <= rem) i++; pos.unshift(i); rem -= CNK[i][k]; }
  const others = [0, 1, 2, 3, 4, 5, 6, 7];
  let oi = 0, si = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = pos.includes(i) ? 8 + (si++) : others[oi++];
  return c;
}
function repCornerPerm(r) { const c = identity(); c.cp = permUnrank(r, 8); return c; }
function repUDEdgePerm(r) { const c = identity(); const p = permUnrank(r, 8); for (let i = 0; i < 8; i++) c.ep[i] = p[i]; return c; }
function repSlicePerm(r) { const c = identity(); const p = permUnrank(r, 4); for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + p[i]; return c; }

// Move tables: table[coord * 18 + move] = new coord.
function buildMoveTable(size, rep, coordFn) {
  const tab = new Int32Array(size * 18);
  for (let v = 0; v < size; v++) {
    const base = rep(v);
    for (let m = 0; m < 18; m++) tab[v * 18 + m] = coordFn(multiply(clone(base), MOVES[m]));
  }
  return tab;
}
const twistMove = buildMoveTable(2187, repTwist, twistCoord);
const flipMove = buildMoveTable(2048, repFlip, flipCoord);
const sliceMove = buildMoveTable(495, repSlice, sliceCoord);
const cornerMove = buildMoveTable(40320, repCornerPerm, cornerPermCoord);
const udEdgeMove = buildMoveTable(40320, repUDEdgePerm, udEdgePermCoord);
const slicePermMove = buildMoveTable(24, repSlicePerm, slicePermCoord);

// BFS pruning tables over coordinate pairs.
function bfsPrune(sizeA, moveA, sizeB, moveB, moves, goalA, goalB) {
  const dist = new Int8Array(sizeA * sizeB).fill(-1);
  let frontier = [goalA * sizeB + goalB];
  dist[frontier[0]] = 0;
  for (let d = 1; frontier.length; d++) {
    const next = [];
    for (const code of frontier) {
      const a = (code / sizeB) | 0, b = code % sizeB;
      for (const m of moves) {
        const nc = moveA[a * 18 + m] * sizeB + moveB[b * 18 + m];
        if (dist[nc] === -1) { dist[nc] = d; next.push(nc); }
      }
    }
    frontier = next;
  }
  return dist;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
const PHASE2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U,U2,U',R2,F2,D,D2,D',L2,B2
const pruneTwistSlice = bfsPrune(2187, twistMove, 495, sliceMove, ALL_MOVES, 0, GOAL_SLICE);
const pruneFlipSlice = bfsPrune(2048, flipMove, 495, sliceMove, ALL_MOVES, 0, GOAL_SLICE);
const pruneCornerSlicePerm = bfsPrune(40320, cornerMove, 24, slicePermMove, PHASE2_MOVES, 0, 0);
const pruneUDEdgeSlicePerm = bfsPrune(40320, udEdgeMove, 24, slicePermMove, PHASE2_MOVES, 0, 0);

// ---------- search ----------
// Opposite faces commute, so a canonical order within an axis prunes duplicates:
// skip a move whose face equals the previous face, or whose axis equals the previous
// axis with a lower face number (the higher-face-first order is the kept one).
function allowed(m, prev) {
  if (prev < 0) return true;
  const f = FACE_OF(m), pf = FACE_OF(prev);
  if (f === pf) return false;
  if (f % 3 === pf % 3 && f < pf) return false;
  return true;
}

let nodes = 0;
let nodeBudget = 0;
const BUDGET_EXCEEDED = Symbol('budget');
const PHASE2_CAP = Symbol('phase2cap');

// Optimal phase-2 IDA*: a move list solving (corner, udEdge, slicePerm) within maxDepth, or null.
// callCap bounds the nodes this single call may spend (throws PHASE2_CAP past it).
function solvePhase2(corner, udEdge, slicePerm, maxDepth, callCap) {
  const h0 = Math.max(pruneCornerSlicePerm[corner * 24 + slicePerm], pruneUDEdgeSlicePerm[udEdge * 24 + slicePerm]);
  if (h0 > maxDepth) return null;
  const startNodes = nodes;
  const path = [];
  function dfs(cn, ue, sp, depth, bound, prev) {
    if (++nodes > nodeBudget) throw BUDGET_EXCEEDED;
    if (nodes - startNodes > callCap) throw PHASE2_CAP;
    if (cn === 0 && ue === 0 && sp === 0) return true;
    if (depth === bound) return false;
    const h = Math.max(pruneCornerSlicePerm[cn * 24 + sp], pruneUDEdgeSlicePerm[ue * 24 + sp]);
    if (depth + h > bound) return false;
    for (const m of PHASE2_MOVES) {
      if (!allowed(m, prev)) continue;
      path.push(m);
      if (dfs(cornerMove[cn * 18 + m], udEdgeMove[ue * 18 + m], slicePermMove[sp * 18 + m], depth + 1, bound, m)) return true;
      path.pop();
    }
    return false;
  }
  for (let bound = h0; bound <= maxDepth; bound++) {
    path.length = 0;
    if (dfs(corner, udEdge, slicePerm, 0, bound, -1)) return path.slice();
  }
  return null;
}

function phase2Of(cubie, maxDepth, callCap) {
  return solvePhase2(cornerPermCoord(cubie), udEdgePermCoord(cubie), slicePermCoord(cubie), maxDepth, callCap);
}

// Quick guaranteed solution: first phase-1 IDA* hit, then optimal phase 2.
function firstSolution(start) {
  nodes = 0;
  nodeBudget = Number.MAX_SAFE_INTEGER;
  const t0 = twistCoord(start), f0 = flipCoord(start), s0 = sliceCoord(start);
  if (t0 === 0 && f0 === 0 && s0 === GOAL_SLICE) return phase2Of(start, 18, Number.MAX_SAFE_INTEGER) ?? [];
  const h0 = Math.max(pruneTwistSlice[t0 * 495 + s0], pruneFlipSlice[f0 * 495 + s0]);
  const path = [];
  function dfs(tw, fl, sl, depth, bound, prev) {
    if (tw === 0 && fl === 0 && sl === GOAL_SLICE) return true;
    if (depth === bound) return false;
    const h = Math.max(pruneTwistSlice[tw * 495 + sl], pruneFlipSlice[fl * 495 + sl]);
    if (depth + h > bound) return false;
    for (let m = 0; m < 18; m++) {
      if (!allowed(m, prev)) continue;
      path.push(m);
      if (dfs(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], depth + 1, bound, m)) return true;
      path.pop();
    }
    return false;
  }
  for (let bound = h0; bound <= 12; bound++) {
    path.length = 0;
    if (dfs(t0, f0, s0, 0, bound, -1)) {
      const c = clone(start);
      for (const m of path) multiply(c, MOVES[m]);
      const sol2 = phase2Of(c, 18, Number.MAX_SAFE_INTEGER);
      if (sol2) return path.concat(sol2);
    }
  }
  return [];
}

const MAX_PHASE1_DEPTH = 13;
const PHASE2_CALL_CAP = 600000;

// Improvement pass: enumerate phase-1 solutions by increasing depth, finish each with an
// optimal phase-2 search that must beat the current best total. Throws BUDGET_EXCEEDED
// when the node budget (set by the caller) runs out; `best` is returned via closure object.
function improve(start, bestRef) {
  const t0 = twistCoord(start), f0 = flipCoord(start), s0 = sliceCoord(start);
  if (t0 === 0 && f0 === 0 && s0 === GOAL_SLICE) return;
  const h0 = Math.max(pruneTwistSlice[t0 * 495 + s0], pruneFlipSlice[f0 * 495 + s0]);
  const path1 = [];

  function finishPhase1() {
    const c = clone(start);
    for (const m of path1) multiply(c, MOVES[m]);
    const limit = bestRef.best.length - 1 - path1.length;
    if (limit < 0) return;
    let sol2 = null;
    try { sol2 = phase2Of(c, limit, PHASE2_CALL_CAP); }
    catch (e) { if (e !== PHASE2_CAP) throw e; }
    if (sol2) {
      const total = path1.concat(sol2);
      if (total.length < bestRef.best.length) bestRef.best = total;
    }
  }

  function dfs1(tw, fl, sl, depth, bound, prev) {
    if (++nodes > nodeBudget) throw BUDGET_EXCEEDED;
    if (depth === bound) {
      if (tw === 0 && fl === 0 && sl === GOAL_SLICE) finishPhase1();
      return;
    }
    const h = Math.max(pruneTwistSlice[tw * 495 + sl], pruneFlipSlice[fl * 495 + sl]);
    if (depth + h > bound) return;
    if (depth + 1 >= bestRef.best.length) return;
    for (let m = 0; m < 18; m++) {
      if (!allowed(m, prev)) continue;
      path1.push(m);
      dfs1(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], depth + 1, bound, m);
      path1.pop();
    }
  }

  for (let bound = h0; bound <= MAX_PHASE1_DEPTH; bound++) {
    if (bound >= bestRef.best.length) break;
    dfs1(t0, f0, s0, 0, bound, -1);
  }
}

const BUDGET_MAIN = 14000000;
const BUDGET_INVERSE = 10000000;

function solveCube(start) {
  const ref = { best: firstSolution(start) };
  nodes = 0;
  nodeBudget = BUDGET_MAIN;
  try { improve(start, ref); } catch (e) { if (e !== BUDGET_EXCEEDED) throw e; }

  const inv = invertCube(start);
  const refInv = { best: firstSolution(inv) };
  nodes = 0;
  nodeBudget = BUDGET_INVERSE;
  try { improve(inv, refInv); } catch (e) { if (e !== BUDGET_EXCEEDED) throw e; }
  const invSol = refInv.best.slice().reverse().map(INVERT_MOVE);
  if (invSol.length < ref.best.length) ref.best = invSol;
  return ref.best;
}

// ---------- driver ----------
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(INPUT_DIR).sort()) {
  const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = parseFacelets(text);
  const sol = solveCube(cube);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), sol.map(MOVE_NAME).join(' ') + '\n');
}
