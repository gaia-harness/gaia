/** How a child `claude -p` prints, what it printed, and what refused one that failed. */

const LIMIT_PATTERN =
  /rate[ _-]?limit|usage limit|hit your (?:[\w-]+ )?limit|\b429\b/i;
const OVERLOAD_ERROR = 'overloaded_error';

type ChildOutput = {
  api_error?: unknown;
  api_error_status?: unknown;
  api_error_type?: unknown;
  is_error?: boolean;
  /** Set on output that holds no result: the child was stopped, died first or exited 0 without one. */
  isCutOff?: boolean;
  modelUsage?: unknown;
  result?: unknown;
  session_id?: string;
  structured_output?: unknown;
  total_cost_usd?: number;
};

/**
 * How a call prints. Most stream, so a hung one shows as silence; that needs
 * `--verbose`. Never stream `/code-review`, which only a `review` call runs:
 * under `stream-json` it answers with a rendered report that has no JSON and no
 * severities, where `json` returns the findings list. It then prints only at
 * its end, so its silence means nothing and only its deadline stops it.
 */
export const outputOf = (
  kind: string
): {argv: string[]; isStreamed: boolean} =>
  kind === 'review' ?
    {argv: ['--output-format', 'json'], isStreamed: false}
  : {argv: ['--output-format', 'stream-json', '--verbose'], isStreamed: true};

type StreamEvent = ChildOutput & {
  rate_limit_info?: {resetsAt?: unknown; status?: unknown};
  type?: unknown;
};

const parseObject = (text: string): StreamEvent | undefined => {
  try {
    const parsed: unknown = JSON.parse(text);

    return parsed !== null && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
};

// A stopped child can leave its last line half written; it reads as no event.
const streamEvents = (text: string): StreamEvent[] =>
  text.split('\n').flatMap((line) => parseObject(line) ?? []);

/**
 * A child's result: the one object `--output-format json` prints, or the
 * `result` event that ends a `stream-json` output or a verbose `json` array.
 * Output with neither is cut off: a child that was stopped or died, of which
 * only the session id is read, and only once a model turn is in it: the id is
 * printed before then, and resuming it finds no conversation.
 */
export const parseChildOutput = (text = ''): ChildOutput => {
  const whole = parseObject(text);

  // A stream of one event parses whole too; only its type tells it apart. An
  // array is what `json` prints when the user's settings turn `verbose` on: the
  // stream's events, on one line.
  if (
    whole !== undefined &&
    !Array.isArray(whole) &&
    (whole.type === undefined || whole.type === 'result')
  ) {
    return whole;
  }

  const events = streamEvents(text);
  const result = events.findLast(({type}) => type === 'result');

  if (result !== undefined) return result;

  const session =
    events.some(({type}) => type === 'assistant') ?
      events.find(({session_id: id}) => typeof id === 'string')
    : undefined;

  return {
    isCutOff: true,
    ...(session !== undefined && {session_id: session.session_id}),
  };
};

/**
 * When the limit that refused a child ends, in milliseconds since the epoch;
 * undefined when its output names no such time, as plain `json` never does.
 */
const limitResetOf = (text = ''): number | undefined => {
  const info = streamEvents(text).findLast(
    ({type}) => type === 'rate_limit_event'
  )?.rate_limit_info;

  return info?.status === 'rejected' && typeof info.resetsAt === 'number' ?
      info.resetsAt * 1000
    : undefined;
};

/**
 * What refused a failed child: a rate or usage limit, an overloaded API, or
 * neither. The API error fields decide when the output has any; its text
 * decides only without them, since another error's text can mention a limit. A
 * 529 with no error type can still name the overload in its text.
 */
export const refusalOf = ({
  api_error: error,
  api_error_status: status,
  api_error_type: type,
  result,
}: ChildOutput): 'limit' | 'overload' | undefined => {
  const hasFields = [error, status, type].some(
    (field) => (field ?? null) !== null
  );
  const printed = typeof result === 'string' ? result : '';
  const text = hasFields ? '' : printed;
  const overloadText = status === 529 ? printed : text;

  if (type === OVERLOAD_ERROR || overloadText.includes(OVERLOAD_ERROR)) {
    return 'overload';
  }

  return (
      status === 429 ||
        type === 'rate_limit_error' ||
        error === 'usage_limit_reached' ||
        LIMIT_PATTERN.test(text)
    ) ?
      'limit'
    : undefined;
};

/**
 * How a child ended, from what it printed, its exit code and whether that code
 * means it was stopped at a limit.
 */
export const judgeExit = (
  output: ChildOutput,
  {
    exitCode,
    isStopped,
    printed,
  }: {exitCode: number; isStopped: boolean; printed: string | undefined}
): {
  isCutOff: boolean;
  isOk: boolean;
  isRateLimited: boolean;
  isTimedOut: boolean;
  limitResetsAt: number | undefined;
} => {
  const isCutOff = output.isCutOff === true;
  // A child that printed a successful result and then would not exit was not
  // hung on its work: the answer and what it edited stand.
  const isLingering = isStopped && !isCutOff && output.is_error !== true;
  const isError =
    !isLingering && (exitCode !== 0 || !!(output.is_error ?? output.isCutOff));
  const isRateLimited = isError && refusalOf(output) !== undefined;

  return {
    isCutOff,
    isOk: !isError,
    isRateLimited,
    isTimedOut: isStopped && !isLingering,
    limitResetsAt: isRateLimited ? limitResetOf(printed) : undefined,
  };
};
