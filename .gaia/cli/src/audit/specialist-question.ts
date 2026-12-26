import {z} from 'zod';
/**
 * `gaia audit specialist-question --pr <n> [--root <abs worktree>]
 * [--answer yes|no]`: whether to ask a person about the specialist audit
 * before an audit run, from the pull request's changed paths alone, by the
 * same check the offer after a run uses. Read-only without `--answer`, which
 * records the person's answer in the branch's run folder first.
 *
 * Prints one JSON line. `question` is `ask`; `yes` or `no`, a recorded answer
 * that still holds; or `none`, nothing fired and nothing is recorded. `paths`
 * lists the fired paths no recorded no covers, and `unread` the inputs that
 * could not be read, which ask again after a no that did not cover them, and
 * always when the changed paths are among them. While the enforcement list
 * stays unread, a no also asks again once a path it did not cover changes. A
 * yes holds whatever changed, so with one the paths are not read and both lists
 * are empty.
 *
 * Exit: 0, or 2 when it cannot say. On 2 with a recorded no for this pull
 * request, the JSON line is `{"declined": [<paths it covers>]}`.
 */
import {tmpdir} from 'node:os';
import path from 'node:path';
import {structuredError} from '../stderr.js';
import type {Effects} from './effects.js';
import {materializeMachinery} from './machinery.js';
import {pullRequestMergeBase, runFolderOf} from './preflight.js';
import {specialistPathSignal} from './signal.js';
import {
  GH_TIMEOUT_SECONDS,
  git,
  mktempDirectory,
  parseJson,
} from './step-helpers.js';

export const SPECIALIST_QUESTION_EXIT = {ok: 0, refused: 2} as const;

type Options = {
  answer?: 'no' | 'yes';
  mainRoot: string;
  pr: number;
  root: string;
};

const answerSchema = z.object({
  answer: z.literal(['no', 'yes']),
  // The paths a no covers: they never raise the question again.
  paths: z.array(z.string()),
  pr: z.number(),
  schema: z.literal(1),
  // The unread inputs a no covers.
  unread: z.array(z.string()),
});

type Answer = z.infer<typeof answerSchema>;

type PathSignal = ReturnType<typeof specialistPathSignal>;

const baseSchema = z.object({baseRefName: z.string().min(1)});

const mergeBaseOf = (effects: Effects, {pr, root}: Options): string => {
  const view = effects.run(
    'gh',
    ['pr', 'view', String(pr), '--json', 'baseRefName'],
    {cwd: root, timeoutSeconds: GH_TIMEOUT_SECONDS}
  );
  const parsed = baseSchema.safeParse(
    view.exitCode === 0 ? parseJson(view.stdout) : undefined
  );

  if (!parsed.success) throw new Error(`cannot read PR ${pr} with gh`);

  const {baseRefName} = parsed.data;
  const base = pullRequestMergeBase(effects, root, baseRefName);

  if (base === undefined) {
    throw new Error(`no merge base with origin/${baseRefName}`);
  }

  return base;
};

const answerFileOf = (effects: Effects, {mainRoot, root}: Options): string => {
  const branch = git({effects, root}, 'branch', '--show-current').stdout.trim();
  const folder =
    branch === '' ? undefined : runFolderOf(effects, mainRoot, branch);

  if (folder === undefined) {
    throw new Error('no run folder for the checked-out branch');
  }

  return path.join(folder, 'specialist-answer.json');
};

// The path rules come from the merge base, as in a run, so the same copy of
// the machinery is made, in a folder that goes away with this check.
const readPathSignal = (effects: Effects, options: Options): PathSignal => {
  const {root} = options;
  const base = mergeBaseOf(effects, options);
  // With no listener, SIGINT or SIGTERM exits Node without running the
  // `finally` blocks below, which would leave the folder behind.
  const releaseSignals = effects.onSignal(() => {});

  try {
    const folder = mktempDirectory(
      effects,
      path.join(tmpdir(), 'gaia-specialist-question.XXXXXXXX')
    );

    if (folder === undefined) throw new Error('could not make a temp folder');

    try {
      const machinery = materializeMachinery(effects, {
        auditFolder: folder,
        base,
        root,
      });

      if (!machinery.ok) throw new Error(machinery.message);

      return specialistPathSignal({
        auditFolder: folder,
        base,
        effects,
        machineryRoot: machinery.machineryRoot,
        root,
      });
    } finally {
      if (effects.run('rm', ['-rf', folder]).exitCode !== 0) {
        process.stderr.write(
          `gaia audit: could not remove temp folder ${folder}\n`
        );
      }
    }
  } finally {
    releaseSignals();
  }
};

