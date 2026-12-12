/**
 * The pull request's sticky record that some run raised a security finding.
 * Once it exists every later run audits in full: a narrower run would have to
 * carry security findings forward, and nothing carried survives a run that
 * skips or narrows its own review. It sits in the protected audit folder,
 * which Claude's own tools cannot write or delete, and nothing in the driver
 * removes it.
 */
import path from 'node:path';
import type {Effects} from './effects.js';
import {recordDirectory} from './record.js';

type SeenLocation = {effects: Effects; mainRoot: string; pr: number};

/** The marker's file name for `pr`. */
export const securitySeenName = (pr: number): string => `security-seen-${pr}`;

/** Records that this pull request raised a security finding. */
export const markSecuritySeen = ({
  effects,
  mainRoot,
  pr,
}: SeenLocation): void => {
  const directory = recordDirectory(mainRoot);

  effects.mkdir(directory);
  effects.writeFile(
    path.join(directory, securitySeenName(pr)),
    `${effects.now().toISOString()}\n`
  );
};
