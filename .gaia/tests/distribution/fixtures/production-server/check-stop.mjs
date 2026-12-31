// Sends SIGTERM to the production server while a request is in progress. The
// request has to finish and close its connection, a request that arrives just
// after the signal on an open connection has to be answered, a new connection
// has to be refused, and the server has to exit with 0 before Docker would kill
// it.
//
//   node check-stop.mjs <web app directory> <free port>
//
// The server is started as the image's CMD starts it, with no pnpm around it.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';

const [frontend, port] = process.argv.slice(2);
const DOCKER_LIMIT_IN_MILLISECONDS = 10_000;

const server = spawn('node', ['--enable-source-maps', './server.ts'], {
  cwd: frontend,
  // Listed in full, so no developer variable reaches the server.
  env: {
    API_URL: 'http://localhost/',
    DOTENV_CONFIG_PATH: '/dev/null',
    HOME: process.env.HOME,
    HOST: '127.0.0.1',
    PATH: process.env.PATH,
    PORT: port,
    SESSION_SECRET: '0123456789abcdef0123456789abcdef',
    SITE_URL: 'https://example.com',
  },
  stdio: 'inherit',
});
process.on('exit', () => server.kill('SIGKILL'));
const exited = once(server, 'exit');

const connect = async () => {
  const socket = net.connect(Number(port), '127.0.0.1');
  await once(socket, 'connect');

  return socket;
};

const waitForServer = async () => {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      return await connect();
    } catch {
      await sleep(250);
    }
  }
  throw new Error('the server did not start');
};

const socket = await waitForServer();
let response = '';
socket.on('data', (chunk) => {
  response += chunk;
});

// The action waits for the rest of the body, so the request stays in progress.
socket.write(
  [
    'POST /resources/theme-switch.data HTTP/1.1',
    'Host: example.com',
    'Origin: http://example.com',
    'Content-Type: application/x-www-form-urlencoded',
    'Content-Length: 10',
    '',
    'theme',
  ].join('\r\n')
);
// A connection that sends nothing, as a browser's preconnect does.
const silentSocket = await connect();
silentSocket.on('error', () => {});
// A connection whose request has not arrived when the stop signal does.
const lateSocket = await connect();
let lateResponse = '';
lateSocket.on('error', () => {});
lateSocket.on('data', (chunk) => {
  lateResponse += chunk;
});
await sleep(500);

const stoppedAt = Date.now();
server.kill('SIGTERM');
await sleep(500);

await assert.rejects(connect(), {code: 'ECONNREFUSED'});
lateSocket.write('GET / HTTP/1.1\r\nHost: example.com\r\n\r\n');
socket.write('=dark');

const [code, signal] = await Promise.race([
  exited,
  sleep(DOCKER_LIMIT_IN_MILLISECONDS - 1000).then(() => {
    throw new Error('the server did not exit in time');
  }),
]);
// Under the server's own stop limit, so an exit forced by its timer fails.
assert.ok(
  Date.now() - stoppedAt < 4000,
  'an idle connection held the server until its stop limit'
);
assert.match(response, /^HTTP\/1\.1 200 /, 'the request in progress was cut off');
assert.match(
  response,
  /\r\nConnection: close\r\n/i,
  'the server left the connection open for another request'
);
// From Node 26, `server.close` itself closes a connection that has sent nothing.
if (Number(process.versions.node.split('.', 1)[0]) < 26) {
  assert.match(
    lateResponse,
    /^HTTP\/1\.1 200 /,
    'a request sent as the server stopped got no answer'
  );
}
assert.deepEqual({code, signal}, {code: 0, signal: null});
console.log(`stopped ${Date.now() - stoppedAt} ms after SIGTERM`);
process.exit(0);
