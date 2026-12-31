/**
 * A tape is every answer the tier plan received while it planned one recorded
 * audit run: each process it ran and each file it read. Replaying a tape runs
 * the current `planTier` against the world that run saw, with no git history
 * and no model call. A question the tape never answered is reported, never
 * guessed: it means the plan now asks something the recorded runs cannot say.
 */
import {z} from 'zod';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {recordDirectory} from '../audit/record.js';
import {runRoutes} from '../audit/run-route.js';
import {securityRecordName} from '../audit/security-record.js';
import {securitySeenName} from '../audit/security-seen.js';
import type {FlowContext} from '../audit/state.js';
import {parseJson} from '../audit/step-helpers.js';
import {planTier} from '../audit/tier.js';
import type {RunRoute, TierPlan} from '../audit/tier.js';
import type {ProcessResult} from '../util/run-process.js';

/** The fixed paths a replayed run's context names; a recording maps them to real ones. */
export const REPLAY_ROOTS = {
  machinery: '/replay/machinery',
  main: '/replay/main',
  root: '/replay/root',
  run: '/replay/run',
} as const;

/** The bundle path every recorded and replayed record names as its driver. */
export const REPLAY_DRIVER = `${REPLAY_ROOTS.main}/.gaia/cli/gaia`;

const processResultSchema = z.object({
  exitCode: z.number(),
  stderr: z.string(),
  stdout: z.string(),
});

/** A first and last line, both inclusive, on the reviewed side of a diff. */
const lineRangeSchema = z.tuple([z.number().int(), z.number().int()]);

export type LineRange = z.infer<typeof lineRangeSchema>;

/**
 * The lines of each path one review scoped to the changes since `from` shows, at
 * the head it read, or `isWidened` when the driver reviewed the whole branch
 * instead.
 */
const reviewScopeSchema = z.object({
  from: z.string(),
  isWidened: z.boolean().optional(),
  ranges: z.record(z.string(), z.array(lineRangeSchema)),
});

export type ReviewScopeTape = z.infer<typeof reviewScopeSchema>;

const tapeSchema = z.object({
  calls: z.record(z.string(), processResultSchema),
  reads: z.record(z.string(), z.string().nullable()),
  /**
   * For a run the recording planned delta: what its first review shows, what
   * the specialist review it escalated to shows, and, when an earlier run left
   * a head to narrow from, what its pull request review shows.
   */
  scopes: z
    .object({
      escalated: reviewScopeSchema.optional(),
      prReview: reviewScopeSchema.optional(),
      review: reviewScopeSchema,
    })
    .optional(),
});

export type Tape = z.infer<typeof tapeSchema>;

/** One recorded re-run, taped once per scope rule. */
export const runTapeSchema = z.object({
  base: z.string(),
  head: z.string(),
  /** A default run that went on to a specialist review. */
  isEscalated: z.boolean(),
  n: z.number().int().min(2),
  pr: z.number().int().positive(),
  /** The head the run's pull request review read, when it ran one. */
  prReviewHead: z.string().optional(),
  /**
   * The tier the live driver chose for this run, recorded only in tapes with
   * the real security history: beside a replayed tier it shows which pull
   * requests that history forced full.
   */
  recordedTier: z.string().optional(),
  /** The audit the run was asked for. */
  route: z.literal(runRoutes),
  rules: z.record(z.string(), tapeSchema),
  run: z.string(),
});

export type RunTape = z.infer<typeof runTapeSchema>;

/**
 * The `route_reason` the recording gives an escalated run that stopped before
 * its specialist review finished: unreviewed. The reason does not tell whether
 * the run raised a security finding. A tape recorded with the real security
 * history carries the pull request's security-seen marker when an earlier run
 * raised one, without saying which run. Committed tapes never carry it.
 */
export const UNFINISHED_ESCALATION =
  'replayed: the specialist review never finished';

// Only the fields read here, so a record in an older or newer shape than the
// driver writes today still shows that its run was left unreviewed.
const reviewedRecordSchema = z.looseObject({
  reviewed: z.boolean(),
  route_reason: z.unknown().optional(),
});

const unreviewedRecord = (
  file: string,
  content: null | string
): string | undefined => {
  const parsed = reviewedRecordSchema.safeParse(parseJson(content ?? ''));

  if (!parsed.success) return `an unreadable record at ${file}`;

  const {reviewed, route_reason: routeReason} = parsed.data;

  return reviewed || routeReason === UNFINISHED_ESCALATION ?
      undefined
    : `an unreviewed record at ${file}`;
};

