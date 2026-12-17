# Tales of the Pseudo God — Godot

Import `project.godot` in the standard **Godot 4.8** editor and press **F6** from `scenes/game.tscn` or **F5** from anywhere in the project. The included simulation libraries target Windows and Linux on x86-64. The project runs independently of the browser build, Node.js, and .NET.

From the repository root, a Godot executable on `PATH` can import and run the game.

```sh
godot --headless --path godot --editor --import
godot --path godot
```

## Play and authoring

| Mode | Controls and features |
| --- | --- |
| Manual | WASD moves relative to the camera. Shift sprints. Right-click or tap to set a destination. Double-click or double-tap to sprint there. The HUD provides contextual Pick, Drink, Sleep, Wake, and inventory actions. |
| A.I. Adventure | Enter a seed or roll a new one. The survival brain handles routing, gathering, crafting, and rest. God Powers can create springs, strike trees, and empty the pack. God Chat uses scripted responses based on the man's current state. |
| A.I. Story | Episode 1 plays its authored itinerary, Genesis introduction, chronicle, dialogue, and character animation. The story catalog lives in `assets/stories/index.json`. |
| Map Editor | Paint terrain, flood fill, erase, place the start, and undo or redo strokes. Import and export browser-format `map.json` and `timeline.json`. Use the timeline's JSON editor for scheduled events, triggers, dialogue, and animation parameters. Validate a map and timeline before running a playtest. |

Wheel or pinch zooms. Middle drag pans. Hold **Shift** and drag with the middle button to orbit or tilt the camera. **F** follows the man again. **B** opens the pack, **C** opens the chronicle, **Space** pauses the clock, and **Esc** opens the pause menu. **1–5** change the A.I. speed. Graphics, audio, weather previews, and the sight and collision overlays are available from the HUD.

The Weather panel previews dawn, daylight, sunset, and moonlight. Choose **Live lighting** to follow the simulation clock again. Use **Options** to adjust the foliage density, shadows, fog, bloom, depth of field, and wind. The editor and wide map views keep the terrain in focus.

Continue reads the local autosave. The pause menu exports save JSON, and the title menu imports both Godot saves and browser Adventure checkpoints. Godot stores settings and autosaves in the platform's Godot `user://` directory.

Press **R** for the recorder. It exports PNG stills and Motion JPEG AVI. Full Game includes the HUD and stereo game audio. Scene Only renders from a dedicated 3D viewport at the selected resolution. A.I. day ranges replay from the start, and long recordings split into numbered files. Press **Esc** to finish a recording and keep its completed frames.

## Verification and export

```sh
godot --headless --path godot -- --smoke --noAutosave
godot --headless --path godot -- --selftest --noAutosave
godot --path godot -- --play
godot --path godot -- --story=episode-1 --noIntro
godot --path godot -- --seed=69 --fast
```

Use `--time=18:30` to preview sunset lighting independently of gameplay. Other launch flags include `--debugPing`, `--debugGod`, `--rec`, `--debugSight`, `--debugLoco`, and `--debugCollision`. Use `--noAutosave` when testing with the normal user-data directory. The Windows Desktop and Linux Desktop presets use the standard Godot 4.8 export templates. Export to an existing directory and keep the executable, PCK, and simulation library together.

## Development

Godot owns the scene tree, graphics, input, UI, audio, and export. `shared/simulation.ts` adapts the existing TypeScript world generator, AI, save schema, and story director. The generated `shared/simulation.js` runs inside the QuickJS GDExtension. Rebuild the bundle after changing shared gameplay code.

```sh
npm ci
node godot/tools/bundle-simulation.mjs
node godot/tools/merge-character.mjs
```

To rebuild the included native libraries, use Zig 0.15.2, the QuickJS 2025-09-13 source release, and the Godot 4.8 C header generated with `godot --headless --dump-gdextension-interface`. Pass the directory containing `gdextension_interface.h` to the build script. The game runs with the checked-in libraries and generated assets.

```sh
node godot/tools/build-native.mjs /path/to/zig /path/to/godot-header /path/to/quickjs-2025-09-13 windows linux
node godot/tools/convert-trees.mjs /path/to/draco3dgltf.js
```

Tree conversion uses `draco3dgltf` 1.5.9. The terrain and weather shaders use Godot's Compatibility renderer. Their lighting, water, and foliage appearance differs from the browser renderer. See [LICENSES.md](LICENSES.md) for bundled third-party notices.
