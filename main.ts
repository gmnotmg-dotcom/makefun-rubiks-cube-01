// Rubik's Cube solver for make.fun bounty rubiks-cube-solver-01-run-20261206.
//
// Herbert Kociemba's two-phase algorithm, implemented from scratch in this file:
//   phase 1 drives the cube into the subgroup G1 = <U, D, R2, F2, L2, B2> (all corners
//   and edges oriented, the four middle-slice edges in the slice), phase 2 solves inside
//   G1. Coordinates, move tables and pruning tables are built at startup from the cube's
//   six face turns; the search is a deterministic depth-first search bounded by a fixed
//   node budget per cube (never by the clock), so two runs write byte-identical answers.
//
// How it differs from the house baseline (cubejs's first-solution search): this solver
// keeps searching after its first solution and only stops when its node budget is spent
// or the solution is already 14 moves or shorter (the best any instance can score),
// so it returns the shortest solution the budget finds instead of the first one under
// 22 moves. Phase 1 is enumerated to depth 12; for every phase-1 solution phase 2 is
// searched by iterative deepening for the shortest completion.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cubie model
// Faces in Kociemba order U, R, F, D, L, B. Corners URF UFL ULB UBR DFR DLF DBL DRB,
// edges UR UF UL UB DR DF DL DB FR FL BL BR. A move number is face * 3 + power
// (0 quarter turn, 1 half turn, 2 counter-quarter).
const FACES = 'URFDLB';
// The six face turns as cubie permutations and orientation changes.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function newCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
const _tcp = new Array(8);
const _tco = new Array(8);
const _tep = new Array(12);
const _teo = new Array(12);
function applyBasic(c, f) {
  const m = BASIC[f];
  for (let i = 0; i < 8; i++) { _tcp[i] = c.cp[m.cp[i]]; _tco[i] = (c.co[m.cp[i]] + m.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { _tep[i] = c.ep[m.ep[i]]; _teo[i] = (c.eo[m.ep[i]] + m.eo[i]) % 2; }
  for (let i = 0; i < 8; i++) { c.cp[i] = _tcp[i]; c.co[i] = _tco[i]; }
  for (let i = 0; i < 12; i++) { c.ep[i] = _tep[i]; c.eo[i] = _teo[i]; }
}

// ------------------------------------------------------------------ facelets
// Facelet indices (0..53, faces U R F D L B, nine each, row-major as seen from outside).
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = newCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubeToFacelets(c) !== s) return null;
  return c;
}
function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}
function cornerParity(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ------------------------------------------------------------------ coordinates
// Partial-permutation index: for a set of k items among the first n slots of a
// permutation, index = comb * k! + lehmer, where comb ranks the set of slots the items
// occupy (combinatorial number system) and lehmer ranks their order (factorial system).
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 479001600];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  for (let k = 0; k <= n; k++) CNK[n][k] = k === 0 || k === n ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}
function permRank(arr, items, n, fromEnd) {
  const k = items.length;
  const isItem = new Uint8Array(12);
  for (const it of items) isItem[it] = 1;
  let comb = 0;
  let x = 0;
  const found = new Array(k); // in scan order
  for (let j = 0; j < n; j++) {
    const p = fromEnd ? n - 1 - j : j;
    if (isItem[arr[p]]) { comb += CNK[j][x + 1]; found[x] = arr[p]; x++; }
  }
  // The order ranked by the factorial system is always in increasing real-position
  // order; with fromEnd the scan runs the other way, so reverse the scan order.
  const order = fromEnd ? found.slice().reverse() : found;
  let lehmer = 0;
  const rem = items.slice();
  for (let j = 0; j < k; j++) {
    const idx = rem.indexOf(order[j]);
    lehmer = lehmer * (k - j) + idx;
    rem.splice(idx, 1);
  }
  return comb * FACT[k] + lehmer;
}
function permUnrank(arr, items, n, index, rest, fromEnd) {
  const k = items.length;
  let lehmer = index % FACT[k];
  let comb = (index / FACT[k]) | 0;
  const spos = new Array(k); // positions in scan-index space, increasing
  for (let j = k - 1; j >= 0; j--) {
    let q = j + 1 < k ? spos[j + 1] - 1 : n - 1;
    while (CNK[q][j + 1] > comb) q--;
    spos[j] = q;
    comb -= CNK[q][j + 1];
  }
  const order = new Array(k); // in increasing real-position order
  const rem = items.slice();
  for (let j = 0; j < k; j++) {
    const f = FACT[k - 1 - j];
    const idx = (lehmer / f) | 0;
    lehmer -= idx * f;
    order[j] = rem[idx];
    rem.splice(idx, 1);
  }
  const rpos = spos.map((s) => (fromEnd ? n - 1 - s : s)).sort((a, b) => a - b);
  const chosen = new Uint8Array(n);
  for (let j = 0; j < k; j++) { arr[rpos[j]] = order[j]; chosen[rpos[j]] = 1; }
  let r = 0;
  for (let p = 0; p < n; p++) if (!chosen[p]) arr[p] = rest[r++];
  return r; // number of rest items consumed inside the first n slots
}

