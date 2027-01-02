// The audits this session started, read from the small file each one's driver
// keeps while it runs. The file's name starts with the id of the session that
// ran the audit command, so a session shows no other session's audit. Drawing
// them is audit-card.js.
//
// Claude Code follows `$` across files only into `function` declarations, so
// every function that takes it here is one.

import {findCheckout} from './usage-windows.js';

const PROGRESS_FOLDER = '.gaia/local/cache/shared/audit-progress';
const AUDIT_COMMAND = /gaia["']?\s+audit\s+run\b/;
// Another command runs first, and the audit starts only after it.
const CHAINED_AUDIT_COMMAND = /[\n&;|][\s\S]*gaia["']?\s+audit\s+run\b/;
const READ_MILLISECONDS = 5000;
// An audit checks its pull request before its first step, and one that is
// refused, or whose driver keeps no file, never writes any.
const WAIT_MILLISECONDS = 300000;
// The longest a background command may run.
const CHAINED_WAIT_MILLISECONDS = 7200000;
// The driver renews its file every minute.
const SILENT_AFTER_MILLISECONDS = 180000;
// While it posts the result the driver cannot renew: the park script, which
// may take 10 minutes, blocks it.
const POSTING_SILENT_AFTER_MILLISECONDS = 600000 + SILENT_AFTER_MILLISECONDS;
const SHOWN_SILENT_MILLISECONDS = 600000;
// A computer that slept reads an old file before its driver has renewed it.
const RETURN_WAIT_MILLISECONDS = 120000;

// Each running audit by its file's name.
let audits = new Map();
const openCards = new Set();
let folder;
let readTimer;
let redrawTimer;
// Until then the timer goes on although no audit is shown.
let waitsUntil = 0;
// A read that began before `/clear` must not bring the old session's audit back.
let sessionCount = 0;

const silentAfter = ({steps}) =>
  steps.at(-1).name === 'Posting result' ?
    POSTING_SILENT_AFTER_MILLISECONDS
  : SILENT_AFTER_MILLISECONDS;

export const isSilent = (audit, now) =>
  now - audit.renewedAt >= silentAfter(audit);

const isShown = (audit, now) =>
  now - audit.renewedAt < silentAfter(audit) + SHOWN_SILENT_MILLISECONDS;

const isStep = (step) =>
  typeof step?.name === 'string' &&
  Number.isFinite(step.startedAt) &&
  (step.endedAt === undefined || Number.isFinite(step.endedAt));

// Undefined for a file of any other shape, as another version's driver may write.
const parseAudit = (text) => {
  const audit = JSON.parse(text);
  const isAudit =
    [audit?.pr, audit?.renewedAt, audit?.startedAt].every(Number.isFinite) &&
    Array.isArray(audit.steps) &&
    audit.steps.length > 0 &&
    audit.steps.every(isStep);

  return isAudit ? audit : undefined;
};

async function readAudit($, name) {
  try {
    return parseAudit(await $.fs.read(`${folder}/${name}`));
  } catch {
    return undefined;
  }
}

async function listFiles($) {
  const sessionId = await $.session.id();

  try {
    const entries = await $.fs.list(folder);

    return entries
      .map(({name}) => name)
      .filter((name) => name.startsWith(`${sessionId}.`) && name.endsWith('.json'));
  } catch {
    // Also when no audit in this checkout has made the folder yet.
    return undefined;
  }
}

function stopRedraw() {
  redrawTimer?.cancel();
  redrawTimer = undefined;
}

// The card counts seconds, so it is drawn each second, and only while one is open.
function updateRedraw($) {
  const isCounting = [...openCards].some((name) => audits.has(name));

  if (!isCounting) stopRedraw();
  else {
    redrawTimer ??= $.clock.every(1000, () => $.ui.invalidate('ui.render'));
  }
}

async function readAudits($) {
  const session = sessionCount;
  const found = new Map();
  let hasAgedOut = false;

  // A list or a read that fails says nothing about an audit already shown, so
  // what was read before stands.
  for (const name of (await listFiles($)) ?? audits.keys()) {
    const audit = (await readAudit($, name)) ?? audits.get(name);

    if (audit === undefined) continue;

    if (isShown(audit, Date.now())) found.set(name, audit);
    else if (audits.has(name)) hasAgedOut = true;
  }

  if (session !== sessionCount) return;

  if (hasAgedOut) {
    waitsUntil = Math.max(waitsUntil, Date.now() + RETURN_WAIT_MILLISECONDS);
  }

  const hadAudits = audits.size > 0;

  audits = found;

  for (const name of openCards) if (!found.has(name)) openCards.delete(name);

  updateRedraw($);

  // Another audit's file does not end a wait: the new one may not be there yet.
  if (found.size === 0 && Date.now() >= waitsUntil) stopReading();

  // The whole minutes of the row go on between two writes of the file.
  if (hadAudits || found.size > 0) $.ui.invalidate('ui.render');
}

function stopReading() {
  readTimer?.cancel();
  readTimer = undefined;
}

function startReading($) {
  readTimer ??= $.clock.every(READ_MILLISECONDS, async () => {
    try {
      await readAudits($);
    } catch {
      // The next read tries again.
    }
  });
}

async function findFolder($) {
  if (folder !== undefined) return true;

  const root = await findCheckout($);

  if (root === '') return false;

  folder = `${root}/${PROGRESS_FOLDER}`;

  return true;
}

// Looks once, and goes on reading while an audit runs or `waitMilliseconds` last.
export async function lookForAudits($, waitMilliseconds = 0) {
  try {
    if (!(await findFolder($))) return;

    waitsUntil = Math.max(waitsUntil, Date.now() + waitMilliseconds);
    await readAudits($);
    if (audits.size > 0 || Date.now() < waitsUntil) startReading($);
  } catch {
    // No row then. The next audit command looks again.
  }
}

// A session without a screen has nobody to show a row to.
export async function watchAuditCommand($, command) {
  if (!AUDIT_COMMAND.test(command)) return;

  try {
    const surfaces = await $.session.surfaces();

    if (surfaces.length === 0) return;

    await lookForAudits(
      $,
      CHAINED_AUDIT_COMMAND.test(command) ?
        CHAINED_WAIT_MILLISECONDS
      : WAIT_MILLISECONDS
    );
  } catch {
    // No row then. The audit itself does not depend on it.
  }
}

// `/clear` and `/resume` go on with another session in the same module. Only a
// resumed one can have a running audit, and its id is known a moment later.
export function endAuditSession($, reason) {
  sessionCount += 1;
  audits = new Map();
  openCards.clear();
  waitsUntil = 0;
  stopRedraw();
  stopReading();

  if (reason === 'resume' && folder !== undefined) {
    waitsUntil = Date.now() + 2 * READ_MILLISECONDS;
    startReading($);
  }
}

export const getAudits = () => [...audits];

export const isCardOpen = (name) => openCards.has(name);

export function toggleCard($, name) {
  if (openCards.has(name)) openCards.delete(name);
  else openCards.add(name);

  updateRedraw($);
  $.ui.invalidate('ui.render');
}
