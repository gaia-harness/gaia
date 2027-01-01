/** What a check found, what it could not settle, and what it cost. */
import {rowKey} from './batches.js';
import type {Selection} from './check-select.js';
import {unreadChunks} from './ledger-store.js';
import {list, reportText, usd} from './markdown.js';
import {leftToFind} from './projection.js';
import {judgedTree, readRun, readStart} from './run-record.js';
import {readSpend} from './run-store.js';
import {behaviorBugs, openClaims, settleRun} from './settle.js';
import type {SettledClaim} from './settle.js';
import type {SweepContext} from './sweep-context.js';
import {thousandWords} from './sweep-context.js';
import {openTree} from './tree.js';
import type {Claim} from './types.js';

const placeOf = ({claim, line, path}: Claim): string =>
  `${path}:${line}: ${claim}`;

const goneNamesText = ({goneNames}: Selection): string =>
  list(
    goneNames.map(({line, name, now, path}) => {
      const moved = now === undefined ? '' : `, now \`${now}\``;

      return `${path}:${line}: names \`${name}\`${moved}`;
    })
  );

const recordsText = ({records}: Selection): string =>
  records === undefined ?
    'This machine has no usable claim ledger, so only the new text and the removed names are checked. `gaia-maintainer truth finish` writes one at the end of a sweep.'
  : `Of ${records.totalCount} recorded claims, last brought up to date at ${records.commit.slice(0, 9)}, ${records.standingCount} still had their line at the merge base. ${records.staleCount} that touch the changed files were already false, unsettled or out of date there, so they are not checked.`;

const falseText = ({claim, confirmation}: SettledClaim): string => {
  const {new: next, old, pins = [], reason = '', truth} = confirmation ?? {};

  return [
    placeOf(claim),
    `  - true: ${truth ?? reason}`,
    ...(old ?
      [
        `  - old: ${old}`,
        `  - new: ${next?.trim() ? next : 'none, the fix deletes the old text'}`,
      ]
    : []),
    ...(pins.length > 0 ?
      [`  - tests that assert the old text: ${pins.join(', ')}`]
    : []),
  ].join('\n');
};

/** What the check will judge, and what finding is expected to cost. */
export const planText = (
  context: SweepContext,
  selection: Selection
): string => {
  const {effects, runFolder} = context;
  const {extract, recheck} = readStart(effects, runFolder);
  const tree = openTree(effects, judgedTree(runFolder));

  return reportText('# Claims this branch may have made false: the plan', [
    ['Records', recordsText(selection)],
    [
      'Size and cost',
      list([
        `recorded claims whose evidence this branch changed: ${recheck.length}`,
        `new text: ${Math.round(thousandWords(extract) * 1000)} words`,
        `expected cost to find what is false: ${usd(leftToFind(context, tree))}, with a second look at each doubtful claim, and a confirmation of each one it does not clear, on top`,
      ]),
    ],
    ['Recorded claims to judge', list(recheck.map((claim) => placeOf(claim)))],
    ['New text to judge', list(extract.map((chunk) => rowKey(chunk)))],
    ['Removed names still in the text', goneNamesText(selection)],
  ]);
};

/** A skipped check judged nothing, so it says so and never lists a result. */
export const skipText = (
  {effects, runFolder}: SweepContext,
  selection: Selection,
  {
    base,
    fewest,
    statementCount,
  }: {base: string; fewest: number; statementCount: number}
): string =>
  [
    `Skipped, nothing was judged: statements to judge since ${base.slice(0, 9)}: ${statementCount}, and a repeat check judges only ${fewest} or more. Counting them cost $${readSpend(effects, runFolder).totalUsd.toFixed(3)}. Next time use the same --base ${base}, so these statements are counted again.`,
    '',
    '## Removed names still in the text',
    '',
    goneNamesText(selection),
  ].join('\n');

export const checkText = (
  context: SweepContext,
  selection: Selection
): string => {
  const {effects, runFolder} = context;
  const tree = openTree(effects, judgedTree(runFolder));
  const {claims, judgments} = settleRun(effects, runFolder, tree);
  const {held, unjudged, waiting} = openClaims(claims, judgments);
  // The sentence of a behavior bug is right: the code is what gets fixed.
  const confirmed = claims.filter(
    ({confirmation, verdict}) =>
      verdict === 'false' && !confirmation?.behavior_bug
  );
  const bugs = behaviorBugs(claims, judgments).map(
    ({claim, confirmation}) => `${placeOf(claim)} ${confirmation.reason}`
  );
  const open = new Set([...held, ...unjudged, ...waiting].map(({id}) => id));
  const unsettled = claims.filter(
    ({claim, verdict}) => verdict === 'unsure' && !open.has(claim.id)
  );

  const {droppedClaims, totalUsd} = readSpend(effects, runFolder);

  return reportText('# Claims this branch may have made false', [
    ['Records', recordsText(selection)],
    ['Confirmed false', list(confirmed.map((row) => falseText(row)))],
    ['Removed names still in the text', goneNamesText(selection)],
    ['Behavior bugs', list(bugs)],
    [
      'Not settled',
      list([
        ...held.map((claim) => `held false, not confirmed: ${placeOf(claim)}`),
        ...unsettled.map(({claim}) => `nothing settles it: ${placeOf(claim)}`),
        `claims without a finished judgment: ${unjudged.length + waiting.length}`,
        ...unreadChunks(context, tree, 'extract').map(
          (chunk) => `new text not read: ${rowKey(chunk)}`
        ),
        `claims dropped, their line outside the new text asked for: ${droppedClaims}`,
      ]),
    ],
    [
      'Cost',
      `${usd(totalUsd)} for ${claims.length} claims, at commit ${readRun(effects, runFolder).commit.slice(0, 9)}.`,
    ],
  ]);
};
