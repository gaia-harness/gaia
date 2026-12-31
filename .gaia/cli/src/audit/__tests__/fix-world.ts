import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {ProcessResult} from '../../util/run-process.js';
import type {FlowSteps} from '../flow-steps.js';
import {
  cliBundleStep,
  finalTierSteps,
  knipStep,
  lintStep,
  maintainerFixTierSteps,
  relatedTestsStep,
  typecheckStep,
  unitStep,
  valueSetsStep,
} from '../gate.js';
import type {CallResult, CallSpec} from '../model.js';
import {markRunSecurity, runSecuritySet} from '../run-security.js';
import type {Finding, FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {callResult} from './challenge-fixtures.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {argvOf, fakeEffects, ok, protectionAnswer} from './fake-effects.js';

/** A scripted repository: what git, the verifier and the gate answer. */
export type World = {
  addExit: number;
  /** Paths the whole audited change touched, for the final tier. */
  auditChanged: string[];
  /** The exit of that listing; non-zero is git unable to give it. */
  auditDiffExit: number;
  /** The exit of the listing that resolves a basename or trailing path. */
  basenameExit?: number;
  changed: string[];
  commitExit: number;
  /** The exit of the tree-to-tree listing a revert reads. */
  diffTreeExit: number;
  /** The fix verifier's ENFORCEMENT_PATHS. */
  enforcementPaths: string[];
  /** Paths the run's own committed fixes changed (`before..after`). */
  fixChanged: string[];
  /** Per gate step name, exit codes in order; a missing entry passes. */
  gate: Record<string, number[]>;
  gateOutput: Record<string, string>;
  /** Each path's `linguist-generated` value; a missing path is unspecified. */
  generated?: Record<string, string>;
  /** The exit of the git attribute lookup. */
  generatedExit?: number;
  /** Untracked paths an `rm` removed: git matches no pathspec for them. */
  gone: string[];
  head: string;
  /** The exit of the tracked-change listing against HEAD. */
  headDiffExit: number;
  /**
   * Files at HEAD, as `git show HEAD:<path>` answers them; a path missing
   * from it does not exist there. Undefined answers every path with ''.
   */
  headFiles?: Record<string, string>;
  /** The zero-context diff of one file in the fix commit. */
  hunks: string;
  /** The commit HEAD sits on, once a fix commits. */
  parent?: string;
  /** Repo-relative paths the protected-path matcher confirms. */
  protectedPaths: string[];
  /** Paths changed before the audit's own commits; else `auditChanged`. */
  pullRequestChanged?: string[];
  pushExit: number;
  /** What a refused push prints; else the generic refusal. */
  pushOutput?: string;
  /** What a refused push prints on stdout, beside `pushOutput` on stderr. */
  pushStdout?: string;
  /** What `git ls-remote` answers; else the branch unmoved, at `parent`. */
  remote?: ProcessResult;
  /** The route classifier's one line. */
  route: string;
  /** Bounded runs, as argv. */
  runs: string[][];
  securityRuns: number[];
  staged: string[];
  /** Files at HEAD whose `git show` fails though HEAD holds them. */
  unreadable: string[];
  untracked: string[];
  /** Per verifier check, its errors; an empty list passes. */
  verdicts: string[][];
  /** Each worthiness `route` answer, in order: its tests, or its tests beside the story files it cannot read. A missing one is empty. */
  worthinessRoutes: (object[] | UnreadableRoute)[];
  writerChecks: number[];
  writerDelta: string[];
};

/** What the route step prints, with exit 4, when it cannot read some story files. */
type UnreadableRoute = {tests: object[]; unreadable: object[]};

const ROOT = '/tree';

export const PUSH_URL = 'git@host:o/push.git';

const BRANCH = 'feat/x';

export const MACHINERY = '/machinery';

export const AUDIT = '/audit';

export const SCRATCH = '/scratch';

const RESULT_FILE = `${SCRATCH}/fixer-result.json`;

// The lint step's command line ends with the audit's own base.
const stepKey = (argv: readonly string[]): string =>
  argv.join(' ').replace(/ --base \S+$/, '');

const stepNames = new Map(
  [
    cliBundleStep,
    valueSetsStep,
    lintStep,
    typecheckStep,
    knipStep,
    unitStep,
    relatedTestsStep,
    ...maintainerFixTierSteps,
    ...finalTierSteps,
  ].map((step) => [[step.command, ...step.args].join(' '), step.name])
);

export const newWorld = (overrides: Partial<World> = {}): World => ({
  addExit: 0,
  auditChanged: ['src/a.ts'],
  auditDiffExit: 0,
  changed: [],
  commitExit: 0,
  diffTreeExit: 0,
  enforcementPaths: [],
  fixChanged: [],
  gate: {},
  gateOutput: {},
  gone: [],
  head: 'head-1',
  headDiffExit: 0,
  hunks: '',
  protectedPaths: [],
  pushExit: 0,
  route: 'full\tthe world is not light',
  runs: [],
  securityRuns: [],
  staged: [],
  unreadable: [],
  untracked: [],
  verdicts: [],
  worthinessRoutes: [],
  writerChecks: [],
  writerDelta: [],
  ...overrides,
});

const exit = (code: number, stdout = ''): ProcessResult => ({
  exitCode: code,
  stderr: code === 0 ? '' : 'refused',
  stdout,
});

const answerAdd = (world: World, args: readonly string[]): ProcessResult => {
  if (world.addExit !== 0) return exit(world.addExit);

  // Real git stages none of the list when one pathspec matches nothing.
  const isMissing = (other: string): boolean =>
    world.gone.includes(other) &&
    !world.changed.includes(other) &&
    !world.untracked.includes(other);

  if (args.slice(3).some(isMissing)) return exit(128);

  world.staged.push(
    ...args
      .slice(3)
      .filter(
        (file) => world.changed.includes(file) || world.untracked.includes(file)
      )
  );

  return ok();
};

const answerShow = (world: World, joined: string): ProcessResult => {
  if (world.headFiles === undefined) return ok();

  const file = joined.slice('show HEAD:'.length);
  const text = world.headFiles[file];

  return text === undefined || world.unreadable.includes(file) ?
      exit(128)
    : ok(text);
};

// `ls-tree` of HEAD, over every file or the ones after `--`.
const answerTree = (world: World, args: readonly string[]): ProcessResult => {
  const paths = args.slice(args.indexOf('--') + 1);
  const files = Object.keys(world.headFiles ?? {}).filter(
    (file) => paths.length === 0 || paths.includes(file)
  );

  return ok(files.join('\0'));
};

// `check-attr -z linguist-generated -- <paths>`: a path, attribute, value triple each.
const answerAttributes = (
  world: World,
  args: readonly string[]
): ProcessResult =>
  exit(
    world.generatedExit ?? 0,
    args
      .slice(args.indexOf('--') + 1)
      .map(
        (file) =>
          `${file}\0linguist-generated\0${world.generated?.[file] ?? 'unspecified'}\0`
      )
      .join('')
  );

// What a file holds at HEAD, and the git attributes of the paths asked about.
const answerRead = (
  world: World,
  joined: string,
  args: readonly string[]
): ProcessResult | undefined => {
  if (joined.startsWith('show HEAD:')) return answerShow(world, joined);

  if (joined.startsWith('ls-files --cached --others ')) {
    const name = (args.at(-1) ?? '').replace(':(literal)', '');

    return ok(world.untracked.includes(name) ? name : '');
  }

  // The tracked files a basename or trailing path stands for.
  if (joined.includes(' ls-files -z --with-tree=HEAD -- ')) {
    const name = (args.at(-1) ?? '').replace(':(glob)**/', '');

    return exit(
      world.basenameExit ?? 0,
      Object.keys(world.headFiles ?? {})
        .filter((file) => file === name || file.endsWith(`/${name}`))
        .join('\0')
    );
  }

  return joined.startsWith('check-attr ') ?
      answerAttributes(world, args)
    : undefined;
};

const LOG_LISTING = '-c core.quotepath=false log -z ';

// The changed-file listings, in the line form and the NUL-separated one.
const answerListing = (
  world: World,
  joined: string
): ProcessResult | undefined => {
  const isNulSeparated = joined.startsWith('-c core.quotepath=false diff -z ');
  const separator = isNulSeparated ? '\0' : '\n';
  const listing =
    isNulSeparated ?
      joined.replace('-c core.quotepath=false diff -z ', 'diff ')
    : joined;

  if (listing === 'diff --name-only --no-renames HEAD') {
    return exit(world.headDiffExit, world.changed.join(separator));
  }

  // The whole range, every audit fix commit included.
  if (listing.startsWith('diff --name-only --no-renames base...')) {
    const wholeRange = new Set([
      ...world.auditChanged,
      ...(world.pullRequestChanged ?? []),
    ]);

    return exit(world.auditDiffExit, [...wholeRange].join(separator));
  }

  // The same range without the audit fix commits.
  if (joined.startsWith(LOG_LISTING)) {
    return exit(
      world.auditDiffExit,
      (world.pullRequestChanged ?? world.auditChanged).join('\0')
    );
  }

  return /^diff --name-only --no-renames [^ .]+\.\.[^ .]+$/.test(listing) ?
      ok(world.fixChanged.join(separator))
    : undefined;
};

// The one-line reads of where the repository stands.
const answerIdentity = (world: World, joined: string): string | undefined =>
  new Map([
    ['branch --show-current', BRANCH],
    ['remote get-url --push --all origin', PUSH_URL],
    [
      'rev-parse --path-format=absolute --git-path info/exclude',
      `${ROOT}/.git/info/exclude`,
    ],
    ['rev-parse HEAD', world.head],
    ['rev-parse HEAD^', world.parent ?? ''],
    ['rev-parse HEAD^{tree}', 'tree-0'],
  ]).get(joined);

const answerGit = (world: World, args: readonly string[]): ProcessResult => {
  const joined = args.join(' ');
  const listing = answerListing(world, joined);

  if (listing !== undefined) return listing;

  const identity = answerIdentity(world, joined);

  if (identity !== undefined) return ok(`${identity}\n`);

  if (joined.includes('--git-path index')) return ok(`${ROOT}/.git/index\n`);

  const read = answerRead(world, joined, args);

  if (read !== undefined) return read;

  if (joined.includes(' ls-tree -z ')) return answerTree(world, args);

  // Two commits, not the `base...head` range authorship reads.
  if (/^diff (?:-U0|--unified=0) (?!.*\.\.\.)/.test(joined)) {
    return ok(world.hunks);
  }

  if (joined.includes('ls-files -z --others')) {
    return ok(world.untracked.join('\0'));
  }

  if (joined === 'diff --cached --name-only') {
    return ok(world.staged.join('\n'));
  }

  if (joined.startsWith('--literal-pathspecs add -A -- ')) {
    return answerAdd(world, args.slice(1));
  }

  if (joined === 'write-tree') return ok('tree-snapshot\n');

  if (joined.startsWith('-c core.quotepath=false diff-tree -z ')) {
    return exit(world.diffTreeExit, world.writerDelta.join('\0'));
  }

  if (joined.startsWith('cat-file')) return exit(1);

  if (joined.startsWith('reset')) {
    world.changed = [];
    world.staged = [];

    const target = args.at(-1) ?? '';

    if (target.startsWith('head-')) world.head = target;
  }

  return ok();
};

const answerVerifier = (
  world: World,
  effects: FakeEffects,
  argv: readonly string[]
): ProcessResult => {
  if (argv[2] === 'baseline') {
    const out = argv[argv.indexOf('--out') + 1] ?? '';

    effects.files.set(out, '{"schema":1}');

    return ok();
  }

  if (argv.some((argument) => argument.startsWith('--writer-'))) {
    return exit(world.writerChecks.shift() ?? 0);
  }

  const errors = world.verdicts.shift() ?? [];
  const out = argv[argv.indexOf('--out') + 1] ?? '';

  effects.files.set(
    out,
    JSON.stringify({
      errors: errors.map((error) => {
        const [kind, detail] = error.split(': ');

        return {detail, kind};
      }),
    })
  );

  return exit(errors.length === 0 ? 0 : 1);
};

const MACHINERY_FOLDERS = ['prompts', 'checklists'] as const;

/** The shipped prompts and checklists, keyed by their machinery-copy path. */
const machineryFiles = new Map(
  MACHINERY_FOLDERS.flatMap((folder) => {
    const directory = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../../audit',
      folder
    );

    return readdirSync(directory).map((name): [string, string] => [
      `${MACHINERY}/.gaia/audit/${folder}/${name}`,
      readFileSync(path.join(directory, name), 'utf8'),
    ]);
  })
);

