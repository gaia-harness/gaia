/**
 * What an unattended run's summary comment says about the advisory oracles: a
 * high or critical advisory, or an oracle with no result. A person's session
 * reads the oracle table itself and reports it.
 */
import {listAnd} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import type {AuditState} from './state.js';

type OracleOutcome = NonNullable<AuditState['oracles']>;

const ORACLES = ['react-doctor', 'knip', 'advisories'] as const;

const SURFACED = /^(\d+) high\/critical surfaced/;

/** Reads the table `.gaia/scripts/audit-frontend-oracles.sh` prints; an oracle with no row did not finish. */
export const oracleOutcome = (table: string): OracleOutcome => {
  // A blank line ends the status table; an advisory table follows it, whose
  // package names can match an oracle's.
  const [statusTable = ''] = table.trim().split('\n\n');
  const rows = new Map(
    statusTable
      .split('\n')
      .map((line) => line.split('|').map((cell) => cell.trim()))
      .map(([, name = '', status = '', result = '']) => [
        name,
        {result, status},
      ])
  );
  const advisories = rows.get('advisories')?.result ?? '';
  const surfaced = SURFACED.exec(advisories)?.[1];
  // The advisory read can exit 0 with no usable answer.
  const isAdvisoryRead =
    surfaced !== undefined || advisories.startsWith('No high/critical');

  return {
    advisories: Number(surfaced ?? 0),
    unfinished: ORACLES.filter((name) => {
      const status = rows.get(name)?.status ?? '';

      return (
        status === '' ||
        status.startsWith('failed') ||
        (name === 'advisories' && !isAdvisoryRead)
      );
    }),
  };
};

/** The one line, on an unattended run whose oracles have something to tell. */
export const oracleLine = ({
  isUnattended,
  oracles,
}: AuditSummary): string | undefined => {
  if (!isUnattended || oracles === undefined) return undefined;

  const {advisories, unfinished} = oracles;
  const isOneCheck = unfinished.length === 1;
  const sentences = [
    ...(advisories === 0 ?
      []
    : [
        `The dependency check found ${advisories} high or critical ${advisories === 1 ? 'advisory; `pnpm audit` lists it' : 'advisories; `pnpm audit` lists them'}.`,
      ]),
    ...(unfinished.length === 0 ?
      []
    : [
        `${isOneCheck ? 'This check' : 'These checks'} failed or did not finish, so ${isOneCheck ? 'its' : 'their'} results are missing: ${listAnd(unfinished)}.`,
      ]),
  ];

  return sentences.length === 0 ? undefined : sentences.join(' ');
};
