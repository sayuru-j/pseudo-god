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
