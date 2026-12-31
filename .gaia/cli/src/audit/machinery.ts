/**
 * The audit's trusted machinery: the prompts, checklists, scripts and agent
 * definitions that decide a verdict. The driver loads every one of them from the merge base,
 * never from the branch it audits, so a branch that weakens its own review
 * prompt or the read-only child's allow rows is still audited by the base's
 * copy. A path missing at the base refuses the audit rather than falling back
 * to the branch's copy. The project conventions and settings each child
 * would otherwise load from the audited tree (`CLAUDE.md`, `.claude/rules`,
 * `.claude/settings.json` and the hooks it registers) come from the merge base
 * too: children start with only user setting sources, and `writeChildIsolation`
 * hands them the base's copies.
 */
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import type {Effects} from './effects.js';
import {TIMED_OUT_EXIT} from './effects.js';

/**
 * Every file or folder the driver reads or runs to judge a change. Each must
 * also be in the autonomy protected set (`.gaia/autonomy-protected-paths.json`,
 * checked by a test), so an unattended fix cannot merge a weakened copy.
 */
export const trustedMachineryPaths = [
  '.gaia/audit/prompts',
  '.gaia/audit/checklists',
  '.gaia/scripts/audit-code-review-child.sh',
  '.gaia/scripts/audit-code-review-guard.sh',
  '.gaia/scripts/audit-fix-verify.sh',
  '.gaia/scripts/audit-light-route.sh',
  '.gaia/scripts/audit-frontend-oracles.sh',
  '.gaia/scripts/autonomy-lib.sh',
  '.gaia/scripts/autonomy-park.sh',
  '.gaia/scripts/machine-local-ref-lib.sh',
  '.gaia/scripts/pr-review-bundle.sh',
  '.gaia/scripts/pr-review-guard.sh',
  '.gaia/scripts/pr-wait-merge.sh',
  '.gaia/scripts/pr-wait-merge-green-lib.sh',
  '.gaia/scripts/token-pricing-lib.sh',
  '.gaia/scripts/usage.sh',
  '.gaia/scripts/worthiness-step.sh',
  '.claude/agents/audit-refuter.md',
  '.claude/agents/pr-reviewer.md',
  '.claude/agents/security-test-writer.md',
  '.claude/agents/worthiness-evaluator.md',
  '.claude/hooks/block-secrets-write.sh',
  '.claude/hooks/lib/cross-repo-refusal.sh',
] as const;

/**
 * Files the driver runs or reads that a merge base may predate, so a missing one
 * does not refuse the audit: the step that needs it says it could not, or the
 * merge base has no caller for it. Protected and offered like the trusted paths,
 * and copied with their folder.
 */
export const optionalMachineryPaths = [
  '.gaia/scripts/pr-wait-merge-workflows-lib.sh',
  '.gaia/scripts/prose-neighbours.mjs',
  '.gaia/scripts/prose-neighbours-grep.mjs',
  '.gaia/scripts/cleanse/cross-file-blocks.mjs',
  '.gaia/scripts/required-ci-checks.sh',
  '.gaia/setup-features.json',
] as const;

/**
 * The check that a rebuild of the CLI gives the committed bundles. Only GAIA's
 * own repository holds it, so the maintainer half of the protected set covers
 * it, and a merge base without it means a changed bundle gets the whole branch
 * reviewed.
 */
export const CLI_BUNDLE_CHECK = '.gaia/scripts/verify-cli-bundle-fresh.sh';

/** Copied when the merge base has it, because a copied script runs it from there. */
const CLI_BUNDLE = '.gaia/cli/gaia';

/**
 * What the copy holds: each trusted path's top two path segments, whole, so
 * the libraries a script sources beside itself resolve in the copy, plus
 * `.gaia`'s own top-level files, which scripts read relative to their folder
 * (`../autonomy-park-reasons.json`).
 */
export const machineryArchivePathspecs = (): string[] => [
  ...new Set(
    trustedMachineryPaths.map((trusted) =>
      trusted.split('/').slice(0, 2).join('/')
    )
  ),
  ':(glob).gaia/*',
];

/**
 * The audited tree's conventions and settings, copied from the merge base
 * when they exist there. Unlike the trusted paths these are optional: a repo
 * without a `CLAUDE.md` still gets audited.
 */
const projectConventionPaths = [
  'CLAUDE.md',
  '.claude/rules',
  '.claude/settings.json',
] as const;

/**
 * A `CLAUDE.md` or `.claude/rules` file below the repository root, such as
 * `apps/web/CLAUDE.md`: project memory loads these on demand when a child
 * reads under their folder, which user-only setting sources turn off. The
 * `.gaia` folder is the machinery's own and is never a convention source.
 */
const isNestedConventionFile = (file: string): boolean =>
  !file.startsWith('.gaia/') &&
  (/^.+\/CLAUDE\.md$/.test(file) || /^.+\/\.claude\/rules\/.+\.md$/.test(file));

