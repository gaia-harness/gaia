/**
 * The repair for a fix that takes a file past the harness line limit: the
 * fixer moves code into a new file, and the driver proves that nothing but a
 * move happened, since the default audit reviews no fix.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import {MAINTAINER_PREFIX} from './fix-budget.js';
import {protectedPathStatus} from './fix-commit.js';
import {isCompanion, MANIFEST} from './fix-companions.js';
import {repairByFixer} from './fix-gate-fixer.js';
import {generatedPaths} from './fix-generated.js';
import {unofferedPaths} from './fix-guards.js';
import {checkWriterDelta} from './fix-security.js';
import type {FixSession} from './fix-session.js';
import {listTreeChanges, readJson, workingTreeId} from './fix-session.js';
import type {SplitChange} from './fix-split-lines.js';
import {splitProblem} from './fix-split-lines.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {isRecord, showAt, stringOrEmpty} from './step-helpers.js';

/** The step name a line-limit failure is sent to the fixer under (`.gaia/audit/prompts/maintainer-fixer-line-limit.md`). */
const LINE_LIMIT_STEP_NAME = 'line-limit';

// The machinery comes from the merge base, and a branch cut before the split
// prompt shipped has none: its split request carries this shorter built-in one.
const BUILT_IN_SPLIT_NOTE =
  ' Split each file the log lists under `FAIL  line-limit`, for this message only and past your scope budget, a test the security writer wrote included: create a new file beside it (more than one is allowed), move whole functions, constants or types there unchanged, except that a declaration may gain `export` and an import may drop or gain names, keep every module the original imported still imported by it or a new file made from it, add only imports, export lists, re-exports and comments, make only TypeScript files, and leave each new file at 400 lines or fewer; the file you split may stop at 400 lines or, when it existed at the merge base, at 25% over its size there, whichever is larger. Keep every test and assertion in its file, never trim or rewrite a line to make a file fit, make every new file of a protected file protected too, and add each to `changed_paths`. When no name is permitted for a new file, change no file and add `"split_blocked": "<why>"` at the top level of your result.';

const splitNote = ({effects, machineryRoot}: FlowContext): string => {
  const prompt = path.join(
    machineryRoot,
    '.gaia/audit/prompts',
    `${MAINTAINER_PREFIX}${LINE_LIMIT_STEP_NAME}.md`
  );

  return effects.readFile(prompt) === undefined ? BUILT_IN_SPLIT_NOTE : '';
};

// The shown reason names no file: it is published, and a path can be a
// diverted security finding's.
const failedSplit = (detail: string, shown: string): FixAbandoned =>
  new FixAbandoned(
    `line limit: ${detail}`,
    `the fix takes a file over the line limit, and ${shown}`
  );

const FORBIDDEN_PATH_REASON = 'its split needs a path the fixer may not change';

// The abandon message holds only the verifier's first errors, so the refusal
// is read from the report `fix-verify.ts` had it write for the last attempt.
const isEnforcementRefusal = (
  session: FixSession,
  {message}: FixAbandoned
): boolean => {
  if (!message.startsWith('verifier: ')) return false;

  const report = readJson(
    session,
    path.join(session.folder, `verifier-${session.attempts}.json`)
  );

  return (
    isRecord(report) &&
    Array.isArray(report.errors) &&
    report.errors.some(
      (error) => isRecord(error) && error.kind === 'enforcement-path'
    )
  );
};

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

// The verifier's errors that say a test or an assertion was lost. It also
// fails on a timeout or when it cannot read the tree, which say nothing of one.
const LOST_TEST_ERROR = /^(?:assertion-removed|test-deleted|test-disabled): /m;

