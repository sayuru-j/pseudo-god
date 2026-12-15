import { Brain } from '../brain';
import { seedFromStoryName } from '../story/loadStory';
import type { StoryMap } from '../story/types';
import { START_GAME_HOURS, type SimCore } from '../simCore';
import { Man } from '../man';
import { Weather } from '../weather';
import { World } from '../world';

/** Fixed seed so editor heights match a Story pack of the same tiles. */
export const EDITOR_WORLD_SEED = seedFromStoryName('__editor__');

/**
 * Build a SimCore for the map editor. Unlike createSimCore, allows a
 * non-walkable start (blank sea maps) so painting can begin before Set start.
 */
export function createEditorSim(map: StoryMap): SimCore {
  const world = new World(EDITOR_WORLD_SEED, {
    size: map.size,
    tiles: map.tiles,
    start: { x: map.start.x, y: map.start.y },
  });
  const man = new Man(world.findSpawn());
  const brain = new Brain(world.seed);
  const weather = new Weather(world.seed);
  const sim: SimCore = {
    world,
    man,
    brain,
    weather,
    seed: world.seed,
    gameHours: START_GAME_HOURS,
    diedLogged: false,
    seenTypes: new Set(),
    pendingGodPings: [],
    pendingGodEmpties: [],
  };
  world.advanceTime(sim.gameHours, false);
  weather.tick(sim.gameHours, world);
  return sim;
}
