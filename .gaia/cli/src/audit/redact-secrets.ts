import path from 'node:path';
import type {Effects} from './effects.js';
import {TIMED_OUT_EXIT} from './effects.js';
import type {QuotedRequirement, QuoteRedaction} from './requirement-quotes.js';

// One local hook run on a short text; past this it counts as unchecked.
const SECRET_HOOK_TIMEOUT_SECONDS = 30;

/** What a text or quote the hook flagged as a secret reads as. */
export const REDACTED = '[redacted: held a secret]';

/** What a text or quote the hook could not check reads as. */
export const UNCHECKED_REDACTED = '[redacted: not checked for a secret]';

type SecretCheck = 'safe' | 'secret' | 'unchecked';

const markerOf = (check: Exclude<SecretCheck, 'safe'>): string =>
  check === 'secret' ? REDACTED : UNCHECKED_REDACTED;

const redactOne = async (
  requirement: QuotedRequirement,
  check: (content: string) => Promise<SecretCheck>,
  onQuoteRedacted: ((id: string, reason: QuoteRedaction) => void) | undefined
): Promise<QuotedRequirement> => {
  const {id, quote, text} = requirement;
  // One hook run covers the usual case where neither holds a secret.
  const joined = await check(quote === undefined ? text : `${text}\n${quote}`);

  if (joined === 'safe') return requirement;

  const textCheck = await check(text);
  const quoteCheck = quote === undefined ? 'safe' : await check(quote);
  // A secret that spans the join, or a hook that fails only on the longer
  // input, flags neither part alone: redact both.
  const isNeitherFlagged = textCheck === 'safe' && quoteCheck === 'safe';
  const textReason = isNeitherFlagged ? joined : textCheck;
  const quoteReason = isNeitherFlagged ? joined : quoteCheck;

  if (quote !== undefined && quoteReason !== 'safe') {
    onQuoteRedacted?.(
      id,
      quoteReason === 'secret' ?
        'quote held a secret'
      : 'quote not checked for a secret'
    );
  }

  return {
    ...requirement,
    ...(textReason !== 'safe' && {text: markerOf(textReason)}),
    ...(quote !== undefined &&
      quoteReason !== 'safe' && {quote: markerOf(quoteReason)}),
  };
};

/**
 * Replaces any requirement text or quote the secret-write hook would refuse to
 * write, so a key pasted into a prompt never reaches the pull request. A hook
 * that cannot run, or runs past its timeout, redacts too: posting an
 * unchecked line is the unsafe direction. Once one run times out the hook is
 * not run again in the call, and every later check counts as unchecked.
 * `onQuoteRedacted` hears why each quote was redacted.
 */
export const redactSecrets = async (
  effects: Effects,
  {
    machineryRoot,
    onQuoteRedacted,
    root,
  }: {
    machineryRoot: string;
    onQuoteRedacted?: (id: string, reason: QuoteRedaction) => void;
    root: string;
  },
  requirements: readonly QuotedRequirement[]
): Promise<QuotedRequirement[]> => {
  const hook = path.join(machineryRoot, '.claude/hooks/block-secrets-write.sh');
  const state = {hasTimedOut: false};

  // The hook runs in its own process group, killed whole at the deadline: a
  // grandchild (grep, jq) left holding the output pipe would otherwise keep
  // the wait open past it.
  const check = async (content: string): Promise<SecretCheck> => {
    if (state.hasTimedOut) return 'unchecked';

    const payload = JSON.stringify({
      tool_input: {content, file_path: 'brief.md'},
      tool_name: 'Write',
    });
    const checked = await effects.runAsync('bash', [hook], {
      cwd: root,
      input: payload,
      timeoutSeconds: SECRET_HOOK_TIMEOUT_SECONDS,
    });

    if (checked.exitCode === TIMED_OUT_EXIT) state.hasTimedOut = true;

    if (checked.exitCode !== 0) return 'unchecked';

    return checked.stdout.includes('"deny"') ? 'secret' : 'safe';
  };

  const redacted: QuotedRequirement[] = [];

  for (const requirement of requirements) {
    // eslint-disable-next-line no-await-in-loop -- a timeout must be seen before the next hook run starts
    redacted.push(await redactOne(requirement, check, onQuoteRedacted));
  }

  return redacted;
};
