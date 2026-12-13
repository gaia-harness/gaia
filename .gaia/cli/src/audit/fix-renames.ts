/** Which of a fix's declared renames widen its scope budget. */
import path from 'node:path';
import {hasWord} from './names-file.js';
import type {FlowContext} from './state.js';
import {showAt} from './step-helpers.js';

export type Rename = {from: string; to: string};

const EXPORT_DECLARATION =
  /\bexport\s+(?:(?:default|declare|abstract|async)\s+)*(?:const|let|var|function\*?|class|type|interface|enum)\s+([\w$]+)/g;
const EXPORT_LIST = /\bexport\s+(?:type\s+)?\{([^}]*)\}/g;
const SHELL_FUNCTION = /^[\t ]*(?:function[\t ]+)?([\w:-]+)[\t ]?\(\)/gm;
// A command, path or flag spelling, which no local identifier can take.
const COMPOUND_NAME = /\w[./:-]\w/;

// Whether other files can use `name`, as `text` defines it. A local variable
// cannot, and sweeping its word would open every file that happens to hold it.
const isSharedName = (text: string, name: string): boolean =>
  COMPOUND_NAME.test(name) ||
  [...text.matchAll(EXPORT_DECLARATION), ...text.matchAll(SHELL_FUNCTION)].some(
    (match) => match[1] === name
  ) ||
  [...text.matchAll(EXPORT_LIST)].some((match) =>
    hasWord(match[1] ?? '', name)
  );

/**
 * Each declared rename of a shared name that really happened in one of
 * `files`: the finding's file, or the files that stand in for it.
 */
export const heldRenames = (
  context: FlowContext,
  files: readonly string[],
  renames: readonly Rename[]
): Rename[] => {
  if (renames.length === 0) return [];

  const texts = files.map((file) => ({
    after: context.effects.readFile(path.join(context.root, file)) ?? '',
    before: showAt(context, 'HEAD', file) ?? '',
  }));

  return renames.filter(
    ({from, to}) =>
      from !== '' &&
      to !== '' &&
      texts.some(
        ({after, before}) =>
          isSharedName(before, from) &&
          hasWord(before, from) &&
          !hasWord(after, from) &&
          hasWord(after, to)
      )
  );
};
