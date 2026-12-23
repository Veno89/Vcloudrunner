const MAX_LINES = 8;
const NOISE = /^(at |\.{3} |-+$|>|={3,}|node:internal|\}|\{|ignore-listed|digest:|npm (notice|warn)|npm error (A complete log|code|path|command|workspace|location))|ignore-listed frames|deprecated/i;
const ERROR = /(^|[\s[(:])(error|err!|exception|fatal|failed|cannot|could not|unsupported|not found|missing)\b|\berror TS\d+/i;

/**
 * Finds the lines that name the actual problem in the output of a failed build. Tools print the
 * cause first and general remarks last, so the first real error is the useful one.
 */
export function summarizeBuildError(output: readonly string[]): string {
  // After this divider, Docker repeats the output and quotes the Dockerfile.
  const divider = output.findIndex((line) => /^-{4,}\s*$/.test(line.trim()));
  const lines = (divider > 0 ? output.slice(0, divider) : output)
    .map((line) => line.replace(/^#\d+\s+(?:\d+\.\d+\s)?/, '').trimEnd())
    .filter((line) => line.trim().length > 0 && !/^(sha256:|extracting|DONE|CACHED|\[\w.*\] )/.test(line.trim()));

  // A stated cause explains more than the error that wraps it.
  const cause = lines.findIndex((line) => /\[?cause\]?:\s/i.test(line));
  const first = cause >= 0 ? cause : lines.findIndex((line) => ERROR.test(line) && !NOISE.test(line.trim()) && !/\b0 errors?\b/i.test(line));
  if (first < 0) {
    return lines.slice(-3).join('\n').trim();
  }

  return lines
    .slice(first, first + MAX_LINES * 3)
    .filter((line) => !NOISE.test(line.trim()))
    .slice(0, MAX_LINES)
    .map((line) => line.replace(/^\s*\[?cause\]?:\s*/i, ''))
    .join('\n')
    .trim();
}
