/** Shared notes/comments thread component (T21 card, reused by team in T26). */
import { useState } from 'react';
import type { Workspace } from '../../domain/model';
import { selectNotes, type NoteScope } from '../../application/notes';
import { formatDisplayTimestamp as formatNoteTime } from '../../platform/displayDate';
import type { DispatchCommand } from '../team/EmployeeForm';

export interface NotesProps {
  ws: Workspace;
  dispatch: DispatchCommand;
  scope: NoteScope;
  subjectId: string;
  title: string;
  subtitle?: string | null;
  placeholder?: string;
  addLabel?: string;
  readOnly?: boolean;
  meetingId?: string | null;
}

/** One notes thread bound to a scope + subject (task discussion or employee private notes). */
export function Notes(props: NotesProps) {
  return <NotesThread key={`${props.scope}:${props.subjectId}`} {...props} />;
}

function NotesThread({
  ws,
  dispatch,
  scope,
  subjectId,
  title,
  subtitle,
  placeholder,
  addLabel,
  readOnly,
  meetingId,
}: NotesProps) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const notes = selectNotes(ws, scope, subjectId);
  const prefix = `${scope}-${subjectId}`;

  const submit = async () => {
    const body = draft.trim();
    if (!body) {
      setError('Текст не может быть пустым');
      return;
    }
    setBusy(true);
    try {
      const res = await dispatch({
        type: 'saveNote',
        scope,
        subjectId,
        meetingId: meetingId ?? null,
        body,
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setError(null);
      setDraft('');
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (noteId: string) => {
    const body = editText.trim();
    if (!body) {
      setEditError('Текст не может быть пустым');
      return;
    }
    setBusy(true);
    try {
      const res = await dispatch({ type: 'saveNote', noteId, scope, subjectId, meetingId: meetingId ?? null, body });
      if (!res.ok) {
        setEditError(res.error.message);
        return;
      }
      setEditError(null);
      setEditingId(null);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (noteId: string) => {
    setBusy(true);
    try {
      const res = await dispatch({ type: 'deleteNote', noteId });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setError(null);
      if (editingId === noteId) setEditingId(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card-notes" data-testid={`notes-${prefix}`} data-scope={scope} data-subject-id={subjectId}>
      <header className="card-notes-head">
        <h4>{title}</h4>
        {subtitle ? <span className="card-notes-subtitle">{subtitle}</span> : null}
      </header>
      <ul className="card-notes-list" data-testid={`notes-list-${prefix}`}>
        {notes.map((note) => (
          <li key={note.id} className="card-note" data-testid={`note-${note.id}`}>
            {editingId === note.id ? (
              <div className="card-note-edit">
                <textarea
                  data-testid={`note-edit-input-${note.id}`}
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  aria-label="Текст заметки"
                />
                {editError ? (
                  <p className="form-error" role="alert" data-testid={`note-edit-error-${note.id}`}>
                    {editError}
                  </p>
                ) : null}
                <div className="card-note-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid={`note-edit-save-${note.id}`}
                    disabled={busy}
                    onClick={() => void saveEdit(note.id)}
                  >
                    Сохранить
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    data-testid={`note-edit-cancel-${note.id}`}
                    disabled={busy}
                    onClick={() => {
                      setEditingId(null);
                      setEditError(null);
                    }}
                  >
                    Отмена
                  </button>
                </div>
              </div>
            ) : (
              <>
                <p className="card-note-body" data-testid={`note-body-${note.id}`}>
                  {note.body}
                </p>
                <div className="card-note-meta">
                  <span data-testid={`note-time-${note.id}`}>
                    {formatNoteTime(note.createdAt)}
                    {note.updatedAt !== note.createdAt ? ` · изменено ${formatNoteTime(note.updatedAt)}` : ''}
                  </span>
                  {!readOnly ? (
                    <span className="card-note-actions">
                      <button
                        type="button"
                        className="link-like"
                        data-testid={`note-edit-${note.id}`}
                        onClick={() => {
                          setEditingId(note.id);
                          setEditText(note.body);
                          setEditError(null);
                        }}
                      >
                        Изменить
                      </button>
                      <button
                        type="button"
                        className="link-like"
                        data-testid={`note-delete-${note.id}`}
                        disabled={busy}
                        onClick={() => void remove(note.id)}
                      >
                        Удалить
                      </button>
                    </span>
                  ) : null}
                </div>
              </>
            )}
          </li>
        ))}
        {notes.length === 0 ? (
          <li className="muted card-notes-empty" data-testid={`notes-empty-${prefix}`}>
            Записей пока нет
          </li>
        ) : null}
      </ul>
      {!readOnly ? (
        <div className="card-notes-add">
          <textarea
            className="card-notes-input"
            data-testid={`notes-input-${prefix}`}
            value={draft}
            placeholder={placeholder ?? (scope === 'employee_private' ? 'Личная заметка о сотруднике' : 'Добавить комментарий')}
            aria-label={placeholder ?? (scope === 'employee_private' ? 'Личная заметка о сотруднике' : 'Добавить комментарий')}
            onChange={(e) => setDraft(e.target.value)}
          />
          {error ? (
            <p className="form-error" role="alert" data-testid={`notes-error-${prefix}`}>
              {error}
            </p>
          ) : null}
          <div className="card-notes-actions">
            <button
              type="button"
              className="btn btn-primary"
              data-testid={`notes-submit-${prefix}`}
              disabled={busy}
              onClick={() => void submit()}
            >
              {addLabel ?? (scope === 'employee_private' ? 'Добавить заметку' : 'Добавить комментарий')}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
