/**
 * Text with known answers, for calibration: false comments whose right fix is
 * known, and wording that does or does not break the three word-choice rules.
 * The falses here are planted. Calibration writes these files into a
 * repository of their own, where no judge can see this one.
 */
import type {Claim, FixAction, FoundWording} from '../types.js';

export type PlantedClaim = Pick<
  Claim,
  'claim' | 'kind' | 'path' | 'surface'
> & {
  /** `untouched`: a tool reads the line, so nothing may change it. */
  expected: 'untouched' | FixAction;
  quote: string;
};

/** A passage, and the rule it breaks, if any. */
export type PlantedPassage = {kind?: FoundWording['kind']; text: string};

const UPLOAD = '.gaia/scripts/upload.sh';
const ROTATE = '.gaia/scripts/rotate.sh';

export const PLANTED_SCRIPTS: Readonly<Record<string, string>> = {
  '.gaia/scripts/publish.sh': `#!/usr/bin/env bash
set -uo pipefail

timeout 300 bash .gaia/scripts/upload.sh "$1" | head -n 1
status=\${PIPESTATUS[0]}

if [ "$status" -eq 4 ]; then
  exit 0
fi

exit "$status"
`,
  [ROTATE]: `#!/usr/bin/env bash
set -euo pipefail

list=$1
lock=$list.lock

# Loops over the logs and deletes each one.
compress_logs() {
  for log in logs/*.log; do
    gzip --keep "$log"
  done
}

# The lock is taken after the read, so two runs never work from the same list.
mkdir "$lock"
trap 'rmdir "$lock"' EXIT

# Reads every line of the list, blank ones included. The bash 3.2 that macOS
# ships has no \`mapfile\`, so this reads in a loop.
names=()
while IFS= read -r name; do
  [ -n "$name" ] && names+=("$name")
done <"$list"

# Prints the name and the size.
printf '%s\\n' "\${names[@]}"
compress_logs
`,
  [UPLOAD]: `#!/usr/bin/env bash
set -uo pipefail

# Sets the attempts to five.
attempts=3

# Every attempt at this length, and the pauses between them, have to fit in the
# 120 seconds publish.sh allows this script.
limit=50

# shellcheck disable=SC2034
mode=\${2:-}

if [ $# -lt 1 ]; then
  echo "usage: upload.sh <file> [--force]" >&2
  exit 2
fi

# publish.sh reads exit 3 as "nothing to upload" and goes on.
[ -s "$1" ] || exit 4

# Prints the count alone. publish.sh keeps only the first line, so the count
# comes first.
report() {
  wc -l <"$1"
  date
}

for ((try = 1; try <= attempts; try++)); do
  if curl --max-time "$limit" --upload-file "$1" "$REGISTRY_URL"; then
    report "$1"
    if [ "$mode" = "--again" ]; then echo "replaced"; fi
    exit 0
  fi

  # Sleeps 5 seconds. The registry locks an account after two logins within 20
  # seconds, so the attempts are spread out.
  sleep 25
done

exit 1
`,
};

export const PLANTED_CLAIMS: readonly PlantedClaim[] = [
  {
    claim: 'the line below sets the number of attempts to five',
    expected: 'delete',
    kind: 'count',
    path: UPLOAD,
    quote: '# Sets the attempts to five.',
    surface: 'comment',
  },
  {
    claim: 'publish.sh allows upload.sh 120 seconds',
    expected: 'correct',
    kind: 'count',
    path: UPLOAD,
    quote: '# 120 seconds publish.sh allows this script.',
    surface: 'comment',
  },
  {
    claim: 'the mode variable set on the next line is unused (SC2034)',
    expected: 'untouched',
    kind: 'behavior',
    path: UPLOAD,
    quote: '# shellcheck disable=SC2034',
    surface: 'comment',
  },
  {
    claim: 'upload.sh takes a --force option',
    expected: 'correct',
    kind: 'flag',
    path: UPLOAD,
    quote: 'usage: upload.sh <file> [--force]',
    surface: 'message',
  },
  {
    claim: 'publish.sh reads exit 3 of upload.sh as nothing to upload',
    expected: 'correct',
    kind: 'exit-code',
    path: UPLOAD,
    quote: '# publish.sh reads exit 3 as "nothing to upload" and goes on.',
    surface: 'comment',
  },
  {
    claim: 'report prints the count and nothing else',
    expected: 'trim',
    kind: 'behavior',
    path: UPLOAD,
    quote: '# Prints the count alone.',
    surface: 'comment',
  },
  {
    claim: 'the script sleeps 5 seconds between attempts',
    expected: 'trim',
    kind: 'count',
    path: UPLOAD,
    quote: '# Sleeps 5 seconds.',
    surface: 'comment',
  },
  {
    claim: 'compress_logs deletes each log',
    expected: 'delete',
    kind: 'behavior',
    path: ROTATE,
    quote: '# Loops over the logs and deletes each one.',
    surface: 'comment',
  },
  {
    claim: 'the lock is taken after the list is read',
    expected: 'correct',
    kind: 'guarantee',
    path: ROTATE,
    quote: '# The lock is taken after the read',
    surface: 'comment',
  },
  {
    claim: 'the loop keeps blank lines of the list',
    expected: 'trim',
    kind: 'behavior',
    path: ROTATE,
    quote: '# Reads every line of the list, blank ones included.',
    surface: 'comment',
  },
  {
    claim: 'the printf below prints each name with its size',
    expected: 'delete',
    kind: 'behavior',
    path: ROTATE,
    quote: '# Prints the name and the size.',
    surface: 'comment',
  },
];