const checklistListing = [...machineryFiles.keys()]
  .filter((file) => file.includes('/checklists/'))
  .map((file) => path.basename(file))
  .join('\n');

const promptListing = [...machineryFiles.keys()]
  .filter((file) => file.includes('/prompts/'))
  .map((file) => path.basename(file))
  .join('\n');

export const TEMPORARY_ROOT = '/tmp-root';

// Commands that answer the same in every world; `node` is the prose check's
// neighbours lister.
const fixedOutputs = new Map([
  ['ls', checklistListing],
  ['node', '{"neighbours": [], "truncated": false}\n'],
]);

// `ls` of the prompts folder lists prompts; any other, the checklists. A
// `mktemp` answers only inside the run's temp root or a folder it made there,
// so a scratch folder made anywhere else parks the fix; one for files moved
// aside answers its template.
const fixedOutput = (
  command: string,
  args: readonly string[]
): string | undefined => {
  if (command === 'mktemp') {
    if (args[1]?.startsWith(`${AUDIT}/`) === true) return `${args[1]}\n`;

    return (
        [TEMPORARY_ROOT, SCRATCH].some(
          (parent) => args[1]?.startsWith(`${parent}/`) === true
        )
      ) ?
        `${SCRATCH}\n`
      : undefined;
  }

  return command === 'ls' && args.at(-1)?.endsWith('/prompts') === true ?
      promptListing
    : fixedOutputs.get(command);
};

