/**
 * The pull request's record that a fix commit still owes a full test suite. It
 * is written before the fix is pushed, so a run stopped at any moment leaves
 * it, and the next run on the pull request cannot end clean without the suite.
 * It sits in the protected audit folder, which Claude's own tools cannot write.
 */
import path from 'node:path';
import {selectGatePaths} from './gate-path-pattern.js';
import {changedPaths} from './path-classes.js';
import {recordDirectory} from './record.js';
import type {AuditState, FixRecord, FlowContext} from './state.js';
import {git} from './step-helpers.js';

const SETTLED = 'settled';

export type OwedContext = Pick<
  FlowContext,
  'effects' | 'mainRoot' | 'pr' | 'root'
>;

/** Where the record is. */
export const owedFile = ({
  mainRoot,
  pr,
}: Pick<OwedContext, 'mainRoot' | 'pr'>): string =>
  path.join(recordDirectory(mainRoot), `suite-owed-${pr}`);

const write = (context: OwedContext, text: string): void => {
  context.effects.mkdir(recordDirectory(context.mainRoot));
  context.effects.writeFile(owedFile(context), `${text}\n`);
};

/**
 * The commit whose suite is owed, undefined when none is. A record that is
 * there but cannot be read, or that names nothing, is owed too: ''.
 */
export const owedCommit = (context: OwedContext): string | undefined => {
  const file = owedFile(context);
  const text = context.effects.readFile(file);

  if (text === undefined) {
    return context.effects.run('test', ['!', '-e', file]).exitCode === 0 ?
        undefined
      : '';
  }

  return text.trim() === SETTLED ? undefined : text.trim();
};

/**
 * Records that `fix`'s commit owes a suite, when it changed anything a suite
 * could test. Returns what takes the record back, for a commit that is undone.
 */
export const markSuiteOwed = (
  context: FlowContext,
  fix: FixRecord
): (() => void) => {
  const paths = changedPaths(context, `${fix.before}..${fix.after}`);

  if (paths !== undefined && selectGatePaths(paths).length === 0) {
    return () => {};
  }

  const earlier = owedCommit(context);

  write(context, fix.after);

  return () => {
    write(context, earlier ?? SETTLED);
  };
};

/**
 * Clears the record after a suite passed on `head`, unless the commit it names
 * is a later one, which that suite did not test.
 */
export const settleSuiteOwed = (context: OwedContext, head: string): void => {
  const commit = owedCommit(context);

  if (commit === undefined) return;

  const isLater =
    commit !== '' &&
    commit !== head &&
    git(context, 'merge-base', '--is-ancestor', head, commit).exitCode === 0;

  if (!isLater) write(context, SETTLED);
};

/** The line a run prints when an earlier one had left a suite owed. */
export const owedSuiteLine = (
  context: OwedContext,
  {owedSuiteCommit}: Pick<AuditState, 'owedSuiteCommit'>
): string | undefined => {
  if (owedSuiteCommit === undefined) return undefined;

  const ending =
    owedCommit(context) === undefined ?
      'this run ran the suite and it passed'
    : 'the suite has still not passed';

  return `an earlier audit run stopped before the full test suite passed on its fix; ${ending}`;
};
