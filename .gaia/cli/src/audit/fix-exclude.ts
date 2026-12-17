/** The local git exclusions that cover untracked output while an audit runs. */
import path from 'node:path';
import {untrackedPaths} from './fix-session.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {gitText} from './step-helpers.js';

const excludeFile = (context: FlowContext): string =>
  // `--git-path` maps `info/exclude` into the common dir, so a linked
  // worktree's exclude is the one git reads.
  gitText(
    context,
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'info/exclude'
  );

// Every worktree of the clone shares the exclude file, so a read and the write
// that rests on it hold one lock beside it: a block another worktree's audit
// adds in between would be lost, and its untracked files deleted by its reset.
const editExclude = (
  {effects}: FlowContext,
  exclude: string,
  edit: (text: string) => void
): void => {
  effects.mkdir(path.dirname(exclude));
  effects.exclusively(`${exclude}.gaia-lock`, () => {
    edit(effects.readFile(exclude) ?? '');
  });
};

const excludeStart = (context: FlowContext): string =>
  `# gaia audit exclusions start ${path.basename(context.auditFolder)}`;
const excludeEnd = (context: FlowContext): string =>
  `# gaia audit exclusions end ${path.basename(context.auditFolder)}`;

// Anchored, with the pattern characters escaped, so each line matches only the
// one path it names.
const excludePattern = (file: string): string => {
  const escaped = file.replaceAll(/[*?[\\\]]/g, String.raw`\$&`);

  return `/${escaped}`;
};

/**
 * Runtime output a test run leaves untracked (an upload folder) would make
 * every baseline refuse a dirty tree; it is excluded locally in the git
 * common dir's `info/exclude` for the length of the audit, never committed,
 * and `releaseExcluded` removes it, so a work-in-progress file present at the
 * start is not hidden from the clone afterwards. Returns a function that takes
 * back what this call excluded alone, so a tree reset's clean deletes it.
 */
export const excludeUntracked = (context: FlowContext): (() => void) => {
  // A path the block fails to hide is one the tree reset's clean deletes.
  const untracked = untrackedPaths(context);

  if (untracked.length === 0) return () => undefined;

  const exclude = excludeFile(context);
  const block = [
    excludeStart(context),
    ...untracked.map((file) => excludePattern(file)),
    excludeEnd(context),
    '',
  ].join('\n');

  editExclude(context, exclude, (text) => {
    // A last line with no newline would swallow the start marker.
    const separator = text === '' || text.endsWith('\n') ? '' : '\n';

    context.effects.appendFile(exclude, `${separator}${block}`);
  });
  logEvent(context, {count: untracked.length, kind: 'excluded-untracked'});

  return () => {
    editExclude(context, exclude, (text) => {
      context.effects.writeFile(exclude, text.replace(block, ''));
    });
  };
};

/** Removes every exclusion block this audit's `excludeUntracked` appended. */
export const releaseExcluded = (context: FlowContext): void => {
  const exclude = excludeFile(context);

  if (context.effects.readFile(exclude) === undefined) return;

  editExclude(context, exclude, (text) => {
    const kept: string[] = [];
    let isInsideBlock = false;

    for (const line of text.split('\n')) {
      if (line === excludeStart(context)) isInsideBlock = true;
      else if (line === excludeEnd(context)) isInsideBlock = false;
      else if (!isInsideBlock) kept.push(line);
    }

    context.effects.writeFile(exclude, kept.join('\n'));
  });
};
