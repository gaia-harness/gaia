/**
 * Zod schema + read helper for `.gaia/project.json`, the committed,
 * team-shared file carrying GAIA project preferences. A missing file means
 * "no preferences recorded"; `readProjectConfig` never throws, callers
 * branch on the discriminated `status` field.
 */
import {z} from 'zod';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {isSetupDecision} from './setup-features.js';
import type {SetupDecision} from './setup-features.js';
import {summarizeZodError} from './zod-error.js';

export const ISOLATION_POLICIES = [
  'always-worktree',
  'prefer-branch',
  'prefer-worktree',
] as const;

export type IsolationPolicy = (typeof ISOLATION_POLICIES)[number];

export const isIsolationPolicy = (value: string): value is IsolationPolicy =>
  (ISOLATION_POLICIES as readonly string[]).includes(value);

export const PROJECT_MODES = ['solo', 'team'] as const;

/**
 * The strict shape of every known field, defined once. The write boundary
 * (`updateProjectConfig`) validates against it as is; `ProjectConfigSchema`
 * wraps each field so a bad value degrades instead of failing the read.
 */
export const ProjectConfigStrictShape = {
  copilot_review: z.boolean().optional(),
  fitness_commit_threshold: z.number().int().positive().optional(),
  isolation_policy: z.literal(ISOLATION_POLICIES).optional(),
  merge_approval: z.boolean().optional(),
  project_mode: z.literal(PROJECT_MODES).optional(),
  sandbox_recommended: z.boolean().optional(),
  // Values stay free strings at the write boundary so a decision value a newer
  // GAIA wrote never makes an older writer refuse the whole file.
  setup_decisions: z.record(z.string(), z.string()).optional(),
  version: z.literal(1),
};

/**
 * Read side of `setup_decisions`: keeps the entries holding a known decision
 * and drops the rest, so one unrecognized value never hides the others. A
 * non-object reads as absent.
 */
const ReadSetupDecisionsSchema = z
  .record(z.string(), z.unknown())
  .transform((entries) => {
    const known: Record<string, SetupDecision> = {};

    for (const [id, value] of Object.entries(entries)) {
      if (isSetupDecision(value)) known[id] = value;
    }

    return known;
  });

// A call rather than `field.catch(...)` at the top level, which
// unicorn/prefer-top-level-await misreads as a promise chain.
const withFallback = <Schema extends z.ZodType>(
  schema: Schema,
  fallback: z.output<Schema>
) => schema.catch(fallback);

/**
 * Every field is read permissively: an absent key, an unrecognized string,
 * and a wrong-typed value all leave the config parsing `ok` with the field
 * `undefined`, so a typo or a value a newer binary wrote never malforms the
 * whole file. The known values are enforced at the WRITE boundary
 * (`updateProjectConfig` and the CLI writers) and narrowed here so a
 * consumer can compare against a literal without re-validating.
 */
export const ProjectConfigSchema = z.object({
  copilot_review: withFallback(
    ProjectConfigStrictShape.copilot_review,
    undefined
  ),
  fitness_commit_threshold: withFallback(
    ProjectConfigStrictShape.fitness_commit_threshold,
    undefined
  ),
  isolation_policy: withFallback(
    ProjectConfigStrictShape.isolation_policy,
    undefined
  ),
  merge_approval: withFallback(
    ProjectConfigStrictShape.merge_approval,
    undefined
  ),
  project_mode: withFallback(ProjectConfigStrictShape.project_mode, undefined),
  sandbox_recommended: withFallback(
    ProjectConfigStrictShape.sandbox_recommended,
    undefined
  ),
  setup_decisions: withFallback(ReadSetupDecisionsSchema.optional(), undefined),
  // An unrecognized or absent version degrades to 1 rather than malforming
  // the config.
  version: withFallback(ProjectConfigStrictShape.version, 1),
});

type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export const projectConfigPath = (repoRoot: string): string =>
  path.join(repoRoot, '.gaia', 'project.json');

/**
 * `raw` is the unstripped `JSON.parse` output, so a key this binary does not
 * know survives a read-merge-write cycle instead of being dropped by Zod's
 * default stripping.
 */
export type ReadProjectConfigResult =
  | {config: ProjectConfig; raw: Record<string, unknown>; status: 'ok'}
  | {error: string; status: 'malformed'}
  | {status: 'missing'};

export const readProjectConfig = (
  repoRoot: string
): ReadProjectConfigResult => {
  const filePath = projectConfigPath(repoRoot);

  if (!existsSync(filePath)) return {status: 'missing'};

  let text: string;

  try {
    text = readFileSync(filePath, 'utf8');
  } catch (error) {
    return {
      error: `${filePath}: ${error instanceof Error ? error.message : String(error)}`,
      status: 'malformed',
    };
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      error: `${filePath}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      status: 'malformed',
    };
  }

  const result = ProjectConfigSchema.safeParse(parsed);

  if (!result.success) {
    return {
      error: summarizeZodError(filePath, result.error),
      status: 'malformed',
    };
  }

  // A successful object parse implies `parsed` was itself an object.
  return {
    config: result.data,
    raw: parsed as Record<string, unknown>,
    status: 'ok',
  };
};
