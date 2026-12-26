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
  findLastFinishedMeeting,
  findUnfinishedMeeting,
  lastMeetingEnd,
  markDiscussed,
  meetingDateOf,
  meetingNoteOf,
  refreshMeetingAgenda,
  type Meeting,
  type MeetingStage,
} from '../../application/meeting';
import { buildAgenda } from '../../domain/agenda';
import { TaskModal, type CardDispatch } from '../task/TaskModal';
import { QuickCreateDialog } from '../task/QuickCreateDialog';
import { EmployeeNotes } from '../team/EmployeeNotes';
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

const MEETING_FINISHED = {
  ok: false as const,
  error: {
    code: 'MEETING_FINISHED',
    message: 'Встреча завершена. Начните новую встречу.',
    retryable: false,
  },
};

export function Daily({ ws, dispatch, today }: DailyProps) {
  const [initial] = useState(() => {
    const baseDay = today ?? ws.asOfDay;
    const draft = findUnfinishedMeeting(ws);
    // The daily is opened after a finished meeting: the last result is shown
    // and the next meeting starts only by the explicit action of the user
    // (F08).
    const lastFinished = draft ? null : findLastFinishedMeeting(ws);
    const note = draft ? meetingNoteOf(ws, draft.id) : null;
    const initialNotes = draft ? (draft.notes ?? note?.body ?? '') : '';
    const stage: MeetingStage = Number((draft ?? lastFinished)?.stage) === 2 ? 'employee' : 'analyst';
    const discussed = draft ? discussedIds(ws, draft.id) : [];
    const cursorId =
      draft?.cursorId && ws.tasks.some((t) => t.id === draft.cursorId) ? draft.cursorId : null;
    const previousEnd = draft?.previousEnd ?? lastMeetingEnd(ws);
    const meetingDate = draft ? meetingDateOf(draft, baseDay) : baseDay;
    const meeting: Meeting = {
      ...buildMeeting(ws, meetingDate, previousEnd, draft?.id ?? 'draft-pending'),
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
      finishedId: lastFinished?.id ?? null,
      viewOnly: Boolean(lastFinished),
    };
  });

  const [meeting, setMeeting] = useState<Meeting>(initial.meeting);
  const [stage, setStage] = useState<MeetingStage>(initial.stage);
  const [hideDiscussed, setHideDiscussed] = useState(false);
  const [openTaskId, setOpenTaskId] = useState<string | null>(initial.cursorId);
  const [createOpen, setCreateOpen] = useState(false);
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const [notes, setNotes] = useState(initial.notes);
  const [finishedId, setFinishedId] = useState<string | null>(initial.finishedId);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [finished, setFinished] = useState(initial.viewOnly);
  // The screen is in the mode of the view: no draft is created by the mount
  // of the screen (F08).
  const viewOnlyRef = useRef(initial.viewOnly);
  const [noteEmployeeId, setNoteEmployeeId] = useState<string | null>(null);
  const [noteFocusKey, setNoteFocusKey] = useState(0);

  const wsRef = useRef(ws);
  const meetingRef = useRef(meeting);
  const stageRef = useRef(stage);
  const notesRef = useRef(notes);
  const startedAtRef = useRef(initial.startedAt);
  const meetingIdRef = useRef<string | null>(initial.draftId);
  const pendingMeetingIdRef = useRef<string | null>(null);
  const draftPromiseRef = useRef<Promise<DraftOutcome> | null>(null);
  const noteIdRef = useRef<string | null>(initial.noteId);
  const noteEmployeeRef = useRef<string | null>(null);
  const lastNoteEmployeeRef = useRef<string | null>(null);
  const savedNotesRef = useRef(initial.notes);
  const notesChainRef = useRef<Promise<SaveOutcome>>(Promise.resolve({ ok: true }));
  const queuedNotesBodyRef = useRef<string | null>(null);
  const queuedNotesPromiseRef = useRef<Promise<SaveOutcome> | null>(null);
  const finishingRef = useRef(false);
  const finishedRef = useRef(initial.viewOnly);
  const pendingWritesRef = useRef<Set<Promise<unknown>>>(new Set());

  useEffect(() => {
    wsRef.current = ws;
  }, [ws]);
  useEffect(() => {
    notesRef.current = notes;
  }, [notes]);

  /** Every write started from the daily is awaited before the meeting is finalized (R11). */
  const track = useCallback(<T,>(promise: Promise<T>): Promise<T> => {
    const tracked = promise.finally(() => {
      pendingWritesRef.current.delete(tracked);
    });
    pendingWritesRef.current.add(tracked);
    return tracked;
  }, []);

  const waitPending = useCallback(async (): Promise<void> => {
    while (pendingWritesRef.current.size > 0) {
      await Promise.allSettled([...pendingWritesRef.current]);
    }
  }, []);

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
      applyMeeting({
        ...meetingRef.current,
        id: existing.id,
        date: meetingDateOf(existing, meetingRef.current.date),
        previousEnd: existing.previousEnd ?? meetingRef.current.previousEnd ?? null,
      });
      return { ok: true, id: existing.id };
    }
    if (draftPromiseRef.current) return draftPromiseRef.current;
    if (!dispatch) {
      const id = pendingMeetingIdRef.current ?? `meeting-local-${newOperationId()}`;
      pendingMeetingIdRef.current = id;
      meetingIdRef.current = id;
      applyMeeting({ ...meetingRef.current, id });
      return { ok: true, id };
    }
    const id = pendingMeetingIdRef.current ?? `meeting-${newOperationId()}`;
    pendingMeetingIdRef.current = id;
    const run = async (): Promise<DraftOutcome> => {
      try {
        const previousEnd = lastMeetingEnd(wsRef.current);
        const meetingDate = meetingRef.current.date;
        const agenda = buildAgenda(wsRef.current, meetingDate, previousEnd);
        const res = await dispatch(
          {
            type: 'startMeeting',
            meetingId: id,
            startedAt: startedAtRef.current,
            date: meetingDate,
            previousEnd,
            agenda: agendaSeeds(agenda),
          },
          { meetingId: id },
        );
        if (!res.ok) {
          const existingAfter = findUnfinishedMeeting(wsRef.current);
          if (existingAfter) {
            meetingIdRef.current = existingAfter.id;
            applyMeeting({
              ...meetingRef.current,
              id: existingAfter.id,
              date: meetingDateOf(existingAfter, meetingRef.current.date),
              previousEnd: existingAfter.previousEnd ?? previousEnd,
            });
            return { ok: true, id: existingAfter.id };
          }
          const message = res.error.message;
          setError(message);
          return { ok: false, message };
        }
        meetingIdRef.current = id;
        applyMeeting({ ...meetingRef.current, id, date: meetingDate, previousEnd });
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
  }, [applyMeeting, dispatch]);

  /** Every change made from the daily (including the card) belongs to the draft meeting (review #18). */
  const dispatchWithMeeting = useCallback<CardDispatch>(
    (command, options) => {
      if (finishingRef.current || finishedRef.current) return Promise.resolve(MEETING_FINISHED);
      if (!dispatch) {
        return Promise.resolve({
          ok: false,
          error: { code: 'NO_DISPATCH', message: 'Сохранение недоступно', retryable: false },
        });
      }
      const target = dispatch;
      const run = async (): Promise<Result<{ rev: number }>> => {
        const draft = await ensureDraft();
        if (!draft.ok) {
          return {
            ok: false,
            error: { code: 'MEETING_DRAFT_FAILED', message: draft.message, retryable: true },
          };
        }
        return target(command, { ...(options ?? {}), meetingId: options?.meetingId ?? draft.id });
      };
      return track(run());
    },
    [dispatch, ensureDraft, track],
  );

  useEffect(() => {
    if (!dispatch || meetingIdRef.current || viewOnlyRef.current) return;
    void ensureDraft();
  }, [dispatch, ensureDraft]);

  const persistMeetingField = useCallback(
    (field: string, value: unknown): Promise<boolean> => {
      if (!dispatch) return Promise.resolve(true);
      if (finishingRef.current || finishedRef.current) return Promise.resolve(false);
      const target = dispatch;
      const run = async (): Promise<boolean> => {
        const draft = await ensureDraft();
        if (!draft.ok) return false;
        try {
          const res = await target(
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
      };
      return track(run());
    },
    [dispatch, ensureDraft, track],
  );

  /** Save the one common note with its stable id; the last version wins (review #15). */
  const saveNotesNow = useCallback(async (): Promise<SaveOutcome> => {
    const body = notesRef.current;
    if (finishedRef.current) {
      if (body === savedNotesRef.current) return { ok: true };
      return { ok: false, message: 'Встреча завершена. Начните новую встречу.' };
    }
    if (body === savedNotesRef.current) return { ok: true };
    if (queuedNotesBodyRef.current === body && queuedNotesPromiseRef.current) {
      return queuedNotesPromiseRef.current;
    }
    if (!dispatch) {
      savedNotesRef.current = body;
      return { ok: true };
    }
    const target = dispatch;
    const run = async (): Promise<SaveOutcome> => {
      const draft = await ensureDraft();
      if (!draft.ok) return { ok: false, message: draft.message };
      const noteId = noteIdRef.current ?? `note-${newOperationId()}`;
      noteIdRef.current = noteId;
      try {
        const res = await target(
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
    const tracked = track(promise);
    queuedNotesPromiseRef.current = tracked;
    void tracked.then((outcome) => {
      if (!outcome.ok && queuedNotesPromiseRef.current === tracked) {
        queuedNotesBodyRef.current = null;
        queuedNotesPromiseRef.current = null;
      }
    });
    return tracked;
  }, [dispatch, ensureDraft, track]);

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
  const locked = finishing || finished;

  const toggleDiscussed = useCallback(
    (taskId: string) => {
      if (finishingRef.current || finishedRef.current) return;
      const prev = meetingRef.current;
      const wasDiscussed = prev.discussed.includes(taskId);
      const next = wasDiscussed
        ? { ...prev, discussed: prev.discussed.filter((id) => id !== taskId) }
        : markDiscussed(prev, taskId);
      applyMeeting(next);
      if (!dispatch) return;
      const target = dispatch;
      void track(
        (async () => {
          const draft = await ensureDraft();
          if (!draft.ok) return;
          try {
            const res = await target(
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
        })(),
      );
    },
    [applyMeeting, dispatch, ensureDraft, track],
  );

  const changeStage = useCallback(
    (next: MeetingStage) => {
      if (finishingRef.current || finishedRef.current) return;
      const prev = stageRef.current;
      if (prev === next) return;
      stageRef.current = next;
      setStage(next);
      if (next === 'analyst' && noteEmployeeRef.current) {
        noteEmployeeRef.current = null;
        lastNoteEmployeeRef.current = null;
        setNoteEmployeeId(null);
      }
      applyMeeting({ ...meetingRef.current, stage: next });
      if (!dispatch) return;
      void track(
        (async () => {
          const ok = await persistMeetingField('stage', next === 'employee' ? 2 : 1);
          if (!ok && stageRef.current === next) {
            stageRef.current = prev;
            setStage(prev);
            applyMeeting({ ...meetingRef.current, stage: prev });
          }
        })(),
      );
    },
    [applyMeeting, dispatch, persistMeetingField, track],
  );

  const openTask = useCallback(
    (taskId: string) => {
      if (finishingRef.current || finishedRef.current) return;
      setOpenTaskId(taskId);
      if (!dispatch) return;
      void persistMeetingField('cursorId', taskId);
    },
    [dispatch, persistMeetingField],
  );

  const closeTask = useCallback(() => {
    setOpenTaskId(null);
    if (!dispatch) return;
    if (finishingRef.current || finishedRef.current) return;
    void persistMeetingField('cursorId', null);
  }, [dispatch, persistMeetingField]);

  const togglePrivateNote = useCallback((employeeId: string) => {
    if (finishingRef.current || finishedRef.current) return;
    const current = noteEmployeeRef.current;
    const next = current === employeeId ? null : employeeId;
    noteEmployeeRef.current = next;
    if (next === null) lastNoteEmployeeRef.current = employeeId;
    setNoteEmployeeId(next);
    if (next !== null) setNoteFocusKey((key) => key + 1);
  }, []);

  const closePrivateNote = useCallback(() => {
    const current = noteEmployeeRef.current;
    if (!current) return;
    lastNoteEmployeeRef.current = current;
    noteEmployeeRef.current = null;
    setNoteEmployeeId(null);
  }, []);

  // Closing the personal note returns focus and scroll to the employee row (R12).
  useEffect(() => {
    if (noteEmployeeId !== null) return;
    const employeeId = lastNoteEmployeeRef.current;
    if (!employeeId) return;
    lastNoteEmployeeRef.current = null;
    const trigger = document.querySelector<HTMLElement>(
      `[data-testid="daily-private-note-${employeeId}"]`,
    );
    trigger?.focus();
    trigger?.scrollIntoView?.({ block: 'nearest' });
  }, [noteEmployeeId]);

  const finishMeeting = useCallback(async () => {
    if (finishingRef.current || finishedRef.current) return;
    if (!dispatch) return;
    const target = dispatch;
    finishingRef.current = true;
    setFinishing(true);
    setError(null);
    try {
      // Wait for every edit accepted before finishing, including the notes chain.
      await waitPending();
      await notesChainRef.current;
      const saved = await saveNotesNow();
      if (!saved.ok) return;
      await notesChainRef.current;
      await waitPending();
      const draft = await ensureDraft();
      if (!draft.ok) return;
      const current = meetingRef.current;
      const res = await target(
        {
          type: 'finalizeMeeting',
          meetingId: draft.id,
          discussed: current.discussed,
          notes: notesRef.current,
          startedAt: startedAtRef.current,
          date: current.date,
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
      setCreateOpen(false);
      setOpenTaskId(null);
      noteEmployeeRef.current = null;
      lastNoteEmployeeRef.current = null;
      setNoteEmployeeId(null);
    } catch {
      setError('Не удалось завершить встречу');
    } finally {
      finishingRef.current = false;
      setFinishing(false);
    }
  }, [dispatch, ensureDraft, saveNotesNow, waitPending]);

  /** Explicit start of the next daily after the finished snapshot (R11). */
  const startNextMeeting = useCallback(() => {
    if (finishingRef.current || !finishedRef.current) return;
    const baseDay = today ?? wsRef.current.asOfDay;
    const previousEnd = lastMeetingEnd(wsRef.current);
    const next = buildMeeting(wsRef.current, baseDay, previousEnd, 'draft-pending');
    finishedRef.current = false;
    setFinished(false);
    setFinishedId(null);
    setOpenTaskId(null);
    setCreateOpen(false);
    setError(null);
    setHideDiscussed(false);
    stageRef.current = 'analyst';
    setStage('analyst');
    notesRef.current = '';
    savedNotesRef.current = '';
    queuedNotesBodyRef.current = null;
    queuedNotesPromiseRef.current = null;
    notesChainRef.current = Promise.resolve({ ok: true });
    noteIdRef.current = null;
    startedAtRef.current = new Date().toISOString();
    meetingIdRef.current = null;
    pendingMeetingIdRef.current = null;
    draftPromiseRef.current = null;
    noteEmployeeRef.current = null;
    lastNoteEmployeeRef.current = null;
    setNoteEmployeeId(null);
    setNotes('');
    applyMeeting(next);
    if (dispatch) void ensureDraft();
  }, [applyMeeting, dispatch, ensureDraft, today]);

  const privateNotes = useMemo(
    () =>
      noteEmployeeId
        ? ws.notes.filter(
            (note) => note.scope === 'employee_private' && note.subjectId === noteEmployeeId,
          )
        : [],
    [noteEmployeeId, ws.notes],
  );

  const resultNotes = snapshot?.comments.filter(comment => comment.scope === 'meeting')
    .map(comment => comment.body).join('\n');
  return (
    <div className={finished ? 'daily-screen daily-complete' : 'daily-screen'} data-testid="daily-screen">
      <div className="daily-header">
        <h2 className="toolbar-title">Дейли</h2>
        <span className="muted" data-testid="daily-date">
          {formatRu(snapshot?.date ?? effectiveMeeting.date)}
        </span>
        <div className="daily-stage-switch">
          <button
            type="button"
            className="btn"
            aria-pressed={stage === 'analyst'}
            data-testid="daily-stage-analyst"
            disabled={locked}
            onClick={() => changeStage('analyst')}
          >
            Этап 1 · ведущие
          </button>
          <button
            type="button"
            className="btn"
            aria-pressed={stage === 'employee'}
            data-testid="daily-stage-employee"
            disabled={locked}
            onClick={() => changeStage('employee')}
          >
            Этап 2 · команда
          </button>
        </div>
        <span className="daily-progress" data-testid="daily-progress">
          {snapshot
            ? `Обсудили ${snapshot.statistics.discussed} из ${snapshot.decisions.length}`
            : stage === 'analyst'
            ? `Этап 1: ${analystStat.done} из ${analystStat.total}`
            : `Этап 2: ${employeeStat.done} из ${employeeStat.total}`}
        </span>
        {!finished && stage === 'employee' ? (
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
        <button
          type="button"
          className="btn"
          hidden={finished}
          data-testid="daily-create"
          ref={createButtonRef}
          disabled={locked}
          onClick={() => setCreateOpen(true)}
        >
          Создать задачу
        </button>
        <button
          type="button"
          className={finished ? 'daily-result-status' : 'btn btn-primary'}
          data-testid="daily-finish"
          disabled={finishing || finished}
          onClick={() => {
            void finishMeeting();
          }}
        >
          {finished ? <span data-testid="daily-finish-status">Встреча завершена</span> : finishing ? 'Завершение…' : 'Завершить встречу'}
        </button>
        {finished ? (
          <>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="daily-start-next"
              onClick={startNextMeeting}
            >
              Начать новую встречу
            </button>
          </>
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

      {finished ? (
        snapshot ? (
          <section className="daily-blocks" data-testid="daily-analyst-stage">
            <h3 className="daily-block-title">Итоги обсуждения</h3>
            {snapshot.decisions.map(item => (
              <div className="daily-result-row" key={item.taskId}>
                <span>{item.key} {item.title}</span>
                <button type="button" disabled aria-pressed={item.discussed}
                  data-testid={`daily-discuss-${item.key ?? item.taskId}`}>
                  {item.discussed ? '✓ Обсудили' : 'Не обсуждали'}
                </button>
              </div>
            ))}
          </section>
        ) : <p role="alert">Сохранённые итоги встречи недоступны</p>
      ) : stage === 'analyst' ? (
        <AnalystStage
          blocks={blocks}
          today={effectiveMeeting.date}
          discussed={effectiveMeeting.discussed}
          onToggleDiscussed={toggleDiscussed}
          onOpenTask={openTask}
          locked={locked}
        />
      ) : (
        <EmployeeStage
          meeting={effectiveMeeting}
          groups={groups}
          hiddenTotal={hiddenTotal}
          onOpenTask={openTask}
          locked={locked}
          activeNoteEmployeeId={noteEmployeeId}
          onOpenPrivateNote={togglePrivateNote}
        />
      )}

      {stage === 'employee' && noteEmployeeId ? (
        <section className="daily-private-notes" data-testid="daily-private-notes">
          <div className="daily-private-notes-head">
            <h3>
              Личная заметка о сотруднике{' '}
              <span className="muted">
                {ws.employees.find((employee) => employee.id === noteEmployeeId)?.fullName ?? ''}
              </span>
            </h3>
            <button
              type="button"
              className="btn btn-ghost"
              data-testid="daily-private-note-close"
              onClick={closePrivateNote}
            >
              Закрыть
            </button>
          </div>
          <EmployeeNotes
            employeeId={noteEmployeeId}
            notes={privateNotes}
            dispatch={dispatch}
            focusKey={noteFocusKey}
            disabled={locked}
          />
        </section>
      ) : null}

      {snapshot ? <MeetingNotes snapshot={snapshot} /> : null}
      {historyOpen ? <MeetingHistory ws={ws} /> : null}

      <section className="daily-notes">
        <h3>Общие заметки встречи</h3>
        <textarea
          className="register-search"
          rows={3}
          data-testid="daily-notes"
          value={finished ? resultNotes || ws.meetings.find(item => item.id === finishedId)?.notes || notes : notes}
          disabled={locked}
          onChange={(e) => {
            if (finishingRef.current || finishedRef.current) return;
            notesRef.current = e.target.value;
            setNotes(e.target.value);
          }}
          onBlur={() => {
            if (finishingRef.current || finishedRef.current) return;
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
          readOnly={locked}
          onClose={closeTask}
        />
      ) : null}
      {createOpen ? (
        <QuickCreateDialog
          ws={ws}
          dispatch={dispatchWithMeeting}
          testId="daily-create-dialog"
          onClose={() => {
            setCreateOpen(false);
            createButtonRef.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}
