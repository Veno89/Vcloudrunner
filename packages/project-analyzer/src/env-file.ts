export interface EnvFileEntry {
  key: string;
  value: string;
  /** The line is commented out, so the project treats it as optional. */
  commented: boolean;
  comment: string;
}

const ENTRY = /^\s*(#\s*)?(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

function parseValue(raw: string): string {
  const value = raw.trim();
  const quote = value[0];

  if (quote === '"' || quote === "'" || quote === '`') {
    const end = value.indexOf(quote, 1);
    if (end > 0) {
      const inner = value.slice(1, end);
      return quote === '"' ? inner.replace(/\\n/g, '\n').replace(/\\r/g, '\r') : inner;
    }
  }

  return value.replace(/\s+#.*$/, '').trim();
}

/** Reads `.env` style text, keeping the comment above each entry as its description. */
export function parseEnvText(text: string): EnvFileEntry[] {
  const entries: EnvFileEntry[] = [];
  let comments: string[] = [];

  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const match = ENTRY.exec(line);
    // "# Note: a = b" is prose, while "# KEY=value" is a disabled entry.
    if (match && (!match[1] || /^[A-Z][A-Z0-9_]*$/.test(match[2]!))) {
      entries.push({
        key: match[2]!,
        value: parseValue(match[3]!),
        commented: Boolean(match[1]),
        comment: comments.join(' ').trim()
      });
      comments = [];
    } else if (/^\s*#/.test(line)) {
      comments.push(line.replace(/^\s*#+\s?/, '').trim());
    } else if (line.trim().length === 0) {
      comments = [];
    }
  }

  return entries;
}
