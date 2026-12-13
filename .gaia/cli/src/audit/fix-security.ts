/**
 * The security test writer inside a fix: one writer per security behavior
 * the fixer declared, its own delta checked for lost tests, each written test
 * run, and a test still red after one code fix held out for the judge.
 */
import path from 'node:path';
import type {FixSession, SecurityBehavior} from './fix-session.js';
import {
  readJson,
  restoreFromTree,
  verifyWithRetry,
  workingTreeId,
} from './fix-session.js';
import {continueFixer, restartNote} from './fixer-calls.js';
import {runBoundedAsync} from './gate.js';
import {readPrompt} from './model.js';
import {addFindings} from './review.js';
import type {FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';
import {callStep, git, lines, stringOrEmpty} from './step-helpers.js';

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
  const changed = lines(
    git(
      session.context,
      'diff-tree',
      '-r',
      '--name-only',
      '--no-renames',
      snapshot,
      now
    ).stdout
  );

  for (const file of changed) restoreFromTree(session, snapshot, file);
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
  snapshot: string
): void => {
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

  holdOutRedTest(session, test, snapshot);
};

// A writer call that started no session left nothing to continue, so its
// follow-up goes out behind the writer's own prompt and a note that the tree
// may hold that call's edits.
const writerContinuation = (
  context: FlowContext,
  writer: {prompt: string; session: string},
  followUp: string
): {prompt: string; resume: string | undefined} => {
  if (writer.session !== '') {
    return {prompt: followUp, resume: writer.session};
  }

  const note = restartNote(
    context,
    'security-writer-restart',
    'The tree may already hold edits from an earlier call: do not write them a second time. When the message below names one file to repair, edit only that file and write no report.'
  );

  return {
    prompt: [writer.prompt, note, followUp].join('\n'),
    resume: undefined,
  };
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
  const prompt = readPrompt(session.context, 'security-writer', values);
  const first = await callStep(session.context, {
    agent: 'security-test-writer',
    kind: 'security-writer',
    label,
    prompt,
    shape: 'agentWrite',
    step,
  });
  let writerSession = first.record.sessionId;
  let delta = await checkWriterDelta(session, snapshot);

  // A call that failed before it started a session or reported anything is
  // sent once more; a refused delta is retried below instead.
  if (
    delta.isPassing &&
    !first.isOk &&
    writerSession === '' &&
    readReport(session, report).length === 0
  ) {
    const resent = await callStep(session.context, {
      agent: 'security-test-writer',
      kind: 'security-writer',
      label: `${label} (retry)`,
      ...writerContinuation(
        session.context,
        {prompt, session: writerSession},
        ''
      ),
      shape: 'agentWrite',
      step: `${step}-restart`,
    });

    writerSession = resent.record.sessionId;
    delta = await checkWriterDelta(session, snapshot);
  }

  if (!delta.isPassing) {
    const retry = await callStep(session.context, {
      agent: 'security-test-writer',
      kind: 'security-writer',
      label: `${label} (retry)`,
      ...writerContinuation(
        session.context,
        {prompt, session: writerSession},
        readPrompt(session.context, 'security-writer-refused', {
          ERRORS: delta.errors,
          REPORT: report,
        })
      ),
      shape: 'agentWrite',
      step: `${step}-retry`,
    });

    writerSession ||= retry.record.sessionId;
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

  // Shared by the writer's files, so a session a repair starts serves them all.
  const writer = {prompt, session: writerSession, snapshot};

  // All of them before the first runs: a fixer restarted for one test must be
  // told the others are not its own.
  session.securityPaths.push(...written.map((test) => test.file));

  for (const test of written) {
    session.writers.set(test.file, writer);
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
  const writer = session.writers.get(file);

  if (writer === undefined) return;

  const before = workingTreeId(session, `writer-gate-${session.attempts}`);

  const repair = await callStep(session.context, {
    agent: 'security-test-writer',
    kind: 'security-writer',
    label: 'Security test check',
    ...writerContinuation(
      session.context,
      writer,
      readPrompt(session.context, 'security-writer-gate', {
        FILE: file,
        LOG: gate.logFile,
        STEP: gate.failedStep,
      })
    ),
    shape: 'agentWrite',
    step: `security-${session.round}-gate-${session.attempts}-${path.basename(file)}`,
  });

  writer.session ||= repair.record.sessionId;

  const delta = await checkWriterDelta(session, before);

  if (delta.isPassing) return;

  restoreFromTree(session, writer.snapshot, file);
  session.securityPaths = session.securityPaths.filter((kept) => kept !== file);
  session.context.state.tests.push(
    'A security test repair was refused and reverted.'
  );
};
