/** Private notes of the team lead about an employee (T26, T21). */
import { useCallback, useState } from 'react';
import { formatLocalDate } from '../../platform/displayDate';
import type { Note } from '../../domain/model';
import type { Command, Result } from '../../application/contracts';

export interface EmployeeNotesProps {
  employeeId: string;
  notes: Note[];
  dispatch?: (command: Command) => Promise<Result<{ rev: number }>>;
}

function formatNoteTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${formatLocalDate(date)}, ${date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
}

export function EmployeeNotes({ employeeId, notes, dispatch }: EmployeeNotesProps) {
  const [body, setBody] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [error, setError] = useState<string | null>(null);

  const save = useCallback(() => {
    if (!dispatch) return;
    const text = body.trim();
    if (!text) {
      setError('Заметка не может быть пустой');
      return;
    }
    const stamp = date ? `${date}T${time || '09:00'}:00.000Z` : null;
    void dispatch({
      type: 'saveNote',
      scope: 'employee_private',
      subjectId: employeeId,
      meetingId: null,
      body: text,
      at: stamp,
    }).then((res) => {
      setError(res.ok ? null : res.error.message);
      if (res.ok) {
        setBody('');
        setDate('');
        setTime('');
      }
    });
  }, [body, date, dispatch, employeeId, time]);

  const remove = useCallback(
    (noteId: string) => {
      if (!dispatch) return;
      void dispatch({ type: 'deleteNote', noteId }).then((res) => {
        setError(res.ok ? null : res.error.message);
      });
    },
    [dispatch],
  );

  return (
    <section className="employee-notes" data-testid="employee-notes">
      {notes.length === 0 ? (
        <p className="muted">Личных заметок об этом сотруднике пока нет.</p>
      ) : (
        <ul className="employee-notes-list">
          {notes.map((note) => (
            <li key={note.id} data-testid={`employee-note-${note.id}`}>
              <span className="employee-note-body">{note.body}</span>
              <span className="employee-note-time">{formatNoteTime(note.updatedAt)}</span>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label="Удалить заметку"
                data-testid={`employee-note-delete-${note.id}`}
                onClick={() => remove(note.id)}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="employee-note-form">
        <textarea
          className="register-search"
          rows={2}
          placeholder="Личная заметка"
          data-testid="employee-note-input"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <label className="calendar-field">
          Дата
          <input
            type="date"
            data-testid="employee-note-date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <label className="calendar-field">
          Время
          <input
            type="time"
            data-testid="employee-note-time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
          />
        </label>
        <button type="button" className="btn btn-primary" data-testid="employee-note-save" onClick={save}>
          Сохранить заметку
        </button>
      </div>
      {error ? (
        <p className="form-error" data-testid="employee-note-error">
          {error}
        </p>
      ) : null}
      <p className="muted">Заметки видны только владельцу рабочего набора.</p>
    </section>
  );
}
