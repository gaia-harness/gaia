import type {Finding} from '../state.js';
import {finding} from './fix-world.js';

/** A finding a judge redirected, whose direction no check has read yet. */
export const directed = (overrides: Partial<Finding> = {}): Finding =>
  finding({
    direction: 'Route section 6 through the merge question.',
    isDirectionUnchecked: true,
    ...overrides,
  });
