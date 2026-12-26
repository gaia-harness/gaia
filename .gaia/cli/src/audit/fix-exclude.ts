/** The local git exclusions that cover untracked output while an audit runs. */
import path from 'node:path';
import {escapeRegExp} from '../util/escape-regexp.js';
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
// adds in between would be lost, and its reset would move its untracked files
// out of its checkout.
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

// Ends the start line of a block appended to a file whose last line had no
// newline, so a restore takes that newline back too.
const ADDED_NEWLINE = ' (after an added newline)';

// Removes each of this audit's blocks, through its end line or the end of the
// file, with the newline its start line says was added when nothing but this
// audit's blocks follows it: another audit's block after it still needs that
// line break. Read from the last block back, so what follows is settled first.
const withoutBlocks = (context: FlowContext, text: string): string => {
  const blocks = new RegExp(
    String.raw`(\n?)^${escapeRegExp(excludeStart(context))}(${escapeRegExp(ADDED_NEWLINE)})?$[\s\S]*?(?:^${escapeRegExp(excludeEnd(context))}(?:\n|$(?![\s\S]))|(?![\s\S]))`,
    'gm'
  );
  const matches = [...text.matchAll(blocks)];
  let kept = text;

  for (const match of matches.toReversed()) {
    const [block, newline = '', added] = match;
    const after = kept.slice(match.index + block.length);
    const separator = added !== undefined && after === '' ? '' : newline;

    kept = `${kept.slice(0, match.index)}${separator}${after}`;
  }

  return kept;
};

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
 * back what this call excluded alone, so a tree reset moves it out of the
 * checkout.
 */
export const excludeUntracked = (context: FlowContext): (() => void) => {
  // A path the block fails to hide is one the tree reset moves out of the
  // checkout.
  const untracked = untrackedPaths(context);

  if (untracked.length === 0) return () => undefined;

  const exclude = excludeFile(context);
  let appended = '';

  editExclude(context, exclude, (text) => {
    // A last line with no newline would swallow the start marker.
    const isNewlineAdded = text !== '' && !text.endsWith('\n');

    appended = [
      `${isNewlineAdded ? '\n' : ''}${excludeStart(context)}${isNewlineAdded ? ADDED_NEWLINE : ''}`,
      ...untracked.map((file) => excludePattern(file)),
      excludeEnd(context),
      '',
    ].join('\n');
    context.effects.appendFile(exclude, appended);
  });
  logEvent(context, {count: untracked.length, kind: 'excluded-untracked'});

  return () => {
    editExclude(context, exclude, (text) => {
      const isLast = text.endsWith(appended);
      const block = appended.replace(/^\n/, '');

      context.effects.writeFile(
        exclude,
        isLast ?
          text.slice(0, text.length - appended.length)
        : text.replace(block, '')
      );
    });
  };
};

/** Removes every exclusion block this audit's `excludeUntracked` appended. */
export const releaseExcluded = (context: FlowContext): void => {
  const exclude = excludeFile(context);

  if (context.effects.readFile(exclude) === undefined) return;

  editExclude(context, exclude, (text) => {
    context.effects.writeFile(exclude, withoutBlocks(context, text));
  });
};
