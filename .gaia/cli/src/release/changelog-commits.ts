/** The git reads behind `release changelog --draft`. See `changelog.ts`. */
import type {CommandRunner} from '../util/run-process.js';

export type Commit = {
  body: string;
  subject: string;
};

const RECORD_SEPARATOR = '---END-COMMIT---';

export const collectCommits = (
  cwd: string,
  runner: CommandRunner,
  range: string
): Commit[] => {
  const result = runner(
    'git',
    ['log', '--no-merges', `--format=%s%n%b%n${RECORD_SEPARATOR}`, range],
    {cwd}
  );

  if (result.error !== undefined) {
    throw new Error(`git log failed: ${result.error.message}`);
  }

  if ((result.status ?? -1) !== 0) {
    const stderr = result.stderr.trim();

    throw new Error(`git log exited ${result.status ?? -1}: ${stderr}`);
  }

  const out = result.stdout;
  const commits: Commit[] = [];

  for (const chunk of out.split(RECORD_SEPARATOR)) {
    const trimmed = chunk.trim();

    if (trimmed !== '') {
      const lines = trimmed.split('\n');
      const subject = lines[0] ?? '';
      const body = lines.slice(1).join('\n');
      commits.push({body, subject});
    }
  }

  return commits;
};

export const lastTag = (cwd: string, runner: CommandRunner): null | string => {
  const result = runner('git', ['describe', '--tags', '--abbrev=0'], {cwd});

  if (result.error !== undefined) return null;
  if ((result.status ?? -1) !== 0) return null;
  const out = result.stdout.trim();

  if (out.length === 0) return null;

  return out;
};
