// Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver, 29 November 2026".
//
// My own implementation of Herbert Kociemba's two-phase algorithm (the published method the
// competition names), written from scratch in this file: my own cubie cube, my own coordinate
// and table generation, and my own search driver. The search is deterministic: it counts nodes,
// never the clock, so two runs on the same set write the same bytes.
//
// Design:
//  * Stage A guarantees a solution: first solution of at most 22 moves (the house baseline's
//    length), so no cube is ever left unanswered.
//  * Stage B improves it: one keep-searching run per cube at maxLength = best-1 with a fixed
//    node budget, so the answer is the shortest solution the budget finds.
//  * Phase-1 pruning is the usual max of the (flip,slice) and (twist,slice) tables, strengthened
//    by a total-length bound from the corner/edge permutation coordinates, which also bound the
//    whole solution. Phase-2 pruning is the usual (corner-6,slice,parity) / (edge-6,slice,parity)
//    tables. Phase-1 leaves are de-duplicated and phase-2 results are memoised, so the
//    iterative-deepening re-runs do not redo expensive phase-2 searches.
//  * All tables are generated at run time from the six face turns below; nothing is shipped as a
//    lookup table, so the repository stays far under the 1 MiB limit.
//
// Move numbering: m = face*3 + power, faces U R F D L B, power 0 quarter, 1 half, 2 counter.
// Half-turn metric: every move counts one.

export const FACES = 'URFDLB';

// The six face turns as cubie permutations and orientation changes. Corners URF UFL ULB UBR DFR
// DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR. (Kociemba's cube model, as the kit's
// generator/subject/cube.mjs defines it; clockwise quarter turn as seen looking at the face.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
export { moveName };

/** A cube in cubie form, used only to generate the move tables. */
class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  cornerMultiply(m) {
    const cp = new Array(8), co = new Array(8);
    for (let to = 0; to < 8; to++) { const from = m.cp[to]; cp[to] = this.cp[from]; co[to] = (this.co[from] + m.co[to]) % 3; }
    this.cp = cp; this.co = co;
    return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12), eo = new Array(12);
    for (let to = 0; to < 12; to++) { const from = m.ep[to]; ep[to] = this.ep[from]; eo[to] = (this.eo[from] + m.eo[to]) % 2; }
    this.ep = ep; this.eo = eo;
    return this;
  }
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    const n = (m % 3) + 1;
    for (let k = 0; k < n; k++) { this.cornerMultiply(face); this.edgeMultiply(face); }
    return this;
  }
}

// ---------------------------------------------------------------- combinatorics

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3991680, 479001600];
const CNK = (() => {
  const t = [];
  for (let n = 0; n <= 12; n++) { t[n] = []; for (let k = 0; k <= 12; k++) t[n][k] = 0; }
  for (let n = 0; n <= 12; n++) { t[n][0] = 1; t[n][n] = 1; for (let k = 1; k < n; k++) t[n][k] = t[n - 1][k - 1] + t[n - 1][k]; }
  return t;
})();

/**
 * Permutation index for a subset of pieces. `pieces` are the piece ids we track (in home order),
 * `n` the total number of positions. The index packs a combination (which positions hold our
 * pieces) times k! plus a Lehmer code (their order). `fromEnd` scans positions from the top,
 * which is the convention the FRtoBR coordinate uses.
 */
