import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { KHRDracoMeshCompression } from '@gltf-transform/extensions';

const modulePath = process.argv[2];
if (!modulePath) throw new Error('Pass the path to draco3dgltf.js from draco3dgltf 1.5.9.');
const { default: draco } = await import(pathToFileURL(resolve(modulePath)));
const io = new NodeIO().registerExtensions([KHRDracoMeshCompression]).registerDependencies({
  'draco3d.decoder': await draco.createDecoderModule(),
});

for (const kind of ['oak', 'birch', 'cherry']) {
  const source = new URL(`../../public/models/env/${kind}Trees/${kind}TreesVisual-compressed.glb`, import.meta.url);
  const bytes = await readFile(source);
  const jsonEnd = 20 + bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.toString('utf8', 20, jsonEnd));
  // The original browser applies a custom foliage material using these meshes
  // as cluster anchors. Godot shades them with its native foliage script.
  json.extensionsUsed = json.extensionsUsed.filter((extension) => extension !== 'KHR_texture_basisu');
  json.extensionsRequired = json.extensionsRequired.filter((extension) => extension !== 'KHR_texture_basisu');
  for (const material of json.materials) delete material.pbrMetallicRoughness.baseColorTexture;
  delete json.textures;
  delete json.images;
  delete json.samplers;
  const document = await io.readJSON({ json, resources: { '@glb.bin': bytes.subarray(jsonEnd + 8) } });
  for (const extension of document.getRoot().listExtensionsUsed()) extension.dispose();
  await io.write(fileURLToPath(new URL(`../assets/models/${kind}.glb`, import.meta.url)), document);
}
