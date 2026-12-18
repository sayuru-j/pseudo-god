import { defineConfig } from 'vite';

// These headers also make the host ready for threaded Godot builds.
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({ base: process.env.VITE_BASE || '/', server: { headers }, preview: { headers } });
