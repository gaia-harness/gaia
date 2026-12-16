/**
 * The maintainer fix tier's release manifest check. `git ls-files` lists no
 * file the fixer created, since nothing stages one before the commit, so on
 * the real index the check would pass a new shipped file with no answer and
 * CI would fail it instead. The step reads an index copy staged with what the
 * commit would stage, and fails the fix on drift the check did not
 * already report when the round opened, or, when it gave no report then, on
 * drift naming a file the commit would stage. A check that reported when the
 * round opened and gives no report at the gate fails the fix too. One that
 * gives no report at either end abandons the fix when the commit adds a file
 * the manifest would list, deletes one it lists, or changes the release's
 * exclude list.
 */
import {z} from 'zod';
import path from 'node:path';
import {
  classifyPath,
  parseExcludePatterns,
  resolveExcludePath,
  validateExcludeText,
} from '../release/manifest.js';
import type {ProcessResult} from '../util/run-process.js';
import {FixAbandoned} from './fix-abandoned.js';
import {isAddedOrDeleted, MANIFEST} from './fix-companions.js';
import {readHead} from './fix-head.js';
import type {FixSession} from './fix-session.js';
import {
  declaredPaths,
  listTrackedChanges,
  stageIndexCopy,
  trackedChanges,
} from './fix-session.js';
import type {GateStep} from './gate.js';
import {runBoundedAsync} from './gate.js';
import type {FlowContext} from './state.js';
import {parseJson} from './step-helpers.js';

const MANIFEST_CLI = '.gaia/cli/gaia-maintainer';

const CHECK_ARGS = [MANIFEST_CLI, 'release', 'manifest', '--check', '--json'];

const CHECK_TIMEOUT_SECONDS = 300;

/** The gate step's name, which the gate's repair limit leaves out of its count. */
export const MANIFEST_STEP_NAME = 'release-manifest';

// Writes only the named entries from the manifest the check expects into
// .gaia/manifest.json; a path that manifest lacks (a deleted file) loses its
// entry. That manifest also lists each region's paths, so a named path joins or
// leaves each region, one .gaia/manifest.json lacks included, as the expected
// manifest has it. A path is read against the root the CLI sits in, so
// `./app/x.ts` and an absolute path name the same entry as `app/x.ts`. A path
// that is neither in the expected manifest nor a deleted shipped file would
// otherwise be a silent no-op the fixer reads as a repair, so it fails the
// command before anything is written. The manifest build it runs has the
// check's own bound. It runs inside single quotes, so it holds none.
const MERGE_ENTRIES_SCRIPT = [
  'const fs=require("fs")',
  'const path=require("path")',
  'const [cli,...given]=process.argv.slice(1)',
  'const root=path.resolve(cli,"../../..")',
  'const paths=given.map((p)=>path.relative(root,path.resolve(root,p)))',
  `const expected=JSON.parse(require("child_process").execFileSync("node",[cli,"release","manifest","--allow-undecided","--stdout"],{cwd:root,maxBuffer:1e9,timeout:${CHECK_TIMEOUT_SECONDS * 1000}}))`,
  'const file=path.join(root,".gaia/manifest.json")',
  'const manifest=JSON.parse(fs.readFileSync(file,"utf8"))',
  'const unknown=given.filter((_,i)=>!(paths[i] in expected.files)&&(!(paths[i] in manifest.files)||fs.existsSync(path.join(root,paths[i]))))',
  'if(unknown.length>0){console.error("not a file the fix adds that the manifest would list, nor a shipped file it deletes: "+unknown.join(" "));process.exit(1)}',
  'for(const p of paths){if(p in expected.files)manifest.files[p]=expected.files[p];else delete manifest.files[p]}',
  'const wanted=expected.regions??[]',
  'const regions=manifest.regions??[]',
  'for(const e of wanted){if(!regions.some((r)=>r.id===e.id)&&e.paths.some((p)=>paths.includes(p)))regions.push({...e,paths:[]})}',
  'for(const r of regions){const listed=wanted.find((e)=>e.id===r.id)?.paths??[];r.paths=[...new Set([...r.paths.filter((p)=>!paths.includes(p)),...paths.filter((p)=>listed.includes(p))])].sort((a,b)=>a.localeCompare(b))}',
  'if(regions.length>0)manifest.regions=regions',
  'manifest.files=Object.fromEntries(Object.entries(manifest.files).sort(([a],[b])=>a.localeCompare(b)))',
  String.raw`fs.writeFileSync(file,JSON.stringify(manifest,null,2)+"\n")`,
].join(';');

