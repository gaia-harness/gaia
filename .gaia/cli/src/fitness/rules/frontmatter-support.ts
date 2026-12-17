import {filesOfKinds} from '../context.js';
import type {RuleContext} from '../context.js';
import {splitFrontmatter} from '../markdown.js';
import type {FileKind, ProjectFile, RawFinding} from '../types.js';

export type Parsed = {
  data: Record<string, unknown>;
  error: string | undefined;
  file: ProjectFile;
  ok: boolean;
  raw: string;
};

type Inspection = Omit<RawFinding, 'file'>;

// eslint-disable-next-line @typescript-eslint/no-misused-spread -- the spread counts code points, which is the unit the Agent Skills limits use
export const codePoints = (text: string): number => [...text].length;

export const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined;

export const parsedFilesOf = (
  context: RuleContext,
  kinds: readonly FileKind[]
): readonly Parsed[] =>
  filesOfKinds(context, kinds).map((file) => {
    const frontmatter = splitFrontmatter(file.text);

    return {
      data: frontmatter.data,
      error: frontmatter.error,
      file,
      ok: frontmatter.ok,
      raw: frontmatter.raw,
    };
  });

/** The 1-indexed file line of top-level `key`, else 1. */
export const keyLine = (raw: string, key: string): number => {
  const index = raw
    .split('\n')
    .findIndex((line) => new RegExp(String.raw`^${key}[\t ]*:`).test(line));

  return index === -1 ? 1 : index + 2;
};

/** Runs `inspect` on every parsed file of `kinds`; a file that did not parse is left to `frontmatter.parse`. */
export const perFile =
  (
    kinds: readonly FileKind[],
    inspect: (parsed: Parsed) => readonly Inspection[]
  ) =>
  (context: RuleContext): readonly RawFinding[] =>
    parsedFilesOf(context, kinds)
      .filter((parsed) => parsed.ok)
      .flatMap((parsed) =>
        inspect(parsed).map((finding) => ({...finding, file: parsed.file.path}))
      );
