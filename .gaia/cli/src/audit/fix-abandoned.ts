/**
 * What a check on the fixed tree refused: approved wording the fix changed,
 * audit machinery it touched with no specialist audit offered for it, or, in
 * the prose loop's fix, an edit that is not prose only.
 */
export type FixGuardFailure =
  | {kind: 'approved-wording'; lines: readonly string[]}
  | {kind: 'needs-code'; why: string}
  | {kind: 'unoffered-machinery'; why: string};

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
