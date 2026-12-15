/** Whether a finding sits on lines the pull request wrote. */
import type {Finding, FlowContext} from './state.js';
import {PR_BODY_FILE} from './state.js';
import {git} from './step-helpers.js';

type LineRange = {first: number; last: number};

const ADDED_HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm;

/** The new-side line ranges a `--unified=0` diff adds. */
export const addedLineRanges = (diff: string): LineRange[] =>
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
 * commits count as the pull request's lines. A finding with no line is
 * authored when its file changed. A sibling (a repeat in unchanged code) and a
 * PR-body finding are never authored. When the diff cannot be read the finding
 * counts as authored: that direction can only make the audit fix or defer
 * something it could have left as a residual, never the reverse. Rename
 * detection cannot see a path outside the `-- <file>` filter, so a moved file
 * reads as wholly added, which errs the same way.
 */
export const authoredLines = (
  context: Pick<FlowContext, 'base' | 'effects' | 'root'>
): ((finding: Finding) => boolean) => {
  const diffs = new Map<string, FileDiff>();

  const fileDiff = (revision: string, file: string): FileDiff => {
    const key = `${revision}\0${file}`;

    if (!diffs.has(key)) {
      const result = git(
        context,
        'diff',
        '--no-color',
        '--no-ext-diff',
        '--unified=0',
        `${context.base}...${revision}`,
        '--',
        file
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

  return (finding) => {
    if (finding.isSibling === true || finding.source === 'sibling') {
      return false;
    }

    if (finding.file === PR_BODY_FILE || finding.file === '') return false;

    const diff = fileDiff(
      finding.raisedAt ?? 'HEAD',
      finding.trackedFile ?? finding.file
    );

    if (diff === undefined) return true;

    const {line} = finding;

    if (line === undefined) return diff.isChanged;

    return diff.ranges.some(({first, last}) => line >= first && line <= last);
  };
};
