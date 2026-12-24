/**
 * Whether a security finding that is about to park the run describes a behavior
 * the merge base already has. One model call writes a check script and a small
 * edit that removes the behavior, and the driver runs the script on clean
 * exports of the merge base and the audited head, on an empty tree, and on the
 * merge base with that edit. Only the four answers together are proof: nothing
 * a reviewer, a fixer or the script's author says about the finding counts.
 */
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {lstatSync, realpathSync} from 'node:fs';
import path from 'node:path';
import {runBounded} from './bounded-run.js';
import {freshStep, publicName, publicStem} from './challenge.js';
import {readPrompt} from './model.js';
import {recordDirectory} from './record.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {
  gitText,
  makeTempDirectory,
  readStructuredReply,
  succeeded,
} from './step-helpers.js';

const PROMPT = 'preexisting-check';

/** What the check script said about one tree; `unclear` is every run that gave no clear answer. */
export const checkAnswers = ['absent', 'present', 'unclear'] as const;

export type CheckAnswer = (typeof checkAnswers)[number];

/** The script's answer on each tree it ran on. */
export type CheckResults = {
  base: CheckAnswer;
  /** The merge base with the edit that removes the behavior. */
  edited: CheckAnswer;
  empty: CheckAnswer;
  head: CheckAnswer;
};

const checkEditSchema = z.object({
  file: z.string(),
  find: z.string(),
  replace: z.string(),
});

const checkReplySchema = z.object({
  edits: z.array(checkEditSchema),
  method: z.string(),
  script: z.string(),
});

const PREEXISTING_CHECK_SCHEMA = z.toJSONSchema(checkReplySchema);

/** One exact replacement in the edit that removes the behavior. */
export type CheckEdit = z.infer<typeof checkEditSchema>;

/** The proof kept beside a finding the run recorded instead of parking on. */
export type PreexistingProof = Check & {
  base: string;
  head: string;
  results: CheckResults;
};

/** Runs `script` on the tree at `tree` and reads its answer. */
export type RunCheckScript = (
  context: FlowContext,
  paths: {script: string; tree: string}
) => Promise<CheckAnswer>;

type Check = z.infer<typeof checkReplySchema>;

/** How long the script may run on one tree. */
export const CHECK_TIMEOUT_SECONDS = 60;

const EXPORT_TIMEOUT_SECONDS = 300;

// The empty tree catches a script that always answers `present`, and the edited
// one a script that only asks whether the code is there.
const PROVING_RESULTS = {
  base: 'present',
  edited: 'absent',
  empty: 'absent',
  head: 'present',
} as const satisfies CheckResults;

/** The trees in the order they run. */
const trees = ['empty', 'base', 'edited', 'head'] as const;

/** Whether the four answers prove the behavior was there before the pull request. */
export const isProvenPreexisting = (results: CheckResults): boolean =>
  trees.every((tree) => results[tree] === PROVING_RESULTS[tree]);

/**
 * The answer in one run of the script: `present` or `absent` only when it
 * exited 0 and printed that word and nothing else.
 */
export const readCheckAnswer = (
  exitCode: number,
  stdout: string
): CheckAnswer => {
  if (exitCode !== 0) return 'unclear';

  const printed = stdout.replace(/\n$/, '');

  return printed === 'present' || printed === 'absent' ? printed : 'unclear';
};

/**
 * Writes the files committed at `revision` into `tree`, through an index of its
 * own. `git archive` would leave out the paths the tree's own `.gitattributes`
 * marks `export-ignore`, so a branch could choose what the check sees.
 */
const exportTree = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  {index, revision, tree}: {index: string; revision: string; tree: string}
): void => {
  const env = {...process.env, GIT_INDEX_FILE: index};

  for (const args of [
    ['read-tree', revision],
    ['checkout-index', '--all', `--prefix=${tree}/`],
  ]) {
    succeeded(
      `git ${args[0] ?? ''}`,
      runBounded(context, EXPORT_TIMEOUT_SECONDS, {
        argv: ['git', '-C', context.root, ...args],
        env,
      })
    );
  }
};

const isRegularFileIn = (tree: string, file: string): boolean => {
  if (path.normalize(file) !== file || file.startsWith('..')) return false;

  const target = path.join(tree, file);

  try {
    // A link in the tree can lead out of it, and a write would follow it.
    return (
      lstatSync(target).isFile() &&
      realpathSync(target) === path.join(realpathSync(tree), file)
    );
  } catch {
    return false;
  }
};

/**
 * Applies `edits` to the export at `tree`, in order: whether it could. Each must
 * replace text found exactly once in a file the tree holds, and none may leave
 * a file empty. The tree must end up changed.
 */
export const applyCheckEdits = (
  {effects}: Pick<FlowContext, 'effects'>,
  tree: string,
  edits: readonly CheckEdit[]
): boolean => {
  const before = new Map<string, string>();
  const after = new Map<string, string>();

  for (const {file, find, replace} of edits) {
    const text =
      after.get(file) ??
      (isRegularFileIn(tree, file) ?
        effects.readFile(path.join(tree, file))
      : undefined);

    if (text === undefined || find === '') return false;

    const parts = text.split(find);

    if (parts.length !== 2) return false;

    const edited = parts.join(replace);

    if (edited.trim() === '') return false;

    if (!before.has(file)) before.set(file, text);
    after.set(file, edited);
  }

  const changed = [...after].filter(
    ([file, text]) => text !== before.get(file)
  );

  for (const [file, text] of changed) {
    effects.writeFile(path.join(tree, file), text);
  }

  return changed.length > 0;
};

