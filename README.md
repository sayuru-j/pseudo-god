# Tales of the Pseudo God

Browser survival / story sim: one man, needs (thirst, hunger, energy), a procedural world, and a rule-based brain — or you take the controls yourself.

Built with **Vite**, **TypeScript**, and **Three.js WebGPU**.

## Requirements

- Node.js 20+
- A browser with WebGPU (recent Chrome / Edge recommended)

## Setup

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually `http://localhost:5173`).

```bash
npm run build    # typecheck + production build
npm run preview  # serve the build
```

## Play modes

From the main menu:

| Mode | What it is |
|------|------------|
| **Play (Manual)** | You move the man (WASD / click-to-move). Needs, pick/drink/sleep, inventory, day clock. |
| **Play (A.I)** | Brain drives the man. Pick a story pack (e.g. Episode 1). Same HUD language as Manual. |
| **Options** | Mute, graphics (quality, shadows, fog, bloom), and related prefs. |

**Esc** opens Exit in all modes (freezes time, hides HUD). In-game **Settings** matches Options and hides HUD while open.

### Manual controls

- **WASD** — move · **Shift** — sprint
- **Right-click / tap** — move to point · **double-click / double-tap** — sprint there
- **Wheel / pinch** — zoom
- Contextual **Pick / Drink / Sleep** when near water or berries
- Bottom-left **bag** — inventory · bottom-right **mute / settings**

### Stories

Packs live under `public/stories/`. Catalog: `public/stories/index.json`.

Each pack: `map.json` + `timeline.json` (pings, empties, strikes, timed beats).

### Cinematic Recorder

Press **R** in the menu or during play to pause the scene and set up a recording. **Full game** captures the game tab with its HUD and exports WebM video. Choose **This Tab** in the share dialog and enable **Share tab audio** for videos. Press **Esc** during a take to stop and save. The scene holds again when capture finishes. Close the panel to return to live play.

**Scene only** uses the fixed-frame recorder for silent video at the chosen FPS and resolution. Full game capture uses the tab's actual size and frame rate, with the selected settings as capture targets. **Still** exports a PNG. In **Play (Manual)**, WASD and click-to-move remain available during a take.

In **Play (A.I.)**, choose a timed clip from the current view or an inclusive day range. **Day 1 through Day 2** begins at the story's opening time and stops at **Day 3 00:00**, or earlier if the man dies. Day ranges restart the current story or seed and replay the simulation and timeline up to the first requested day. At the default **240×** record speed, one video second advances four game hours. Use **1×** for normal game speed.

Long recordings write one numbered video part at a time. A 1080p scene-only part holds up to 18,000 frames (10,000 at 2K or 6,000 at 4K). Full game capture uses the same limits for its frame clock. When prompted, choose an export folder or use **Download part** each time a part finishes. Import the files into your editor in filename order. Cancel keeps parts that were already saved.

Story dialogue pauses the recorded game clock while the animations play. Full game videos include the live dialogue audio. Scene-only timed clips replay an in-progress dialogue animation without audio. After a day-range export or cancellation, the game stays at the simulation time shown in the recorder and restores the camera.

## URL flags

Useful shortcuts (also skip the main menu when set):

| Flag | Effect |
|------|--------|
| `?play=1` | Jump into Manual Play |
| `?story=episode-1` | Boot that story |
| `?seed=69` | Adventure seed (debug path) |
| `?fast=1` | Faster sim speeds in the HUD |
| `?selftest=1` | Determinism self-test only |
| `?rec=1` | Recorder-oriented boot |
| `?debugSight=1` / `?debugLoco=1` / `?debugPing=1` / `?debugGod=1` | Debug overlays / logs |

## Scripts

| Script | Purpose |
|--------|---------|
| `npm run dev` | Dev server |
| `npm run build` | `tsc` + Vite build |
| `npm run preview` | Preview production build |
| `npm run art` | Pixelbolt asset build |
| `npm run lowpoly:world` | Process world GLB assets |
| `npm run selftest` | Episode-1 related script (`tsx`) |

## Layout

```
src/
  render3d/     Three.js WebGPU renderer, camera, Empty/Story play HUD
  story/        Story load + director
  brain.ts      Rule-based AI
  mainMenu.ts   Title / Options
  ui.ts         Legacy / shared HUD bits
public/
  stories/      Story packs
  models/       Man + environment GLBs
  ui/           HUD icons, logo
```

## License

Private project (`package.json` `"private": true`).
