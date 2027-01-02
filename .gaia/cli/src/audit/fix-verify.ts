/**
 * The pinned verifier's check on the fixer's latest result, with the one
 * continuation a refusal earns.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import {undeclaredUntracked} from './fix-declared.js';
import {findingClass} from './fix-entry.js';
import {continueFixer} from './fix-fixer.js';
import type {FixSession} from './fix-session.js';
import {readJson, readResult} from './fix-session.js';
import {runBoundedAsync} from './gate.js';
import {timeStep} from './progress-file.js';
import {isWeakTest, logEvent} from './state.js';
import {isRecord, stringOrEmpty} from './step-helpers.js';

/** The verifier's kinds that mean a test or an assertion was lost. */
const lostTestKinds = [
  'assertion-removed',
  'test-deleted',
  'weak-test-lost',
] as const;

const lostTestNotes = {
  'assertion-removed': 'it removed a test assertion',
  'test-deleted': 'it deleted a test',
  'weak-test-lost':
    'it lost, stopped or changed a test it may not, or left the file unreadable',
} satisfies Record<(typeof lostTestKinds)[number], string>;

// What the verifier reports of a file that is not the weak test's own.
const otherLostKinds = [...lostTestKinds, 'test-disabled'] as const;

const VERIFIER_TIMEOUT_SECONDS = 600;

/**
 * Runs the pinned verifier's check on the fixer's latest result. A refusal
 * that lost a test or an assertion is recorded for the summary.
 */
const verify = async (
  session: FixSession,
  alsoDeclared: readonly string[]
): Promise<{errors: string[]; isPassing: boolean}> => {
  const raw = readJson(session, session.resultFile);

  if (!isRecord(raw)) {
    return {
      errors: ['missing-result: the fixer wrote no result file'],
      isPassing: false,
    };
  }

  session.context.effects.writeFile(
    session.resultFile,
    `${JSON.stringify({...raw, attempt: session.attempts, round: session.round})}\n`
  );

  // While its one retry is unspent, the verifier refuses an undeclared new file,
  // so the fixer can declare its own. One still undeclared after that may be a
  // person's, so from then on the gate judges it, not the verifier.
  const extraDeclared =
    session.hasUsedVerifierRetry ?
      [...alsoDeclared, ...undeclaredUntracked(session)]
    : alsoDeclared;
  const out = path.join(session.folder, `verifier-${session.attempts}.json`);
  const args = [
    session.verifierScript,
    'check',
    '--root',
    session.context.root,
    '--round',
    String(session.round),
    '--attempt',
    String(session.attempts),
    '--dispositions',
    session.dispositionsFile,
    '--dispositions-sha',
    session.dispositionsSha,
    '--baseline',
    session.baselineFile,
    '--baseline-sha',
    session.baselineSha,
    '--result',
    session.resultFile,
    '--out',
    out,
  ];

  if (extraDeclared.length > 0) {
    const extraFile = path.join(
      session.folder,
      `extra-${session.attempts}.paths`
    );

    session.context.effects.writeFile(
      extraFile,
      `${extraDeclared.join('\n')}\n`
    );
    args.push('--extra-declared', extraFile);
  }

  const check = await timeStep(session.context, 'Fix verifier', async () =>
    runBoundedAsync(session.context, VERIFIER_TIMEOUT_SECONDS, [
      'bash',
      ...args,
    ])
  );
  const report = readJson(session, out);
  const errors = (
    isRecord(report) && Array.isArray(report.errors) ?
      report.errors
    : [])
    .filter(isRecord)
    .map(
      (error) => `${stringOrEmpty(error.kind)}: ${stringOrEmpty(error.detail)}`
    );

  if (check.exitCode !== 0 && errors.length === 0) {
    errors.push(
      `verifier exit ${check.exitCode}: ${check.stderr.trim().slice(-300)}`
    );
  }

  // The detail names the test, which can be a diverted finding's. The retry
  // can pass, so the note says an attempt was refused, not the round.
  for (const kind of lostTestKinds) {
    const note = `A fix attempt in round ${session.round} was refused: ${lostTestNotes[kind]}.`;

    if (
      errors.some((error) => error.startsWith(`${kind}:`)) &&
      !session.context.state.tests.includes(note)
    ) {
      session.context.state.tests.push(note);
    }
  }

  logEvent(session.context, {
    attempt: session.attempts,
    errors: errors.slice(0, 5).join(' | '),
    isPassing: check.exitCode === 0,
    kind: 'verify',
    round: session.round,
  });

  return {errors, isPassing: check.exitCode === 0};
};

const errorNames = (error: string, kind: string, file: string): boolean =>
  error === `${kind}: ${file}` || error.startsWith(`${kind}: ${file}: `);

// The weak-test findings whose fix lost a test: in the weak test's own file, or
// in another file the fixer says that fix changed.
const lostWeakTests = (
  session: FixSession,
  errors: readonly string[]
): string[] => {
  const entries = readResult(session)?.entries ?? [];

  return session.targets
    .filter((target) => {
      const changed =
        entries.find((entry) => entry.findingClass === findingClass(target))
          ?.changedPaths ?? [];

      return (
        isWeakTest(target) &&
        errors.some(
          (error) =>
            errorNames(error, 'weak-test-lost', target.file) ||
            otherLostKinds.some((kind) =>
              changed.some((file) => errorNames(error, kind, file))
            )
        )
      );
    })
    .map(({id}) => id);
};

/**
 * Verifies, giving the fixer its one verifier continuation per fix on a
 * refusal, with `dropped` naming any fixes a drop reverted; a refusal past it
 * abandons the fix. When a weak test's fix lost a test, it names that finding,
 * so the round can run again without it.
 */
export const verifyWithRetry = async (
  session: FixSession,
  extraDeclared: readonly string[],
  dropped = ''
): Promise<void> => {
  let verdict = await verify(session, extraDeclared);

  if (verdict.isPassing) return;

  if (!session.hasUsedVerifierRetry) {
    session.hasUsedVerifierRetry = true;
    await continueFixer(session, 'fixer-verifier', {
      DROPPED: dropped,
      ERRORS: verdict.errors.join('\n'),
    });
    verdict = await verify(session, extraDeclared);

    if (verdict.isPassing) return;
  }

  const message = `verifier: ${verdict.errors.slice(0, 3).join('; ')}`;
  const findingIds = lostWeakTests(session, verdict.errors);

  throw findingIds.length > 0 ?
      new FixAbandoned(
        message,
        'a fix for a weak test lost, stopped or changed a test it may not, removed an assertion or left the file unreadable',
        {findingIds, kind: 'undone-fix'}
      )
    : new FixAbandoned(message, 'the fix verifier refused it');
};
