const LOG_TAIL_LINES = 60;
// Shared by the run's other failed jobs, so a wide matrix stays readable.
const OTHER_JOBS_LOG_LINES = 300;

// Each finding's log prints whole in the summary comment, and GitHub refuses a
// comment over 65,536 characters, so the CI findings of one run share these.
const FIRST_WAIT_CHARACTERS = 40_000;
const LATER_WAIT_CHARACTERS = 10_000;

/**
 * The characters the logs of one CI wait's findings share, given the findings
 * the run already holds. A wait after one that found failures gets less: both
 * sets can print in the one comment, and a fixer reads only the first.
 */
export const logCharacters = (
  held: readonly {readonly source: string}[]
): number =>
  held.some(({source}) => source === 'ci') ?
    LATER_WAIT_CHARACTERS
  : FIRST_WAIT_CHARACTERS;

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

// GitHub's job times. A `gh` answer in any other shape is no time.
const JOB_TIME = /^\d{4}-\d\d-\d\dT[\d.:]+Z$/u;

/**
 * Which of a workflow run's other jobs `ownJob` gathers, from `jobTimes`, one
 * `<name>\t<startedAt>\t<completedAt>` line per job: a job that waits on others
 * starts after they end, and one beside them starts before. A job in `required`
 * is never gathered, since it gets its own finding. A job with no time to
 * compare counts as gathered, so a failed read loses no log.
 */
export const gatheredBy = (
  jobTimes: string,
  ownJob: string | undefined,
  required: readonly string[]
): ((job: string) => boolean) => {
  const times = new Map(
    jobTimes.split('\n').map((line) => {
      const [name = '', ...stamps] = line.split('\t');

      return [
        name,
        stamps.map((stamp) => (JOB_TIME.test(stamp) ? stamp : undefined)),
      ] as const;
    })
  );
  const ownStart = times.get(ownJob ?? '')?.[0];

  return (job) => {
    if (required.includes(job)) return false;

    const end = times.get(job)?.[1];

    return ownStart === undefined || end === undefined || end <= ownStart;
  };
};

/**
 * The end of the check's own failed log, after that of each job `isGathered`
 * names. A required job that gathers other jobs' results fails with them, so
 * its own log alone, or one tail over the whole run, would lose the failure
 * itself. `maxCharacters` bounds the whole result, newlines included.
 */
export const tailPerJob = (
  lines: readonly string[],
  {
    isGathered,
    maxCharacters,
    ownJob,
  }: {
    isGathered: (job: string) => boolean;
    maxCharacters: number;
    ownJob: string | undefined;
  }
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
    .filter(([job]) => job !== (ownJob ?? '') && isGathered(job))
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
