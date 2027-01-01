// Stores the account's usage windows for the session, through the write command
// of .gaia/scripts/rate-limits.sh. It is the only writer of that reading: no
// hook input or transcript carries the figures, and this API has them in the
// terminal and in headless runs. Claude Desktop is not verified.

const COMMAND_TIMEOUT_MILLISECONDS = 5000;
// A person can delete a wrong reading, so unmoved figures are stored again after
// this long. The write command changes nothing when the file still holds them.
const REWRITE_AFTER_MILLISECONDS = 300000;

// `resets_at` is NaN for a window with no reset time, which JSON writes as null,
// and the write command takes null as "no reset time".
const toReading = (rateLimits) =>
  JSON.stringify({
    windows: Object.fromEntries(
      rateLimits.map(({kind, percentUsed, resetsAt}) => [
        kind,
        {
          used_percentage: Math.round(percentUsed),
          resets_at: Math.floor(Date.parse(resetsAt) / 1000),
        },
      ])
    ),
  });

// The checkout comes from the plugin's own folder, since this file also runs
// from the copy in an app's folder and the session's directory can change.
const writeReading = async ($, sessionId, reading) => {
  const checkout = await $.process.run(
    // With `GIT_DIR` set and no work tree named, git prints the `-C` folder
    // itself, so the inherited variables are dropped.
    [
      'env',
      ...['-u', 'GIT_DIR', '-u', 'GIT_WORK_TREE', '-u', 'GIT_COMMON_DIR'],
      ...['git', '-C', $.plugin.root, 'rev-parse', '--show-toplevel'],
    ],
    {timeoutMs: COMMAND_TIMEOUT_MILLISECONDS}
  );
  const root = checkout.stdout.trim();

  if (checkout.exitCode !== 0 || root === '') return false;

  const {exitCode} = await $.process.run(
    ['bash', `${root}/.gaia/scripts/rate-limits.sh`, 'write', sessionId, reading],
    {cwd: root, timeoutMs: COMMAND_TIMEOUT_MILLISECONDS}
  );

  return exitCode === 0;
};

export const register = (on) => {
  let lastWritten = '';
  let lastWrittenAt = 0;

  on('session.measure', async ($, event, next) => {
    const result = await next(event);

    try {
      if (event.rateLimits.length > 0) {
        const sessionId = await $.session.id();
        const reading = toReading(event.rateLimits);
        // `/clear` starts a new session in the same module.
        const key = `${sessionId} ${reading}`;

        const isDue =
          key !== lastWritten ||
          Date.now() - lastWrittenAt >= REWRITE_AFTER_MILLISECONDS;

        if (isDue && (await writeReading($, sessionId, reading))) {
          lastWritten = key;
          lastWrittenAt = Date.now();
        }
      }
    } catch {
      // A missing reading only leaves GAIA's usage warnings out. The next
      // measurement tries again.
    }

    return result;
  });
};
