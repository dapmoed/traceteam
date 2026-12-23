/** The state of the synchronisation on the phone (T37). */
import { useCallback, useState } from 'react';
import { formatLastSuccess } from './lastSuccess';

export interface PhoneSyncStatusProps {
  /** The moment of the last successful exchange in seconds since the epoch. */
  lastSuccessAt: number | null;
  /** Whether the local copy is present. */
  hasCopy: boolean;
  onRefresh: () => Promise<void>;
  onPair?: () => void;
  busy?: boolean;
}

export function PhoneSyncStatus({
  lastSuccessAt,
  hasCopy,
  onRefresh,
  onPair,
  busy = false,
}: PhoneSyncStatusProps) {
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      await onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось обновить копию');
    }
  }, [onRefresh]);

  return (
    <section className="phone-sync" data-testid="phone-sync-status">
      <p data-testid="phone-sync-last">
        Последний успешный обмен: {formatLastSuccess(lastSuccessAt)}
      </p>
      <p className="muted" data-testid="phone-sync-copy">
        {hasCopy ? 'Локальная копия сохранена, чтение работает без сети.' : 'Локальной копии пока нет.'}
      </p>
      <button
        type="button"
        className="btn"
        data-testid="phone-sync-refresh"
        disabled={busy}
        onClick={() => void refresh()}
      >
        Обновить копию
      </button>
      {!hasCopy && onPair ? (
        <button type="button" className="btn" data-testid="phone-sync-pair" onClick={onPair}>
          Сопрячь с компьютером
        </button>
      ) : null}
      {error ? (
        <p className="form-error" role="alert" data-testid="phone-sync-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}
