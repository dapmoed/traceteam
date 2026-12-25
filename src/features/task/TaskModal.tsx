/** Unified modal task card with autosave, tabs and local history (T21, design/task-card.md). */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type FormEvent } from 'react';
import type { Atomic, Cycle, DateOnly, Task, Workspace } from '../../domain/model';
import type { Command, Result } from '../../application/contracts';
import { OperationGate, type DispatchOptions } from '../../application/store';
import { parentSummary } from '../../domain/status';
import { describeSaveState, Autosave, type AutosaveStore, type SaveState } from '../../application/autosave';
import { noteThreadsForCard, taskCommentCount } from '../../application/notes';
import { openJiraIssue } from '../../platform/tauri';
import { statusColorVars } from '../planner/TaskBar';
import { CompositeHeader } from './CompositeHeader';
import { AtomicFields, ATOMIC_STATUS_LABELS } from './AtomicFields';
import { TaskHistory } from './TaskHistory';
import { DeadlineDialog } from './DeadlineDialog';
import { Dependencies } from './Dependencies';
import { Notes } from '../notes/Notes';
import './task-card.css';

export type CardDispatch = (command: Command, options?: DispatchOptions) => Promise<Result<{ rev: number }>>;

export interface TaskModalProps {
  ws: Workspace;
  taskId: string;
  dispatch?: CardDispatch;
  readOnly?: boolean;
  onClose: () => void;
}

type TabId = 'main' | 'comments' | 'dependencies' | 'history';

interface Selection {
  taskId: string;
}

function sortChildren(ws: Workspace, parentId: string): Task[] {
  return ws.tasks
    .filter((t) => t.parentId === parentId && !t.trashGroupId)
    .sort((a, b) => a.position - b.position || a.title.localeCompare(b.title, 'ru'));
}

function initialSelection(ws: Workspace, taskId: string): { selection: Selection; selectedId: string | null } {
  const clicked = ws.tasks.find((t) => t.id === taskId);
  if (!clicked) return { selection: { taskId }, selectedId: null };
  if (clicked.parentId) {
    const parent = ws.tasks.find((t) => t.id === clicked.parentId);
    if (parent && parent.kind === 'composite') {
      return { selection: { taskId: parent.id }, selectedId: clicked.id };
    }
    return { selection: { taskId: clicked.id }, selectedId: null };
  }
  if (clicked.kind === 'composite') {
    const first = sortChildren(ws, clicked.id)[0];
    return { selection: { taskId: clicked.id }, selectedId: first?.id ?? null };
  }
  return { selection: { taskId: clicked.id }, selectedId: null };
}

function currentCycle(ws: Workspace, atomic: Atomic): Cycle | null {
  if (atomic.latestCycleId) {
    const found = ws.cycles.find((c) => c.id === atomic.latestCycleId && c.taskId === atomic.taskId);
    if (found) return found;
  }
  const list = ws.cycles.filter((c) => c.taskId === atomic.taskId).sort((a, b) => b.sequence - a.sequence);
  return list[0] ?? null;
}

const NO_DISPATCH: CardDispatch = () =>
  Promise.resolve({
    ok: false,
    error: { code: 'NO_DISPATCH', message: 'Сохранение недоступно', retryable: false },
  });

class LiveDispatchStore implements AutosaveStore {
  private handler: CardDispatch = NO_DISPATCH;

  setHandler(next: CardDispatch): void {
    this.handler = next;
  }

  dispatch(command: Command, options?: DispatchOptions): Promise<Result<{ rev: number }>> {
    return this.handler(command, options);
  }

  async idle(): Promise<void> {
    await Promise.resolve();
  }
}

