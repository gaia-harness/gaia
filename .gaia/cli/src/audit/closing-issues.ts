/** The issues a pull request closes, and whether each one may set requirements. */
import {z} from 'zod';
import type {PullRequestContext} from './distiller-input.js';
import type {Effects} from './effects.js';
import {GH_TIMEOUT_SECONDS} from './step-helpers.js';

// The repository permissions that can open a same-repository pull request.
const WRITE_PERMISSIONS = new Set(['admin', 'write']);
// A GitHub login, an Enterprise Managed User's `name_shortcode` included;
// anything else (a bot's `name[bot]`, an unreadable author) is never put in
// an API path and is read as no write access.
const LOGIN_PATTERN = /^[\w-]+$/;

export const closingReferenceSchema = z.object({
  number: z.number(),
  repository: z
    .object({name: z.string(), owner: z.object({login: z.string()})})
    .optional(),
});

type ClosingReference = z.infer<typeof closingReferenceSchema>;

const issueSchema = z.object({
  body: z.string().nullable(),
  title: z.string(),
  user: z.object({login: z.string()}).nullable(),
});

/**
 * Whether `login` can write to the repository. Anyone can open an issue, so
 * an issue states requirements only when its author could also have opened
 * the pull request; a permission that cannot be read counts as none.
 */
const canWrite = (
  effects: Effects,
  root: string,
  login: string | undefined
): boolean => {
  if (login === undefined || !LOGIN_PATTERN.test(login)) return false;

  const permission = effects.run(
    'gh',
    [
      'api',
      `repos/{owner}/{repo}/collaborators/${login}/permission`,
      '--jq',
      '.permission',
    ],
    {cwd: root, timeoutSeconds: GH_TIMEOUT_SECONDS}
  );

  return (
    permission.exitCode === 0 && WRITE_PERMISSIONS.has(permission.stdout.trim())
  );
};

// `owner/name` of the repository `{owner}/{repo}` resolves to, lower-cased;
// empty when it cannot be read.
const thisRepository = (effects: Effects, root: string): string => {
  const read = effects.run(
    'gh',
    ['api', 'repos/{owner}/{repo}', '--jq', '.full_name'],
    {cwd: root, timeoutSeconds: GH_TIMEOUT_SECONDS}
  );

  return read.exitCode === 0 ? read.stdout.trim().toLowerCase() : '';
};

type ClosingIssues = {
  issues: PullRequestContext['issues'];
  /** Each reference left out, as `#<n>` or `<owner>/<name>#<n>`. */
  leftOut: string[];
};

/**
 * Reads each closing issue from this repository and marks whether its author
 * can write there. A reference to another repository, or one whose repository
 * cannot be told, is left out: the same number here is an unrelated issue. So
 * is an issue that cannot be read. `leftOut` names each, for the summary.
 */
export const readClosingIssues = (
  effects: Effects,
  root: string,
  references: readonly ClosingReference[]
): ClosingIssues => {
  if (references.length === 0) return {issues: [], leftOut: []};

  const repository = thisRepository(effects, root);
  const leftOut: string[] = [];
  const issues = references.flatMap(({number, repository: owning}) => {
    const owningName =
      owning === undefined ? '' : (
        `${owning.owner.login}/${owning.name}`.toLowerCase()
      );

    if (repository === '' || owningName !== repository) {
      leftOut.push(
        owningName === '' ? `#${number}` : `${owningName}#${number}`
      );

      return [];
    }

    const issue = effects.run(
      'gh',
      ['api', `repos/{owner}/{repo}/issues/${number}`],
      {cwd: root, timeoutSeconds: GH_TIMEOUT_SECONDS}
    );

    if (issue.exitCode !== 0) {
      leftOut.push(`#${number}`);

      return [];
    }

    const {body, title, user} = issueSchema.parse(JSON.parse(issue.stdout));

    return [
      {
        body: body ?? '',
        isRequirementSource: canWrite(effects, root, user?.login),
        number,
        title,
      },
    ];
  });

  return {issues, leftOut};
};
