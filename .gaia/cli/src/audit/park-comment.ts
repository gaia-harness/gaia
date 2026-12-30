/**
 * What an unattended park tells the person on the PR: one park comment, edited
 * in place under the park script's marker, quoting the findings and saying
 * what a person can do. When that comment is withheld, the summary
 * carries the steps instead. An interactive park posts neither: the session
 * that ran the audit asks. A diverted security finding shows its
 * severity and whether it was double-checked, never its detail.
 */
import type {StoppingFinding} from './accept.js';
import {findingLocation} from './challenge.js';
import {codeSpan} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import {AFTER_STOP_FLAG} from './stop-rule.js';

/** What a public row says in place of a diverted security finding's detail. */
export const SECURITY_TEXT =
  'a security finding (details kept on your machine)';

/** What a blocking row says when the finding's challenger call failed twice, so nothing confirmed it. */
export const NOT_DOUBLE_CHECKED = 'Not double-checked: the check failed twice';

const fence = (line: string, indent = ''): string[] => [
  `${indent}\`\`\``,
  `${indent}${line}`,
  `${indent}\`\`\``,
];

// A blockquote line: a newline would end the quote.
const quoted = (text: string): string => `> ${text.replaceAll('\n', ' ')}`;

// The park comment's only marker is the line `autonomy-park.sh` puts first,
// so quoted model text there needs no defusing.
const quoteLines = (
  findings: readonly StoppingFinding[],
  reason: string
): string[] => {
  if (findings.length === 0) return [quoted(reason)];

  const isNumbered = findings.length > 1;

  return findings.flatMap((finding, index) => {
    const label =
      isNumbered ?
        `**${finding.number}. ${finding.severity}**`
      : `**${finding.severity}**`;
    const separator = index === 0 ? [] : ['>'];
    const note =
      finding.isNotChallenged === true ? ` · ${NOT_DOUBLE_CHECKED}` : '';

    return finding.isSecurity ?
        [...separator, `> ${label} · ${SECURITY_TEXT}${note}`]
      : [
          ...separator,
          `> ${label} · ${codeSpan(findingLocation(finding))}${note}`,
          quoted(finding.summary),
        ];
  });
};

// The highest finding number the typed accept line parses
// (`gaia_loop_parse_line`). A head clears only when every finding is accepted,
// so a longer list offers no accept at all.
const HIGHEST_ACCEPT_NUMBER = 99;

const canAccept = (
  findings: readonly StoppingFinding[],
  isAcceptUnavailable: boolean
): boolean =>
  !isAcceptUnavailable &&
  findings.length > 0 &&
  findings.length <= HIGHEST_ACCEPT_NUMBER;

const acceptBullet = (
  pr: number,
  findings: readonly StoppingFinding[],
  isAcceptUnavailable: boolean
): string[] => {
  if (isAcceptUnavailable && findings.length > 0) {
    return [
      '- **Accepting is not available:** this pull request changes the files that record an accept, so none counts for it.',
    ];
  }

  if (findings.length > HIGHEST_ACCEPT_NUMBER) {
    return [
      `- **Accepting is not available:** this park lists ${findings.length} findings and an accept line numbers at most ${HIGHEST_ACCEPT_NUMBER}. Fix some and run the audit again.`,
    ];
  }

  if (findings.length === 0) return [];

  return [
    `- **Accept it as by design:** in a Claude Code session on this branch, send ${findings.length === 1 ? 'this' : 'each'} line as its own message, with nothing else in it:`,
    ...findings.flatMap((finding) => [
      '',
      ...fence(
        `audit-accept ${pr} ${finding.number}: <why this is by design>`,
        '  '
      ),
    ]),
    ...(findings.length === 1 ?
      []
    : [
        '',
        '  When one reason covers several findings, one line can name them all: put a list or a range in place of the number, such as `1,2` or `1-2`.',
      ]),
  ];
};

