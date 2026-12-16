/**
 * Records the replay tapes from the measured runs. For every re-run, each
 * scope rule's world is built in a temporary folder: the pull request's
 * earlier records, written the way the driver writes them today, a checkout
 * of the run's head, and the machinery at the given revision.
 * Records from before the tier plan existed lack the fields it reads, so
 * real ones would plan every run full; synthesized ones let the replay ask
 * what today's plan would do with that history. They carry no standing
 * findings. Given the runs that raised a security finding, each leaves the
 * security-seen marker and is not marked reviewed, as the driver does; with
 * none, every run is recorded as if no security finding was raised, which is
 * how the committed tapes are built.
 */
import {z} from 'zod';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {realEffects} from '../audit/effects.js';
import {writeRecord} from '../audit/publish.js';
import type {AuditRecord} from '../audit/record.js';
import {recordDirectory} from '../audit/record.js';
import {
  generatedAttributeArguments,
  parseGeneratedPaths,
  SCOPE_ATTRIBUTES,
  scopeDiffArguments,
  showsBinary,
} from '../audit/review-scope.js';
import {runRoute} from '../audit/run-route.js';
import {markSecuritySeen} from '../audit/security-seen.js';
import {recordRoutes} from '../audit/state.js';
import type {NarrowPlan} from '../audit/tier.js';
import {execGaiaGit, execGaiaGitRaw} from '../util/git-env.js';
import {scopeRules, scopeRuleSeeds} from './replay.js';
import type {ScopeRule} from './replay.js';
import {
  contentDigest,
  MACHINERY_DIGESTS_FILE,
  machineryCallFiles,
  planReplayRun,
  recordingEffects,
  REPLAY_DRIVER,
  REPLAY_ROOTS,
} from './tape.js';
import type {LineRange, RunTape, Tape} from './tape.js';

/** One archived audit run, as the measurement table holds it. */
export const measuredRunSchema = z
  .object({
    base: z.string(),
    end: z.string(),
    // A fix outcome the driver writes once a fix ends; any other spelling,
    // or a commit with no head, fails the parse rather than reading as no
    // commit.
    fixes: z.array(
      z.discriminatedUnion('outcome', [
        z.object({head: z.string(), outcome: z.literal('committed')}),
        z.object({
          head: z.string().optional(),
          outcome: z.literal('nothing to commit'),
        }),
      ])
    ),
    head: z.string(),
    n: z.number().int().positive(),
    pr: z.number().int().positive(),
    route: z.array(z.literal(recordRoutes)),
    run: z.string(),
    // The live driver's tier: only a local run table holds it, since beside
    // a tier replayed with no security history it shows which pull requests
    // that history forced full.
    tier: z.array(z.array(z.unknown())).optional(),
    verdict: z.literal(['clean', 'parked']),
  })
  .transform((run) => ({
    ...run,
    lastFixHead: run.fixes.findLast((fix) => fix.outcome === 'committed')?.head,
    // A loop run narrows only from a loop seed, so it never replays as a
    // specialist one.
    route: runRoute({
      isLoop: run.route.includes('loop'),
      isSpecialist: run.route.includes('specialist'),
    }),
  }));

type MeasuredRun = z.infer<typeof measuredRunSchema>;

// The measurement tables spell the flag as a JSON boolean or as Python's
// text; any other spelling fails the parse rather than reading as false.
const measuredFindingSchema = z.object({
  run: z.string(),
  security: z.union([z.boolean(), z.literal(['True', 'False'])]),
});

/** The runs that raised a security finding, from a findings table. */
export const securityRunsOf = (findings: unknown): Set<string> =>
  new Set(
    z
      .array(measuredFindingSchema)
      .parse(findings)
      .filter(
        (finding) => finding.security === true || finding.security === 'True'
      )
      .map((finding) => finding.run)
  );

