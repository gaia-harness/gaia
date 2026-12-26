/**
 * `gaia codify-tally` - the deterministic, TTL-bounded recurrence tally for the
 * policy-memory loop.
 *
 * Resolves the rolling 90-day merged-PR window via `gh`, extracts the findings
 * each PR's comments carry (every revision of the audit driver's summary
 * comment, or a legacy block on a PR merged before it), counts distinct PRs
 * per `finding_class` at any severity, drops classes a promoted rule already
 * covers or a decline
 * (committed store or legacy ledger) suppresses, and prints the candidate
 * list, the classes a decline suppresses (`team_declined`) and the classless
 * `unclassified` recurrence signal as JSON to stdout. An audit category that
 * names no root cause is only counted (`category_counts`). The
 * statusline refresher composes a nudge reason from `triggers` (or from
 * counts when no review snapshot exists); `/gaia-codify` re-runs this
 * to get the live list.
 *
 * No LLM, no drafting, no writes other than the one-time state-directory move
 * `resolveCodifyRoot` may do. The window read and the comment-history read are
 * the only network access, and they are non-fatal: a gh failure or a window
 * the paged read cannot finish yields an empty candidate list and
 * `gh_ok: false` rather than aborting the refresher.
 *
 * `audited_pr_count` and `class_inventory` give a review snapshot the full
 * denominator and vocabulary it needs; `triggers` names what changed against
 * the last completed review's snapshot (`.gaia/local/codify/reviewed.json`),
 * evaluated by `evaluateTriggers` (`triggers.ts`).
 */
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {readProjectFindingClassesChecked} from '../schemas/finding-class.js';
import {readReviewSnapshot} from '../schemas/review-snapshot.js';
import {structuredError} from '../stderr.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import type {TallyResult} from './compute-tally-types.js';
import {computeTally} from './compute-tally.js';
import {coveredClassesFromRules} from './covered-classes.js';
import {loadDeclineSources} from './decline-suppression.js';
import type {DeclineSources} from './decline-suppression.js';
import {TALLY_SCHEMA_VERSION} from './material-rise.js';
import {resolveCodifyRoot} from './state-dir.js';
import {fetchWindowPrs} from './tally-window-prs.js';
import {evaluateTriggers} from './triggers.js';
import type {CodifyTrigger} from './triggers.js';
import {WINDOW_DAYS} from './window.js';