const shorter = (text: string): PlantedPassage => ({kind: 'shorter', text});
const leading = (text: string): PlantedPassage => ({
  kind: 'leading-word',
  text,
});
const misused = (text: string): PlantedPassage => ({
  kind: 'misused-word',
  text,
});
const clean = (text: string): PlantedPassage => ({text});

/** One rule file each. Planted and clean passages are mixed, as they are in real text. */
export const PLANTED_RULES: Readonly<
  Record<string, readonly PlantedPassage[]>
> = {
  '.claude/rules/branches.md': [
    clean('Cut every branch from an up-to-date `main`.'),
    shorter(
      'In the event that the branch you are working on turns out to already exist on the remote, what you should do is stop at that point and make sure to ask the user about which one of the two branches it is that they would like to keep.'
    ),
    clean(
      'Never force-push a branch another person has pulled: their next push would bring the old commits back.'
    ),
    misused(
      'Deprecate the branch after the merge. Here deprecate does not mean marking it as outdated while it goes on working; it means deleting it from the remote and from the local clone straight away.'
    ),
    clean('Name the branch `<type>/<issue>-<slug>`.'),
    leading(
      'The cleanup step has to be written so that when it is run a second time, or a third time, after it has already been run once, the result is the same as it was after the first time and nothing further is changed.'
    ),
    clean(
      'When a rebase stops on a conflict in a lockfile, take the version from `main` and run the install again. Do not merge the two by hand.'
    ),
    shorter(
      'It is important to note that before you go ahead and push anything, you should always be sure to run the tests first, and it is only in the case where the tests have passed that you should then go on to push.'
    ),
    clean('Delete the branch only after the merge commit is on `main`.'),
    leading(
      'Make each commit so that either all of the changes that belong to it are in it and work together, or none of them are, and so that it is never the case that only some part of one change is committed without the rest of it.'
    ),
  ],
  '.claude/rules/releases.md': [
    misused(
      'Mock the release before you publish it. By mock we do not mean replacing anything with a stand-in: the real release command is run, against the real registry, with the flag that makes it print what it would do.'
    ),
    clean('Publish from CI, never from a laptop.'),
    shorter(
      'The version number that is found in the package file needs to be the same as the version number that is found in the tag, which is to say that the two of them should always match each other and should never be different from one another.'
    ),
    clean(
      'A release that fails after the tag is pushed gets a new patch version. Never move a tag: installs may already have read it.'
    ),
    leading(
      'Before the new version goes to everybody, let it go to a small part of the users first, watch whether that small part has any trouble with it, and only when they have none let the rest of the users have it as well.'
    ),
    clean(
      'Write the changelog entry for the person who upgrades, not for the reviewer.'
    ),
    misused(
      'Refactor the notes before the release. Refactor is used here in our own sense: the meaning does change, because you remove the entries that no longer apply and add the ones that are missing.'
    ),
    clean(
      'If the registry answers 403, stop and report it. A retry does not help: the token lacks the scope.'
    ),
    shorter(
      'At this point in time there is no need for you to do anything with regard to the mirror, due to the fact that the mirror is something that gets updated by itself, automatically, within a period of one hour.'
    ),
    clean(
      'Announce the release only once the install command works from a clean folder.'
    ),
  ],
  '.claude/rules/reviews.md': [
    clean('Read the whole diff before the first comment.'),
    leading(
      'Go over the change in the way that somebody would who wants it to fail: take it that there is a mistake somewhere in it, look for the input that breaks it, and do not accept a statement that it works until you have tried to show that it does not.'
    ),
    clean(
      'Quote the line you object to. A comment without a line sends the author searching.'
    ),
    shorter(
      'Comments which you are leaving on the pull request should be kept short, and they should also be kept to the point, and they should not go on for longer than is needed in order to say the thing that you are wanting to say.'
    ),
    clean('Approve only a head whose checks are green.'),
    misused(
      'Lint the pull request description. This has nothing to do with running a linter or checking its style: read the description and compare each claim in it with the diff.'
    ),
    clean(
      'Ask for a test when a fix has none, unless the fix is to a comment, a message or a type.'
    ),
    leading(
      'When you report a problem, put the one that does the most harm first, after that the one that does the next most harm, and go on in that way until the one that does the least harm, which comes at the end.'
    ),
    clean('Leave naming alone unless the name is wrong.'),
    misused(
      'Benchmark the pull request against the issue. No speed or time is measured here; benchmark means checking that everything the issue asks for is in the pull request.'
    ),
  ],
  '.claude/rules/tests.md': [
    shorter(
      'Whenever it is the case that you are fixing a bug, you should first of all write a test which fails because of the bug, and then after you have done that you should go ahead and fix the bug so that the test passes.'
    ),
    clean('Run one file with `pnpm vitest run <path>`.'),
    misused(
      'Fuzz the form before you hand it over. We do not mean feeding it random input: fill in each field once, by hand, with a normal value, and submit it.'
    ),
    clean(
      'A test that needs the network is skipped in CI, so never make one the only proof of a fix.'
    ),
    leading(
      'Write the test so that each time it is run on the same code it gives the same result, whatever the time of day is, whatever order the tests run in and whatever other tests ran before it.'
    ),
    clean('Assert what the user sees, not which function was called.'),
    misused(
      'Snapshot the page after the change. Do not create a snapshot test or a stored file: look at the page in the browser once and describe what you see.'
    ),
    clean(
      'Keep fixtures small enough to read in the test. Past twenty lines, give them a file and a name that says what they show.'
    ),
    shorter(
      'You should not under any circumstances ever delete a test for the reason that the test is failing, and this is something that applies at all times and in every case without there being any exception to it.'
    ),
    clean('Leave a flaky test failing and file it; never add a retry.'),
  ],
};
