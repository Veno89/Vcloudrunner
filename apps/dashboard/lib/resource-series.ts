export interface ResourceSample {
  at: string;
  cpuPercent: number | null;
  memoryBytes: number;
}

interface Point {
  at: number;
  value: number;
  x: number;
  y: number;
}

/** Longer pauses mean that the application or the computer was off, so the line breaks there. */
const GAP_MS = 12 * 60_000;

/** A round number at or above the highest value: 1, 2 or 5 times a power of ten or of 1024. */
export function niceTop(highest: number): number {
  if (highest <= 0) {
    return 1;
  }
  const unit = highest >= 1024 ** 2 ? 1024 ** Math.floor(Math.log(highest) / Math.log(1024)) : 1;
  const value = highest / unit;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 5, 10].find((factor) => factor * power >= value)!;
  return step * power * unit;
}

export function buildSeries(samples: Array<{ at: number; value: number | null }>, size: { width: number; height: number; minimumTop?: number }) {
  const known = samples.filter((sample): sample is { at: number; value: number } => sample.value !== null);
  const highest = Math.max(0, ...known.map((sample) => sample.value));
  const top = niceTop(Math.max(highest, size.minimumTop ?? 0));
  const from = known[0]?.at ?? 0;
  const span = Math.max(1, (known.at(-1)?.at ?? 1) - from);
  const points: Point[] = known.map((sample) => ({
    ...sample,
    x: ((sample.at - from) / span) * size.width,
    y: 1 + (1 - sample.value / top) * (size.height - 2)
  }));

  const groups: Point[][] = [];
  for (const point of points) {
    const group = groups.at(-1);
    if (group && point.at - group.at(-1)!.at <= GAP_MS) group.push(point);
    else groups.push([point]);
  }

  return {
    points,
    highest,
    top,
    segments: groups.map((group) => {
      const line = group.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join('') + (group.length === 1 ? 'h0.1' : '');
      return { line, area: `${line}V${size.height}H${group[0]!.x.toFixed(1)}Z` };
    })
  };
}
