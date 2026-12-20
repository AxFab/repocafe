// `npm run dev`: starts the Vite dev server, then Electron pointed at it (hot reload for the
// renderer). Extra arguments go to Electron (`npm run dev -- --inspect`). Quitting Electron stops
// Vite; Ctrl+C stops both.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import electronPath from 'electron';

const configFile = fileURLToPath(new URL('../frontend/vite.config.js', import.meta.url));
const server = await createServer({ configFile });
await server.listen();
server.printUrls();

const url = server.resolvedUrls.local[0];
const app = spawn(electronPath, ['.', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_DEV_SERVER_URL: url },
});

let closing = false;
async function shutdown(code) {
  if (closing) return;
  closing = true;
  await server.close();
  process.exit(code ?? 0);
}
app.on('exit', (code) => shutdown(code));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    app.kill(signal);
    shutdown(0);
  });
}
