import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  // The frontend lives in this folder while package.json and node_modules sit at the repo root,
  // so `npm run build` / `npm run dev` from the root point Vite here. Output: frontend/dist.
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [vue()],
  // Relative asset paths — the production build is loaded via win.loadFile() (a file:// URL,
  // see electron/main.js), where absolute paths ('/assets/...') would resolve against the
  // filesystem root and 404.
  base: './',
  server: {
    port: 5173,
    strictPort: true,
  },
});
