import assert from 'node:assert/strict';
import { Brain } from '../src/brain.ts';
import { Man } from '../src/man.ts';
import { World, type TileType } from '../src/world.ts';

function setup(rows: readonly string[], resource: TileType) {
  const tiles = rows.map((row) => [...row].map((cell): TileType => {
    if (cell === '#') return 'tree';
    if (cell === 'R') return resource;
    if (cell === 'B') return 'berry';
    return 'grass';
  }));
  const start = { x: 1, y: 1 };
  const world = new World(69, { size: rows.length, tiles, start });
  rows.forEach((row, y) => {
    [...row].forEach((cell, x) => {
      if (cell === 'R') world.known[y]![x] = resource;
      if (cell === 'B') world.known[y]![x] = 'berry';
    });
  });
  return { world, man: new Man(start), brain: new Brain(69) };
}

function checkRoute(rows: readonly string[], target: { x: number; y: number }) {
  for (const [need, resource] of [['thirst', 'freshwater'], ['hunger', 'berry']] as const) {
    const { world, man, brain } = setup(rows, resource);
    man[need] = 90;
    for (let steps = 0; steps < 20 && man[need] === 90; steps++) {
      const decision = brain.decide(man, world);
      assert.equal(decision.urgency, need);
      if (man.moving) man.advanceMove(1);
    }
    assert.ok(man[need] < 90, `Expected the man to satisfy ${need}`);
    if (resource === 'freshwater') {
      assert.equal(Math.abs(man.x - target.x) + Math.abs(man.y - target.y), 1);
    } else {
      assert.deepEqual(man.pos, target);
    }
  }
}

// The nearer resource and its bank are separated from the starting area.
checkRoute([
  '#########',
  '#.......#',
  '#.#####.#',
  '#.#R###.#',
  '#.#.###.#',
  '#.#.###.#',
  '#.#####.#',
  '#......R#',
  '#########',
], { x: 7, y: 7 });

// Both resources can be reached, but the closer one on the grid needs a detour.
checkRoute([
  '#########',
  '#.......#',
  '#.#####.#',
  '#.#R###.#',
  '#.#.###.#',
  '#.#.###.#',
  '#...###.#',
  '#R......#',
  '#########',
], { x: 1, y: 7 });

const { world, man, brain } = setup([
  '#######',
  '#.....#',
  '#B###.#',
  '#.#R#.#',
  '#.#.#.#',
  '#.###.#',
  '#######',
], 'freshwater');
man.thirst = 90;
assert.equal(brain.decide(man, world).urgency, 'search');

const proactiveMan = new Man({ x: 1, y: 1 });
proactiveMan.thirst = 55;
proactiveMan.hunger = 55;
assert.equal(new Brain(69).decide(proactiveMan, world).urgency, 'hunger');

console.log('PASS: reachable food and water, shortest route, critical search, and proactive fallback');