const synthesizedRecord = (
  run: MeasuredRun,
  {hasSecurity, rule}: {hasSecurity: boolean; rule: ScopeRule}
): AuditRecord => ({
  audit_folder: REPLAY_ROOTS.run,
  base: run.base,
  driver: REPLAY_DRIVER,
  findings: [],
  // The head the run's last committed fix left, or the run's own head.
  head: run.lastFixHead ?? run.head,
  pr: run.pr,
  reason: run.verdict,
  reviewed: !hasSecurity,
  reviewed_head: scopeRuleSeeds[rule](run),
  route: run.route,
  route_reason: 'replayed',
  schema: 1,
  tier: 'full',
  verdict: run.verdict,
  written_at: new Date(run.end).toISOString(),
});

const NEW_SIDE_HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/**
 * The new-side lines of each path a delta plan's scoped review shows, from
 * the same diff the driver writes into the review's scope. A file the
 * driver lists as generated, by name only, is given no lines. Undefined when
 * a file it shows reads as binary: the driver then widens the review to the
 * whole branch.
 */
const scopeRanges = (
  {attributesFile, root}: {attributesFile: string; root: string},
  plan: NarrowPlan,
  {base, head}: {base: string; head: string}
): Record<string, LineRange[]> | undefined => {
  const generated = parseGeneratedPaths(
    execGaiaGitRaw(generatedAttributeArguments(base, plan.paths), root)
  );
  const diffs = plan.paths.map((file) => ({
    diff: execGaiaGitRaw(
      scopeDiffArguments({
        attributesFile,
        from: plan.ancestor,
        paths: [file],
        to: head,
      }),
      root
    ),
    file,
  }));

  if (diffs.some(({diff, file}) => !generated.has(file) && showsBinary(diff))) {
    return undefined;
  }

  return Object.fromEntries(
    diffs.map(({diff, file}) => [
      file,
      generated.has(file) ?
        []
      : diff.split('\n').flatMap((line): LineRange[] => {
          const match = NEW_SIDE_HUNK.exec(line);

          if (match === null) return [];

          const first = Number(match[1]);
          const count = match[2] === undefined ? 1 : Number(match[2]);

          return [[first, first + Math.max(count, 1) - 1]];
        }),
    ])
  );
};

const recordTape = (
  run: MeasuredRun,
  earlier: readonly MeasuredRun[],
  {
    attributesFile,
    machinery,
    root,
    rule,
    scripts,
    securityRuns,
  }: {
    attributesFile: string;
    machinery: string;
    root: string;
    rule: ScopeRule;
    scripts: Set<string>;
    securityRuns: ReadonlySet<string>;
  }
): Tape => {
  const world = mkdtempSync(path.join(tmpdir(), 'audit-floor-world-'));

  try {
    const main = path.join(world, 'main');
    const runFolder = path.join(world, 'run');

    mkdirSync(recordDirectory(main), {recursive: true});
    mkdirSync(runFolder, {recursive: true});

    for (const prior of earlier) {
      const hasSecurity = securityRuns.has(prior.run);

      writeRecord(
        realEffects,
        main,
        synthesizedRecord(prior, {hasSecurity, rule})
      );

      if (hasSecurity) {
        markSecuritySeen({effects: realEffects, mainRoot: main, pr: run.pr});
      }
    }

    const realRoots: [string, string][] = [
      [REPLAY_ROOTS.machinery, machinery],
      [REPLAY_ROOTS.main, main],
      [REPLAY_ROOTS.root, root],
      [REPLAY_ROOTS.run, runFolder],
    ];
    const toReal = (text: string): string =>
      realRoots.reduce(
        (mapped, [replayRoot, realRoot]) =>
          mapped.replaceAll(replayRoot, realRoot),
        text
      );
    const tape: Tape = {calls: {}, reads: {}};
    const plan = planReplayRun(
      run,
      recordingEffects(realEffects, toReal, {scripts, tape})
    );

    if (plan.tier === 'delta') {
      const ranges = scopeRanges({attributesFile, root}, plan, run);

      tape.hunks =
        ranges === undefined ?
          {ancestor: plan.ancestor, isWidened: true, ranges: {}}
        : {ancestor: plan.ancestor, ranges};
    }

    return tape;
  } finally {
    rmSync(world, {force: true, recursive: true});
  }
};

