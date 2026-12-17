import {z} from 'zod';
/**
 * A person's accept of a parked finding as by design. On a park that stopped
 * on findings the driver writes them, numbered, to `stopping-<pr>.json` in
 * the protected record folder; any other park, and a clean publish once it
 * lands, empties that file, so an accept can only name a finding of the PR's
 * last park that no later publish has cleared. The UserPromptSubmit grant hook
 * (`.claude/hooks/audit-loop-grant.sh`) records a typed `audit-accept <pr> <n>: <reason>` to `accept-<head>.json`, copying
 * the finding from the stopping file, never from the prompt. Claude's tools
 * cannot write that folder, so only a person's typed line makes an accept.
 */
import {createHash} from 'node:crypto';
import path from 'node:path';
import {findingLocation} from './challenge.js';
import type {Effects} from './effects.js';
import {auditRecordSchema, recordDirectory} from './record.js';
import type {Finding} from './state.js';
import {severities} from './state.js';
import {parseJson} from './step-helpers.js';

const stoppingFindingSchema = z.object({
  file: z.string(),
  id: z.string(),
  /** Set when a challenger found it in conflict with a stated requirement. */
  isConflict: z.boolean().optional(),
  /** Set when its challenger call failed twice, so no challenger ruled on it. */
  isNotChallenged: z.boolean().optional(),
  /** Set when the park stopped on it as past its scope budget. */
  isScopeExceeded: z.boolean().optional(),
  isSecurity: z.boolean(),
  line: z.number().int().optional(),
  number: z.number().int().positive(),
  severity: z.literal(severities),
  summary: z.string(),
});

/** One finding a park stopped on, as the accept line numbers it. */
export type StoppingFinding = z.infer<typeof stoppingFindingSchema>;

const stoppingFileSchema = z.object({
  /** The merge base the parked run reviewed from. */
  base: z.string(),
  findings: z.array(stoppingFindingSchema),
  head: z.string(),
  /** A requirement conflict parked the run, so `findings` holds only the conflicts. */
  isConflictPark: z.boolean().optional(),
  /** False when the park cut a stage short. */
  isEveryStageRun: z.boolean(),
  pr: z.number().int().positive(),
  schema: z.literal(1),
});

const acceptFileSchema = z.object({
  accepted: z.array(
    z.object({
      at: z.string(),
      finding: stoppingFindingSchema,
      reason: z.string().min(1),
    })
  ),
  head: z.string(),
  pr: z.number().int().positive(),
  schema: z.literal(1),
});

/** One recorded accept: the finding and the person's reason. */
export type Acceptance = {
  finding: StoppingFinding;
  /** The failure scenario the review gave, from the record of the head it was accepted on. */
  impact?: string;
  /**
   * Recorded on an earlier head, and the file it cites changed since: the
   * finding may be gone, so the summary comment no longer lists it unless a
   * run raises it again.
   */
  isLocationChanged?: true;
  reason: string;
};

type AcceptContext = {
  effects: Pick<Effects, 'readFile' | 'run' | 'writeFile'>;
  mainRoot: string;
  pr: number;
};

// What makes an accept trustworthy: the hook that writes it, the guard that
// keeps Claude from scheduling the line, every library either loads and the
// settings that register them. All run from the audited branch's own tree.
// subset of .gaia/scripts/audit-fix-verify-state-lib.sh#ENFORCEMENT_PATHS
const PROTECTED_RECORDER_PATHS = [
  '.claude/hooks/audit-loop-grant.sh',
  '.claude/hooks/block-scheduled-audit-line.sh',
  '.claude/hooks/lib/audit-park-accept.sh',
  '.claude/hooks/lib/jq-availability.sh',
  '.claude/settings.json',
  '.gaia/scripts/audit-key-lib.sh',
  '.gaia/scripts/audit-loop-state-lib.sh',
  '.gaia/scripts/audit-triage-lib.sh',
  '.gaia/scripts/branch-authorship-lib.sh',
  '.gaia/scripts/branch-name-lib.sh',
  '.gaia/scripts/context-checkpoint-lib.sh',
  '.gaia/scripts/exclusive-lock-lib.sh',
  '.gaia/scripts/main-root-lib.sh',
];
// The web app's settings register the hook too, for a session launched there.
const RECORDER_PATHS = [
  ...PROTECTED_RECORDER_PATHS,
  'apps/web/.claude/settings.json',
];

// A stuck git (a held lock, a hung fsmonitor) must not hang the audit.
const RECORDER_DIFF_TIMEOUT_SECONDS = 120;

/**
 * Whether `head` changes what records an accept since the merge base. A
 * branch's own recorder is code under review, so none of the pull request's
 * accepts counts then; a diff that cannot be read counts as changed. An edit
 * that is never committed is not seen.
 */
export const isRecorderChanged = (
  {
    base,
    effects,
    root,
  }: {base: string; effects: Pick<Effects, 'run'>; root: string},
  head: string
): boolean =>
  effects.run(
    'git',
    [
      '-C',
      root,
      'diff',
      '--quiet',
      '--no-renames',
      base,
      head,
      '--',
      ...RECORDER_PATHS,
    ],
    {timeoutSeconds: RECORDER_DIFF_TIMEOUT_SECONDS}
  ).exitCode !== 0;

