import {afterAll, beforeAll, expect, test} from 'vitest';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {runTypeScript} from './run-typescript-fixture.js';

// Longer than any platform's socket path limit (104 on macOS, 108 on Linux)
// once a socket name is joined to it.
const SOCKET_PATH_LIMIT = 108;

let scratch = '';

beforeAll(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'run-typescript-test-'));
});

afterAll(() => {
  rmSync(scratch, {force: true, recursive: true});
});

test('a script runs under a TMPDIR too deep for a socket path, as the audit fix gate gives it on macOS', () => {
  const deep = path.join(scratch, 'd'.repeat(SOCKET_PATH_LIMIT));
  const script = path.join(scratch, 'probe.ts');

  mkdirSync(deep);
  writeFileSync(script, 'const value: number = 1;\nconsole.log(value);\n');

  expect(
    runTypeScript(script, [], {env: {...process.env, TMPDIR: deep}}).trim()
  ).toBe('1');
});
