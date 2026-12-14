import { Graphics } from 'pixi.js';
import { gridToScreen } from './iso';
import { TILE_COLORS, type World } from './world';

interface GPos {
  x: number;
  y: number;
}

interface DrawCmd {
  op: 'L' | 'Q';
  x: number;
  y: number;
  cx?: number;
  cy?: number;
}

type WaterKind = 'sea' | 'fresh';

/**
 * Marching-squares outlines for sea and freshwater.
 * Sea is a filled ocean rect with the island cut out (rounded), so coast
 * stair-steps disappear. Freshwater ponds are filled loops. Foam is a
 * thin stroke that drifts along those edges.
 */
export class Shoreline {
  readonly fillGfx = new Graphics();
  readonly foamGfx = new Graphics();
  private foamLoops: DrawCmd[][] = [];
  private t = 0;

  constructor() {
    this.fillGfx.eventMode = 'none';
    this.foamGfx.eventMode = 'none';
  }

  clear(): void {
    this.fillGfx.clear();
    this.foamGfx.clear();
    this.foamLoops = [];
  }

  rebuild(world: World): void {
    this.clear();
    const seaLoops = traceLoops(world, 'sea');
    const freshLoops = traceLoops(world, 'fresh');

    const pad = 8;
    const c0 = gridToScreen(-pad, -pad);
    const c1 = gridToScreen(world.size + pad, -pad);
    const c2 = gridToScreen(world.size + pad, world.size + pad);
    const c3 = gridToScreen(-pad, world.size + pad);
    const minX = Math.min(c0.x, c1.x, c2.x, c3.x) - 400;
    const maxX = Math.max(c0.x, c1.x, c2.x, c3.x) + 400;
    const minY = Math.min(c0.y, c1.y, c2.y, c3.y) - 400;
    const maxY = Math.max(c0.y, c1.y, c2.y, c3.y) + 400;

    if (seaLoops.length > 0) {
      this.fillGfx.rect(minX, minY, maxX - minX, maxY - minY);
      this.fillGfx.fill({ color: TILE_COLORS.sea });
      for (const loop of seaLoops) {
        const cmds = roundLoop(loop);
        traceCmds(this.fillGfx, cmds);
        this.fillGfx.cut();
        this.foamLoops.push(cmds);
      }
    }

    for (const loop of freshLoops) {
      const cmds = roundLoop(loop);
      traceCmds(this.fillGfx, cmds);
      this.fillGfx.fill({ color: TILE_COLORS.freshwater });
      this.foamLoops.push(cmds);
    }

    // Static shallow band under the moving foam.
    for (const cmds of this.foamLoops) {
      traceCmds(this.fillGfx, cmds);
      this.fillGfx.stroke({
        width: 7,
        color: 0x8fd0ea,
        alpha: 0.35,
        cap: 'round',
        join: 'round',
      });
    }
  }

  tick(dtSec: number): void {
    if (this.foamLoops.length === 0) return;
    this.t += dtSec;
    this.foamGfx.clear();
    for (const cmds of this.foamLoops) {
      const shifted = shiftFoam(cmds, this.t);
      traceCmds(this.foamGfx, shifted);
      this.foamGfx.stroke({
        width: 1.7,
        color: 0xf4fbff,
        alpha: 0.82,
        cap: 'round',
        join: 'round',
      });
    }
  }
}

function waterAt(world: World, x: number, y: number, kind: WaterKind): boolean {
  if (!world.inBounds(x, y)) return kind === 'sea';
  const t = world.get(x, y);
  if (kind === 'sea') return t === 'sea';
  return t === 'freshwater';
}

function traceLoops(world: World, kind: WaterKind): GPos[][] {
  const segs: { a: GPos; b: GPos }[] = [];
  const seen = new Set<string>();
  const n = world.size;
  for (let y = -1; y < n; y++) {
    for (let x = -1; x < n; x++) {
      const tl = waterAt(world, x, y, kind);
      const tr = waterAt(world, x + 1, y, kind);
      const br = waterAt(world, x + 1, y + 1, kind);
      const bl = waterAt(world, x, y + 1, kind);
      const code = (tl ? 1 : 0) | (tr ? 2 : 0) | (br ? 4 : 0) | (bl ? 8 : 0);
      const top: GPos = { x: x + 0.5, y };
      const right: GPos = { x: x + 1, y: y + 0.5 };
      const bottom: GPos = { x: x + 0.5, y: y + 1 };
      const left: GPos = { x, y: y + 0.5 };
      for (const [a, b] of segmentsFor(code, top, right, bottom, left)) {
        const k = edgeKey(a, b);
        if (seen.has(k)) continue;
        seen.add(k);
        segs.push({ a, b });
      }
    }
  }
  return stitch(segs);
}

function segmentsFor(
  code: number,
  top: GPos,
  right: GPos,
  bottom: GPos,
  left: GPos,
): [GPos, GPos][] {
  switch (code) {
    case 0:
    case 15:
      return [];
    case 1:
      return [[left, top]];
    case 2:
      return [[top, right]];
    case 3:
      return [[left, right]];
    case 4:
      return [[right, bottom]];
    case 5:
      return [
        [left, bottom],
        [top, right],
      ];
    case 6:
      return [[top, bottom]];
    case 7:
      return [[left, bottom]];
    case 8:
      return [[bottom, left]];
    case 9:
      return [[top, bottom]];
    case 10:
      return [
        [top, left],
        [right, bottom],
      ];
    case 11:
      return [[right, bottom]];
    case 12:
      return [[left, right]];
    case 13:
      return [[top, right]];
    case 14:
      return [[left, top]];
    default:
      return [];
  }
}

