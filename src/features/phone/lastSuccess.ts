/** The helpers of the state of the synchronisation on the phone (T37). */

/** The moment of the last successful exchange for the screen. */
export function formatLastSuccess(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value <= 0) return 'обмена ещё не было';
  const date = new Date(value * 1000);
  if (Number.isNaN(date.getTime())) return 'дата неизвестна';
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
