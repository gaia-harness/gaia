/**
 * The detail the audit hands `autonomy-park.sh` on a parked verdict, checked
 * before the failure status posts so the status and the park land together.
 */
import {scanMachineLocal} from './comment.js';
import type {Effects} from './effects.js';
import {appendEvent} from './state.js';

// `autonomy-park.sh` refuses an empty detail or one over 2000 characters with
// exit 2. Counted in UTF-8 bytes, the most a character count under any locale
// can be, so the cut holds whatever locale the script runs in.
export const PARK_DETAIL_MAX_BYTES = 2000;

/** Stands in for a detail the park script would refuse or could not be checked. */
export const FALLBACK_PARK_DETAIL =
  'the audit parked; the audit summary comment on this pull request says why';

/** The longest prefix of whole characters within `limit` UTF-8 bytes. */
export const cutToBytes = (text: string, limit: number): string => {
  let cut = '';
  let bytes = 0;

  for (const character of text) {
    bytes += Buffer.byteLength(character);
    if (bytes > limit) break;
    cut += character;
  }

  return cut;
};

/** A park detail within the park script's limits: never empty, never over its cap. */
const parkDetail = (reason: string): string => {
  const trimmed = reason.trim();

  return trimmed === '' ?
      'the audit parked without a reason'
    : cutToBytes(trimmed, PARK_DETAIL_MAX_BYTES);
};

/**
 * A park detail the park script accepts. The script refuses (exit 2) a detail
 * its machine-local reference scan flags, so the same scan runs here first;
 * a hit, or a scan that could not run, falls back to a fixed detail rather
 * than leave a failure status with no park behind it.
 */
export const checkedParkDetail = (
  context: {
    auditFolder: string;
    effects: Effects;
    machineryRoot: string;
    root: string;
  },
  reason: string
): string => {
  const detail = parkDetail(reason);
  const scan = scanMachineLocal(context, `${detail}\n`);

  if (scan.exitCode === 0) return detail;

  appendEvent(context.effects, context.auditFolder, {
    exitCode: scan.exitCode,
    kind: 'park-detail-replaced',
  });

  return FALLBACK_PARK_DETAIL;
};