function edgeKey(a: GPos, b: GPos): string {
  const ka = `${a.x},${a.y}`;
  const kb = `${b.x},${b.y}`;
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

function stitch(segs: { a: GPos; b: GPos }[]): GPos[][] {
  const adj = new Map<string, GPos[]>();
  const id = (p: GPos) => `${p.x},${p.y}`;
  const link = (a: GPos, b: GPos) => {
    const k = id(a);
    let list = adj.get(k);
    if (!list) {
      list = [];
      adj.set(k, list);
    }
    list.push(b);
  };
  for (const s of segs) {
    link(s.a, s.b);
    link(s.b, s.a);
  }
  const used = new Set<string>();
  const loops: GPos[][] = [];
  for (const s of segs) {
    const startEk = edgeKey(s.a, s.b);
    if (used.has(startEk)) continue;
    const loop: GPos[] = [s.a];
    let prev = s.a;
    let cur = s.b;
    used.add(startEk);
    let guard = 0;
    while (id(cur) !== id(s.a) && guard++ < 50000) {
      loop.push(cur);
      const nexts = adj.get(id(cur)) ?? [];
      let nxt: GPos | null = null;
      for (const n of nexts) {
        if (id(n) === id(prev)) continue;
        const ek = edgeKey(cur, n);
        if (used.has(ek)) continue;
        nxt = n;
        break;
      }
      if (!nxt) break;
      used.add(edgeKey(cur, nxt));
      prev = cur;
      cur = nxt;
    }
    if (loop.length >= 4) loops.push(loop);
  }
  return loops;
}

function isSharp(a: GPos, b: GPos, c: GPos): boolean {
  const dx1 = b.x - a.x;
  const dy1 = b.y - a.y;
  const dx2 = c.x - b.x;
  const dy2 = c.y - b.y;
  const l1 = Math.hypot(dx1, dy1) || 1;
  const l2 = Math.hypot(dx2, dy2) || 1;
  const dot = (dx1 / l1) * (dx2 / l2) + (dy1 / l1) * (dy2 / l2);
  return dot < 0.72;
}

function roundLoop(loop: GPos[]): DrawCmd[] {
  const n = loop.length;
  const scr = loop.map((p) => gridToScreen(p.x, p.y));
  const cmds: DrawCmd[] = [];
  for (let i = 0; i < n; i++) {
    const ip = (i - 1 + n) % n;
    const inx = (i + 1) % n;
    const curr = scr[i]!;
    const prev = scr[ip]!;
    const next = scr[inx]!;
    if (!isSharp(loop[ip]!, loop[i]!, loop[inx]!)) {
      cmds.push({ op: 'L', x: curr.x, y: curr.y });
      continue;
    }
    const a = lerp(prev, curr, 0.56);
    const b = lerp(next, curr, 0.56);
    cmds.push({ op: 'L', x: a.x, y: a.y });
    cmds.push({ op: 'Q', cx: curr.x, cy: curr.y, x: b.x, y: b.y });
  }
  return cmds;
}

function lerp(
  a: { x: number; y: number },
  b: { x: number; y: number },
  t: number,
): { x: number; y: number } {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function traceCmds(g: Graphics, cmds: DrawCmd[]): void {
  if (cmds.length === 0) return;
  const first = cmds[0]!;
  g.moveTo(first.x, first.y);
  for (const c of cmds) {
    if (c.op === 'Q') g.quadraticCurveTo(c.cx!, c.cy!, c.x, c.y);
    else g.lineTo(c.x, c.y);
  }
  g.closePath();
}

function shiftFoam(cmds: DrawCmd[], t: number): DrawCmd[] {
  return cmds.map((c, i) => {
    const w = Math.sin(t * 0.7 + i * 0.28) * 1.5;
    return {
      ...c,
      x: c.x + w,
      y: c.y + w * 0.35,
      cx: c.cx !== undefined ? c.cx + w : undefined,
      cy: c.cy !== undefined ? c.cy + w * 0.35 : undefined,
    };
  });
}

/** Manhattan-ish ring distance to sea (out of bounds counts as sea). */
export function distanceToSea(world: World, x: number, y: number, max = 22): number {
  const ix = Math.round(x);
  const iy = Math.round(y);
  const sea = (tx: number, ty: number): boolean =>
    !world.inBounds(tx, ty) || world.get(tx, ty) === 'sea';
  if (sea(ix, iy)) return 0;
  for (let r = 1; r <= max; r++) {
    for (let dx = -r; dx <= r; dx++) {
      if (sea(ix + dx, iy - r) || sea(ix + dx, iy + r)) return r;
    }
    for (let dy = -r + 1; dy <= r - 1; dy++) {
      if (sea(ix - r, iy + dy) || sea(ix + r, iy + dy)) return r;
    }
  }
  return max + 1;
}
