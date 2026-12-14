import {
  AnimatedSprite,
  Assets,
  Rectangle,
  Sprite,
  Texture,
  Spritesheet,
  type SpritesheetData,
} from 'pixi.js';

export type SheetName = 'man' | 'tiles' | 'props' | 'icons';

interface AtlasAnim {
  frames: string[];
  loop?: boolean;
}

interface PixelboltAtlas {
  frames: Record<
    string,
    {
      frame: { x: number; y: number; w: number; h: number };
      duration?: number;
      anchor?: { x: number; y: number };
      pivot?: { x: number; y: number };
      sourceSize?: { w: number; h: number };
      spriteSourceSize?: { x: number; y: number; w: number; h: number };
    }
  >;
  animations?: Record<string, AtlasAnim>;
  meta?: { size?: { w: number; h: number }; scale?: string };
}

export interface LoadedSheet {
  name: SheetName;
  spritesheet: Spritesheet;
  textures: Record<string, Texture>;
  animations: Record<string, Texture[]>;
  animMeta: Record<string, { loop: boolean; durations: number[] }>;
  atlas: PixelboltAtlas;
}

const sheets = new Map<SheetName, LoadedSheet>();

function toSpritesheetData(atlas: PixelboltAtlas): SpritesheetData {
  const frames: SpritesheetData['frames'] = {};
  for (const [name, f] of Object.entries(atlas.frames)) {
    frames[name] = {
      frame: { x: f.frame.x, y: f.frame.y, w: f.frame.w, h: f.frame.h },
      sourceSize: f.sourceSize,
      spriteSourceSize: f.spriteSourceSize,
      anchor: f.anchor ?? f.pivot,
    };
  }
  const animations = Object.fromEntries(
    Object.entries(atlas.animations ?? {}).map(([k, v]) => [k, v.frames]),
  );
  return {
    frames,
    animations,
    meta: {
      scale: atlas.meta?.scale ?? '1',
      size: atlas.meta?.size,
    },
  };
}

async function loadOne(name: SheetName): Promise<LoadedSheet> {
  const base = `/sprites/${name}`;
  const atlas = (await fetch(`${base}.atlas.json`).then((r) =>
    r.json(),
  )) as PixelboltAtlas;
  const texture = (await Assets.load(`${base}.png`)) as Texture;
  texture.source.scaleMode = 'nearest';

  const spritesheet = new Spritesheet(texture, toSpritesheetData(atlas));
  await spritesheet.parse();

  for (const tex of Object.values(spritesheet.textures)) {
    tex.source.scaleMode = 'nearest';
  }

  const animMeta: LoadedSheet['animMeta'] = {};
  for (const [animName, clip] of Object.entries(atlas.animations ?? {})) {
    animMeta[animName] = {
      loop: clip.loop !== false,
      durations: clip.frames.map((fn) => atlas.frames[fn]?.duration ?? 100),
    };
  }

  const loaded: LoadedSheet = {
    name,
    spritesheet,
    textures: spritesheet.textures,
    animations: spritesheet.animations,
    animMeta,
    atlas,
  };
  sheets.set(name, loaded);
  return loaded;
}

export async function loadAllSprites(): Promise<void> {
  await Promise.all(
    (['man', 'tiles', 'props', 'icons'] as SheetName[]).map(loadOne),
  );
}

export function getSheet(name: SheetName): LoadedSheet {
  const s = sheets.get(name);
  if (!s) throw new Error(`Sprite sheet "${name}" not loaded`);
  return s;
}

export function getTexture(sheet: SheetName, frame: string): Texture {
  const tex = getSheet(sheet).textures[frame];
  if (!tex) throw new Error(`Missing frame ${sheet}/${frame}`);
  return tex;
}

export function createAnimated(
  sheet: SheetName,
  anim: string,
): AnimatedSprite {
  const s = getSheet(sheet);
  const frames = s.animations[anim];
  if (!frames?.length) throw new Error(`Missing animation ${sheet}/${anim}`);
  const sprite = new AnimatedSprite(frames);
  const meta = s.animMeta[anim];
  const avg =
    meta && meta.durations.length
      ? meta.durations.reduce((a, b) => a + b, 0) / meta.durations.length
      : 100;
  sprite.animationSpeed = 1000 / 60 / avg;
  sprite.loop = meta?.loop ?? true;
  sprite.play();
  return sprite;
}

export function playAnim(
  sprite: AnimatedSprite,
  sheet: SheetName,
  anim: string,
): void {
  const s = getSheet(sheet);
  const frames = s.animations[anim];
  if (!frames?.length) return;
  const meta = s.animMeta[anim];
  const same =
    sprite.textures.length === frames.length &&
    sprite.textures.every((t, i) => t === frames[i]);
  if (!same) {
    sprite.textures = frames;
    sprite.gotoAndPlay(0);
  } else if (!sprite.playing) {
    sprite.play();
  }
  sprite.loop = meta?.loop ?? true;
  const avg =
    meta && meta.durations.length
      ? meta.durations.reduce((a, b) => a + b, 0) / meta.durations.length
      : 100;
  sprite.animationSpeed = 1000 / 60 / avg;
}

export function grassVariant(seed: number, x: number, y: number): number {
  let h =
    (seed >>> 0) ^
    Math.imul(x + 1, 0x9e3779b1) ^
    Math.imul(y + 1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h >>> 0) % 3;
}

export function stoneVariant(seed: number, x: number, y: number): 0 | 1 {
  return grassVariant(seed, x + 17, y + 31) % 2 === 0 ? 0 : 1;
}

export function treeVariant(seed: number, x: number, y: number): 0 | 1 {
  return grassVariant(seed, x + 3, y + 9) % 2 === 0 ? 0 : 1;
}

export function makeShadowEllipse(w: number, h: number, alpha = 0.28): Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(4, Math.ceil(w));
  canvas.height = Math.max(4, Math.ceil(h));
  const ctx = canvas.getContext('2d')!;
  const gx = canvas.width / 2;
  const gy = canvas.height / 2;
  const grad = ctx.createRadialGradient(gx, gy, 0, gx, gy, Math.max(gx, gy));
  grad.addColorStop(0, `rgba(0,0,0,${alpha})`);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(gx, gy, gx * 0.95, gy * 0.95, 0, 0, Math.PI * 2);
  ctx.fill();
  const tex = Texture.from(canvas);
  tex.source.scaleMode = 'nearest';
  const spr = new Sprite(tex);
  spr.anchor.set(0.5, 0.5);
  return spr;
}

export function makeVisionGlow(radiusPx: number): Sprite {
  const size = Math.ceil(radiusPx * 2);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(
    size / 2,
    size / 2,
    radiusPx * 0.15,
    size / 2,
    size / 2,
    radiusPx,
  );
  g.addColorStop(0, 'rgba(255, 236, 180, 0.22)');
  g.addColorStop(0.55, 'rgba(255, 220, 140, 0.08)');
  g.addColorStop(1, 'rgba(255, 220, 140, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = Texture.from(canvas);
  const spr = new Sprite(tex);
  spr.anchor.set(0.5, 0.5);
  spr.blendMode = 'add';
  return spr;
}

export function readDebugGridFlag(): boolean {
  const q = new URLSearchParams(window.location.search);
  return q.get('debug') === '1' || q.get('debug') === 'true';
}

export function frameRect(
  sheet: SheetName,
  frame: string,
): Rectangle | null {
  const f = getSheet(sheet).atlas.frames[frame]?.frame;
  if (!f) return null;
  return new Rectangle(f.x, f.y, f.w, f.h);
}
