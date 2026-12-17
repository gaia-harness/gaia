import type {SpawnSyncReturns} from 'node:child_process';

export const UNEXPECTED_EXIT = 2;

export type Step = {
  /** When `true`, a non-zero exit is acceptable (fall through). */
  allowFailure?: boolean;
  args: readonly string[];
  command: string;
};

export const stepSucceeded = (result: SpawnSyncReturns<string>): boolean =>
  result.error === undefined && (result.status ?? -1) === 0;

export const passthroughFailure = (
  result: SpawnSyncReturns<string>,
  step: Step
): number => {
  const stderr = result.stderr.trim();
  const errorPart =
    result.error === undefined ? '' : ` (${result.error.message})`;
  const status = result.status ?? -1;
  process.stderr.write(
    `commit-and-tag: ${step.command} ${step.args.join(' ')} exited ${status}${errorPart}\n`
  );

  if (stderr.length > 0) {
    process.stderr.write(`${stderr}\n`);
  }

  return UNEXPECTED_EXIT;
};
