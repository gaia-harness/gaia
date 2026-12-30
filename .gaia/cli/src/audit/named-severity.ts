/** Reads the severity a model names. */
import {severities} from './state.js';
import type {Severity} from './state.js';

/** The severity `value` names, in any case; undefined when it names none. */
export const namedSeverity = (value: unknown): Severity | undefined =>
  severities.find(
    (tier) =>
      typeof value === 'string' && tier.toLowerCase() === value.toLowerCase()
  );