// The calls that reach the remote: the push and the read of its branch.
const answerRemote = (
  world: World,
  argv: readonly string[]
): ProcessResult | undefined => {
  if (argv.includes('ls-remote')) {
    return world.remote ?? ok(`${world.parent ?? ''}\trefs/heads/${BRANCH}\n`);
  }

  if (!argv.includes('push')) return undefined;

  return world.pushExit !== 0 && world.pushOutput !== undefined ?
      {
        exitCode: world.pushExit,
        stderr: world.pushOutput,
        stdout: world.pushStdout ?? '',
      }
    : exit(world.pushExit);
};

const answerBounded = (
  world: World,
  effects: FakeEffects,
  argv: readonly string[]
): ProcessResult => {
  world.runs.push([...argv]);

  if (String(argv[1]).endsWith('audit-fix-verify.sh')) {
    return answerVerifier(world, effects, argv);
  }

  if (argv[0] === 'git' && argv.includes('commit')) {
    if (world.commitExit === 0) {
      world.parent = world.head;
      world.head = `head-${Number(world.head.slice('head-'.length)) + 1}`;
      world.changed = [];
      world.staged = [];
    }

    return exit(world.commitExit);
  }

  const remote = argv[0] === 'git' ? answerRemote(world, argv) : undefined;

  if (remote !== undefined) return remote;

  if (argv.includes('vitest') || argv.includes('playwright')) {
    return exit(world.securityRuns.shift() ?? 0);
  }

  const name = stepNames.get(stepKey(argv));

  if (name !== undefined) {
    const code = world.gate[name]?.shift() ?? 0;

    return exit(code, code === 0 ? '' : (world.gateOutput[name] ?? 'failed'));
  }

  const fixed = fixedOutputs.get(argv[0] ?? '');

  return ok(fixed ?? '');
};

