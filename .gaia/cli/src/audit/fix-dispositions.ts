/** The dispositions file a fix hands the fixer and the verifier. */
import {isFixerNote} from './finding-notes.js';
import {findingClass} from './fix-entry.js';
import type {EarlierPathsOf} from './fix-session.js';
import {sha256} from './fix-session.js';
import {lineAt} from './line-shift.js';
import {isFixableMinor} from './minor-rubric.js';
import type {Finding, FlowContext} from './state.js';
import {gitText} from './step-helpers.js';

// The notes of an earlier fixer that declined, disputed or called a finding
// polish, so a retry knows why the last attempt stopped. They get their own
// field because the fix verifier licenses removing a test file that an
// entry's descriptive fields name, failure_mode among them, and a fixer's own
// words must not license that.
const earlierNotes = ({notes}: Finding): {earlier_notes?: string[]} => {
  const earlier = notes.filter(isFixerNote);

  return earlier.length === 0 ? {} : {earlier_notes: earlier};
};

const earlierFixPaths = (
  paths: readonly string[]
): {earlier_fix_paths?: readonly string[]} =>
  paths.length === 0 ? {} : {earlier_fix_paths: paths};

// The line as `head` counts it. When it is gone there, or git cannot say, the
// line it was raised at, with the commit that counts it. By the tracked file:
// git reads a path it does not know as unchanged.
const citedPlace = (
  context: FlowContext,
  {line, raisedAt, trackedFile}: Finding,
  head: string
): {line: number; line_commit?: string} => {
  if (line === undefined) return {line: 0};
  if (raisedAt === undefined) return {line};

  const moved = lineAt(context, {file: trackedFile, line, raisedAt}, head);

  return moved === undefined ? {line, line_commit: raisedAt} : {line: moved};
};

/** Writes one `fix` entry per finding and returns the file's digest. */
export const writeDispositions = (
  context: FlowContext,
  file: string,
  {
    earlierPathsOf = () => [],
    findings,
    round,
    tree,
  }: {
    earlierPathsOf?: EarlierPathsOf;
    findings: readonly Finding[];
    round: number;
    tree: string;
  }
): string => {
  const head = gitText(context, 'rev-parse', 'HEAD');
  const text = `${JSON.stringify(
    {
      enforcement_paths_allowed: [],
      entries: findings.map((finding) => ({
        direction: finding.direction ?? '',
        disposition: 'fix',
        ...earlierFixPaths(earlierPathsOf(finding)),
        ...(isFixableMinor(context, finding) ? earlierNotes(finding) : {}),
        failure_mode: finding.failureScenario,
        finding_class: findingClass(finding),
        fix_files: finding.fixFiles,
        ...citedPlace(context, finding, head),
        member: 'code-review',
        path: finding.file || 'unknown',
        reason: finding.source,
        severity: finding.severity,
        suggested_fix: '',
        title: finding.summary,
      })),
      root: context.root,
      round,
      schema: 1,
      tree,
    },
    undefined,
    2
  )}\n`;

  context.effects.writeFile(file, text);

  return sha256(text);
};
