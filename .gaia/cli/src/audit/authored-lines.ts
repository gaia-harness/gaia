/** Whether a finding sits on lines the pull request wrote. */
import {OWN_TEXT_DIFF} from './line-shift.js';
import {isCarried, isCarriedDeferred} from './re-report.js';
import type {Finding, FlowContext} from './state.js';
import {PR_BODY_FILE, SUITE_SOURCE} from './state.js';
import {git} from './step-helpers.js';

type LineRange = {first: number; last: number};

const ADDED_HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm;

/** The new-side line ranges an `OWN_TEXT_DIFF` diff adds. */
const addedLineRanges = (diff: string): LineRange[] =>
  [...diff.matchAll(ADDED_HUNK)]
    .map((hunk) => {
      const first = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);

      return {first, last: first + count - 1};
    })
    .filter((range) => range.last >= range.first);

type FileDiff = undefined | {isChanged: boolean; ranges: LineRange[]};

/**
 * A reader of authorship over `base...raisedAt`, so the audit's own fix
 * commits count as the pull request's lines. A carried finding keeps its
 * record's line and the head that line counts in. One
 * an earlier run deferred is authored; any other from an older record
 * without that head reads at the head the earlier run reviewed (the narrow
 * plan's `ancestor`). Any other unset one reads HEAD. A finding with no
 * line, or line 0, is authored when its file changed, and one with no file is
 * authored unless it is a final-gate or test suite repair. A sibling (a repeat in
 * unchanged code) and a PR-body finding are never authored. When the diff
 * cannot be read the finding counts as authored: that direction can only make
 * the audit fix, defer or park on something it could have left untracked,
 * never the reverse. Rename
 * detection cannot see a path outside the `-- <file>` filter, so a moved file
 * reads as wholly added, which errs the same way.
 */
export const authoredLines = (
  context: Pick<FlowContext, 'base' | 'effects' | 'root' | 'state'>
): ((finding: Finding) => boolean) => {
  const diffs = new Map<string, FileDiff>();

  const fileDiff = (revision: string, file: string): FileDiff => {
    const key = `${revision}\0${file}`;

    if (!diffs.has(key)) {
      const result = git(
        context,
        'diff',
        ...OWN_TEXT_DIFF,
        `${context.base}...${revision}`,
        '--',
        // Literal, so a glob character in the name matches no other file.
        `:(literal)${file}`
      );

      diffs.set(
        key,
        result.exitCode === 0 ?
          {
            isChanged: result.stdout.trim() !== '',
            ranges: addedLineRanges(result.stdout),
          }
        : undefined
      );
    }

    return diffs.get(key);
  };

  const headSha = (): string | undefined => {
    const result = git(context, 'rev-parse', 'HEAD');
    const sha = result.stdout.trim();

    return result.exitCode === 0 && sha !== '' ? sha : undefined;
  };

  return (finding) => {
    if (finding.isSibling === true || finding.source === 'sibling') {
      return false;
    }

    if (finding.file === PR_BODY_FILE) return false;

    if (finding.file === '') {
      return finding.source !== 'final-gate' && finding.source !== SUITE_SOURCE;
    }

    // Deferred only because it was authored. An older record keeps no head
    // for its line, which may count after that run's fix commits where the
    // ancestor read below cannot place it, and a misread there would leave it
    // untracked.
    if (isCarriedDeferred(context, finding)) return true;

    const plan = context.state.tier;
    const carriedAt =
      (
        plan !== undefined &&
        plan.tier !== 'full' &&
        isCarried(context, finding)
      ) ?
        plan.ancestor
      : undefined;
    // HEAD moves with each fix commit, so it is read as a sha for the cache.
    const revision = finding.raisedAt ?? carriedAt ?? headSha();

    if (revision === undefined) return true;

    const diff = fileDiff(revision, finding.trackedFile ?? finding.file);

    if (diff === undefined) return true;

    const {line} = finding;

    // Line 0 is a file-level finding: no added range starts there.
    if (line === undefined || line <= 0) return diff.isChanged;

    return diff.ranges.some(({first, last}) => line >= first && line <= last);
  };
};
