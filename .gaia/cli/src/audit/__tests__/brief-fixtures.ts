/** Shared fakes for the requirement distiller's tests. */
import type {BriefInput} from '../brief.js';
import type {CallResult, CallSpec} from '../model.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fakeEffects, ok} from './fake-effects.js';

export const RUN = '/main/.gaia/local/runs/feat/x';

export const FOLDER = `${RUN}/audit/t`;

export const row = (kind: string, ts: string, fields: object): string =>
  JSON.stringify({kind, ts, ...fields});

export const withCaptures = (effects: FakeEffects): FakeEffects => {
  effects.files.set(`${RUN}/captures.list`, 's-1\ns-2\nbad id!\ns-1\n');
  effects.files.set(
    '/main/.gaia/local/captures/s-1.jsonl',
    [
      row('prompt', '2026-12-01T00:00:02Z', {text: 'build it'}),
      row('prompt', '2026-12-01T00:00:05Z', {text: 'build it'}),
      'not json',
      row('unknown', '2026-12-01T00:00:06Z', {text: 'skipped'}),
    ].join('\n')
  );
  effects.files.set(
    '/main/.gaia/local/captures/s-2.jsonl',
    [
      row('answer', '2026-12-01T00:00:03Z', {
        answer: 'Yes',
        notes: 'keep it short',
        question: 'Ship?',
      }),
      row('message', '2026-12-01T00:00:01Z', {text: 'RULED Q1(a)'}),
    ].join('\n')
  );

  return effects;
};

// Forty capture rows of about 20,000 characters each: more than the input cap
// holds, so the input is trimmed and still spans many read checks.
export const withLongCaptures = (effects: FakeEffects): FakeEffects => {
  effects.files.set(`${RUN}/captures.list`, 's-1\n');
  effects.files.set(
    '/main/.gaia/local/captures/s-1.jsonl',
    Array.from({length: 40}, (_, index) =>
      row('prompt', `2026-12-01T00:00:${String(index).padStart(2, '0')}Z`, {
        text: `${index} ${'word '.repeat(4000)}`,
      })
    ).join('\n')
  );

  return effects;
};

export const input = (effects: FakeEffects): BriefInput => ({
  auditFolder: FOLDER,
  effects,
  machineryRoot: '/machinery',
  mainRoot: '/main',
  pr: 12,
  root: '/tree',
  runFolder: RUN,
});

// Each closing issue's author is `author-<n>`; the permission each author
// holds, by issue number, defaults to write. `undefined` makes the read fail.
// The audited repository is `owner/repo`. An issue numbered in `foreign`
// belongs to `elsewhere/repo`; issue 42's author has an Enterprise Managed
// User login with an underscore.
export const githubWith =
  (
    body: string,
    issues: number[] = [],
    {
      foreign = [],
      permissions = {},
    }: {
      foreign?: readonly number[];
      permissions?: Readonly<Record<number, string | undefined>>;
    } = {}
  ) =>
  (call: RunCall) => {
    if (call.command === 'gh' && call.args[0] === 'pr') {
      return ok(
        JSON.stringify({
          body,
          closingIssuesReferences: issues.map((number) => ({
            number,
            repository: {
              name: 'repo',
              owner: {login: foreign.includes(number) ? 'elsewhere' : 'Owner'},
            },
          })),
        })
      );
    }

    if (call.command === 'gh' && call.args[1] === 'repos/{owner}/{repo}') {
      return ok('owner/repo\n');
    }

    const issue = /^repos\/\{owner\}\/\{repo\}\/issues\/(\d+)$/.exec(
      call.args[1] ?? ''
    );

    if (call.command === 'gh' && issue !== null) {
      return ok(
        JSON.stringify({
          body: `issue ${issue[1]} body`,
          number: Number(issue[1]),
          title: `Issue ${issue[1]}`,
          user: {
            login: issue[1] === '42' ? 'author_42' : `author-${issue[1]}`,
          },
        })
      );
    }

    const author = /collaborators\/author[-_](\d+)\/permission$/.exec(
      call.args[1] ?? ''
    );

    if (call.command === 'gh' && author !== null) {
      const number = Number(author[1]);
      const permission = number in permissions ? permissions[number] : 'write';

      return permission === undefined ?
          {exitCode: 1, stderr: 'HTTP 404', stdout: ''}
        : ok(`${permission}\n`);
    }

    return undefined;
  };

export const callResult = (overrides: Partial<CallResult>): CallResult => ({
  isOk: true,
  isRateLimited: false,
  record: {
    cliCostUsd: 0,
    exitCode: 0,
    kind: 'distiller',
    label: 'Test',
    model: 'sonnet',
    sessionId: 'd',
    step: 'distiller-1',
    usageByModel: {},
    wallSeconds: 1,
  },
  result: '',
  structured: undefined,
  ...overrides,
});

// The marker a distiller that read its whole input echoes: the input's last line.
export const READ = 'read the whole input';

// The read checks of a distiller that skipped the middle of its input.
export const SKIPPED_MIDDLE = 'skipped the middle';

export const inputOf = (effects: FakeEffects): string =>
  effects.files.get(`${FOLDER}/distiller-input.md`) ?? '';

export const lastLineOf = (effects: FakeEffects): string =>
  inputOf(effects).trim().split('\n').at(-1) ?? '';

export const readChecksOf = (effects: FakeEffects): string[] =>
  inputOf(effects)
    .split('\n')
    .filter((line) => line.startsWith('READ-CHECK-'));

export const withoutMiddle = (checks: string[]): string[] =>
  checks.filter((_, index) => index !== Math.floor(checks.length / 2));

/**
 * A reply whose `endMarker` or `readChecks` is READ gets the real values at
 * call time; `readChecks` of SKIPPED_MIDDLE gets all but the middle check.
 */
export const fakeCall = (results: CallResult[], effects?: FakeEffects) => {
  const specs: Omit<CallSpec, 'deadlineSeconds'>[] = [];

  const call = async (
    spec: Omit<CallSpec, 'deadlineSeconds'>
  ): Promise<CallResult> => {
    specs.push(spec);
    const next = results.shift();

    if (next === undefined) throw new Error('unexpected call');

    const structured = next.structured as
      undefined | {endMarker?: string; readChecks?: unknown};

    if (effects === undefined || structured === undefined) return next;

    const checks = readChecksOf(effects);

    return {
      ...next,
      structured: {
        ...structured,
        ...(structured.endMarker === READ && {endMarker: lastLineOf(effects)}),
        ...(structured.readChecks === READ && {readChecks: checks}),
        ...(structured.readChecks === SKIPPED_MIDDLE && {
          readChecks: withoutMiddle(checks),
        }),
      },
    };
  };

  return {call, specs};
};

export const template = (
  effects: FakeEffects,
  text = 'Read {{INPUT_FILE}} whole.'
): FakeEffects => {
  effects.files.set('/machinery/.gaia/audit/prompts/distiller.md', text);

  return effects;
};

// Issue 7's author can write; issue 8's holds only read access, and issue
// 9's permission cannot be read.
export const mixedIssues = (): FakeEffects =>
  template(
    fakeEffects({
      onRun: githubWith('Do the thing.', [7, 8, 9], {
        permissions: {8: 'read', 9: undefined},
      }),
    })
  );