function twistGet(c) { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + c.co[i]; return v; }
function twistSet(c, v) {
  for (let i = 0; i < 8; i++) { c.cp[i] = i; c.co[i] = 0; }
  for (let i = 0; i < 12; i++) { c.ep[i] = i; c.eo[i] = 0; }
  let parity = 0;
  for (let i = 6; i >= 0; i--) { const o = v % 3; v = (v / 3) | 0; c.co[i] = o; parity += o; }
  c.co[7] = (3 - (parity % 3)) % 3;
}
function flipGet(c) { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + c.eo[i]; return v; }
function flipSet(c, v) {
  for (let i = 0; i < 8; i++) { c.cp[i] = i; c.co[i] = 0; }
  for (let i = 0; i < 12; i++) { c.ep[i] = i; c.eo[i] = 0; }
  let parity = 0;
  for (let i = 10; i >= 0; i--) { const o = v % 2; v = (v / 2) | 0; c.eo[i] = o; parity += o; }
  c.eo[11] = (2 - (parity % 2)) % 2;
}
// The slice edges sit in the four highest slots when solved, so this coordinate ranks
// its combination from the end: the solved cube is index 0, as every pruning table
// and the search's "solved" test assume.
const FRtoBRGet = (c) => permRank(c.ep, [8, 9, 10, 11], 12, true);
function FRtoBRSet(c, v) {
  for (let i = 0; i < 8; i++) { c.cp[i] = i; c.co[i] = 0; }
  for (let i = 0; i < 12; i++) c.eo[i] = 0;
  permUnrank(c.ep, [8, 9, 10, 11], 12, v, [0, 1, 2, 3, 4, 5, 6, 7], true);
}
const URFtoDLFGet = (c) => permRank(c.cp, [0, 1, 2, 3, 4, 5], 8);
function URFtoDLFSet(c, v) {
  for (let i = 0; i < 12; i++) { c.ep[i] = i; c.eo[i] = 0; }
  for (let i = 0; i < 8; i++) c.co[i] = 0;
  permUnrank(c.cp, [0, 1, 2, 3, 4, 5], 8, v, [6, 7]);
}
const URtoULGet = (c) => permRank(c.ep, [0, 1, 2], 12);
function URtoULSet(c, v) {
  for (let i = 0; i < 8; i++) { c.cp[i] = i; c.co[i] = 0; }
  for (let i = 0; i < 12; i++) c.eo[i] = 0;
  permUnrank(c.ep, [0, 1, 2], 12, v, [3, 4, 5, 6, 7, 8, 9, 10, 11]);
}
const UBtoDFGet = (c) => permRank(c.ep, [3, 4, 5], 12);
function UBtoDFSet(c, v) {
  for (let i = 0; i < 8; i++) { c.cp[i] = i; c.co[i] = 0; }
  for (let i = 0; i < 12; i++) c.eo[i] = 0;
  permUnrank(c.ep, [3, 4, 5], 12, v, [0, 1, 2, 6, 7, 8, 9, 10, 11]);
}
// UR..DF edges among the 8 U/D-layer slots only (valid inside G1, where the slice edges
// never leave their four slots): combination over 8 slots x 6! = 20160 values.
const URtoDFGet = (c) => permRank(c.ep, [0, 1, 2, 3, 4, 5], 8);
function URtoDFSet(c, v) {
  for (let i = 0; i < 8; i++) { c.cp[i] = i; c.co[i] = 0; }
  for (let i = 0; i < 12; i++) c.eo[i] = 0;
  permUnrank(c.ep, [0, 1, 2, 3, 4, 5], 8, v, [6, 7]);
  c.ep[8] = 8; c.ep[9] = 9; c.ep[10] = 10; c.ep[11] = 11;
}

