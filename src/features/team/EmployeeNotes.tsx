/** Private notes of the team lead about an employee (T26, T21). */
import { useCallback, useMemo, useState } from 'react';
import { formatLocalDate } from '../../platform/displayDate';
import type { Note } from '../../domain/model';
import type { Command, Result } from '../../application/contracts';

export interface EmployeeNotesProps {
  employeeId: string;
  notes: Note[];
  dispatch?: (command: Command) => Promise<Result<{ rev: number }>>;
}

interface NoteDraft {
  body: string;
  date: string;
  time: string;
}

interface EditDraft extends NoteDraft {
  noteId: string;
}

const EMPTY_DRAFT: NoteDraft = { body: '', date: '', time: '' };

function formatNoteTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${formatLocalDate(date)}, ${date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
}

/** Local date and time of a stored UTC instant for the editing form. */
function localFieldsOf(value: string): { date: string; time: string } {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { date: '', time: '' };
  const pad = (part: number) => String(part).padStart(2, '0');
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  };
}

/**
 * Convert the local date and time entered by the user to the UTC instant of
 * the event (review #22): 09:00 in Yekaterinburg is stored as 04:00 UTC.
 */
export function localNoteStamp(date: string, time: string): string | null {
  if (!date) return null;
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = (time || '09:00').split(':').map(Number);
  if (![year, month, day].every(Number.isFinite)) return null;
  const local = new Date(
    year,
    month - 1,
    day,
    Number.isFinite(hour) ? hour : 0,
    Number.isFinite(minute) ? minute : 0,
    0,
    0,
  );
  if (Number.isNaN(local.getTime())) return null;
  return local.toISOString();
}

