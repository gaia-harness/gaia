/**
 * How the audit names a finding: in file stems, step names, labels, park
 * reasons and locations.
 */
import path from 'node:path';
import type {Finding, FlowContext} from './state.js';

/** A finding id as a file stem under `calls/`. */
export const pathSafe = (id: string): string => id.replaceAll(/[^\w.-]+/g, '-');

/**
 * `base`, or `base-<n>` for the first n whose prompt file is absent: a
 * finding disputed in two fixes must not overwrite its first call's files.
 */
export const freshStep = (context: FlowContext, base: string): string => {
  const isTaken = (step: string): boolean =>
    context.effects.readFile(
      path.join(context.auditFolder, 'calls', `${step}.prompt.txt`)
    ) !== undefined;

  if (!isTaken(base)) return base;

  let attempt = 2;

  while (isTaken(`${base}-${attempt}`)) attempt += 1;

  return `${base}-${attempt}`;
};

// A diverted security finding never reaches the PR by id: labels, step names
// and park reasons name it through these.
export const publicName = (finding: Finding): string =>
  finding.isSecurity ? 'a security finding' : finding.id;

/**
 * The finding's part of a step name or fix label, which reach the PR in an
 * interrupted reason. A security finding takes its position in the local
 * record, unique without being its id. A finding marked security only later
 * keeps its id in an earlier interrupted reason; commit messages never carry a
 * stem (`fix-commit.ts`).
 */
export const publicStem = (context: FlowContext, finding: Finding): string =>
  finding.isSecurity ?
    `security-${context.state.findings.indexOf(finding) + 1}`
  : pathSafe(finding.id);

/** `file:line`, or the file alone when the finding names no line. */
export const findingLocation = (
  finding: Pick<Finding, 'file' | 'line'>
): string =>
  finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;
