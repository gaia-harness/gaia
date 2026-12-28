import {describe, expect, test} from 'vitest';
import {
  citesFileLine,
  findVerdict,
  verdictDetail,
} from '../challenge-verdict.js';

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

const read = (reply: string) =>
  findVerdict(reply, ['DOWNGRADE', 'STANDS'])?.line;

describe('findVerdict', () => {
  const keywords = ['BRIEF-REQUIRES', 'BRIEF-SILENT'] as const;

  test.each([
    'The code refuses it, so I have to pick the verdict line.BRIEF-SILENT: no rule on length',
    'Nothing asks for it. **BRIEF-SILENT**: no rule on length',
    'Nothing asks for it (Q5). `BRIEF-SILENT: no rule on length`',
    'My verdict is BRIEF-SILENT: no rule on length',
    '- **BRIEF-SILENT:** no rule on length',
    '`BRIEF-REQUIRES: <quote the requirement>`\n`BRIEF-SILENT: no rule on length`',
    '- `BRIEF-REQUIRES`: <quote the requirement>\nBRIEF-SILENT: no rule on length',
    '- `BRIEF-REQUIRES: <quote the requirement>`: it asks\nBRIEF-SILENT: no rule on length',
    'BRIEF-REQUIRES. My first thought, but nothing asks.\nBRIEF-SILENT: no rule on length',
    'It could be\nBRIEF-REQUIRES\nBRIEF-SILENT: no rule on length',
    'BRIEF-SILENT: no rule on length\nSo it stays BRIEF-SILENT: nothing asks',
  ])('reads the verdict in %j', (reply) => {
    const verdict = findVerdict(reply, keywords);

    expect(verdict?.keyword).toBe('BRIEF-SILENT');
    expect(verdictDetail(verdict?.line ?? '')).toBe('no rule on length');
  });

  test.each([
    'BRIEF-REQUIRES would be wrong here',
    'BRIEF-REQUIRES',
    'BRIEF-REQUIRES. Q5 asks for it',
    'BRIEF-REQUIRES - "Q5: reject empty names"',
    'BRIEF-REQUIRES: <quote the requirement>',
    'NOT-BRIEF-REQUIRES: x',
    '- BRIEF-REQUIRES: no, Q5 only covers names\n- BRIEF-SILENT: no rule on length',
    'Unsure. BRIEF-REQUIRES: a quote. BRIEF-SILENT: no rule',
  ])('takes no verdict from %j', (reply) => {
    expect(findVerdict(reply, keywords)).toBeUndefined();
  });

  test('reads a downgrade only with its tier', () => {
    expect(read('Checked it.DOWNGRADE Minor: rare')).toBe(
      'DOWNGRADE Minor: rare'
    );
    expect(read('**DOWNGRADE** `major`: rare')).toBe(
      'DOWNGRADE** `major`: rare'
    );
    expect(read('DOWNGRADE: rare')).toBeUndefined();
    expect(read('STANDS Minor: rare')).toBeUndefined();
  });
});

describe('verdictDetail', () => {
  test.each([
    ['REFUTED: guard at src/a.ts:9', 'guard at src/a.ts:9'],
    ['**REFUTED**: guarded', 'guarded'],
    ['**REFUTED:** guarded', 'guarded'],
    ['`REFUTED:` guarded', 'guarded'],
    ['`REFUTED`: see `src/a.ts`', 'see `src/a.ts`'],
    ['REFUTED: `.gaia/x.sh:3` is wrong', '`.gaia/x.sh:3` is wrong'],
    ['REFUTED: **Guarded** at a.ts:9', '**Guarded** at a.ts:9'],
    ['`REFUTED:` see `src/a.ts`', 'see `src/a.ts`'],
    ['`REFUTED: see src/a.ts`', 'see src/a.ts'],
    ['REFUTED:', ''],
  ])('%j says %j', (reply, detail) => {
    const verdict = findVerdict(reply, ['REFUTED']);

    expect(verdictDetail(verdict?.line ?? 'none')).toBe(detail);
  });
});
