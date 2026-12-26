/** Drizzle puts the values of a failed query into its message. They can be secrets, so they stay out of the log. */
function withoutValues(text: string) {
  return text.replace(/\nparams: [\s\S]*?(?=\n\s+at |$)/g, '');
}

/** What the log says about an error. Without this, an error is written as `{}`. */
export function describeError(error: unknown): unknown {
  if (!(error instanceof Error)) {
    return error;
  }
  const { code } = error as { code?: unknown };
  return {
    type: error.name,
    message: withoutValues(error.message),
    ...(code === undefined ? {} : { code }),
    stack: withoutValues(error.stack ?? ''),
    ...(error.cause === undefined ? {} : { cause: describeError(error.cause) })
  };
}

export const errorSerializers = {
  error: describeError,
  err: describeError as (error: Error) => { type: string; message: string; stack: string }
};
