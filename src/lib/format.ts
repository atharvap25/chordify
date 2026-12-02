const playedFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

export function formatPlayed(timestamp: number | null): string {
  if (timestamp == null) return 'Never played';
  return `Played ${playedFormat.format(timestamp)}`;
}

export function formatKey(song: { key: string; capo: number }): string {
  const key = song.key || '—';
  return song.capo > 0 ? `${key} · capo ${song.capo}` : key;
}

export function compareTitles(left: string, right: string): number {
  return left.localeCompare(right, undefined, { sensitivity: 'base', numeric: true });
}

export function backupStamp(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
