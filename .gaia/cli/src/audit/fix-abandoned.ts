/**
 * What a check on the fixed tree refused: approved wording the fix changed,
 * audit machinery it touched with no specialist audit offered for it, a path
 * past a finding's scope budget, a fixer's undo that cannot stand, or a weak test
 * the verifier found lost.
 */
export type FixGuardFailure =
  | {
      findingIds: readonly string[];
      kind: 'fix-budget';
      /** The targets charged only with paths no finding claims, which say nothing about whose fix overran. */
      unclaimedIds?: readonly string[];
    }
  /** `findingIds` are the findings the round can run again without: the ones whose fix the fixer undid to pass a gate step, or whose weak test the verifier found lost. */
  | {findingIds: readonly string[]; kind: 'undone-fix'}
  | {kind: 'approved-wording'; lines: readonly string[]}
  | {kind: 'unoffered-machinery'; publicDetail: string};

/**
 * Thrown inside a fix to abandon it: the tree is reset and the findings stay
 * open, except that a refusal `guard` names can park the run or change a
 * finding's outcome (`settleAbandonedFix`).
 * The PR comment prints `shownReason`, never the message: git, hook and
 * verifier output can name a diverted security finding's files.
 */
export class FixAbandoned extends Error {
  /** The files an approved line is gone from; set by the check that found it. */
  lostFrom: readonly string[] = [];

  constructor(
    message: string,
    readonly shownReason: string,
    readonly guard?: FixGuardFailure
  ) {
    super(message);
  }
}
