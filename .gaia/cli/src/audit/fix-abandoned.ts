/**
 * What a check on the fixed tree refused: approved wording the fix changed,
 * or, in a prose-only run, an edit that is not prose only.
 */
export type FixGuardFailure =
  | {kind: 'approved-wording'; lines: readonly string[]}
  | {kind: 'needs-code'; why: string};

/**
 * Thrown inside a fix to abandon it: the tree is reset, findings stay open.
 * The PR comment prints `shownReason`, never the message: git, hook and
 * verifier output can name a diverted security finding's files.
 */
export class FixAbandoned extends Error {
  constructor(
    message: string,
    readonly shownReason: string,
    readonly guard?: FixGuardFailure
  ) {
    super(message);
  }
}
