import {
  isCommitType,
  parseConventionalCommitHeader,
} from '../util/conventional-commit.js';
import type {CommitType} from '../util/conventional-commit.js';

export type BumpKind = 'major' | 'minor' | 'patch';

/**
 * What each declared commit type contributes to the aggregate bump, before the
 * breaking marker (which outranks the type and always means major).
 *
 * Keyed by `CommitType`, so a type added to the vocabulary fails to compile
 * here until it gets a disposition. That is deliberate: `debt` and `build`
 * were in steady use with no entry, so a maintenance window of debt drains
 * plus a rebundle aggregated to no bump while every subject in it was
 * correctly formatted.
 *
 * `wiki` is the one deliberate `null`: sync commits are the tool's own
 * bookkeeping and should never force a release.
 */
const TYPE_TO_BUMP: Record<CommitType, BumpKind | null> = {
  build: 'patch',
  chore: 'patch',
  ci: 'patch',
  debt: 'patch',
  docs: 'patch',
  feat: 'minor',
  fix: 'patch',
  perf: 'patch',
  refactor: 'patch',
  // A revert changes released behavior, so it has to ship. Kept at `patch`
  // rather than inferred from what it undoes: reverting a `feat` arguably
  // warrants more, and a revert that genuinely removes a shipped capability
  // carries the `!` marker, which already outranks this table.
  revert: 'patch',
  style: 'patch',
  test: 'patch',
  wiki: null,
};

export type Commit = {
  body: string;
  subject: string;
};

export const classifyCommit = (commit: Commit): BumpKind | null => {
  const {body, subject} = commit;

  if (/(?:^|\n)BREAKING CHANGE: /u.test(body)) return 'major';

  const header = parseConventionalCommitHeader(subject);

  if (header === undefined) return null;

  const {breaking, type} = header;

  // The `!` marker is read on any type, matching Conventional Commits and the
  // wiki classifier's reading of the same grammar.
  if (breaking) return 'major';
  if (!isCommitType(type)) return null;

  return TYPE_TO_BUMP[type];
};

const RANK: Record<BumpKind, number> = {major: 3, minor: 2, patch: 1};

export const aggregateBump = (commits: readonly Commit[]): BumpKind | null => {
  let highest: BumpKind | null = null;

  for (const commit of commits) {
    const classified = classifyCommit(commit);

    if (
      classified !== null &&
      (highest === null || RANK[classified] > RANK[highest])
    ) {
      highest = classified;
    }
  }

  return highest;
};

export const applyBump = (current: string, kind: BumpKind): string => {
  const parts = current
    .split('.')
    .map((segment) => Number.parseInt(segment, 10));

  if (parts.length !== 3 || parts.some((value) => Number.isNaN(value))) {
    throw new Error(`current version is not semver: "${current}"`);
  }

  const [major, minor, patch] = parts as [number, number, number];

  if (kind === 'major') return `${major + 1}.0.0`;
  if (kind === 'minor') return `${major}.${minor + 1}.0`;

  return `${major}.${minor}.${patch + 1}`;
};
