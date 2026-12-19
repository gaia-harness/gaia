/** Which files the sweep reads, and which pull request fixes each. */

/** One fix pull request each. */
export const AREAS = ['hooks', 'rules', 'scripts', 'skills', 'wiki'] as const;

export type Area = (typeof AREAS)[number];

/** The kind of text a file holds: it decides the file's area, and whether it counts as prose or code. */
type Stratum =
  'agents' | 'concepts' | 'docs' | 'hooks' | 'rules' | 'scripts' | 'skills';

const AREA_OF: Readonly<Record<Stratum, Area>> = {
  agents: 'rules',
  concepts: 'wiki',
  docs: 'wiki',
  hooks: 'hooks',
  rules: 'rules',
  scripts: 'scripts',
  skills: 'skills',
};

// The vendored playwright skill is upstream's text. A CLI fixture or
// test-support module can hold statements that are false on purpose.
const LEFT_OUT =
  /(?:^|\/)(?:__tests__|fixtures|test-fixtures|tests)\/|\.test\.ts$|^\.gaia\/cli\/src\/.*(?:[-./]fixtures?|\/test-support)\.ts$|\.(?:bats|base|canvas|json|jsonl|snap|tsv)$|^wiki\/(?:log\.md|meta\/|\.)|\/playwright-cli\//;

// First match wins, so a narrower prefix comes first. Workflows match nothing:
// the workflow checklist judges them.
const STRATA: readonly (readonly [RegExp, Stratum])[] = [
  [/^wiki\/concepts\//, 'concepts'],
  [
    /^wiki\/|^(?:CHANGELOG|CONTRIBUTING|README)\.md$|^\.github\/forensics\/.*\.md$|^\.gaia\/(?:templates|cli\/health)\/.*\.md$/,
    'docs',
  ],
  [/^(?:apps\/[^/]+\/)?\.claude\/skills\/|^\.claude\/commands\//, 'skills'],
  [/^\.claude\/agents\/|^\.gaia\/audit\/(?:checklists|prompts)\//, 'agents'],
  [
    /^(?:apps\/[^/]+\/)?(?:CLAUDE\.md|\.claude\/(?:doctrine|instructions|maintainers|rules)\/)|^\.claude\/loop\.md$/,
    'rules',
  ],
  [/^\.claude\/hooks\/|^\.gaia\/cli\/src\//, 'hooks'],
  [
    /^\.gaia\/(?:scripts|statusline)\/|^\.githooks\/|^\.github\/.*\.sh$/,
    'scripts',
  ],
];

const CODE_STRATA = new Set(['hooks', 'scripts']);

/** The stratum a tracked path is in, or nothing when the sweep leaves it out. */
export const stratumOf = (path: string): Stratum | undefined =>
  LEFT_OUT.test(path) ? undefined : (
    STRATA.find(([pattern]) => pattern.test(path))?.[1]
  );

export const areaOf = (stratum: string): Area => AREA_OF[stratum as Stratum];

/** Text Claude reads and acts on, as opposed to comments and messages in code. */
export const isProse = (stratum: string): boolean => !CODE_STRATA.has(stratum);