// A stuck git (a slow or hung filesystem) must not hang preflight.
const GIT_READ_TIMEOUT_SECONDS = 120;
// The archive of the whole machinery tree is larger than a single read.
const GIT_ARCHIVE_TIMEOUT_SECONDS = 300;

const listBaseTree = (
  effects: Effects,
  {base, root}: {base: string; root: string}
): {stderr: string; tree?: string[]} => {
  const listed = effects.run(
    'git',
    ['-C', root, ...gitZArgs('ls-tree', ['-r', '--name-only', base])],
    {timeoutSeconds: GIT_READ_TIMEOUT_SECONDS}
  );

  return listed.exitCode === 0 ?
      {stderr: '', tree: splitZStream(listed.stdout)}
    : {stderr: listed.stderr};
};

// The built-in registry's paths (`_gaia_packages_builtin_registry` in
// `.claude/hooks/lib/gaia-packages.sh`), used when the base's
// `.gaia/packages.json` is absent, unreadable or names no path.
const BUILT_IN_PACKAGE_PATHS = ['apps/web'];

// `undefined` when the read timed out: a missing file falls back to the
// built-in registry, but a read that never finished must not read as missing.
const registeredPackagePaths = (
  effects: Effects,
  {base, root}: {base: string; root: string}
): string[] | undefined => {
  const shown = effects.run(
    'git',
    ['-C', root, 'show', `${base}:.gaia/packages.json`],
    {timeoutSeconds: GIT_READ_TIMEOUT_SECONDS}
  );

  if (shown.exitCode === TIMED_OUT_EXIT) return undefined;
  if (shown.exitCode !== 0) return BUILT_IN_PACKAGE_PATHS;

  try {
    const parsed: unknown = JSON.parse(shown.stdout);
    const paths =
      Array.isArray(parsed) ?
        parsed.flatMap((entry: unknown) =>
          (
            typeof entry === 'object' &&
            entry !== null &&
            'path' in entry &&
            typeof entry.path === 'string'
          ) ?
            [entry.path]
          : []
        )
      : [];

    return paths.length > 0 ? paths : BUILT_IN_PACKAGE_PATHS;
  } catch {
    return BUILT_IN_PACKAGE_PATHS;
  }
};

// The package descriptors the registry names, present in the base's tree. The
// protected-set reader errors on a missing one, and the audit reads that
// error as unprotected, so a copy without them would read every path as
// unprotected. Listed rather than globbed: an archive
// pathspec that matches nothing is an error.
const packageDescriptorFiles = (
  effects: Effects,
  input: {base: string; root: string},
  tree: readonly string[]
): string[] | undefined => {
  const present = new Set(tree);

  return registeredPackagePaths(effects, input)
    ?.map((packagePath) => path.posix.join(packagePath, 'gaia.package.json'))
    .filter((file) => present.has(file));
};

/**
 * The standard a security or fail-open finding on machinery is held to. Not a
 * trusted path: those come from the pull request base's merge base and refuse
 * the audit when missing, but this page comes from the default branch's merge
 * base, so a stacked pull request's base branch cannot supply it, and a base
 * that predates it leaves no copy, which keeps every finding in model. Copied
 * by itself, not with its folder. Protected and offered like the trusted paths.
 */
export const THREAT_MODEL_PAGE = 'wiki/concepts/Machinery Threat Model.md';

/** Where a child reads the threat model page: absent when none was copied. */
export const threatModelFile = (machineryRoot: string): string =>
  path.join(machineryRoot, THREAT_MODEL_PAGE);

// `origin/HEAD` names the default branch; a clone without it gets the usual two.
export const defaultBranchRefs = (effects: Effects, root: string): string[] => {
  const named = effects.run(
    'git',
    [
      '-C',
      root,
      'symbolic-ref',
      '--quiet',
      '--short',
      'refs/remotes/origin/HEAD',
    ],
    {timeoutSeconds: GIT_READ_TIMEOUT_SECONDS}
  );
  const ref = named.exitCode === 0 ? named.stdout.trim() : '';

  return ref === '' ? ['origin/main', 'origin/master'] : [ref];
};

const defaultBranchMergeBase = (
  effects: Effects,
  root: string
): string | undefined => {
  for (const ref of defaultBranchRefs(effects, root)) {
    const merged = effects.run('git', ['-C', root, 'merge-base', 'HEAD', ref], {
      timeoutSeconds: GIT_READ_TIMEOUT_SECONDS,
    });

    if (merged.exitCode === 0) return merged.stdout.trim();
  }

  return undefined;
};

/**
 * Copies the threat model page from the audited HEAD's merge base with the
 * default branch into the machinery copy, at its repository path. Writes
 * nothing when no merge base resolves, the page is absent there, or a read
 * fails: a missing copy keeps every finding in model, the stricter reading.
 */
const copyThreatModel = (
  effects: Effects,
  {machineryRoot, root}: {machineryRoot: string; root: string}
): void => {
  const base = defaultBranchMergeBase(effects, root);

  if (base === undefined || base === '') return;

  const shown = effects.run(
    'git',
    ['-C', root, 'show', `${base}:${THREAT_MODEL_PAGE}`],
    {timeoutSeconds: GIT_READ_TIMEOUT_SECONDS}
  );

  if (shown.exitCode !== 0) return;

  const copy = threatModelFile(machineryRoot);

  effects.mkdir(path.dirname(copy));
  effects.writeFile(copy, shown.stdout);
};

