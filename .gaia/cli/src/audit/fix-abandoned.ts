/**
 * What a check on the fixed tree refused: approved wording the fix changed,
 * audit machinery it touched with no specialist audit offered for it, or a
 * path past a finding's scope budget.
 */
export type FixGuardFailure =
  | {
      findingIds: readonly string[];
      /** Every path past the budget is one no finding claims, so it is charged to every budgeted target. */
      isUnclaimed?: boolean;
      kind: 'fix-budget';
    }
  | {kind: 'approved-wording'; lines: readonly string[]}
  | {kind: 'unoffered-machinery'; publicDetail: string};

/**
 * Thrown inside a fix to abandon it: the tree is reset, findings stay open.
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
