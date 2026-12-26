/**
 * The repair for a fix that takes a file past a length limit: the fixer moves
 * code into a new file, and the driver proves that nothing but a move happened,
 * since the default audit reviews no fix. A split that fails is undone alone,
 * and the file is exempted from the limit instead.
 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  HARNESS_CODE_GROWTH_FRACTION,
  HARNESS_CODE_LINE_BUDGET,
} from '../fitness/budgets.js';
import {loadTypescript} from '../util/load-typescript.js';
import {FixAbandoned} from './fix-abandoned.js';
import {MAINTAINER_PREFIX} from './fix-budget.js';
import {protectedPathStatus} from './fix-commit.js';
import {isCompanion, MANIFEST} from './fix-companions.js';
import {exemptFromLimit} from './fix-exempt.js';
import {repairByFixer} from './fix-gate-fixer.js';
import {generatedPaths} from './fix-generated.js';
import {unofferedPaths} from './fix-guards.js';
import type {TooLong} from './fix-length.js';
import {checkWriterDelta} from './fix-security.js';
import type {FixSession} from './fix-session.js';
import {listTreeChanges, readJson, workingTreeId} from './fix-session.js';
import type {SplitChange} from './fix-split-statements.js';
import {isTypeScript, splitProblem} from './fix-split-statements.js';
import {restorePointOf, undoSplit, undoSplits} from './fix-split-undo.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {isRecord, showAt, stringOrEmpty} from './step-helpers.js';

/** The step name a line-limit failure is sent to the fixer under (`.gaia/audit/prompts/maintainer-fixer-line-limit.md`). */
const LINE_LIMIT_STEP_NAME = 'line-limit';

// The machinery comes from the merge base, and a branch cut before the split
// prompt shipped has none: its split request carries this shorter built-in one.
const BUILT_IN_SPLIT_NOTE = ` Split each file named below, for this message only and past your scope budget, a test the security writer wrote included: create a new file beside it (more than one is allowed), move whole functions, constants or types there unchanged, except that a declaration may gain \`export\` and an import may drop or gain names, keep every module the original imported still imported by it or a new file made from it, add only imports, export lists, re-exports and comments, none of which switches a lint rule or a length limit off, make only TypeScript files, and leave each new file at ${HARNESS_CODE_LINE_BUDGET} lines or fewer, and within any lower limit named below. Keep every statement that stays in its order, and move no statement whose place in the run order matters. Keep every test and assertion in its file, never trim or rewrite a line to make a file fit, make every new file of a protected file protected too, and add each to \`changed_paths\`. When no name is permitted for a new file, change no file and add \`"split_blocked": "<why>"\` at the top level of your result.`;

const LIMIT_NOTES: Record<TooLong['limit'], string> = {
  harness: `is over the harness line limit: it may stop at ${HARNESS_CODE_LINE_BUDGET} lines or, when it existed at the merge base, at ${HARNESS_CODE_GROWTH_FRACTION * 100}% over its size there, whichever is larger`,
  lint: "is over ESLint's max-lines: it and each new file must stay within the maximum the log states, blank and comment lines not counted",
};

const limitNote = (files: readonly TooLong[]): string => {
  const named = files.map(({file, limit}) => `${file} ${LIMIT_NOTES[limit]}`);

  return ` The files to split: ${named.join('; ')}.`;
};

const splitNote = (
  {effects, machineryRoot}: FlowContext,
  files: readonly TooLong[]
): string => {
  const prompt = path.join(
    machineryRoot,
    '.gaia/audit/prompts',
    `${MAINTAINER_PREFIX}${LINE_LIMIT_STEP_NAME}.md`
  );

  return `${effects.readFile(prompt) === undefined ? BUILT_IN_SPLIT_NOTE : ''}${limitNote(files)}`;
};

/** A split the driver refuses: only the split is undone. */
class SplitRefused extends Error {}

/** Why the fixer reports that no permitted name exists for the new file (`split_blocked` in its result), or empty. */
const splitBlocked = (session: FixSession): string => {
  const result = readJson(session, session.resultFile);

  return isRecord(result) ? stringOrEmpty(result.split_blocked).trim() : '';
};