const stoppingFile = (mainRoot: string, pr: number): string =>
  path.join(recordDirectory(mainRoot), `stopping-${pr}.json`);

const acceptFile = (mainRoot: string, head: string): string =>
  path.join(recordDirectory(mainRoot), `accept-${head}.json`);

/** The findings a park stopped on, most severe first, numbered from 1. */
export const numberStopping = (
  findings: readonly Finding[]
): StoppingFinding[] =>
  severities
    .flatMap((severity) =>
      findings.filter((finding) => finding.severity === severity)
    )
    .map((finding, index) => ({
      file: finding.file,
      id: finding.id,
      ...(finding.challenger === 'requirement-conflict' ?
        {isConflict: true}
      : {}),
      ...(finding.challenger === 'not-challenged' ?
        {isNotChallenged: true}
      : {}),
      ...(finding.outcome === 'scope-exceeded' ? {isScopeExceeded: true} : {}),
      isSecurity: finding.isSecurity,
      ...(finding.line === undefined ? {} : {line: finding.line}),
      number: index + 1,
      severity: finding.severity,
      summary: finding.summary,
    }));

/**
 * Writes the PR's stopping file for `head`: the numbered findings of a park
 * that stopped on findings, or none, so an accept never names a finding of
 * an earlier run.
 */
export const writeStopping = (
  context: AcceptContext,
  {
    base,
    head,
    isConflictPark = false,
    isEveryStageRun,
  }: {
    base: string;
    head: string;
    isConflictPark?: boolean;
    isEveryStageRun: boolean;
  },
  findings: readonly StoppingFinding[]
): void => {
  context.effects.writeFile(
    stoppingFile(context.mainRoot, context.pr),
    `${JSON.stringify({base, findings, head, isConflictPark, isEveryStageRun, pr: context.pr, schema: 1}, null, 2)}\n`
  );
};

const readStopping = (
  context: AcceptContext
): undefined | z.infer<typeof stoppingFileSchema> => {
  const parsed = stoppingFileSchema.safeParse(
    parseJson(
      context.effects.readFile(stoppingFile(context.mainRoot, context.pr)) ?? ''
    )
  );

  return parsed.success && parsed.data.pr === context.pr ?
      parsed.data
    : undefined;
};

// The failure scenario of each finding in `head`'s record, by finding id: an
// accept copies the stopping finding, which carries none.
const recordedImpacts = (
  context: AcceptContext,
  head: string
): Map<string, string> => {
  const parsed = auditRecordSchema.safeParse(
    parseJson(
      context.effects.readFile(
        path.join(recordDirectory(context.mainRoot), `record-${head}.json`)
      ) ?? ''
    )
  );

  return new Map(
    parsed.success && parsed.data.pr === context.pr ?
      (parsed.data.findings ?? []).flatMap(({failure_scenario, id}) =>
        id === undefined || !failure_scenario ? [] : [[id, failure_scenario]]
      )
    : []
  );
};

/** The accepts a person recorded on `head`. */
export const readAccepts = (
  context: AcceptContext,
  head: string
): Acceptance[] => {
  const parsed = acceptFileSchema.safeParse(
    parseJson(
      context.effects.readFile(acceptFile(context.mainRoot, head)) ?? ''
    )
  );

  if (
    !parsed.success ||
    parsed.data.pr !== context.pr ||
    parsed.data.head !== head
  ) {
    return [];
  }

  const impacts = recordedImpacts(context, head);

  return parsed.data.accepted.map(({finding, reason}) => {
    const impact = impacts.get(finding.id);

    return impact === undefined ? {finding, reason} : {finding, impact, reason};
  });
};

// A raise past the accepted severity is put to the person again.
const isWithinSeverity = (
  {severity}: Pick<Finding, 'severity'>,
  accepted: StoppingFinding
): boolean =>
  severities.indexOf(severity) >= severities.indexOf(accepted.severity);

// By content, never `number`: every park renumbers, and a later run reuses an
// id (`review#1`) for another finding.
const isSameFinding = (
  accepted: StoppingFinding,
  stopping: StoppingFinding
): boolean =>
  accepted.id === stopping.id &&
  accepted.file === stopping.file &&
  accepted.summary === stopping.summary &&
  isWithinSeverity(stopping, accepted);

/**
 * The id a review echoes when it raises an accepted scope-exceeded finding
 * again, in any wording. It is derived from the accepted content, so it holds
 * across runs whatever order the accepts are read in. A security accept has
 * none: it never enters the brief a review reads.
 */
export const acceptKey = ({finding}: Acceptance): string | undefined => {
  if (finding.isScopeExceeded !== true || finding.isSecurity) return undefined;

  const content = [finding.file, finding.summary].join('\0');
  const digest = createHash('sha256').update(content).digest('hex');

  return `accepted#${digest.slice(0, 8)}`;
};

