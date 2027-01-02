import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {EXIT_CODES} from '../../exit.js';
import {PROJECT_MODES} from '../../schemas/project-config.js';
import {run as runWriteMergeApproval} from '../write-merge-approval.js';
import {run as runWriteProjectMode} from '../write-project-mode.js';
import {setupSandbox} from './sandbox.js';
import type {Sandbox} from './sandbox.js';
import {readProjectJson} from './setup-decisions-fixture.js';

let sandbox: Sandbox;

beforeEach(() => {
  sandbox = setupSandbox('gaia-setup-write-merge-approval-');
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
});

afterEach(() => {
  sandbox.cleanup();
  vi.restoreAllMocks();
});

test('writes project_mode and merge_approval, each keeping the other', () => {
  for (const mode of PROJECT_MODES) {
    for (const approval of [true, false]) {
      expect(runWriteProjectMode([mode], {cwd: sandbox.root})).toBe(
        EXIT_CODES.OK
      );
      expect(
        runWriteMergeApproval([String(approval)], {cwd: sandbox.root})
      ).toBe(EXIT_CODES.OK);
      expect(readProjectJson(sandbox.root)).toMatchObject({
        merge_approval: approval,
        project_mode: mode,
      });
    }
  }
});
