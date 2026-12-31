/**
 * The pull request's record that a fix commit still owes a full test suite. It
 * is written before the fix is pushed, so a run stopped at any moment leaves
 * it, and the next run on the pull request cannot end clean without the suite.
 * It sits in the protected audit folder, which Claude's own tools cannot write.
 */
import path from 'node:path';
import {selectCodeChanges} from './comment-only.js';
import {changedPaths} from './path-classes.js';
import {isAbsent, recordDirectory} from './record.js';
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
    return isAbsent(context.effects, file) ? undefined : '';
  }

  return text.trim() === SETTLED ? undefined : text.trim();
};

/**
 * Records that a fix commit about to be made owes a suite, before its sha is
 * known, so a run stopped as the commit lands leaves the record. `restore` takes
 * it back, for a commit that is refused or undone. `name` puts the commit's sha
 * in it, or takes it back when the commit is proven to change no code
 * (`selectCodeChanges`). With `isOwedAgain` (`isSuiteOwedAgain`) the suite is
 * owed for an earlier fix, so `name` never takes it back.
 */
export const markSuiteOwed = (
  context: FlowContext,
  {isOwedAgain}: {isOwedAgain: boolean}
): {
  name: (fix: Pick<FixRecord, 'after' | 'before'>) => void;
  restore: () => void;
} => {
  const earlier = owedCommit(context);

  const restore = (): void => {
    write(context, earlier ?? SETTLED);
  };

  write(context, '');

  return {
    name: (fix) => {
      const paths = changedPaths(context, `${fix.before}..${fix.after}`);

      if (
        !isOwedAgain &&
        paths !== undefined &&
        selectCodeChanges(context, paths, {since: fix.before, until: fix.after})
          .length === 0
      ) {
        restore();
      } else {
        write(context, fix.after);
      }
    },
    restore,
  };
};

/**
 * Clears the record after a suite passed on `head`, only when `head` is the
 * commit it names or a later one. A commit since dropped from the branch is
 * neither, so it stays owed. A record that names no commit takes any head.
 */
export const settleSuiteOwed = (context: OwedContext, head: string): void => {
  const commit = owedCommit(context);

  if (commit === undefined || head === '') return;

  const isCovered =
    commit === '' ||
    commit === head ||
    git(context, 'merge-base', '--is-ancestor', commit, head).exitCode === 0;

  if (isCovered) write(context, SETTLED);
};

/** The line a run prints when an earlier one had left a suite owed. */
export const owedSuiteLine = (
  context: OwedContext,
  {
    owedSuiteCommit,
    suitePassedHead,
  }: Pick<AuditState, 'owedSuiteCommit' | 'suitePassedHead'>
): string | undefined => {
  if (owedSuiteCommit === undefined) return undefined;

  let ending = 'this run ran the suite and it passed';

  if (owedCommit(context) !== undefined) {
    ending =
      suitePassedHead === git(context, 'rev-parse', 'HEAD').stdout.trim() ?
        'the suite passed on this head, which does not hold that commit, so it stays owed'
      : 'the suite has still not passed';
  }

  return `an earlier audit run stopped before the full test suite passed on its fix; ${ending}`;
};
