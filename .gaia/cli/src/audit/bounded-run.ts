/**
 * Runs a command under a deadline that also stops what the command leaves
 * behind, so a grandchild holding the output pipe cannot keep the caller
 * waiting past the bound.
 */
import type {ProcessResult, RunOptions} from '../util/run-process.js';
import type {FlowContext} from './state.js';

// `effects.run` has no deadline of its own, and a spawnSync timeout signals
// only the direct child, leaving a grandchild (a test worker, a dev server)
// holding the output pipe so the call never returns. This wrapper starts the
// command as its own process group (`set -m`), signals that group alone at
// the deadline, and reports a deadline as exit 124. `$SECONDS` counts whole
// wall-clock seconds and can reach the bound for a command that finished just
// inside it, so the watcher reports that it fired through its own exit status
// (9, from a TERM trap set only once it has fired, so an earlier TERM kills it
// outright), never a temp file that needs a writable TMPDIR.
// It reports a timeout only when the command itself was still running at the
// deadline: its process group also holds for a leftover grandchild, and
// `kill -0` also succeeds on an exited command not yet reaped, which `ps`
// shows as `Z`. Once the command exits, its group is stopped (TERM, then KILL
// past a five-second grace): a grandchild left in it would hold the output
// pipe, and the synchronous caller would wait on it past the bound.
// Under `set -m` both bash and each job it forks set the job's process group,
// and when the job wins, bash's own call fails with EPERM and bash prints
// `child setpgid ... Operation not permitted` on its stderr, which is the
// command's. The group is already what was asked for, so bash's stderr stays
// on /dev/null through every fork, the cleanup loop's `sleep` included, and is
// restored only for the timeout line; the command keeps the real one through
// fd 3. No job keeps fd 3 open: it is the caller's stderr pipe, and a leftover
// holder would keep the synchronous caller waiting.
const BOUNDED_RUN_SCRIPT = [
  'set -m',
  'exec 3>&2 2>/dev/null',
  // eslint-disable-next-line no-template-curly-in-string -- bash parameter expansion, not a template
  '"${@:2}" 2>&3 3>&- &',
  'child=$!',
  '(',
  '  fired=0',
  '  sleep "$1"',
  `  case $(ps -o state= -p "$child") in Z*) ;; *) kill -0 "$child" && { trap 'exit 9' TERM; fired=9; } ;; esac`,
  '  kill -TERM -- "-$child"',
  // `wait` returns on a trapped signal at once; a foreground sleep forked as
  // the signal lands would hold the trap until it ends.
  '  sleep 5 & wait "$!"',
  '  kill -KILL -- "-$child"',
  '  exit "$fired"',
  ') >/dev/null 2>&1 3>&- &',
  'watcher=$!',
  'wait "$child"',
  'status=$?',
  'kill -- "-$watcher"',
  'wait "$watcher"',
  'watched=$?',
  'if kill -TERM -- "-$child"; then',
  '  for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 -- "-$child" || break; sleep 0.5; done',
  '  kill -KILL -- "-$child"',
  'fi',
  'exec 2>&3 3>&-',
  // A caller that reports only stderr would otherwise print no cause at all.
  String.raw`[ "$watched" -ne 9 ] || { printf "timed out after %ss\n" "$1" >&2; exit 124; }`,
  'exit "$status"',
].join('\n');

/** A bounded command with the environment or stdin it runs with. */
type BoundedCommand = Pick<RunOptions, 'env' | 'input'> & {
  argv: readonly string[];
};

const asBounded = (
  command: BoundedCommand | readonly string[]
): BoundedCommand =>
  Array.isArray(command) ? {argv: command} : (command as BoundedCommand);

/**
 * Runs a command in the audited root under a deadline (exit 124 past it, with
 * `timed out after <n>s` on stderr). Its environment and stdin come only from
 * the command, never from the context.
 */
export const runBounded = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  timeoutSeconds: number,
  command: BoundedCommand | readonly string[]
): ProcessResult => {
  const {argv, env, input} = asBounded(command);

  return context.effects.run(
    'bash',
    ['-c', BOUNDED_RUN_SCRIPT, 'bounded-run', String(timeoutSeconds), ...argv],
    {cwd: context.root, env, input}
  );
};

/**
 * `runBounded` for a long step: the command leads its own process group, held
 * in the driver's child registry while it runs, so an interrupt can kill it.
 */
export const runBoundedAsync = async (
  context: Pick<FlowContext, 'effects' | 'root'>,
  timeoutSeconds: number,
  command: BoundedCommand | readonly string[]
): Promise<ProcessResult> => {
  const {argv, env, input} = asBounded(command);
  const [program = '', ...args] = argv;

  return context.effects.runAsync(program, args, {
    cwd: context.root,
    env,
    input,
    timeoutSeconds,
  });
};