/** Whether `id` is the key of an accept on `file`. */
export const isAcceptKey = (
  accepts: readonly Acceptance[],
  id: unknown,
  file: string
): id is string =>
  accepts.some(
    (accept) => acceptKey(accept) === id && accept.finding.file === file
  ) && typeof id === 'string';

// The accept that settles a finding, by the rule `isAcceptedFinding` states.
export const matchingAccept = (
  accepts: readonly Acceptance[],
  {file, id, isFlaggedSecurity, isSecurity, severity, summary}: Finding
): Acceptance | undefined =>
  accepts.find((accept) => {
    const {finding} = accept;
    const isEchoed =
      !isSecurity && isFlaggedSecurity !== true && acceptKey(accept) === id;
    const isSameContent =
      (file !== '' || finding.id === id) && finding.summary === summary;

    return (
      finding.file === file &&
      (isEchoed || isSameContent) &&
      isWithinSeverity({severity}, finding)
    );
  });

/**
 * Whether one of `accepts` settles `finding`, at a severity no lower than the
 * finding's now, so a raise is put to the person again. It matches the key a
 * review echoed on the same file, never for a security finding, or else the
 * same file and summary. A carried finding keeps its summary, and a review that
 * raises the defect again may give it another id. A finding that names no file
 * also needs the id, since its summary does not say which defect it is.
 */
export const isAcceptedFinding = (
  accepts: readonly Acceptance[],
  finding: Finding
): boolean => matchingAccept(accepts, finding) !== undefined;

/** Whether the PR's last park cut no stage short. */
export const didParkRunEveryStage = (context: AcceptContext): boolean =>
  readStopping(context)?.isEveryStageRun === true;

/**
 * The accepts that settle `head`'s park: defined only when the PR's last run
 * parked on findings at this head, reviewed from this merge base, and a person
 * accepted every one of them. A moved base changes the diff, which nobody
 * reviewed. A requirement-conflict park offered only its conflicts, so
 * accepting them settles nothing here: the whole flow runs again, the accepts
 * settle the conflicts it meets, and every other finding is still fixed or
 * parks.
 */
export const acceptedPark = (
  context: AcceptContext & {base: string},
  head: string
): Acceptance[] | undefined => {
  const stopping = readStopping(context);

  if (
    stopping?.head !== head ||
    stopping.base !== context.base ||
    stopping.findings.length === 0 ||
    stopping.isConflictPark === true
  ) {
    return undefined;
  }

  const accepts = readAccepts(context, head);
  const cleared = stopping.findings.map((finding) =>
    accepts.findLast((accept) => isSameFinding(accept.finding, finding))
  );

  return cleared.every((accept) => accept !== undefined) ? cleared : undefined;
};

// Only a diff that reports a change marks one: a diff git cannot read (a head
// since rewritten away) leaves the finding listed, since dropping a kept
// finding still in the code is the worse error.
const isFileChanged = (
  context: AcceptContext,
  file: string,
  {since, to}: {since: string; to: string}
): boolean =>
  file !== '' &&
  context.effects.run('git', [
    '-C',
    context.mainRoot,
    'diff',
    '--quiet',
    since,
    to,
    '--',
    `:(literal)${file}`,
  ]).exitCode === 1;

/**
 * Every accept recorded on another head of this PR, as rulings for the
 * brief: on a new head a person's accept binds the judging steps but clears
 * nothing by itself. A security accept binds nothing there: `acceptRulings`
 * drops it. One whose cited file changed since its head is marked.
 */
export const earlierAccepts = (
  context: AcceptContext,
  head: string
): Acceptance[] => {
  const listed = context.effects.run('find', [
    recordDirectory(context.mainRoot),
    '-maxdepth',
    '1',
    '-name',
    'accept-*.json',
  ]);

  if (listed.exitCode !== 0) return [];

  return listed.stdout
    .split('\n')
    .map((file) => /accept-([0-9a-f]{40})\.json$/.exec(file)?.[1])
    .filter((other): other is string => other !== undefined && other !== head)
    .toSorted((a, b) => a.localeCompare(b))
    .flatMap((other) =>
      readAccepts(context, other).map((accept) =>
        isFileChanged(context, accept.finding.file, {since: other, to: head}) ?
          {...accept, isLocationChanged: true as const}
        : accept
      )
    );
};

/**
 * The accepts as ruling lines in the brief. A security accept has none: every
 * audit child reads the brief, and what the children report reaches the
 * public summary comment, but a diverted finding's location, summary and
 * reason stay local.
 */
export const acceptRulings = (accepts: readonly Acceptance[]): string[] =>
  accepts
    .filter(({finding}) => !finding.isSecurity)
    .map((accept) => {
      const {finding, reason} = accept;
      const key = acceptKey(accept);
      const suffix = key === undefined ? '' : ` (key: ${key})`;

      return `- A person accepted this ${finding.severity} as by design: ${findingLocation(finding)}: ${finding.summary} Their reason: ${reason}${suffix}`;
    });
