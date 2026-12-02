import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, '../data');

const MIME: Record<string, string> = {
  '.json': 'application/json',
  '.geojson': 'application/geo+json',
  '.csv': 'text/csv',
  '.txt': 'text/plain',
};

/** Dev/preview middleware: serves repo-root `data/` at `/data/*` (404 if missing). */
function serveRepoData(): Plugin {
  const handler = (
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
    next: () => void,
  ) => {
    const url = (req.url ?? '').split('?')[0];
    const m = /^\/data\/(.*)$/.exec(url);
    if (!m) return next();
    let rel: string;
    try {
      rel = decodeURIComponent(m[1]);
    } catch {
      res.statusCode = 400;
      return res.end();
    }
    const file = path.resolve(dataDir, rel);
    if (!file.startsWith(dataDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.statusCode = 404;
      return res.end('Not found');
    }
    res.setHeader('Content-Type', MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  };
  return {
    name: 'serve-repo-data',
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [serveRepoData()],
  // clipper-lib is CommonJS and only imported by the module worker (diffWorker.ts);
  // pre-bundle it so the dev server can serve it as ESM (prod build bundles it anyway).
  optimizeDeps: { include: ['clipper-lib'] },
  worker: { format: 'es' },
});
