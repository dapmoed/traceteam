/** Agreed deadline renegotiation dialog (T21, design/task-card.md, T14). */
import { useEffect, useState, type FormEvent } from 'react';
import type { DateOnly } from '../../domain/model';
import { isDateOnly } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { Result } from '../../application/contracts';

export interface DeadlineDialogProps {
  taskId: string;
  currentDeadline: DateOnly;
  onConfirm: (day: DateOnly, comment: string | null) => Promise<Result<{ rev: number }>>;
  onClose: () => void;
}

/**
 * «Карандаш» у Agreed deadline: current date, new date and an optional comment.
 * «Подтвердить» applies immediately without an extra card save; «Отмена» closes
 * the dialog without changing the deadline or history.
 */
export function DeadlineDialog({ taskId, currentDeadline, onConfirm, onClose }: DeadlineDialogProps) {
  const [newDay, setNewDay] = useState<string>(currentDeadline);
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const day = newDay.trim();
    if (!day) {
      setError('Укажите новую дату срока');
      return;
    }
    if (!isDateOnly(day)) {
      setError('Некорректная дата согласованного срока');
      return;
    }
    const cleanComment = comment.trim().length > 0 ? comment.trim() : null;
    setBusy(true);
    try {
      const res = await onConfirm(day, cleanComment);
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setError(null);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="deadline-backdrop" data-testid="deadline-backdrop">
      <form
        className="deadline-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Пересогласование срока"
        data-testid="deadline-dialog"
        data-task-id={taskId}
        onSubmit={(e) => void submit(e)}
      >
        <h3>Пересогласование срока</h3>
        <div className="deadline-row">
          <span className="deadline-label">Текущая дата</span>
          <span className="deadline-current" data-testid="deadline-current">
            {formatRu(currentDeadline)}
          </span>
        </div>
        <label className="deadline-field">
          Новая дата
          <input
            type="date"
            data-testid="deadline-new"
            value={newDay}
            onChange={(e) => setNewDay(e.target.value)}
            autoFocus
          />
        </label>
        <label className="deadline-field">
          Комментарий (необязательно)
          <textarea
            data-testid="deadline-comment"
            value={comment}
            rows={2}
            onChange={(e) => setComment(e.target.value)}
          />
        </label>
        {error ? (
          <p className="form-error" role="alert" data-testid="deadline-error">
            {error}
          </p>
        ) : null}
        <div className="deadline-actions">
          <button type="submit" className="btn btn-primary" data-testid="deadline-confirm" disabled={busy}>
            Подтвердить
          </button>
          <button type="button" className="btn" data-testid="deadline-cancel" disabled={busy} onClick={onClose}>
            Отмена
          </button>
        </div>
      </form>
    </div>
  );
}
