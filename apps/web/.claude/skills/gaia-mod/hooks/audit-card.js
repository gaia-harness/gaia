// The row of a running audit above the prompt, and the card its Details button
// opens: the total time, a bar with each kind of step's share, and one line per
// kind with its rounds added up. It is laid out like Claude's own context card.
//
// Claude Code follows `$` across files only into `function` declarations, so
// every function that takes it here is one.

import {getAudits, isCardOpen, isSilent, toggleCard} from './audit-progress.js';

const CARD_COLUMNS = 44;
const CI_WAIT = 'Waiting for CI';
const COLORS = {
  Brief: '#a78bfa',
  Checks: '#34d399',
  'Direction check': '#fb923c',
  Dispute: '#facc15',
  'Fix review': '#2dd4bf',
  Fixing: '#f59e0b',
  Judge: '#c084fc',
  Knip: '#a16207',
  'PR review': '#818cf8',
  'Prose check': '#fb7185',
  Publishing: '#5a780f',
  'React Doctor': '#0f5aff',
  'Requirement check': '#22d3ee',
  Review: '#60a5fa',
  'Second look': '#f472b6',
  'Security scan': '#a500ff',
  'Security test check': '#e879f9',
  'Security tests': '#f87171',
  'Test value check': '#38bdf8',
  Tests: '#a3e635',
  [CI_WAIT]: '#9ca3af',
};
const OTHER_COLOR = '#d6d3d1';

const padTwoDigits = (value) => String(value).padStart(2, '0');

const describeSeconds = (seconds) =>
  `${Math.floor(seconds / 60)}:${padTwoDigits(seconds % 60)}`;

const describeTime = (time) => {
  const date = new Date(time);

  return `${padTwoDigits(date.getHours())}:${padTwoDigits(date.getMinutes())}`;
};

// Finished kinds in the order each last ran, then the running ones, the CI wait
// above the step that works.
const compareKinds = (first, second) =>
  Number(first.isNow) - Number(second.isNow) ||
  (first.isNow ?
    Number(second.name === CI_WAIT) - Number(first.name === CI_WAIT)
  : 0) ||
  first.lastAt - second.lastAt;

// One clock for the whole card, the audit's own whole seconds: each start and end
// is put on it first, so every running figure changes in the same redraw.
const readKinds = ({startedAt, steps}, now) => {
  const onAuditClock = (time) =>
    Math.max(0, Math.floor((time - startedAt) / 1000));
  const total = onAuditClock(now);
  const kinds = new Map();

  for (const {endedAt, name, startedAt: stepStartedAt} of steps) {
    const isNow = endedAt === undefined;
    const kind = kinds.get(name) ?? {name, seconds: 0};
    const end = isNow ? total : onAuditClock(endedAt);

    kind.seconds += Math.max(0, end - onAuditClock(stepStartedAt));
    kind.isNow = isNow;
    kind.lastAt = isNow ? stepStartedAt : endedAt;
    kinds.set(name, kind);
  }

  return {kinds: [...kinds.values()].toSorted(compareKinds), total};
};

// Each kind's whole percents of the bar. What rounding down leaves over goes to
// the kinds that lost most by it.
const readShares = (kinds) => {
  // Steps overlap, so their times can add up to more than the total.
  const sum = kinds.reduce((all, {seconds}) => all + seconds, 0) || 1;
  const shares = kinds.map(({name, seconds}) => {
    const exact = (seconds / sum) * 100;
    const percent = Math.floor(exact);

    return {lost: exact - percent, name, percent};
  });
  const left = Math.round(shares.reduce((all, {lost}) => all + lost, 0));
  const topped = new Set(
    shares.toSorted((first, second) => second.lost - first.lost).slice(0, left)
  );

  return shares.map((share) => ({
    name: share.name,
    percent: share.percent + (topped.has(share) ? 1 : 0),
  }));
};

function drawCard($, event, pr, {kinds, total}) {
  const {Box, Text} = $.ui.resolve(event);
  const isTerminal = event.surface === 'terminal';
  const colorOf = (name) => COLORS[name] ?? OTHER_COLOR;
  const styleOf = ({isNow}) =>
    isNow ? {bold: true, color: 'text'} : {dimColor: true};

  return h(
    Box,
    {
      backgroundColor: 'userMessageBackground',
      borderColor: 'promptBorder',
      borderStyle: 'round',
      flexDirection: 'column',
      key: `card-${pr}`,
      paddingX: 2,
      paddingY: isTerminal ? 0 : 1,
      rowGap: isTerminal ? 0 : 0.4,
      width: CARD_COLUMNS,
    },
    h(
      Box,
      {justifyContent: 'space-between', key: 'title', width: '100%'},
      h(Text, {bold: true}, `Audit of #${pr}`),
      h(Text, null, describeSeconds(total))
    ),
    h(
      Box,
      {
        backgroundColor: 'promptBorder',
        height: isTerminal ? 1 : 0.3,
        key: 'bar',
        width: '100%',
      },
      ...readShares(kinds).map(({name, percent}) =>
        h(Box, {
          backgroundColor: colorOf(name),
          height: '100%',
          key: name,
          width: `${percent}%`,
        })
      )
    ),
    ...kinds.map((kind) =>
      h(
        Box,
        {justifyContent: 'space-between', key: kind.name, width: '100%'},
        h(
          Box,
          {columnGap: 1, key: 'name'},
          h(Text, {color: colorOf(kind.name)}, '■'),
          h(Text, styleOf(kind), kind.name)
        ),
        h(Text, {...styleOf(kind), key: 'time'}, describeSeconds(kind.seconds))
      )
    )
  );
}

function drawAudit($, event, [file, audit], now) {
  const {Box, Button, Text} = $.ui.resolve(event);
  const {pr, renewedAt} = audit;

  if (isSilent(audit, now)) {
    return [
      h(
        Text,
        {key: `row-${pr}`},
        `Audit of #${pr}: no sign of life since ${describeTime(renewedAt)}`
      ),
    ];
  }

  const progress = readKinds(audit, now);
  const isOpen = isCardOpen(file);
  const row = h(
    Box,
    {columnGap: 2, flexWrap: 'wrap', key: `row-${pr}`},
    h(
      Text,
      null,
      // The last one works now, or ended last when the next has not begun.
      `Audit of #${pr}: ${progress.kinds.at(-1).name}, ${Math.floor(progress.total / 60)} min`
    ),
    h(Button, {
      key: `details-${pr}`,
      label: isOpen ? 'Hide details' : 'Details',
      onPress: () => toggleCard($, file),
    })
  );

  return isOpen ? [drawCard($, event, pr, progress), row] : [row];
}

// The rows of every audit this session runs, each below its open card.
export function drawAudits($, event) {
  const now = Date.now();

  return getAudits().flatMap((audit) => drawAudit($, event, audit, now));
}
