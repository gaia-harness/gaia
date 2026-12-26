/**
 * Paths and flags a branch removed that GAIA's text still names. No model
 * reads these: a name is either there or gone.
 */
import {isCommentLine} from './gates.js';
import type {Range} from './ledger.js';
import {stratumOf} from './scope.js';
import type {Tree} from './tree.js';

export type GoneName = {
  line: number;
  name: string;
  /** Where a renamed file went. */
  now?: string;
  path: string;
};

/** The branch's merge base and its head, checked out. */
export type Trees = {base: Tree; head: Tree};

const baseName = (file: string): string =>
  file.slice(file.lastIndexOf('/') + 1);

const foldersOf = (file: string): string[] =>
  file
    .split('/')
    .slice(0, -1)
    .map((_part, index, parts) => parts.slice(0, index + 1).join('/'));

const goneFrom = (
  before: Iterable<string>,
  after: ReadonlySet<string>
): string[] => [...new Set(before)].filter((name) => !after.has(name));

/**
 * Every removed path, its folder below the top level once that is empty, and
 * its bare name, when it has an extension, once no file has it.
 */
const gonePaths = (
  {base, head}: Trees,
  renames: ReadonlyMap<string, string>
): Map<string, string | undefined> => {
  const [before, after] = [base.files(), head.files()];
  const files = goneFrom(before, new Set(after));
  const bareNames = goneFrom(
    files.map((file) => baseName(file)).filter((name) => /\w\.\w+$/.test(name)),
    new Set(after.map((file) => baseName(file)))
  );
  const folders = goneFrom(
    before.flatMap((file) => foldersOf(file)),
    new Set(after.flatMap((file) => foldersOf(file)))
  ).filter((folder) => folder.includes('/'));

  return new Map([
    ...folders.map((folder): [string, undefined] => [folder, undefined]),
    ...bareNames.map((name): [string, string | undefined] => [
      name,
      renames.get(files.find((file) => baseName(file) === name) ?? ''),
    ]),
    ...files.map((file): [string, string | undefined] => [
      file,
      renames.get(file),
    ]),
  ]);
};