export type MachineryResult =
  {machineryRoot: string; ok: true} | {message: string; ok: false};

/**
 * Copies the trusted machinery as it stands at `base` into
 * `<auditFolder>/machinery/`, laid out as in the repository.
 */
export const materializeMachinery = (
  effects: Effects,
  input: {auditFolder: string; base: string; root: string}
): MachineryResult => {
  const {auditFolder, base, root} = input;
  const missing = trustedMachineryPaths.filter(
    (trusted) =>
      effects.run('git', ['-C', root, 'cat-file', '-e', `${base}:${trusted}`], {
        timeoutSeconds: GIT_READ_TIMEOUT_SECONDS,
      }).exitCode !== 0
  );

  if (missing.length > 0) {
    return {
      message: `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing at the merge base ${base.slice(0, 9)}; the audit loads its machinery from there, never from the branch, so merge the change that adds it first`,
      ok: false,
    };
  }

  const machineryRoot = path.join(auditFolder, 'machinery');
  const conventions = projectConventionPaths.filter(
    (convention) =>
      effects.run(
        'git',
        ['-C', root, 'cat-file', '-e', `${base}:${convention}`],
        {timeoutSeconds: GIT_READ_TIMEOUT_SECONDS}
      ).exitCode === 0
  );

  const {stderr: listError, tree} = listBaseTree(effects, {base, root});

  if (tree === undefined) {
    return {
      message: `cannot list the files at the merge base ${base.slice(0, 9)} to copy the audit machinery: ${listError.trim()}`,
      ok: false,
    };
  }

  const descriptors = packageDescriptorFiles(effects, {base, root}, tree);

  if (descriptors === undefined) {
    return {
      message: `reading .gaia/packages.json at the merge base ${base.slice(0, 9)} timed out after ${GIT_READ_TIMEOUT_SECONDS}s, so the package descriptors the protected-set reader needs cannot be copied`,
      ok: false,
    };
  }

  const nested = [
    ...tree.filter(
      (file) => isNestedConventionFile(file) || file === CLI_BUNDLE
    ),
    ...descriptors,
  ];

  effects.mkdir(machineryRoot);

  const extracted = effects.run(
    'bash',
    [
      '-c',
      'set -o pipefail; git -C "$1" archive --format=tar "$2" -- "${@:4}" | tar -x -f - -C "$3"',
      'materialize-machinery',
      root,
      base,
      machineryRoot,
      ...machineryArchivePathspecs(),
      ...conventions,
      ...nested.map((file) => `:(literal)${file}`),
    ],
    {timeoutSeconds: GIT_ARCHIVE_TIMEOUT_SECONDS}
  );

  if (extracted.exitCode !== 0) {
    return {
      message: `cannot copy the audit machinery from the merge base: ${extracted.stderr.trim()}`,
      ok: false,
    };
  }

  copyThreatModel(effects, {machineryRoot, root});

  return {machineryRoot, ok: true};
};

const unquote = (value: string): string =>
  value.startsWith("'") && value.endsWith("'") ?
    value.slice(1, -1).replaceAll("''", "'")
  : value;

/** One agent's definition in the machinery copy: its frontmatter fields and its prompt. */
export const agentDefinition = (
  effects: Pick<Effects, 'readFile'>,
  {machineryRoot, name}: {machineryRoot: string; name: string}
): {fields: ReadonlyMap<string, string>; prompt: string} => {
  const text = effects.readFile(
    path.join(machineryRoot, '.claude/agents', `${name}.md`)
  );
  const parts = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text ?? '');

  if (parts?.[1] === undefined) {
    throw new Error(`cannot read the ${name} agent definition`);
  }

  const fields = new Map(
    parts[1]
      .split('\n')
      .map((line) => /^([a-z]+):(.*)$/.exec(line))
      .filter((match) => match !== null)
      .map((match) => [match[1] ?? '', unquote((match[2] ?? '').trim())])
  );

  return {fields, prompt: (parts[2] ?? '').trim()};
};

/**
 * The `--agents` JSON for one agent definition read from the machinery copy.
 * `claude --agent <name>` alone resolves the name in the audited tree, so a
 * branch's own edit of the definition would judge that branch; a definition
 * given on the command line outranks the project's.
 */
export const agentDefinitionArgument = (
  effects: Effects,
  {machineryRoot, name}: {machineryRoot: string; name: string}
): string => {
  const {fields, prompt} = agentDefinition(effects, {machineryRoot, name});
  const tools = fields.get('tools');
  const model = fields.get('model');

  return JSON.stringify({
    [name]: {
      description: fields.get('description') ?? name,
      ...(model === undefined ? {} : {model}),
      prompt,
      ...(tools === undefined ?
        {}
      : {tools: tools.split(',').map((tool) => tool.trim())}),
    },
  });
};