function permCoord(pieces, n, fromEnd, isCorner) {
  const k = pieces.length;
  const factK = FACT[k];
  const lo = pieces[0], hi = pieces[k - 1];
  return {
    size: CNK[n][k] * factK,
    get(cube) {
      const perm = isCorner ? cube.cp : cube.ep;
      let a = 0, x = 0;
      const our = new Array(k);
      if (fromEnd) {
        for (let j = n - 1; j >= 0; j--) {
          if (perm[j] >= lo && perm[j] <= hi) { a += CNK[n - 1 - j][x + 1]; our[k - 1 - x] = perm[j]; x++; }
        }
      } else {
        for (let j = 0; j < n; j++) {
          if (perm[j] >= lo && perm[j] <= hi) { a += CNK[j][x + 1]; our[x] = perm[j]; x++; }
        }
      }
      // Lehmer code of `our` relative to pieces order.
      let b = 0;
      for (let j = k - 1; j >= 0; j--) {
        let r = 0;
        while (our[j] !== pieces[j]) {
          // rotate our[0..j] left by one
          const t = our[0];
          for (let i = 0; i < j; i++) our[i] = our[i + 1];
          our[j] = t;
          r++;
        }
        b = (j + 1) * b + r;
      }
      return a * factK + b;
    },
    set(cube, index) {
      const b0 = index % factK;
      let a = (index / factK) | 0;
      let b = b0;
      const our = pieces.slice();
      for (let j = 1; j < k; j++) {
        const r = b % (j + 1);
        b = (b / (j + 1)) | 0;
        for (let t = 0; t < r; t++) {
          const v = our[j];
          for (let i = j; i > 0; i--) our[i] = our[i - 1];
          our[0] = v;
        }
      }
      const perm = isCorner ? cube.cp : cube.ep;
      for (let i = 0; i < n; i++) perm[i] = -1;
      let x = k - 1;
      if (fromEnd) {
        for (let j = 0; j < n; j++) {
          const c = CNK[n - 1 - j][x + 1];
          if (a - c >= 0) { perm[j] = our[k - 1 - x]; a -= c; x--; }
        }
      } else {
        for (let j = n - 1; j >= 0; j--) {
          const c = CNK[j][x + 1];
          if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
        }
      }
      return cube;
    },
  };
}

const COORDS = {
  twist: {
    size: 2187,
    get: (c) => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; },
    set: (c, v) => {
      let p = 0;
      for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; v = (v / 3) | 0; p += c.co[i]; }
      c.co[7] = (3 - (p % 3)) % 3;
      return c;
    },
  },
  flip: {
    size: 2048,
    get: (c) => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; },
    set: (c, v) => {
      let p = 0;
      for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; v = (v / 2) | 0; p += c.eo[i]; }
      c.eo[11] = p % 2;
      return c;
    },
  },
  cp6: permCoord([0, 1, 2, 3, 4, 5], 8, false, true),   // URFtoDLF: corners 0..5
  ep6: permCoord([0, 1, 2, 3, 4, 5], 12, false, false),  // URtoDF: edges 0..5
  epA: permCoord([0, 1, 2], 12, false, false),           // URtoUL: edges 0..2
  epB: permCoord([3, 4, 5], 12, false, false),           // UBtoDF: edges 3..5
  frbr: permCoord([8, 9, 10, 11], 12, true, false),      // FRtoBR: edges 8..11, from the end
};

// ---------------------------------------------------------------- tables

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_SLICE24 = 24;
const N_CP6 = 20160, N_EP6 = 20160, N_EPA = 1320, N_EPB = 1320, N_FRBR = 11880;

// Phase 2's moves: U U2 U' R2 F2 D D2 D' L2 B2 (the subgroup <U,D,R2,F2,L2,B2>).
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face f (no face twice running; opposite faces only in U D,
// R L, F B order). Index 6 is "no previous move".
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last < 7; last++) {
  const a = [], b = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) a.push(face * 3 + p);
    }
  }
  for (const m of MOVES2) if (last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)) b.push(m);
  NEXT1.push(Int8Array.from(a));
  NEXT2.push(Int8Array.from(b));
}

const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

const T = { ready: false };

function moveTable(coord, size, isCorner) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = isCorner ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    COORDS[coord].set(cube, i, isCorner);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        cube[apply](BASIC[j]);
        table[i * 18 + j * 3 + k] = COORDS[coord].get(cube);
      }
      cube[apply](BASIC[j]);
    }
  }
  return table;
}

