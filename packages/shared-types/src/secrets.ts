const SECRET_NAME = /(SECRET|TOKEN|PASS(WORD|WD)?|PWD|CREDENTIAL|PRIVATE|API_?KEY|ACCESS_?KEY|ENCRYPTION|SIGNING|_KEY$|DSN|AUTH)/i;
const PUBLIC_NAME = /^(NEXT_PUBLIC_|VITE_|PUBLIC_|REACT_APP_|NUXT_PUBLIC_|VCLOUDRUNNER_)/;

/** Which settings must never show up in a log. Addresses, names and flags stay readable. */
export function secretValuesOf(settings: Record<string, string>): string[] {
  return Object.entries(settings).flatMap(([name, value]) => {
    if (PUBLIC_NAME.test(name)) {
      return [];
    }
    const password = /^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]*:([^@/?#\s]+)@/i.exec(value)?.[1];
    if (password) {
      return [value, password];
    }
    return SECRET_NAME.test(name) || value.includes('PRIVATE KEY') ? [value, ...value.split('\n')] : [];
  });
}

/** Hides secret values, and control characters that would garble the log. */
export function createLineCleaner(secretValues: string[]) {
  const secrets = [...new Set(secretValues.map((value) => value.trim()))]
    // Short or common values such as "3000" or "true" would blank out ordinary text.
    .filter((value) => value.length >= 6 && !/^(true|false|production|development|localhost|\d+)$/i.test(value))
    .sort((left, right) => right.length - left.length);

  return (line: string) => {
    // eslint-disable-next-line no-control-regex
    let cleaned = line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
    for (const secret of secrets) {
      cleaned = cleaned.split(secret).join('••••••');
    }
    return cleaned;
  };
}
