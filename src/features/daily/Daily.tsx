/** Daily screen: two stages of one meeting, common notes and the second-stage filter (T27). */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Workspace } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { Command, Result } from '../../application/contracts';
import { newOperationId, type DispatchOptions } from '../../application/store';
import {
  agendaBlocks,
  agendaSeeds,
  analystProgress,
  buildMeeting,
  discussedIds,
  employeeGroups,
  employeeProgress,
  findUnfinishedMeeting,
  lastMeetingEnd,
  markDiscussed,
  meetingNoteOf,
  refreshMeetingAgenda,
  type Meeting,
  type MeetingStage,
} from '../../application/meeting';
import { buildAgenda } from '../../domain/agenda';
import { TaskModal, type CardDispatch } from '../task/TaskModal';
import { QuickCreateDialog } from '../task/QuickCreateDialog';
import { AnalystStage } from './AnalystStage';
import { EmployeeStage } from './EmployeeStage';
import { MeetingHistory } from './MeetingHistory';
import { MeetingNotes } from './MeetingNotes';
import type { MeetingSnapshot } from '../../application/meetingSnapshot';

export interface DailyProps {
  ws: Workspace;
  dispatch?: (command: Command, options?: DispatchOptions) => Promise<Result<{ rev: number }>>;
  today?: string;
}

type SaveOutcome = { ok: true } | { ok: false; message: string };
type DraftOutcome = { ok: true; id: string } | { ok: false; message: string };