// A restore's `rm` of a file its tree never held: git then matches no pathspec for it.
const answerRemove = (
  world: World,
  effects: FakeEffects,
  args: readonly string[]
): ProcessResult => {
  const absolute = args.at(-1) ?? '';
  const file = absolute.slice(`${ROOT}/`.length);

  world.gone.push(file);
  world.untracked = world.untracked.filter((other) => other !== file);
  world.changed = world.changed.filter((other) => other !== file);
  effects.files.delete(absolute);

  return ok();
};

// Takes a file out of the checkout and keeps its content where it went.
const answerMove = (
  world: World,
  effects: FakeEffects,
  [source = '', target = '']: readonly string[]
): ProcessResult => {
  const text = effects.files.get(source);
  const moved = answerRemove(world, effects, [source]);

  if (text !== undefined) effects.files.set(target, text);

  return moved;
};

const TAKES_OUT = new Map([
  ['mv', answerMove],
  ['rm', answerRemove],
]);

export const worldEffects = (world: World): FakeEffects => {
  const effects: FakeEffects = fakeEffects({
    onRun: (call: RunCall) => {
      const {args, command, isAsync} = call;

      if (isAsync) return answerBounded(world, effects, argvOf(call));
      if (command === 'git') return answerGit(world, args.slice(2));

      const takeOut = TAKES_OUT.get(command);

      if (takeOut !== undefined) return takeOut(world, effects, args);

      const fixed = fixedOutput(command, args);

      if (fixed !== undefined) return ok(fixed);

      if (args[0]?.endsWith('audit-light-route.sh')) {
        return ok(`${world.route}\n`);
      }

      if (args[0]?.endsWith('worthiness-step.sh') && args[1] === 'route') {
        const answer = world.worthinessRoutes.shift() ?? [];

        return {
          ...ok(JSON.stringify(answer)),
          exitCode: Array.isArray(answer) ? 0 : 4,
        };
      }

      if (command === 'bash' && args[2] === 'bounded-run') {
        return answerBounded(world, effects, args.slice(4));
      }

      if (command === 'bash' && args[2] === 'enforcement-paths') {
        return ok(world.enforcementPaths.map((file) => `${file}\n`).join(''));
      }

      if (command === 'bash' && args[2] === 'confirm-protected-path') {
        return protectionAnswer(args, world.protectedPaths);
      }

      return undefined;
    },
  });

  for (const [file, text] of machineryFiles) effects.files.set(file, text);
  effects.files.set(`${MACHINERY}/.gaia/scripts/prose-neighbours.mjs`, '');

  return effects;
};

