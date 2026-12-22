import type {z} from 'zod';

/**
 * Render a `ZodError` into a single-line, human-readable summary prefixed
 * with the offending file path. Shared, so every reader that uses it reports a
 * malformed file in the same format.
 */
export const summarizeZodError = (
  filePath: string,
  error: z.ZodError
): string => {
  const lines = error.issues.map((issue) => {
    const pathString =
      issue.path.length === 0 ? '<root>' : issue.path.join('.');

    return `${pathString}: ${issue.message}`;
  });

  return `${filePath}: ${lines.join('; ')}`;
};
