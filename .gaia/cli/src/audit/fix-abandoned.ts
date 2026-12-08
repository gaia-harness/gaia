/**
 * Thrown inside a fix to abandon it: the tree is reset, findings stay open.
 * The PR comment prints `shownReason`, never the message: git, hook and
 * verifier output can name a diverted security finding's files.
 */
export class FixAbandoned extends Error {
  constructor(
    message: string,
    readonly shownReason: string
  ) {
    super(message);
  }
}
