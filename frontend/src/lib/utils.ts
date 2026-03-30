/**
 * utils.ts — Shared formatting and time-range utilities.
 */

/** Format a number with locale-aware thousands separators (e.g. 12,345). */
export function formatNumber(n: number): string {
  return n.toLocaleString();
}

/** Format an epoch timestamp (seconds) to a human-readable local time string. */
export function formatTimestamp(epoch: number): string {
  return new Date(epoch * 1000).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Return a relative time string like "5 seconds ago" or "3 minutes ago".
 * @param epoch  Unix timestamp in seconds
 */
export function timeAgo(epoch: number): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - epoch));

  if (diff < 60) return `${diff} second${diff !== 1 ? 's' : ''} ago`;
  const mins = Math.floor(diff / 60);
  if (mins < 60) return `${mins} minute${mins !== 1 ? 's' : ''} ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs !== 1 ? 's' : ''} ago`;
  const days = Math.floor(hrs / 24);
  return `${days} day${days !== 1 ? 's' : ''} ago`;
}

/** The available time-range presets for chart queries. */
export type TimePreset = '1h' | '6h' | '24h' | '7d' | '30d' | 'all';

/**
 * Given a time preset, return the epoch start time (seconds).
 * 'all' returns 0 (the beginning of epoch time — backend will return everything).
 */
export function getTimeRangeStart(preset: TimePreset): number {
  const now = Math.floor(Date.now() / 1000);
  switch (preset) {
    case '1h':  return now - 3600;
    case '6h':  return now - 6 * 3600;
    case '24h': return now - 24 * 3600;
    case '7d':  return now - 7 * 24 * 3600;
    case '30d': return now - 30 * 24 * 3600;
    case 'all': return 0;
  }
}

/**
 * Format bytes to a human-readable string (KB, MB, GB).
 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Format seconds into a human-readable uptime string (e.g. "2h 15m").
 */
export function formatUptime(seconds: number): string {
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remainMins = mins % 60;
  if (hrs < 24) return `${hrs}h ${remainMins}m`;
  const days = Math.floor(hrs / 24);
  const remainHrs = hrs % 24;
  return `${days}d ${remainHrs}h`;
}
