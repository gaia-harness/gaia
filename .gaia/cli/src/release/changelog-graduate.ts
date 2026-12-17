const UNRELEASED_HEADING = '## [Unreleased]';

type GraduateOutcome =
  | {kind: 'duplicate'}
  | {kind: 'empty-unreleased'}
  | {kind: 'no-unreleased'}
  | {kind: 'ok'; updated: string};

/**
 * What the caller reports for each outcome that refuses to graduate. Keyed by
 * outcome kind, so a new refusal fails to compile here until it has a message.
 * `duplicate` is absent deliberately: it is the idempotent no-op, not a refusal.
 */
export const GRADUATE_REFUSALS: Record<
  Exclude<GraduateOutcome['kind'], 'duplicate' | 'ok'>,
  {code: string; message: string}
> = {
  'empty-unreleased': {
    code: 'empty_unreleased_section',
    message:
      'CHANGELOG.md has an empty `## [Unreleased]` section; write the release entries under it before graduating (`release changelog --draft` renders a starting point)',
  },
  'no-unreleased': {
    code: 'no_unreleased_section',
    message: 'CHANGELOG.md has no `## [Unreleased]` heading to graduate',
  },
};

const UNRELEASED_REF_PREFIX = '[Unreleased]:';

/**
 * Maintain the Keep-a-Changelog reference-link block on graduation: repoint the
 * `[Unreleased]` compare link at the just-released version and insert a
 * `[X.Y.Z]` release-tag definition beneath it. The repo base URL is derived
 * from the existing `[Unreleased]:` target, never hardcoded; a CHANGELOG with
 * no link block (or an unrecognized `[Unreleased]` target) is left untouched.
 */
const updateLinkReferences = (body: string, newVersion: string): string => {
  const lines = body.split('\n');
  const refIndex = lines.findIndex((line) =>
    line.startsWith(UNRELEASED_REF_PREFIX)
  );

  if (refIndex === -1) {
    return body;
  }

  const target = (lines[refIndex] ?? '')
    .slice(UNRELEASED_REF_PREFIX.length)
    .trim();
  const compareIndex = target.indexOf('/compare/');

  if (compareIndex === -1) {
    return body;
  }

  const baseUrl = target.slice(0, compareIndex);

  lines.splice(
    refIndex,
    1,
    `${UNRELEASED_REF_PREFIX} ${baseUrl}/compare/v${newVersion}...HEAD`,
    `[${newVersion}]: ${baseUrl}/releases/tag/v${newVersion}`
  );

  return lines.join('\n');
};

/** A Keep-a-Changelog reference-link definition, e.g. `[1.0.0]: https://…`. */
const LINK_DEFINITION = /^\[[^\]]+\]:/u;

/**
 * Does the `## [Unreleased]` section carry anything to release? Its body runs
 * from the heading to whichever comes first: the next `## ` heading, the
 * reference-link block, or the end of the file. The link block ends it because
 * a changelog with no released version yet carries its links directly under
 * `## [Unreleased]`, where counting them as entries would date an empty
 * section.
 */
const hasUnreleasedEntries = (
  lines: readonly string[],
  unreleasedIndex: number
): boolean => {
  for (const line of lines.slice(unreleasedIndex + 1)) {
    if (line.startsWith('## ') || LINK_DEFINITION.test(line)) return false;
    if (line.trim() !== '') return true;
  }

  return false;
};

type GraduateChangelogArgs = {
  current: string;
  newVersion: string;
  today: string;
};

export const graduateChangelog = ({
  current,
  newVersion,
  today,
}: GraduateChangelogArgs): GraduateOutcome => {
  const versionHeading = `## [${newVersion}] - ${today}`;

  if (current.includes(`## [${newVersion}]`)) {
    return {kind: 'duplicate'};
  }

  const lines = current.split('\n');
  const unreleasedIndex = lines.findIndex(
    (line) => line.trim() === UNRELEASED_HEADING
  );

  if (unreleasedIndex === -1) {
    return {kind: 'no-unreleased'};
  }

  if (!hasUnreleasedEntries(lines, unreleasedIndex)) {
    return {kind: 'empty-unreleased'};
  }

  // Only the heading is replaced: the hand-written body below it is left where
  // it is, which is what makes it the released block.
  lines.splice(unreleasedIndex, 1, UNRELEASED_HEADING, '', versionHeading);

  const updated = updateLinkReferences(lines.join('\n'), newVersion);

  return {kind: 'ok', updated};
};
