/** Claims, trees and answers the gate tests share. */
import type {Tree} from './tree.js';
import type {Claim, GateResult} from './types.js';

export const claim = (index: number, over: Partial<Claim> = {}): Claim => ({
  claim: `the script exits ${index}`,
  id: `T0000${index}`,
  kind: 'exit-code',
  line: index * 10,
  path: '.gaia/scripts/a.sh',
  quote: `exits with code ${index}`,
  stratum: 'scripts',
  surface: 'comment',
  ...over,
});

export const treeOf = (files: Readonly<Record<string, string>>): Tree => ({
  files: () => Object.keys(files),
  lines: (path) => files[path]?.split('\n'),
  root: '/tree',
  search: () => [],
});

export const script = treeOf({
  '.gaia/scripts/a.sh': Array(60).fill('exit 0').join('\n'),
});

/** Whether the gate takes every row of the answer. */
export const isTaken = (result: GateResult<unknown>): boolean =>
  result.isOk && result.rejected.length === 0;

export const claims = [claim(1), claim(2), claim(3), claim(4)];

export const cite = (line: number) => [
  {end: line, path: '.gaia/scripts/a.sh', start: line},
];

export const verdict = (row: Claim, over: object = {}) => ({
  citations: cite(row.line),
  evidence: `.gaia/scripts/a.sh:${row.line} \`exit ${row.id}\` decides it`,
  id: row.id,
  line_now: row.line,
  verdict: 'true',
  ...over,
});
