/**
 * Checks a fix's uncommitted tree must pass before it commits. A failing
 * check abandons the fix, so its edits are reset and never pushed.
 */
import path from 'node:path';
import {porcelainZPaths} from '../util/git-status.js';
import {gitZArgs} from '../util/git-z.js';
import {FixAbandoned} from './fix-abandoned.js';
import {instructionProseFor, readPathClasses} from './path-classes.js';
import {whyNotProse} from './prose-only.js';
import type {Finding, FlowContext} from './state.js';
import {git, showAt} from './step-helpers.js';

/** A check on the fix's uncommitted tree: the refusal, or undefined. */
export type FixTreeCheck = (context: FlowContext) => FixAbandoned | undefined;

// Shorter lines (a bare word, a list number) match too much of the tree to
// prove the approved sentence is still there.
const MINIMUM_APPROVED_LINE_LENGTH = 12;

/** The approved lines worth checking, quote and list markers stripped. */
export const approvedLines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*(?:>\s*)+/, '')
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
        .trim()
    )
    .filter((line) => line.length >= MINIMUM_APPROVED_LINE_LENGTH);

const isInTree = (
  context: FlowContext,
  line: string,
  revision: string | undefined
): boolean =>
  git(
    context,
    'grep',
    '-q',
    '-F',
    '-e',
    line,
    ...(revision === undefined ? ['--untracked'] : [revision])
  ).exitCode === 0;

/**
 * Each approved line in HEAD's tree must still be in the fixed tree; a line
 * already absent before the fix is not the fix's doing.
 */
export const approvedWordingCheck: FixTreeCheck = (context) => {
  const text =
    context.approvedFile === undefined || context.approvedFile === '' ?
      undefined
    : context.effects.readFile(context.approvedFile);

  if (text === undefined) return undefined;

  const missing = approvedLines(text).filter(
    (line) =>
      isInTree(context, line, 'HEAD') && !isInTree(context, line, undefined)
  );

  return missing.length === 0 ?
      undefined
    : new FixAbandoned(
        `the fix changed approved wording: "${missing[0] ?? ''}"`,
        'it changed maintainer-approved wording',
        {kind: 'approved-wording', lines: missing}
      );
};

/**
 * Turns the findings of a fix that changed approved wording into questions
 * for a person: a Critical or Major stays open, a Minor is recorded.
 */
export const askAboutApprovedWording = (
  findings: readonly Finding[],
  lines: readonly string[]
): void => {
  for (const finding of findings.filter(
    (candidate) => candidate.outcome === 'open'
  )) {
    finding.question = `Its repair changes maintainer-approved wording ("${lines[0] ?? ''}"): may that wording change?`;

    if (finding.severity === 'Minor') finding.outcome = 'recorded';
  }
};

/** Paths the fix changed and has not committed, untracked ones included. */
const uncommittedPaths = (context: FlowContext): string[] | undefined => {
  const status = git(
    context,
    ...gitZArgs('status', ['--porcelain', '--untracked-files=all'])
  );

  return status.exitCode === 0 ? porcelainZPaths(status.stdout) : undefined;
};

const needsCode = (why: string): FixAbandoned =>
  new FixAbandoned(
    `the prose fix is not prose only: ${why}`,
    'its repair needs a code change',
    {kind: 'needs-code', why}
  );

/** A check that the fix changed only prose, as the prose tier requires. */
export const proseOnlyCheck =
  (isInstruction: (file: string) => boolean): FixTreeCheck =>
  (context) => {
    const paths = uncommittedPaths(context);

    if (paths === undefined) {
      return needsCode('the changed paths could not be read');
    }

    for (const file of paths) {
      const why = whyNotProse({
        after: context.effects.readFile(path.join(context.root, file)),
        before: showAt(context, 'HEAD', file),
        file,
        isInstruction: isInstruction(file),
      });

      if (why !== undefined) return needsCode(why);
    }

    return undefined;
  };

/**
 * The checks every fix's tree must pass: approved wording always, and in a
 * prose-only run, that the fix is prose only.
 */
export const fixTreeChecks = (context: FlowContext): FixTreeCheck[] => {
  if (context.state.tier?.tier !== 'prose') return [approvedWordingCheck];

  const isInstruction = instructionProseFor(
    context,
    readPathClasses(context.effects, context.machineryRoot)
  );

  return [approvedWordingCheck, proseOnlyCheck(isInstruction)];
};
