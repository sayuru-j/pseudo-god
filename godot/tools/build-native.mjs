import { mkdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [zig, godotHeader, quickjs, ...requested] = process.argv.slice(2);
if (!zig || !godotHeader || !quickjs) {
  throw new Error('Usage: node godot/tools/build-native.mjs <zig> <directory-with-gdextension_interface.h> <quickjs-source-directory> [windows] [linux]');
}
const native = fileURLToPath(new URL('../native/', import.meta.url));
const bin = resolve(native, 'bin');
const version = (await readFile(resolve(quickjs, 'VERSION'), 'utf8')).trim();
const targets = {
  windows: ['x86_64-windows-gnu', 'dll'],
  linux: ['x86_64-linux-gnu.2.31', 'so'],
};
await mkdir(bin, { recursive: true });
for (const platform of requested.length ? requested : Object.keys(targets)) {
  if (!targets[platform]) throw new Error(`Unknown platform: ${platform}`);
  const [target, extension] = targets[platform];
  const files = ['quickjs.c', 'dtoa.c', 'libregexp.c', 'libunicode.c', 'cutils.c'];
  const command = spawnSync(zig, [
    'cc', '-target', target, '-shared', '-O2', '-s', '-fwrapv', '-funsigned-char', '-fvisibility=hidden', '-D_GNU_SOURCE',
    `-DCONFIG_VERSION="${version}"`, '-I', resolve(godotHeader), '-I', resolve(quickjs),
    resolve(native, 'simulation.c'), ...files.map((file) => resolve(quickjs, file)),
    '-lm', '-o', resolve(bin, `island_simulation.${platform}.x86_64.${extension}`),
  ], { stdio: 'inherit' });
  if (command.status !== 0) throw command.error ?? new Error(`Native build failed for ${platform}`);
}
