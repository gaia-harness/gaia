import {z} from 'zod';
/**
 * A person's accept of a parked finding as by design. On a park that stopped
 * on findings the driver writes them, numbered, to `stopping-<pr>.json` in
 * the protected record folder. A later publish can empty that file, so an
 * accept can only name a finding of the PR's last park that no later publish
 * has cleared. A rerun on an accepted park that
 * ends on the same head, stops on no finding and leaves nothing else standing
 * (a Critical or Major, or a security break of the audit's own fix)
 * keeps that park's findings under `kept` (`isAcceptedParkKept`). The UserPromptSubmit grant hook
 * (`.claude/hooks/audit-loop-grant.sh`) records a typed `audit-accept <pr> <n>: <reason>` to `accept-<head>.json`, copying
 * each finding it names from the stopping file, never from the prompt. Claude's tools
 * cannot write that folder, so only a person's typed line makes an accept.
 */
import {createHash} from 'node:crypto';
import path from 'node:path';
import {recordedImpacts} from './accept-history.js';
import {findingLocation} from './challenge.js';
import type {Effects} from './effects.js';
import {isSameProseDefect} from './prose-summary.js';
import {isLoopRecord, recordDirectory} from './record.js';
import {publishableClaim} from './requirement-claim.js';
import {isHeldAsSecurity} from './run-security.js';
import type {Finding} from './state.js';
import {requirementSchema, severities} from './state.js';
import {parseJson} from './step-helpers.js';

