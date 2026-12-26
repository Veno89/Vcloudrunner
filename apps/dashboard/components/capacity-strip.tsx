import Link from '@/components/link';

import type { PlatformOverview } from '@/lib/hosting';
import { formatBytes, formatPercent } from '@/lib/format';
import { cn } from '@/lib/utils';

interface Segment {
  id: string;
  label: string;
  bytes: number;
  className: string;
  href?: string;
}

const MIN_VISIBLE_SHARE = 0.004;

/**
 * Memory is what limits a home server first, so it is shown as one bar: what Windows uses, what
 * each application uses, and what is left. All numbers are measured.
 */
export function CapacityStrip({ overview }: { overview: PlatformOverview }) {
  const { host, system } = overview;
  const total = host?.memoryTotalBytes ?? system?.docker.memoryBytes;
  if (!total) {
    return null;
  }

  const apps: Segment[] = overview.projects
    .map((project) => ({
      id: project.id,
      label: project.name,
      bytes: project.services.reduce((sum, service) => sum + (service.runtime?.memoryBytes ?? 0), 0),
      className: 'bg-primary hover:bg-primary/80',
      href: `/projects/${project.id}`
    }))
    .filter((segment) => segment.bytes > 0)
    .sort((left, right) => right.bytes - left.bytes);
  const appBytes = apps.reduce((sum, segment) => sum + segment.bytes, 0);
  const free = host ? host.memoryFreeBytes : null;
  const otherBytes = host ? Math.max(0, total - host.memoryFreeBytes - appBytes) : 0;
  const segments: Segment[] = [
    ...(otherBytes > 0 ? [{ id: 'other', label: `${host?.operatingSystem ?? 'Windows'}, Docker and other programs`, bytes: otherBytes, className: 'bg-muted-foreground/35' }] : []),
    ...apps
  ];

  return (
    <section aria-labelledby="capacity" className="space-y-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 id="capacity" className="text-sm font-semibold">Memory{host ? ` of ${host.computerName}` : ' available to Docker'}</h2>
        <p className="tabular text-sm text-muted-foreground">
          {free !== null
            ? <><span className="font-semibold text-foreground">{formatBytes(free)} free</span> of {formatBytes(total)}</>
            : <><span className="font-semibold text-foreground">{formatBytes(appBytes)} used by applications</span>, limit {formatBytes(total)}</>}
        </p>
      </div>

      <div className="flex h-5 w-full gap-0.5 overflow-hidden rounded-[5px] bg-muted">
        {segments.filter((segment) => segment.bytes / total >= MIN_VISIBLE_SHARE).map((segment) => {
          const style = { width: `${(segment.bytes / total) * 100}%` };
          const title = `${segment.label}: ${formatBytes(segment.bytes)}`;
          return segment.href
            ? <Link key={segment.id} href={segment.href} title={title} aria-label={title} className={cn('h-full min-w-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground', segment.className)} style={style} />
            : <span key={segment.id} title={title} className={cn('h-full', segment.className)} style={style} />;
        })}
      </div>

      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
        {otherBytes > 0 ? <LegendItem swatch="bg-muted-foreground/35" label={segments[0]!.label} value={formatBytes(otherBytes)} /> : null}
        <LegendItem swatch="bg-primary" label="Your applications" value={formatBytes(appBytes)} />
        {free !== null ? <LegendItem swatch="bg-muted ring-1 ring-inset ring-border" label="Free" value={formatBytes(free)} /> : null}
      </ul>
    </section>
  );
}

function LegendItem({ swatch, label, value }: { swatch: string; label: string; value: string }) {
  return (
    <li className="flex items-center gap-1.5">
      <span className={cn('h-2.5 w-2.5 rounded-[3px]', swatch)} aria-hidden="true" />
      {label} <span className="tabular text-foreground">{value}</span>
    </li>
  );
}

/** Processor and disk as plain numbers with a short meaning, next to the memory bar. */
export function CapacityFacts({ overview }: { overview: PlatformOverview }) {
  const { host, system } = overview;
  const disk = host ? { free: host.diskFreeBytes, total: host.diskTotalBytes } : system?.disk ? { free: system.disk.freeBytes, total: system.disk.totalBytes } : null;
  const diskLow = disk ? disk.free < 15 * 1024 ** 3 : false;

  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:flex sm:gap-x-10">
      <Fact label="Processor, whole computer" value={formatPercent(host?.cpuPercent)} hidden={!host} />
      <Fact label="Processor, your applications" value={formatPercent(system?.apps.cpuPercent)} hidden={!system} />
      <Fact label="Free disk space" value={disk ? formatBytes(disk.free) : '–'} detail={disk ? `of ${formatBytes(disk.total)}` : undefined} warning={diskLow} />
      <Fact label="Docker may use" value={system ? formatBytes(system.docker.memoryBytes) : '–'} detail={system ? `memory, ${system.docker.cpus} processors` : undefined} hidden={!system} />
    </dl>
  );
}

function Fact({ label, value, detail, warning, hidden }: { label: string; value: string; detail?: string; warning?: boolean; hidden?: boolean }) {
  return hidden ? null : (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="tabular mt-0.5 text-sm"><span className={cn('font-semibold', warning && 'text-warning')}>{value}</span>{detail ? <span className="text-muted-foreground"> {detail}</span> : null}</dd>
    </div>
  );
}