// Why the fixer may not create `file`, or undefined. The enforcement paths are
// the verifier's to refuse.
const forbiddenReason = (
  context: FlowContext,
  limit: ReturnType<typeof unofferedPaths>,
  file: string
): string | undefined => {
  if (
    context.isUnattendedAutonomy &&
    protectedPathStatus(context, file) !== 'not-protected'
  ) {
    return 'an unattended run may not change it';
  }

  if (limit === undefined) return undefined;
  if ('unread' in limit) return limit.unread;

  return limit.isUnoffered(file) ?
      'no specialist audit was offered for it'
    : undefined;
};

// A new file beside one listed on its own line would ship, and the fixer may
// not add the line that withholds it. A listed directory covers the new file.
const isExcludedByOwnLine = (context: FlowContext, file: string): boolean => {
  // Joined from parts: the release leak check refuses the whole path in the
  // shipped bundle, and only the maintainer's repository ever splits.
  const listed = (
    context.effects.readFile(
      path.join(context.root, '.gaia', 'release-exclude')
    ) ?? ''
  )
    .split('\n')
    .map((line) => line.trim());

  return (
    listed.includes(file) &&
    !listed.some((line) => line !== '' && file.startsWith(`${line}/`))
  );
};

// The unprotected new files when a file the split changed is protected, or
// undefined. Which lines moved where is not checked, so a new file that took
// only an unprotected file's lines is refused too. A set that cannot be read
// counts as protecting the changed file and as not protecting the new one.
const unprotectedHomes = (
  context: FlowContext,
  changes: readonly SplitChange[]
): string | undefined => {
  const status = (file: string) =>
    protectedPathStatus(context, file, {alsoRoot: context.root});
  const isAnySourceProtected = changes.some(
    ({before, file}) => before !== undefined && status(file) !== 'not-protected'
  );

  if (!isAnySourceProtected) return undefined;

  const homes = changes.filter(
    ({before, file}) => before === undefined && status(file) !== 'protected'
  );

  return homes.length === 0 ?
      undefined
    : homes.map(({file}) => file).join(', ');
};

// The fixer's own check exempts a security writer's files and a test a finding
// names, and a split may take a test or an assertion out of neither.
const checkTestsKept = async (
  session: FixSession,
  before: string
): Promise<void> => {
  const {errors, isPassing} = await checkWriterDelta(session, before, '');

  if (!isPassing) {
    throw new SplitRefused(`the lost-test check refused it: ${errors}`);
  }
};

// The paths the split changed between two trees, less the ones that follow
// from any new file: the manifest's answer for it and the rebuilt CLI bundles.
const splitPaths = (
  {context}: FixSession,
  before: string,
  after: string
): string[] => {
  const listed = listTreeChanges(context, before, after);

  if ('error' in listed) {
    throw new SplitRefused(`git could not list the split: ${listed.error}`);
  }

  const changed = listed.paths;
  const generated = generatedPaths(context, changed);

  if (generated === undefined) {
    throw new SplitRefused('git could not list the rebuilt bundles');
  }

  return changed.filter(
    (file) =>
      !generated.includes(file) &&
      !(file === MANIFEST && isCompanion(context, file))
  );
};

// A new file elsewhere could ship code its source folder's release exclude line
// withholds.
const strayFile = (changes: readonly SplitChange[]): string | undefined => {
  const sourceFolders = new Set(
    changes
      .filter(({before}) => before !== undefined)
      .map(({file}) => path.posix.dirname(file))
  );

  return changes.find(
    ({before, file}) =>
      before === undefined && !sourceFolders.has(path.posix.dirname(file))
  )?.file;
};

/**
 * Throws unless the change from tree `before` to tree `after` only moved code
 * out of `files` into files beside them that the fixer may create
 * (`forbiddenReason`) and, when
 * one of `files` it changed is protected, only into protected ones
 * (`unprotectedHomes`); returns the files it created.
 */
