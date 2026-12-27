/** A fake repository whose branch changes the given files, and the plan a run on it gets. */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import type {ProcessResult} from '../../util/run-process.js';
import {recordDirectory} from '../record.js';
import type {AuditRecord} from '../record.js';
import {planTier} from '../tier.js';
import type {RunRoute, TierPlan} from '../tier.js';
import type {RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok, protectionAnswer} from './fake-effects.js';
import {flowContext} from './fix-world.js';

export const REPOSITORY_ROOT = path.resolve(
  import.meta.dirname,
  '../../../../..'
);
const MACHINERY = '/machinery';
const RECORDS = recordDirectory('/main');
const DRIVER = '/main/.gaia/cli/gaia';

export const BASE = 'b'.repeat(40);
const HEAD = 'f'.repeat(40);

export const EARLIER = 'a'.repeat(40);

// The head of `World.later`, between the earlier record's and HEAD.
const LATER = 'c'.repeat(40);

/** A file's text at the merge base and at HEAD; undefined where it is absent. */
export type Sides = [string | undefined, string | undefined];

export type World = {
  /** Replaces the repository's own path classes. */
  classes?: string;
  enforcement?: string;
  files: Record<string, Sides>;
  /** A second record, written after `record` on a newer head. */
  later?: Partial<AuditRecord>;
  /** The paths git reports with a changed file mode. */
  modeChanged?: string[];
  protectedPath?: string;
  record?: Partial<AuditRecord>;
  route?: RunRoute;
  securitySeen?: boolean;
  /** The paths changed since the earlier record's head; every one of `files` when absent. */
  since?: string[];
};

export const PAGE = 'wiki/dependencies/Zod.md';

export const EXECUTED = 'wiki/decisions/Quality Gate.md';

export const STATE = 'wiki/.state.json';

export const REPORT = 'wiki/meta/lint-report.md';

export const page = (body: string, updated = '2026-12-01'): string =>
  `---\ntype: module\nupdated: ${updated}\n---\n\n${body}\n`;

export const WORDING: Sides = [
  page('The old sentence.'),
  page('The new sentence.'),
];

export const STATE_BEFORE = {last_evaluated_sha: 'a1', version: 1};

export const stateFile = (
  value: Record<string, unknown> = STATE_BEFORE
): string => JSON.stringify(value, null, 2);

const shown = ({files}: World, spec: string): ProcessResult => {
  const revision = spec.slice(0, spec.indexOf(':'));
  const file = spec.slice(spec.indexOf(':') + 1);

  if (file === '.gaia/scripts/audit-fix-verify-state-lib.sh') {
    return ok('ENFORCEMENT_PATHS=(\n)\n');
  }

  const text = files[file]?.[revision === 'HEAD' ? 1 : 0];

  return text === undefined ? fail() : ok(text);
};

const gitAnswer = (
  world: World,
  args: readonly string[]
): ProcessResult | undefined => {
  if (args.includes('--raw')) {
    return ok(
      (world.modeChanged ?? [])
        .map((file) => `:100644 100755 a b M\0${file}\0`)
        .join('')
    );
  }

  if (args.includes('--name-only')) {
    const changed =
      args.at(-1) === `${EARLIER}..HEAD` ? world.since : undefined;

    return ok(
      (changed ?? Object.keys(world.files)).map((file) => `${file}\0`).join('')
    );
  }

  if (args[0] === 'show') return shown(world, args[1] ?? '');
  if (args[0] === 'rev-parse') return ok(`${HEAD}\n`);

  return ['ls-files', 'merge-base', 'rev-list'].includes(args[0] ?? '') ? ok()
    : fail('', 1);
};

const earlierRecord = (overrides: Partial<AuditRecord>): AuditRecord => ({
  audit_folder: '/f',
  base: BASE,
  driver: DRIVER,
  findings: [],
  head: EARLIER,
  pr: 12,
  reason: 'parked',
  route: 'default',
  route_reason: 'one review',
  schema: 1,
  tier: 'prose',
  verdict: 'parked',
  written_at: '2026-12-11T00:00:00.000Z',
  ...overrides,
});

const recordsOf = ({later, record}: World): AuditRecord[] => [
  ...(record === undefined ? [] : [earlierRecord(record)]),
  ...(later === undefined ?
    []
  : [
      earlierRecord({
        head: LATER,
        written_at: '2026-12-12T00:00:00.000Z',
        ...later,
      }),
    ]),
];

const answer =
  (world: World) =>
  ({args, command}: RunCall): ProcessResult | undefined => {
    if (command === 'ls') {
      return args.at(-1) === RECORDS ?
          ok(
            [
              ...recordsOf(world).map(({head}) => `record-${head}.json`),
              ...(world.securitySeen === true ? ['security-seen-12'] : []),
            ].join('\n')
          )
        : ok();
    }

    if (command === 'git') return gitAnswer(world, args.slice(2));

    if (args.includes('enforcement-paths')) return ok(world.enforcement ?? '');

    if (args.includes('confirm-protected-path')) {
      return protectionAnswer(
        args,
        world.protectedPath === undefined ? [] : [world.protectedPath]
      );
    }

    return undefined;
  };

export const repositoryClasses = (): string =>
  readFileSync(
    path.join(REPOSITORY_ROOT, '.gaia/audit/path-classes.json'),
    'utf8'
  );

export const plan = (world: World): TierPlan => {
  const effects = fakeEffects({onRun: answer(world)});

  effects.files.set(
    `${MACHINERY}/.gaia/audit/path-classes.json`,
    world.classes ?? repositoryClasses()
  );
  effects.files.set(
    `${MACHINERY}/.gaia/audit/prompts/review-delta.md`,
    'Review only.'
  );

  for (const record of recordsOf(world)) {
    effects.files.set(
      `${RECORDS}/record-${record.head}.json`,
      JSON.stringify(record)
    );
  }

  const context = {
    ...flowContext(effects, async () => {
      throw new Error('no model call');
    }),
    base: BASE,
    machineryRoot: MACHINERY,
    mainRoot: '/main',
    pr: 12,
  };

  return planTier(context, {driver: DRIVER, route: world.route ?? 'default'});
};
