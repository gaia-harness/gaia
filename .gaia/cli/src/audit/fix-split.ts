/**
 * The repair for a fix that takes a file past the harness line limit: the
 * fixer moves code into a new file, and the driver proves that nothing but a
 * move happened, since the default audit reviews no fix.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import {protectedPathStatus} from './fix-commit.js';
import {isCompanion, MANIFEST} from './fix-companions.js';
import {repairByFixer} from './fix-gate-fixer.js';
import {generatedPaths} from './fix-generated.js';
import {unofferedPaths} from './fix-guards.js';
import type {FixSession} from './fix-session.js';
import {listTreeChanges, workingTreeId} from './fix-session.js';
import {splitProblem} from './fix-split-lines.js';
import {maintainerFixTierSteps} from './gate.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {showAt} from './step-helpers.js';

/** The step name a line-limit failure is sent to the fixer under (`.gaia/audit/prompts/maintainer-fixer-line-limit.md`). */
const LINE_LIMIT_STEP_NAME = 'line-limit';

const FAILED_CHECK = /^FAIL {2}line-limit \(/;

// An offending file under the FAIL line: with its position and rule, or alone
// when another file's failure was excused. The other lines there hold spaces.
const OFFENDING_FILE =
  /^ {2}([^\s/:]*\/[^\s:]+)(?::\d+ authoring\.harness\..*)?$/;

/**
 * The files the harness round's `log` names as failing its line-limit check;
 * empty when that check passed or another step failed.
 */
export const overLimitFiles = (
  failedStep: string,
  log: string
): readonly string[] => {
  if (!maintainerFixTierSteps.some((step) => step.name === failedStep)) {
    return [];
  }

  const lines = log.split('\n');
  const start = lines.findIndex((line) => FAILED_CHECK.test(line));

  if (start === -1) return [];

  const block = lines.slice(start + 1);
  const end = block.findIndex((line) => !line.startsWith('  '));

  return block
    .slice(0, end === -1 ? block.length : end)
    .flatMap((line) => OFFENDING_FILE.exec(line)?.[1] ?? []);
};

// The shown reason names no file: it is published, and a path can be a
// diverted security finding's.
const failedSplit = (detail: string, shown: string): FixAbandoned =>
  new FixAbandoned(
    `line limit: ${detail}`,
    `the fix takes a file over the line limit, and ${shown}`
  );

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

// The unprotected file the split created while shrinking a protected one, or
// undefined. A set that cannot be read counts as protecting the shrunk file and
// as not protecting the new one.
const unprotectedHome = (
  context: FlowContext,
  shrunk: readonly string[],
  created: readonly string[]
): string | undefined => {
  const status = (file: string) =>
    protectedPathStatus(context, file, {alsoRoot: context.root});

  return shrunk.some((file) => status(file) !== 'not-protected') ?
      created.find((file) => status(file) !== 'protected')
    : undefined;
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

/** Throws unless the change from tree `before` to tree `after` only moved code out of `files`; returns the files it created. */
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
  const created = changes.filter((change) => change.before === undefined);

  const limit = unofferedPaths(context);

  for (const {file} of created) {
    const reason = forbiddenReason(context, limit, file);

    if (reason !== undefined) {
      throw failedSplit(
        `the split created ${file}: ${reason}`,
        'its split needs a path the fixer may not change'
      );
    }
  }

  const problem = splitProblem(changes, files);

  if (problem !== undefined) {
    throw failedSplit(problem, 'its split was not a pure move into a new file');
  }

  const made = created.map(({file}) => file);
  const exposed = unprotectedHome(
    context,
    changes.flatMap(({before: held, file}) =>
      held === undefined ? [] : [file]
    ),
    made
  );

  if (exposed !== undefined) {
    throw failedSplit(
      `the split moved protected code into ${exposed}, which is not protected`,
      'its split moved protected code into a file that is not protected'
    );
  }

  return made;
};

/**
 * Has the fixer split `files`, which the gate found over the line limit, once
 * each: a file already split, or made by a split, that is over the limit
 * abandons the fix, and so does a file release-excluded by its own line, a
 * split that is not a pure move, or one that `checkedSplit` refuses for where
 * the code landed. The files a split creates stay out of the scope budget
 * (`fix-budget.ts`).
 */
export const splitOverLimit = async (
  session: FixSession,
  files: readonly string[],
  logFile: string
): Promise<void> => {
  session.split ??= {created: new Set(), tried: new Set()};

  const {created, tried} = session.split;
  const again = files.find((file) => tried.has(file) || created.has(file));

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

  for (const file of files) tried.add(file);

  const before = workingTreeId(session, `split-${session.attempts}-before`);

  try {
    await repairByFixer(session, {logFile, step: LINE_LIMIT_STEP_NAME});
  } catch (error) {
    if (!(error instanceof FixAbandoned)) throw error;

    throw failedSplit(error.message, `its split failed: ${error.shownReason}`);
  }

  const after = workingTreeId(session, `split-${session.attempts}-after`);
  const made = checkedSplit(session, files, {after, before});

  for (const file of made) created.add(file);

  logEvent(session.context, {
    created: made.map((file) => path.basename(file)).join(', '),
    kind: 'fix-split',
    round: session.round,
  });
};
