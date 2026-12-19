/** What every step of the command is given, and how it reads flags and prints. */
import path from 'node:path';
import {parseArgs} from 'node:util';
import type {ParseArgsOptionsConfig} from 'node:util';
import type {Effects} from '../audit/effects.js';
import {ledgerFolder} from './ledger-store.js';

export type Surroundings = {
  effects: Effects;
  mainRoot: string;
  /** The worktree the command runs in. */
  repoRoot: string;
};

export const say = (text: string): void => {
  process.stdout.write(`${text}\n`);
};

export const readFlags = <Options extends ParseArgsOptionsConfig>(
  args: string[],
  options: Options
) => parseArgs({args, options, strict: true}).values;

export const readUsd = (flag: string, text: string): number => {
  const value = Number(text);

  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${flag} takes a dollar amount above 0, not ${text}`);
  }

  return value;
};

export const registerLedger = ({effects, mainRoot}: Surroundings): void => {
  const {exitCode, stderr} = effects.run(
    'bash',
    [
      path.join(mainRoot, '.gaia/scripts/notebook/notebook-lib.sh'),
      'register',
      'research',
      path.basename(ledgerFolder(mainRoot)),
      'active',
    ],
    {cwd: mainRoot}
  );

  if (exitCode !== 0) {
    throw new Error(`cannot register the ledger folder: ${stderr.trim()}`);
  }
};
