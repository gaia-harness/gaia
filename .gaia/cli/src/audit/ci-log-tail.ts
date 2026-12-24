const LOG_TAIL_LINES = 60;
// Shared by the run's other failed jobs, so a wide matrix stays readable.
const OTHER_JOBS_LOG_LINES = 300;

// `gh run view --log-failed` starts each line with its job's name and a tab.
const jobOf = (line: string): string =>
  line.includes('\t') ? line.slice(0, line.indexOf('\t')) : '';

// Each line costs its newline too. A single line over the bound is cut, so a
// job never drops out whole.
const lastWithin = (lines: readonly string[], characters: number): string[] => {
  const kept: string[] = [];
  let left = characters;

  for (const line of lines.toReversed()) {
    if (line.length >= left) {
      if (kept.length === 0) kept.push(line.slice(0, Math.max(left - 1, 0)));

      break;
    }

    kept.unshift(line);
    left -= line.length + 1;
  }

  return kept;
};

const sizeOf = (lines: readonly string[]): number =>
  lines.reduce((total, line) => total + line.length + 1, 0);

// Smallest first, so what a short job leaves unused goes to the longer ones.
const shareCharacters = (
  tails: readonly string[][],
  characters: number
): string[][] => {
  const shared = [...tails];
  const smallestFirst = tails
    .map((tail, index) => ({index, size: sizeOf(tail), tail}))
    .toSorted((first, second) => first.size - second.size);
  let left = characters;

  for (const [position, {index, tail}] of smallestFirst.entries()) {
    const kept = lastWithin(
      tail,
      Math.floor(left / (smallestFirst.length - position))
    );

    shared[index] = kept;
    left -= sizeOf(kept);
  }

  return shared;
};

/**
 * The end of each failed job's log, the check's own job last. A required job
 * that gathers other jobs' results fails with them, so its own log alone, or
 * one tail over the whole run, would lose the failure itself. `maxCharacters`
 * bounds the whole result, newlines included.
 */
export const tailPerJob = (
  lines: readonly string[],
  ownJob: string | undefined,
  maxCharacters: number
): string[] => {
  const linesByJob = new Map<string, string[]>();

  for (const line of lines) {
    const job = jobOf(line);
    const jobLines = linesByJob.get(job);

    if (jobLines === undefined) linesByJob.set(job, [line]);
    else jobLines.push(line);
  }

  const own = linesByJob.get(ownJob ?? '') ?? [];
  const others = [...linesByJob]
    .filter(([job]) => job !== (ownJob ?? ''))
    .map(([, jobLines]) => jobLines);
  const otherTail = Math.min(
    LOG_TAIL_LINES,
    Math.ceil(OTHER_JOBS_LOG_LINES / Math.max(others.length, 1))
  );

  return shareCharacters(
    [
      ...others.map((jobLines) => jobLines.slice(-otherTail)),
      own.slice(-LOG_TAIL_LINES),
    ],
    maxCharacters
  ).flat();
};