export function Daily({ ws, dispatch, today }: DailyProps) {
  const date = today ?? ws.asOfDay;
  const [initial] = useState(() => {
    const draft = findUnfinishedMeeting(ws);
    const note = draft ? meetingNoteOf(ws, draft.id) : null;
    const initialNotes = draft ? (draft.notes ?? note?.body ?? '') : '';
    const stage: MeetingStage = draft && Number(draft.stage) === 2 ? 'employee' : 'analyst';
    const discussed = draft ? discussedIds(ws, draft.id) : [];
    const cursorId =
      draft?.cursorId && ws.tasks.some((t) => t.id === draft.cursorId) ? draft.cursorId : null;
    const previousEnd = draft?.previousEnd ?? lastMeetingEnd(ws);
    const meeting: Meeting = {
      ...buildMeeting(ws, date, previousEnd, draft?.id ?? 'draft-pending'),
      discussed,
      notes: initialNotes,
      stage,
    };
    return {
      draftId: draft?.id ?? null,
      startedAt: draft?.startedAt ?? new Date().toISOString(),
      stage,
      notes: initialNotes,
      noteId: note?.id ?? null,
      cursorId,
      meeting,
    };
  });

  const [meeting, setMeeting] = useState<Meeting>(initial.meeting);
  const [stage, setStage] = useState<MeetingStage>(initial.stage);
  const [hideDiscussed, setHideDiscussed] = useState(false);
  const [openTaskId, setOpenTaskId] = useState<string | null>(initial.cursorId);
  const [createOpen, setCreateOpen] = useState(false);
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const [notes, setNotes] = useState(initial.notes);
  const [finishedId, setFinishedId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [startedAt] = useState(initial.startedAt);
  const [error, setError] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [finished, setFinished] = useState(false);

  const wsRef = useRef(ws);
  const meetingRef = useRef(meeting);
  const stageRef = useRef(stage);
  const notesRef = useRef(notes);
  const startedAtRef = useRef(startedAt);
  const meetingIdRef = useRef<string | null>(initial.draftId);
  const pendingMeetingIdRef = useRef<string | null>(null);
  const draftPromiseRef = useRef<Promise<DraftOutcome> | null>(null);
  const noteIdRef = useRef<string | null>(initial.noteId);
  const savedNotesRef = useRef(initial.notes);
  const notesChainRef = useRef<Promise<SaveOutcome>>(Promise.resolve({ ok: true }));
  const queuedNotesBodyRef = useRef<string | null>(null);
  const queuedNotesPromiseRef = useRef<Promise<SaveOutcome> | null>(null);
  const finishingRef = useRef(false);
  const finishedRef = useRef(false);

  useEffect(() => {
    wsRef.current = ws;
  }, [ws]);
  useEffect(() => {
    notesRef.current = notes;
  }, [notes]);

  // The finished meeting is shown from its immutable stored snapshot, so the
  // report after finishing and the one opened later from history are identical (review #20).
  const snapshot = useMemo<MeetingSnapshot | null>(() => {
    if (!finishedId) return null;
    const stored = ws.meetings.find((m) => m.id === finishedId && m.finalSnapshotJson);
    if (!stored?.finalSnapshotJson) return null;
    try {
      return JSON.parse(stored.finalSnapshotJson) as MeetingSnapshot;
    } catch {
      return null;
    }
  }, [finishedId, ws]);

  const applyMeeting = useCallback((next: Meeting) => {
    meetingRef.current = next;
    setMeeting(next);
  }, []);

  /** Create the draft before the first dependent write (review #14, #15). */
  const ensureDraft = useCallback(async (): Promise<DraftOutcome> => {
    if (meetingIdRef.current) return { ok: true, id: meetingIdRef.current };
    const existing = findUnfinishedMeeting(wsRef.current);
    if (existing) {
      meetingIdRef.current = existing.id;
      return { ok: true, id: existing.id };
    }
    if (draftPromiseRef.current) return draftPromiseRef.current;
    if (!dispatch) {
      const id = pendingMeetingIdRef.current ?? `meeting-local-${newOperationId()}`;
      pendingMeetingIdRef.current = id;
      meetingIdRef.current = id;
      return { ok: true, id };
    }
    const id = pendingMeetingIdRef.current ?? `meeting-${newOperationId()}`;
    pendingMeetingIdRef.current = id;
    const run = async (): Promise<DraftOutcome> => {
      try {
        const previousEnd = lastMeetingEnd(wsRef.current);
        const agenda = buildAgenda(wsRef.current, date, previousEnd);
        const res = await dispatch(
          {
            type: 'startMeeting',
            meetingId: id,
            startedAt: startedAtRef.current,
            previousEnd,
            agenda: agendaSeeds(agenda),
          },
          { meetingId: id },
        );
        if (!res.ok) {
          const existingAfter = findUnfinishedMeeting(wsRef.current);
          if (existingAfter) {
            meetingIdRef.current = existingAfter.id;
            return { ok: true, id: existingAfter.id };
          }
          const message = res.error.message;
          setError(message);
          return { ok: false, message };
        }
        meetingIdRef.current = id;
        applyMeeting({ ...meetingRef.current, previousEnd });
        return { ok: true, id };
      } catch {
        const message = 'Не удалось создать черновик встречи';
        setError(message);
        return { ok: false, message };
      }
    };
    const promise = run();
    draftPromiseRef.current = promise;
    try {
      return await promise;
    } finally {
      draftPromiseRef.current = null;
    }
  }, [applyMeeting, date, dispatch]);

  /** Every change made from the daily (including the card) belongs to the draft meeting (review #18). */
  const dispatchWithMeeting = useCallback<CardDispatch>(
    async (command, options) => {
      if (!dispatch) {
        return {
          ok: false,
          error: { code: 'NO_DISPATCH', message: 'Сохранение недоступно', retryable: false },
        };
      }
      const draft = await ensureDraft();
      if (!draft.ok) {
        return {
          ok: false,
          error: { code: 'MEETING_DRAFT_FAILED', message: draft.message, retryable: true },
        };
      }
      return dispatch(command, { ...(options ?? {}), meetingId: options?.meetingId ?? draft.id });
    },
    [dispatch, ensureDraft],
  );

  useEffect(() => {
    if (!dispatch || meetingIdRef.current) return;
    void ensureDraft();
  }, [dispatch, ensureDraft]);

  const persistMeetingField = useCallback(
    async (field: string, value: unknown): Promise<boolean> => {
      if (!dispatch) return true;
      const draft = await ensureDraft();
      if (!draft.ok) return false;
      try {
        const res = await dispatch(
          {
            type: 'setField',
            entity: 'meeting',
            id: draft.id,
            field,
            value,
          },
          { meetingId: draft.id },
        );
        if (!res.ok) {
          setError(res.error.message);
          return false;
        }
        setError(null);
        return true;
      } catch {
        setError('Не удалось сохранить состояние встречи');
        return false;
      }
    },
    [dispatch, ensureDraft],
  );

  /** Save the one common note with its stable id; the last version wins (review #15). */
  const saveNotesNow = useCallback(async (): Promise<SaveOutcome> => {
    const body = notesRef.current;
    if (body === savedNotesRef.current) return { ok: true };
    if (queuedNotesBodyRef.current === body && queuedNotesPromiseRef.current) {
      return queuedNotesPromiseRef.current;
    }
    if (!dispatch) {
      savedNotesRef.current = body;
      return { ok: true };
    }
    const run = async (): Promise<SaveOutcome> => {
      const draft = await ensureDraft();
      if (!draft.ok) return { ok: false, message: draft.message };
      const noteId = noteIdRef.current ?? `note-${newOperationId()}`;
      noteIdRef.current = noteId;
      try {
        const res = await dispatch(
          {
            type: 'saveNote',
            noteId,
            scope: 'meeting',
            subjectId: draft.id,
            meetingId: draft.id,
            body,
          },
          { meetingId: draft.id },
        );
        if (!res.ok) {
          setError(res.error.message);
          return { ok: false, message: res.error.message };
        }
        savedNotesRef.current = body;
        setError(null);
        return { ok: true };
      } catch {
        const message = 'Не удалось сохранить заметки встречи';
        setError(message);
        return { ok: false, message };
      }
    };
    const promise = notesChainRef.current.then(run, run);
    notesChainRef.current = promise;
    queuedNotesBodyRef.current = body;
    queuedNotesPromiseRef.current = promise;
    void promise.then((outcome) => {
      if (!outcome.ok && queuedNotesPromiseRef.current === promise) {
        queuedNotesBodyRef.current = null;
        queuedNotesPromiseRef.current = null;
      }
    });
    return promise;
  }, [dispatch, ensureDraft]);

  // The first stage is rebuilt from the fresh workspace, keeping the stored order and marks (review #19).
  const effectiveMeeting = useMemo(() => refreshMeetingAgenda(ws, meeting), [meeting, ws]);
  const blocks = useMemo(() => agendaBlocks(effectiveMeeting), [effectiveMeeting]);
  const groups = useMemo(
    () => employeeGroups(ws, effectiveMeeting, { hideDiscussed }),
    [effectiveMeeting, hideDiscussed, ws],
  );
  const hiddenTotal = groups.reduce((sum, g) => sum + g.hiddenCount, 0);
  const analystStat = analystProgress(effectiveMeeting);
  const employeeStat = employeeProgress(groups);

  const toggleDiscussed = useCallback(
    (taskId: string) => {
      const prev = meetingRef.current;
      const wasDiscussed = prev.discussed.includes(taskId);
      const next = wasDiscussed
        ? { ...prev, discussed: prev.discussed.filter((id) => id !== taskId) }
        : markDiscussed(prev, taskId);
      applyMeeting(next);
      if (!dispatch) return;
      void (async () => {
        const draft = await ensureDraft();
        if (!draft.ok) return;
        try {
          const res = await dispatch(
            {
              type: 'setMeetingDiscussed',
              meetingId: draft.id,
              taskId,
              discussed: !wasDiscussed,
            },
            { meetingId: draft.id },
          );
          if (!res.ok) {
            const current = meetingRef.current;
            const nowDiscussed = current.discussed.includes(taskId);
            if (nowDiscussed !== wasDiscussed) {
              applyMeeting({
                ...current,
                discussed: wasDiscussed
                  ? [...current.discussed, taskId]
                  : current.discussed.filter((id) => id !== taskId),
              });
            }
            setError(res.error.message);
            return;
          }
          setError(null);
        } catch {
          setError('Не удалось сохранить отметку обсуждения');
        }
      })();
    },
    [applyMeeting, dispatch, ensureDraft],
  );

  const changeStage = useCallback(
    (next: MeetingStage) => {
      const prev = stageRef.current;
      if (prev === next) return;
      stageRef.current = next;
      setStage(next);
      applyMeeting({ ...meetingRef.current, stage: next });
      if (!dispatch) return;
      void (async () => {
        const ok = await persistMeetingField('stage', next === 'employee' ? 2 : 1);
        if (!ok && stageRef.current === next) {
          stageRef.current = prev;
          setStage(prev);
          applyMeeting({ ...meetingRef.current, stage: prev });
        }
      })();
    },
    [applyMeeting, dispatch, persistMeetingField],
  );

  const openTask = useCallback(
    (taskId: string) => {
      setOpenTaskId(taskId);
      if (!dispatch) return;
      void persistMeetingField('cursorId', taskId);
    },
    [dispatch, persistMeetingField],
  );

  const closeTask = useCallback(() => {
    setOpenTaskId(null);
    if (!dispatch) return;
    void persistMeetingField('cursorId', null);
  }, [dispatch, persistMeetingField]);

  const finishMeeting = useCallback(async () => {
    if (finishingRef.current || finishedRef.current) return;
    if (!dispatch) return;
    finishingRef.current = true;
    setFinishing(true);
    setError(null);
    try {
      const saved = await saveNotesNow();
      if (!saved.ok) return;
      const draft = await ensureDraft();
      if (!draft.ok) return;
      const current = meetingRef.current;
      const res = await dispatch(
        {
          type: 'finalizeMeeting',
          meetingId: draft.id,
          discussed: current.discussed,
          notes: notesRef.current,
          startedAt: startedAtRef.current,
        },
        { meetingId: draft.id },
      );
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      finishedRef.current = true;
      setFinished(true);
      setFinishedId(draft.id);
    } catch {
      setError('Не удалось завершить встречу');
    } finally {
      finishingRef.current = false;
      setFinishing(false);
    }
  }, [dispatch, ensureDraft, saveNotesNow]);

  return (
    <div className="daily-screen" data-testid="daily-screen">
      <div className="daily-header">
        <h2 className="toolbar-title">Дейли</h2>
        <span className="muted" data-testid="daily-date">
          {formatRu(date)}
        </span>
        <div className="daily-stage-switch">
          <button
            type="button"
            className="btn"
            aria-pressed={stage === 'analyst'}
            data-testid="daily-stage-analyst"
            onClick={() => changeStage('analyst')}
          >
            Этап 1 · ведущие
          </button>
          <button
            type="button"
            className="btn"
            aria-pressed={stage === 'employee'}
            data-testid="daily-stage-employee"
            onClick={() => changeStage('employee')}
          >
            Этап 2 · команда
          </button>
        </div>
        <span className="daily-progress" data-testid="daily-progress">
          {stage === 'analyst'
            ? `Этап 1: ${analystStat.done} из ${analystStat.total}`
            : `Этап 2: ${employeeStat.done} из ${employeeStat.total}`}
        </span>
        {stage === 'employee' ? (
          <label className="daily-filter">
            <input
              type="checkbox"
              data-testid="daily-hide-discussed"
              checked={hideDiscussed}
              onChange={(e) => setHideDiscussed(e.target.checked)}
            />
            Скрыть подзадачи обсуждённых задач
          </label>
        ) : null}
        <button type="button" className="btn" data-testid="daily-create" ref={createButtonRef} onClick={() => setCreateOpen(true)}>
          Создать задачу
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-testid="daily-finish"
          disabled={finishing || finished}
          onClick={() => {
            void finishMeeting();
          }}
        >
          {finished ? 'Встреча завершена' : finishing ? 'Завершение…' : 'Завершить встречу'}
        </button>
        {finished ? (
          <span className="muted" data-testid="daily-finish-status">
            Встреча завершена
          </span>
        ) : null}
        <button
          type="button"
          className="btn"
          data-testid="daily-history"
          onClick={() => setHistoryOpen((v) => !v)}
        >
          История
        </button>
      </div>

      {error ? (
        <p className="daily-error" role="alert" data-testid="daily-error">
          {error}
        </p>
      ) : null}

      {stage === 'analyst' ? (
        <AnalystStage
          blocks={blocks}
          today={date}
          discussed={meeting.discussed}
          onToggleDiscussed={toggleDiscussed}
          onOpenTask={openTask}
        />
      ) : (
        <EmployeeStage
          meeting={effectiveMeeting}
          groups={groups}
          hiddenTotal={hiddenTotal}
          onOpenTask={openTask}
        />
      )}

      {snapshot ? <MeetingNotes snapshot={snapshot} /> : null}
      {historyOpen ? <MeetingHistory ws={ws} /> : null}

      <section className="daily-notes">
        <h3>Общие заметки встречи</h3>
        <textarea
          className="register-search"
          rows={3}
          data-testid="daily-notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={() => {
            void saveNotesNow();
          }}
        />
      </section>

      {openTaskId ? (
        <TaskModal
          key={openTaskId}
          ws={ws}
          taskId={openTaskId}
          dispatch={dispatchWithMeeting}
          onClose={closeTask}
        />
      ) : null}
      {createOpen ? (
        <QuickCreateDialog ws={ws} dispatch={dispatchWithMeeting} testId="daily-create-dialog"
          onClose={() => { setCreateOpen(false); createButtonRef.current?.focus(); }} />
      ) : null}
    </div>
  );
}