export function TaskModal({ ws, taskId, dispatch, readOnly, onClose }: TaskModalProps) {
  const [selection, setSelection] = useState<Selection>(() => initialSelection(ws, taskId).selection);
  const [selectedId, setSelectedId] = useState<string | null>(() => initialSelection(ws, taskId).selectedId);
  const [tab, setTab] = useState<TabId>('main');
  const [deadlineOpen, setDeadlineOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [jiraError, setJiraError] = useState<string | null>(null);
  const [addingSubtask, setAddingSubtask] = useState(false);
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('');
  const [addError, setAddError] = useState<string | null>(null);

  const prevTaskIdRef = useRef(taskId);
  useEffect(() => {
    if (prevTaskIdRef.current === taskId) return;
    prevTaskIdRef.current = taskId;
    const next = initialSelection(ws, taskId);
    setSelection(next.selection);
    setSelectedId(next.selectedId);
    setTab('main');
    setDeadlineOpen(false);
    setAddingSubtask(false);
    // Reset only when the opened task changes, not on every workspace update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  const wsRef = useRef(ws);
  useEffect(() => {
    wsRef.current = ws;
  }, [ws]);

  const rawDispatch = dispatch ?? NO_DISPATCH;
  const [store] = useState(() => new LiveDispatchStore());
  const [gate] = useState(() => new OperationGate());
  useEffect(() => {
    store.setHandler(rawDispatch);
  }, [store, rawDispatch]);
  const [auto] = useState(() => new Autosave(store, { delayMs: 400 }));
  const [, bump] = useReducer((c: number) => c + 1, 0);
  useEffect(() => auto.subscribe(() => bump()), [auto]);
  useEffect(() => () => auto.dispose(), [auto]);

  const [actionState, setActionState] = useState<{ state: SaveState; error?: string; command?: Command }>({
    state: 'idle',
  });
  const actionRef = useRef(actionState);
  const pendingActionRef = useRef<Promise<void>>(Promise.resolve());
  const closingRef = useRef(false);

  const runAction = useCallback<CardDispatch>((command, options) => {
    const saving = { state: 'saving' as const, command };
    actionRef.current = saving;
    setActionState(saving);
    let operationId: string | null = null;
    let effectiveOptions = options;
    if (!options?.context?.operationId) {
      operationId = gate.begin(JSON.stringify(command));
      effectiveOptions = { ...(options ?? {}), context: { ...(options?.context ?? {}), operationId } };
    }
    let promise: Promise<Result<{ rev: number }>>;
    try {
      promise = store.dispatch(command, effectiveOptions);
    } catch {
      promise = Promise.resolve({
        ok: false,
        error: { code: 'DISPATCH_FAILED', message: 'Не удалось выполнить сохранение', retryable: true },
      });
    }
    const settled = promise.then(
      (res) => {
        if (res.ok) {
          if (operationId) gate.done(operationId);
          const next = { state: 'saved' as const };
          actionRef.current = next;
          setActionState(next);
        } else {
          if (operationId) gate.failed(operationId, res.error.code);
          const next = { state: 'error' as const, error: res.error.message, command };
          actionRef.current = next;
          setActionState(next);
        }
        return res;
      },
      () => {
        if (operationId) gate.failed(operationId, 'DISPATCH_FAILED');
        const res: Result<{ rev: number }> = {
          ok: false,
          error: { code: 'DISPATCH_FAILED', message: 'Не удалось выполнить сохранение', retryable: true },
        };
        const next = { state: 'error' as const, error: res.error.message, command };
        actionRef.current = next;
        setActionState(next);
        return res;
      },
    );
    pendingActionRef.current = settled.then(
      () => undefined,
      () => undefined,
    );
    return settled;
  }, [store, gate]);

  const commandDispatch = useCallback<CardDispatch>(
    (command, options) => runAction(command, options),
    [runAction],
  );

  const rootTask = ws.tasks.find((t) => t.id === selection.taskId) ?? null;
  const isCompositeRoot = rootTask?.kind === 'composite';
  const childTasks = useMemo(
    () => (isCompositeRoot && rootTask ? sortChildren(ws, rootTask.id) : []),
    [ws, isCompositeRoot, rootTask],
  );
  const rootComposite = useMemo(
    () => (isCompositeRoot && rootTask ? ws.composites.find((c) => c.taskId === rootTask.id) ?? null : null),
    [ws, isCompositeRoot, rootTask],
  );
  const currentSelected = isCompositeRoot
    ? childTasks.find((t) => t.id === selectedId) ?? childTasks[0] ?? null
    : rootTask;

  const selectedAtomic = currentSelected ? ws.atomics.find((a) => a.taskId === currentSelected.id) ?? null : null;
  const selectedCycle = useMemo(
    () => (selectedAtomic ? currentCycle(ws, selectedAtomic) : null),
    [ws, selectedAtomic],
  );

  const plannedEnd = useMemo<DateOnly | null>(() => {
    if (!isCompositeRoot) return null;
    let latest: DateOnly | null = null;
    for (const child of childTasks) {
      const atomic = ws.atomics.find((a) => a.taskId === child.id);
      if (!atomic) continue;
      const cycle = currentCycle(ws, atomic);
      for (const p of cycle?.periods ?? []) {
        if (!latest || p.end > latest) latest = p.end;
      }
    }
    return latest;
  }, [ws, isCompositeRoot, childTasks]);

  const summary = useMemo(
    () => (isCompositeRoot && rootTask ? parentSummary(ws, rootTask.id) : null),
    [ws, isCompositeRoot, rootTask],
  );
  const threads = useMemo(() => {
    if (!rootTask) return [];
    const selectedForThreads = isCompositeRoot ? currentSelected : rootTask;
    return noteThreadsForCard(ws, rootTask, selectedForThreads, selectedCycle?.employeeId ?? null);
  }, [ws, rootTask, isCompositeRoot, currentSelected, selectedCycle?.employeeId]);
  const commentCount = rootTask ? taskCommentCount(ws, rootTask, isCompositeRoot ? currentSelected : rootTask) : 0;

  const handleOpenJira = useCallback((key: string) => {
    setJiraError(null);
    void openJiraIssue(wsRef.current.settings.jiraBaseUrl, key).then((res) => {
      if (!res.ok) setJiraError(res.error.message);
    });
  }, []);

  const chooseSubtask = useCallback(
    async (id: string) => {
      if (id === currentSelected?.id) return;
      const flushed = await auto.flush();
      if (!flushed.ok) {
        bump();
        return;
      }
      setSelectedId(id);
      setAddingSubtask(false);
      setNewSubtaskTitle('');
      setAddError(null);
      setJiraError(null);
    },
    [auto, bump, currentSelected?.id],
  );

  const pendingAddRef = useRef<{ parentId: string; before: Set<string> } | null>(null);
  useEffect(() => {
    const pending = pendingAddRef.current;
    if (!pending) return;
    const created = ws.tasks.find((t) => t.parentId === pending.parentId && !pending.before.has(t.id));
    if (!created) return;
    pendingAddRef.current = null;
    setSelectedId(created.id);
    setAddingSubtask(false);
    setNewSubtaskTitle('');
    setAddError(null);
    setTab('main');
  }, [ws]);

  const submitAddSubtask = async (e: FormEvent) => {
    e.preventDefault();
    if (!rootTask || !isCompositeRoot) return;
    const title = newSubtaskTitle.trim();
    if (!title) {
      setAddError('Название не может быть пустым');
      return;
    }
    setAddError(null);
    const before = new Set(ws.tasks.map((t) => t.id));
    pendingAddRef.current = { parentId: rootTask.id, before };
    const res = await runAction({ type: 'createAtomic', input: { title, parentId: rootTask.id } });
    if (!res.ok) {
      pendingAddRef.current = null;
      setAddError(res.error.message);
    }
  };

  const navigateToTask = useCallback(
    async (id: string) => {
      const flushed = await auto.flush();
      if (!flushed.ok) {
        bump();
        return;
      }
      const next = initialSelection(wsRef.current, id);
      setSelection(next.selection);
      setSelectedId(next.selectedId);
      setTab('main');
      setAddingSubtask(false);
      setNewSubtaskTitle('');
      setAddError(null);
      setJiraError(null);
    },
    [auto, bump],
  );

  const handleClose = useCallback(async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    try {
      await pendingActionRef.current;
      const flushed = await auto.flush();
      if (!flushed.ok) {
        bump();
        return;
      }
      onClose();
    } finally {
      closingRef.current = false;
      setClosing(false);
    }
  }, [auto, bump, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || deadlineOpen) return;
      void handleClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deadlineOpen, handleClose]);

  const drafts = auto.getDrafts();
  const erroredDrafts = drafts.filter((d) => d.state === 'error');
  const busyDrafts = drafts.filter((d) => d.state === 'pending' || d.state === 'saving');
  let footerState: SaveState = 'idle';
  let footerError: string | undefined;
  let canRetry = false;
  if (erroredDrafts.length > 0) {
    footerState = 'error';
    footerError = erroredDrafts[0].error?.message ?? 'Ошибка сохранения';
    canRetry = true;
  } else if (busyDrafts.length > 0 || closing || actionState.state === 'saving') {
    footerState = 'saving';
  } else if (actionState.state === 'error') {
    footerState = 'error';
    footerError = actionState.error;
    canRetry = Boolean(actionState.command);
  } else if (drafts.some((d) => d.state === 'saved') || actionState.state === 'saved') {
    footerState = 'saved';
  }
  const footerText = describeSaveState(
    footerState,
    footerError ? { code: 'SAVE_ERROR', message: footerError, retryable: true } : undefined,
  );

  const retryAll = async () => {
    for (const draft of erroredDrafts) {
      await auto.retryKey(draft.key);
    }
    if (actionRef.current.state === 'error' && actionRef.current.command) {
      await runAction(actionRef.current.command);
    }
  };

  const tabs: Array<{ id: TabId; label: string }> = [
    { id: 'main', label: 'Основное' },
    { id: 'comments', label: `Комментарии ${commentCount}` },
    { id: 'dependencies', label: 'Зависимости' },
    { id: 'history', label: 'История' },
  ];

  return (
    <div className="task-modal-backdrop" data-testid="task-modal-backdrop">
      <div
        className="task-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Карточка задачи"
        data-testid="task-modal"
        data-root-id={rootTask?.id ?? ''}
        data-selected-id={currentSelected?.id ?? ''}
      >
        <button
          type="button"
          className="btn btn-ghost btn-icon task-modal-close"
          data-testid="task-modal-close"
          aria-label="Закрыть карточку"
          onClick={() => void handleClose()}
        >
          ×
        </button>
        <div className="task-modal-scroll" data-testid="task-modal-scroll">
          {!rootTask ? (
            <p className="muted" data-testid="task-modal-missing">
              Задача не найдена
            </p>
          ) : (
            <>
              {isCompositeRoot && rootComposite ? (
                <CompositeHeader
                  key={rootTask.id}
                  ws={ws}
                  auto={auto}
                  task={rootTask}
                  composite={rootComposite}
                  plannedEnd={plannedEnd}
                  readOnly={readOnly}
                  runAction={runAction}
                  onOpenDeadline={() => setDeadlineOpen(true)}
                  onOpenJira={handleOpenJira}
                />
              ) : (
                <header className="task-card-header" data-testid="atomic-header">
                  <div className="task-card-kind-line">
                    <span className="task-card-kind">Атомарная задача</span>
                  </div>
                </header>
              )}
              {jiraError ? (
                <p className="form-error task-card-jira-error" role="alert" data-testid="jira-error">
                  {jiraError}
                </p>
              ) : null}

              <div className="task-tabs" role="tablist" aria-label="Разделы карточки">
                {tabs.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={tab === item.id}
                    className="task-tab"
                    data-testid={`tab-${item.id}`}
                    onClick={() => setTab(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="task-modal-tab-body">
                {tab === 'main' ? (
                  <div className={`task-card-main${isCompositeRoot ? ' with-subtasks' : ''}`} data-testid="task-card-main">
                    {isCompositeRoot ? (
                      <aside className="task-subtasks" data-testid="subtasks-panel">
                        <div className="subtasks-head">
                          <h3>Подзадачи</h3>
                          <span className="subtasks-progress" data-testid="subtasks-progress">
                            Закрыто {summary?.closed ?? 0} из {summary?.total ?? 0}
                          </span>
                        </div>
                        <ul className="subtasks-list" data-testid="subtasks-list">
                          {childTasks.map((child) => {
                            const atomic = ws.atomics.find((a) => a.taskId === child.id);
                            const cycle = atomic ? currentCycle(ws, atomic) : null;
                            const employee = cycle?.employeeId
                              ? ws.employees.find((e) => e.id === cycle.employeeId) ?? null
                              : null;
                            const status = atomic?.status ?? 'open';
                            const workType = atomic?.workTypeId
                              ? ws.workTypes.find((w) => w.id === atomic.workTypeId) ?? null
                              : null;
                            const colors = statusColorVars(atomic, workType ?? undefined);
                            const active = currentSelected?.id === child.id;
                            return (
                              <li key={child.id}>
                                <button
                                  type="button"
                                  className={`subtask-item${active ? ' selected' : ''}`}
                                  data-testid={`subtask-${child.id}`}
                                  data-task-id={child.id}
                                  data-status={status}
                                  aria-pressed={active}
                                  onClick={() => void chooseSubtask(child.id)}
                                >
                                  <span className="subtask-dot" style={{ background: colors.bg }} aria-hidden="true" />
                                  <span className="subtask-text">
                                    <span className="subtask-title">{child.title}</span>
                                    <span className="subtask-meta">
                                      {employee ? `${employee.fullName} · ` : ''}
                                      {ATOMIC_STATUS_LABELS[status]}
                                    </span>
                                  </span>
                                  {active ? (
                                    <span className="subtask-chevron" aria-hidden="true">
                                      ›
                                    </span>
                                  ) : null}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                        {childTasks.length === 0 ? (
                          <p className="muted subtasks-empty" data-testid="subtasks-empty">
                            Подзадач пока нет
                          </p>
                        ) : null}
                        {!readOnly ? (
                          addingSubtask ? (
                            <form className="subtask-add-form" data-testid="add-subtask-form" onSubmit={(e) => void submitAddSubtask(e)}>
                              <input
                                data-testid="new-subtask-title"
                                value={newSubtaskTitle}
                                placeholder="Название подзадачи"
                                aria-label="Название новой подзадачи"
                                autoFocus
                                onChange={(e) => setNewSubtaskTitle(e.target.value)}
                              />
                              {addError ? (
                                <p className="form-error" role="alert" data-testid="add-subtask-error">
                                  {addError}
                                </p>
                              ) : null}
                              <div className="subtask-add-actions">
                                <button type="submit" className="btn btn-primary" data-testid="new-subtask-submit">
                                  Добавить
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost"
                                  data-testid="new-subtask-cancel"
                                  onClick={() => {
                                    setAddingSubtask(false);
                                    setNewSubtaskTitle('');
                                    setAddError(null);
                                  }}
                                >
                                  Отмена
                                </button>
                              </div>
                            </form>
                          ) : (
                            <button
                              type="button"
                              className="link-like subtask-add"
                              data-testid="add-subtask"
                              onClick={() => setAddingSubtask(true)}
                            >
                              + Добавить подзадачу
                            </button>
                          )
                        ) : null}
                      </aside>
                    ) : null}
                    <div className="task-card-fields" data-testid="card-fields">
                      {isCompositeRoot ? (
                        currentSelected && selectedAtomic && selectedCycle ? (
                          <AtomicFields
                            key={`${currentSelected.id}:${selectedCycle.id}`}
                            ws={ws}
                            auto={auto}
                            runAction={runAction}
                            task={currentSelected}
                            atomic={selectedAtomic}
                            cycle={selectedCycle}
                            readOnly={readOnly}
                            onOpenJira={handleOpenJira}
                          />
                        ) : (
                          <p className="muted" data-testid="subtasks-empty-fields">
                            Выберите или добавьте подзадачу
                          </p>
                        )
                      ) : rootTask && selectedAtomic && selectedCycle ? (
                        <AtomicFields
                          key={`${rootTask.id}:${selectedCycle.id}`}
                          ws={ws}
                          auto={auto}
                          runAction={runAction}
                          task={rootTask}
                          atomic={selectedAtomic}
                          cycle={selectedCycle}
                          readOnly={readOnly}
                          onOpenJira={handleOpenJira}
                        />
                      ) : (
                        <p className="muted" data-testid="atomic-missing-fields">
                          Данные атомарной задачи не найдены
                        </p>
                      )}
                    </div>
                  </div>
                ) : null}

                {tab === 'comments' ? (
                  <div className="task-card-comments" data-testid="card-comments">
                    {threads.map((thread) => (
                      <Notes
                        key={thread.key}
                        ws={ws}
                        dispatch={commandDispatch}
                        scope={thread.scope}
                        subjectId={thread.subjectId}
                        title={thread.title}
                        subtitle={thread.subtitle}
                        readOnly={readOnly}
                      />
                    ))}
                  </div>
                ) : null}

                {tab === 'dependencies' && currentSelected ? (
                  <Dependencies
                    ws={ws}
                    taskId={currentSelected.id}
                    dispatch={commandDispatch}
                    readOnly={readOnly}
                    onOpenTask={(id) => void navigateToTask(id)}
                  />
                ) : null}

                {tab === 'history' && currentSelected ? (
                  <TaskHistory
                    ws={ws}
                    taskId={currentSelected.id}
                    parentId={isCompositeRoot && rootTask && currentSelected.id !== rootTask.id ? rootTask.id : null}
                  />
                ) : null}
              </div>
            </>
          )}
        </div>

        <div className="task-modal-footer">
          <div className="task-save-status" data-testid="modal-save-status" data-state={footerState} role="status">
            {footerState === 'saved' ? <span aria-hidden="true">✓ </span> : null}
            <span data-testid="modal-save-text">{footerText}</span>
            {footerState === 'error' && canRetry ? (
              <button
                type="button"
                className="link-like task-retry"
                data-testid="modal-retry"
                onClick={() => void retryAll()}
              >
                Повторить
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="task-modal-done"
            disabled={closing}
            onClick={() => void handleClose()}
          >
            Закрыть
          </button>
        </div>
      </div>

      {deadlineOpen && rootComposite && rootTask ? (
        <DeadlineDialog
          taskId={rootTask.id}
          currentDeadline={rootComposite.deadline}
          onConfirm={(day, comment) => runAction({ type: 'renegotiateDeadline', taskId: rootTask.id, day, comment })}
          onClose={() => setDeadlineOpen(false)}
        />
      ) : null}
    </div>
  );
}
