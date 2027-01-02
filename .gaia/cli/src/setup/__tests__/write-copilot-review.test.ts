import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {EXIT_CODES} from '../../exit.js';
import {run} from '../write-copilot-review.js';
import {setupSandbox} from './sandbox.js';
import type {Sandbox} from './sandbox.js';
import {readProjectJson} from './setup-decisions-fixture.js';

let sandbox: Sandbox;

beforeEach(() => {
  sandbox = setupSandbox('gaia-setup-write-copilot-review-');
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
});

afterEach(() => {
  sandbox.cleanup();
  vi.restoreAllMocks();
});

test('turns copilot_review on and off again', () => {
  for (const value of [true, false]) {
    expect(run([String(value)], {cwd: sandbox.root})).toBe(EXIT_CODES.OK);
    expect(readProjectJson(sandbox.root).copilot_review).toBe(value);
  }
});
