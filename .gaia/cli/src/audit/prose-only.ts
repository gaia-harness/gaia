/**
 * The mechanical proof that a change is prose only: every changed file is
 * Markdown outside the instruction set, or code whose text with comments and
 * meaningless whitespace removed is the same on both sides and whose changed
 * comments carry no directive. MDX holds code, so it is not Markdown here. A
 * proof the scanners cannot give is a refusal, never a pass: a wrong "prose
 * only" skips the review of a code change.
 */
import {stripShell} from './comment-strip-shell.js';
import {stripYaml} from './comment-strip-yaml.js';
import type {Stripped} from './comment-strip.js';
import {stripScript} from './comment-strip.js';

/** Comment text a tool parses: changing it changes behavior. */
const DIRECTIVE =
  /eslint-(?:disable|enable)|@ts-(?:expect-error|ignore|nocheck|check)|shellcheck\s+(?:disable|enable|source|shell)|prettier-ignore|(?:istanbul|c8|v8)\s+ignore|biome-ignore|oxlint-|@vitest-environment|@jsx|webpack[A-Z]|sourceMappingURL|gaia-lint-ignore|gaia:maintainer-only|\w:\s*(?:ignore|skip|disable)\b|\bnosem(?:grep)?\b|\bNOSONAR\b|kics-scan|\b(?:lgtm|codeql)\s*\[|\w-ignore\b|actionlint\s+ignore|\w(?:lint|check)[-:\s]*(?:disable|enable|ignore|allow)|\bnoqa\b|gitleaks:allow|pragma:\s*allowlist|renovate:|bats\s+(?:test|file)_tags|sanctioned copy of|subset of|knip-ignore|@refresh|^\/\/\/\s*<(?:reference|amd-)|[#@]__(?:PURE|NO_SIDE_EFFECTS)__|^\/\*\s*(?:eslint(?:-env)?\s|globals?\s|exported\s)/;

/** JSDoc a JavaScript file's type check reads. */
const JSDOC_TYPE =
  /@(?:type|typedef|template|satisfies|import|callback)\b|@(?:param|returns?|property|prop|this|enum)\s*\{/;

const JAVASCRIPT_FAMILY = /\.(?:js|jsx|mjs|cjs)$/;
const SCRIPT_FAMILY = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SHELL_FAMILY = /\.(?:sh|bash|bats)$/;
const YAML_FAMILY = /\.(?:yml|yaml)$/;
// JSX text may hold `//` that is rendered, not a comment, and the scanner does
// not track it, so a file with a closing or self-closing tag is refused.
const JSX_FAMILY = /\.(?:tsx|jsx|js)$/;
const JSX_TAG = /<\/(?:[a-z_][\w.:-]*)?\s*>|\/>/i;

const stripperFor = (
  file: string
): ((text: string) => Stripped | undefined) | undefined => {
  if (SCRIPT_FAMILY.test(file)) return stripScript;
  if (SHELL_FAMILY.test(file)) return stripShell;
  if (YAML_FAMILY.test(file)) return stripYaml;

  return undefined;
};

const isDirective = (file: string, comment: string): boolean =>
  DIRECTIVE.test(comment) ||
  (JAVASCRIPT_FAMILY.test(file) && JSDOC_TYPE.test(comment));

/**
 * A side's directive comments, each keyed by its anchor and placement too: a
 * directive applies to the code beside it, so the same text moved past code,
 * or onto or off a code line, is a change.
 */
const directiveKeys = (file: string, stripped: Stripped): string[] =>
  stripped.comments
    .flatMap((comment, index) =>
      isDirective(file, comment) ?
        [
          `${stripped.anchors[index] ?? -1}\u0000${stripped.placements[index] ?? ''}\u0000${comment}`,
        ]
      : []
    )
    .toSorted((left, right) => left.localeCompare(right));

/** One changed file, as the proof reads it: undefined text is an absent side. */
export type ProseCandidate = {
  after: string | undefined;
  before: string | undefined;
  file: string;
  isInstruction: boolean;
};

/** Why one changed file is not prose only, or undefined when it is. */
export const whyNotProse = ({
  after,
  before,
  file,
  isInstruction,
}: ProseCandidate): string | undefined => {
  if (isInstruction) return `${file} is instruction prose`;
  if (file.endsWith('.md')) return undefined;

  if (before === undefined || after === undefined) {
    return `${file} is added or deleted`;
  }

  const strip = stripperFor(file);

  if (strip === undefined) {
    return `${file} is not a file whose comments the proof reads`;
  }

  if (JSX_FAMILY.test(file) && (JSX_TAG.test(before) || JSX_TAG.test(after))) {
    return `${file} holds JSX, whose comments the proof cannot tell from text`;
  }

  const old = strip(before);
  const current = strip(after);

  if (old === undefined || current === undefined) {
    return `${file} could not be scanned`;
  }

  if (old.code !== current.code) {
    return `${file} changes code`;
  }

  return (
      directiveKeys(file, old).join('\n') ===
        directiveKeys(file, current).join('\n')
    ) ?
      undefined
    : `${file} changes a directive comment`;
};
