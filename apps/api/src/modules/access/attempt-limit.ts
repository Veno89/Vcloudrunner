import { isIPv6 } from 'node:net';

/** Counts attempts per visitor, or for all of them together. Forgets them after a minute. */
export class AttemptLimit {
  private readonly attempts = new Map<string, { since: number; count: number }>();

  constructor(private readonly max: number, private readonly now: () => number = Date.now, private readonly windowMs = 60_000) {}

  /** Counts one attempt, and says whether it is still allowed. */
  allows(key: string): boolean {
    const now = this.now();
    for (const [name, entry] of this.attempts) {
      if (now - entry.since >= this.windowMs) this.attempts.delete(name);
      // In the order of their start, so the rest is younger.
      else break;
    }
    const entry = this.attempts.get(key) ?? { since: now, count: 0 };
    this.attempts.set(key, entry);
    entry.count += 1;
    return entry.count <= this.max;
  }
}

/** One household has a whole range of version 6 addresses, so the range counts as one visitor. */
export function visitorOf(address: string): string {
  if (!isIPv6(address)) return address;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return mapped;
  const [start = '', end] = address.toLowerCase().split('%')[0]!.split('::');
  const left = start === '' ? [] : start.split(':');
  const right = end ? end.split(':') : [];
  const groups = end === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map((group) => Number.parseInt(group, 16).toString(16)).join(':');
}