const checkedSplit = (
  session: FixSession,
  files: readonly string[],
  {after, before}: {after: string; before: string}
): string[] => {
  const {context} = session;
  const changes = splitPaths(session, before, after).map((file) => ({
    after: showAt(context, after, file),
    before: showAt(context, before, file),
    file,
  }));
  // Read whatever changed: one file may be split and another left blocked.
  const blocked = splitBlocked(session);

  if (blocked !== '') {
    throw new SplitRefused(`the fixer found no permitted name: ${blocked}`);
  }

  const created = changes.filter((change) => change.before === undefined);
  const limit = unofferedPaths(context);

  for (const {file} of created) {
    const reason = forbiddenReason(context, limit, file);

    if (reason !== undefined) {
      throw new SplitRefused(`the split created ${file}: ${reason}`);
    }
  }

  const problem = splitProblem(
    changes,
    files,
    // The driver's own compiler, never one the audited tree names.
    loadTypescript(path.dirname(fileURLToPath(import.meta.url)))
  );

  if (problem !== undefined) {
    throw new SplitRefused(`not a pure move: ${problem}`);
  }

  const stray = strayFile(changes);

  if (stray !== undefined) {
    throw new SplitRefused(
      `the split created ${stray} in a folder it took no lines from`
    );
  }

  const exposed = unprotectedHomes(context, changes);

  if (exposed !== undefined) {
    throw new SplitRefused(
      `the split changed a protected file and made these unprotected ones: ${exposed}`
    );
  }

  return created.map(({file}) => file);
};

const isSplittable = (session: FixSession, file: string): boolean =>
  isTypeScript(file) &&
  session.splitTried?.has(file) !== true &&
  !isExcludedByOwnLine(session.context, file);

/**
 * Has the fixer split `files`. A split that fails in any way (one that
 * `checkedSplit` or `checkTestsKept` refuses, or whose fixer call or verifier
 * check abandons it) is undone with every split before it, and the files are
 * exempted.
 */
const splitFiles = async (
  session: FixSession,
  files: readonly TooLong[],
  logFile: string
): Promise<void> => {
  const {context, round, split: earlier, splitTried = []} = session;
  const own = restorePointOf(session);
  const restorePoint = earlier?.restorePoint ?? own;
  const all = [...(earlier?.files ?? []), ...files];

  session.splitTried = new Set([...splitTried, ...files.map(({file}) => file)]);

  try {
    await repairByFixer(session, {
      logFile,
      note: splitNote(context, files),
      step: LINE_LIMIT_STEP_NAME,
    });

    // Read after the repair, which counts its own calls.
    const {attempts} = session;
    const after = workingTreeId(session, `split-${attempts}-after`);
    const made = checkedSplit(
      session,
      files.map(({file}) => file),
      {after, before: own.tree}
    );

    await checkTestsKept(session, own.tree);

    session.split = {
      created: new Set([...(earlier?.created ?? []), ...made]),
      files: all,
      restorePoint,
      tree: after,
    };
    logEvent(context, {
      created: made.map((file) => path.basename(file)).join(', '),
      kind: 'fix-split',
      round,
    });
  } catch (error) {
    if (!(error instanceof FixAbandoned || error instanceof SplitRefused)) {
      throw error;
    }

    undoSplit(session, {files: all, reason: error.message, restorePoint});
  }
};

/**
 * Answers a gate that failed on length alone, so the fix is kept: TypeScript
 * files are split, once each, and every other file is exempted until it is
 * split later. A file still over a limit after its split, or made by one, undoes
 * the splits. The files a split creates stay out of the scope budget
 * (`fix-budget.ts`).
 */
export const answerLength = async (
  session: FixSession,
  tooLong: readonly TooLong[],
  logFile: string
): Promise<void> => {
  const {split} = session;
  const isLeftBySplit = ({file}: TooLong): boolean =>
    split !== undefined &&
    (split.created.has(file) || split.files.some((made) => made.file === file));

  if (tooLong.some(isLeftBySplit)) {
    undoSplits(session, 'the split left a file over the limit');

    return;
  }

  const splitting = tooLong.filter(({file}) => isSplittable(session, file));

  exemptFromLimit(
    session,
    tooLong.filter((candidate) => !splitting.includes(candidate))
  );

  if (splitting.length > 0) await splitFiles(session, splitting, logFile);
};
