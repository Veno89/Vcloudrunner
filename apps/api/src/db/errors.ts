/** Codes of PostgreSQL. */
export const UNIQUE_VIOLATION = '23505';
export const FOREIGN_KEY_VIOLATION = '23503';

/**
 * Whether the database refused a change because of one of these constraints. Drizzle wraps the error of
 * the driver, so code and constraint are on its cause and not on the error itself.
 */
export function violatesConstraint(error: unknown, code: typeof UNIQUE_VIOLATION | typeof FOREIGN_KEY_VIOLATION, ...constraints: string[]): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const { code: found, constraint } = current as { code?: unknown; constraint?: unknown };
    if (found === code) {
      return typeof constraint === 'string' && constraints.includes(constraint);
    }
  }
  return false;
}
