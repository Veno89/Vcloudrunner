export interface EnvFileEntry {
  key: string;
  value: string;
  /** The line is commented out, so the project treats it as optional. */
  commented: boolean;
  comment: string;
}

const ENTRY = /^\s*(#\s*)?(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;
const ESCAPES: Record<string, string> = { n: '\n', r: '\r', '"': '"', '\\': '\\' };

/** Position of the quote that ends a value, or -1 when it is on a later line. */
function findEnd(text: string, quote: string): number {
  for (let index = 1; index < text.length; index += 1) {
    if (quote === '"' && text[index] === '\\') {
      index += 1;
    } else if (text[index] === quote) {
      return index;
    }
  }
  return -1;
}

function parseQuoted(text: string): string | null {
  const quote = text[0];
  if (quote !== '"' && quote !== "'" && quote !== '`') {
    return null;
  }
  const end = findEnd(text, quote);
  if (end < 0) {
    return null;
  }
  const inner = text.slice(1, end);
  return quote === '"' ? inner.replace(/\\(["\\nr])/g, (_match, character: string) => ESCAPES[character]!) : inner;
}

/**
 * Reads `.env` style text: comments, `export`, quotes, and values with several lines, such as keys.
 * `unreadable` counts the lines that are neither an entry nor a comment.
 */
export function readEnvText(text: string): { entries: EnvFileEntry[]; unreadable: number } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const entries: EnvFileEntry[] = [];
  let comments: string[] = [];
  let unreadable = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const match = ENTRY.exec(line);
    // "# Note: a = b" is prose, while "# KEY=value" is a disabled entry.
    if (match && (!match[1] || /^[A-Z][A-Z0-9_]*$/.test(match[2]!))) {
      const raw = match[3]!;
      let value = parseQuoted(raw.trim());
      if (value === null && !match[1] && /^\s*["'`]/.test(raw)) {
        // The closing quote is on a later line. Without one, the quote is part of the value.
        for (let last = index + 1; last < lines.length && value === null; last += 1) {
          value = parseQuoted([raw.trimStart(), ...lines.slice(index + 1, last + 1)].join('\n'));
          if (value !== null) {
            index = last;
          }
        }
      }
      entries.push({
        key: match[2]!,
        value: value ?? raw.replace(/\s+#.*$/, '').trim(),
        commented: Boolean(match[1]),
        comment: comments.join(' ').trim()
      });
      comments = [];
    } else if (/^\s*#/.test(line)) {
      comments.push(line.replace(/^\s*#+\s?/, '').trim());
    } else if (line.trim().length === 0) {
      comments = [];
    } else {
      unreadable += 1;
    }
  }

  return { entries, unreadable };
}

/** The entries of `.env` style text, keeping the comment above each one as its description. */
export function parseEnvText(text: string): EnvFileEntry[] {
  return readEnvText(text).entries;
}

/** Writes a value so that this and other programs read exactly the same again. */
export function formatEnvValue(value: string): string {
  if (/^[^\s#"'`\\$]+$/.test(value)) {
    return value;
  }
  // Nothing inside of single quotes has a special meaning, not even a backslash or a new line.
  for (const quote of ["'", '`']) {
    if (!value.includes(quote) && !value.includes('\r')) {
      return `${quote}${value}${quote}`;
    }
  }
  return `"${value.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`;
}