const HELP_TEXT = `Usage: gaia codify-tally

  Tallies recurring Code Audit Team findings across the rolling 90-day
  merged-PR window and prints the candidate list as JSON. A class is a
  candidate when it recurs across >= 3 distinct PRs at any severity, no
  promoted rule covers it, and no decline suppresses it (a committed
  decline or a legacy machine-local one). A classless (unclassified) finding recurring the same way surfaces separately
  as the \`unclassified\` field instead of a candidate.

  Also emits audited_pr_count (the window's audited-PR denominator),
  category_counts (audit categories that name no root cause, never candidates),
  class_inventory (every uncovered, unsuppressed counted class,
  below-threshold included), team_declined (the at-threshold classes a
  decline suppresses, same shape as candidates), unclassified_window_count (the classless
  count below its signal threshold), tally_schema_version, and, against
  the last completed review's snapshot, snapshot_present /
  snapshot_reviewed_at / triggers.

  Network failures are non-fatal: gh errors yield an empty candidate list
  and gh_ok: false. A window the paged read cannot finish does the same,
  with a window_truncated error on stderr, since reading part of it as the
  whole would undercount every class.
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

/** The emitted tally JSON: the pure result plus the window-read fields. */
type EmittedTally = TallyResult & {
  gh_ok: boolean;
  snapshot_present: boolean;
  snapshot_reviewed_at: null | string;
  tally_schema_version: number;
  triggers: CodifyTrigger[];
};

type RunOptions = {
  cwd?: string;
  declines?: Pick<DeclineSources, 'check'>;
  now?: () => Date;
};

/**
 * The decline sources for one repository root, loaded once, or `null` when the
 * root cannot be resolved so the caller can fail closed. Load reports go to
 * stderr as structured errors.
 */
const openDeclineSources = (
  cwd: string,
  now: Date
): null | Pick<DeclineSources, 'check'> => {
  let repoRoot: string;

  try {
    repoRoot = resolveRepoRoot(cwd);
  } catch {
    return null;
  }

  const sources = loadDeclineSources({now, repoRoot, windowDays: WINDOW_DAYS});

  for (const report of sources.reports) {
    structuredError({...report, subcommand: 'codify-tally'});
  }

  return sources;
};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const [firstArgument] = argv;

  if (firstArgument !== undefined && HELP_TOKENS.has(firstArgument)) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const cwd = options.cwd ?? process.cwd();

  // Every file read below is relative to the root of the checkout, so a run from
  // a subfolder gives the same answer as one from the root. Outside a repository
  // the reads start from `cwd` and degrade on their own.
  let root = cwd;

  try {
    root = resolveCodifyRoot(cwd);
  } catch {
    // Not inside a repository.
  }

  // One clock read serves the window start and the decline lapse.
  const now = (options.now ?? (() => new Date()))();
  const declines = options.declines ?? openDeclineSources(cwd, now);

  const {ghOk, prs} = fetchWindowPrs(cwd, now);
  const covered = coveredClassesFromRules(path.join(root, '.claude', 'rules'));
  const {vocabulary} = readProjectFindingClassesChecked(root);

  const tallyResult = computeTally({
    coveredClass: (findingClass) => covered.has(findingClass),
    prs,
    // Fail closed: an unresolvable root keeps a class suppressed, so a
    // missing store never silently re-surfaces a decline.
    suppressedClass: (findingClass, currentPrCount, currentAuditedPrCount) => {
      if (declines === null) return true;

      return (
        declines.check(findingClass, currentPrCount, currentAuditedPrCount)
          .status === 'suppressed'
      );
    },
    vocabulary,
    windowDays: WINDOW_DAYS,
  });

  // Read the review snapshot unconditionally (not gated on `ghOk`), so a
  // malformed snapshot is always reported. A malformed snapshot reads as
  // absent for trigger purposes: trusting a corrupt file's counts would risk
  // a wrong comparison, and a missing one already falls back to the
  // count-based nudge text the statusline refresher composes when no
  // snapshot exists.
  const snapshotResult = readReviewSnapshot(root);

  if (snapshotResult.status === 'malformed') {
    structuredError({
      code: 'malformed_snapshot',
      message: snapshotResult.error,
      subcommand: 'codify-tally',
    });
  }

  const snapshot =
    snapshotResult.status === 'ok' ? snapshotResult.snapshot : null;

  // Triggers only evaluate against a real snapshot read on a successful
  // window read: a failed `gh` read yields an empty, non-authoritative
  // `prs`/`candidates`, so comparing it to the snapshot would report a false
  // "everything vanished" rather than staying silent until the window reads
  // again.
  const triggers: CodifyTrigger[] =
    ghOk && snapshot !== null ?
      evaluateTriggers({
        live: {
          auditedPrCount: tallyResult.audited_pr_count,
          candidates: tallyResult.candidates,
          tallySchemaVersion: TALLY_SCHEMA_VERSION,
          unclassified:
            tallyResult.unclassified === null ?
              null
            : {distinct_pr_count: tallyResult.unclassified.distinct_pr_count},
        },
        snapshot,
      })
    : [];

  // Emit `gh_ok` at the I/O boundary so a gh outage is distinguishable from an
  // all-clear. It stays off the pure `TallyResult`: the tally core cannot know
  // whether the window read succeeded. The read is non-fatal, so run() still
  // exits 0 in every case.
  const emitted: EmittedTally = {
    ...tallyResult,
    gh_ok: ghOk,
    snapshot_present: snapshot !== null,
    snapshot_reviewed_at: snapshot?.reviewed_at ?? null,
    tally_schema_version: TALLY_SCHEMA_VERSION,
    triggers,
  };

  process.stdout.write(`${JSON.stringify(emitted)}\n`);

  return EXIT_CODES.OK;
};