const stoppingFindingSchema = z.object({
  file: z.string(),
  id: z.string(),
  /** The failure scenario the review gave, never a security finding's; the accept copies it. */
  impact: z.string().optional(),
  /** Set when a challenger found it in conflict with a stated requirement. */
  isConflict: z.boolean().optional(),
  /** Set when its challenger call failed twice, so no challenger ruled on it. */
  isNotChallenged: z.boolean().optional(),
  /** Set when the park stopped on it as past its scope budget. */
  isScopeExceeded: z.boolean().optional(),
  isSecurity: z.boolean(),
  /** Set when only a security finding's words marked it, never its own flag or its file. */
  isSecurityByWords: z.boolean().optional(),
  line: z.number().int().optional(),
  number: z.number().int().positive(),
  /** The stated requirement it breaks, never a security finding's; the accept copies it. */
  requirement: requirementSchema.pick({id: true, text: true}).optional(),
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
  /** The run cut short no stage an accept still owes; see `AuditState`. */
  isEveryStageRun: z.boolean(),
  /**
   * The findings of an accepted park that a later run at this head left in
   * force. Apart from `findings`, so nobody is asked to accept them again.
   */
  kept: z.array(stoppingFindingSchema).optional(),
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
  /** When the person gave it. */
  at?: string;
  finding: StoppingFinding;
  /** The head it was recorded on. */
  head?: string;
  /** The failure scenario the review gave: the accept's own, or the one its head's record holds. */
  impact?: string;
  reason: string;
};

export type AcceptContext = {
  effects: Pick<Effects, 'readFile' | 'run' | 'writeFile'>;
  mainRoot: string;
  pr: number;
};

const stoppingFile = (mainRoot: string, pr: number): string =>
  path.join(recordDirectory(mainRoot), `stopping-${pr}.json`);

const acceptFile = (mainRoot: string, head: string): string =>
  path.join(recordDirectory(mainRoot), `accept-${head}.json`);

/**
 * The findings a park stopped on, most severe first, numbered from 1.
 * `runFindings`, every finding of the run, says which files are security.
 */
export const numberStopping = (
  findings: readonly Finding[],
  runFindings: readonly Finding[] = findings
): StoppingFinding[] =>
  severities
    .flatMap((severity) =>
      findings.filter((finding) => finding.severity === severity)
    )
    .map((finding, index) => ({
      file: finding.file,
      id: finding.id,
      ...(finding.isSecurity || finding.failureScenario === '' ?
        {}
      : {impact: finding.failureScenario}),
      ...(finding.challenger === 'requirement-conflict' ?
        {isConflict: true}
      : {}),
      ...(finding.challenger === 'not-challenged' ?
        {isNotChallenged: true}
      : {}),
      ...(finding.outcome === 'scope-exceeded' ? {isScopeExceeded: true} : {}),
      isSecurity: finding.isSecurity,
      ...(finding.isSecurity && !isHeldAsSecurity(runFindings, finding) ?
        {isSecurityByWords: true}
      : {}),
      ...(finding.line === undefined ? {} : {line: finding.line}),
      number: index + 1,
      // An accept's kept row prints it.
      ...(finding.isSecurity ? {} : publishableClaim(finding)),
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

// The findings the accepts in force must cover.
const settledFindings = ({
  findings,
  kept,
}: z.infer<typeof stoppingFileSchema>): StoppingFinding[] => kept ?? findings;

/**
 * Empties the stopping file as any park on no finding does, but leaves the
 * accepted park it holds in force.
 */
export const keepAcceptedPark = (context: AcceptContext): void => {
  const stopping = readStopping(context);

  if (stopping === undefined) return;

  context.effects.writeFile(
    stoppingFile(context.mainRoot, context.pr),
    `${JSON.stringify({...stopping, findings: [], kept: settledFindings(stopping)}, null, 2)}\n`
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

  const impactOf = recordedImpacts(context, head);

  return parsed.data.accepted.map(({at, finding, reason}) => {
    const impact = finding.impact ?? impactOf(finding);

    return {
      at,
      finding,
      head,
      ...(impact === undefined ? {} : {impact}),
      reason,
    };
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

/**
 * Whether two findings name the same file and summary. One that names no file,
 * or states nothing, also needs the id: the rest does not say which defect it is.
 */
export const isSameContent = (
  one: Pick<Finding, 'file' | 'id' | 'summary'>,
  other: Pick<Finding, 'file' | 'id' | 'summary'>
): boolean =>
  one.file === other.file &&
  one.summary === other.summary &&
  ((one.file !== '' && one.summary !== '') || one.id === other.id);

// The accept that settles a finding, by the rule `isAcceptedFinding` states.
export const matchingAccept = (
  accepts: readonly Acceptance[],
  raised: Finding
): Acceptance | undefined =>
  accepts.find((accept) => {
    const {finding} = accept;
    const isEchoed =
      !raised.isSecurity &&
      raised.isFlaggedSecurity !== true &&
      acceptKey(accept) === raised.id;
    const isSameProse =
      raised.file !== '' && isSameProseDefect(finding.summary, raised.summary);

    return (
      (isSameContent(finding, raised) ||
        (finding.file === raised.file && (isEchoed || isSameProse))) &&
      isWithinSeverity(raised, finding)
    );
  });

/**
 * Whether one of `accepts` settles `finding`, at a severity no lower than the
 * finding's now, so a raise is put to the person again. It matches the key a
 * review echoed on the same file, never for a security finding, or else the
 * same file and summary; a prose finding also by the text it quotes
 * (`isSameProseDefect`). A carried finding keeps its summary, and a review that
 * raises the defect again may give it another id, which counts only where
 * `isSameContent` asks for it.
 */
export const isAcceptedFinding = (
  accepts: readonly Acceptance[],
  finding: Finding
): boolean => matchingAccept(accepts, finding) !== undefined;

/** Whether the park the PR's stopping file holds cut short no stage an accept still owes; see `AuditState`. */
export const didParkRunEveryStage = (context: AcceptContext): boolean =>
  readStopping(context)?.isEveryStageRun === true;

// The stopping file names no route, so only the head's record says a `--loop`
// run parked. An accepted park's rerun reads that record through the current
// schema, which rejects the `loop` route, so accepting the stopping findings
// would drop the rest.
const isLoopParkHead = (context: AcceptContext, head: string): boolean =>
  isLoopRecord(
    parseJson(
      context.effects.readFile(
        path.join(recordDirectory(context.mainRoot), `record-${head}.json`)
      ) ?? ''
    )
  );

/**
 * Empties a `--loop` park at `head`. A publish calls it before it writes over
 * the record, which is all that names the park as one.
 */
export const dropLoopPark = (context: AcceptContext, head: string): void => {
  const stopping = readStopping(context);

  if (stopping?.head !== head || !isLoopParkHead(context, head)) return;

  writeStopping(
    context,
    {base: stopping.base, head, isEveryStageRun: false},
    []
  );
};

/**
 * The accept of each finding the park at `head` listed, a conflict park's too;
 * undefined unless a person accepted every one. It lifts the stop
 * (`stop-rule.ts`); only `acceptedPark` says whether the park is settled.
 */
export const acceptsOfEveryFinding = (
  context: AcceptContext & {base: string},
  head: string
): Acceptance[] | undefined => {
  const stopping = readStopping(context);

  if (
    stopping?.head !== head ||
    stopping.base !== context.base ||
    settledFindings(stopping).length === 0 ||
    isLoopParkHead(context, head)
  ) {
    return undefined;
  }

  const accepts = readAccepts(context, head);
  const cleared = settledFindings(stopping).map((finding) =>
    accepts.findLast((accept) => isSameFinding(accept.finding, finding))
  );

  return cleared.every((accept) => accept !== undefined) ? cleared : undefined;
};

/**
 * The accepts that settle `head`'s park: defined only when the PR's stopping
 * file holds the findings of a park at this head, reviewed from this merge
 * base, and a person accepted every one of them. A moved base changes the diff, which nobody
 * reviewed. A requirement-conflict park offered only its conflicts, so
 * accepting them settles nothing here: the whole flow runs again, the accepts
 * settle the conflicts it meets, and every other finding is still fixed or
 * parks. A `--loop` park is never settled: the whole flow runs again.
 */
export const acceptedPark = (
  context: AcceptContext & {base: string},
  head: string
): Acceptance[] | undefined =>
  readStopping(context)?.isConflictPark === true ?
    undefined
  : acceptsOfEveryFinding(context, head);

/**
 * Every accept recorded on another head of this PR, as rulings for the
 * brief: on a new head a person's accept binds the judging steps but clears
 * nothing by itself. A security accept binds nothing there: `acceptRulings`
 * drops it.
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
    .flatMap((other) => readAccepts(context, other));
};

/**
 * The accepts as ruling lines in the brief. A security accept has none: every
 * audit child reads the brief, and what the children report reaches the
 * public summary, but a diverted finding's location, summary and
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
