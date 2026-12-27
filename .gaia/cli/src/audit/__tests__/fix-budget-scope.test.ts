import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {MANIFEST} from '../fix-companions.js';
import {runFix} from '../fix.js';
import {addFindings} from '../review.js';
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

  describe('a file the finding lists for its fix', () => {
    const FIXER = '.gaia/audit/prompts/fixer.md';
    const NEW_PROMPT = '.gaia/audit/prompts/splitter.md';
    const world = (overrides: Partial<World> = {}) =>
      newWorld({
        headFiles: {...HEAD_FILES, [FIXER]: 'Fix it.\n', [MANIFEST]: '{}'},
        ...overrides,
      });

    // Raised as a reviewer raises it, so the list is read as the driver reads it.
    const listing = (fixFiles: unknown): Finding => {
      const [raised] = addFindings(
        flowContext(worldEffects(world()), scriptedCalls([]).call),
        'review',
        [
          {
            file: PARK_STAGES,
            fix_files: fixFiles,
            severity: 'Major',
            summary: 'the anchors are empty',
          },
        ]
      );

      return raised!;
    };

    test.each([
      ['an existing file', [FIXER], FIXER],
      ['a file marked as one to create', [`new: ${NEW_PROMPT}`], NEW_PROMPT],
      [
        'the eighth file, its own and a repeat not counted',
        [PARK_STAGES, 'a', 'a', 'b', 'c', 'd', 'e', 'f', 'g', FIXER],
        FIXER,
      ],
    ])('%s is in budget', async (_kind, fixFiles, other) => {
      await expectCommitted(listing(fixFiles), other, world());
    });

    test.each([
      ['no list, as an older prompt leaves it', undefined, FIXER],
      ['a list that is no array', FIXER, FIXER],
      ['entries that are no string', [null, {path: FIXER}], FIXER],
      ['a folder', ['.gaia/audit/prompts/'], FIXER],
      ['an absolute path', [`/tree/${FIXER}`], FIXER],
      ['a path out of the repository', [`../tree/${FIXER}`], FIXER],
      ['a missing file not marked as new', [NEW_PROMPT], NEW_PROMPT],
      ['the release manifest', [MANIFEST], MANIFEST],
      [
        'the ninth file',
        ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', FIXER],
        FIXER,
      ],
    ])('%s admits nothing', async (_kind, fixFiles, other) => {
      await expectParked(listing(fixFiles), other, world());
    });

    test.each([
      [true, FIXER],
      [false, FIXER],
      [true, `new: ${NEW_PROMPT}`],
      [false, `new: ${NEW_PROMPT}`],
    ])(
      'a generated file stays outside, maintainer repository %s: %s',
      async (isMaintainerRepo, listed) => {
        const file = listed.replace('new: ', '');

        await expectParked(
          listing([listed]),
          file,
          world({generated: {[file]: 'set'}}),
          isMaintainerRepo
        );
      }
    );
  });

  test.each([
    'the fixer prompt is wrong',
    'Stale. Fix: correct the fixer prompt.',
    'Stale. Fix: correct the fixer prompt/brief.',
    'The note reads `Broken. Fix: correct the fixer prompt.` and is stale. Fix: drop the stray ` mark.',
    "The note reads 'Broken. Fix: quote 'run' in the fixer prompt.' and is stale. Fix: delete it.",
    'The line is cut at "run and stops. Fix: drop the closing " from the fixer prompt.',
    'The guard drops the file\n\nFix: correct the fixer prompt. Fix: also update the test.',
    'The "old" Fix: marker drops what the fixer prompt describes. Fix: widen it.',
    "The note reads 'Broken callers' guard. Fix: correct the fixer prompt.' and is stale. Fix: delete it.",
    'The line is cut at ` and stops. Fix: escape the ` in the fixer prompt.',
    "The parser drops a lone (') here. Fix: escape (') in the fixer prompt.",
  ])('words that describe a file admit nothing: %s', async (words) => {
    const prompt = '.gaia/audit/prompts/fixer.md';
    const world = () =>
      newWorld({headFiles: {...HEAD_FILES, [prompt]: 'Fix it.\n'}});

    await expectParked(citing(words), prompt, world());
    await expectParked(
      finding({direction: words, file: PARK_STAGES}),
      prompt,
      world()
    );
  });

  test.each([
    ['Fix: make the parser not drop the last row.', 'docs/notes/parser.md'],
    [
      'Fix: quote `review_prompt` where the call expands it.',
      '.gaia/audit/prompts/review.md',
    ],
    [
      'Fix: add the key to the `.env.example` template.',
      'templates/.env.example',
    ],
  ])(
    'words that fit another file by chance admit nothing: %s',
    async (words, file) => {
      await expectParked(
        citing(words),
        file,
        newWorld({headFiles: {...HEAD_FILES, [file]: ''}})
      );
    }
  );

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
