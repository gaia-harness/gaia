/**
 * The local record of the diverted security findings a run left unfixed. Their
 * detail never reaches the PR or the public leftovers, so this file, in the
 * protected audit folder, is where a person finds them, and where the next
 * run's plan reads which files to keep unpublished.
 */
import {z} from 'zod';
import path from 'node:path';
import type {Effects} from './effects.js';
import {recordDirectory} from './record.js';
import type {Finding, FlowContext} from './state.js';
import {parseJson} from './step-helpers.js';

/** A diverted security finding the run did not fix. */
export const isUnfixedSecurity = (finding: Finding): boolean =>
  finding.isSecurity && finding.outcome !== 'fixed';

const securityRecordSchema = z.object({
  findings: z.array(z.object({file: z.string()})),
  head: z.string(),
  pr: z.number(),
  schema: z.literal(1),
});

export const securityRecordName = (pr: number): string => `security-${pr}.json`;

/**
 * The files of this pull request's security record: none when there is no
 * record, undefined when one is there and cannot be read.
 */
export const readSecurityRecordFiles = ({
  effects,
  mainRoot,
  pr,
}: Pick<FlowContext, 'effects' | 'mainRoot' | 'pr'>): string[] | undefined => {
  const directory = recordDirectory(mainRoot);
  const name = securityRecordName(pr);
  const text = effects.readFile(path.join(directory, name));

  // `readFile` answers undefined for an unreadable file too.
  if (text === undefined) {
    const listed = effects.run('ls', ['-1', directory]);

    return listed.stdout.split('\n').includes(name) ? undefined : [];
  }

  const parsed = securityRecordSchema.safeParse(parseJson(text));

  return parsed.success && parsed.data.pr === pr ?
      [...new Set(parsed.data.findings.map((finding) => finding.file))]
    : undefined;
};

/** Writes `security-<pr>.json`, replacing an earlier run's, for this head. */
export const writeSecurityRecord = (
  {effects, mainRoot, pr}: {effects: Effects; mainRoot: string; pr: number},
  head: string,
  findings: readonly Finding[]
): void => {
  const unfixed = findings.filter(isUnfixedSecurity).map((finding) => ({
    failureScenario: finding.failureScenario,
    file: finding.file,
    id: finding.id,
    ...(finding.line === undefined ? {} : {line: finding.line}),
    outcome: finding.outcome,
    severity: finding.severity,
    summary: finding.summary,
  }));

  effects.writeFile(
    path.join(recordDirectory(mainRoot), securityRecordName(pr)),
    `${JSON.stringify({findings: unfixed, head, pr, schema: 1}, null, 2)}\n`
  );
};
