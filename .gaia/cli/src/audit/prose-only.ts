/**
 * The mechanical proof that a change is prose only: every changed file is
 * Markdown with unchanged frontmatter and directive comments, or code whose text with comments and
 * meaningless whitespace removed is the same on both sides and whose changed
 * comments carry no directive. MDX holds code, so it is not Markdown here. A
 * proof the scanners cannot give is a refusal, never a pass: a wrong "prose
 * only" lets a code change commit as a prose fix.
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

// Directives that cover a whole file or their own line, so the number of lines
// down to the next code changes nothing. A directive not named here keeps its
// gap, which refuses rather than passes one that binds to the next line.
const GAP_FREE_DIRECTIVE =
  /(?:eslint|oxlint|stylelint)-(?:disable|enable)(?!-next-line)|@ts-(?:nocheck|check)|@vitest-environment|@jsx|@refresh|sourceMappingURL|gaia:maintainer-only|bats\s+file_tags|\bnoqa\b|gitleaks:allow|pragma:\s*allowlist(?!\s+nextline)|^\/\/\/\s*<(?:reference|amd-)|^\/\*\s*(?:eslint(?:-env)?\s|globals?\s|exported\s)/g;
// A value-set marker trailing its declaration covers that line only.
const VALUE_SET_MARKER = /sanctioned copy of|subset of/g;

// A whole-line `{/* … */}` is a comment even inside JSX. Any other comment line
// counts as one only above a statement, since JSX text may start the same way.
const JSX_COMMENT_LINE = /^\{\/\*(?:(?!\*\/).)*\*\/\}$/;
const COMMENT_LINE = /^(?:\/\/|\/\*|\*)/;
// Each is code-shaped past its keyword, so a line of prose does not match.
const STATEMENT_STARTS = [
  /^(?:async )?function \w+ ?[(<]/,
  /^(?:const|let|var) (?:[$\w]+ ?[:=]|[[{])/,
  /^(?:type|interface) \w+ ?[<={]/,
  /^export (?:default |\{)/,
  /^import ["'*{\w]/,
  /^if ?\(/,
  /^return(?: ?[(;<]|$)/,
];

const isStatementStart = (line: string): boolean => {
  const code = line.replace(/^export (?!default |\{)/, '');

  return STATEMENT_STARTS.some((pattern) => pattern.test(code));
};

/**
 * A JSX file's lines with the provable comment lines and blank lines taken out:
 * what is left holds all code and all text the scanner may mistake for a comment.
 */
const jsxResidue = (text: string): string => {
  const kept: string[] = [];
  let nextCode = '';

  for (const line of text.split('\n').toReversed()) {
    const trimmed = line.trim();

    const isProvenComment =
      trimmed === '' ||
      JSX_COMMENT_LINE.test(trimmed) ||
      (COMMENT_LINE.test(trimmed) && isStatementStart(nextCode));

    if (!isProvenComment) {
      if (!COMMENT_LINE.test(trimmed)) nextCode = trimmed;
      kept.push(line);
    }
  }

  return kept.join('\n');
};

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

const isBoundToNextLine = (comment: string, placement: string): boolean => {
  const rest = comment.replaceAll(GAP_FREE_DIRECTIVE, ' ');

  return DIRECTIVE.test(
    placement.startsWith('true:') ?
      rest.replaceAll(VALUE_SET_MARKER, ' ')
    : rest
  );
};

/**
 * A side's directive comments, each keyed by its anchor and placement, since a
 * directive applies to the code beside it: the same text moved past code or
 * onto or off a code line is a change. One that binds to the next line is keyed
 * by its gap too, so moving it nearer to or farther from the code below it is.
 */
const directiveKeys = (file: string, stripped: Stripped): string[] =>
  stripped.comments
    .flatMap((comment, index) =>
      isDirective(file, comment) ?
        [
          [
            stripped.anchors[index],
            stripped.placements[index],
            isBoundToNextLine(comment, stripped.placements[index] ?? '') ?
              stripped.gaps[index]
            : '',
            comment,
          ].join('\u0000'),
        ]
      : []
    )
    .toSorted((left, right) => left.localeCompare(right));

const blockAtStart = (body: string): string =>
  /^---\r?\n[\s\S]*?\n---[ \t]*(?:\r?\n|$)/.exec(body)?.[0] ?? '';

// Tools read Markdown frontmatter: an agent's tools and model, a rule's paths.
// Loaders may or may not skip leading blank lines and spaces, so the block is
// read both ways and a change to either reading counts. A byte order mark
// alone precedes the opening line in both.
const frontmatterOf = (text = ''): string => {
  const body = text.codePointAt(0) === 0xfe_ff ? text.slice(1) : text;

  return [blockAtStart(body), blockAtStart(body.trimStart())].join('\u0000');
};

// Directive spellings only Markdown tools use.
const MARKDOWN_DIRECTIVE = /markdownlint-|^<!--\s*#?(?:end)?region\b/;

/**
 * A page's directive comments in order, each keyed by the count of non-blank
 * lines above it and whether it stands alone on its line, so one that is
 * deleted or moved past text differs. Directive-only lines are not counted.
 */
const markdownDirectiveKeys = (text = ''): string[] => {
  const lines = text.split('\n');
  const found = [...text.matchAll(/<!--[\s\S]*?-->/g)].flatMap((match) => {
    const [comment] = match;

    if (!DIRECTIVE.test(comment) && !MARKDOWN_DIRECTIVE.test(comment)) {
      return [];
    }

    const line = text.slice(0, match.index).split('\n').length - 1;

    return [
      {
        comment,
        isAlone: lines[line]?.trim() === comment,
        line,
      },
    ];
  });
  const directiveLines = new Set(
    found.filter(({isAlone}) => isAlone).map(({line}) => line)
  );

  return found.map(({comment, isAlone, line}) => {
    const above = lines
      .slice(0, line)
      .filter(
        (candidate, index) =>
          candidate.trim() !== '' && !directiveLines.has(index)
      ).length;
    const below = line + comment.split('\n').length;
    const gap =
      isBoundToNextLine(comment, `${isAlone}:`) ?
        lines.slice(below).findIndex((candidate) => candidate.trim() !== '')
      : '';

    return [above, isAlone, gap, comment].join('\u0000');
  });
};

/** One changed file, as the proof reads it: undefined text is an absent side. */
export type ProseCandidate = {
  after: string | undefined;
  before: string | undefined;
  /** Passes a JSX file whose changed lines are provably all comments. */
  canProveJsxComments?: boolean;
  file: string;
};

/** Why one changed file is not prose only, or undefined when it is. */
export const whyNotProse = ({
  after,
  before,
  canProveJsxComments = false,
  file,
}: ProseCandidate): string | undefined => {
  if (file.endsWith('.md')) {
    if (frontmatterOf(before) !== frontmatterOf(after)) {
      return `${file} changes its frontmatter`;
    }

    return (
        markdownDirectiveKeys(before).join('\n') ===
          markdownDirectiveKeys(after).join('\n')
      ) ?
        undefined
      : `${file} changes a directive comment`;
  }

  // An added or deleted code file is a code change, readable or not.
  if (before === undefined || after === undefined) {
    return `${file} is added or deleted`;
  }

  const strip = stripperFor(file);

  if (strip === undefined) {
    return `${file} is not a file whose comments the proof reads`;
  }

  if (
    JSX_FAMILY.test(file) &&
    (JSX_TAG.test(before) || JSX_TAG.test(after)) &&
    !(canProveJsxComments && jsxResidue(before) === jsxResidue(after))
  ) {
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
