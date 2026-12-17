import {FAILSAFE_SCHEMA, load} from 'js-yaml';
import {sectionOf} from './pnpm-lockfile-graph.js';
import {isRecord, messageOf, refuse} from './pnpm-member-strip-types.js';

const ENTRY_SECTIONS = ['importers', 'packages', 'snapshots'] as const;
const ENTRY_LINE = /^ {2}\S/;
const TOP_LEVEL_LINE = /^\S/;
const WORKSPACE_PACKAGES_HEADER = /^packages\s*:\s*(?:#.*)?$/;
const WORKSPACE_ITEM_MARKER = '- ';
// A line that ends the `packages:` block: anything at column 0 other than a
// comment or a zero-indent sequence item.
const WORKSPACE_BLOCK_END = /^[^\s#-]/;

type EntrySpan = {end: number; key: string; section: string; start: number};

const parseEntryKey = (line: string, index: number): string => {
  let parsed: unknown;

  try {
    parsed = load(line.trim(), {schema: FAILSAFE_SCHEMA});
  } catch {
    parsed = undefined;
  }

  const keys = isRecord(parsed) ? Object.keys(parsed) : [];

  return keys.length === 1 ?
      (keys[0] as string)
    : refuse(
        'lockfile',
        'unparseable',
        `line ${index + 1} of the dependency document is not a single entry key`
      );
};

const assertSpansMatchDocument = (
  spans: ReadonlyMap<string, ReadonlyMap<string, EntrySpan>>,
  document: Record<string, unknown>
): void => {
  for (const name of ENTRY_SECTIONS) {
    const located = spans.get(name) ?? new Map<string, EntrySpan>();
    const parsed = Object.keys(sectionOf(document, name));

    if (
      located.size !== parsed.length ||
      !parsed.every((key) => located.has(key))
    ) {
      refuse(
        'lockfile',
        'unparseable',
        `the line locator found ${located.size} ${name} entries where the parsed document has ${parsed.length}`
      );
    }
  }
};

/**
 * Locates every importers/packages/snapshots entry as a line span, from its
 * key line to its last non-blank line, and proves the spans agree with the
 * parsed document so a line edit can never remove something the analysis did
 * not see.
 */
const locateEntries = (
  lines: readonly string[],
  document: Record<string, unknown>
): Map<string, Map<string, EntrySpan>> => {
  const spans = new Map<string, Map<string, EntrySpan>>(
    ENTRY_SECTIONS.map((section) => [section, new Map()])
  );
  let section: null | string = null;
  let current: EntrySpan | null = null;

  for (const [index, line] of lines.entries()) {
    if (line !== '') {
      if (TOP_LEVEL_LINE.test(line)) {
        current = null;
        section = line.slice(0, line.indexOf(':'));
      } else if (
        ENTRY_LINE.test(line) &&
        section !== null &&
        spans.has(section)
      ) {
        const key = parseEntryKey(line, index);
        const sectionSpans = spans.get(section) as Map<string, EntrySpan>;

        if (sectionSpans.has(key) || lines[index - 1] !== '') {
          refuse(
            'lockfile',
            'unparseable',
            `${section}.${key} at line ${index + 1} is duplicated or not preceded by a blank line`
          );
        }

        current = {end: index, key, section, start: index};
        sectionSpans.set(key, current);
      } else if (current !== null) {
        current.end = index;
      }
    }
  }

  assertSpansMatchDocument(spans, document);

  return spans;
};

export const removeEntries = (
  dependencyDocument: string,
  document: Record<string, unknown>,
  removals: ReadonlyMap<string, ReadonlySet<string>>
): string => {
  const lines = dependencyDocument.split('\n');
  const spans = locateEntries(lines, document);
  const dropped = new Set<number>();

  for (const [section, keys] of removals) {
    const sectionSpans = spans.get(section) as Map<string, EntrySpan>;

    if (keys.size > 0 && keys.size >= sectionSpans.size) {
      refuse(
        'lockfile',
        'unparseable',
        `removing every ${section} entry leaves a shape this line edit cannot write`
      );
    }

    for (const key of keys) {
      const span = sectionSpans.get(key) as EntrySpan;

      // The blank separator pnpm writes before every entry goes with it, so
      // the surrounding entries keep exactly one blank line between them.
      for (let index = span.start - 1; index <= span.end; index += 1) {
        dropped.add(index);
      }
    }
  }

  return lines.filter((_, index) => !dropped.has(index)).join('\n');
};

// Workspace file

export const readWorkspacePackages = (workspace: string): string[] => {
  let parsed: unknown;

  try {
    parsed = load(workspace);
  } catch (error) {
    return refuse('workspace', 'unparseable', messageOf(error));
  }

  const packages = isRecord(parsed) ? parsed.packages : undefined;

  if (packages === undefined || packages === null) return [];

  if (
    !Array.isArray(packages) ||
    !packages.every((item) => typeof item === 'string')
  ) {
    return refuse(
      'workspace',
      'unparseable',
      'packages is not a list of strings'
    );
  }

  return packages;
};

const parseItemValue = (text: string): unknown => {
  try {
    return load(text, {schema: FAILSAFE_SCHEMA});
  } catch {
    return undefined;
  }
};

/**
 * Removes the member's list item line, matched by its parsed value so a
 * quoted spelling or a trailing comment still matches and an exact-text
 * match cannot drift when pnpm writes the file back.
 */
export const removeWorkspaceMember = (
  workspace: string,
  member: string
): string => {
  const lines = workspace.split('\n');
  const headers = lines.flatMap((line, index) =>
    WORKSPACE_PACKAGES_HEADER.test(line) ? [index] : []
  );
  const [header] = headers;

  if (headers.length !== 1 || header === undefined) {
    return refuse(
      'workspace',
      'unparseable',
      'no single block-style packages key to edit'
    );
  }

  const matches: number[] = [];

  for (let index = header + 1; index < lines.length; index += 1) {
    const line = lines[index] as string;

    if (WORKSPACE_BLOCK_END.test(line)) break;

    const item = line.trimStart();

    if (
      item.startsWith(WORKSPACE_ITEM_MARKER) &&
      parseItemValue(item.slice(WORKSPACE_ITEM_MARKER.length)) === member
    ) {
      matches.push(index);
    }
  }

  if (matches.length !== 1) {
    return refuse(
      'workspace',
      'unparseable',
      `found ${matches.length} packages item lines for ${member}, expected exactly one`
    );
  }

  return lines.filter((_, index) => index !== matches[0]).join('\n');
};
