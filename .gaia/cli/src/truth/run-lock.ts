/**
 * Keeps two processes off one run: each holds its reservations in memory, so
 * together they could spend past the cap.
 */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {ledgerFolder} from './ledger-store.js';
import type {Surroundings} from './step.js';

type Step = (around: Surroundings, args: string[]) => number | Promise<number>;

// A killed process leaves its number behind, and another program may get it.
const isRunning = (effects: Effects, pid: string): boolean => {
  // `-ww`: with no terminal, `ps` cuts the line before a long path ends.
  const {exitCode, stdout} = effects.run('ps', [
    '-ww',
    '-p',
    pid,
    '-o',
    'command=',
  ]);

  return exitCode === 0 && stdout.includes('truth');
};

/** The step, refused while another process is in one that must run alone. */
export const alone =
  (step: Step, ownPid = String(process.pid)): Step =>
  async (around, args) => {
    const {effects, mainRoot} = around;
    const folder = ledgerFolder(mainRoot);
    const file = path.join(folder, 'running.pid');

    effects.mkdir(folder);
    effects.exclusively(`${file}.lock`, () => {
      const pid = effects.readFile(file) ?? '';

      if (pid !== '' && pid !== ownPid && isRunning(effects, pid)) {
        throw new Error(`process ${pid} is already working on the truth run`);
      }

      effects.writeFile(file, ownPid);
    });

    try {
      return await step(around, args);
    } finally {
      effects.writeFile(file, '');
    }
  };
