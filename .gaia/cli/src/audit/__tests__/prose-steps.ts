/** The wording check beside a fix review, for a scripted flow whose test is not about it: it finds nothing. */
import type {FlowSteps} from '../flow-steps.js';

export const cleanWording: FlowSteps['readProse'] = async (
  _context,
  {range, step}
) => ({neighboursFile: '', range, reported: [], step});