// ------------------------------------------------------------------ tables
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE = 495;
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;
// Inside G1 the UR..UL / UB..DF coordinates stay below 336 (their three edges sit in
// the 8 U/D slots: combination at most C(7,3) = 35, x 6 = 210... 55 x 6 + 5 = 335).
const N_G1_336 = 336;

/** Phase 2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
/** Moves allowed after a move of face `last` (no face twice running; opposite faces only
 *  in the order U D, R L, F B, so commuting pairs are not searched twice). `last` 6 = none. */
function nextMoves(last, moves2) {
  const out = [];
  const pool = moves2 ? MOVES2 : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  for (const m of pool) {
    const f = (m / 3) | 0;
    if (last === 6 || (f !== last && f !== last - 3)) out.push(m);
  }
  return Int8Array.from(out);
}
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last <= 6; last++) { NEXT1.push(nextMoves(last, false)); NEXT2.push(nextMoves(last, true)); }

const T = {};
function moveTable(size, get, set, moves) {
  const table = new Int32Array(size * 18);
  const cube = newCube();
  for (let i = 0; i < size; i++) {
    set(cube, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        applyBasic(cube, f);
        const m = f * 3 + p;
        if (moves === null || moves[m]) table[i * 18 + m] = get(cube);
      }
      applyBasic(cube, f);
    }
  }
  return table;
}
function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 1;
  queue[0] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = table[cur] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(cur, moves[k]);
      if (table[j] === 255) { table[j] = d; queue[tail++] = j; }
    }
  }
  return table;
}
function initTables() {
  if (T.ready) return;
  T.twist = moveTable(N_TWIST, twistGet, twistSet, null);
  T.flip = moveTable(N_FLIP, flipGet, flipSet, null);
  T.frtobr = moveTable(N_FRtoBR, FRtoBRGet, FRtoBRSet, null);
  T.urftodlf = moveTable(N_URFtoDLF, URFtoDLFGet, URFtoDLFSet, null);
  T.urtoul = moveTable(N_URtoUL, URtoULGet, URtoULSet, null);
  T.ubtodf = moveTable(N_UBtoDF, UBtoDFGet, UBtoDFSet, null);
  const m2 = new Uint8Array(18);
  for (const m of MOVES2) m2[m] = 1;
  T.urtodf = moveTable(N_URtoDF, URtoDFGet, URtoDFSet, m2);
  // Slice (which 4 of the 12 slots hold slice edges) transition, from the FRtoBR
  // table with the slice permutation fixed at 0: the slice after a move depends only
  // on the slice before it, never on the permutation of the slice edges.
  T.slice = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    for (let m = 0; m < 18; m++) T.slice[s * 18 + m] = (T.frtobr[(s * 24) * 18 + m] / 24) | 0;
  }
  // Merge URtoUL + UBtoDF (both below 336 inside G1) into URtoDF. The two sets place
  // disjoint edge groups, so build the edge permutation from scratch: the UR..UL edges
  // from x, the UB..DF edges from y, the rest (DL, DB, FR, FL, BL, BR) in order.
  T.merge = new Int32Array(N_G1_336 * N_G1_336).fill(-1);
  {
    const a = newCube();
    const b = newCube();
    const tmp = newCube();
    for (let x = 0; x < N_G1_336; x++) {
      for (let y = 0; y < N_G1_336; y++) {
        URtoULSet(a, x);
        UBtoDFSet(b, y);
        const ep = tmp.ep;
        for (let i = 0; i < 12; i++) ep[i] = -1;
        let ok = true;
        for (let i = 0; i < 12; i++) if (a.ep[i] < 3) ep[i] = a.ep[i];
        for (let i = 0; i < 12; i++) {
          if (b.ep[i] >= 3 && b.ep[i] < 6) {
            if (ep[i] !== -1) { ok = false; break; }
            ep[i] = b.ep[i];
          }
        }
        if (!ok) continue;
        let r = 6;
        for (let i = 0; i < 12; i++) if (ep[i] === -1) ep[i] = r++;
        T.merge[x * N_G1_336 + y] = URtoDFGet(tmp);
      }
    }
  }
  const all18 = Array.from({ length: 18 }, (_, m) => m);
  T.sliceFlip = pruningTable(N_FLIP * N_SLICE, all18, (i, m) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
  });
  T.sliceTwist = pruningTable(N_TWIST * N_SLICE, all18, (i, m) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
  });
  // Phase-2 pruning: (URtoDF, slice-permutation, corner parity) and
  // (URFtoDLF, slice-permutation, corner parity). A quarter turn flips corner parity,
  // a half turn leaves it.
  const parFlip = (parity, m) => (m % 3 === 1 ? parity : parity ^ 1);
  T.pURtoDF = pruningTable(N_URtoDF * 24 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const sliceP = ((i / 2) | 0) % 24;
    const c = ((i / 48) | 0);
    return (T.urtodf[c * 18 + m] * 24 + (T.frtobr[sliceP * 18 + m] % 24)) * 2 + parFlip(parity, m);
  });
  T.pURFtoDLF = pruningTable(N_URFtoDLF * 24 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const sliceP = ((i / 2) | 0) % 24;
    const c = ((i / 48) | 0);
    return (T.urftodlf[c * 18 + m] * 24 + (T.frtobr[sliceP * 18 + m] % 24)) * 2 + parFlip(parity, m);
  });
  T.ready = true;
}

