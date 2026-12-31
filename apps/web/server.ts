import type {ServerBuild} from 'react-router';
import compression from 'compression';
import type {RequestHandler} from 'express';
import express from 'express';
import morgan from 'morgan';
import type {ServerResponse} from 'node:http';
import type {Socket} from 'node:net';
import path from 'node:path';
import packageJson from './package.json' with {type: 'json'};

// The production server that `pnpm start` and the Docker image run.

process.env.NODE_ENV ??= 'production';
// `pnpm start` sets this; the image starts Node directly, so a stop signal
// reaches this process.
process.env.npm_package_version ??= packageJson.version;

// Docker kills a container 10 seconds after it asks it to stop.
const STOP_LIMIT_IN_MILLISECONDS = 5000;
const SILENT_CONNECTION_LIMIT_IN_MILLISECONDS = 1000;

// Read before the build is imported: the build loads `.env`, and the port comes
// from the real environment only.
const port = Number(process.env.PORT ?? 3000);

// Imported after NODE_ENV is set, because React picks its development or
// production code when it loads.
const {createRequestHandler} = await import('@react-router/express');

const build = (await import(
  new URL('build/server/index.js', import.meta.url).href
)) as ServerBuild;

const clientDirectory = path.resolve(
  import.meta.dirname,
  build.assetsBuildDirectory
);

/**
 * Behind a proxy that ends TLS the request arrives as plain HTTP, so its URL
 * would say `http:` and React Router would refuse the app's own posts, whose
 * `Origin` says `https:`. The proxy has to send `X-Forwarded-Proto` and pass the
 * original `Host` header.
 *
 * Express's `trust proxy` stays off: it would also let a client choose the host
 * and the client address. The protocol alone is safe to read from anyone,
 * because a client that sends it changes only its own request.
 */
const useForwardedProtocol: RequestHandler = (request, _response, next) => {
  const protocol = request.get('X-Forwarded-Proto')?.split(',', 1)[0];

  if (protocol?.trim().toLowerCase() === 'https') {
    // Express defines `protocol` as a getter, which an assignment cannot replace.
    Object.defineProperty(request, 'protocol', {value: 'https'});
  }

  next();
};

const responsesInProgress = new Set<ServerResponse>();
let isStopping = false;

// Without this a client keeps its connection, and can send a request on it that
// the stop limit then cuts off.
const closeAfterResponse = (response: ServerResponse) => {
  if (!response.headersSent) response.setHeader('Connection', 'close');
};

const trackResponse: RequestHandler = (_request, response, next) => {
  if (isStopping) closeAfterResponse(response);
  responsesInProgress.add(response);
  response.once('close', () => responsesInProgress.delete(response));
  next();
};

const app = express();

app.disable('x-powered-by');
app.use(trackResponse);
app.use(compression());

// The build puts a hash in the name of every file in `assets`.
app.use(
  '/assets',
  express.static(path.join(clientDirectory, 'assets'), {
    immutable: true,
    maxAge: '1y',
  })
);
app.use(express.static(clientDirectory));
// The line above skips folders whose name starts with a dot.
app.use(
  '/.well-known',
  express.static(path.join(clientDirectory, '.well-known'))
);

app.use(morgan('tiny'));
app.use(useForwardedProtocol);
app.all('/{*splat}', createRequestHandler({build, mode: process.env.NODE_ENV}));

const handleListen = (error?: Error) => {
  if (error) throw error;

  // eslint-disable-next-line no-console -- the server's start message
  console.info(`Listening on http://localhost:${port}`);
};

const server =
  process.env.HOST ?
    app.listen(port, process.env.HOST, handleListen)
  : app.listen(port, handleListen);

const connections = new Set<Socket>();

server.on('connection', (socket) => {
  connections.add(socket);
  socket.once('close', () => connections.delete(socket));
});

const closeConnections = () => {
  isStopping = true;

  // On Node 24, `server.close` waits for a connection that has sent nothing,
  // such as a browser's preconnect. A request sent just before the stop can
  // still be unread, so the connection gets time to deliver it.
  setTimeout(() => {
    for (const socket of connections) {
      if (socket.bytesRead === 0) socket.destroy();
    }
  }, SILENT_CONNECTION_LIMIT_IN_MILLISECONDS);

  for (const response of responsesInProgress) {
    closeAfterResponse(response);
  }
};

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    closeConnections();
    // Requests in progress finish; the timer ends any that take too long.
    server.close(() => process.exit());
    setTimeout(() => process.exit(), STOP_LIMIT_IN_MILLISECONDS);
  });
}
