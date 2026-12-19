/** What every stage of a run is given, and the words the stages share. */
import type {Effects} from '../audit/effects.js';
import type {ChildRegistry} from '../audit/supervise.js';
import {isProse} from './scope.js';

export type SweepContext = {
  children: ChildRegistry;
  effects: Effects;
  /** The main checkout, where the ledger and the runs live. */
  mainRoot: string;
  /** The checkout whose briefs and scripts are used. */
  repoRoot: string;
  runFolder: string;
};

export type Text = 'code' | 'prose';

const textOf = ({stratum}: {stratum: string}): Text =>
  isProse(stratum) ? 'prose' : 'code';

export const isIn =
  (text: Text) =>
  (row: {stratum: string}): boolean =>
    textOf(row) === text;

export const thousandWords = (chunks: readonly {words: number}[]): number =>
  chunks.reduce((sum, {words}) => sum + words, 0) / 1000;