// The check's `--json` report holds one array per kind of drift, and the
// version drift when there is one.
const driftReportSchema = z.looseObject({
  drift: z.array(z.unknown()),
  extra: z.array(z.unknown()),
  missing: z.array(z.unknown()),
  regionDrift: z.array(
    z.object({
      contractDrift: z.string().optional(),
      extra: z.array(z.string()),
      missing: z.array(z.string()),
      regionId: z.string(),
    })
  ),
});

// One item per reported drift, whatever its kind, and one per path of a
// region, so two runs compare by what each found rather than by report lines,
// whose counts change with any file either run adds. Undefined when the output
// holds no report: the check crashed or timed out.
const driftItems = (result: ProcessResult): Set<string> | undefined => {
  if (result.exitCode === 0) return new Set();

  const report = driftReportSchema.safeParse(parseJson(result.stdout));

  if (!report.success) return undefined;

  const {regionDrift, ...rest} = report.data;

  return new Set([
    ...Object.entries(rest).flatMap(([kind, value]) =>
      (Array.isArray(value) ? value
      : value === undefined ? []
      : [value]
      ).map((entry) => `${kind} ${JSON.stringify(entry)}`)
    ),
    ...regionDrift.flatMap(({contractDrift, extra, missing, regionId}) => [
      ...missing.map((file) => `region ${regionId} missing ${file}`),
      ...extra.map((file) => `region ${regionId} extra ${file}`),
      ...(contractDrift === undefined ?
        []
      : [`region ${regionId} contract ${contractDrift}`]),
    ]),
  ]);
};

/**
 * The drift the check reports on the real index, read when a round opens and
 * the tree is still its HEAD, so a gap the pull request already had is never
 * charged to the fix. Undefined when the check gave no report.
 */
export const readManifestBaseline = async (
  context: FlowContext
): Promise<ReadonlySet<string> | undefined> =>
  driftItems(
    await runBoundedAsync(context, CHECK_TIMEOUT_SECONDS, [
      'node',
      ...CHECK_ARGS,
    ])
  );

// The repair the fixer runs: the answer command against the same index copy,
// where its new file is listed. On the real index `--ship` refuses a file git
// does not track, and the fix verifier refuses a change to the real index.
// Regenerating rewrites every entry, so on a manifest that already drifted it
// would rewrite the author's drift too, which no fix may change, and `--ship`
// refuses while another new file has no answer: there the fixer copies only
// its own entries from the manifest the check expects. The manifest write hook
// denies an edit of that file, so the copy is a command carrying the hook's
// writer marker. A round that opened with no report may have drifted, so it
// takes that repair too. Both paths are quoted: a root or run folder holding a
// space would split the command the fixer copies.
const shellQuote = (value: string): string => {
  const escaped = value.replaceAll("'", String.raw`'\''`);

  return `'${escaped}'`;
};

const repairNote = (
  root: string,
  indexFile: string,
  hasEarlierDrift: boolean
): string => {
  const cli = shellQuote(path.join(root, MANIFEST_CLI));
  const index = shellQuote(indexFile);
  const command = `GIT_INDEX_FILE=${index} node ${cli} release manifest`;

  if (hasEarlierDrift) {
    return [
      'The manifest drifted, or the check gave no report, when the round opened, so do not regenerate it. Print the manifest the check expects with',
      `  ${command} --allow-undecided --stdout`,
      'A hook blocks an edit of .gaia/manifest.json, so copy your own entries into it with this command, naming in place of <path>... each file the fix adds that the manifest would list and each shipped file it deletes, and no other path:',
      `  GAIA_MANIFEST_WRITE=1 GIT_INDEX_FILE=${index} node -e '${MERGE_ENTRIES_SCRIPT}' ${cli} <path>...`,
      'Then list .gaia/manifest.json in changed_paths.',
    ].join('\n');
  }

  return [
    'To repair: for a file the fix adds that the manifest would list, run',
    `  ${command} --ship <path>`,
    'For a shipped file the fix deletes, run the same command with no --ship: it drops the entry.',
    'Then list .gaia/manifest.json in changed_paths.',
  ].join('\n');
};

// Whether a drift item names one of `files`: an entry's `file`, or a region's
// path.
const namesAny = (item: string, files: readonly string[]): boolean =>
  files.some(
    (file) =>
      item.includes(`"file":${JSON.stringify(file)}`) ||
      item.endsWith(` ${file}`)
  );