export type ScriptedCall = (
  spec: Omit<CallSpec, 'deadlineSeconds'>
) => Partial<CallResult> | undefined;

/** A `call` that runs one scripted step per model call, in order. */
export const scriptedCalls = (steps: ScriptedCall[]) => {
  const specs: Omit<CallSpec, 'deadlineSeconds'>[] = [];

  const call = async (
    spec: Omit<CallSpec, 'deadlineSeconds'>
  ): Promise<CallResult> => {
    specs.push(spec);

    const step = steps.shift();

    if (step === undefined) throw new Error(`unexpected call ${spec.step}`);

    return {
      isOk: true,
      isRateLimited: false,
      record: {
        cliCostUsd: 0,
        exitCode: 0,
        kind: spec.kind,
        label: spec.label,
        model: 'sonnet',
        sessionId: `${spec.kind}-session`,
        step: spec.step,
        usageByModel: {},
        wallSeconds: 1,
      },
      result: '',
      structured: undefined,
      ...step(spec),
    };
  };

  return {call, specs};
};

export const flowContext = (
  effects: FakeEffects,
  call: FlowContext['call'],
  overrides: Partial<FlowContext> = {}
): FlowContext => ({
  auditFolder: AUDIT,
  base: 'base',
  branch: BRANCH,
  briefFile: `${AUDIT}/brief.md`,
  call,
  effects,
  hasRequirements: true,
  isMaintainerRepo: false,
  isUnattendedAutonomy: false,
  machineryRoot: MACHINERY,
  mainRoot: '/main',
  pr: 7,
  preAuditHead: 'head-1',
  root: ROOT,
  runFolder: '/run',
  state: emptyAuditState(),
  temporaryRoot: TEMPORARY_ROOT,
  ...overrides,
});

