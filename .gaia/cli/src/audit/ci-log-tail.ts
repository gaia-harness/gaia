const LOG_TAIL_LINES = 60;
// Shared by the run's other failed jobs, so a wide matrix stays readable.
const OTHER_JOBS_LOG_LINES = 300;

// `gh run view --log-failed` starts each line with its job's name and a tab.
const jobOf = (line: string): string =>
  line.includes('\t') ? line.slice(0, line.indexOf('\t')) : '';

/**
 * The end of each failed job's log, the check's own job last. A required job
 * that gathers other jobs' results fails with them, so its own log alone, or
 * one tail over the whole run, would lose the failure itself.
 */
export const tailPerJob = (
  lines: readonly string[],
  ownJob: string | undefined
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

  return [
    ...others.flatMap((jobLines) => jobLines.slice(-otherTail)),
    ...own.slice(-LOG_TAIL_LINES),
  ];
};
