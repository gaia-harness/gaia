const LOG_TAIL_LINES = 60;
// Shared by the failed jobs the check gathers, so a wide matrix stays readable.
const OTHER_JOBS_LOG_LINES = 300;

// `gh run view --log-failed` starts each line with its job's name and a tab.
const jobOf = (line: string): string =>
  line.includes('\t') ? line.slice(0, line.indexOf('\t')) : '';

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
 * itself.
 */
export const tailPerJob = (
  lines: readonly string[],
  {
    isGathered,
    ownJob,
  }: {
    isGathered: (job: string) => boolean;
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

  return [
    ...others.flatMap((jobLines) => jobLines.slice(-otherTail)),
    ...own.slice(-LOG_TAIL_LINES),
  ];
};
