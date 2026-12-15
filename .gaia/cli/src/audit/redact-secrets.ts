import path from 'node:path';
import type {Effects} from './effects.js';
import type {QuotedRequirement, QuoteRedaction} from './requirement-quotes.js';

// One local hook run on a short text; past this it counts as unchecked.
const SECRET_HOOK_TIMEOUT_SECONDS = 30;

/** What a redacted text or quote reads as. */
export const REDACTED = '[redacted: held a secret]';

/**
 * Replaces any requirement text or quote the secret-write hook would refuse to
 * write, so a key pasted into a prompt never reaches the PR comment. A hook
 * that cannot run, or runs past its timeout, redacts too: posting an
 * unchecked line is the unsafe direction. `onQuoteRedacted` hears why each
 * quote was redacted.
 */
export const redactSecrets = (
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
): QuotedRequirement[] => {
  const hook = path.join(machineryRoot, '.claude/hooks/block-secrets-write.sh');

  const check = (content: string): 'safe' | 'secret' | 'unchecked' => {
    const payload = JSON.stringify({
      tool_input: {content, file_path: 'brief.md'},
      tool_name: 'Write',
    });
    const checked = effects.run('bash', [hook], {
      cwd: root,
      input: payload,
      timeoutSeconds: SECRET_HOOK_TIMEOUT_SECONDS,
    });

    if (checked.exitCode !== 0) return 'unchecked';

    return checked.stdout.includes('"deny"') ? 'secret' : 'safe';
  };

  return requirements.map((requirement) => {
    const {id, quote, text} = requirement;
    // One hook run covers the usual case where neither holds a secret.
    const joined = check(quote === undefined ? text : `${text}\n${quote}`);

    if (joined === 'safe') return requirement;

    const isTextSafe = check(text) === 'safe';
    const quoteCheck = quote === undefined ? 'safe' : check(quote);
    // A secret that spans the join, or a hook that fails only on the longer
    // input, flags neither part alone: redact both.
    const isNeitherFlagged = isTextSafe && quoteCheck === 'safe';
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
      ...((!isTextSafe || isNeitherFlagged) && {text: REDACTED}),
      ...(quote !== undefined && quoteReason !== 'safe' && {quote: REDACTED}),
    };
  });
};
