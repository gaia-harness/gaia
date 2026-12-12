/** A reviewer's cited file as a repository-relative path. */
import {realpathSync} from 'node:fs';
import path from 'node:path';
import type {FlowContext} from './state.js';

// Whatever can stand before a path: quotes, brackets and Claude's `@` mention.
const BEFORE_PATH = /^[^\p{L}\p{N}._/$~]+/u;
// A quoted path: the quotes bound it; location text inside them is still cut.
const QUOTED_PATH = /^(?:([`"'])(.+?)\1|“(.+?)”|‘(.+?)’)/u;
// The shortest prefix ending in a file extension that no path character
// follows, so a space or bracket inside the name stays and location text after
// it goes. A `.` that ends the sentence is not a path character.
const EXTENSION_PATH =
  /^.*?\.[\p{L}\p{N}]+(?=$|[^\p{L}\p{M}\p{N}._/$~+-]|\.(?![\p{L}\p{N}]))/u;
// A file name can hold an extension-like dot and then a space
// (`Next.js Upgrade.md`), so the name goes on while what follows is more name
// ending in an extension. Between quotes any words and extension are name;
// unquoted, only words ending in a Markdown extension (the pages whose names
// hold spaces) with no word that points somewhere else, so that
// `a.ts documented in README.md` stays `a.ts`.
const QUOTED_NAME_REST =
  /^\s[^./:;,()[\]@#]*\.\p{L}[\p{L}\p{N}]*(?=$|[^\p{L}\p{M}\p{N}._/$~+-]|\.(?![\p{L}\p{N}]))/u;
const BARE_NAME_REST =
  /^(?:\s+(?!(?:and|at|by|from|in|lines?|per|see|via)(?![\p{L}\p{N}]))[^\s./:;,()[\]@#]+)+\.mdx?(?=$|[^\p{L}\p{M}\p{N}._/$~+-]|\.(?![\p{L}\p{N}]))/u;
// An allowlist, since the punctuation that can follow a path has no end. `@`
// stays for scoped folders unless a line number follows it.
const PATH_TOKEN = /^(?:[\p{L}\p{M}\p{N}._/$~+-]|@(?!L?\d))*/u;

/**
 * The path in a reviewer's cited file, without its quotes or location text:
 * reviewers write `a.ts:12`, `"a.ts", line 12` or `@a.ts`. Location text has no
 * fixed form, so a quoted path drops what follows its closing quote, and any
 * path is cut after the first file extension that no path character follows and
 * no further part of the name follows; a
 * path with no extension keeps its leading token. The whole path is kept, spaces and the
 * `(` of a route group included: two files cut to one prefix would count as
 * one file. A leading `@` goes, so a scoped folder at the root matches its
 * unscoped name.
 */
export const citedPath = (cited: string): string => {
  const trimmed = cited.trim();
  const match = QUOTED_PATH.exec(trimmed);
  const quoted = match?.[2] ?? match?.[3] ?? match?.[4];
  const unwrapped = (quoted?.trim() ?? trimmed).replace(BEFORE_PATH, '');

  let named = EXTENSION_PATH.exec(unwrapped)?.[0];

  if (named === undefined) return PATH_TOKEN.exec(unwrapped)?.[0] ?? '';

  const nameRest = quoted === undefined ? BARE_NAME_REST : QUOTED_NAME_REST;

  for (
    let rest = nameRest.exec(unwrapped.slice(named.length));
    rest !== null;
    rest = nameRest.exec(unwrapped.slice(named.length))
  ) {
    named += rest[0];
  }

  return named;
};

// The path resolved and, when it exists, its real path: a root with a
// trailing slash, or a checkout reached through a symlink, is otherwise
// missed and the next root matches.
const spellings = (file: string): string[] => {
  const normal = path.resolve(file);

  try {
    return [normal, realpathSync(file)];
  } catch {
    return [normal];
  }
};

// A reviewer may cite a file by its absolute path, under the audited
// worktree or under the main checkout, and the fix verifier refuses an
// absolute path. The worktree root is tried first: it sits inside the main
// checkout, so the other order would leave `.claude/worktrees/<name>/` on.
export const repoRelative = (
  {mainRoot, root}: FlowContext,
  cited: string
): string => {
  const file = cited.trim();
  // Quotes or location text would hide an absolute path from the check below.
  const named = citedPath(file);

  if (!path.isAbsolute(named)) return file;

  const candidates = spellings(named);

  for (const checkout of [root, mainRoot]) {
    for (const prefix of spellings(checkout)) {
      const inside = candidates.find((candidate) =>
        candidate.startsWith(`${prefix}/`)
      );

      if (inside !== undefined) return inside.slice(prefix.length + 1);
    }
  }

  return file;
};
