interface CheckLogger {
  info(message: string, metadata?: Record<string, unknown>): void;
  warn(message: string, metadata?: Record<string, unknown>): void;
}

/**
 * The check after a start and every 30 seconds. Applications and their addresses come first, and nothing
 * after them can hold them up: a website has to work although the database server has a problem.
 */
export function createRegularCheck<T>(steps: {
  /** Before anything else: applications must not run without it. A failure is told, but stops nothing. */
  keepOutOfHome(): Promise<unknown>;
  reconcile(): Promise<T>;
  /** Returns whether the server got a new certificate. */
  renewDatabaseCertificate(): Promise<boolean>;
  housekeeping: Array<() => Promise<unknown>>;
  logger: CheckLogger;
}): () => Promise<T> {
  const attempt = (what: string, run: () => Promise<unknown>) => run().catch((error: unknown) => {
    steps.logger.warn(`${what} failed`, { message: error instanceof Error ? error.message : String(error) });
  });

  return async () => {
    await attempt('keeping applications out of the home network', () => steps.keepOutOfHome());
    const result = await steps.reconcile();
    await attempt('renewing the certificate of the application database server', async () => {
      if (await steps.renewDatabaseCertificate()) {
        steps.logger.info('the application database server has a new certificate');
      }
    });
    await Promise.all(steps.housekeeping.map((run) => attempt('housekeeping', run)));
    return result;
  };
}
