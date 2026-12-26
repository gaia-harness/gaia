import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {MANIFEST} from '../fix-companions.js';
import {runFix} from '../fix.js';
import type {Finding} from '../state.js';
import type {World} from './fix-world.js';
import {
  commits,
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

// The budget's coding-guidelines scope.
const AUDIT_SOURCE = '.gaia/cli/src/audit';
const DIRECTION_CHECK = `${AUDIT_SOURCE}/direction-check.ts`;
const DIRECTION_PROMPT = '.gaia/audit/prompts/direction-check.md';
const RUN = `${AUDIT_SOURCE}/run.ts`;
const RE_RAISED = `${AUDIT_SOURCE}/re-raised-minors.ts`;
const RE_REPORT = `${AUDIT_SOURCE}/re-report.ts`;
const STEP_HELPERS = `${AUDIT_SOURCE}/step-helpers.ts`;
const PARK_STAGES = `${AUDIT_SOURCE}/accepted-park-stages.ts`;
const FIX_SIBLINGS = `${AUDIT_SOURCE}/fix-siblings.ts`;

// Only RE_REPORT's import of STEP_HELPERS and DIRECTION_CHECK's `readPrompt`
// call link two of these, so only the rule under test can budget one.
const HEAD_FILES: Record<string, string> = {
  [DIRECTION_CHECK]:
    "const PROMPT = 'direction-check';\nreadPrompt(context, PROMPT, {});\n",
  [DIRECTION_PROMPT]: 'Judge the direction.\n',
  [FIX_SIBLINGS]: 'export const editedSiblings = 1;\n',
  [PARK_STAGES]: 'export const stages = 1;\n',
  [RE_RAISED]: 'export const fold = 1;\n',
  [RE_REPORT]: "import {stringOrEmpty} from './step-helpers.js';\n",
  [RUN]: "export const run = {kind: 'direction-check'};\n",
  [STEP_HELPERS]: 'export const stringOrEmpty = 1;\n',
};

const fixOf = async (
  target: Finding,
  other: string,
  world: World = newWorld({headFiles: HEAD_FILES}),
  isMaintainerRepo = false
) => {
  const effects = worldEffects(world);
  const changes = [target.file, other].filter((file) => file !== '');
  const {call} = scriptedCalls([fixer(world, effects, {changes})]);
  const context = flowContext(effects, call, {isMaintainerRepo});
  const outcome = await runFix(context, 'round-1', [target]).catch(
    (error: unknown) => error
  );

  return {context, outcome, world};
};

const expectCommitted = async (
  target: Finding,
  other: string,
  world?: World
): Promise<void> => {
  const fixed = await fixOf(target, other, world);

  expect(fixed.outcome).toMatchObject({isCommitted: true});
  expect(commits(fixed.world)).toHaveLength(1);
};

const expectParked = async (
  target: Finding,
  other: string,
  world?: World,
  isMaintainerRepo?: boolean
): Promise<void> => {
  const parked = await fixOf(target, other, world, isMaintainerRepo);

  expect(parked.outcome).toBeInstanceOf(AuditStop);
  expect((parked.outcome as AuditStop).message).toContain(`changed ${other}`);
  expect(commits(parked.world)).toHaveLength(0);
};

const citing = (summary: string): Finding =>
  finding({file: PARK_STAGES, summary});

describe('the fix budget covers the scope the coding guidelines give a change', () => {
  test('a prompt the finding file loads', async () => {
    await expectCommitted(finding({file: DIRECTION_CHECK}), DIRECTION_PROMPT);
    await expectParked(finding({file: RUN}), DIRECTION_PROMPT);
  });

  test('a module that loads the prompt the finding is on, by a constant it imports', async () => {
    const tier = `${AUDIT_SOURCE}/tier.ts`;
    const loader = `${AUDIT_SOURCE}/scope-prompt.ts`;
    const promptWorld = () =>
      newWorld({
        headFiles: {
          ...HEAD_FILES,
          [loader]:
            "import {CHECK_PROMPT} from './tier.js';\nreadPrompt(context, CHECK_PROMPT, {});\n",
          [tier]: "export const CHECK_PROMPT = 'direction-check';\n",
        },
      });

    await expectCommitted(
      finding({file: DIRECTION_PROMPT}),
      loader,
      promptWorld()
    );
    await expectParked(finding({file: DIRECTION_PROMPT}), tier, promptWorld());
  });

  test('a file the pull request already changed', async () => {
    const changedByPullRequest = newWorld({
      headFiles: HEAD_FILES,
      pullRequestChanged: [RUN, RE_RAISED],
    });

    await expectCommitted(
      finding({file: RUN}),
      RE_RAISED,
      changedByPullRequest
    );
    await expectParked(finding({file: RUN}), RE_RAISED);
  });

  test('a module the finding file imports', async () => {
    await expectCommitted(finding({file: RE_REPORT}), STEP_HELPERS);
    await expectParked(finding({file: RUN}), STEP_HELPERS);
  });

  test('what the changed files load stays outside for a finding that names no file', async () => {
    const loadersChanged = () =>
      newWorld({
        headFiles: HEAD_FILES,
        pullRequestChanged: [RE_REPORT, DIRECTION_CHECK],
      });

    await expectCommitted(finding({file: ''}), RE_REPORT, loadersChanged());
    await expectParked(finding({file: ''}), STEP_HELPERS, loadersChanged());
    await expectParked(finding({file: ''}), DIRECTION_PROMPT, loadersChanged());
  });

  test.each([
    ['names a file', RUN],
    ['names no file', ''],
  ])(
    'the release manifest the pull request changed stays outside for a finding that %s',
    async (_kind, file) => {
      await expectParked(
        finding({file}),
        MANIFEST,
        newWorld({
          headFiles: {...HEAD_FILES, [MANIFEST]: '{"files":{}}'},
          pullRequestChanged: [RUN, MANIFEST],
        })
      );
    }
  );

  test('a file the pull request deleted stays outside unless the finding names it', async () => {
    const deleted = `${AUDIT_SOURCE}/deleted.ts`;
    const deletedByPullRequest = () =>
      newWorld({headFiles: HEAD_FILES, pullRequestChanged: [RUN, deleted]});

    await expectParked(finding({file: RUN}), deleted, deletedByPullRequest());
    await expectParked(finding({file: ''}), deleted, deletedByPullRequest());
    await expectCommitted(
      finding({file: RUN, summary: `restore ${deleted}`}),
      deleted,
      deletedByPullRequest()
    );
  });

  test('a library a shell finding file sources, not a script it only runs', async () => {
    const script = '.gaia/scripts/wait.sh';
    const library = '.gaia/scripts/wait-lib.sh';
    const other = '.gaia/scripts/report.sh';
    const shellWorld = () =>
      newWorld({
        headFiles: {
          [library]: 'wait() { :; }\n',
          [other]: 'echo done\n',
          [script]:
            '. "$directory/wait-lib.sh" || exit 2\nbash "$directory/report.sh"\n',
        },
      });

    await expectCommitted(finding({file: script}), library, shellWorld());
    await expectParked(finding({file: script}), other, shellWorld());
  });

  test('a file the finding cites by line, by basename or trailing path', async () => {
    await expectCommitted(
      citing('`editedSiblings` (fix-siblings.ts:188) tests the flag first'),
      FIX_SIBLINGS
    );
    await expectCommitted(
      citing('see audit/fix-siblings.ts:188'),
      FIX_SIBLINGS
    );
    await expectParked(
      citing('`editedSiblings` in fix-siblings.ts tests the flag first'),
      FIX_SIBLINGS
    );
  });

  test('a basename two tracked files share stands for neither', async () => {
    const shared = newWorld({
      headFiles: {...HEAD_FILES, 'src/fix-siblings.ts': ''},
    });

    await expectParked(
      citing('fix-siblings.ts:188 tests the flag first'),
      FIX_SIBLINGS,
      shared
    );
  });

  test('a new file does not take the citation of the tracked file sharing its basename', async () => {
    await expectParked(
      citing('fix-siblings.ts:188 tests the flag first'),
      'src/fix-siblings.ts'
    );
  });

  describe('a file the fix text names in words', () => {
    const FIXER = '.gaia/audit/prompts/fixer.md';
    const REVIEW = '.gaia/audit/prompts/review.md';
    const RELEASE = '.github/workflows/release.yml';
    const world = (extra: Record<string, string> = {}) =>
      newWorld({
        headFiles: {
          ...HEAD_FILES,
          [FIXER]: 'Fix it.\n',
          [RELEASE]: 'on: push\n',
          [REVIEW]: 'Review it.\n',
          ...extra,
        },
      });

    test.each([
      [
        'after `Fix:`',
        citing(
          'the anchors are empty. Fix: correct the wiki and the fixer prompt.'
        ),
      ],
      [
        'quoted, in the failure scenario',
        finding({
          failureScenario: 'it parks. Fix: reword the `fixer` prompt',
          file: PARK_STAGES,
        }),
      ],
      [
        'in a direction',
        finding({direction: 'Correct the Fixer prompt', file: PARK_STAGES}),
      ],
      [
        'across a line break, in a direction',
        finding({direction: 'Correct the fixer\nprompt', file: PARK_STAGES}),
      ],
      [
        'on a wrapped, indented line of a direction',
        finding({direction: 'Correct the fixer\n  prompt', file: PARK_STAGES}),
      ],
      ['in curly quotes', citing('Fix: reword the “fixer” prompt.')],
      ['under emphasis underscores', citing('Fix: reword the _fixer_ prompt.')],
      ['inside one emphasis', citing('Fix: reword the _fixer prompt_.')],
      [
        'before a second `Fix:` sentence',
        citing(
          'It is stale. Fix: correct the fixer prompt. Fix: also update the test.'
        ),
      ],
      [
        'after a bold sentence',
        citing(
          '**It is stale.** Fix: correct the fixer prompt. Fix: also update the test.'
        ),
      ],
      [
        'after a bold `Fix:`',
        citing('It is stale. **Fix:** correct the fixer prompt.'),
      ],
      [
        'after a lone double quote in single quotes',
        citing(
          `The parser splits on '"' only. Fix: escape '"' in the fixer prompt.`
        ),
      ],
      [
        'after a stray backtick',
        citing(
          'The line is cut at `run and stops. Fix: quote `run` in the fixer prompt.'
        ),
      ],
      [
        'after a possessive on a code span',
        citing(
          "`runFix`'s guard drops the file. Fix: correct the callers' list in the fixer prompt."
        ),
      ],
      [
        'after a stray single quote',
        citing(
          "The line is cut at 'run and stops. Fix: quote 'run' in the fixer prompt."
        ),
      ],
      [
        'after a stray single quote, before a plural possessive',
        citing(
          "The line is cut at 'run and stops. Fix: correct the callers' list in the fixer prompt."
        ),
      ],
      ['with its extension', citing('Fix: correct the `fixer.md` prompt.')],
      [
        'after a `Fix` bold without its colon',
        citing('It is stale. **Fix**: correct the fixer prompt.'),
      ],
      [
        'after a bold `Fix:` that follows a dash',
        citing('It is stale - **Fix:** correct the fixer prompt'),
      ],
      [
        'after a `Fix:` in parentheses',
        citing('the anchors are empty (Fix: correct the fixer prompt).'),
      ],
    ])('is in budget when named %s', async (_where, target) => {
      await expectCommitted(target, FIXER, world());
    });

    test.each([
      ['wiki/dependencies/Zod.md', 'the Zod dependency'],
      ['src/classes/parser.ts', 'the parser class'],
      ['src/caches/user.ts', 'the user cache'],
      ['src/aliases/path.ts', 'the path alias'],
      ['src/statuses/order.ts', 'the order status'],
      ['tools/probe-hooks/if-gate.sh', 'the if-gate probe hook'],
      ['app/utils/http.server.ts', 'the `http.server` util'],
    ])('%s is in budget as "%s"', async (file, words) => {
      await expectCommitted(
        citing(`Fix: correct ${words}.`),
        file,
        world({[file]: ''})
      );
    });

    test.each([
      ['words outside the fix text', 'the fixer prompt is wrong', FIXER, {}],
      [
        'words before the first `Fix:` sentence',
        '`{runFix: fake}` skips what the fixer prompt describes. Fix: call it.',
        FIXER,
        {},
      ],
      [
        'an earlier fix the problem quotes',
        'The note reads "Broken. Fix: correct the fixer prompt." and is stale. Fix: delete it.',
        FIXER,
        {},
      ],
      [
        'an earlier fix in curly quotes',
        'The note reads “Broken. Fix: correct the fixer prompt.” and is stale. Fix: delete it.',
        FIXER,
        {},
      ],
      [
        'an earlier fix in a code span',
        'The note reads `Broken. Fix: correct the fixer prompt.` and is stale. Fix: delete it.',
        FIXER,
        {},
      ],
      [
        'an earlier fix in single quotes',
        "The note reads 'Broken. Fix: correct the fixer prompt.' and is stale. Fix: delete it.",
        FIXER,
        {},
      ],
      [
        'an earlier fix in curly single quotes',
        'The note reads ‘Broken. Fix: correct the fixer prompt.’ and is stale. Fix: delete it.',
        FIXER,
        {},
      ],
      [
        'an earlier fix in a double-backtick span',
        'The note reads ``Broken `x`. Fix: correct the fixer prompt.`` and is stale. Fix: delete it.',
        FIXER,
        {},
      ],
      [
        'an earlier fix in a prose-check quote holding quotes',
        'prose on a driver hunk (stale): "It says "x". Fix: correct the fixer prompt." Fix: delete it.',
        FIXER,
        {},
      ],
      [
        'a `Fix:` in mid-sentence after a bold word',
        'A **bold** Fix: marker drops what the fixer prompt describes. Fix: widen it.',
        FIXER,
        {},
      ],
      [
        'two words a spaced dash parts',
        'Fix: change the fixer - prompt text stays as it is',
        FIXER,
        {},
      ],
      [
        'a name two tracked files fit',
        'Fix: correct the fixer prompt',
        FIXER,
        {'tools/prompts/fixer.md': ''},
      ],
      [
        "a longer file's name",
        'Fix: correct the PR review prompt',
        REVIEW,
        {'.gaia/audit/prompts/pr-review.md': ''},
      ],
      [
        "a longer file's name that starts with the words",
        'Fix: correct the fixer prompt loader',
        FIXER,
        {'tools/fixer-prompt-loader.ts': ''},
      ],
      [
        "another file's whole name",
        'Fix: match Release Workflow',
        RELEASE,
        {'wiki/concepts/Release Workflow.md': ''},
      ],
      [
        "another file's whole name in PascalCase",
        'Fix: correct the user service',
        'app/services/user.ts',
        {'app/lib/UserService.ts': '', 'app/services/user.ts': ''},
      ],
      [
        'an earlier fix in single quotes that end in `s`',
        "The note reads 'Broken. Fix: correct the fixer prompt for callers' and is stale. Fix: delete it.",
        FIXER,
        {},
      ],
      [
        'an earlier fix in single quotes holding a possessive on a code span',
        "The note reads 'Broken `x`'s guard. Fix: correct the fixer prompt.' and is stale. Fix: delete it.",
        FIXER,
        {},
      ],
      [
        "another file's whole name after an acronym",
        'Fix: correct the API service',
        'app/services/api.ts',
        {'app/lib/APIService.ts': '', 'app/services/api.ts': ''},
      ],
      [
        "a new file's hyphenated name",
        'Fix: add user-service.test.ts for the missing case.',
        'app/services/user.ts',
        {'app/services/user.ts': ''},
      ],
      [
        'a folder in a path',
        'Fix: add fixer-prompt/index.ts for the missing case.',
        FIXER,
        {},
      ],
      [
        'a folder that ends in `s` and is no plural',
        'Fix: give the banner new text.',
        'app/news/banner.ts',
        {'app/news/banner.ts': ''},
      ],
      [
        'an earlier fix in a code span, beside a fenced backtick',
        'A `` ` `` before `Broken. Fix: correct the fixer prompt.` is misread. Fix: delete it.',
        FIXER,
        {},
      ],
      ['a folder that is no plural', 'Fix: run audit twice', RUN, {}],
      [
        "another file's whole name, the folder hyphenated,",
        'Fix: correct the if-gate probe hook',
        'tools/probe-hooks/if-gate.sh',
        {
          'tools/probe-hooks/if-gate.sh': '',
          'wiki/concepts/If Gate Probe Hook.md': '',
        },
      ],
      [
        'a longer word joined by an underscore',
        'Fix: correct my_fixer prompt',
        FIXER,
        {},
      ],
    ])('%s admits nothing', async (_kind, summary, other, extra) => {
      await expectParked(citing(summary), other, world(extra));
    });

    test('words in two list items of a direction admit nothing', async () => {
      await expectParked(
        finding({direction: '- the fixer\n  - prompt', file: PARK_STAGES}),
        FIXER,
        world()
      );
    });

    test('words a blank line parts in a failure scenario admit nothing', async () => {
      await expectParked(
        finding({
          failureScenario:
            'It parks. Fix: rerun the fixer\n\nPrompt wording stays as it is.',
          file: PARK_STAGES,
        }),
        FIXER,
        world()
      );
    });

    test('words in the failure scenario outside its `Fix:` admit nothing', async () => {
      await expectParked(
        finding({
          failureScenario: 'the fixer prompt then parks the run',
          file: PARK_STAGES,
        }),
        FIXER,
        world()
      );
    });

    test.each([true, false])(
      'a generated file stays outside, maintainer repository: %s',
      async (isMaintainerRepo) => {
        const target = citing('Fix: correct the fixer prompt.');
        const marked = newWorld({
          generated: {[FIXER]: 'set'},
          headFiles: {...HEAD_FILES, [FIXER]: 'Fix it.\n'},
        });

        await expectParked(target, FIXER, marked, isMaintainerRepo);
      }
    );

    test('a file the fix creates stays outside', async () => {
      await expectParked(
        citing('Fix: add a splitter prompt'),
        '.gaia/audit/prompts/splitter.md',
        world()
      );
    });
  });

  test('a git failure listing the pull request abandons the fix without parking', async () => {
    const failing = newWorld({auditDiffExit: 128, headFiles: HEAD_FILES});
    const {context, outcome} = await fixOf(
      finding({file: RUN}),
      RE_RAISED,
      failing
    );

    expect(outcome).toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain(
      'git could not list what the pull request changed'
    );
  });

  test("a git failure listing the pull request keeps a fixer's own scope park and its reason", async () => {
    const world = newWorld({auditDiffExit: 128, headFiles: HEAD_FILES});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: [RE_RAISED],
        entries: [{disposition: 'cannot_fix', reason: 'scope: needs a split'}],
      }),
    ]);
    const target = finding({file: RUN});
    const stop = await runFix(flowContext(effects, call), 'round-1', [
      target,
    ]).catch((error: unknown) => error);

    expect(stop).toBeInstanceOf(AuditStop);
    expect((stop as AuditStop).message).toContain(
      'a fix needs more than its scope budget'
    );
    expect(target.notes).toContain('cannot_fix: scope: needs a split');
  });

  test('a git failure resolving a cited basename abandons the fix without parking', async () => {
    const failing = newWorld({basenameExit: 128, headFiles: HEAD_FILES});
    const {context, outcome} = await fixOf(
      citing('fix-siblings.ts:188 tests the flag first'),
      FIX_SIBLINGS,
      failing
    );

    expect(outcome).toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain(
      'git could not list the files a citation names'
    );
  });

  test('a sibling in code the pull request did not change is still refused and recorded, though the finding file imports it', async () => {
    const world = newWorld({
      headFiles: HEAD_FILES,
      pullRequestChanged: [RE_REPORT],
    });
    const effects = worldEffects(world);
    const changes = [RE_REPORT, STEP_HELPERS];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes,
        entries: [
          {
            changed_paths: changes,
            disposition: 'fixed',
            siblings: [STEP_HELPERS],
          },
        ],
      }),
    ]);
    const context = flowContext(effects, call);

    await expect(
      runFix(context, 'round-1', [finding({file: RE_REPORT})])
    ).resolves.toMatchObject({isCommitted: false});
    expect(context.state.fixes[0]?.outcome).toContain('edited a sibling');
    expect(context.state.findings).toContainEqual(
      expect.objectContaining({
        file: STEP_HELPERS,
        outcome: 'recorded',
        source: 'sibling',
      })
    );
    expect(commits(world)).toHaveLength(0);
  });
});
