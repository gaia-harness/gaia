/** The dispositions file a fix hands the fixer and the verifier. */
import {findingClass} from './fix-commit.js';
import {sha256} from './fix-session.js';
import type {Finding, FlowContext} from './state.js';
import {isFixerNote} from './state.js';

// A finding's failure mode, with the notes of any earlier fixer that declined
// or disputed it, so a retry knows why the last attempt stopped.
const failureMode = ({failureScenario, notes}: Finding): string => {
  const earlier = notes.filter(isFixerNote);
  const suffix =
    earlier.length === 0 ? '' : `Earlier fixer notes: ${earlier.join('; ')}`;

  return [failureScenario, suffix].filter(Boolean).join('\n');
};

/** Writes one `fix` entry per finding and returns the file's digest. */
export const writeDispositions = (
  context: FlowContext,
  file: string,
  {
    findings,
    round,
    tree,
  }: {findings: readonly Finding[]; round: number; tree: string}
): string => {
  const text = `${JSON.stringify(
    {
      enforcement_paths_allowed: [],
      entries: findings.map((finding) => ({
        direction: finding.direction ?? '',
        disposition: 'fix',
        failure_mode: failureMode(finding),
        finding_class: findingClass(finding),
        line: finding.line ?? 0,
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