/**
 * Writes `<pr>-<n>.json.gz` for every re-run in `runs`, and `machinery.json`,
 * the digests of the machinery its calls stand for, into `out`, from the
 * checkout at `repository`, which must hold every run's head and base. Given
 * `securityRuns`, the tapes carry the real security history, and the live
 * driver's tier where `runs` holds it, and are for local use only.
 */
export const recordTapes = ({
  machinery,
  out,
  repository,
  runs,
  securityRuns,
}: {
  machinery: string;
  out: string;
  repository: string;
  runs: unknown;
  securityRuns?: ReadonlySet<string>;
}): void => {
  const measured = z.array(measuredRunSchema).parse(runs);
  const scratch = mkdtempSync(path.join(tmpdir(), 'audit-floor-tapes-'));

  try {
    const root = path.join(scratch, 'root');
    const machineryRoot = path.join(scratch, 'machinery');
    const attributesFile = path.join(scratch, 'scope-attributes');
    const machinerySha = execGaiaGit(
      ['rev-parse', `${machinery}^{commit}`],
      repository
    );

    for (const clone of [root, machineryRoot]) {
      execGaiaGit(
        ['clone', '-q', '--shared', '--no-checkout', '.', clone],
        repository
      );
    }

    execGaiaGit(['checkout', '-q', '--detach', machinerySha], machineryRoot);
    writeFileSync(attributesFile, SCOPE_ATTRIBUTES);
    mkdirSync(out, {recursive: true});

    const runsByPr = new Map<number, MeasuredRun[]>();

    for (const run of measured.toSorted(
      (first, second) => first.n - second.n
    )) {
      runsByPr.set(run.pr, [...(runsByPr.get(run.pr) ?? []), run]);
    }

    const tapes: RunTape[] = [];
    const scripts = new Set<string>();
    const reruns = [...runsByPr.values()]
      .flatMap((pullRequestRuns) =>
        pullRequestRuns.map((run, index) => ({
          earlier: pullRequestRuns.slice(0, index),
          run,
        }))
      )
      .filter(({run}) => run.n > 1);

    for (const {earlier, run} of reruns) {
      execGaiaGit(['checkout', '-q', '--detach', '-f', run.head], root);

      const [recordedTier] = run.tier?.[0] ?? [];
      const tape: RunTape = {
        base: run.base,
        head: run.head,
        n: run.n,
        pr: run.pr,
        route: run.route,
        ...(securityRuns !== undefined && typeof recordedTier === 'string' ?
          {recordedTier}
        : {}),
        rules: Object.fromEntries(
          scopeRules.map((rule) => [
            rule,
            recordTape(run, earlier, {
              attributesFile,
              machinery: machineryRoot,
              root,
              rule,
              scripts,
              securityRuns: securityRuns ?? new Set(),
            }),
          ])
        ),
        run: run.run,
      };

      tapes.push(tape);
      writeFileSync(
        path.join(out, `${run.pr}-${run.n}.json.gz`),
        gzipSync(`${JSON.stringify(tape)}\n`)
      );
    }

    const showAtMachinery = (file: string): string | undefined => {
      const object = `${machinerySha}:${file}`;

      try {
        execGaiaGit(['cat-file', '-e', object], repository);
      } catch {
        return undefined;
      }

      return execGaiaGitRaw(['show', object], repository);
    };
    const files = Object.fromEntries(
      machineryCallFiles(tapes, showAtMachinery('.gaia/packages.json')).map(
        (file) => {
          const content = showAtMachinery(file);

          return [file, content === undefined ? null : contentDigest(content)];
        }
      )
    );

    const scriptList = [...scripts];
    const sortedScripts = scriptList.toSorted((first, second) =>
      first.localeCompare(second)
    );

    writeFileSync(
      path.join(out, MACHINERY_DIGESTS_FILE),
      `${JSON.stringify(
        {files, revision: machinerySha, scripts: sortedScripts},
        undefined,
        2
      )}\n`
    );
  } finally {
    rmSync(scratch, {force: true, recursive: true});
  }
};
