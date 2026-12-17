import { readFile, writeFile } from 'node:fs/promises';

const source = (name) => new URL(`../../public/models/man/man_${name}.glb`, import.meta.url);
const target = new URL('../assets/models/man.glb', import.meta.url);
const clips = {
  idle: 'idle', walk: 'walking', run: 'running', sickWalk: 'sick_walk',
  pick: 'picking', eat: 'eating', drink: 'drinking', sleep: 'sleeping', die: 'dying',
  alertLook: 'alert_look', feelCold: 'feeling_cold',
  wakeLook: 'wake_up_and_look', wakeStand: 'wake_up_and_stand',
};

async function readGlb(name) {
  const file = await readFile(source(name));
  const jsonEnd = 20 + file.readUInt32LE(12);
  return { json: JSON.parse(file.toString('utf8', 20, jsonEnd)), bin: file.subarray(jsonEnd + 8) };
}

function encodeGlb(json, bin) {
  const data = Buffer.from(JSON.stringify(json));
  const padding = (4 - data.length % 4) % 4;
  const header = Buffer.alloc(20);
  header.write('glTF');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + data.length + padding + bin.length, 8);
  header.writeUInt32LE(data.length + padding, 12);
  header.write('JSON', 16);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bin.length);
  binHeader.write('BIN\0', 4);
  return Buffer.concat([header, data, Buffer.alloc(padding, 32), binHeader, bin]);
}

// The source clips share the idle model's rig. Copy only animation keyframes from
// each additional GLB so Godot imports a single skeleton and AnimationPlayer.
const base = await readGlb(clips.idle);
const { json } = base;
const pieces = [base.bin];
let offset = base.bin.length;
const names = new Map(json.nodes.map((node, index) => [node.name, index]));
json.animations = [];

for (const [name, asset] of Object.entries(clips)) {
  const { json: clip, bin } = await readGlb(asset);
  const animation = structuredClone(clip.animations[0]);
  const copied = new Map();
  const copyAccessor = (index) => {
    if (copied.has(index)) return copied.get(index);
    const accessor = { ...clip.accessors[index] };
    const view = { ...clip.bufferViews[accessor.bufferView] };
    const start = view.byteOffset ?? 0;
    const bytes = Buffer.from(bin.subarray(start, start + view.byteLength));
    view.byteOffset = offset;
    pieces.push(bytes);
    offset += bytes.length;
    const padding = (4 - offset % 4) % 4;
    if (padding) pieces.push(Buffer.alloc(padding));
    offset += padding;
    accessor.bufferView = json.bufferViews.push(view) - 1;
    const targetIndex = json.accessors.push(accessor) - 1;
    copied.set(index, targetIndex);
    return targetIndex;
  };
  for (const sampler of animation.samplers) {
    sampler.input = copyAccessor(sampler.input);
    sampler.output = copyAccessor(sampler.output);
  }
  for (const channel of animation.channels) {
    const bone = clip.nodes[channel.target.node].name;
    if (!names.has(bone)) throw new Error(`${name} refers to unknown rig node ${bone}`);
    channel.target.node = names.get(bone);
  }
  animation.name = name;
  json.animations.push(animation);
}

json.buffers[0].byteLength = offset;
await writeFile(target, encodeGlb(json, Buffer.concat(pieces)));
