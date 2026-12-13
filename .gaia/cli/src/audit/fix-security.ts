/**
 * The security test writer inside a fix: one writer per security behavior
 * the fixer declared, its own delta checked for lost tests, each written test
 * run, and a test still red after one code fix held out for the judge.
 */
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {FixAbandoned} from './fix-abandoned.js';
import {continueFixer} from './fix-fixer.js';
import type {FixSession, SecurityBehavior} from './fix-session.js';
import {
  readJson,
  restoreFromTree,
  verifyWithRetry,
  workingTreeId,
} from './fix-session.js';
import type {Writer} from './fix-writer.js';
import {callWriter, continueWriter, restartWriter} from './fix-writer.js';
import {runBoundedAsync} from './gate.js';
import {readPrompt} from './model.js';
import {addFindings} from './review.js';
import type {FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';
import {git, stringOrEmpty} from './step-helpers.js';

// The kinds the fixer prompt asks for (`.gaia/audit/prompts/fixer.md`).
const securityKinds: readonly string[] = ['access', 'forgery', 'secret'];

// The fixer writes `kind` freely and it can describe the hole; the tests
// notes reach the public PR comment, so only a known kind is named there.
const kindNote = (kind: string): string =>
  securityKinds.includes(kind) ? ` (${kind})` : '';

type WrittenTest = {
  behavior: string;
  file: string;
  reason: string;
  status: string;
  title: string;
};

// A browser suite or a bats file can take many minutes; a test past these is
// wedged and reads as red.
const SECURITY_TEST_TIMEOUT_SECONDS = 1800;
const WRITER_CHECK_TIMEOUT_SECONDS = 600;

const readReport = (session: FixSession, file: string): WrittenTest[] => {
  const raw = readJson(session, file);

  return (Array.isArray(raw) ? raw : [])
    .filter(
      (entry): entry is Record<string, unknown> =>
        entry !== null && typeof entry === 'object'
    )
    .map((entry) => ({
      behavior: stringOrEmpty(entry.behavior),
      file: stringOrEmpty(entry.file),
      reason: stringOrEmpty(entry.reason),
      status: stringOrEmpty(entry.status),
      title: stringOrEmpty(entry.title),
    }));
};

/**
 * The lost-test check alone on what changed since `snapshot`, literals
 * masked and with no license: a writer may never remove a test.
 */
const checkWriterDelta = async (
  session: FixSession,
  snapshot: string
): Promise<{errors: string; isPassing: boolean}> => {
  const result = await timeStage(session.context, 'Fix verifier', async () =>
    runBoundedAsync(session.context, WRITER_CHECK_TIMEOUT_SECONDS, [
      'bash',
      session.verifierScript,
      'check',
      '--root',
      session.context.root,
      '--writer-snapshot',
      snapshot,
    ])
  );

  return {
    errors: `${result.stderr}${result.stdout}`.trim(),
    isPassing: result.exitCode === 0,
  };
};

/** Puts back everything that changed since `snapshot`. */
const revertDelta = (session: FixSession, snapshot: string): void => {
  const now = workingTreeId(session, 'revert');
  // NUL-separated: git quotes a non-ASCII path in its line output, and a quoted
  // path restores nothing.
  const listed = git(
    session.context,
    ...gitZArgs('diff-tree', [
      '-r',
      '--name-only',
      '--no-renames',
      snapshot,
      now,
    ])
  );

  // A failed listing would read as nothing to revert.
  if (listed.exitCode !== 0) {
    throw new FixAbandoned(
      `revert: the listing failed: ${listed.stderr.trim().slice(-300)}`,
      'the edits to revert could not be listed'
    );
  }

  for (const file of splitZStream(listed.stdout)) {
    restoreFromTree(session, snapshot, file);
  }
};

/** The nearest folder at or above `file` that holds a package.json, with `file` relative to it. */
const owningPackage = (
  context: FlowContext,
  file: string
): {directory: string; relative: string} => {
  let directory = path.dirname(file);

  while (directory !== '.' && directory !== '/') {
    if (
      context.effects.readFile(
        path.join(context.root, directory, 'package.json')
      ) !== undefined
    ) {
      return {directory, relative: path.relative(directory, file)};
    }

    directory = path.dirname(directory);
  }

  return {directory: '.', relative: file};
};

/** Runs one written test by its path: bats, Playwright or vitest. */
const runSecurityTest = async (
  session: FixSession,
  file: string
): Promise<boolean> => {
  const {directory, relative} = owningPackage(session.context, file);
  const [command, args]: [string, string[]] =
    file.endsWith('.bats') ? ['pnpm', ['test:shell', file]]
    : /(?:^|\/)(?:e2e|playwright)\//.test(file) || file.includes('.e2e.') ?
      ['pnpm', ['-C', directory, 'exec', 'playwright', 'test', relative]]
    : ['pnpm', ['-C', directory, 'exec', 'vitest', 'run', relative]];
  const result = await timeStage(session.context, 'Security tests', async () =>
    runBoundedAsync(session.context, SECURITY_TEST_TIMEOUT_SECONDS, [
      command,
      ...args,
    ])
  );
  const isPassing = result.exitCode === 0;

  logEvent(session.context, {file, isPassing, kind: 'security-test'});

  return isPassing;
};

const holdOutRedTest = (
  session: FixSession,
  test: WrittenTest,
  {preRed, snapshot}: {preRed: string; snapshot: string}
): void => {
  // The failed red fix leaves no repair behind: the finding raised here stays
  // open for a later round, and left in this fix its edits would be charged to
  // a budgeted finding beside it.
  revertDelta(session, preRed);
  restoreFromTree(session, snapshot, test.file);
  session.securityPaths = session.securityPaths.filter(
    (file) => file !== test.file
  );
  session.context.state.securityTests.push({
    file: test.file,
    status: 'held-out',
    title: test.title,
  });

  const [standing] = addFindings(
    session.context,
    `security-test-${session.round}`,
    [
      {
        failure_scenario: test.behavior,
        file: test.file,
        // A held-out test marks a gap the fix did not close, and its file
        // name often names that gap, so the finding is diverted like any
        // security finding: the public comment carries only its count.
        security: true,
        severity: 'Major',
        summary: 'security test fails after one code fix',
      },
    ]
  );

  if (standing !== undefined) {
    standing.challenger = 'stands';
    standing.challengerText = 'a failing security test is not challenged';
    session.heldOut.push(standing);
  }
};

const runWrittenTest = async (
  session: FixSession,
  test: WrittenTest,
  snapshot: string
): Promise<void> => {
  if (await runSecurityTest(session, test.file)) {
    session.context.state.securityTests.push({
      file: test.file,
      status: 'passing',
      title: test.title,
    });

    return;
  }

  const preRed = workingTreeId(session, 'security-red');

  await continueFixer(session, 'fixer-security-red', {
    FILE: test.file,
    TITLE: test.title,
  });
  await verifyWithRetry(session, session.securityPaths);

  if (await runSecurityTest(session, test.file)) {
    session.context.state.securityTests.push({
      file: test.file,
      status: 'passing-after-fix',
      title: test.title,
    });

    return;
  }

  holdOutRedTest(session, test, {preRed, snapshot});
};

const writeOne = async (
  session: FixSession,
  behavior: SecurityBehavior,
  index: number
): Promise<void> => {
  const snapshot = workingTreeId(session, `writer-${index}`);
  const report = path.join(session.scratch, `security-${index}.json`);
  const step = `security-${session.round}-${index}`;
  const values = {
    BEHAVIOR: behavior.behavior,
    KIND: behavior.kind,
    REPORT: report,
    ROOT: session.context.root,
  };
  const label = `Security tests ${index}`;
  const writer: Writer = {
    opening: readPrompt(session.context, 'security-writer', values),
    report,
    session: '',
  };
  const first = await callWriter(session.context, {
    label,
    prompt: writer.opening,
    step,
  });

  writer.session = first.record.sessionId;

  // Before the edit check, so a failed start does not spend its retry.
  if (!first.isOk && writer.session === '') {
    writer.session = await restartWriter(session.context, writer, {
      label,
      step,
    });
  }

  let delta = await checkWriterDelta(session, snapshot);

  if (!delta.isPassing) {
    writer.session = await continueWriter(session.context, writer, {
      label: `${label} (retry)`,
      prompt: readPrompt(session.context, 'security-writer-refused', {
        ERRORS: delta.errors,
        REPORT: report,
      }),
      step: `${step}-retry`,
    });
    delta = await checkWriterDelta(session, snapshot);
  }

  if (!delta.isPassing) {
    revertDelta(session, snapshot);
    // The behavior describes the vulnerability being fixed, so it stays in
    // the local event log; the tests notes reach the public PR comment.
    session.context.state.tests.push(
      `A security test edit was refused and reverted${kindNote(behavior.kind)}.`
    );
    logEvent(session.context, {
      behavior: behavior.behavior,
      kind: 'writer-refused',
    });

    return;
  }

  const reported = readReport(session, report);
  const written = reported.filter(
    (test) => test.status === 'written' && test.file !== ''
  );
  const notWritten =
    reported.length > 0 ?
      reported.filter((test) => !written.includes(test))
    : [{reason: 'no report'}];

  for (const test of notWritten) {
    session.context.state.tests.push(
      `A security test could not be written${kindNote(behavior.kind)}.`
    );
    logEvent(session.context, {
      behavior: behavior.behavior,
      kind: 'writer-cannot-write',
      reason: test.reason || 'no reason given',
    });
  }

  for (const test of written) {
    session.securityPaths.push(test.file);
    session.writers.set(test.file, {snapshot, writer});
    // eslint-disable-next-line no-await-in-loop -- each test's code fix edits the tree the next test runs against
    await runWrittenTest(
      session,
      {...test, behavior: test.behavior || behavior.behavior},
      snapshot
    );
  }
};

/** One security writer per declared behavior, in order. */
export const runSecurityWriters = async (
  session: FixSession,
  behaviors: readonly SecurityBehavior[]
): Promise<void> => {
  for (const [index, behavior] of behaviors.entries()) {
    // eslint-disable-next-line no-await-in-loop -- each writer's snapshot must include the tests the writer before it wrote
    await writeOne(session, behavior, index + 1);
  }
};

/**
 * Sends a gate failure in a writer's own test back to that writer, then
 * checks its edit; a refused edit holds the test out.
 */
export const repairWriterFile = async (
  session: FixSession,
  file: string,
  gate: {failedStep: string; logFile: string}
): Promise<void> => {
  const written = session.writers.get(file);

  if (written === undefined) return;

  const before = workingTreeId(session, `writer-gate-${session.attempts}`);

  written.writer.session = await continueWriter(
    session.context,
    written.writer,
    {
      label: 'Security test check',
      prompt: readPrompt(session.context, 'security-writer-gate', {
        FILE: file,
        LOG: gate.logFile,
        STEP: gate.failedStep,
      }),
      step: `security-${session.round}-gate-${session.attempts}-${path.basename(file)}`,
    }
  );

  const delta = await checkWriterDelta(session, before);

  if (delta.isPassing) return;

  restoreFromTree(session, written.snapshot, file);
  session.securityPaths = session.securityPaths.filter((kept) => kept !== file);
  session.context.state.tests.push(
    'A security test repair was refused and reverted.'
  );
};
