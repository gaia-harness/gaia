/** What became of each fix, kept with the run so a later worktree can tell. */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {readJson, writeJson} from './run-store.js';

export type FixRecord = {isDone: boolean; note?: string};

const fixesFile = (runFolder: string): string =>
  path.join(runFolder, 'fixes.json');

export const readFixes = (
  effects: Effects,
  runFolder: string
): Record<string, FixRecord> =>
  (readJson(effects, fixesFile(runFolder)) as
    Record<string, FixRecord> | undefined) ?? {};

/** A fix once done stays done: run again, its old text is rightly gone. */
export const recordFixes = (
  effects: Effects,
  runFolder: string,
  added: Readonly<Record<string, FixRecord>>
): void => {
  effects.mkdir(runFolder);
  // Sessions fixing different areas share the file.
  effects.exclusively(`${fixesFile(runFolder)}.lock`, () => {
    const held = readFixes(effects, runFolder);

    writeJson(effects, fixesFile(runFolder), {
      ...held,
      ...Object.fromEntries(
        Object.entries(added).filter(([id]) => held[id]?.isDone !== true)
      ),
    });
  });
};
