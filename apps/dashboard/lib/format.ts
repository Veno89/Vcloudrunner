export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) {
    return '–';
  }
  if (bytes >= 1024 ** 3) {
    const value = bytes / 1024 ** 3;
    return `${value >= 10 ? Math.round(value) : value.toFixed(1)} GB`;
  }
  return bytes >= 1024 ** 2 ? `${Math.round(bytes / 1024 ** 2)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return '–';
  }
  return value > 0 && value < 1 ? '<1%' : `${Math.round(value)}%`;
}

export function formatAgo(date: string | null | undefined, now = Date.now()): string {
  if (!date) {
    return 'never';
  }
  const seconds = Math.max(0, Math.round((now - Date.parse(date)) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.round(hours / 24);
  return days < 60 ? `${days} ${days === 1 ? 'day' : 'days'} ago` : new Date(date).toISOString().slice(0, 10);
}

export function formatDuration(from: string | null, to: string | null): string | null {
  if (!from || !to) {
    return null;
  }
  const seconds = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  return seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}