// Another pull request's answer, from a reused branch name, is none, and so is
// a lost or unreadable one.
const recordedAnswer = (
  effects: Effects,
  file: string,
  pr: number
): Answer | undefined => {
  const parsed = answerSchema.safeParse(
    parseJson(effects.readFile(file) ?? '')
  );

  return parsed.success && parsed.data.pr === pr ? parsed.data : undefined;
};

type Reply = {
  paths: string[];
  question: 'ask' | 'no' | 'none' | 'yes';
  unread: string[];
};

const replyTo = (effects: Effects, options: Options): Reply => {
  const {answer, pr} = options;
  const file = answerFileOf(effects, options);
  const recorded = recordedAnswer(effects, file, pr);
  const declined = recorded?.paths ?? [];
  const declinedUnread = recorded?.unread ?? [];

  const record = (paths: string[], unread: string[]): void => {
    if (answer === undefined) return;

    effects.mkdir(path.dirname(file));
    effects.writeFile(
      file,
      `${JSON.stringify({answer, paths, pr, schema: 1, unread} satisfies Answer)}\n`
    );
  };

  // Before the paths are read, so a failed read never loses a yes.
  if ((answer ?? recorded?.answer) === 'yes') {
    record(declined, declinedUnread);

    return {paths: [], question: 'yes', unread: []};
  }

  // Also before the read, so a failed one never leaves an earlier yes in force.
  record(declined, declinedUnread);

  const {firedPaths, unlistedPaths, unread} = readPathSignal(effects, options);
  const isNo = answer === 'no';
  const covered = new Set(
    isNo ? [...declined, ...(firedPaths ?? []), ...unlistedPaths] : declined
  );
  const coveredUnread = new Set(
    isNo ? [...declinedUnread, ...unread] : declinedUnread
  );

  record([...covered], [...coveredUnread]);

  const paths = (firedPaths ?? []).filter((fired) => !covered.has(fired));

  // An unreadable diff can hide a new path, so a no never covers it, this one
  // included.
  if (
    paths.length > 0 ||
    firedPaths === undefined ||
    unlistedPaths.some((changed) => !covered.has(changed)) ||
    unread.some((input) => !coveredUnread.has(input))
  ) {
    return {paths, question: 'ask', unread};
  }

  return {
    paths,
    question: (answer ?? recorded?.answer) === 'no' ? 'no' : 'none',
    unread,
  };
};

// The paths a recorded no covers, so a failed check can still report them.
const declinedPathsOf = (
  effects: Effects,
  options: Options
): string[] | undefined => {
  try {
    const recorded = recordedAnswer(
      effects,
      answerFileOf(effects, options),
      options.pr
    );

    return recorded?.answer === 'no' ? recorded.paths : undefined;
  } catch {
    // No run folder, so no record to report.
    return undefined;
  }
};

/** Prints the reply, and records `answer` first when one is given. */
export const runSpecialistQuestion = (
  effects: Effects,
  options: Options,
  write: (text: string) => void = (text) => {
    process.stdout.write(text);
  }
): number => {
  try {
    write(`${JSON.stringify(replyTo(effects, options))}\n`);

    return SPECIALIST_QUESTION_EXIT.ok;
  } catch (error: unknown) {
    const declined = declinedPathsOf(effects, options);

    if (declined !== undefined) write(`${JSON.stringify({declined})}\n`);

    structuredError({
      code: 'specialist_question_failed',
      message: error instanceof Error ? error.message : String(error),
    });

    return SPECIALIST_QUESTION_EXIT.refused;
  }
};