// ------------------------------------------------------------------ rotations
// A whole-cube rotation is a facelet permutation plus a colour relabelling. A facelet
// is (3D position, outward normal); a rotation moves both, the new face is read off
// the rotated normal and the new slot off the rotated position. Two rotations give
// the solver two more phase-1 axes to try: X (like an R turn) makes the F/B pair the
// "up" axis, Z (like an F turn) makes the R/L pair the "up" axis. A solution found
// for a rotated cube maps back move by move through the inverse face map, same power.
const NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function faceletCoords(i) {
  const face = (i / 9) | 0;
  const pos = i % 9;
  const row = (pos / 3) | 0;
  const col = pos % 3;
  if (face === 0) return [-1 + col, 1, -1 + row];      // U
  if (face === 1) return [1, 1 - row, 1 - col];         // R
  if (face === 2) return [-1 + col, 1 - row, 1];       // F
  if (face === 3) return [-1 + col, -1, 1 - row];      // D
  if (face === 4) return [-1, 1 - row, -1 + col];      // L
  return [1 - col, 1 - row, -1];                       // B
}
function posToIndex(face, x, y, z) {
  if (face === 0) return (z + 1) * 3 + (x + 1);         // U
  if (face === 1) return 9 + (1 - y) * 3 + (1 - z);     // R
  if (face === 2) return 18 + (1 - y) * 3 + (x + 1);    // F
  if (face === 3) return 27 + (1 - z) * 3 + (x + 1);    // D
  if (face === 4) return 36 + (1 - y) * 3 + (z + 1);    // L
  return 45 + (1 - y) * 3 + (1 - x);                    // B
}
function makeRotation(fn, rot) {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const face = (i / 9) | 0;
    const p = fn(faceletCoords(i));
    const n = fn(NORMALS[face]);
    const nf = NORMALS.findIndex((m) => m[0] === n[0] && m[1] === n[1] && m[2] === n[2]);
    perm[posToIndex(nf, p[0], p[1], p[2])] = i;
  }
  const inv = new Array(6);
  for (let f = 0; f < 6; f++) inv[rot[f]] = f;
  return { perm, rot, inv };
}
// Face maps (old face -> new face), indices U=0 R=1 F=2 D=3 L=4 B=5.
const ROT_X = makeRotation((c) => [c[0], c[2], -c[1]], [5, 1, 0, 2, 4, 3]);
const ROT_Z = makeRotation((c) => [c[1], -c[0], c[2]], [1, 3, 2, 4, 0, 5]);
function rotateFacelets(s, R) {
  let out = '';
  for (let i = 0; i < 54; i++) out += FACES[R.rot[FACES.indexOf(s[R.perm[i]])]];
  return out;
}

