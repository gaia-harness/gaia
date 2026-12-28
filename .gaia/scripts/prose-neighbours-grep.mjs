// The search behind prose-neighbours.mjs: every line of the tree that names
// one of a change's literals as a whole word, streamed row by row.

import {spawn} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

// A failing git can write without end; its first lines name the failure.
const MAXIMUM_STDERR_LENGTH = 64 * 1024;
// History ledgers and generated files, never prose a change makes stale.
const EXCLUDED_PATHSPECS = [
  ':!wiki/meta/**',
  // Both CLI bundles; the glob avoids naming the maintainer one, which no
  // adopter tree has.
  ':(exclude,glob).gaia/cli/gaia*',
  // Not kept current, so a change never makes it false.
  ':(exclude)apps/web/.claude/instructions/remove-i18n.md',
  ':!**/*.snap',
  ':!**/*.json',
  ':!**/*.jsonl',
  ':!pnpm-lock.yaml',
];
// The search is one PCRE pattern: the literals as a trie of alternations, so
// at each position the engine follows one branch per character instead of
// trying every literal, which `-F -w` and a flat alternation both do and which
// passes the deadline on a large change. git refuses a pattern whose compiled
// form passes PCRE2's size limit; a refusal splits the literals into twice as
// many patterns, up to this many, past which the search falls back to `-F -w`.
const MAXIMUM_PATTERNS = 64;
// git's refusal when built without PCRE, matched as its whole line: a size
// refusal quotes the pattern, whose literals can hold any of these words.
const NO_PCRE = /^fatal: cannot use Perl-compatible regexes when not compiled with USE_LIBPCRE$/m;
// `-w`'s word characters, ASCII only, so a non-ASCII letter beside a literal
// bounds it as it does under `-w`.
const WORD_CHARACTER = '[A-Za-z0-9_]';

// A zero timeout means none to Node, so a passed deadline still gets 1 ms.
export const millisecondsUntil = (deadline) => Math.max(1, deadline - Date.now());

/**
 * Hands each line of `git`'s output to `onLine` as it arrives: the matches of a
 * common literal run past any buffer. `onLine` returns false to stop and kill
 * git, as `deadline` does. Resolves with the exit status, null when
 * killed, and the start of stderr.
 */
const gitLines = (root, args, deadline, onLine) =>
  new Promise((resolve) => {
    const child = spawn('git', ['-C', root, '-c', 'core.quotePath=false', ...args], {
      timeout: millisecondsUntil(deadline),
    });
    // A line's chunks are joined once, at its end: re-copying the partial line
    // on every chunk is quadratic in its length.
    let pending = [];
    let stderr = '';
    let isStopped = false;
    const hand = (line) => {
      if (isStopped || onLine(line) !== false) return;
      isStopped = true;
      child.kill();
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      let from = 0;
      for (let end = chunk.indexOf('\n'); end !== -1; end = chunk.indexOf('\n', from)) {
        pending.push(chunk.slice(from, end));
        hand(pending.join(''));
        pending = [];
        from = end + 1;
      }
      if (from < chunk.length) pending.push(chunk.slice(from));
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(0, MAXIMUM_STDERR_LENGTH);
    });
    child.on('error', (error) => resolve({status: null, stderr: error.message}));
    child.on('close', (status, signal) => {
      if (pending.length > 0) hand(pending.join(''));
      resolve({
        status,
        stderr: signal === null ? stderr : `killed by ${signal}; ${stderr}`,
      });
    });
  });

const PCRE_SPECIAL = /[$()*+.?[\\\]^{|}]/g;

// One alternation matching exactly `words`, branching on shared prefixes. A node
// is made after its parent, so reading them in reverse has each child's pattern
// ready with no recursion, which a long literal would overflow.
const trieOf = (words) => {
  const root = new Map();
  const nodes = [root];
  for (const word of words) {
    let node = root;
    for (const character of word) {
      if (!node.has(character)) {
        const child = new Map();
        node.set(character, child);
        nodes.push(child);
      }
      node = node.get(character);
    }
    node.set('', undefined);
  }
  const patterns = new Map();
  const patternFor = (node) => {
    const branches = [...node]
      .filter(([character]) => character !== '')
      .map(([character, next]) => `${character.replaceAll(PCRE_SPECIAL, String.raw`\$&`)}${patterns.get(next)}`);
    if (branches.length === 0) return '';
    const body = branches.length === 1 ? branches[0] : `(?:${branches.join('|')})`;
    if (!node.has('')) return body;
    return branches.length === 1 ? `(?:${body})?` : `${body}?`;
  };
  for (const node of nodes.toReversed()) patterns.set(node, patternFor(node));
  return patterns.get(root);
};

/** The literals as at most `parts` whole-word PCRE patterns, each a trie of a sorted slice. */
const patternsOf = (literals, parts) => {
  const sorted = [...literals].toSorted();
  const size = Math.ceil(sorted.length / parts);
  const patterns = [];
  for (let start = 0; start < sorted.length; start += size) {
    const trie = trieOf(sorted.slice(start, start + size));
    patterns.push(`(?<!${WORD_CHARACTER})(?:${trie})(?!${WORD_CHARACTER})`);
  }
  return patterns;
};

/**
 * Greps the tree for the Set `literals`, handing each row to `onRow`: by PCRE
 * patterns, or by `-F -w` where git has no PCRE or refuses the smallest
 * patterns. A refusal comes before git prints a row, so a retry repeats none.
 */
export const grepLiterals = async (root, literals, deadline, onRow) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'prose-neighbours-'));
  const patternFile = path.join(folder, 'patterns');
  const search = async (mode) => {
    let rows = 0;
    const result = await gitLines(
      root,
      [
        // -z, so a path git would C-quote arrives as the file it names.
        // --no-column: `grep.column` would add a field to each row.
        'grep', '-z', '-n', '--no-column', '-I', ...mode, '--no-color', '-f', patternFile,
        '--', '.', ...EXCLUDED_PATHSPECS,
      ],
      deadline,
      (row) => {
        rows += 1;
        return onRow(row);
      }
    );
    return {...result, rows};
  };
  try {
    for (let parts = 1; parts <= Math.min(MAXIMUM_PATTERNS, literals.size); parts *= 2) {
      writeFileSync(patternFile, `${patternsOf(literals, parts).join('\n')}\n`);
      const result = await search(['-P']);
      // Exit 1 is no match; a killed git (null) or a failure after a row is final.
      if (result.status === 0 || result.status === 1 || result.status === null || result.rows > 0) {
        return result;
      }
      if (NO_PCRE.test(result.stderr)) break;
    }
    writeFileSync(patternFile, `${[...literals].join('\n')}\n`);
    return await search(['-F', '-w']);
  } finally {
    rmSync(folder, {force: true, recursive: true});
  }
};