// The fixer's own check exempts a security writer's files and a test a finding
// names, and a split may take a test or an assertion out of neither.
const checkTestsKept = async (
  session: FixSession,
  before: string
): Promise<void> => {
  const {errors, isPassing} = await checkWriterDelta(session, before, '');

  if (!isPassing) {
    throw failedSplit(
      `the lost-test check refused it: ${errors}`,
      LOST_TEST_ERROR.test(errors) ?
        'its split took a test or an assertion out of a test file'
      : 'the check for a lost test could not run on its split'
    );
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
    throw failedSplit(
      `git could not list the split: ${listed.error}`,
      'git could not list what the split changed'
    );
  }

  const changed = listed.paths;
  const generated = generatedPaths(context, changed);

  if (generated === undefined) {
    throw failedSplit(
      'git could not list the rebuilt bundles',
      'git could not list what the split changed'
    );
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
    throw failedSplit(
      `the fixer found no permitted name: ${blocked}`,
      'protected or forbidden paths leave its split no name for a new file'
    );
  }

  const created = changes.filter((change) => change.before === undefined);
  const limit = unofferedPaths(context);

  for (const {file} of created) {
    const reason = forbiddenReason(context, limit, file);

    if (reason !== undefined) {
      throw failedSplit(
        `the split created ${file}: ${reason}`,
        FORBIDDEN_PATH_REASON
      );
    }
  }

  const problem = splitProblem(changes, files);

  if (problem !== undefined) {
    throw failedSplit(problem, 'its split was not a pure move into a new file');
  }

  const stray = strayFile(changes);

  if (stray !== undefined) {
    throw failedSplit(
      `the split created ${stray} in a folder it took no lines from`,
      'its split put a new file away from the file it came from'
    );
  }

  const exposed = unprotectedHomes(context, changes);

  if (exposed !== undefined) {
    throw failedSplit(
      `the split changed a protected file and made these unprotected ones: ${exposed}`,
      'its split of a protected file made a file that is not protected'
    );
  }

  return created.map(({file}) => file);
};

/**
 * Has the fixer split `files`, which the gate found over the line limit, once
 * each: a file already split, or made by a split, that is over the limit
 * abandons the fix, and so does a file release-excluded by its own line, a
 * split that is not a pure move, one that `checkedSplit` refuses for the files
 * it made, one that takes a test or an assertion out of a test file or cannot be
 * checked for that, or a fixer that reports no permitted name (`splitBlocked`).
 * The files a split creates stay out of the scope budget (`fix-budget.ts`).
 */
export const splitOverLimit = async (
  session: FixSession,
  files: readonly string[],
  logFile: string
): Promise<void> => {
  const earlier = session.split;
  const again = files.find(
    (file) =>
      earlier !== undefined &&
      (earlier.tried.has(file) || earlier.created.has(file))
  );

  if (again !== undefined) {
    throw failedSplit(
      `${again} is over it after a split`,
      'its split left a file over it'
    );
  }

  const excluded = files.find((file) =>
    isExcludedByOwnLine(session.context, file)
  );

  if (excluded !== undefined) {
    throw failedSplit(
      `${excluded} is release-excluded by its own line, which a new file beside it would not be`,
      'its split needs a release exclude line the fixer may not add'
    );
  }

  const before = workingTreeId(session, `split-${session.attempts}-before`);

  try {
    await repairByFixer(session, {
      logFile,
      note: splitNote(session.context),
      step: LINE_LIMIT_STEP_NAME,
    });
  } catch (error) {
    if (!(error instanceof FixAbandoned)) throw error;

    throw failedSplit(
      error.message,
      isEnforcementRefusal(session, error) ?
        FORBIDDEN_PATH_REASON
      : `its split failed: ${error.shownReason}`
    );
  }

  const after = workingTreeId(session, `split-${session.attempts}-after`);
  const made = checkedSplit(session, files, {after, before});

  await checkTestsKept(session, before);

  session.split = {
    created: new Set([...(earlier?.created ?? []), ...made]),
    tree: after,
    tried: new Set([...(earlier?.tried ?? []), ...files]),
  };

  logEvent(session.context, {
    created: made.map((file) => path.basename(file)).join(', '),
    kind: 'fix-split',
    round: session.round,
  });
};

/**
 * Abandons the fix when a file any split changed or made differs from the tree
 * the last split left: a repair made since could rewrite it, the pure-move
 * check does not run again, and the scope budget skips the new files.
 */
export const checkSplitKept = (session: FixSession): void => {
  const {attempts, context, split} = session;

  if (split === undefined) return;

  const {created, tree, tried} = split;
  const now = workingTreeId(session, `split-${attempts}-kept`);
  const listed = listTreeChanges(context, tree, now);

  if ('error' in listed) {
    throw failedSplit(
      `git could not list the changes since the split: ${listed.error}`,
      'git could not list what changed after its split'
    );
  }

  const kept = [...created, ...tried];
  const changed = listed.paths.find((file) => kept.includes(file));

  if (changed !== undefined) {
    throw failedSplit(
      `${changed} changed after its split was checked`,
      'its split was changed after the check that it only moved code'
    );
  }
};
