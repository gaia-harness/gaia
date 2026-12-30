import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {runDefaultFlow} from '../default-flow.js';
import type {ReviewCall} from '../run-review.js';
import {runReview} from '../run-review.js';
import {runFlow} from '../run.js';
import type {FlowContext} from '../state.js';
import type {TierPlan} from '../tier.js';
import {callResult, withPrompts} from './challenge-fixtures.js';
import {harness as defaultHarness} from './default-flow-harness.js';
import {fakeEffects, ok} from './fake-effects.js';
import {flowContext} from './fix-world.js';
import {harness as lightHarness} from './run-harness.js';

const DESCRIPTION_FILE = '/audit/description.md';
const PROMPTS = '.gaia/audit/prompts';
const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');

/** One review of an answer holding `entries`, its prompt and what it recorded. */
const reviewOf = async (
  call: Partial<ReviewCall>,
  {
    entries = [],
    isShipped = true,
  }: {entries?: object[]; isShipped?: boolean} = {}
) => {
  const prompts: string[] = [];
  const context = flowContext(
    withPrompts(
      fakeEffects({
        onRun: ({command}) =>
          command === 'ls' || command === 'git' ? ok('') : undefined,
      })
    ),
    async ({prompt}) => {
      prompts.push(prompt);

      return callResult({
        result: `\`\`\`json\n${JSON.stringify(entries)}\n\`\`\``,
      });
    }
  );

  for (const name of [
    'review',
    'review-brief',
    ...(isShipped ? ['review-description'] : []),
  ]) {
    context.effects.writeFile(
      path.join(context.machineryRoot, PROMPTS, `${name}.md`),
      readFileSync(path.join(REPOSITORY_ROOT, PROMPTS, `${name}.md`), 'utf8')
    );
  }

  context.state.requirements = [
    {id: 'Q1', source: 'prompt', text: 'A saved draft keeps its title.'},
  ];

  const findings = await runReview(
    context,
    {label: 'Review', step: 'review', ...call},
    'a...b'
  );

  return {findings, prompt: prompts[0] ?? ''};
};

const claim = {
  failure_scenario: 'The description says drafts expire; nothing expires them.',
  file: 'PR body',
  requirement: {id: 'Q1', text: 'A saved draft keeps its title.'},
  severity: 'Major',
  summary: 'The sentence on expiry is wrong.',
};

describe('a review handed the pull request description', () => {
  test('is pointed at the file, and a review without it or a merge base without the prompt is not', async () => {
    const {prompt} = await reviewOf({descriptionFile: DESCRIPTION_FILE});
    const without = await reviewOf({});
    const older = await reviewOf(
      {descriptionFile: DESCRIPTION_FILE},
      {isShipped: false}
    );

    expect(prompt).toContain(`Also read ${DESCRIPTION_FILE}, the pull request`);
    expect(without.prompt).not.toContain('the pull request description, to');
    expect(older.prompt).not.toContain(DESCRIPTION_FILE);
  });

  test('has a finding about the description alone held to a Minor that breaks no requirement', async () => {
    const {findings} = await reviewOf(
      {descriptionFile: DESCRIPTION_FILE},
      {
        entries: [
          claim,
          {...claim, file: 'src/draft.ts'},
          {...claim, security: true, severity: 'Critical'},
          {...claim, category: 'security', summary: 'Tokens expire.'},
        ],
      }
    );

    expect(
      findings.map(({file, requirement, severity}) => ({
        file,
        requirement: requirement?.id,
        severity,
      }))
    ).toEqual([
      {file: 'PR body', requirement: undefined, severity: 'Minor'},
      {file: 'src/draft.ts', requirement: 'Q1', severity: 'Major'},
      {file: 'PR body', requirement: undefined, severity: 'Critical'},
      {file: 'PR body', requirement: undefined, severity: 'Major'},
    ]);
  });
});

const narrow: TierPlan = {
  ancestor: 'c'.repeat(40),
  isSpecialistSeed: false,
  paths: [],
  priorFindings: [],
  reason: 'changes since c',
  tier: 'delta',
};

type World = {
  context: FlowContext;
  steps: {runReview: typeof runReview};
};

/** The description file each review of a run was handed, by step. */
const handedIn = async <Run extends World>(
  world: Run,
  tier: TierPlan | undefined,
  flow: (world: Run) => Promise<void>
): Promise<Record<string, string | undefined>> => {
  const handed: Record<string, string | undefined> = {};
  const {runReview: scripted} = world.steps;

  world.context.descriptionFile = DESCRIPTION_FILE;
  world.context.state.tier = tier;

  world.steps.runReview = async (context, call, range) => {
    handed[call.step] = call.descriptionFile;

    return scripted(context, call, range);
  };
  await flow(world);

  return handed;
};

describe('which review gets the description', () => {
  test.each([
    ['the whole branch with no plan', undefined, DESCRIPTION_FILE],
    [
      'the whole branch by plan',
      {reason: 'no earlier run', tier: 'full'} as const,
      DESCRIPTION_FILE,
    ],
    ['only the changes since an earlier run', narrow, undefined],
  ])(
    "the default audit's first review, when it reads %s",
    async (_name, tier, expected) => {
      const handed = await handedIn(
        defaultHarness({}),
        tier,
        async ({context, steps}) => runDefaultFlow(context, steps)
      );

      expect(handed).toEqual({'first-review': expected});
    }
  );

  test("the light route's one review does, and the review of a fix does not", async () => {
    const handed = await handedIn(
      lightHarness({
        reviews: {review: [{severity: 'Major'}]},
        route: 'light',
      }),
      undefined,
      async ({context, steps}) => runFlow(context, steps)
    );

    expect(handed).toEqual({
      'fix-review-1': undefined,
      review: DESCRIPTION_FILE,
    });
  });
});
