import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { languages } from './scripts/languages/plugin.mjs';

// Tauri names the system it builds for: `windows`, `darwin` or `linux`.
const system = process.env.TAURI_ENV_PLATFORM;
const debug = process.env.TAURI_ENV_DEBUG === 'true';
// The web view of Windows is Edge. The others are WebKit, on macOS as old as the
// system itself.
const target = system === 'windows' ? 'chrome105' : 'safari15';

// https://vite.dev/config/
export default defineConfig({
  plugins: [languages(), react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/target/**', '**/src-tauri/**'],
    },
  },
  // Never `TAURI_` alone: the key that signs updates starts with it too.
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    target: system === undefined ? 'esnext' : target,
    minify: debug ? false : 'esbuild',
    sourcemap: debug,
  },
});
