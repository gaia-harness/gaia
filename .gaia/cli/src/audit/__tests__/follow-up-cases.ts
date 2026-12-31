/** The commits after a clean run that `follow-up.test.ts` reads. */
import {rmSync} from 'node:fs';
import path from 'node:path';
import {emptyAuditState} from '../state.js';
import {APP, COMMENTED, PAGE} from './exempt-world.js';
import type {Since} from './follow-up-world.js';
import {FEATURE, HOOK, writing} from './follow-up-world.js';

export const CODE = writing(FEATURE, 'export const feature = 2;\n');

export const COMMENT = writing(APP, COMMENTED);

export const HOOK_CHANGE = writing(HOOK, '#!/bin/bash\nexit 0\n');

const STANDING = {file: 'x.ts', severity: 'Minor', summary: 'left'} as const;

/** Each commit that takes the normal rerun, and part of the reason it gives. */
export const normalRerunCases: [string, Since, string][] = [
  ['its own protected path', {own: HOOK_CHANGE}, `${HOOK} is`],
  [
    'a conflict resolved by hand',
    {
      incoming: writing(FEATURE, 'export const feature = 3;\n'),
      resolve: writing(FEATURE, 'export const feature = 4;\n'),
    },
    'a conflict with its base branch',
  ],
  [
    "a conflict resolved to the branch's side",
    {
      incoming: writing(FEATURE, 'export const feature = 3;\n'),
      resolve: writing(FEATURE, 'export const feature = 1;\n'),
    },
    'a conflict with its base branch',
  ],
  [
    'a deletion resolved to the side git left',
    {
      incoming: writing(APP, PAGE.replace('Hi', 'Bye')),
      resolve: writing(APP, PAGE.replace('Hi', 'Bye')),
      work: (tree) => {
        rmSync(path.join(tree.root, APP));
      },
    },
    'a conflict with its base branch',
  ],
  [
    'a protected path both sides changed',
    {
      incoming: HOOK_CHANGE,
      resolve: HOOK_CHANGE,
      work: writing(HOOK, '#!/bin/bash\nexit 1\n'),
    },
    `${HOOK} is`,
  ],
  [
    'a last run that parked',
    {own: COMMENT, record: {verdict: 'parked'}},
    'did not end clean',
  ],
  [
    'a park after the clean run',
    {
      incoming: writing('docs/data.json', '{}\n'),
      later: ({merged}) => [{head: merged, verdict: 'parked'}],
      own: COMMENT,
    },
    'did not end clean',
  ],
  [
    'an interrupted run that left a finding',
    {
      incoming: writing('docs/data.json', '{}\n'),
      later: ({merged}) => [
        {findings: [STANDING], head: merged, verdict: 'interrupted'},
      ],
      own: COMMENT,
    },
    'leaves findings standing',
  ],
  [
    'a clean run a person accepted',
    {own: COMMENT, record: {accepted: [{id: 'review#1', reason: 'fine'}]}},
    'a person accepting',
  ],
  [
    'a clean run holding a finding an earlier head accepted',
    {
      context: {
        state: {
          ...emptyAuditState(),
          everyAccept: [
            {
              finding: {
                file: 'x.ts',
                id: 'review#1',
                isScopeExceeded: true,
                isSecurity: false,
                number: 1,
                severity: 'Major',
                summary: 'too wide',
              },
              reason: 'fine',
            },
          ],
        } as never,
      },
      own: COMMENT,
      record: {
        findings: [
          {
            file: 'x.ts',
            id: 'review#1',
            outcome: 'scope-exceeded',
            severity: 'Major',
            summary: 'too wide',
          },
        ],
      },
    },
    'a person accepting',
  ],
  [
    'a clean run whose record dropped an accepted finding',
    {
      context: {
        state: {
          ...emptyAuditState(),
          everyAccept: [
            {
              finding: {
                file: 'x.ts',
                id: 'review#1',
                isSecurity: false,
                number: 1,
                severity: 'Major',
                summary: 'by design',
              },
              reason: 'fine',
            },
          ],
        } as never,
      },
      own: COMMENT,
      record: {findings: []},
    },
    'a person accepting',
  ],
  [
    'a pull request that ever had a security finding',
    {own: COMMENT, seenSecurity: true},
    'security',
  ],
  [
    'a newer record that may hide a break',
    {
      incoming: writing('docs/data.json', '{}\n'),
      later: ({merged}) => [
        {
          head: merged,
          replaced_break_unread: true,
          tier: 'settled',
          verdict: 'parked',
        },
      ],
      own: COMMENT,
    },
    'may hide a break',
  ],
  ['the head the clean run left', {}, 'did not end clean'],
  [
    'another base branch',
    {own: COMMENT, record: {base: 'd'.repeat(40)}},
    'another base',
  ],
  [
    'new code, for a specialist audit',
    {own: CODE, record: {route: 'specialist'}, route: 'specialist'},
    'reads the new changes itself',
  ],
  [
    'a specialist audit after a default one',
    {own: COMMENT, route: 'specialist'},
    'was not a specialist audit',
  ],
  [
    'a wording check',
    {context: {isWordingAsked: true}, own: COMMENT},
    'a wording check',
  ],
  [
    'an unread story',
    {
      context: {
        state: {
          ...emptyAuditState(),
          unreadTests: [{file: 'a.stories.tsx', reason: 'x'}],
        } as never,
      },
      own: COMMENT,
    },
    'a story file cannot be read',
  ],
];
