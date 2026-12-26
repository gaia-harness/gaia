import {vi} from 'vitest';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {finding as fixtureFinding} from '../../audit/__tests__/comment-fixtures.js';
import {summary} from '../../audit/__tests__/comment-fixtures.js';
import {renderFindingsBlock, SUMMARY_MARKER} from '../../audit/comment.js';
import * as runProcess from '../../util/run-process.js';
import {run} from '../tally.js';

export const summaryBody = (
  findings: ReturnType<typeof fixtureFinding>[]
): string => `${SUMMARY_MARKER}\n${renderFindingsBlock(summary({findings}))}`;

export const runTally = (
  window: runProcess.ProcessResult,
  history = window,
  projectClasses: readonly string[] = []
) => {
  const root = mkdtempSync(path.join(tmpdir(), 'gaia-tally-history-'));

  mkdirSync(path.join(root, '.gaia'));
  writeFileSync(
    path.join(root, '.gaia/finding-classes.json'),
    JSON.stringify({classes: projectClasses, oracle_prefixes: []})
  );
  const out: string[] = [];

  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out.push(String(chunk));

    return true;
  });
  const gh = vi
    .spyOn(runProcess, 'runGh')
    .mockImplementation((args) => (args[0] === 'api' ? history : window));

  try {
    run([], {
      cwd: root,
      declines: {check: () => ({reason: 'no_decline', status: 'resurface'})},
    });
  } finally {
    rmSync(root, {force: true, recursive: true});
  }

  return {
    gh,
    printed: JSON.parse(out.join('')) as {
      audited_pr_count: number;
      candidates: {example: unknown; finding_class: string}[];
      category_counts: {category: string; distinct_pr_count: number}[];
      gh_ok: boolean;
    },
  };
};
