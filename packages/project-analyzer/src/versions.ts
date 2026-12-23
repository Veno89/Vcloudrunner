/** Active long-term-support release, used when a project does not ask for a version. */
export const DEFAULT_NODE_VERSION = '24';
export const DEFAULT_PYTHON_VERSION = '3.13';

const KNOWN_NODE_MAJORS = [24, 22, 20, 18, 16];

/**
 * Turns a version request such as `22.15.x`, `>=20`, `^18.2` or `lts/jod` into an image tag.
 * Returns null when the request cannot be understood.
 */
export function resolveNodeVersion(request: string | undefined | null): string | null {
  const value = request?.trim().replace(/^v/i, '');
  if (!value) {
    return null;
  }

  const named: Record<string, string> = { 'lts/*': DEFAULT_NODE_VERSION, 'lts/krypton': '24', 'lts/jod': '22', 'lts/iron': '20', 'lts/hydrogen': '18' };
  if (named[value.toLowerCase()]) {
    return named[value.toLowerCase()]!;
  }

  const exact = /^=?\s*v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?$/i.exec(value);
  if (exact) {
    return [exact[1], exact[2], exact[3]].filter((part): part is string => part !== undefined && /^\d+$/.test(part)).join('.');
  }

  const tilde = /^~\s*v?(\d+)(?:\.(\d+))?/.exec(value);
  if (tilde && !value.includes('||')) {
    return tilde[2] ? `${tilde[1]}.${tilde[2]}` : tilde[1]!;
  }

  // For ranges, take the newest maintained major that satisfies one of the alternatives.
  for (const major of KNOWN_NODE_MAJORS) {
    const accepted = value.split('||').some((part) => {
      const comparators = [...part.matchAll(/(>=|<=|>|<|\^|=)?\s*v?(\d+)(?:\.(\d+))?(?:\.\d+)?/g)];
      return comparators.length > 0 && comparators.every(([, operator, majorText, minorText]) => {
        const bound = Number(majorText);
        if (operator === '>=') return major >= bound;
        if (operator === '>') return major > bound || (major === bound && minorText !== undefined);
        if (operator === '<') return major < bound || (major === bound && Number(minorText ?? 0) > 0);
        if (operator === '<=') return major <= bound;
        return major === bound;
      });
    });
    if (accepted) {
      return String(major);
    }
  }

  const lowest = /(\d+)/.exec(value);
  return lowest ? lowest[1]! : null;
}