// Breadth-first pruning table over `size` states. `next(i, m)` gives the state after move m;
// `moves` the moves allowed. Entry = distance to state 0, 255 = unreachable (never happens here).
function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 1, done = 1;
  queue[0] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (table[j] === 255) { table[j] = d; queue[tail++] = j; done++; }
    }
  }
  if (done !== size) throw new Error(`pruning table incomplete: ${done}/${size}`);
  return table;
}

const ALL18 = Array.from({ length: 18 }, (_, m) => m);

/** Builds every table once. */
export function initTables() {
  if (T.ready) return;
  T.twist = moveTable('twist', N_TWIST, true);
  T.flip = moveTable('flip', N_FLIP, false);
  T.frbr = moveTable('frbr', N_FRBR, false);
  T.cp6 = moveTable('cp6', N_CP6, true);
  T.ep6 = moveTable('ep6', N_EP6, false);
  T.epA = moveTable('epA', N_EPA, false);
  T.epB = moveTable('epB', N_EPB, false);

  // URtoDF (edges 0..5) from URtoUL + UBtoDF: merge the two partial permutations.
  T.merge = new Int32Array(336 * 336);
  {
    const a = new Cube(), b = new Cube();
    for (let x = 0; x < 336; x++) {
      for (let y = 0; y < 336; y++) {
        COORDS.epA.set(a, x, false);
        COORDS.epB.set(b, y, false);
        let bad = false;
        for (let i = 0; i < 12; i++) {
          if (a.ep[i] !== -1) {
            if (b.ep[i] !== -1) { bad = true; break; }
            b.ep[i] = a.ep[i];
          }
        }
        T.merge[x * 336 + y] = bad ? -1 : COORDS.ep6.get(b);
      }
    }
  }

  // Phase-1 pruning: (flip,slice) and (twist,slice) distances to the subgroup.
  T.prFlSl = pruningTable(N_FLIP * N_SLICE, ALL18, (i, m) => {
    const slice = i % N_SLICE, flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + ((T.frbr[slice * 24 * 18 + m] / 24) | 0);
  });
  T.prTwSl = pruningTable(N_TWIST * N_SLICE, ALL18, (i, m) => {
    const slice = i % N_SLICE, twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + ((T.frbr[slice * 24 * 18 + m] / 24) | 0);
  });

  // Whole-solution lower bounds: permutation-only distances (any of the 18 moves).
  T.prCp6 = pruningTable(N_CP6, ALL18, (i, m) => T.cp6[i * 18 + m]);
  T.prEp6 = pruningTable(N_EP6, ALL18, (i, m) => T.ep6[i * 18 + m]);
  T.prTw = pruningTable(N_TWIST, ALL18, (i, m) => T.twist[i * 18 + m]);
  T.prFl = pruningTable(N_FLIP, ALL18, (i, m) => T.flip[i * 18 + m]);

  // Phase-2 pruning: (corner-6, slice24, parity) and (edge-6, slice24, parity) over G1 moves.
  T.prCp6Sl = pruningTable(N_SLICE24 * N_CP6 * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice = ((i / 2) | 0) % N_SLICE24, c = (i / 2 / N_SLICE24) | 0;
    return (T.cp6[c * 18 + m] * N_SLICE24 + (T.frbr[slice * 18 + m] % 24)) * 2 + PARITY_MOVE[parity][m];
  });
  T.prEp6Sl = pruningTable(N_SLICE24 * N_EP6 * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice = ((i / 2) | 0) % N_SLICE24, c = (i / 2 / N_SLICE24) | 0;
    return (T.ep6[c * 18 + m] * N_SLICE24 + (T.frbr[slice * 18 + m] % 24)) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

export { COORDS };
export const TABLES = () => T;
export const NSLICE = N_SLICE;

// ---------------------------------------------------------------- the search

/** Facelet string (Kociemba order) to coordinates. Returns null when it names no cube. */
export function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = new Cube();
  // Corner and edge facelet positions, in the kit's order.
  const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
  const CORNER_FACELET = [
    [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
    [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
    [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
    [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
  ];
  const EDGE_FACELET = [
    [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
    [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
    [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
  ];
  const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
  const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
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
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

const cornerParity = (cp) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
};

/**
 * Solve one cube. Returns { moves: number[] | null, nodes }.
 *
 * One ascending pass over phase-1 depth with a fixed node budget: the first solution (at most
 * 22 moves, the house baseline's length) comes from the smallest depth that yields one, and the
 * same pass keeps improving it as the best length shrinks. `floor` stops the pass early once
 * the solution is that short. Deterministic: node-counted, no clock.
 */
export function solve(cube, { nodes = 60000000, floor = 16, d1Max = 12, d1Start = 0, bestLen0 = 23 } = {}) {
  initTables();
  const flip0 = COORDS.flip.get(cube);
  const twist0 = COORDS.twist.get(cube);
  const frbr0 = COORDS.frbr.get(cube);
  const slice0 = (frbr0 / 24) | 0;
  const parity0 = cornerParity(cube.cp);
  const cp60 = COORDS.cp6.get(cube);
  const epA0 = COORDS.epA.get(cube);
  const epB0 = COORDS.epB.get(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = bestLen0; // bound to beat; 23 means "first solution of at most 22"
  let spent = 0;
  let stop = false;

  // Phase-1 distance to the subgroup, and whole-solution lower bounds.
  const dist1 = (flip, twist, slice) => {
    const a = T.prFlSl[flip * N_SLICE + slice];
    const b = T.prTwSl[twist * N_SLICE + slice];
    return a > b ? a : b;
  };
  const dist2 = (ep6, cp6, frbr, parity) => {
    const a = T.prEp6Sl[(N_SLICE24 * ep6 + frbr) * 2 + parity];
    const b = T.prCp6Sl[(N_SLICE24 * cp6 + frbr) * 2 + parity];
    return a > b ? a : b;
  };

  // Phase-2 results memoised per (ep6, cp6, frbr, parity, lastFace): the shortest phase-2
  // length found for that state, or -1 when proven none up to the searched limit. The stored
  // moves are the phase-2 suffix that achieved it.
  const memo = new Map();
  const memoKey = (ep6, cp6, frbr, parity, last) => (((ep6 * 20160 + cp6) * 24 + frbr) * 2 + parity) * 7 + last;

  function phase2(depth, togo, ep6, cp6, frbr, parity, last) {
    if (++spent > nodes) { stop = true; return false; }
    if (togo === 0) return ep6 === 0 && cp6 === 0 && frbr === 0 && parity === 0;
    const d = dist2(ep6, cp6, frbr, parity);
    if (d > togo) return false;
    // A whole-solution bound: the permutation coordinates must still be restored.
    const pc = T.prCp6[cp6], pe = T.prEp6[ep6];
    if ((pc > pe ? pc : pe) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.ep6[ep6 * 18 + m], T.cp6[cp6 * 18 + m], T.frbr[frbr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  // Try phase 2 from a phase-1 state at depth d1. Returns true when a solution beating the
  // current best was recorded.
  function startPhase2(d1) {
    let cp6 = cp60, frbr = frbr0, parity = parity0, epA = epA0, epB = epB0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      cp6 = T.cp6[cp6 * 18 + m];
      frbr = T.frbr[frbr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      epA = T.epA[epA * 18 + m];
      epB = T.epB[epB * 18 + m];
    }
    const ep6 = T.merge[epA * 336 + epB];
    if (ep6 < 0) return false; // cannot happen for a real cube; defensive
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const key = memoKey(ep6, cp6, frbr, parity, last);
    const hit = memo.get(key);
    const d2min = dist2(ep6, cp6, frbr, parity);
    if (hit !== undefined) {
      if (hit.len >= 0) {
        // The stored length is the true minimum for this state (the search that found it
        // tried every shorter depth first). Reuse it when it beats the best, else give up.
        if (d1 + hit.len < bestLen) {
          best = Array.from(path.subarray(0, d1)).concat(hit.moves);
          bestLen = d1 + hit.len;
          return true;
        }
        return false;
      }
      // Proven none up to noneUpTo: skip when the current limit is within it.
      if (d1 + hit.noneUpTo >= bestLen - 1) return false;
    }
    let found = false;
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, ep6, cp6, frbr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        memo.set(key, { len: d2, moves: best.slice(d1) });
        found = true;
        break;
      }
      if (stop) break;
    }
    if (!found && !stop) memo.set(key, { len: -1, noneUpTo: bestLen - 1 - d1 });
    return found;
  }

  // Phase-1 leaves already tried (state + last face), so the same G1 state reached by two
  // move orders does not redo phase 2.
  const tried = new Set();
  const leafKey = (flip, twist, slice, cp6, epA, epB, parity, last) =>
    ((((((BigInt(flip) * 2187n + BigInt(twist)) * 495n + BigInt(slice)) * 20160n + BigInt(cp6)) * 1320n + BigInt(epA)) * 1320n + BigInt(epB)) * 2n + BigInt(parity)) * 7n + BigInt(last);

  function phase1(depth, togo, flip, twist, slice, cp6, epA, epB, parity, last) {
    if (++spent > nodes) { stop = true; return; }
    if (best !== null && bestLen <= floor) return; // good enough: stop promptly
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) {
        const key = leafKey(flip, twist, slice, cp6, epA, epB, parity, last);
        if (!tried.has(key)) {
          tried.add(key);
          startPhase2(depth);
        }
      }
      return;
    }
    // Prune: remaining moves must cover the distance to the subgroup and the distance to a
    // solved permutation; the total solution cannot beat the best otherwise.
    const d1 = dist1(flip, twist, slice);
    if (d1 > togo) return;
    const pc = T.prCp6[cp6], pe = T.prEp6[ep6From(epA, epB)];
    const need = d1 > pc ? (d1 > pe ? d1 : pe) : (pc > pe ? pc : pe);
    if (depth + need >= bestLen) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        T.flip[flip * 18 + m], T.twist[twist * 18 + m],
        (T.frbr[slice * 24 * 18 + m] / 24) | 0,
        T.cp6[cp6 * 18 + m], T.epA[epA * 18 + m], T.epB[epB * 18 + m],
        PARITY_MOVE[parity][m], (m / 3) | 0);
      if (stop) return;
    }
  }

  function ep6From(epA, epB) {
    const v = T.merge[epA * 336 + epB];
    return v < 0 ? 0 : v;
  }

  // One ascending pass over phase-1 depth: the first solution (at most 22 moves) comes from the
  // smallest depth that yields one, and the same pass keeps improving it as bestLen shrinks —
  // each depth is visited once, because a depth searched under a larger bestLen cannot yield a
  // shorter solution under a smaller one. A resume pass starts at d1Start with bestLen preset
  // to the best length found so far, and only looks for shorter.
  for (let d1 = d1Start; d1 <= d1Max && !stop && bestLen > floor; d1++) {
    phase1(0, d1, flip0, twist0, slice0, cp60, epA0, epB0, parity0, 6);
  }
  if (best === null && !stop && d1Start === 0) {
    // Insurance: a longer solution (at most 30) rather than none. Every cube has one with
    // phase 1 at most 12 and phase 2 at most 18, so this only triggers on a strange cube.
    tried.clear();
    bestLen = 31;
    for (let d1 = 0; d1 <= d1Max && !stop && bestLen > floor; d1++) {
      phase1(0, d1, flip0, twist0, slice0, cp60, epA0, epB0, parity0, 6);
    }
  }
  return { moves: best, nodes: Math.min(spent, nodes) };
}
