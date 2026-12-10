/**
 * The mechanical proof that a change is prose only: every changed file is
 * Markdown outside the instruction set, or code whose text with comments and
 * whitespace removed is the same on both sides and whose changed comments
 * carry no directive. A proof the scanners cannot give is a refusal, never a
 * pass: a wrong "prose only" skips the review of a code change.
 */
import type {Stripped} from './comment-strip.js';
import {stripScript, stripShell, stripYaml} from './comment-strip.js';

/** Comment text a tool parses: changing it changes behavior. */
const DIRECTIVE =
  /eslint-(?:disable|enable)|@ts-(?:expect-error|ignore|nocheck|check)|shellcheck\s+(?:disable|enable|source|shell)|prettier-ignore|(?:istanbul|c8|v8)\s+ignore|biome-ignore|oxlint-|@vitest-environment|@jsx|webpack[A-Z]|sourceMappingURL|gaia-lint-ignore|gaia:maintainer-only|bats\s+(?:test|file)_tags|sanctioned copy of|subset of|knip-ignore|@refresh/;

/** JSDoc a JavaScript file's type check reads. */
const JSDOC_TYPE =
  /@(?:type|typedef|template|satisfies|import|callback)\b|@(?:param|returns?|property|prop|this|enum)\s*\{/;

const JAVASCRIPT_FAMILY = /\.(?:js|jsx|mjs|cjs)$/;
const SCRIPT_FAMILY = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SHELL_FAMILY = /\.(?:sh|bash|bats)$/;
const YAML_FAMILY = /\.(?:yml|yaml)$/;
const MARKDOWN = /\.(?:md|mdx)$/;

const stripperFor = (
  file: string
): ((text: string) => Stripped | undefined) | undefined => {
  if (SCRIPT_FAMILY.test(file)) return stripScript;
  if (SHELL_FAMILY.test(file)) return stripShell;
  if (YAML_FAMILY.test(file)) return stripYaml;

  return undefined;
};

const normalize = (code: string): string =>
  code
    .split('\n')
    .map((line) => line.replaceAll(/\s+/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n');

/** Comments on one side and not the other, each counted. */
const changedComments = (
  before: readonly string[],
  after: readonly string[]
): string[] => {
  const counts = new Map<string, number>();

  for (const comment of before) {
    counts.set(comment, (counts.get(comment) ?? 0) + 1);
  }

  const added = after.filter((comment) => {
    const count = counts.get(comment) ?? 0;

    if (count > 0) counts.set(comment, count - 1);

    return count === 0;
  });
  const removed = [...counts].flatMap(([comment, count]) =>
    Array.from({length: count}, () => comment)
  );

  return [...added, ...removed];
};

/** One changed file, as the proof reads it: undefined text is an absent side. */
export type ProseCandidate = {
  after: string | undefined;
  before: string | undefined;
  file: string;
  isInstruction: boolean;
};

const isDirective = (file: string, comment: string): boolean =>
  DIRECTIVE.test(comment) ||
  (JAVASCRIPT_FAMILY.test(file) && JSDOC_TYPE.test(comment));

/** Why one changed file is not prose only, or undefined when it is. */
export const whyNotProse = ({
  after,
  before,
  file,
  isInstruction,
}: ProseCandidate): string | undefined => {
  if (isInstruction) return `${file} is instruction prose`;
  if (MARKDOWN.test(file)) return undefined;

  if (before === undefined || after === undefined) {
    return `${file} is added or deleted`;
  }

  const strip = stripperFor(file);

  if (strip === undefined) {
    return `${file} is not a file whose comments the proof reads`;
  }

  const old = strip(before);
  const current = strip(after);

  if (old === undefined || current === undefined) {
    return `${file} could not be scanned`;
  }

  if (normalize(old.code) !== normalize(current.code)) {
    return `${file} changes code`;
  }

  return (
      changedComments(old.comments, current.comments).some((comment) =>
        isDirective(file, comment)
      )
    ) ?
      `${file} changes a directive comment`
    : undefined;
};