/**
 * What in `tape` shows, or could hide, that its pull request raised a security
 * finding: the security-seen marker or security record named anywhere, an
 * earlier record left unreviewed for no other recorded reason
 * (`UNFINISHED_ESCALATION`), a record that does not say, or the live driver's
 * tier. Committed tapes must have none.
 */
export const securityTraces = (tape: RunTape): string[] => {
  const text = JSON.stringify(tape);
  const names = [securitySeenName(tape.pr), securityRecordName(tape.pr)];
  const records = `${recordDirectory(REPLAY_ROOTS.main)}/record-`;
  const unreviewed = Object.values(tape.rules).flatMap((ruleTape) =>
    Object.entries(ruleTape.reads)
      .filter(([file]) => file.startsWith(records))
      .flatMap(([file, content]) => unreviewedRecord(file, content) ?? [])
  );

  return [
    ...names.filter((name) => text.includes(name)),
    ...unreviewed,
    ...(tape.recordedTier === undefined ? [] : ["the live driver's tier"]),
  ];
};

// The files the taped machinery calls read beyond the scripts they name:
// autonomy-lib.sh's protected set, the package registry that grows it, and
// the libraries it sources. Chosen by hand, so a new input those scripts read
// must be added here. Each registered package's descriptor is derived from the
// registry by `packageDescriptorFiles`.
const machineryCallInputs = [
  '.claude/hooks/lib/gaia-packages.sh',
  '.claude/hooks/lib/safe-read.sh',
  '.gaia/autonomy-protected-paths.json',
  '.gaia/packages.json',
  '.gaia/scripts/main-root-lib.sh',
];

const registrySchema = z.array(z.object({path: z.string()}));

/**
 * The descriptor each package in `registry`, the `.gaia/packages.json` text,
 * has `gaia_packages_load` read, as gaia-packages.sh resolves it: an absent
 * registry is the built-in `apps/web` one, and a package at `.` keeps its
 * descriptor at the root. A registry that does not parse as an array of
 * `path` entries names none: the loader rejects it, and the registry's own
 * digest stands for it.
 */
export const packageDescriptorFiles = (
  registry: string | undefined
): string[] => {
  const packages =
    registry === undefined ?
      [{path: 'apps/web'}]
    : (registrySchema.safeParse(parseJson(registry)).data ?? []);

  return packages.map(({path: packagePath}) =>
    packagePath === '.' ? 'gaia.package.json' : (
      `${packagePath}/gaia.package.json`
    )
  );
};

/**
 * The machinery files whose content the tapes' recorded calls stand for: the
 * scripts the calls name and the files those scripts read, with the package
 * descriptors `registry` (the machinery's `.gaia/packages.json` text, or
 * undefined where it has none) registers. A replay answers machinery reads
 * from the checkout, but a call's answer is the one taped, so after a change
 * to any of these the taped answers can lag the scripts until the tapes are
 * recorded again.
 */
export const machineryCallFiles = (
  tapes: readonly RunTape[],
  registry: string | undefined
): string[] => {
  const prefix = `${REPLAY_ROOTS.machinery}/`;
  const named = tapes.flatMap((tape) =>
    Object.values(tape.rules).flatMap((ruleTape) =>
      Object.keys(ruleTape.calls).flatMap((key) =>
        z
          .array(z.string())
          .parse(JSON.parse(key))
          .filter((argument) => argument.startsWith(prefix))
          .map((argument) => argument.slice(prefix.length))
      )
    )
  );

  // Bound to a variable before sorting: canonical/no-use-extend-native does
  // not recognize `toSorted` on an inline array-spread expression.
  const files = [
    ...new Set([
      ...named,
      ...machineryCallInputs,
      ...packageDescriptorFiles(registry),
    ]),
  ];

  return files.toSorted((first, second) => first.localeCompare(second));
};

/** A file's content digest, as the machinery digest file records it. */
export const contentDigest = (content: Buffer | string): string =>
  createHash('sha256').update(content).digest('hex');

/** How every tape's file name ends. */
export const TAPE_SUFFIX = '.json.gz';

/** The file beside the tapes that records the machinery digests. */
export const MACHINERY_DIGESTS_FILE = 'machinery.json';

/**
 * Each machinery call file's digest, or null where the revision lacks it, and
 * the digest of every inline `bash -c` script the tier plan ran while
 * recording, which the tape keys leave out.
 */
export const machineryDigestsSchema = z.object({
  files: z.record(z.string(), z.string().nullable()),
  revision: z.string(),
  scripts: z.array(z.string()),
});

export type MachineryDigests = z.infer<typeof machineryDigestsSchema>;

