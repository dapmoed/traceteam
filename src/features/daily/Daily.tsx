/** Daily screen: two stages of one meeting, common notes and the second-stage filter (T27). */
import { useCallback, useMemo, useState } from 'react';
import type { Workspace } from '../../domain/model';
import { formatRu } from '../../domain/model';
import type { Command, Result } from '../../application/contracts';
import { makeContext } from '../../application/store';
import {
  agendaBlocks,
  analystProgress,
  buildMeeting,
  employeeGroups,
  employeeProgress,
  markDiscussed,
  type Meeting,
} from '../../application/meeting';
import { TaskModal } from '../task/TaskModal';
import { QuickCreate } from '../task/QuickCreate';
import { AnalystStage } from './AnalystStage';
import { EmployeeStage } from './EmployeeStage';
import { MeetingHistory } from './MeetingHistory';
import { MeetingNotes } from './MeetingNotes';
import { finalizeMeeting, type MeetingSnapshot } from '../../application/meetingSnapshot';

export interface DailyProps {
  ws: Workspace;
  dispatch?: (command: Command) => Promise<Result<{ rev: number }>>;
  today?: string;
}

export function Daily({ ws, dispatch, today }: DailyProps) {
  const date = today ?? ws.asOfDay;
  const [meeting, setMeeting] = useState<Meeting>(() => buildMeeting(ws, date, null, `meeting-${date}`));
  const [stage, setStage] = useState<'analyst' | 'employee'>('analyst');
  const [hideDiscussed, setHideDiscussed] = useState(false);
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [snapshot, setSnapshot] = useState<MeetingSnapshot | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [startedAt] = useState(() => new Date().toISOString());

  const blocks = useMemo(() => agendaBlocks(meeting), [meeting]);
  const groups = useMemo(
    () => employeeGroups(ws, meeting, { hideDiscussed }),
    [hideDiscussed, meeting, ws],
  );
  const hiddenTotal = groups.reduce((sum, g) => sum + g.hiddenCount, 0);
  const analystStat = analystProgress(meeting);
  const employeeStat = employeeProgress(groups);

  const toggleDiscussed = useCallback((taskId: string) => {
    setMeeting((prev) =>
      prev.discussed.includes(taskId)
        ? { ...prev, discussed: prev.discussed.filter((id) => id !== taskId) }
        : markDiscussed(prev, taskId),
    );
  }, []);

  const saveNotes = useCallback(() => {
    if (!dispatch) return;
    void dispatch({
      type: 'saveNote',
      scope: 'meeting',
      subjectId: meeting.id,
      meetingId: meeting.id,
      body: notes,
    });
  }, [dispatch, meeting.id, notes]);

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
            onClick={() => setStage('analyst')}
          >
            Этап 1 · ведущие
          </button>
          <button
            type="button"
            className="btn"
            aria-pressed={stage === 'employee'}
            data-testid="daily-stage-employee"
            onClick={() => setStage('employee')}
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
        <button type="button" className="btn" data-testid="daily-create" onClick={() => setCreateOpen(true)}>
          Создать задачу
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-testid="daily-finish"
          onClick={() => {
            if (!dispatch) return;
            void dispatch({
              type: 'finalizeMeeting',
              meetingId: meeting.id,
              discussed: meeting.discussed,
              notes,
              startedAt,
            }).then((res) => {
              if (!res.ok) return;
              setSnapshot(
                finalizeMeeting(ws, meeting.id, makeContext(ws, { today: date, operationId: meeting.id }), {
                  discussed: meeting.discussed,
                  notes,
                  startedAt,
                }),
              );
            });
          }}
        >
          Завершить встречу
        </button>
        <button
          type="button"
          className="btn"
          data-testid="daily-history"
          onClick={() => setHistoryOpen((v) => !v)}
        >
          История
        </button>
      </div>

      {stage === 'analyst' ? (
        <AnalystStage
          blocks={blocks}
          today={date}
          discussed={meeting.discussed}
          onToggleDiscussed={toggleDiscussed}
          onOpenTask={(taskId) => setOpenTaskId(taskId)}
        />
      ) : (
        <EmployeeStage
          meeting={meeting}
          groups={groups}
          hiddenTotal={hiddenTotal}
          onOpenTask={(taskId) => setOpenTaskId(taskId)}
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
          onBlur={saveNotes}
        />
      </section>

      {openTaskId ? (
        <TaskModal
          key={openTaskId}
          ws={ws}
          taskId={openTaskId}
          dispatch={dispatch}
          onClose={() => setOpenTaskId(null)}
        />
      ) : null}
      {createOpen ? (
        <div className="create-overlay" data-testid="daily-create-dialog">
          <div className="create-panel">
            <QuickCreate
              ws={ws}
              dispatch={
                dispatch ??
                (async () => ({
                  ok: false as const,
                  error: { code: 'NO_DISPATCH', message: 'Сохранение недоступно', retryable: false },
                }))
              }
              onCreated={() => setCreateOpen(false)}
              onCancel={() => setCreateOpen(false)}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