/** The flags the next run needs, each with a space before it: those of the audit this run was asked for, and the one that goes on after the stop. */
export const rerunFlag = (
  summary: Pick<
    AuditSummary,
    'isNextRunStopped' | 'isSpecialistRequested' | 'isWordingAsked'
  >
): string =>
  [
    summary.isSpecialistRequested ? ' --specialist' : '',
    summary.isWordingAsked === true ? ' --wording' : '',
    summary.isNextRunStopped === true ? ` ${AFTER_STOP_FLAG}` : '',
  ].join('');

type StepOptions = {
  /** The line over the steps; the summary's own heading by default. */
  heading?: string;
  isAcceptUnavailable?: boolean;
  /** From `rerunFlag`, so the rerun takes the same audit. */
  rerunFlag?: string;
};

/** What a person can do about a park, under its heading, then the rerun command. */
export const parkSteps = (
  pr: number,
  findings: readonly StoppingFinding[],
  {
    heading = '### What you can do',
    isAcceptUnavailable = false,
    rerunFlag: flag = '',
  }: StepOptions
): string[] => [
  heading,
  '',
  '- **Fix it**, push, and run the audit again.',
  '- **Disagree with it?** Say why to Claude, in a session on this branch. The next audit reads your prompt, though a model still decides whether your reasoning covers this finding.',
  ...acceptBullet(pr, findings, isAcceptUnavailable),
  '',
  ...(flag.includes(AFTER_STOP_FLAG) ?
    [
      `This pull request's audits keep parking on findings, so ${canAccept(findings, isAcceptUnavailable) ? 'unless every finding is accepted, ' : ''}the next run needs a person's word. \`${AFTER_STOP_FLAG}\` gives it: only a person decides to add it.`,
      '',
    ]
  : []),
  'Run the audit again from the checkout that holds this branch:',
  '',
  ...fence(
    `<main checkout>/.gaia/cli/gaia audit run --pr ${pr}${flag} --root "$PWD"`
  ),
];

type ParkBlockOptions = StepOptions & {
  reason: string;
  /** What the reason adds to the quoted findings, from `reasonBesideRows`. */
  reasonBeside?: readonly string[];
};

/** The park comment's findings, quoted, then what the reason adds to them, then what the person can do. */
export const parkBlock = (
  pr: number,
  findings: readonly StoppingFinding[],
  {
    isAcceptUnavailable = false,
    reason,
    reasonBeside = [],
    rerunFlag: flag = '',
  }: ParkBlockOptions
): string[] => [
  findings.length === 0 ?
    'It stopped before it could finish:'
  : 'It found a problem it could not fix and would not wave through:',
  '',
  ...quoteLines(findings, reason),
  '',
  // With no finding, the quote is the reason itself.
  ...(findings.length === 0 ? [] : reasonBeside.flatMap((line) => [line, ''])),
  ...parkSteps(pr, findings, {
    heading: '**What you can do**',
    isAcceptUnavailable,
    rerunFlag: flag,
  }),
];

/** The unattended park comment; `autonomy-park.sh` puts its marker first. */
export const renderParkComment = (
  {pr, time}: {pr: number; time: Date},
  {
    findings,
    head,
    isAcceptUnavailable,
    reason,
    reasonBeside,
    rerunFlag: flag,
  }: {
    findings: readonly StoppingFinding[];
    head: string;
    isAcceptUnavailable?: boolean;
    reason: string;
    reasonBeside?: readonly string[];
    rerunFlag?: string;
  }
): string =>
  `${[
    '**The audit stopped on this pull request and needs you.**',
    '',
    ...parkBlock(pr, findings, {
      isAcceptUnavailable,
      reason,
      reasonBeside,
      rerunFlag: flag,
    }),
    '',
    `The rest of what needs you is in the audit summary. Updated ${time.toISOString().slice(0, 16).replace('T', ' ')} UTC, commit ${head.slice(0, 7)}.`,
  ].join('\n')}\n`;
