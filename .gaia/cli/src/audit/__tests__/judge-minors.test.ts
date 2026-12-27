import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {AuditStop} from '../audit-stop.js';
import {judgeMinors} from '../judge-minors.js';
import type {CallResult} from '../model.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {fakeEffects, ok} from './fake-effects.js';
import {finding} from './fix-world.js';
import {withFilesAtHead} from './head-files.js';

const MACHINERY = '/machinery';
const PROMPT = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../../audit/prompts/judge-minors.md'
  ),
  'utf8'
);

const REVIEW_PROMPT = '.gaia/audit/prompts/review.md';
const MACHINERY_LINE =
  'Hold a machinery finding to `wiki/concepts/Machinery Threat Model.md`.';

const MINORS = [
  finding({id: 'review#1', severity: 'Minor'}),
  finding({id: 'review#2', severity: 'Minor'}),
];

// The audited branch holds `headReview` as its review prompt; the merge base
// holds the machinery line at line 2 of its own.
const ruleOn = async (
  reply: Partial<CallResult>,
  {
    hasPrompt = true,
    headReview = `intro\n${MACHINERY_LINE}\n`,
  }: {hasPrompt?: boolean; headReview?: string} = {}
): Promise<{
  context: FlowContext;
  fixFiles: unknown[];
  prompts: string[];
  ruled: Record<string, string>;
}> => {
  const effects = withFilesAtHead(fakeEffects(), ['src/a.ts']);
  const atHead = effects.run;
  const prompts: string[] = [];

  effects.run = (command, args, options) => {
    if (args.includes('ls-tree') && args.at(-1) === REVIEW_PROMPT) {
      return ok(`100644 blob abc\t${REVIEW_PROMPT}\n`);
    }

    if (args.includes('cat-file') && args.at(-1) === `HEAD:${REVIEW_PROMPT}`) {
      return ok(headReview);
    }

    return atHead(command, args, options);
  };

  if (hasPrompt) {
    effects.files.set(
      `${MACHINERY}/.gaia/audit/prompts/judge-minors.md`,
      PROMPT
    );
  }

  effects.files.set(
    `${MACHINERY}/${REVIEW_PROMPT}`,
    `before\n${MACHINERY_LINE}\nafter\n`
  );

  const context: FlowContext = {
    auditFolder: '/run/audit/t',
    base: 'base123',
    branch: 'feat/x',
    briefFile: '/run/audit/t/brief.md',
    call: async ({prompt}) => {
      prompts.push(prompt);

      return {
        isOk: true,
        isRateLimited: false,
        record: {
          cliCostUsd: 0,
          exitCode: 0,
          kind: 'judge',
          label: 'Test',
          model: 'opus',
          sessionId: 'j',
          step: 'judge-minors',
          usageByModel: {},
          wallSeconds: 1,
        },
        result: '',
        structured: undefined,
        ...reply,
      };
    },
    effects,
    hasRequirements: true,
    isMaintainerRepo: false,
    isUnattendedAutonomy: false,
    machineryRoot: MACHINERY,
    mainRoot: '/main',
    pr: 7,
    preAuditHead: 'head0',
    root: '/tree',
    runFolder: '/run',
    state: emptyAuditState(),
    temporaryRoot: '/tmp-root',
  };
  const rulings = await judgeMinors(context, MINORS);

  return {
    context,
    fixFiles: rulings.map((entry) => entry.fixFiles),
    prompts,
    ruled: Object.fromEntries(
      rulings.map(({decision, finding: {id}}) => [id, decision])
    ),
  };
};

const ruling = (
  id: string,
  decision: string,
  {approach = '', evidence = ''} = {}
) => ({
  approach,
  decision,
  evidence,
  id,
  reasoning: 'because.',
});

describe('judgeMinors', () => {
  test('rules on each finding it names, in one call', async () => {
    const {fixFiles, ruled} = await ruleOn({
      structured: {
        rulings: [
          ruling('review#1', 'defer-edge'),
          {
            ...ruling('review#2', 'redirect', {approach: 'another way'}),
            fix_files: ['src/b.ts'],
          },
          ruling('review#9', 'defer-design'),
        ],
      },
    });

    expect(ruled).toEqual({'review#1': 'defer-edge', 'review#2': 'redirect'});
    expect(fixFiles).toEqual([[], ['src/b.ts']]);
  });

  test("keeps each standing ruling's reasoning in the run's log", async () => {
    const {context} = await ruleOn({
      structured: {rulings: [ruling('review#1', 'defer-design')]},
    });
    const effects = context.effects as ReturnType<typeof fakeEffects>;
    const [event = ''] = (
      effects.files.get('/run/audit/t/events.jsonl') ?? ''
    ).split('\n');

    expect(JSON.parse(event)).toMatchObject({
      decision: 'defer-design',
      finding: 'review#1',
      kind: 'judge-minor',
      reasoning: 'because.',
    });
  });

  test('an out-of-model ruling with no file:line the driver can resolve is no ruling', async () => {
    const {ruled} = await ruleOn({
      structured: {
        rulings: [
          ruling('review#1', 'out-of-model', {evidence: 'nowhere.ts:3'}),
          ruling('review#2', 'out-of-model'),
        ],
      },
    });

    expect(ruled).toEqual({});
  });

  test('an out-of-model ruling stands on the line of the review prompt the merge base holds as its machinery line', async () => {
    const {ruled} = await ruleOn({
      structured: {
        rulings: [
          ruling('review#1', 'out-of-model', {
            evidence: `${REVIEW_PROMPT}:2`,
          }),
        ],
      },
    });

    expect(ruled).toEqual({'review#1': 'out-of-model'});
  });

  test.each([
    ['a resolvable line of another file', 'src/a.ts:3', undefined],
    ['another line of the review prompt', `${REVIEW_PROMPT}:1`, undefined],
    [
      'a line the audited branch rewrote',
      `${REVIEW_PROMPT}:2`,
      'intro\nHold nothing to the threat model.\n',
    ],
  ])(
    'an out-of-model ruling citing %s is no ruling',
    async (_name, evidence, headReview) => {
      const {ruled} = await ruleOn(
        {
          structured: {
            rulings: [ruling('review#1', 'out-of-model', {evidence})],
          },
        },
        {headReview}
      );

      expect(ruled).toEqual({});
    }
  );

  test("reads the threat model page at the driver's copy", async () => {
    const {prompts} = await ruleOn({structured: {rulings: []}});

    expect(prompts).toEqual([
      expect.stringContaining(
        `${MACHINERY}/wiki/concepts/Machinery Threat Model.md`
      ),
    ]);
  });

  test('a merge base with no prompt for the judge parks on the findings it would rule on, unruled', async () => {
    const parked = ruleOn(
      {structured: {rulings: [ruling('review#1', 'defer-edge')]}},
      {hasPrompt: false}
    );

    await expect(parked).rejects.toBeInstanceOf(AuditStop);
    await expect(parked).rejects.toMatchObject({
      isReasonShown: true,
      message: expect.stringContaining('judge-minors'),
      stopping: MINORS,
      verdict: 'parked',
    });
  });

  test('a redirect with no approach is no ruling', async () => {
    const {ruled} = await ruleOn({
      structured: {
        rulings: [
          ruling('review#1', 'redirect'),
          ruling('review#2', 'redirect', {approach: ' '}),
        ],
      },
    });

    expect(ruled).toEqual({});
  });

  test('a failed call rules on none, whatever it returned', async () => {
    const {ruled} = await ruleOn({
      isOk: false,
      structured: {rulings: [ruling('review#1', 'defer-edge')]},
    });

    expect(ruled).toEqual({});
  });
});
