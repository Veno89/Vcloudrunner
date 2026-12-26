'use client';

import { useSyncExternalStore } from 'react';

const STYLES = {
  short: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  time: { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' },
  full: { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

const never = () => () => undefined;

/** A time as on the clock on the wall. The server does not know the time zone, so the browser fills it in. */
export function LocalTime({ value, show = 'full', className }: { value: string; show?: keyof typeof STYLES; className?: string }) {
  const text = useSyncExternalStore(never, () => new Date(value).toLocaleString('sv-SE', STYLES[show]), () => '');
  return <time dateTime={value} className={className}>{text}</time>;
}
