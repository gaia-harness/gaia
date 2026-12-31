/**
 * The questions that settle a fixer's dispute, asked of a model that did not
 * raise the finding: whether the brief requires the repair, and, when the fixer
 * says the code already holds it, whether it does.
 */
import path from 'node:path';
import {
  citesFileLine,
  findVerdict,
  verdictDetail,
} from './challenge-verdict.js';
import {callChallenger} from './challenger-call.js';
import {
  findingLocation,
  freshStep,
  publicName,
  publicStem,
} from './finding-names.js';
import {repliedFixFiles, setFixFiles} from './fix-files.js';
import {readPrompt} from './model.js';
import {isAdmittedClaim} from './requirement-claim.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, isWeakTest, logEvent} from './state.js';

const NOTE_TEXT_LIMIT = 300;

/** Why a fixer's dispute has no brief verdict: its call failed twice. */
const NOT_SETTLED_TEXT = 'not settled: the dispute call failed twice';

const disputeKeywords = [
  'BRIEF-CONTRADICTS',
  'BRIEF-REQUIRES',
  'BRIEF-SILENT',
] as const;

/**
 * Asks whether the brief requires the repair of `finding`: the reply, or
 * undefined when the call failed twice. `why` says what raised the question.
 */
export const askBrief = async (
  context: FlowContext,
  finding: Finding,
  {label, treeBefore, why}: {label: string; treeBefore?: string; why: string}
): Promise<string | undefined> =>
  callChallenger(context, {
    agent: 'audit-refuter',
    kind: 'dispute',
    label: `${label}: ${publicName(finding)}`,
    prompt: readPrompt(context, 'dispute', {
      BRIEF_FILE: context.briefFile,
      LOCATION: findingLocation(finding),
      REASON: why,
      SCENARIO: finding.failureScenario,
      SUMMARY: finding.summary,
    }),
    shape: 'agentRead',
    step: freshStep(context, `dispute-${publicStem(context, finding)}`),
    ...(treeBefore === undefined ? {} : {treeBefore}),
  });

/** The brief's answer in a reply to `askBrief`; undefined when `findVerdict` reads none. */
export const briefVerdict = (reply: string) =>
  findVerdict(reply, disputeKeywords);

const REPAIRED_PROMPT = 'already-repaired';

/** Whether a fixer's dispute reason says the code already holds the repair. */
const isRepairedReason = (reason: string): boolean =>
  /^already-repaired\b/i.test(reason);

/**
 * Marks `finding` fixed when a model that neither raised it nor was asked to
 * repair it finds the scenario no longer possible at HEAD, and cites the line
 * that prevents it. Returns whether it did: any other answer, or none, leaves
 * the finding for `settleAgainstBrief`.
 */
const isConfirmedRepaired = async (
  context: FlowContext,
  finding: Finding,
  reason: string
): Promise<boolean> => {
  const promptFile = path.join(
    context.machineryRoot,
    '.gaia/audit/prompts',
    `${REPAIRED_PROMPT}.md`
  );

  // The prompt is the merge base's, and a base from before the check has none.
  if (context.effects.readFile(promptFile) === undefined) return false;

  const reply = await callChallenger(context, {
    agent: 'audit-refuter',
    kind: 'dispute',
    label: `Dispute: ${publicName(finding)}`,
    prompt: readPrompt(context, REPAIRED_PROMPT, {
      LOCATION: findingLocation(finding),
      REASON: reason,
      SCENARIO: finding.failureScenario,
      SUMMARY: finding.summary,
    }),
    shape: 'agentRead',
    step: freshStep(context, `repaired-${publicStem(context, finding)}`),
  });
  const verdict = findVerdict(reply ?? '', [
    'REPAIRED',
    'STILL-POSSIBLE',
  ] as const);
  const isRepaired =
    verdict?.keyword === 'REPAIRED' && citesFileLine(verdict.line);

  if (isRepaired) {
    finding.outcome = 'fixed';
    finding.isAlreadyRepaired = true;
    finding.notes.push(
      `already repaired: ${verdictDetail(verdict.line).slice(0, NOTE_TEXT_LIMIT)}`
    );
  }

  logEvent(context, {
    finding: finding.id,
    kind: 'dispute',
    outcome: finding.outcome,
    verdict: verdict?.keyword ?? 'not-settled',
  });

  return isRepaired;
};

