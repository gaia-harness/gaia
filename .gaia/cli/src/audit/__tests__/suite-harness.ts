/** A specialist-flow run whose fix commits each owe a full test suite, answered from a script. */
import {AuditStop} from '../audit-stop.js';
import type {Finding} from '../state.js';
import {SUITE_SOURCE} from '../state.js';
import {owedFile} from '../suite-owed.js';
import type {SuiteRun} from '../suite.js';
import type {FakeEffects} from './fake-effects.js';
import {answerHead, harness as runHarness} from './run-harness.js';
import type {Harness} from './run-harness.js';

export type SuiteAnswer = 'fail' | 'pass' | 'stopped' | 'timeout';

export const OWED_FILE = owedFile({mainRoot: '/main', pr: 7});

/** `suites` answers each suite run in order; past its end the suite passes. */
export const suiteHarness = (
  script: Parameters<typeof runHarness>[0],
  suites: readonly SuiteAnswer[]
): Harness => {
  const answers = [...suites];
  const run = runHarness(script);
  const {context, log, steps} = run;
  const {runFix} = steps;
  const effects = context.effects as FakeEffects;
  const {files} = effects;
  let head = 'c0';

  answerHead(effects, () => head);

  steps.runFix = async (...args) => {
    const outcome = await runFix(...args);

    if (outcome.isCommitted) {
      head = outcome.after;
      files.set(OWED_FILE, `${head}\n`);
    }

    return outcome;
  };

  steps.runSuite = async (_context, name): Promise<SuiteRun> => {
    const answer = answers.shift() ?? 'pass';

    log.push(`suite ${name}`);

    if (answer === 'stopped') throw new AuditStop('interrupted', 'stopped');

    return {
      head,
      isPassing: answer === 'pass',
      isTimedOut: answer === 'timeout',
      logFile: 'suite.log',
    };
  };

  return run;
};

export const suiteFinding = (run: Harness): Finding | undefined =>
  run.context.state.findings.find(({source}) => source === SUITE_SOURCE);
