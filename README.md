# Pseudo God — Web

A React and Vite host for the Godot web build of Pseudo God.

## Run locally

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. Node.js 20.19+ or 22.12+ is required.

## Build

```sh
npm run build
```

Deploy `dist/` to a static host. For a subdirectory deployment, set `VITE_BASE` to its path (for example `/pseudo-god/`) before building. Vite's development and preview servers configure cross-origin isolation headers for threaded builds. The included Godot export is single-threaded.

The Godot web export is included in `public/game/`. Its source project lives at https://github.com/sayuru-j/pseudo-god-godot; re-export the Web preset there and replace `public/game/` to update the game. Recorder features are available in the desktop version only. See [LICENSES.md](LICENSES.md) for bundled third-party notices.
