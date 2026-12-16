import { GAME_MINUTE_HOURS, WALK_PER_GAME_MINUTE, type GridPos } from '../iso';
import type { DirectedEpisode, SimCore, SimStepResult } from '../simCore';

const COAST = { x: 43, y: 82 };
const BEACH = { x: 43, y: 79 };
const GOOD_BUSH = { x: 42, y: 72 };
const BAD_BUSH = { x: 48, y: 72 };
const SPRING = { x: 33, y: 60 };
const STONE = { x: 47, y: 66 };
const TREE = { x: 43, y: 66 };
const CAMP = { x: 44, y: 67 };
const FIRE_SIDE = { x: 43, y: 67 };
const FIRE_BUSH = { x: 44, y: 66 };
const STORE_BUSH = { x: 44, y: 70 };

const minute = (hour: number, min: number) => hour * 60 + min;

/** Episode 1 stages actions against the live island on the fixed sim clock. */
export class EpisodeOne implements DirectedEpisode {
  warmth = 24;
  health = 100;
  quiet = false;
  ended = false;
  private tick = 0;
  private destination: GridPos | null = null;
  private poseUntil = 0;

  constructor(sim: SimCore) {
    sim.man.energy = 65;
    sim.man.startSleep();
    sim.world.episodeOneVisuals = true;
    // Scripted rain ends just after the strike, before the tree can go out.
    sim.weather.restoreSave({
      ...sim.weather.captureSave(), dayRolled: 3, stormStart: 16.5,
      stormEnd: 18.1, strikes: [], strikeCursor: 0,
    });
  }

