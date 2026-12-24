/**
 * Records the replay tapes from the measured runs. For every re-run, each
 * scope rule's world is built in a temporary folder: the pull request's
 * earlier records, written the way the driver writes them today, a checkout
 * of the run's head, and the machinery at the given revision.
 * Records from before the tier plan existed lack the fields it reads, so
 * real ones would plan every run full; synthesized ones let the replay ask
 * what today's plan would do with that history. Given the runs that raised a
 * security finding, each leaves the
 * security-seen marker and is not marked reviewed, as the driver does; with
 * none, every run is recorded as if no security finding was raised, which is
 * how the committed tapes are built. An escalated run that stopped before its
 * specialist review finished is not marked reviewed either way.
 */
import {z} from 'zod';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {realEffects} from '../audit/effects.js';
import type {Effects} from '../audit/effects.js';
import {CLI_BUNDLE_CHECK} from '../audit/machinery.js';
import {writeRecord} from '../audit/publish.js';
import type {AuditRecord} from '../audit/record.js';
import {recordDirectory} from '../audit/record.js';
import {SCOPE_ATTRIBUTES} from '../audit/review-scope.js';
import {markSecuritySeen} from '../audit/security-seen.js';
import {execGaiaGit, execGaiaGitRaw} from '../util/git-env.js';
import {reviewScopes} from './record-tapes-scope.js';
import {scopeRules, scopeRuleSeeds} from './replay.js';
import type {ScopeRule} from './replay.js';
import {measuredRunSchema, standingFindings} from './run-table.js';
import type {MeasuredRun} from './run-table.js';
import {assertStandingNames} from './standing-names.js';
import {
  contentDigest,
  MACHINERY_DIGESTS_FILE,
  machineryCallFiles,
  planReplayRun,
  recordingEffects,
  REPLAY_DRIVER,
  REPLAY_ROOTS,
  TAPE_SUFFIX,
  UNFINISHED_ESCALATION,
} from './tape.js';
import type {RunTape, Tape} from './tape.js';

const INSTALL_TIMEOUT_SECONDS = 300;

// The driver leaves such a run's reviewed head unset, so the next run cannot
// start from it.
const isUnfinishedEscalation = ({
  escalatedHead,
  request,
  route,
}: MeasuredRun): boolean =>
  request === 'default' &&
  route === 'specialist' &&
  escalatedHead === undefined;

// Every earlier run is written as a full one, so a run with no pull request
// review of its own leaves no `pr_reviewed_head`. The driver carries an earlier
// head through a narrow run, so it would narrow the next run's pull request
// review where the replay scores that review as whole.
const synthesizedRecord = (
  run: MeasuredRun,
  {hasSecurity, rule}: {hasSecurity: boolean; rule: ScopeRule}
): AuditRecord => ({
  audit_folder: REPLAY_ROOTS.run,
  base: run.base,
  driver: REPLAY_DRIVER,
  findings: standingFindings(run),
  // The head the run's last committed fix left, or the run's own head.
  head: run.lastFixHead ?? run.head,
  pr: run.pr,
  pr_reviewed: run.prReviewHead !== undefined,
  ...(run.prReviewHead === undefined ?
    {}
  : {pr_reviewed_head: run.prReviewHead}),
  reason: run.verdict,
  // A security finding in an unfinished escalation still shows, by its marker.
  ...(isUnfinishedEscalation(run) ?
    {reviewed: false, route_reason: UNFINISHED_ESCALATION}
  : {
      reviewed: !hasSecurity,
      reviewed_head: scopeRuleSeeds[rule](run),
      route_reason: 'replayed',
    }),
  route: run.route,
  schema: 1,
  tier: 'full',
  verdict: run.verdict,
  written_at: new Date(run.end).toISOString(),
});

/**
 * The real effects, with the CLI's packages installed in `root` before a
 * bundle check runs there: a clone has none, so every check would fail and be
 * taped as a stale bundle.
 */
const effectsWithPackages = (root: string): Effects => ({
  ...realEffects,
  run: (command, args, options) => {
    if (args.some((argument) => argument.endsWith(`/${CLI_BUNDLE_CHECK}`))) {
      const installed = realEffects.run(
        'pnpm',
        [
          '-C',
          root,
          '--filter',
          './.gaia/cli',
          'install',
          '--frozen-lockfile',
          '--ignore-scripts',
        ],
        {timeoutSeconds: INSTALL_TIMEOUT_SECONDS}
      );

      if (installed.exitCode !== 0) {
        throw new Error(
          `cannot install the packages the CLI bundle check needs: ${installed.stderr || installed.stdout}`
        );
      }
    }

    return realEffects.run(command, args, options);
  },
});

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

    // Every rule starts at the run's head: recording the pull request review's
    // scope moves the checkout.
    execGaiaGit(['checkout', '-q', '--detach', '-f', run.head], root);

    const tape: Tape = {calls: {}, reads: {}};
    const plan = planReplayRun(
      {base: run.base, pr: run.pr, route: run.request},
      recordingEffects(effectsWithPackages(root), toReal, {scripts, tape})
    );

    if (plan.tier === 'delta') {
      tape.scopes = reviewScopes({attributesFile, root}, plan, {
        hasSecurity: securityRuns.has(run.run),
        run,
      });
    }

    return tape;
  } finally {
    rmSync(world, {force: true, recursive: true});
  }
};

const isTapeSetFile = (name: string): boolean =>
  name.endsWith(TAPE_SUFFIX) || name === MACHINERY_DIGESTS_FILE;

/**
 * Replaces the tape set in `out` with one `<pr>-<n>.json.gz` for every re-run
 * in `runs`, and `machinery.json`, the digests of the machinery its calls
 * stand for, from the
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

    assertStandingNames(measured, repository);

    for (const clone of [root, machineryRoot]) {
      execGaiaGit(
        ['clone', '-q', '--shared', '--no-checkout', '.', clone],
        repository
      );
    }

    execGaiaGit(['checkout', '-q', '--detach', machinerySha], machineryRoot);
    writeFileSync(attributesFile, SCOPE_ATTRIBUTES);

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
      const [recordedTier] = run.tier?.[0] ?? [];
      const tape: RunTape = {
        base: run.base,
        head: run.head,
        isEscalated: run.escalatedHead !== undefined,
        n: run.n,
        pr: run.pr,
        ...(run.prReviewHead === undefined ?
          {}
        : {prReviewHead: run.prReviewHead}),
        ...(securityRuns !== undefined && typeof recordedTier === 'string' ?
          {recordedTier}
        : {}),
        route: run.request,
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

    // Written only now, with every tape in hand: a recording that fails part
    // way leaves the folder as it was, and one that ends leaves no tape the
    // run table no longer lists.
    mkdirSync(out, {recursive: true});

    for (const name of readdirSync(out).filter(isTapeSetFile)) {
      rmSync(path.join(out, name));
    }

    for (const tape of tapes) {
      writeFileSync(
        path.join(out, `${tape.pr}-${tape.n}${TAPE_SUFFIX}`),
        gzipSync(`${JSON.stringify(tape)}\n`)
      );
    }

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
