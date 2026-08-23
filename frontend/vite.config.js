import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  // Relative asset paths — the production build is loaded via win.loadFile() (a file:// URL,
  // see electron/main.js), where Vite's default absolute paths ('/assets/...') resolve against
  // the filesystem root and 404. Dev mode (win.loadURL against the Vite dev server) isn't
  // affected either way, so this only matters for `npm run build` + `npm start`.
  base: './',
  server: {
    port: 5173,
  },
});