// ------------------------------------------------------------------ search
// Fixed work budget per axis (nodes counted, never the clock): the only bound on the
// search, so the answer is a pure function of the input cube. The solver runs one
// search per axis (identity, X, Z) and keeps the shortest solution.
const NODES_PER_AXIS = 10000000;
// A single phase-2 attempt may not eat the whole budget: one expensive prefix that
// cannot complete cheaply is abandoned so the search can try many more phase-1
// solutions instead (breadth beats depth here: a short completion is mostly luck).
const NODES_PER_PHASE2 = 50000;

function solveCube(cube, nodeBudget) {
  initTables();
  const flip0 = flipGet(cube);
  const twist0 = twistGet(cube);
  const frtobr0 = FRtoBRGet(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = URFtoDLFGet(cube);
  const urtoul0 = URtoULGet(cube);
  const ubtodf0 = UBtoDFGet(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = 23; // accept solutions of at most 22 moves
  let spent = 0;
  let spent1 = 0;
  let spent2 = 0;
  let nP1 = 0;
  let stop = false;
  let p2Start = 0;
  let p2Abort = false;

  const dist1 = (flip, twist, slice) => {
    const a = T.sliceFlip[flip * N_SLICE + slice];
    const b = T.sliceTwist[twist * N_SLICE + slice];
    return a > b ? a : b;
  };
  const dist2 = (urtodf, urftodlf, sliceP, parity) => {
    const a = T.pURtoDF[(urtodf * 24 + sliceP) * 2 + parity];
    const b = T.pURFtoDLF[(urftodlf * 24 + sliceP) * 2 + parity];
    return a > b ? a : b;
  };

  // Returns 1 when a solution is found, 0 when none exists at this depth, 2 when the
  // per-attempt node cap was hit (the prefix is abandoned, not searched deeper).
  function phase2(depth, togo, urtodf, urftodlf, sliceP, parity, last) {
    if (p2Abort) return 2;
    if (++spent > nodeBudget) { stop = true; return 0; }
    spent2++;
    if (spent2 - p2Start > NODES_PER_PHASE2) { p2Abort = true; return 2; }
    if (togo === 0) return dist2(urtodf, urftodlf, sliceP, parity) === 0 ? 1 : 0;
    if (dist2(urtodf, urftodlf, sliceP, parity) > togo) return 0;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      const r = phase2(depth + 1, togo - 1, T.urtodf[urtodf * 18 + m], T.urftodlf[urftodlf * 18 + m], T.frtobr[sliceP * 18 + m] % 24, parity ^ (m % 3 === 1 ? 0 : 1), (m / 3) | 0);
      if (r !== 0) return r;
      if (stop) return 0;
    }
    return 0;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.urftodlf[urftodlf * 18 + m];
      frtobr = T.frtobr[frtobr * 18 + m];
      parity = parity ^ (m % 3 === 1 ? 0 : 1);
      urtoul = T.urtoul[urtoul * 18 + m];
      ubtodf = T.ubtodf[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * N_G1_336 + ubtodf];
    if (urtodf < 0) return;
    const sliceP = frtobr % 24;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, sliceP, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      p2Start = spent2;
      p2Abort = false;
      const r = phase2(d1, d2, urtodf, urftodlf, sliceP, parity, last);
      if (r === 1) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (r === 2) return; // too expensive for this prefix; try the next phase-1 solution
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodeBudget) { stop = true; return; }
    spent1++;
    if (togo === 0) {
      // A phase-1 solution ending in a G1 move is the same solution with that move
      // counted in phase 2, so it is only tried once, with the shorter phase 1.
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) { nP1++; startPhase2(depth); }
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.slice[slice * 18 + m], (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 <= 12 && d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
    if (bestLen <= 14) break; // 14 moves already scores the maximum on every instance
  }
  T.lastStats = { spent, bestLen, stop, spent1, spent2, nP1 };
  if (best === null) {
    // Fallback (should not happen: phase 1 reaches G1 within 12 moves for every
    // cube, and phase 2 then always solves): one unbounded pass for a first solution.
    let guard = 0;
    const retry = () => {
      for (let d1 = 0; d1 <= 12 && best === null; d1++) {
        const rec = (depth, togo, flip, twist, slice, last) => {
          if (++guard > 50000000) return;
          if (togo === 0) {
            if (dist1(flip, twist, slice) === 0) {
              let urftodlf = urftodlf0;
              let frtobr = frtobr0;
              let parity = parity0;
              let urtoul = urtoul0;
              let ubtodf = ubtodf0;
              for (let i = 0; i < depth; i++) {
                const m = path[i];
                urftodlf = T.urftodlf[urftodlf * 18 + m];
                frtobr = T.frtobr[frtobr * 18 + m];
                parity = parity ^ (m % 3 === 1 ? 0 : 1);
                urtoul = T.urtoul[urtoul * 18 + m];
                ubtodf = T.ubtodf[ubtodf * 18 + m];
              }
              const urtodf = T.merge[urtoul * N_G1_336 + ubtodf];
              if (urtodf >= 0) {
                const lastF = depth === 0 ? 6 : (path[depth - 1] / 3) | 0;
                const d2min = dist2(urtodf, urftodlf, frtobr % 24, parity);
                for (let d2 = d2min; d2 <= 18; d2++) {
                  spent = 0;
                  stop = false;
                  p2Start = spent2;
                  p2Abort = false;
                  if (phase2(depth, d2, urtodf, urftodlf, frtobr % 24, parity, lastF) === 1) {
                    best = Array.from(path.subarray(0, depth + d2));
                    return;
                  }
                }
              }
            }
            return;
          }
          if (dist1(flip, twist, slice) > togo) return;
          const next = NEXT1[last];
          for (let k = 0; k < next.length; k++) {
            const m = next[k];
            path[depth] = m;
            rec(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.slice[slice * 18 + m], (m / 3) | 0);
            if (best !== null || guard > 50000000) return;
          }
        };
        rec(0, d1, flip0, twist0, slice0, 6);
      }
    };
    retry();
  }
  return best ?? [];
}

// Solve on three phase-1 axes and keep the shortest solution: the plain cube (U/D
// axis), the cube rotated by X (F/B axis) and by Z (R/L axis). A rotated solution
// maps back through the inverse face map, same power per move.
function solveWithAxes(facelets) {
  const cube = cubeFromFacelets(facelets);
  if (cube === null) return [];
  let best = solveCube(cube, NODES_PER_AXIS);
  for (const R of [ROT_X, ROT_Z]) {
    const rotated = cubeFromFacelets(rotateFacelets(facelets, R));
    if (rotated === null) continue;
    const moves = solveCube(rotated, NODES_PER_AXIS);
    if (moves.length > 0 && (best.length === 0 || moves.length < best.length)) {
      best = moves.map((m) => R.inv[(m / 3) | 0] * 3 + (m % 3));
    }
    if (best.length <= 14) break; // already the maximum score on every instance
  }
  return best;
}

// ------------------------------------------------------------------ driver
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
for (const id of readdirSync(I).sort()) {
  let moves = [];
  try {
    moves = solveWithAxes(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  } catch {
    moves = [];
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
