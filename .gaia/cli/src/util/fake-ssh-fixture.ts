/**
 * A stand-in `ssh` on PATH, so a test of the host lookup never reads the
 * machine's own ssh config. Undo the PATH change with `vi.unstubAllEnvs()`.
 */
import {vi} from 'vitest';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

export type FakeSsh = {
  /** One line of arguments per call; absent until the first call. */
  callsPath: string;
  cleanup: () => void;
};

/** `hostnames` maps a destination to what `ssh -G` prints for it; any other fails. */
export const installFakeSsh = (
  hostnames: Readonly<Record<string, string>>
): FakeSsh => {
  const directory = mkdtempSync(path.join(tmpdir(), 'gaia-fake-ssh-'));
  const callsPath = path.join(directory, 'calls');
  const arms = Object.entries(hostnames).map(
    ([destination, hostname]) =>
      String.raw`  ${destination}) printf 'user git\nhostname ${hostname}\nport 22\n' ;;`
  );

  writeFileSync(
    path.join(directory, 'ssh'),
    [
      '#!/bin/sh',
      String.raw`printf '%s\n' "$*" >> '${callsPath}'`,
      'case "$3" in',
      ...arms,
      '  *) exit 255 ;;',
      'esac',
      '',
    ].join('\n'),
    {mode: 0o755}
  );
  vi.stubEnv('PATH', `${directory}${path.delimiter}${process.env.PATH ?? ''}`);

  return {
    callsPath,
    cleanup: () => {
      rmSync(directory, {force: true, recursive: true});
    },
  };
};
