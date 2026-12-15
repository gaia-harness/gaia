/**
 * What a park tells the person on the PR. Unattended, one park comment,
 * edited in place under the park script's marker; interactive, the same
 * "What you can do" block under the summary comment's heading and no park
 * comment. A diverted security finding shows only its severity.
 */
import type {Acceptance, StoppingFinding} from './accept.js';
import {findingLocation, NOT_CHALLENGED_TEXT} from './challenge.js';
import {codeSpan, defuseMarkup, listText} from './comment-format.js';
import type {AuditSummary} from './comment.js';

const SECURITY_TEXT = 'a security finding (details kept on your machine)';

const NOT_CHALLENGED_SUFFIX = ` · ${NOT_CHALLENGED_TEXT}`;

const fence = (line: string, indent = ''): string[] => [
  `${indent}\`\`\``,
  `${indent}${line}`,
  `${indent}\`\`\``,
];

// A blockquote line: a newline would end the quote.
const quoted = (text: string): string => `> ${text.replaceAll('\n', ' ')}`;

const quoteLines = (
  findings: readonly StoppingFinding[],
  reason: string,
  isDefused: boolean
): string[] => {
  // The summary comment carries start/end marker pairs, so quoted model text
  // there must not open or close one; the park comment's only marker is the
  // line `autonomy-park.sh` puts first.
  const text = (value: string): string =>
    quoted(isDefused ? defuseMarkup(value) : value);

  if (findings.length === 0) return [text(reason)];

  const isNumbered = findings.length > 1;

  return findings.flatMap((finding, index) => {
    const label =
      isNumbered ?
        `**${finding.number}. ${finding.severity}**`
      : `**${finding.severity}**`;
    const separator = index === 0 ? [] : ['>'];

    return finding.isSecurity ?
        [...separator, `> ${label} · ${SECURITY_TEXT}`]
      : [
          ...separator,
          `> ${label} · ${codeSpan(findingLocation(finding))}${finding.isNotChallenged === true ? NOT_CHALLENGED_SUFFIX : ''}`,
          text(finding.summary),
        ];
  });
};

// The highest finding number the typed accept line parses
// (`gaia_loop_parse_line`). A head clears only when every finding is accepted,
// so a longer list offers no accept at all.
const HIGHEST_ACCEPT_NUMBER = 99;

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
    '- **Accept it as by design:** in an interactive Claude Code session on this branch, type this line as the whole prompt, with your reason:',
    ...findings.flatMap((finding) => [
      '',
      ...fence(
        `audit-accept ${pr} ${finding.number}: <why this is by design>`,
        '  '
      ),
    ]),
  ];
};

/** The flag that reruns the audit a run was asked for: ` --loop`, ` --specialist`, or none. */
export const rerunFlag = (
  summary: Pick<AuditSummary, 'isLoopRequested' | 'isSpecialistRequested'>
): string => {
  if (summary.isLoopRequested === true) return ' --loop';

  return summary.isSpecialistRequested ? ' --specialist' : '';
};

/** The findings quoted and what the person can do, shared by both comments. */
export const parkBlock = (
  pr: number,
  findings: readonly StoppingFinding[],
  {
    isAcceptUnavailable = false,
    isDefused = false,
    reason,
    rerunFlag: flag = '',
  }: {
    isAcceptUnavailable?: boolean;
    isDefused?: boolean;
    reason: string;
    /** From `rerunFlag`, so the rerun takes the same audit. */
    rerunFlag?: string;
  }
): string[] => [
  findings.length === 0 ?
    'It stopped before it could finish:'
  : 'It found a problem it could not fix and would not wave through:',
  '',
  ...quoteLines(findings, reason, isDefused),
  '',
  '**What you can do**',
  '',
  '- **Fix it**, push, and run the audit again.',
  '- **Disagree with it?** Say why in the PR description or an issue this PR closes. The next audit reads them, though a model still decides whether your reasoning covers this finding.',
  ...acceptBullet(pr, findings, isAcceptUnavailable),
  '',
  'Run the audit again from the checkout that holds this branch:',
  '',
  ...fence(
    `<main checkout>/.gaia/cli/gaia audit run --pr ${pr}${flag} --root "$PWD"`
  ),
];

/** The unattended park comment; `autonomy-park.sh` puts its marker first. */
export const renderParkComment = (
  {pr, time}: {pr: number; time: Date},
  {
    findings,
    head,
    isAcceptUnavailable,
    reason,
    rerunFlag: flag,
  }: {
    findings: readonly StoppingFinding[];
    head: string;
    isAcceptUnavailable?: boolean;
    reason: string;
    rerunFlag?: string;
  }
): string =>
  `${[
    '**The audit stopped on this pull request and needs you.**',
    '',
    ...parkBlock(pr, findings, {isAcceptUnavailable, reason, rerunFlag: flag}),
    '',
    `The rest of what needs you is in the audit summary comment. Updated ${time.toISOString().slice(0, 16).replace('T', ' ')} UTC, commit ${head.slice(0, 7)}.`,
  ].join('\n')}\n`;

/**
 * The summary comment's lines for findings a person accepted: a diverted
 * security finding as a count only.
 */
export const acceptedLines = (accepted: readonly Acceptance[]): string[] => {
  const visible = accepted.filter(({finding}) => !finding.isSecurity);
  const security = accepted.length - visible.length;
  const securityNoun =
    security === 1 ? 'a security finding' : `${security} security findings`;

  return [
    ...visible.map(
      ({finding, reason}) =>
        `Accepted by a person as by design: ${codeSpan(findingLocation(finding))} ${defuseMarkup(finding.summary).replace(/\.$/, '')}. Reason: ${listText(reason)}`
    ),
    ...(security === 0 ?
      []
    : [
        `Accepted by a person as by design: ${securityNoun} (recorded locally, not shown).`,
      ]),
  ];
};