// Takes back the requirement a finding claims, unless the brief asks for the
// repair. No answer confirms nothing, so it leaves only a claim that an earlier
// check admitted.
const dropUnrequired = (
  finding: Finding,
  keyword: string | undefined
): void => {
  if (keyword === 'BRIEF-REQUIRES') return;
  if (keyword === undefined && isAdmittedClaim(finding)) return;

  if (finding.requirement !== undefined) finding.isRequirementRejected = true;

  // What a fix broke stays broken whatever the brief is silent on.
  if (finding.admittedAs !== 'fix-break') delete finding.admittedAs;
  delete finding.requirement;
};

const settleAgainstBrief = async (
  context: FlowContext,
  finding: Finding,
  reason: string
): Promise<void> => {
  const reply = await askBrief(context, finding, {
    label: 'Dispute',
    why: `the fixer declined to repair it: ${reason}`,
  });

  // A call that failed twice is no verdict: a Critical or Major stays open
  // with only a note saying so (no mark the park or the summary reads), and a
  // Minor is recorded with no question, since no reading of the brief raised
  // one.
  if (reply === undefined) {
    dropUnrequired(finding, undefined);
    finding.outcome = isCriticalOrMajor(finding) ? 'open' : 'recorded';
    finding.notes.push(
      `dispute: ${reason.slice(0, NOTE_TEXT_LIMIT)}; brief: ${NOT_SETTLED_TEXT}`
    );
    logEvent(context, {
      finding: finding.id,
      kind: 'dispute',
      outcome: finding.outcome,
      verdict: 'not-settled',
    });

    return;
  }

  const verdict = briefVerdict(reply);
  const keyword = verdict?.keyword ?? 'BRIEF-SILENT';
  const line = verdict?.line ?? 'BRIEF-SILENT (no verdict line)';

  finding.notes.push(
    `dispute: ${reason.slice(0, NOTE_TEXT_LIMIT)}; brief: ${line.slice(0, NOTE_TEXT_LIMIT)}`
  );

  // The no-verdict fallback line is the driver's own, not the model's words.
  const detail = verdict === undefined ? '' : verdictDetail(line);

  dropUnrequired(finding, verdict?.keyword);

  if (keyword === 'BRIEF-REQUIRES') {
    finding.outcome = 'open';
    finding.direction = detail || line;
    // The new direction may need other files than the reviewer's fix did.
    setFixFiles(finding, repliedFixFiles(reply));
  } else if (
    keyword === 'BRIEF-CONTRADICTS' &&
    finding.challenger === 'requirement-conflict' &&
    finding.isJudgeRedirected === true
  ) {
    // The judge redirected this conflict by the brief's stated precedence;
    // a dispute reading the losing side cannot overturn that ruling.
    finding.outcome = 'open';
  } else if (keyword === 'BRIEF-CONTRADICTS') {
    finding.outcome = 'disputed';
    finding.refutation = {by: 'Requirements', reason: detail};
  } else if (
    isCriticalOrMajor(finding) &&
    (finding.challenger === 'stands' ||
      finding.challenger === 'downgrade' ||
      finding.challenger === 'not-challenged' ||
      finding.challenger === 'requirement-conflict')
  ) {
    finding.outcome = 'open';
  } else {
    finding.outcome = 'recorded';

    if (detail !== '') {
      finding.question = detail;
      delete finding.isQuestionCarried;
    }
  }

  logEvent(context, {
    finding: finding.id,
    kind: 'dispute',
    outcome: finding.outcome,
    verdict: keyword,
  });
};

/** Settles a fixer's dispute of `finding`: a repair it says is there against the code, any other against the brief. */
export const settleDispute = async (
  context: FlowContext,
  finding: Finding,
  reason: string
): Promise<void> => {
  // The end of the round takes a disputed weak test out whatever the brief
  // says, so the question would buy nothing.
  if (isWeakTest(finding)) {
    finding.outcome = 'recorded';

    return;
  }

  const isRepaired =
    isRepairedReason(reason) &&
    (await isConfirmedRepaired(context, finding, reason));

  if (!isRepaired) await settleAgainstBrief(context, finding, reason);
};
