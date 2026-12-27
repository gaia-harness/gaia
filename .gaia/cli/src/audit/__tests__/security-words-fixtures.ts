/**
 * Two findings that state one problem in different files, one flagged security
 * and one not, and a run to hold them.
 */
import type {Finding, FlowContext} from '../state.js';
import {RECORD} from './accept-heads-world.js';
import {finding} from './comment-fixtures.js';
import {fakeEffects, ok} from './fake-effects.js';
import {flowContext} from './fix-world.js';
import {HEAD} from './publish-world.js';

export const WORDS = 'The reader trusts an unsigned name.';

export const plain = (overrides: Partial<Finding> = {}): Finding =>
  finding({
    failureScenario: 'A renamed entry is read as another.',
    file: 'src/plain.ts',
    id: 'review#1',
    isFlaggedSecurity: false,
    outcome: 'recorded',
    severity: 'Minor',
    summary: WORDS,
    trackedFile: overrides.file ?? 'src/plain.ts',
    ...overrides,
  });

export const flagged = (overrides: Partial<Finding> = {}): Finding =>
  plain({
    file: 'src/flagged.ts',
    id: 'review#2',
    isFlaggedSecurity: true,
    isSecurity: true,
    trackedFile: overrides.file ?? 'src/flagged.ts',
    ...overrides,
  });

export const SECURITY_RECORD = RECORD.replace(`record-${HEAD}`, 'security-12');

export const context = (): FlowContext =>
  flowContext(fakeEffects({onRun: () => ok(`${HEAD}\n`)}), async () => {
    throw new Error('no model call');
  });
