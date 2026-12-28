import {describe, expect, test} from 'vitest';
import {citesFileLine, findVerdict} from '../challenge-verdict.js';

describe('citesFileLine', () => {
  test.each([
    'guard at src/a.ts:12',
    'the guard at .gaia/cli/src/audit/__tests__/challenge.test.ts:12 covers it',
    'eslint.config.js:5',
    'vite.config.ts:3',
    'node_modules/@scope/pkg/index.js:3',
    'guard at Makefile:12',
    'see Dockerfile.dev:4',
    'see .gitignore:3',
    'hook.sh:9',
    'guard in .husky/pre-commit:3',
    'see bin/gaia:12',
    'set in tsup.config.cts:4',
    'see App.vue:7',
    'see .eslintrc.json:2',
    'the guard at /Users/me/repo/src/a.ts:12',
    'see ~/.claude/hooks/x.sh:5',
    'see:src/a.ts:12',
    'guard at init.lua:12',
    'see README:3',
    'see .env.example:4',
    'see settings.gradle:7',
    'see CODEOWNERS:2',
    'see app.properties:9',
  ])('counts %s as a citation', (text) => {
    expect(citesFileLine(text)).toBe(true);
  });

  test.each([
    'only calls 127.0.0.1:8080',
    'api.github.com:443',
    'fixed in v1.2:3',
    'ratio 3:1',
    'the hook only calls grafana.app:3000',
    'example.ai:443',
    'redis.svc:6379',
    'myhost.co:80',
    'https://example.com:443',
    'no citation here',
    'the hook only talks to *.internal:443',
    'reaches <svc>.svc.cluster.local:6379',
    'an ellipsis ...:3',
    'api/v1.2:3',
    'http://localhost:8080',
    'at 10:30:45',
  ])('does not count %s as a citation', (text) => {
    expect(citesFileLine(text)).toBe(false);
  });
});

describe('findVerdict', () => {
  const keywords = ['BRIEF-REQUIRES', 'BRIEF-SILENT'] as const;

  test.each([
    'The code refuses it, so I have to pick the verdict line.BRIEF-SILENT: no rule on length',
    'Nothing asks for it. **BRIEF-SILENT**: no rule on length',
    'Nothing asks for it (Q5). `BRIEF-SILENT: no rule on length`',
    'Is it required? BRIEF-SILENT: no rule on length',
    'Not e.g. BRIEF-REQUIRES: x. BRIEF-SILENT: no rule on length',
    'One of these. BRIEF-REQUIRES: a guess\nBRIEF-SILENT: no rule on length',
    'BRIEF-REQUIRES would need a rule, and none exists.\nBRIEF-SILENT: no rule on length',
    'BRIEF-REQUIRES, though close, does not fit.\nBRIEF-SILENT: no rule on length',
  ])('reads the verdict in %j', (reply) => {
    expect(findVerdict(reply, keywords)).toMatchObject({
      keyword: 'BRIEF-SILENT',
      line: expect.stringMatching(/^BRIEF-SILENT\W+no rule on length$/),
    });
  });

  test.each([
    ['REFUTED', 'REFUTED. The guard at a.ts:9 handles it'],
    ['REFUTED', 'REFUTED'],
    ['DOWNGRADE', 'DOWNGRADE to Minor: only a log line'],
    ['DOWNGRADE', 'DOWNGRADE (Minor): only a log line'],
  ] as const)('reads %s in %j', (keyword, reply) => {
    expect(
      findVerdict(reply, ['REFUTED', 'DOWNGRADE', 'REQUIREMENT-CONFLICT'])
    ).toMatchObject({keyword});
  });

  test('reads a downgrade and its tier straight after a sentence', () => {
    expect(
      findVerdict('Checked it.DOWNGRADE Minor: rare', ['DOWNGRADE', 'STANDS'])
    ).toEqual({keyword: 'DOWNGRADE', line: 'DOWNGRADE Minor: rare'});
  });

  test.each([
    'I weighed BRIEF-REQUIRES: it does not fit',
    'BRIEF-REQUIRES would be wrong here',
    '**BRIEF-REQUIRES** would be wrong here',
    'It is close. BRIEF-REQUIRES would need a rule',
    'Pick one, e.g. BRIEF-REQUIRES: a quote',
    'Pick one. BRIEF-REQUIRES: <quote the requirement>',
    'Unsure. BRIEF-REQUIRES: a quote. BRIEF-SILENT: no rule',
    'BRIEF-REQUIRES, though close, does not fit',
    'BRIEF-REQUIRES; no, that is wrong',
    'BRIEF-REQUIRES (the first option) does not fit',
    'BRIEF-REQUIRES — tempting — does not fit',
    'BRIEF-REQUIRES - tempting - does not fit',
    'BRIEF-REQUIRES `Q5` does not fit',
    'REQUIREMENT-CONFLICT between Q3 and Q5 does not arise',
  ])('takes no verdict from %j', (reply) => {
    expect(
      findVerdict(reply, [...keywords, 'REQUIREMENT-CONFLICT'])
    ).toBeUndefined();
  });
});