export function EmployeeNotes({ employeeId, notes, dispatch }: EmployeeNotesProps) {
  // Drafts and edits are stored per employee so switching the profile never
  // moves a text to another employee (review #21).
  const [drafts, setDrafts] = useState<Record<string, NoteDraft>>({});
  const [edits, setEdits] = useState<Record<string, EditDraft>>({});
  const [searches, setSearches] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string | null>>({});

  const draft = drafts[employeeId] ?? EMPTY_DRAFT;
  const edit = edits[employeeId] ?? null;
  const search = searches[employeeId] ?? '';
  const error = errors[employeeId] ?? null;

  const viewerNotes = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return notes;
    return notes.filter((note) => note.body.toLowerCase().includes(query));
  }, [notes, search]);

  const updateDraft = useCallback(
    (patch: Partial<NoteDraft>) => {
      setDrafts((prev) => ({
        ...prev,
        [employeeId]: { ...(prev[employeeId] ?? EMPTY_DRAFT), ...patch },
      }));
    },
    [employeeId],
  );

  const setErrorFor = useCallback(
    (message: string | null) => {
      setErrors((prev) => ({ ...prev, [employeeId]: message }));
    },
    [employeeId],
  );

  const save = useCallback(() => {
    if (!dispatch) return;
    const text = draft.body.trim();
    if (!text) {
      setErrorFor('Заметка не может быть пустой');
      return;
    }
    const stamp = localNoteStamp(draft.date, draft.time);
    if (draft.date && !stamp) {
      setErrorFor('Некорректная дата или время заметки');
      return;
    }
    void dispatch({
      type: 'saveNote',
      scope: 'employee_private',
      subjectId: employeeId,
      meetingId: null,
      body: text,
      at: stamp,
    }).then((res) => {
      if (!res.ok) {
        setErrorFor(res.error.message);
        return;
      }
      setErrorFor(null);
      setDrafts((prev) => ({ ...prev, [employeeId]: EMPTY_DRAFT }));
    });
  }, [dispatch, draft, employeeId, setErrorFor]);

  const startEdit = useCallback(
    (note: Note) => {
      const fields = localFieldsOf(note.updatedAt);
      setEdits((prev) => ({
        ...prev,
        [employeeId]: { noteId: note.id, body: note.body, date: fields.date, time: fields.time },
      }));
      setErrorFor(null);
    },
    [employeeId, setErrorFor],
  );

  const updateEdit = useCallback(
    (patch: Partial<EditDraft>) => {
      setEdits((prev) => {
        const current = prev[employeeId];
        if (!current) return prev;
        return { ...prev, [employeeId]: { ...current, ...patch } };
      });
    },
    [employeeId],
  );

  const cancelEdit = useCallback(() => {
    setEdits((prev) => {
      const next = { ...prev };
      delete next[employeeId];
      return next;
    });
  }, [employeeId]);

  const saveEdit = useCallback(() => {
    if (!dispatch || !edit) return;
    const text = edit.body.trim();
    if (!text) {
      setErrorFor('Заметка не может быть пустой');
      return;
    }
    const stamp = localNoteStamp(edit.date, edit.time);
    if (edit.date && !stamp) {
      setErrorFor('Некорректная дата или время заметки');
      return;
    }
    void dispatch({
      type: 'saveNote',
      noteId: edit.noteId,
      scope: 'employee_private',
      subjectId: employeeId,
      meetingId: null,
      body: text,
      at: stamp,
    }).then((res) => {
      if (!res.ok) {
        setErrorFor(res.error.message);
        return;
      }
      setErrorFor(null);
      cancelEdit();
    });
  }, [cancelEdit, dispatch, edit, employeeId, setErrorFor]);

  const remove = useCallback(
    (noteId: string) => {
      if (!dispatch) return;
      void dispatch({ type: 'deleteNote', noteId }).then((res) => {
        if (!res.ok) {
          setErrorFor(res.error.message);
          return;
        }
        setErrorFor(null);
        setEdits((prev) => {
          if (prev[employeeId]?.noteId !== noteId) return prev;
          const next = { ...prev };
          delete next[employeeId];
          return next;
        });
      });
    },
    [dispatch, employeeId, setErrorFor],
  );

  return (
    <section className="employee-notes" data-testid="employee-notes">
      <input
        className="register-search"
        type="search"
        placeholder="Поиск по заметкам"
        aria-label="Поиск по заметкам"
        data-testid="employee-note-search"
        value={search}
        onChange={(e) => setSearches((prev) => ({ ...prev, [employeeId]: e.target.value }))}
      />
      {notes.length === 0 ? (
        <p className="muted">Личных заметок об этом сотруднике пока нет.</p>
      ) : viewerNotes.length === 0 ? (
        <p className="muted" data-testid="employee-notes-empty">
          Ничего не найдено.
        </p>
      ) : (
        <ul className="employee-notes-list">
          {viewerNotes.map((note) => (
            <li key={note.id} data-testid={`employee-note-${note.id}`}>
              {edit?.noteId === note.id ? (
                <div className="employee-note-edit" data-testid={`employee-note-edit-${note.id}`}>
                  <textarea
                    className="register-search"
                    rows={2}
                    aria-label="Текст заметки"
                    data-testid="employee-note-edit-input"
                    value={edit.body}
                    onChange={(e) => updateEdit({ body: e.target.value })}
                  />
                  <label className="calendar-field">
                    Дата
                    <input
                      type="date"
                      data-testid="employee-note-edit-date"
                      value={edit.date}
                      onChange={(e) => updateEdit({ date: e.target.value })}
                    />
                  </label>
                  <label className="calendar-field">
                    Время
                    <input
                      type="time"
                      data-testid="employee-note-edit-time"
                      value={edit.time}
                      onChange={(e) => updateEdit({ time: e.target.value })}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="employee-note-edit-save"
                    onClick={saveEdit}
                  >
                    Сохранить
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    data-testid="employee-note-edit-cancel"
                    onClick={cancelEdit}
                  >
                    Отмена
                  </button>
                </div>
              ) : (
                <>
                  <span className="employee-note-body">{note.body}</span>
                  <span className="employee-note-time">{formatNoteTime(note.updatedAt)}</span>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    aria-label="Изменить заметку"
                    data-testid={`employee-note-edit-${note.id}`}
                    onClick={() => startEdit(note)}
                  >
                    Изменить
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    aria-label="Удалить заметку"
                    data-testid={`employee-note-delete-${note.id}`}
                    onClick={() => remove(note.id)}
                  >
                    ✕
                  </button>
                </>
              )}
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
          value={draft.body}
          onChange={(e) => updateDraft({ body: e.target.value })}
        />
        <label className="calendar-field">
          Дата
          <input
            type="date"
            data-testid="employee-note-date"
            value={draft.date}
            onChange={(e) => updateDraft({ date: e.target.value })}
          />
        </label>
        <label className="calendar-field">
          Время
          <input
            type="time"
            data-testid="employee-note-time"
            value={draft.time}
            onChange={(e) => updateDraft({ time: e.target.value })}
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
