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
 * could not be read, which ask again after a no.
 *
 * Exit: 0, or 2 when it cannot say.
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
    effects.run('rm', ['-rf', folder]);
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

const questionFor = (
  recorded: Answer | undefined,
  hasNewReason: boolean
): 'ask' | 'no' | 'none' | 'yes' => {
  if (recorded?.answer === 'yes') return 'yes';
  if (hasNewReason) return 'ask';

  return recorded === undefined ? 'none' : 'no';
};

/** Runs the check, and records `answer` first when one is given. */
export const runSpecialistQuestion = (
  effects: Effects,
  options: Options,
  write: (text: string) => void = (text) => {
    process.stdout.write(text);
  }
): number => {
  const {answer, pr} = options;

  try {
    const file = answerFileOf(effects, options);
    const {firedPaths, unread} = readPathSignal(effects, options);
    const fired = firedPaths ?? [];
    let recorded = recordedAnswer(effects, file, pr);

    if (answer !== undefined) {
      recorded = {
        answer,
        paths: [...new Set([...(recorded?.paths ?? []), ...fired])],
        pr,
        schema: 1,
      };
      effects.mkdir(path.dirname(file));
      effects.writeFile(file, `${JSON.stringify(recorded)}\n`);
    }

    const covered = new Set(recorded?.answer === 'no' ? recorded.paths : []);
    const paths = fired.filter((firedPath) => !covered.has(firedPath));
    const question = questionFor(
      recorded,
      paths.length > 0 || unread.length > 0
    );

    write(`${JSON.stringify({paths, question, unread})}\n`);

    return SPECIALIST_QUESTION_EXIT.ok;
  } catch (error: unknown) {
    structuredError({
      code: 'specialist_question_failed',
      message: error instanceof Error ? error.message : String(error),
    });

    return SPECIALIST_QUESTION_EXIT.refused;
  }
};