/**
 * The key a call is taped under. A `bash -c` script's own text is left out:
 * it is driver source, so an edit to its wording would otherwise orphan every
 * tape, and the recorded answer stands for the script as it ran then. Its
 * digest goes to the machinery digests instead, so the local replay reports
 * the edit.
 */
const callKey = (command: string, args: readonly string[]): string =>
  JSON.stringify(
    command === 'bash' && args[0] === '-c' ?
      [command, '-c', ...args.slice(2)]
    : [command, ...args]
  );

/** Adds the digest of a `bash -c` call's script to `scripts`. */
const noteInlineScript = (
  scripts: Set<string> | undefined,
  command: string,
  args: readonly string[]
): void => {
  const [flag, script] = args;

  if (command === 'bash' && flag === '-c' && script !== undefined) {
    scripts?.add(contentDigest(script));
  }
};

/**
 * The tier plan for one recorded run, asked in the replay roots with `effects`
 * answering every question; recording and replaying both plan through here.
 */
export const planReplayRun = (
  {base, pr, route}: {base: string; pr: number; route: RunRoute},
  effects: Effects
): TierPlan =>
  planTier(
    {
      auditFolder: REPLAY_ROOTS.run,
      base,
      effects,
      machineryRoot: REPLAY_ROOTS.machinery,
      mainRoot: REPLAY_ROOTS.main,
      pr,
      root: REPLAY_ROOTS.root,
      runFolder: REPLAY_ROOTS.run,
    } as unknown as FlowContext,
    {driver: REPLAY_DRIVER, route}
  );

const refuse = (name: string): never => {
  throw new Error(`the tier plan is not expected to call ${name}`);
};

// The tier plan only reads; these let a stray event log or timer call pass
// without touching anything.
const ignore = (): undefined => undefined;

const INERT_EFFECTS: Omit<Effects, 'readFile' | 'run'> = {
  appendFile: ignore,
  exclusively: () => refuse('exclusively'),
  isGroupAlive: () => false,
  killGroup: () => refuse('killGroup'),
  mkdir: ignore,
  now: () => new Date('2026-12-15T00:00:00Z'),
  onSignal: () => ignore,
  runAsync: () => refuse('runAsync'),
  setTimer: () => ignore,
  spawnDetached: () => refuse('spawnDetached'),
  writeFile: () => refuse('writeFile'),
};

/**
 * Effects that answer from `real` with every replay root mapped by
 * `toReal`, write each answer to `tape` under its replay-root spelling, and
 * add each inline script's digest to `scripts`.
 */
export const recordingEffects = (
  real: Effects,
  toReal: (text: string) => string,
  {scripts, tape}: {scripts: Set<string>; tape: Tape}
): Effects => ({
  ...INERT_EFFECTS,
  readFile: (filePath) => {
    const text = real.readFile(toReal(filePath));

    tape.reads[filePath] = text ?? null;

    return text;
  },
  run: (command, args, options) => {
    const result = real.run(command, args.map(toReal), {
      ...options,
      ...(options?.cwd === undefined ? {} : {cwd: toReal(options.cwd)}),
    });

    tape.calls[callKey(command, args)] = result;
    noteInlineScript(scripts, command, args);

    return result;
  },
});

const UNANSWERED: ProcessResult = {
  exitCode: 128,
  stderr: 'not on the tape',
  stdout: '',
};

/**
 * Effects that answer from `tape`, and a machinery read from the `machinery`
 * checkout, adding each unanswered question to `missing` and each inline
 * script's digest to `scripts`.
 */
export const replayEffects = (
  tape: Tape,
  {
    machinery,
    missing,
    scripts,
  }: {machinery: string; missing: string[]; scripts?: Set<string>}
): Effects => ({
  ...INERT_EFFECTS,
  readFile: (filePath) => {
    // The machinery under test answers its own reads, so a change to a path
    // class or a prompt reaches the replay with no new recording.
    if (filePath.startsWith(`${REPLAY_ROOTS.machinery}/`)) {
      try {
        return readFileSync(
          path.join(
            machinery,
            filePath.slice(REPLAY_ROOTS.machinery.length + 1)
          ),
          'utf8'
        );
      } catch {
        return undefined;
      }
    }

    if (!Object.hasOwn(tape.reads, filePath)) {
      missing.push(`read ${filePath}`);

      return undefined;
    }

    return tape.reads[filePath] ?? undefined;
  },
  run: (command, args) => {
    const key = callKey(command, args);
    const answer = tape.calls[key];

    noteInlineScript(scripts, command, args);

    if (answer === undefined) {
      missing.push(`run ${key}`);

      return UNANSWERED;
    }

    return answer;
  },
});