  step(sim: SimCore): SimStepResult {
    this.tick += 1;
    sim.gameHours = this.tick / 60;
    const { man, world } = sim;
    const result: SimStepResult = {
      events: [], tilesDirty: world.advanceTime(sim.gameHours, sim.weather.isStorming(sim.gameHours)),
    };
    if (this.ended) return result;

    if (this.tick >= this.poseUntil && !man.moving && man.action !== 'sleep') man.action = 'idle';
    const sleeping = man.action === 'sleep';
    // Author the rate of exhaustion for this itinerary. Keep the regular needs,
    // eating, drinking, poison, movement and inventory implementations.
    const restlessness = this.tick < minute(5, 30);
    const exhaustionFloor = this.tick < minute(21, 30) ? 8 : 2;
    man.energy = Math.max(exhaustionFloor, man.energy);
    man.thirst = Math.min(98, man.thirst);
    man.hunger = Math.min(98, man.hunger);
    const priorEnergy = man.energy;
    man.tickCalendar(sim.gameHours);
    man.advanceNeeds(GAME_MINUTE_HOURS, sleeping, sim.gameHours);
    if (sleeping && restlessness) man.energy = priorEnergy - 0.05;
    else if (!sleeping && !restlessness && this.tick < minute(21, 30)) {
      man.energy = Math.max(exhaustionFloor, priorEnergy - 0.022);
    }

    const discover = (name: string) => {
      result.events.push({ kind: 'discovery', message: `Discovered ${name}` });
    };
    const cue = (label: string) => result.events.push({ kind: 'episodeCue', label });
    const sound = (file: string) => result.events.push({ kind: 'episodeCue', audio: `/sounds/${file}.mp3` });
    const pose = (action: 'eat' | 'drink' | 'craft' | 'gather') => {
      this.destination = null;
      man.cancelMove();
      this.poseUntil = this.tick + 7;
      man.action = action;
    };
    const sleep = () => {
      this.destination = null;
      man.startSleep();
    };
    const wake = () => { man.action = 'idle'; };
    const walk = (target: GridPos) => { this.destination = target; };

    switch (this.tick) {
      case minute(0, 8): wake(); break;
      case minute(0, 27): discover('DARKNESS'); break;
      case minute(0, 31): walk({ x: 40, y: 80 }); break;
      case minute(0, 54): cue('sit'); sound('shiver'); break;
      case minute(1, 4): cue('releasePose'); sleep(); break;
      case minute(1, 26): wake(); break;
      case minute(1, 38): walk({ x: 46, y: 80 }); break;
      case minute(2, 30): cue('sit'); sound('shiver'); break;
      case minute(2, 40): cue('releasePose'); sleep(); break;
      case minute(3, 6): wake(); break;
      case minute(3, 20): walk(BEACH); break;
      case minute(4, 50): sleep(); break;
      case minute(5, 30):
        wake(); man.energy = 27; cue('wake'); cue('dawn'); break;
      case minute(5, 36): cue('releasePose'); walk({ x: 43, y: 75 }); break;
      case minute(5, 43): discover('GRASS'); break;
      case minute(5, 48): discover('SAND'); break;
      case minute(5, 53): discover('SEA'); break;
      case minute(6, 2): discover('TREE'); break;
      case minute(6, 31): discover('THIRST'); break;
      case minute(7, 0): man.hunger = 76; walk(GOOD_BUSH); break;
      case minute(7, 17): pose('gather'); break;
      case minute(7, 25):
        result.tilesDirty = world.pickBerries(GOOD_BUSH.x, GOOD_BUSH.y) || result.tilesDirty;
        man.eatBerry(); pose('eat'); discover('FOOD'); break;
      case minute(7, 37): walk(BAD_BUSH); break;
      case minute(8, 36): pose('gather'); break;
      case minute(8, 44):
        result.tilesDirty = world.pickBerries(BAD_BUSH.x, BAD_BUSH.y) || result.tilesDirty;
        man.energy = Math.max(40, man.energy);
        man.eatPoisonBerry(); pose('eat'); this.health = 45;
        sound('poison_stagger'); discover('POISON'); break;
      case minute(8, 54): discover('DANGER'); break;
      case minute(9, 0):
        man.thirst = 91; man.sickRemainingHours = 0.35; walk(COAST); break;
      case minute(9, 55):
        // He tastes the sea without letting the additional thirst hit end the episode.
        man.thirst = Math.min(man.thirst, 84);
        man.drinkSea(); man.sickRemainingHours = 0.65; pose('drink'); break;
      case minute(10, 8): walk(SPRING); break;
      case minute(11, 51): man.drink(); pose('drink'); discover('DRINK'); break;
      case minute(12, 10): walk(STONE); break;
      case minute(13, 5):
        man.addItem('stone'); pose('gather'); discover('STONE'); break;
      case minute(13, 13): man.addItem('stone'); pose('gather'); break;
      case minute(13, 20): walk(FIRE_SIDE); break;
      case minute(14, 0): man.addItem('stick'); pose('gather'); discover('STICK'); break;
      case minute(14, 45):
        man.removeOne('stone'); man.removeOne('stone'); man.addItem('sharp stone');
        man.foundRecipes.add('sharp-stone'); pose('craft'); discover('SHARP STONE'); break;
      case minute(16, 46): cue('distantThunder'); break;
      case minute(18, 0):
        if (world.igniteTree(TREE.x, TREE.y, sim.gameHours)) {
          result.tilesDirty = true;
          result.events.push({ kind: 'lightning', x: TREE.x, y: TREE.y, audio: '/sounds/lightning_strike_tree.mp3' });
          discover('LIGHTNING');
          walk({ x: 44, y: 69 });
        }
        break;
      case minute(18, 30): walk(FIRE_SIDE); break;
      case minute(18, 42):
        this.health = Math.max(30, this.health - 15);
        man.knowsFireIsHot = true; pose('gather'); sound('fire_hurt'); discover('FIRE'); break;
      case minute(19, 4):
        man.removeOne('stick'); man.addItem('torch'); man.lightTorch(sim.gameHours);
        man.foundRecipes.add('torch'); pose('craft'); sound('torch_ignite'); discover('TORCH'); break;
      case minute(19, 15): walk(FIRE_BUSH); break;
      case minute(19, 22):
        result.tilesDirty = world.pickBerries(FIRE_BUSH.x, FIRE_BUSH.y) || result.tilesDirty;
        man.addItem('berry'); pose('gather'); break;
      case minute(19, 25): walk(FIRE_SIDE); break;
      case minute(19, 31): pose('craft'); sound('berry_roast'); break;
      case minute(19, 38):
        man.removeOne('berry'); man.addItem('cooked berry');
        man.foundRecipes.add('cooked-berry'); pose('craft'); break;
      case minute(19, 43): man.eatFromInventory(); pose('eat'); break;
      case minute(19, 46): discover('COOKED BERRY'); break;
      case minute(20, 0): walk(STORE_BUSH); break;
      case minute(20, 15):
        result.tilesDirty = world.pickBerries(STORE_BUSH.x, STORE_BUSH.y) || result.tilesDirty;
        man.addItem('berry'); pose('gather'); break;
      case minute(20, 26): walk(STONE); break;
      case minute(20, 44): man.addItem('stone'); pose('gather'); break;
      case minute(20, 54): walk(FIRE_SIDE); break;
      case minute(21, 11): man.addItem('stick'); man.addItem('berry'); pose('gather'); break;
      case minute(21, 30):
        result.tilesDirty = world.placeCampfire(CAMP.x, CAMP.y) || result.tilesDirty;
        man.energy = 9; cue('sit'); break;
      case minute(21, 53): discover('WARMTH'); break;
      case minute(22, 0): cue('releasePose'); sleep(); break;
      case minute(29, 0): man.clearInventory(); this.quiet = true; sound('bag_empty'); break;
      case minute(29, 2): wake(); cue('openBag'); break;
      case minute(29, 29): cue('closeBag'); this.quiet = false; break;
      case minute(29, 30): cue('dawn'); break;
      case minute(29, 36): discover('TIME'); walk(GOOD_BUSH); break;
      case minute(29, 51):
        world.pickBerries(GOOD_BUSH.x, GOOD_BUSH.y);
        man.addItem('berry'); pose('gather'); result.tilesDirty = true; break;
      case minute(29, 57): discover('THE WORLD GIVES & TAKES'); break;
      case minute(42, 42): walk(COAST); break;
      case minute(43, 0): cue('horizon'); break;
      case minute(43, 9): wake(); this.ended = true; break;
    }

    if (this.tick < minute(5, 30)) this.warmth = Math.max(9, this.warmth - 0.055);
    else if (this.tick >= minute(21, 30) && this.tick < minute(29, 0)) {
      this.warmth = Math.min(93, this.warmth + 1.7);
    } else {
      this.warmth += (44 - this.warmth) * 0.012;
    }
    if (this.tick >= minute(9, 0)) this.health = Math.min(100, this.health + 0.1);

    if (man.moving) man.advanceMove(WALK_PER_GAME_MINUTE * man.walkSpeedFactor);
    if (!man.moving && this.destination) {
      const next = world.stepToward(man.pos, this.destination);
      if (next) man.beginMove(next);
      else this.destination = null;
    }
    world.revealAround(man.pos);
    for (const event of result.events) event.atHour = sim.gameHours;
    return result;
  }
}
