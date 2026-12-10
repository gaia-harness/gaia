/**
 * The Quality Gate's Quick check: a changed path matching it is something
 * typecheck, lint, tests or the build can inspect. The page's Quick check
 * runs it through `gaia audit gate-paths`.
 */
export const GATE_PATH_PATTERN =
  /\.(ts|tsx|js|jsx|mjs|cjs|css)$|^([^/]+\/)*(package\.json|pnpm-lock\.yaml|tsconfig.*\.json|vite\.config\.|vitest\.config\.|playwright\.config\.|eslint\.config\.)|^(\.gaia\/packages\.json|([^/]+\/)*gaia\.package\.json)$/;

/** The paths GATE_PATH_PATTERN matches. */
export const selectGatePaths = (paths: readonly string[]): string[] =>
  paths.filter((file) => GATE_PATH_PATTERN.test(file));
