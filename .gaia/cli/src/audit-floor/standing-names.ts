/** Checks the names a run table gives its standing findings. */
import {PR_BODY_FILE} from '../audit/state.js';
import {execGaiaGitRaw} from '../util/git-env.js';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import type {MeasuredRun} from './run-table.js';

// The names a finding can carry that are no file: the pull request body and the
// required checks the run table cites. Add another check when a run cites it.
const NAMES_OF_NO_FILE: ReadonlySet<string> = new Set([
  'Audit CI Tests',
  PR_BODY_FILE,
  'Vitest (.gaia/cli)',
]);

/**
 * Throws on a standing finding whose name is neither a file of its run, nor the
 * pull request body, nor a known check. The driver compares these names exactly, so a
 * misspelled one is scored as a finding on some other file, and no replay
 * notices.
 */
export const assertStandingNames = (
  runs: readonly MeasuredRun[],
  repository: string
): void => {
  for (const {base, fixes, head, run, standing} of runs) {
    const heads = [base, head, ...fixes.flatMap((fix) => fix.head ?? [])];
    const files = new Set(
      heads.flatMap((commit) =>
        splitZStream(
          execGaiaGitRaw(
            gitZArgs('ls-tree', ['-r', '--name-only', commit]),
            repository
          )
        )
      )
    );
    const unknown = standing.find(
      ([, file]) => !files.has(file) && !NAMES_OF_NO_FILE.has(file)
    );

    if (unknown !== undefined) {
      throw new Error(
        `run ${run} has a standing finding on "${unknown[1]}", which is neither a file at its base, head or fixes, nor the pull request body, nor a known check`
      );
    }
  }
};