// Undefined when no usable script came back. A rate-limited call counts as a
// failed one, not as an interruption: the run was about to park, and still does.
const writeCheck = async (
  context: FlowContext,
  finding: Finding
): Promise<Check | undefined> => {
  const result = await context.call({
    jsonSchema: PREEXISTING_CHECK_SCHEMA,
    kind: PROMPT,
    label: `Pre-existing check: ${publicName(finding)}`,
    model: 'opus',
    prompt: readPrompt(context, PROMPT, {
      BASE: context.base,
      FINDING: JSON.stringify(
        {
          failure_scenario: finding.failureScenario,
          file: finding.file,
          line: finding.line,
          summary: finding.summary,
        },
        undefined,
        2
      ),
      TIME_LIMIT_SECONDS: String(CHECK_TIMEOUT_SECONDS),
    }),
    shape: 'readOnly',
    step: freshStep(context, `${PROMPT}-${publicStem(context, finding)}`),
  });
  const reply =
    result.isOk ?
      readStructuredReply(checkReplySchema, result.structured, result.result)
    : undefined;

  return (
      reply === undefined ||
        reply.script.trim() === '' ||
        reply.edits.length === 0
    ) ?
      undefined
    : reply;
};

// Each tree is written to the same path, so the path tells the script nothing
// about which one it is on. A run stops at the first answer that rules the
// proof out; the trees after it stay `unclear`.
const runOnTrees = async (
  context: FlowContext,
  {check, head}: {check: Check; head: string},
  runScript: RunCheckScript
): Promise<CheckResults> => {
  const {base, effects} = context;
  const folder = makeTempDirectory(context, 'the pre-existing check');
  const script = path.join(folder, 'check.sh');
  const tree = path.join(folder, 'tree');
  const revisions = {base, edited: base, empty: undefined, head};
  const results: CheckResults = {
    base: 'unclear',
    edited: 'unclear',
    empty: 'unclear',
    head: 'unclear',
  };

  effects.writeFile(script, check.script);

  for (const name of trees) {
    const revision = revisions[name];

    succeeded('rm', effects.run('rm', ['-rf', tree]));
    effects.mkdir(tree);

    if (revision !== undefined) {
      const index = path.join(folder, `${name}.index`);

      exportTree(context, {index, revision, tree});
    }

    if (name === 'edited' && !applyCheckEdits(context, tree, check.edits)) {
      break;
    }

    // eslint-disable-next-line no-await-in-loop -- the trees share one path, so each run ends before the next tree is written
    results[name] = await runScript(context, {script, tree});

    if (results[name] !== PROVING_RESULTS[name]) break;
  }

  return results;
};

// The pull request's security record is replaced by its next run, so the proof
// is kept in a file of its own too.
const keepProof = (
  {effects, mainRoot, pr}: FlowContext,
  finding: Finding,
  proof: PreexistingProof
): void => {
  const directory = recordDirectory(mainRoot);
  const stamp = effects.now().toISOString().replaceAll(':', '-');
  // Random, so two proofs written in one millisecond both stay.
  const file = path.join(
    directory,
    `security-preexisting-${pr}-${stamp}-${randomUUID().slice(0, 8)}.json`
  );

  effects.mkdir(directory);
  effects.writeFile(
    file,
    `${JSON.stringify(
      {
        finding: {
          failureScenario: finding.failureScenario,
          file: finding.file,
          id: finding.id,
          ...(finding.line === undefined ? {} : {line: finding.line}),
          severity: finding.severity,
          summary: finding.summary,
        },
        pr,
        proof,
        schema: 1,
      },
      null,
      2
    )}\n`
  );
};

/**
 * The proof that the merge base already has the behavior `finding` describes,
 * kept in the protected audit folder, or undefined when it is not proven: the
 * run then parks on the finding as if no check existed.
 */
export const provePreexisting = async (
  context: FlowContext,
  finding: Finding,
  runScript: RunCheckScript
): Promise<PreexistingProof | undefined> => {
  const {base, effects, machineryRoot} = context;

  // The prompt is the merge base's, and a base from before the check has none.
  if (
    effects.readFile(
      path.join(machineryRoot, '.gaia/audit/prompts', `${PROMPT}.md`)
    ) === undefined
  ) {
    return undefined;
  }

  const check = await writeCheck(context, finding);

  if (check === undefined) {
    logEvent(context, {
      finding: finding.id,
      kind: PROMPT,
      results: 'no script',
    });

    return undefined;
  }

  const head = gitText(context, 'rev-parse', 'HEAD');
  let results: CheckResults;

  try {
    results = await runOnTrees(context, {check, head}, runScript);
  } catch (error: unknown) {
    logEvent(context, {
      detail: String(error).slice(0, 1000),
      finding: finding.id,
      kind: PROMPT,
      results: 'could not run',
    });

    return undefined;
  }

  logEvent(context, {finding: finding.id, kind: PROMPT, results});

  if (!isProvenPreexisting(results)) return undefined;

  const proof = {base, head, ...check, results};

  keepProof(context, finding, proof);

  return proof;
};
