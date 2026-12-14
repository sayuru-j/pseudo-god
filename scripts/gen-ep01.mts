import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildEpisodeCheckpoint,
  runDeterminismSelfTest,
} from '../src/save.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'saves');
mkdirSync(outDir, { recursive: true });

const selftest = runDeterminismSelfTest();
console.log(selftest.message);
if (!selftest.pass) process.exitCode = 1;

const state = buildEpisodeCheckpoint(69, 5);
const out = join(outDir, 'ep01-end.json');
writeFileSync(out, JSON.stringify(state, null, 2));
console.log(
  `Wrote ${out} (day clock hours=${state.gameHours}, recipes=${state.man.foundRecipes.length}, alive=${state.man.alive})`,
);
