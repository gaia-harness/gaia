/** The shared option and context types of the advisories verb. */
import type {GhRunner, OriginReader} from './advisory-sources.js';
import type {PnpmRunner} from './run.js';

export type AdvisoriesOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  ghRunner?: GhRunner;
  now?: () => Date;
  originReader?: OriginReader;
  pnpmRunner?: PnpmRunner;
};

export type ParsedArgs = {
  countOnly: boolean;
  emit: string;
  updates: null | string;
};

export type RunContext = {
  args: ParsedArgs;
  cwd: string;
  env: NodeJS.ProcessEnv;
  manifestPatterns: readonly RegExp[];
  now: Date;
  options: AdvisoriesOptions;
  pnpmRunner: PnpmRunner;
  repoRoot: string;
};
