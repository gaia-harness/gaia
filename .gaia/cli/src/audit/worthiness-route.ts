/** What the worthiness step's `route` answers: the changed tests, and the story files it could not read. */
import {z} from 'zod';
import type {ProcessResult} from '../util/run-process.js';
import {parseJson} from './step-helpers.js';

export type RouteElement = {
  artifact: null | string;
  /** The pull request wrote a line of it. */
  authored?: boolean;
  /** The artifact of the earlier verdict, on a test asked about again. */
  complaint?: string;
  file: string;
  firstLine: number;
  fullName: string;
  /** When the stored verdict was given; null when there is none. */
  judgedAt?: null | string;
  route: string;
  signal: string;
  /** The stored verdict, which a `settled` route hides; a step from before it prints none. */
  verdict?: null | string;
};

export const testOf = ({
  file,
  fullName,
  signal,
}: Pick<RouteElement, 'file' | 'fullName' | 'signal'>): string =>
  JSON.stringify([file, fullName, signal]);

const isRouteElement = (value: unknown): value is RouteElement => {
  if (value === null || typeof value !== 'object') return false;

  const element = value as Record<string, unknown>;

  return (
    typeof element.file === 'string' &&
    typeof element.fullName === 'string' &&
    typeof element.route === 'string'
  );
};

const STORY_FILE = /\.stories\.[jt]sx?$/;

/** The stories the fix gate reads: those the fix changed (`paths`), and those it reports fixed. */
export const storiesToCheck = (
  paths: readonly string[] | undefined,
  claimed: readonly string[] | undefined
): string[] => [
  ...new Set([
    ...(paths ?? []).filter((file) => STORY_FILE.test(file)),
    ...(claimed ?? []),
  ]),
];

/** The step's exit when it could not read some story files: it then prints an object that lists them beside the tests it could read. */
export const UNREADABLE_EXIT = 4;

const routedSchema = z.object({
  tests: z.array(z.unknown()),
  unreadable: z
    .array(
      z.object({
        file: z.string(),
        isOldFormat: z.boolean(),
        reason: z.string(),
      })
    )
    .min(1),
});

/** A changed story file the extractor refused. */
export type UnreadTest = {
  file: string;
  /** It is in a format from before CSF Next. */
  isOldFormat: boolean;
  /** The extractor's own words, without its name. */
  reason: string;
};

type Routed = {
  elements: RouteElement[];
  unread: readonly UnreadTest[];
};

export const parseRoutes = ({
  exitCode,
  stdout,
}: ProcessResult): Routed | undefined => {
  const parsed = parseJson(stdout === '' ? '[]' : stdout);

  if (exitCode === 0) {
    return Array.isArray(parsed) ?
        {elements: parsed.filter(isRouteElement), unread: []}
      : undefined;
  }

  if (exitCode !== UNREADABLE_EXIT) return undefined;

  const {data} = routedSchema.safeParse(parsed);

  return (
    data && {
      elements: data.tests.filter(isRouteElement),
      unread: data.unreadable.map((entry) => ({
        ...entry,
        reason: entry.reason.replace(/^extract-test-signals: /, ''),
      })),
    }
  );
};

/** What a failed step's stderr says: it puts what to do on a line of its own when it prints several, and a summary of the cause last. */
export const failureText = (stderr: string): string => {
  const lines = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

  return [
    ...new Set([
      ...lines.slice(-1),
      ...lines.filter((line) => line.startsWith('Next step: ')),
    ]),
  ]
    .join(' ')
    .replace(/^worthiness-step: /, '');
};

/** A test in scope as a run keeps it (`AuditState.judgedTests`). */
export type JudgedTest = Partial<RouteElement> &
  Pick<RouteElement, 'file' | 'fullName' | 'route' | 'signal'> & {
    /** This run sent the test to the evaluator, which may have given no verdict. */
    isNewVerdict?: boolean;
  };
