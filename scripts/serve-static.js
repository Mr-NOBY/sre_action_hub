// Minimal static file server for the M2 client (browsers refuse to load ES
// modules from file:// URLs). Replaced by the Express server in M3.
//
//   npm run serve:static          → http://localhost:5173
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const port = Number(process.env.PORT) || 5173;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  // Resolve inside public/ only: "/../package.json" must not escape.
  const file = path.join(
    root,
    path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, ''),
  );
  const target = pathname.endsWith('/') ? path.join(file, 'index.html') : file;

  if (!target.startsWith(root + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    if (!(await stat(target)).isFile()) throw new Error('not a file');
    const body = await readFile(target);
    res.writeHead(200, {
      'content-type': TYPES[path.extname(target)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
  console.log(`${req.method} ${pathname} ${res.statusCode}`);
});

server.listen(port, () => console.log(`Serving public/ at http://localhost:${port}`));
