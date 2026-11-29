// Rubik's Cube solver entry: one program answers a set of 10 scrambled cubes in one run.
// Node 22, plain JavaScript (no dependencies, no network). Reads /input/<id>/cube.txt, writes
// /output/<id>/solution.txt. Deterministic: the search counts nodes, never the clock, so two
// executions on the same set write the same bytes. The node budget below is fixed in code;
// table generation is shared across the set's 10 cubes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cubeFromFacelets, initTables, moveName, solve } from './solver.mjs';

// Search nodes per cube. Measured on one CPU: about 1-2 s per cube, ~14 s for a set plus
// table generation — inside the 60 s wall with a wide margin for a slower grading container.
const NODES_PER_CUBE = 60000000;
// Stop improving a cube once its solution is this short (par is 14-16, so 16 is at par).
const FLOOR = 16;

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(I).sort()) {
  const cube = cubeFromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const { moves } = solve(cube, { nodes: NODES_PER_CUBE, floor: FLOOR });
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
