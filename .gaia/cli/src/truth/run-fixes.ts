/** Turns a run's confirmed answers into edits in the caller's worktree. */
import type {Effects} from '../audit/effects.js';
import {recordFixes} from './fix-store.js';
import {applyFixes} from './fix.js';
import type {FixResult, FixRow} from './fix.js';
import {judgedTree} from './run-record.js';
import {areaOf, stratumOf} from './scope.js';
import type {Area} from './scope.js';
import {settledWordings, settleRun} from './settle.js';
import type {SettledWording} from './settle.js';
import {openTree} from './tree.js';

const areaOfFile = (file: string): Area | undefined => {
  const stratum = stratumOf(file);

  return stratum === undefined ? undefined : areaOf(stratum);
};

/** Every confirmed false the run can edit; a true sentence over wrong code is not one. */
export const claimFixes = (effects: Effects, runFolder: string): FixRow[] => {
  const tree = openTree(effects, judgedTree(runFolder));

  return settleRun(effects, runFolder, tree).claims.flatMap(
    ({claim, confirmation}) =>
      (
        confirmation === undefined ||
        confirmation.behavior_bug ||
        !confirmation.action ||
        !confirmation.old
      ) ?
        []
      : [
          {
            action: confirmation.action,
            id: claim.id,
            new: confirmation.new ?? '',
            old: confirmation.old,
            path: claim.path,
            pins: confirmation.pins,
            surface: claim.surface,
          },
        ]
  );
};

const isKept = ({check}: SettledWording): boolean => check.verdict !== 'reject';

export const wordingFixes = (effects: Effects, runFolder: string): FixRow[] =>
  settledWordings(effects, runFolder)
    .filter(isKept)
    .map(({id, new: next, old, path}) => ({
      id,
      new: next,
      old,
      path,
      pins: [],
      surface: path.endsWith('.md') ? 'doc' : 'message',
    }));

/** Applies one area's fixes under `root` and records what became of each. */
export const fixArea = (
  effects: Effects,
  runFolder: string,
  {area, isWording, root}: {area: Area; isWording: boolean; root: string}
): FixResult[] => {
  const rows = (isWording ? wordingFixes : claimFixes)(
    effects,
    runFolder
  ).filter(({path}) => areaOfFile(path) === area);
  const results = applyFixes(effects, root, rows);

  recordFixes(
    effects,
    runFolder,
    Object.fromEntries(
      results.map(({id, note, status}) => [
        id,
        {isDone: status !== 'by-hand', ...(note !== undefined && {note})},
      ])
    )
  );

  return results;
};
