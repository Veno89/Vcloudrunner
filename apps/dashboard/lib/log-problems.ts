/** Whether a message reports a problem, by its level or by the words that programs use for one. */
export function findProblem(line: { message: string; level?: string }): 'error' | 'warning' | null {
  if (line.level === 'error' || /\b([a-z]*error|errors|[a-z]*exception|fatal|failed|panic|unhandled)\b/i.test(line.message) && !/\b(0|no|without) (errors?|failed)\b/i.test(line.message)) {
    return 'error';
  }
  return line.level === 'warn' || /\bwarn(ing)?s?\b/i.test(line.message) ? 'warning' : null;
}
