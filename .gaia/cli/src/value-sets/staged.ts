import {MAX_GIT_BUFFER_BYTES} from '../util/git-buffer.js';
import {execGaiaGitBytes, execGaiaGitRaw} from '../util/git-env.js';
import {gitZArgs, splitZStream} from '../util/git-z.js';

/** The regular files of the index, which a commit hook sees as the files being committed. */
export type StagedFiles = {
  paths: readonly string[];
  /** The bytes of each of `paths` that the index holds, read as they are taken. */
  read: (paths: readonly string[]) => Iterable<[string, Buffer]>;
};

// `<mode> <object> <stage><TAB><path>`. Only a regular file's mode starts with
// 100, and only stage 0 is a merged entry.
const REGULAR_ENTRY = /^100\d{3} (?<object>[\da-f]+) 0\t(?<path>.+)$/s;

const NEWLINE_BYTE = 0x0a;

// How much blob content one `cat-file` call answers with. A larger blob is
// asked for alone, and the output buffer is sized to it.
const BATCH_BYTES = 16 * 1024 * 1024;

type Blob = {object: string; size: number};

const toInput = (objects: readonly string[]): string =>
  objects.map((object) => `${object}\n`).join('');

const blobSize = (object: string, header: string): number => {
  const [, type, size] = header.split(' ');

  if (type !== 'blob') throw new Error(`git cannot read object ${object}`);

  return Number(size);
};

const toBatches = (root: string, objects: readonly string[]): Blob[][] => {
  if (objects.length === 0) return [];

  const headers = execGaiaGitRaw(['cat-file', '--batch-check'], root, {
    input: toInput(objects),
  }).split('\n');
  const batches: Blob[][] = [];
  let total = 0;

  for (const [index, object] of objects.entries()) {
    const size = blobSize(object, headers[index] ?? '');
    const batch = batches.at(-1);

    if (batch === undefined || total + size > BATCH_BYTES) {
      batches.push([{object, size}]);
      total = size;
    } else {
      batch.push({object, size});
      total += size;
    }
  }

  return batches;
};

const readBatch = (root: string, batch: readonly Blob[]): Buffer[] => {
  const output = execGaiaGitBytes(['cat-file', '--batch'], root, {
    input: toInput(batch.map(({object}) => object)),
    // Node counts stderr against this limit too, so git's warnings, trace
    // lines and answer headers need room beyond the content.
    maxBufferBytes: batch.reduce(
      (bytes, {size}) => bytes + size,
      MAX_GIT_BUFFER_BYTES
    ),
  });
  let offset = 0;

  // Each answer is `<object> blob <size>`, a newline, the bytes and a newline.
  return batch.map(({size}) => {
    const start = output.indexOf(NEWLINE_BYTE, offset) + 1;

    offset = start + size + 1;

    return output.subarray(start, start + size);
  });
};

/** Each object's bytes in order, one batch held at a time. */
const readObjects = function* readObjects(
  root: string,
  objects: readonly string[]
): Generator<Buffer> {
  for (const batch of toBatches(root, objects)) {
    yield* readBatch(root, batch);
  }
};

// `:<old mode> <new mode> <old object> <new object> <status>`, then the path as
// a record of its own.
const CHANGE_RECORD =
  /^:(?<oldMode>\d+) (?<newMode>\d+) (?<oldObject>[\da-f]+) (?<newObject>[\da-f]+) /;

const REGULAR_MODE_PREFIX = '100';

/** A path the commit adds, changes or deletes, with the bytes of each side that is a regular file. */
export type StagedChange = {path: string; readSides: () => Buffer[]};

/** Throws when git cannot list the changes. */
export const listStagedChanges = (root: string): StagedChange[] => {
  const records = splitZStream(
    execGaiaGitRaw(
      gitZArgs('diff', ['--cached', '--raw', '--no-abbrev', '--no-renames']),
      root
    )
  );
  const changes: StagedChange[] = [];

  for (let index = 0; index + 1 < records.length; index += 2) {
    const groups = CHANGE_RECORD.exec(records[index] ?? '')?.groups;

    if (groups === undefined) throw new Error('git printed an unknown change');

    const {newMode = '', newObject = '', oldMode = '', oldObject = ''} = groups;
    const objects = [
      {mode: oldMode, object: oldObject},
      {mode: newMode, object: newObject},
    ]
      .filter(({mode}) => mode.startsWith(REGULAR_MODE_PREFIX))
      .map(({object}) => object);

    if (objects.length > 0) {
      changes.push({
        path: records[index + 1] ?? '',
        readSides: () => [...readObjects(root, objects)],
      });
    }
  }

  return changes;
};

/**
 * Lists the index git names for this process: a commit hook inherits
 * `GIT_INDEX_FILE`, which for `git commit <path>` is not the repository's own.
 * Throws when git cannot list or read it.
 */
export const listStagedFiles = (root: string): StagedFiles => {
  const objects = new Map<string, string>();

  for (const entry of splitZStream(
    execGaiaGitRaw(gitZArgs('ls-files', ['--stage']), root)
  )) {
    const groups = REGULAR_ENTRY.exec(entry)?.groups;

    if (groups?.path !== undefined && groups.object !== undefined) {
      objects.set(groups.path, groups.object);
    }
  }

  return {
    paths: [...objects.keys()],
    *read(paths) {
      const held = paths.filter((file) => objects.has(file));
      let index = 0;

      for (const bytes of readObjects(
        root,
        held.map((file) => objects.get(file) ?? '')
      )) {
        yield [held[index] ?? '', bytes];
        index += 1;
      }
    },
  };
};