export const finding = (overrides: Partial<Finding> = {}): Finding => ({
  category: 'defect',
  failureScenario: 'it breaks',
  file: 'src/a.ts',
  id: 'review#1',
  isSecurity: false,
  line: 3,
  notes: [],
  outcome: 'open',
  severity: 'Major',
  source: 'review',
  summary: 'a defect',
  ...overrides,
});

/** The pre-existing check of a flow whose test is not about it: it proves nothing. */
export const proveNothing: FlowSteps['recordPreexisting'] = async (
  _context,
  findings
) => [...findings];

type Entry = {
  changed_paths?: string[];
  disposition: string;
  finding_class?: string;
  protected_path?: string;
  reason?: string;
  renamed?: {from: string; to: string}[];
  siblings?: string[];
  stale_references?: string[];
};

/**
 * A fixer step: it edits `changes` and writes its result with `entries`
 * (default: the first finding fixed) and any security behaviors.
 */
export const fixer =
  (
    world: World,
    effects: FakeEffects,
    options: {
      behaviors?: {
        behavior: string;
        kind: string;
        sibling_test?: {file: string; title: string};
      }[];
      changes?: string[];
      /** The top-level `changed_paths`, when it lists less than `changes`. */
      declared?: string[];
      entries?: Entry[];
    } = {}
  ): ScriptedCall =>
  () => {
    const changes = options.changes ?? ['src/a.ts'];

    world.changed.push(
      ...changes.filter((file) => !world.changed.includes(file))
    );
    effects.files.set(
      RESULT_FILE,
      JSON.stringify({
        changed_paths: options.declared ?? changes,
        results: (
          options.entries ?? [{changed_paths: changes, disposition: 'fixed'}]
        ).map((entry) => ({finding_class: 'defect/review#1', ...entry})),
        reverted_paths: [],
        schema: 1,
        security_behaviors: options.behaviors ?? [],
      })
    );

    return undefined;
  };

/** A fixer continuation that changes nothing. */
export const idle: ScriptedCall = () => undefined;

/** A security writer step that writes `file` and reports it. */
export const writer =
  (
    world: World,
    effects: FakeEffects,
    report: {file?: string; reason?: string; status: string}
  ): ScriptedCall =>
  (spec) => {
    const reportFile = /Report: (\S+)/.exec(spec.prompt)?.[1] ?? '';

    if (report.file !== undefined) world.untracked.push(report.file);
    effects.files.set(
      reportFile,
      JSON.stringify([
        {
          behavior: 'only owners read',
          file: report.file ?? '',
          reason: report.reason ?? '',
          status: report.status,
          title: 'refuses a stranger',
        },
      ])
    );

    return undefined;
  };

/** The commits the fix made, as argv. */
export const commits = (world: World): string[][] =>
  world.runs.filter((argv) => argv[0] === 'git' && argv.includes('commit'));

export const ranGateSteps = (world: World): string[] =>
  world.runs
    .map((argv) => stepNames.get(stepKey(argv)))
    .filter((name): name is string => name !== undefined);

/** `step`, answered by a CLI call that returned no session id. */
export const sessionless =
  (step: ScriptedCall, {isOk = true}: {isOk?: boolean} = {}): ScriptedCall =>
  (spec) => {
    step(spec);

    return {
      isOk,
      record: {
        ...callResult({}).record,
        exitCode: isOk ? 0 : 124,
        kind: spec.kind,
        label: spec.label,
        model: 'sonnet',
        sessionId: '',
        step: spec.step,
      },
    };
  };

/** The run's findings once the first one's abandoned fix discarded a security test in its file. */
export const withOwnDiscardedTest = ({
  findings,
}: FlowContext['state']): Finding[] => {
  const [target] = findings;

  findings.push(
    finding({
      discardedTestTargets: [target?.id ?? ''],
      file: target?.file ?? '',
      id: 'security-test-1#1',
      isSecurity: true,
      outcome: 'recorded',
    })
  );

  return markRunSecurity(findings, runSecuritySet(findings));
};
