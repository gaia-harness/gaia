import {expect, test} from 'vitest';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {moveFilesAside} from '../tree-check.js';

test('a file that is gone before its move does not count as one that could not be moved', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tree-check-'));
  const folder = path.join(root, 'aside');

  try {
    writeFileSync(path.join(root, 'kept.txt'), 'kept');

    expect(
      moveFilesAside(
        {effects: realEffects, root},
        {files: ['gone.swp', 'kept.txt'], folder}
      )
    ).toBeUndefined();
    expect(readFileSync(path.join(folder, 'kept.txt'), 'utf8')).toBe('kept');
  } finally {
    rmSync(root, {force: true, recursive: true});
  }
});
