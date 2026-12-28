/** What a row says of a finding that breaks a stated requirement and was left standing. */
import {expect, test} from 'vitest';
import {deferralTag, deferredSection} from '../comment-deferred.js';
import {driverDeferral} from '../minor-rubric.js';
import {brokenRequirementTag, REASON_TAGS} from '../reason-tags.js';
import {recheckFindings} from '../review-scope.js';
import {callResult} from './challenge-fixtures.js';
import {treeWorld} from './fix-drop-world.js';
import {flowContext} from './fix-world.js';
import {breaking} from './requirement-breaks-fixtures.js';

test.each([
  [1, 'cannot_fix: no', 'requirementDeclined'],
  [2, 'cannot_fix: gate: unit fails', 'requirementFailed'],
] as const)(
  'a requirement break deferred under criterion %s after %j is tagged %s, in a later run too',
  (criterion, note, tag) => {
    const {effects} = treeWorld();
    const context = flowContext(effects, async () => callResult({}));
    const deferred = breaking({
      deferral: {by: 'judge', criterion, reason: 'r'},
      notes: [note],
      outcome: 'deferred',
    });

    context.state.findings.push(deferred);

    expect(deferralTag(deferred)).toBe(REASON_TAGS[tag]);
    expect(
      deferredSection([], recheckFindings(context.state.findings)).join('\n')
    ).toContain(REASON_TAGS[tag]);
  }
);

test.each([
  ['protected', 'requirementOutOfReach'],
  ['scope-exceeded', 'requirementTooLarge'],
] as const)(
  'a requirement break the loop deferred while %s keeps that reason in a later run',
  (outcome, tag) => {
    const finding = breaking({outcome});
    const {effects} = treeWorld();
    const context = flowContext(effects, async () => callResult({}));
    const deferral = driverDeferral(finding, 'round');

    context.state.findings.push({
      ...finding,
      deferral,
      outcome: 'deferred',
    });

    const carried = recheckFindings(context.state.findings);

    expect(deferredSection([], carried).join('\n')).toContain(REASON_TAGS[tag]);
  }
);

test.each([
  ['its fix was too large', {outcome: 'scope-exceeded'}, 'requirementTooLarge'],
  [
    'the audit may not edit its file',
    {outcome: 'protected'},
    'requirementOutOfReach',
  ],
  ['the fixer declined it', {notes: ['cannot_fix: no']}, 'requirementDeclined'],
  [
    'a check failed on its fix',
    {notes: ['cannot_fix: gate: unit']},
    'requirementFailed',
  ],
  [
    'its round was abandoned',
    {notes: ['fix 1 was abandoned']},
    'requirementFailed',
  ],
  [
    'its claimed repair was not committed',
    {
      notes: [
        'fix 1: the fixer claimed a repair the committed tree does not show',
      ],
    },
    'requirementFailed',
  ],
  [
    'the fixer of an earlier run declined it',
    {notes: ['cannot_fix: no', 'carried from an earlier run']},
    'requirementDeclined',
  ],
  ['no fix ever took it', {outcome: 'open'}, 'requirementNotTried'],
  ['nothing fixed it', {}, 'requirementLate'],
] as const)(
  'a leftover says it breaks a requirement and that %s',
  (_name, overrides, tag) => {
    expect(
      brokenRequirementTag(
        breaking({
          outcome: 'recorded',
          ...overrides,
          notes: [...('notes' in overrides ? overrides.notes : [])],
        })
      )
    ).toBe(REASON_TAGS[tag]);
  }
);
