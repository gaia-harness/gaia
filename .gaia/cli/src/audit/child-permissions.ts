/**
 * The permission deny rules every audit child carries over the audit folder,
 * as settings fragments `isolation.ts` merges into the child's settings. A
 * deny rule binds even under `bypassPermissions`, an `Edit` rule covers every
 * file-editing tool and a `Read` rule every file-reading one. Bash is outside
 * both.
 */
import path from 'node:path';

// What the driver alone writes in the audit folder, the merge base's scripts
// and hooks it runs later (`machinery/**`) included. A write child reads the
// folder and writes elsewhere in it (the test evaluator's verdicts).
const DRIVER_OWNED_FILES = [
  'approved.md',
  'brief.md',
  'calls/**',
  'child-sessions.txt',
  'description.md',
  'design-choices.md',
  'distiller-input.md',
  'dropped-fix-*.patch',
  'events.jsonl',
  'fix-*/**',
  'gate-*.log',
  'instructions-root.md',
  'instructions.md',
  'machinery/**',
  'oracles/**',
  'park-comment.md',
  'pr-body.md',
  'pr-comment-full.md',
  'pr-comment.md',
  'read-only-settings.json',
  'test-judge/route.json',
  'unjudged/verdicts.json',
  'write-settings.json',
];

// Other children's prompts and answers, which hold the detail of diverted
// security findings. No child's prompt points it there.
const UNREADABLE_BY_CHILDREN = 'calls/**';

/** A leading `//` is an absolute path in a permission rule. */
const permissionRule = (
  tool: 'Edit' | 'Read',
  auditFolder: string,
  file: string
): string => `${tool}(/${path.join(auditFolder, file)})`;

/** Denies a child that only reads the files it has no business reading. */
export const denyPrivateReads = (
  auditFolder: string
): {permissions: {deny: string[]}} => ({
  permissions: {
    deny: [permissionRule('Read', auditFolder, UNREADABLE_BY_CHILDREN)],
  },
});

/** Denies a write child the driver's own files, and the private reads. */
export const denyDriverFiles = (
  auditFolder: string
): {permissions: {deny: string[]}} => ({
  permissions: {
    deny: [
      ...DRIVER_OWNED_FILES.map((file) =>
        permissionRule('Edit', auditFolder, file)
      ),
      ...denyPrivateReads(auditFolder).permissions.deny,
    ],
  },
});