// The added or deleted files whose answer the manifest would change: a deleted
// file it lists, or an added file the manifest would list by the release's own
// rule (not excluded by `.gaia/release-exclude`, and given a class). The
// exclude list is read at HEAD, as the manifest is, so a fix cannot exclude
// its own new file. A manifest or exclude list absent from HEAD, or one that
// does not parse, counts every file.
const movesNeedingAnswers = (
  context: FlowContext,
  moved: readonly string[],
  excludeFile: string
): string[] => {
  const manifest: unknown = parseJson(readHead(context, MANIFEST) ?? '');
  const files =
    typeof manifest === 'object' && manifest !== null && 'files' in manifest ?
      manifest.files
    : undefined;
  const excludeText = readHead(context, excludeFile);

  if (
    typeof files !== 'object' ||
    files === null ||
    excludeText === undefined
  ) {
    return [...moved];
  }

  let excludePatterns: RegExp[];

  try {
    validateExcludeText(excludeText);
    excludePatterns = parseExcludePatterns(excludeText);
  } catch {
    return [...moved];
  }

  const wouldShip = (file: string): boolean =>
    !excludePatterns.some((pattern) => pattern.test(file)) &&
    classifyPath(file) !== null;

  // A file the manifest lists is one the fix deletes; any other is one it adds.
  return moved.filter((file) => file in files || wouldShip(file));
};

// The staged files whose answer nothing checks when the check gives no report:
// each added or deleted one the manifest's answer depends on, and the exclude
// list itself when the commit stages a change to it, since that changes which
// files ship. When git cannot list the tracked changes, the commit's own
// listing may still find an edit to the list, so the list counts.
const needingAnswers = (
  context: FlowContext,
  stagePaths: readonly string[]
): string[] => {
  const excludeFile = path.relative(
    context.root,
    resolveExcludePath(context.root)
  );
  const answers = movesNeedingAnswers(
    context,
    stagePaths.filter((file) => isAddedOrDeleted(context, file)),
    excludeFile
  );
  const tracked = listTrackedChanges(context);
  const changesExclude =
    tracked === undefined ||
    (stagePaths.includes(excludeFile) &&
      (tracked.includes(excludeFile) ||
        isAddedOrDeleted(context, excludeFile)));

  return changesExclude && !answers.includes(excludeFile) ?
      [...answers, excludeFile]
    : answers;
};

/**
 * The release manifest step for one gate run of a fix: it stages the index
 * copy now, from what the commit would stage, and judges the check against
 * the round's baseline. Abandons the fix when no copy can be staged: on the
 * real index the step would pass a new shipped file with no answer.
 */
export const releaseManifestStep = (session: FixSession): GateStep => {
  const {context, folder, manifestBaseline} = session;
  const indexFile = path.join(folder, 'index-gate');
  const stagePaths = [
    ...new Set([...declaredPaths(session), ...trackedChanges(context)]),
  ];
  const {isStaged, stderr} = stageIndexCopy(context, indexFile, stagePaths);

  if (!isStaged) {
    throw new FixAbandoned(
      `gate: the index copy was not staged: ${stderr.trim().slice(-300)}`,
      'the release manifest check could not read what the fix would commit'
    );
  }

  return {
    args: CHECK_ARGS,
    command: 'node',
    env: {GIT_INDEX_FILE: indexFile},
    judge: (result) => {
      const staged = driftItems(result);

      if (staged === undefined) {
        if (manifestBaseline !== undefined) {
          return {isFailing: true, log: 'the check printed no drift report\n'};
        }

        // A check that gave no report when the round opened and gives none now
        // cannot read the pull request's own manifest: that gap is not the fix's,
        // unless the fix adds a file the manifest would list, deletes one it
        // lists or changes the exclude list, whose answer nothing would then
        // check before release. No repair makes a failing check report, so
        // that fix is abandoned, not repaired.
        const unchecked = needingAnswers(context, stagePaths);

        if (unchecked.length > 0) {
          throw new FixAbandoned(
            `gate: the release manifest check gave no report, so these answers cannot be checked: ${unchecked.join(', ')}`,
            'the release manifest check gave no report, so the answer for a file the fix adds or deletes, or for its change to the release exclude list, could not be checked'
          );
        }

        return {
          isFailing: false,
          log: 'the check printed no drift report, as it did when the round opened\n',
        };
      }

      // With no round-open report to compare, only drift naming a file the
      // commit would stage is the fix's.
      const made = [...staged].filter((item) =>
        manifestBaseline === undefined ?
          namesAny(item, stagePaths)
        : !manifestBaseline.has(item)
      );

      if (made.length === 0) {
        return {
          isFailing: false,
          log:
            staged.size === 0 ?
              ''
            : 'every drift reported was there when the round opened or names no file the fix stages\n',
        };
      }

      return {
        isFailing: true,
        log: `drift the fix made:\n${made.join('\n')}\n${repairNote(context.root, indexFile, manifestBaseline?.size !== 0)}\n`,
      };
    },
    name: MANIFEST_STEP_NAME,
    timeoutSeconds: CHECK_TIMEOUT_SECONDS,
  };
};
