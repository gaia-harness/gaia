/** How a finding and its entry in the fixer's result name and settle each other. */
import type {FixerEntry} from './fix-session.js';
import type {Finding} from './state.js';

/** The dispositions entry key the fixer copies back for a finding. */
export const findingClass = (finding: Finding): string =>
  `defect/${finding.id}`;

/**
 * Whether a finding with this entry may have been fixed. A dispute or a
 * cannot_fix is settled on its entry, whatever the tree holds. Any other
 * finding, one with no entry included, may have edited its files.
 */
export const isFixEntry = (entry: FixerEntry | undefined): boolean =>
  entry?.disposition !== 'disputed' && entry?.disposition !== 'cannot_fix';
