import {describe, expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import type {AuditSummary} from '../comment.js';
import {FALLBACK_PARK_DETAIL} from '../park.js';
import {
  EARLIER_QUESTION_HEADLINE,
  PARK_COMMENT_MARKER,
} from '../publish-comments.js';
import {publishVerdict} from '../publish.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {argvOf, fail, fakeEffects, ok} from './fake-effects.js';
import {contextFor, HEAD, isGh, parkDetail, summary} from './publish-world.js';

const RECORD = `/main/.gaia/local/protected/audit/record-${HEAD}.json`;

const isStatus = (call: RunCall): boolean =>
  call.args.includes('context=GAIA-Audit');

// A scan of the park detail alone: the summary comment's scan reads the
// marker-led comment body.
const isDetailScan = (call: RunCall): boolean => {
  const argv = argvOf(call);

  return (
    argv[1]?.endsWith('machine-local-ref-lib.sh') === true &&
    !(call.options?.input ?? '').startsWith('<!--')
  );
};

const github =
  (
    extra: (call: RunCall) => ReturnType<typeof ok> | undefined = () =>
      undefined
  ) =>
  (call: RunCall) => {
    const answer = extra(call);

    if (answer !== undefined) return answer;

    if (isGh(call, 'repo', 'view')) return ok('o/r\n');

    if (isGh(call, 'pr', 'view') && call.args.includes('headRefOid')) {
      return ok(`${HEAD}\n`);
    }

    return undefined;
  };

const recordVerdict = (effects: FakeEffects): string | undefined =>
  (JSON.parse(effects.files.get(RECORD) ?? '{}') as {verdict?: string}).verdict;

describe('a clean record is written only once publish has landed', () => {
  test.each<[string, (call: RunCall) => boolean, string]>([
    [
      'the summary comment',
      (call) => call.args.some((a) => a.startsWith('body=@')),
      'posting the summary comment failed',
    ],
    ['the GAIA-Audit status', isStatus, 'posting GAIA-Audit failed'],
    ['gh pr ready', (call) => isGh(call, 'pr', 'ready'), 'gh pr ready failed'],
  ])(
    'a failure posting %s leaves a parked record',
    (_step, failing, message) => {
      const effects = fakeEffects({
        onRun: github((call) => (failing(call) ? fail('', 1) : undefined)),
      });

      expect(() => publishVerdict(contextFor(effects), summary())).toThrow(
        message
      );
      expect(recordVerdict(effects)).toBe('parked');
    }
  );

  test('an earlier clean record for the head is replaced while publish runs', () => {
    const effects = fakeEffects({
      onRun: github((call) => (isStatus(call) ? fail('', 1) : undefined)),
    });

    effects.files.set(RECORD, JSON.stringify({verdict: 'clean'}));

    expect(() => publishVerdict(contextFor(effects), summary())).toThrow(
      'posting GAIA-Audit failed'
    );
    expect(recordVerdict(effects)).toBe('parked');
  });

  test('a publish that lands writes the clean record', () => {
    const effects = fakeEffects({onRun: github()});

    publishVerdict(contextFor(effects), summary());

    expect(recordVerdict(effects)).toBe('clean');
  });
});

const isSummaryWrite = (call: RunCall): boolean =>
  call.args.some((argument) => argument.startsWith('body=@'));

const parkedUnattended = () =>
  summary({isUnattended: true, reason: 'it stopped', verdict: 'parked'});

describe('the summary comment of an unattended park', () => {
  test('an account gh cannot name never gets a second summary comment', () => {
    const effects = fakeEffects({
      onRun: github((call) =>
        isGh(call, 'api', 'user') ? fail('HTTP 403') : undefined
      ),
    });

    publishVerdict(contextFor(effects), parkedUnattended());

    expect(effects.runs.filter(isSummaryWrite)).toHaveLength(1);
  });

  test('an account gh can name gets one summary comment too, and the park stands', () => {
    const effects = fakeEffects({
      onRun: github((call) =>
        isGh(call, 'api', 'user') ? ok('someone\n') : undefined
      ),
    });

    publishVerdict(contextFor(effects), parkedUnattended());

    expect(effects.runs.filter(isSummaryWrite)).toHaveLength(1);
    expect(recordVerdict(effects)).toBe('parked');
  });
});

const RECORDS = '/main/.gaia/local/protected/audit';

const raised = (
  id: string,
  outcome: 'fixed' | 'open' | 'recorded' | 'refuted'
): AuditSummary['findings'][number] => ({
  category: 'defect',
  failureScenario: 'f',
  file: `src/${id}.ts`,
  id,
  isFlaggedSecurity: true,
  isSecurity: true,
  notes: [],
  outcome,
  severity: 'Major',
  source: 'review',
  summary: id,
});

describe('what an earlier park left behind', () => {
  test('a clean publish that fails keeps the stopping file, so the accepts still clear the rerun', () => {
    const effects = fakeEffects({
      onRun: github((call) =>
        isGh(call, 'pr', 'ready') ? fail('', 1) : undefined
      ),
    });

    effects.files.set(`${RECORDS}/stopping-12.json`, 'the park');

    expect(() => publishVerdict(contextFor(effects), summary())).toThrow(
      'gh pr ready failed'
    );
    expect(effects.files.get(`${RECORDS}/stopping-12.json`)).toBe('the park');
  });

  test('a run cleared by accepts keeps the security record', () => {
    const effects = fakeEffects({onRun: github()});

    effects.files.set(`${RECORDS}/security-12.json`, 'the detail');
    publishVerdict(
      contextFor(effects),
      summary({
        accepted: [
          {
            finding: {
              file: 'src/a.ts',
              id: 'review#1',
              isSecurity: true,
              number: 1,
              severity: 'Major',
              summary: 'a hole',
            },
            reason: 'by design',
          },
        ],
        // A new security finding the challenger refuted must not replace the
        // record of the accepted ones.
        findings: [
          {
            category: 'defect',
            failureScenario: 'f',
            file: 'src/b.ts',
            id: 'review#2',
            isFlaggedSecurity: true,
            isSecurity: true,
            notes: [],
            outcome: 'refuted',
            severity: 'Major',
            source: 'review',
            summary: 'a refuted one',
          },
        ],
      })
    );

    expect(effects.files.get(`${RECORDS}/security-12.json`)).toBe('the detail');
  });

  test.each<[string, AuditSummary['findings'], string[]]>([
    [
      'adds its own unfixed ones after them',
      [
        raised('standing', 'open'),
        raised('refuted', 'refuted'),
        raised('repaired', 'fixed'),
      ],
      ['standing', 'refuted'],
    ],
    ['keeps them when it has none of its own', [], []],
    [
      'keeps them when its own are all fixed',
      [raised('repaired', 'fixed')],
      [],
    ],
  ])(
    "a run cleared by accepts keeps the park's security findings: %s",
    (_title, findings, added) => {
      const effects = fakeEffects({onRun: github()});
      const recorded = (): {id: string}[] =>
        (
          JSON.parse(
            effects.files.get(`${RECORDS}/security-12.json`) ?? '{}'
          ) as {findings: {id: string}[]}
        ).findings;

      publishVerdict(
        contextFor(effects),
        summary({
          findings: [raised('accepted', 'open'), raised('unlisted', 'open')],
          reason: 'it stopped',
          verdict: 'parked',
        })
      );
      const parked = recorded();

      expect(parked.map((entry) => entry.id)).toEqual(['accepted', 'unlisted']);

      publishVerdict(
        contextFor(effects),
        summary({
          accepted: [
            {
              finding: {
                file: 'src/accepted.ts',
                id: 'accepted',
                isSecurity: true,
                number: 1,
                severity: 'Major',
                summary: 'accepted',
              },
              reason: 'by design',
            },
          ],
          findings,
        })
      );

      expect(recorded().slice(0, parked.length)).toEqual(parked);
      expect(
        recorded()
          .slice(parked.length)
          .map((entry) => entry.id)
      ).toEqual(added);
    }
  );

  test("a run cleared by accepts replaces the park's entry of a finding it proved the merge base has", () => {
    const effects = fakeEffects({onRun: github()});

    publishVerdict(
      contextFor(effects),
      summary({
        findings: [raised('accepted', 'open'), raised('proven', 'open')],
        reason: 'it stopped',
        verdict: 'parked',
      })
    );
    publishVerdict(
      contextFor(effects),
      summary({
        accepted: [
          {
            finding: {
              file: 'src/accepted.ts',
              id: 'accepted',
              isSecurity: true,
              number: 1,
              severity: 'Major',
              summary: 'accepted',
            },
            reason: 'by design',
          },
        ],
        findings: [
          {
            ...raised('proven', 'recorded'),
            preexisting: {
              base: 'b'.repeat(40),
              edits: [],
              head: HEAD,
              method: 'calls limit()',
              results: {
                base: 'present',
                edited: 'absent',
                empty: 'absent',
                head: 'present',
              },
              script: '# harmless',
            },
          },
        ],
      })
    );

    const written = JSON.parse(
      effects.files.get(`${RECORDS}/security-12.json`) ?? ''
    ) as {findings: {id: string; proof?: {method: string}}[]};

    expect(written.findings.map(({id, proof}) => [id, proof?.method])).toEqual([
      ['accepted', undefined],
      ['proven', 'calls limit()'],
    ]);
  });

  // Like the real one, the fake reads no text for a file that is listed and
  // cannot be opened.
  test.each([
    ['holding broken JSON', ['{"findings":['], ok()],
    ['that cannot be opened', [], ok('security-12.json\n')],
    ['in a folder that cannot be listed', [], fail('')],
  ])('a run on accepts writes beside a record %s', (_name, texts, ls) => {
    const effects = fakeEffects({
      onRun: github(({command}) => (command === 'ls' ? ls : undefined)),
    });

    for (const text of texts) {
      effects.files.set(`${RECORDS}/security-12.json`, text);
    }

    publishVerdict(
      contextFor(effects),
      summary({
        accepted: [
          {
            finding: {
              file: 'src/a.ts',
              id: 'review#1',
              isSecurity: true,
              number: 1,
              severity: 'Major',
              summary: 'a hole',
            },
            reason: 'by design',
          },
        ],
        findings: [raised('standing', 'open')],
      })
    );

    const beside = [...effects.files].find(([file]) =>
      /\/security-12\.[\dTZ.-]+\.json$/.test(file)
    );

    expect(beside?.[1]).toContain('standing');
    expect(effects.files.get(`${RECORDS}/security-12.json`)).toBe(texts[0]);
  });

  test("a run cleared by accepts adds its security findings to the park's record", () => {
    const effects = fakeEffects({onRun: github()});

    effects.files.set(
      `${RECORDS}/security-12.json`,
      JSON.stringify({
        findings: [{file: 'src/a.ts', id: 'accepted', summary: 'a hole'}],
        head: HEAD,
        pr: 12,
        schema: 1,
      })
    );
    publishVerdict(
      contextFor(effects),
      summary({
        accepted: [
          {
            finding: {
              file: 'src/a.ts',
              id: 'accepted',
              isSecurity: true,
              number: 1,
              severity: 'Major',
              summary: 'a hole',
            },
            reason: 'by design',
          },
        ],
        findings: [raised('standing', 'open'), raised('refuted', 'refuted')],
      })
    );

    const written = JSON.parse(
      effects.files.get(`${RECORDS}/security-12.json`) ?? ''
    ) as {findings: {id: string}[]};

    expect(written.findings.map((entry) => entry.id)).toEqual([
      'accepted',
      'standing',
      'refuted',
    ]);
  });

  test('a clean publish deletes the park comment, found under the marker the park script posts', () => {
    const effects = fakeEffects({
      onRun: github((call) => {
        if (isGh(call, 'api', 'user')) return ok('someone\n');

        return (
            argvOf(call).some((argument) =>
              argument.includes(PARK_COMMENT_MARKER)
            )
          ) ?
            ok('4242\n')
          : undefined;
      }),
    });

    publishVerdict(contextFor(effects), summary());

    expect(effects.runs.map(argvOf)).toContainEqual([
      'gh',
      'api',
      '--method',
      'DELETE',
      'repos/o/r/issues/comments/4242',
    ]);
    expect(
      readFileSync(
        new URL('../../../../scripts/autonomy-park.sh', import.meta.url),
        'utf8'
      )
    ).toContain(`PARK_MARKER='${PARK_COMMENT_MARKER}'`);
    expect(
      readFileSync(
        new URL('../../../../scripts/autonomy-park.sh', import.meta.url),
        'utf8'
      )
    ).toContain(`EARLIER_QUESTION_HEADLINE='${EARLIER_QUESTION_HEADLINE}'`);
  });

  test.each<[string, ReturnType<typeof ok>, string[]]>([
    [
      'the account is named',
      ok('someone\n'),
      ['repos/o/r/issues/comments/4242'],
    ],
    ['the account cannot be named', fail('', 1), []],
  ])(
    "a clean publish deletes only this account's park comments, never another author's under the marker: %s",
    (_case, account, deleted) => {
      const body = `${PARK_COMMENT_MARKER}\nparked`;
      // One forger's login contains this account's.
      const comments = [
        {body, id: 1111, user: {login: 'mallory'}},
        {body, id: 4242, user: {login: 'someone'}},
        {body, id: 6666, user: {login: 'someone-else'}},
        // An unanswered question from before it had its own marker.
        {
          body: `${PARK_COMMENT_MARKER}\n${EARLIER_QUESTION_HEADLINE} A run stopped.`,
          id: 5555,
          user: {login: 'someone'},
        },
      ];
      const effects = fakeEffects({
        onRun: github((call) => {
          if (isGh(call, 'api', 'user')) return account;

          const argv = argvOf(call);
          const filter = argv[argv.indexOf('--jq') + 1];

          // Real jq runs the driver's own filter, so the author check is the
          // driver's, not the fake's.
          return (
              isGh(call, 'api', 'repos/o/r/issues/12/comments') &&
                argv.includes('--jq')
            ) ?
              ok(
                execFileSync('jq', ['-r', filter ?? ''], {
                  encoding: 'utf8',
                  input: JSON.stringify(comments),
                })
              )
            : undefined;
        }),
      });

      publishVerdict(contextFor(effects), summary());

      expect(
        effects.runs
          .map(argvOf)
          .filter((argv) => argv.includes('DELETE'))
          .map((argv) => argv.at(-1))
      ).toEqual(deleted);
    }
  );
});

describe('the park detail is checked before the failure status posts', () => {
  test('the scan runs before the status', () => {
    const effects = fakeEffects({onRun: github()});

    publishVerdict(
      contextFor(effects),
      summary({reason: 'a confirmed Major was left open', verdict: 'parked'})
    );

    const scanAt = effects.runs.findIndex(isDetailScan);
    const statusAt = effects.runs.findIndex(isStatus);

    expect(scanAt).toBeGreaterThanOrEqual(0);
    expect(scanAt).toBeLessThan(statusAt);
  });

  test.each([
    ['a detail the scan flags', 1],
    ['a scan that cannot run', 2],
    ['a scan past its deadline', 124],
  ])('%s parks with the fixed detail', (_title, exitCode) => {
    const effects = fakeEffects({
      onRun: github((call) =>
        isDetailScan(call) ? fail('line 1: x', exitCode) : undefined
      ),
    });

    publishVerdict(
      contextFor(effects),
      summary({reason: 'see the run folder', verdict: 'parked'})
    );

    expect(parkDetail(effects)).toBe(FALLBACK_PARK_DETAIL);
    expect(effects.runs.some(isStatus)).toBe(true);
  });

  test('a detail the scan passes is handed to the park unchanged', () => {
    const effects = fakeEffects({onRun: github()});

    publishVerdict(
      contextFor(effects),
      summary({reason: 'a confirmed Major was left open', verdict: 'parked'})
    );

    expect(parkDetail(effects)).toBe('a confirmed Major was left open');
  });
});
