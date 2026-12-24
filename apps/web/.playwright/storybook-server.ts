import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  STORYBOOK_READY_PATH,
  STORYBOOK_SERVER_MARKER,
} from '../dev-ports-reuse';
import {isProcessAlive} from './worker-server';

// Serves the built Storybook (`pnpm build-storybook`) for the Storybook specs.
// A missing build still starts the server, so the other specs run; every
// Storybook spec fails, naming the build command. `/__ready` answers 200
// regardless, so Playwright's readiness probe never depends on the build. Its
// body tells `storybook-run.ts` this server apart from `pnpm storybook`. Given
// the Playwright runner's PID, it exits once that process is gone, since a
// killed run cannot stop it and the leftover server would refuse the next one.

const MIME_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const root = path.resolve(
  fileURLToPath(new URL('..', import.meta.url)),
  'storybook-static'
);
const port = Number(process.argv[2]);
const runnerArgument = process.argv.at(3);
const RUNNER_CHECK_INTERVAL_MILLISECONDS = 500;

if (!Number.isInteger(port) || port < 1) {
  throw new Error('Usage: tsx storybook-server.ts <port> [runner-pid]');
}

const server = http.createServer((request, response) => {
  const {pathname} = new URL(request.url ?? '/', 'http://localhost');

  if (pathname === STORYBOOK_READY_PATH) {
    response.writeHead(200).end(STORYBOOK_SERVER_MARKER);

    return;
  }

  let decodedPathname: string;

  try {
    decodedPathname = decodeURIComponent(
      pathname === '/' ? '/index.html' : pathname
    );
  } catch {
    response.writeHead(400).end('bad request');

    return;
  }

  const requestedPath = path.resolve(root, `.${decodedPathname}`);

  if (!requestedPath.startsWith(`${root}${path.sep}`)) {
    response.writeHead(403).end('forbidden');

    return;
  }

  fs.readFile(requestedPath, (error, body) => {
    if (error) {
      response.writeHead(404).end('not found');

      return;
    }
    response
      .writeHead(200, {
        'Content-Type':
          MIME_TYPES[path.extname(requestedPath)] ?? 'application/octet-stream',
      })
      .end(body);
  });
});

server.on('error', (error: NodeJS.ErrnoException) => {
  throw new Error(
    error.code === 'EADDRINUSE' ?
      `Port ${port} is already in use (for example by \`pnpm storybook\`, which shares the Storybook port). Stop that process, then run \`pnpm pw\` again.`
    : `Storybook static server failed: ${error.message}`
  );
});

server.listen(port, '127.0.0.1');

if (runnerArgument !== undefined) {
  const watch = setInterval(() => {
    if (isProcessAlive(Number(runnerArgument))) return;

    clearInterval(watch);
    server.close();
    server.closeAllConnections();
  }, RUNNER_CHECK_INTERVAL_MILLISECONDS);
}
