'use client';

import { useId, useMemo, useState } from 'react';

import { formatBytes, formatPercent } from '@/lib/format';
import { buildSeries, type ResourceSample } from '@/lib/resource-series';

const WIDTH = 480;
const HEIGHT = 96;

/** Memory and processor of the last 24 hours, as two small charts with one scale each. */
export function ResourceHistory({ samples }: { samples: ResourceSample[] }) {
  if (samples.length < 3) {
    return <p className="text-sm text-muted-foreground">Measurements are collected every 5 minutes. The first charts appear after about 15 minutes.</p>;
  }
  return (
    <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
      <Chart title="Memory" samples={samples} read={(sample) => sample.memoryBytes} format={formatBytes} />
      <Chart title="Processor" samples={samples} read={(sample) => sample.cpuPercent} format={formatPercent} minimumTop={5} />
    </div>
  );
}

function Chart({ title, samples, read, format, minimumTop = 0 }: {
  title: string;
  samples: ResourceSample[];
  read: (sample: ResourceSample) => number | null;
  format: (value: number | null) => string;
  minimumTop?: number;
}) {
  const id = useId();
  const [active, setActive] = useState<number | null>(null);
  const series = useMemo(() => buildSeries(samples.map((sample) => ({ at: Date.parse(sample.at), value: read(sample) })), { width: WIDTH, height: HEIGHT, minimumTop }), [samples, read, minimumTop]);
  const last = series.points.at(-1);
  const point = active === null ? null : series.points[active] ?? null;
  const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const select = (clientX: number, element: SVGSVGElement) => {
    const box = element.getBoundingClientRect();
    const x = ((clientX - box.left) / box.width) * WIDTH;
    setActive(series.points.reduce((best, item, index) => (Math.abs(item.x - x) < Math.abs(series.points[best]!.x - x) ? index : best), 0));
  };

  if (!last) {
    return null;
  }
  return (
    <figure className="min-w-0">
      <figcaption id={id} className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium">{title}</span>
        <span className="tabular text-muted-foreground" suppressHydrationWarning>
          {point ? <><span className="font-semibold text-foreground">{format(point.value)}</span> at {time(point.at)}</> : <><span className="font-semibold text-foreground">{format(last.value)}</span> now, highest {format(series.highest)}</>}
        </span>
      </figcaption>
      <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-2">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-labelledby={id} tabIndex={0}
          className="h-24 w-full touch-pan-y rounded-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onPointerMove={(event) => select(event.clientX, event.currentTarget)} onPointerLeave={() => setActive(null)} onBlur={() => setActive(null)}
          onKeyDown={(event) => {
            const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
            if (step !== 0) {
              event.preventDefault();
              setActive((current) => Math.min(series.points.length - 1, Math.max(0, (current ?? series.points.length - 1) + step)));
            }
          }}
        >
          {[0, 0.5, 1].map((share) => <line key={share} x1={0} x2={WIDTH} y1={1 + share * (HEIGHT - 2)} y2={1 + share * (HEIGHT - 2)} className="stroke-border" strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
          {series.segments.map((segment) => (
            <g key={segment.line}>
              <path d={segment.area} fill="currentColor" opacity={0.1} />
              <path d={segment.line} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </g>
          ))}
          {point ? <line x1={point.x} x2={point.x} y1={0} y2={HEIGHT} className="stroke-foreground/50" strokeWidth={1} vectorEffect="non-scaling-stroke" /> : null}
        </svg>
        <div className="tabular flex flex-col justify-between text-right text-[0.6875rem] leading-none text-muted-foreground" aria-hidden="true"><span>{format(series.top)}</span><span>{format(series.top / 2)}</span><span>0</span></div>
        <div className="tabular mt-1 flex justify-between text-[0.6875rem] text-muted-foreground" aria-hidden="true" suppressHydrationWarning><span>{time(series.points[0]!.at)}</span><span>{time(last.at)}</span></div>
      </div>
    </figure>
  );
}
