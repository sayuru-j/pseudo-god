import { AnimatedSprite, Container, Sprite } from 'pixi.js';
import { gridToScreen } from './iso';
import type { Man } from './man';
import {
  createAnimated,
  getTexture,
  makeShadowEllipse,
  playAnim,
  stoneVariant,
  treeVariant,
} from './sprites';
import { type TileType, type World } from './world';

export type Facing = 'down' | 'up' | 'left' | 'right';

function facingFromDelta(dx: number, dy: number): Facing {
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? 'right' : 'left';
  }
  return dy >= 0 ? 'down' : 'up';
}

/** Iso depth key: higher draws later (in front). */
export function depthKey(x: number, y: number, bias = 0): number {
  return Math.floor((x + y) * 100 + bias);
}

export class ManActor {
  readonly root = new Container();
  private readonly shadow: Sprite;
  private readonly body: AnimatedSprite;
  facing: Facing = 'down';
  private lastAnim = '';

  constructor() {
    this.shadow = makeShadowEllipse(22, 10, 0.3);
    this.shadow.y = 2;
    this.body = createAnimated('man', 'idle-down');
    this.body.anchor.set(0.5, 0.65);
    this.root.addChild(this.shadow, this.body);
    this.root.sortableChildren = true;
    this.shadow.zIndex = 0;
    this.body.zIndex = 2;
  }

  update(man: Man): void {
    const p = man.renderPos();
    const s = gridToScreen(p.x, p.y);
    this.root.x = s.x;
    this.root.y = s.y;
    this.root.zIndex = depthKey(p.x, p.y, 50);
    this.root.alpha = man.alive ? 1 : 0.4;

    if (man.moving) {
      const dx = man.x - man.fromX;
      const dy = man.y - man.fromY;
      if (dx !== 0 || dy !== 0) this.facing = facingFromDelta(dx, dy);
    }

    let anim: string;
    if (!man.alive || man.action === 'sleep') anim = 'sleep';
    else if (man.action === 'drink') anim = 'drink';
    else if (man.action === 'eat') anim = 'eat';
    else if (man.moving) anim = `walk-${this.facing}`;
    else anim = `idle-${this.facing}`;

    if (anim !== this.lastAnim) {
      this.lastAnim = anim;
      playAnim(this.body, 'man', anim);
      this.body.rotation = anim === 'sleep' ? 0.45 : 0;
    }

    if (!man.alive) this.body.tint = 0xffffff;
    else if (man.isSick) this.body.tint = 0x3dcc6a;
    else if (man.action === 'drink') this.body.tint = 0x88ccff;
    else if (man.action === 'eat') this.body.tint = 0xb8e986;
    else if (man.action === 'craft') this.body.tint = 0xffd27a;
    else if (man.action === 'gather') this.body.tint = 0xd4c4a8;
    else this.body.tint = 0xffffff;
  }
}

export class PropLayer {
  private readonly byKey = new Map<string, Container>();
  private world: World | null = null;
  private readonly parent: Container;

  constructor(parent: Container) {
    this.parent = parent;
  }

  clear(): void {
    for (const c of this.byKey.values()) {
      this.parent.removeChild(c);
      c.destroy({ children: true });
    }
    this.byKey.clear();
    this.world = null;
  }

  rebuild(world: World): void {
    this.clear();
    this.world = world;
    for (let y = 0; y < world.size; y++) {
      for (let x = 0; x < world.size; x++) {
        this.syncProp(x, y);
      }
    }
  }

  refreshAround(x: number, y: number, r = 2): void {
    if (!this.world) return;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const tx = x + dx;
        const ty = y + dy;
        if (!this.world.inBounds(tx, ty)) continue;
        this.syncProp(tx, ty);
      }
    }
  }

  /** Intro: show props within Manhattan `radius` of spawn. */
  setIntroReveal(spawnX: number, spawnY: number, radius: number): void {
    for (const [key, node] of this.byKey) {
      const [xs, ys] = key.split(',');
      const tx = Number(xs);
      const ty = Number(ys);
      const d = Math.abs(tx - spawnX) + Math.abs(ty - spawnY);
      node.alpha = d <= radius ? 1 : 0;
    }
  }

  clearIntroReveal(): void {
    for (const node of this.byKey.values()) node.alpha = 1;
  }

  private syncProp(x: number, y: number): void {
    const world = this.world!;
    const type = world.get(x, y);
    const key = `${x},${y}`;
    const frame = propFrame(world.seed, x, y, type, world);
    const existing = this.byKey.get(key);

    if (!frame) {
      if (existing) {
        this.parent.removeChild(existing);
        existing.destroy({ children: true });
        this.byKey.delete(key);
      }
      return;
    }

    if (existing) {
      const spr = existing.children[1] as Sprite | undefined;
      if (spr && spr.texture === getTexture('props', frame)) {
        existing.zIndex = depthKey(x, y, 40);
        return;
      }
      this.parent.removeChild(existing);
      existing.destroy({ children: true });
      this.byKey.delete(key);
    }

    const node = new Container();
    const s = gridToScreen(x, y);
    node.x = s.x;
    node.y = s.y;
    node.zIndex = depthKey(x, y, 40);

    const shadow = makeShadowEllipse(
      type === 'tree' ? 28 : type === 'stone' ? 20 : 22,
      type === 'tree' ? 12 : 8,
      0.26,
    );
    shadow.y = 4;
    const spr = new Sprite(getTexture('props', frame));
    spr.anchor.set(0.5, 0.85);
    node.addChild(shadow, spr);
    this.parent.addChild(node);
    this.byKey.set(key, node);
  }
}

function propFrame(
  seed: number,
  x: number,
  y: number,
  type: TileType,
  world: World,
): string | null {
  if (type === 'tree' || type === 'burningTree') {
    return treeVariant(seed, x, y) === 0 ? 'tree_a' : 'tree_b';
  }
  if (type === 'stump' || type === 'burntStump') return 'stump_burnt';
  if (type === 'stone') {
    return stoneVariant(seed, x, y) === 0 ? 'stone_a' : 'stone_b';
  }
  if (type === 'berry') {
    return world.hasBerries[y]![x] ? 'bush_full' : 'bush_empty';
  }
  if (type === 'poisonBerry') {
    return world.hasBerries[y]![x] ? 'bush_poison' : 'bush_empty';
  }
  return null;
}