// A comparison or a constant, a prefix or list test, a call, pair or object
// table that takes the flag's name, and a `parseArgs` option.
const FLAG_DECLARATIONS = [
  /'(--[a-z][\w-]*)':/g,
  /\bflag: '(--[a-z][\w-]*)'/g,
  /\bincludes\('(--[a-z][\w-]*)'\)/g,
  /=\s+["']?(--[a-z][\w-]*)["']?(?=[\s);]|$)/g,
  /\bstartsWith\('(--[a-z][\w-]*)=?'/g,
  /\btakeValue\(.*'(--[a-z][\w-]*)'/g,
  /\['(--[a-z][\w-]*)',\s*\w+\]/g,
  /'?\b([a-z][a-z-]*)'?: \{(?:[^{}]*\s)?type: '(?:boolean|string)'/g,
];

/** The flags of a shell `case` arm, such as `--root=* | -r)`. */
const caseArmFlags = (line: string): string[] =>
  (/^\s*\(?(['"]?-[^)]*)\)/.exec(line)?.[1] ?? '')
    .split('|')
    .flatMap(
      (part) =>
        /^(--[a-z][\w-]*)(?:=\*)?$/.exec(part.replaceAll(/[\s'"]/g, ''))?.[1] ??
        []
    );

const codeLines = (
  tree: Tree,
  files: readonly string[]
): (readonly string[])[] =>
  files
    .filter((file) => !file.endsWith('.md') && stratumOf(file) !== undefined)
    .map((file) =>
      (tree.lines(file) ?? []).filter((line) => !isCommentLine(line))
    );

const quotedFlags = (text: string): string[] =>
  [...text.matchAll(/(?<quote>['"])(?<flag>--[a-z][\w-]*)=?\k<quote>/g)].map(
    (match) => match.groups?.flag ?? ''
  );

/** The flags listed in a `new Set([...])`, which may span lines. */
const setFlags = (lines: readonly string[]): string[] =>
  [...lines.join('\n').matchAll(/\bnew Set\(\[([^\]]*)\]/g)].flatMap(
    ([, members = '']) => quotedFlags(members)
  );

const declaredFlags = (tree: Tree, files: readonly string[]): Set<string> =>
  new Set(
    codeLines(tree, files).flatMap((lines) => [
      ...setFlags(lines),
      ...lines.flatMap((line) => [
        ...caseArmFlags(line),
        ...FLAG_DECLARATIONS.flatMap((declaration) =>
          [...line.matchAll(declaration)].map(([, name = '']) =>
            name.startsWith('--') ? name : `--${name}`
          )
        ),
      ]),
    ])
  );

type Span = {end: number; start: number};

/** Where the line holds the name as a whole word or the end of a longer path. */
const spansOf = (line: string, name: string): Span[] => {
  const spans: Span[] = [];

  for (
    let start = line.indexOf(name);
    start !== -1;
    start = line.indexOf(name, start + 1)
  ) {
    const end = start + name.length;

    if (
      !/[\w.-]$/.test(line.slice(0, start)) &&
      !/^(?:[\w-]|\.\w)/.test(line.slice(end))
    ) {
      spans.push({end, start});
    }
  }

  return spans;
};

/**
 * The gone names a line holds. One inside a longer name that still stands, or
 * inside a longer gone one, does not count; `names` has the longest first.
 */
const namedIn = (
  line: string,
  names: readonly string[],
  standing: readonly string[]
): string[] => {
  const taken = standing.flatMap((name) => spansOf(line, name));

  return names.filter((name) => {
    const own = spansOf(line, name).filter(
      ({end, start}) =>
        !taken.some((held) => held.start <= start && end <= held.end)
    );

    taken.push(...own);

    return own.length > 0;
  });
};

/**
 * Each line of the text that names something gone, but for the lines the
 * branch wrote: a model reads those.
 */
export const findGoneNames = (
  trees: Trees,
  {
    changed,
    renames,
    written,
  }: {
    /** Every file the branch changed. */
    changed: readonly string[];
    renames: ReadonlyMap<string, string>;
    /** The lines the branch wrote. */
    written: readonly Range[];
  }
): GoneName[] => {
  const {base, head} = trees;
  const files = head.files();
  // Only a changed file can have lost a declaration. A flag the code still
  // quotes may be declared in a form no pattern reads, so it is not gone. One
  // that only comment lines quote is gone.
  const flags = goneFrom(
    declaredFlags(base, changed),
    new Set([
      ...declaredFlags(head, files),
      ...codeLines(head, files).flatMap((lines) =>
        quotedFlags(lines.join('\n'))
      ),
    ])
  );
  const gone = new Map([
    ...gonePaths(trees, renames),
    ...flags.map((flag): [string, undefined] => [flag, undefined]),
  ]);
  // The longest first, so a line is reported under the whole path it names.
  const names = [...gone]
    .map(([name]) => name)
    .toSorted((a, b) => b.length - a.length);
  // Only a name that holds a gone one can be mistaken for it.
  const longer = [
    ...new Set(
      files.flatMap((file) => [file, baseName(file), ...foldersOf(file)])
    ),
  ].filter((held) => names.some((name) => held.includes(name)));

  return (
    files
      // The changelog tells what was removed.
      .filter(
        (file) => stratumOf(file) !== undefined && file !== 'CHANGELOG.md'
      )
      .flatMap((file) => {
        const lines = head.lines(file) ?? [];
        const text = lines.join('\n');
        const near = names.filter((name) => text.includes(name));
        const standing = longer.filter((name) => text.includes(name));
        const own = written.filter(({path}) => path === file);

        return near.length === 0 ?
            []
          : lines.flatMap((line, index) => {
              const number = index + 1;

              return (
                  own.some(({end, start}) => number >= start && number <= end)
                ) ?
                  []
                : namedIn(line, near, standing).map((name) => ({
                    line: number,
                    name,
                    now: gone.get(name),
                    path: file,
                  }));
            });
      })
  );
};
