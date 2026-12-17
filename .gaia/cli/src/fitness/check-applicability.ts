import {statSync} from 'node:fs';
import path from 'node:path';
import type {RuleContext} from './context.js';
import type {Category, FileKind} from './types.js';

const hasHookEntry = (parsed: unknown): boolean => {
  if (parsed === null || typeof parsed !== 'object') return false;

  const {hooks} = parsed as {hooks?: unknown};

  if (hooks === null || typeof hooks !== 'object') return false;

  return Object.values(hooks).some(
    (groups: unknown) =>
      Array.isArray(groups) &&
      groups.some((group: unknown) => {
        if (group === null || typeof group !== 'object') return false;

        const inner = (group as {hooks?: unknown}).hooks;

        return Array.isArray(inner) ? inner.length > 0 : 'command' in group;
      })
  );
};

export const isDirectory = (target: string): boolean => {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
};

const hasAnyKind = (
  context: RuleContext,
  kinds: readonly FileKind[]
): boolean => kinds.some((kind) => context.filesOfKind(kind).length > 0);

/**
 * Whether a category has anything to grade. A category with no input is `n/a`
 * rather than `A+`, so an absent hooks section never reads as a clean one.
 */
export const APPLICABILITY: Readonly<
  Record<Category, (context: RuleContext) => boolean>
> = {
  authoring: (context) =>
    hasAnyKind(context, ['skill', 'command', 'agent', 'reference', 'playbook']),
  claudemd: () => true,
  frontmatter: (context) => hasAnyKind(context, ['skill', 'command', 'agent']),
  hooks: (context) =>
    context.settingsFiles.some((file) => hasHookEntry(file.parsed)),
  prompt: (context) => hasAnyKind(context, ['skill', 'command', 'agent']),
  rules: (context) => hasAnyKind(context, ['rule']),
  settings: (context) =>
    hasAnyKind(context, ['settings', 'settings-local', 'fitness-config']),
  wiki: (context) => isDirectory(path.join(context.rootDirectory, 'wiki')),
};
