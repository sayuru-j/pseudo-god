import { Container } from 'pixi.js';
import { depthKey } from './entities';
import { gridToScreen } from './iso';
import { FireProp } from './stormFx';
import { isFireTile, type World } from './world';

/**
 * Flame + rising smoke for every burning tile.
 * Drawn above fog so smoke is visible from far away.
 */
export class FireLayer {
  readonly root = new Container();
  private readonly byKey = new Map<string, FireProp>();

  constructor() {
    this.root.sortableChildren = true;
    this.root.eventMode = 'none';
  }

  clear(): void {
    for (const fx of this.byKey.values()) {
      this.root.removeChild(fx.root);
      fx.root.destroy({ children: true });
    }
    this.byKey.clear();
  }

  sync(world: World): void {
    const live = new Set<string>();
    for (const f of world.listFires()) {
      const key = `${f.x},${f.y}`;
      live.add(key);
      let fx = this.byKey.get(key);
      if (!fx) {
        const kind = world.get(f.x, f.y) === 'campfire' ? 'campfire' : 'tree';
        fx = new FireProp(kind);
        const s = gridToScreen(f.x, f.y);
        fx.root.x = s.x;
        fx.root.y = s.y;
        fx.root.zIndex = depthKey(f.x, f.y, 80);
        this.root.addChild(fx.root);
        this.byKey.set(key, fx);
      }
    }
    for (const [key, fx] of this.byKey) {
      if (live.has(key)) continue;
      this.root.removeChild(fx.root);
      fx.root.destroy({ children: true });
      this.byKey.delete(key);
    }
  }

  tick(dtSec: number): void {
    for (const fx of this.byKey.values()) fx.tick(dtSec);
  }
}

export function fireTileKey(world: World, x: number, y: number): boolean {
  return world.inBounds(x, y) && isFireTile(world.get(x, y));
}
