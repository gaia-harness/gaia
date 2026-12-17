export type PnpmMemberStripInput = {
  lockfile: string;
  member: string;
  workspace: string;
};

export type PnpmMemberStripOutcome =
  | {
      detail: string;
      file: 'lockfile' | 'workspace';
      kind: 'refused';
      token: PnpmStripRefusal;
    }
  | {kind: 'noop'}
  | {
      kind: 'stripped';
      lockfile: string;
      removed: {importers: string[]; packages: string[]; snapshots: string[]};
      workspace: string;
    };

export type PnpmStripRefusal =
  | 'cli-only-key-survives'
  | 'importer-without-member'
  | 'integrity'
  | 'member-without-importer'
  | 'missing-snapshot'
  | 'unknown-lockfile-version'
  | 'unparseable';

/** Chooses which snapshot ids to drop; packages entries follow from it. */
export type PrunePolicy = (view: PruneView) => ReadonlySet<string>;

/** The reachability sets a prune policy chooses dropped snapshot ids from. */
export type PruneView = {
  memberDependencyNames: ReadonlySet<string>;
  memberReach: ReadonlySet<string>;
  restReach: ReadonlySet<string>;
  snapshotIds: readonly string[];
};

export type Refused = Extract<PnpmMemberStripOutcome, {kind: 'refused'}>;

export type Stripped = Extract<PnpmMemberStripOutcome, {kind: 'stripped'}>;

class StripRefusal extends Error {
  readonly detail: string;

  readonly file: 'lockfile' | 'workspace';

  readonly token: PnpmStripRefusal;

  constructor(
    file: 'lockfile' | 'workspace',
    token: PnpmStripRefusal,
    detail: string
  ) {
    super(`${token}: ${detail}`);
    this.detail = detail;
    this.file = file;
    this.token = token;
  }
}

export const refuse = (
  file: 'lockfile' | 'workspace',
  token: PnpmStripRefusal,
  detail: string
): never => {
  throw new StripRefusal(file, token, detail);
};

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const toRefused = (error: unknown): Refused => {
  if (error instanceof StripRefusal) {
    return {
      detail: error.detail,
      file: error.file,
      kind: 'refused',
      token: error.token,
    };
  }

  return {
    detail: messageOf(error),
    file: 'lockfile',
    kind: 'refused',
    token: 'unparseable',
  };
};
