/** What a child `claude -p` printed, and what refused one that failed. */

const LIMIT_PATTERN =
  /rate[ _-]?limit|usage limit|hit your (?:[\w-]+ )?limit|\b429\b/i;
const OVERLOAD_ERROR = 'overloaded_error';

type ChildOutput = {
  api_error?: unknown;
  api_error_status?: unknown;
  api_error_type?: unknown;
  is_error?: boolean;
  modelUsage?: unknown;
  result?: unknown;
  session_id?: string;
  structured_output?: unknown;
  total_cost_usd?: number;
};

/** A child's `--output-format json` result; unreadable text reads as an empty one. */
export const parseChildOutput = (text: string | undefined): ChildOutput => {
  try {
    const parsed: unknown = JSON.parse(text ?? '');

    return parsed !== null && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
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
