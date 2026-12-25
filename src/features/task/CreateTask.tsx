/** Full task creation form: atomic fields or a composite tree with subtasks and edges (T20). */
import { useMemo, useRef, useState, type FormEvent } from 'react';
import type { Workspace } from '../../domain/model';
import { isDateOnly } from '../../domain/model';
import { instantiate, validateDraftEdge } from '../../domain/templates';
import type { Command } from '../../application/contracts';
import { OperationGate } from '../../application/store';
import { draftContext, type CreateDispatch } from './QuickCreate';
import './create.css';

export interface CreateTaskProps {
  ws: Workspace;
  dispatch: CreateDispatch;
  onCreated?: () => void;
  onCancel?: () => void;
}

interface ChildDraft {
  localId: string;
  title: string;
  jiraKey: string;
  workTypeId: string;
  employeeId: string;
  estimateMin: string;
  requestedDays: string;
}

interface EdgeDraft {
  predecessorLocalId: string;
  successorLocalId: string;
}

function parseOptionalInt(value: string): number | null | 'bad' {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  if (!Number.isInteger(n)) return 'bad';
  return n;
}

export function CreateTask({ ws, dispatch, onCreated, onCancel }: CreateTaskProps) {
  const templates = useMemo(() => ws.templates.filter((t) => !t.archivedAt), [ws.templates]);
  const employees = useMemo(() => ws.employees.filter((e) => !e.archivedAt), [ws.employees]);
  const workTypes = useMemo(() => ws.workTypes.filter((w) => !w.archivedAt), [ws.workTypes]);
  const nextChildId = useRef(1);

  const [title, setTitle] = useState('');
  const [jiraKey, setJiraKey] = useState('');
  const [description, setDescription] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [deadline, setDeadline] = useState('');
  const [leadAnalystId, setLeadAnalystId] = useState('');
  const [children, setChildren] = useState<ChildDraft[]>([]);
  const [edges, setEdges] = useState<EdgeDraft[]>([]);
  const [edgePred, setEdgePred] = useState('');
  const [edgeSucc, setEdgeSucc] = useState('');
  // standalone atomic fields
  const [workTypeId, setWorkTypeId] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [estimateMin, setEstimateMin] = useState('');
  const [requestedDays, setRequestedDays] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [gate] = useState(() => new OperationGate());

  const composite = children.length > 0;

  const addChild = () => {
    const localId = `child-${nextChildId.current++}`;
    setChildren((prev) => [
      ...prev,
      {
        localId,
        title: '',
        jiraKey: '',
        workTypeId: '',
        employeeId: '',
        estimateMin: '',
        requestedDays: '',
      },
    ]);
    setError(null);
  };

  const updateChild = (localId: string, patch: Partial<ChildDraft>) => {
    setChildren((prev) => prev.map((c) => (c.localId === localId ? { ...c, ...patch } : c)));
  };

  const removeChild = (localId: string) => {
    setChildren((prev) => prev.filter((c) => c.localId !== localId));
    setEdges((prev) => prev.filter((e) => e.predecessorLocalId !== localId && e.successorLocalId !== localId));
    if (edgePred === localId) setEdgePred('');
    if (edgeSucc === localId) setEdgeSucc('');
  };

  const applyTemplate = () => {
    const template = templates.find((t) => t.id === templateId);
    if (!template) {
      setError('Выберите шаблон');
      return;
    }
    try {
      const draft = instantiate(template, ws.templateRows, ws.templateEdges, draftContext(ws));
      const newChildren: ChildDraft[] = draft.rows.map((row) => ({
        localId: row.localId,
        title: row.title,
        jiraKey: '',
        workTypeId: row.workTypeId ?? '',
        employeeId: '',
        estimateMin: row.estimateMin !== null ? String(row.estimateMin) : '',
        requestedDays: row.durationDays !== null ? String(row.durationDays) : '',
      }));
      setChildren((prev) => [...prev, ...newChildren]);
      setEdges((prev) => [
        ...prev,
        ...draft.edges.map((edge) => ({
          predecessorLocalId: edge.predecessorLocalId,
          successorLocalId: edge.successorLocalId,
        })),
      ]);
      if (!title.trim()) setTitle(draft.title);
      if (!description.trim() && draft.description) setDescription(draft.description);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось применить шаблон');
    }
  };

  const addEdge = () => {
    if (!edgePred || !edgeSucc) {
      setError('Выберите предшественника и преемника');
      return;
    }
    const rows = children.map((c) => ({
      localId: c.localId,
      title: c.title || c.localId,
      workTypeId: c.workTypeId || null,
      durationDays: null,
      estimateMin: null,
    }));
    const issue = validateDraftEdge(rows, edges, {
      predecessorLocalId: edgePred,
      successorLocalId: edgeSucc,
    });
    if (issue) {
      setError(issue);
      return;
    }
    setEdges((prev) => [...prev, { predecessorLocalId: edgePred, successorLocalId: edgeSucc }]);
    setEdgeSucc('');
    setError(null);
  };

  const removeEdge = (edge: EdgeDraft) => {
    setEdges((prev) =>
      prev.filter(
        (e) => !(e.predecessorLocalId === edge.predecessorLocalId && e.successorLocalId === edge.successorLocalId),
      ),
    );
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('Название не может быть пустым');
      return;
    }
    const cleanDescription = description.trim() === '' ? null : description;
    let input: Extract<Command, { type: 'createTaskTree' }>['input'];
    if (composite) {
      const cleanDeadline = deadline.trim();
      if (!cleanDeadline) {
        setError('Укажите согласованный срок');
        return;
      }
      if (!isDateOnly(cleanDeadline)) {
        setError('Некорректная дата Agreed deadline');
        return;
      }
      const builtChildren: NonNullable<typeof input.children> = [];
      for (const child of children) {
        const childTitle = child.title.trim();
        if (!childTitle) {
          setError('Название не может быть пустым');
          return;
        }
        const est = parseOptionalInt(child.estimateMin);
        if (est === 'bad' || (est !== null && est < 0)) {
          setError('Оценка должна быть неотрицательным целым числом минут');
          return;
        }
        const days = parseOptionalInt(child.requestedDays);
        if (days === 'bad' || (days !== null && days <= 0)) {
          setError('Длительность должна быть положительным целым числом дней');
          return;
        }
        builtChildren.push({
          title: childTitle,
          jiraKey: child.jiraKey.trim() || null,
          workTypeId: child.workTypeId || null,
          employeeId: child.employeeId || null,
          estimateMin: est,
          requestedDays: days,
        });
      }
      const indexByLocalId = new Map(children.map((c, i) => [c.localId, i]));
      const dependencies = edges
        .map((edge) => ({
          predecessorIndex: indexByLocalId.get(edge.predecessorLocalId),
          successorIndex: indexByLocalId.get(edge.successorLocalId),
        }))
        .filter(
          (edge): edge is { predecessorIndex: number; successorIndex: number } =>
            edge.predecessorIndex !== undefined && edge.successorIndex !== undefined,
        );
      input = {
        title: cleanTitle,
        jiraKey: jiraKey.trim() || null,
        description: cleanDescription,
        deadline: cleanDeadline,
        leadAnalystId: leadAnalystId || null,
        children: builtChildren,
        dependencies,
      };
    } else {
      const est = parseOptionalInt(estimateMin);
      if (est === 'bad' || (est !== null && est < 0)) {
        setError('Оценка должна быть неотрицательным целым числом минут');
        return;
      }
      const days = parseOptionalInt(requestedDays);
      if (days === 'bad' || (days !== null && days <= 0)) {
        setError('Длительность должна быть положительным целым числом дней');
        return;
      }
      input = {
        title: cleanTitle,
        jiraKey: jiraKey.trim() || null,
        description: cleanDescription,
        workTypeId: workTypeId || null,
        employeeId: employeeId || null,
        estimateMin: est,
        requestedDays: days,
      };
    }
    setBusy(true);
    const command: Command = { type: 'createTaskTree', input };
    const operationId = gate.begin(JSON.stringify(command));
    const res = await dispatch(command, { context: { operationId } });
    setBusy(false);
    if (!res.ok) {
      gate.failed(operationId, res.error.code);
      setError(res.error.message);
      return;
    }
    gate.done(operationId);
    setError(null);
    onCreated?.();
  };

  return (
    <form className="create-form" data-testid="full-create" noValidate onSubmit={(e) => void submit(e)}>
      <p className="form-hint">
        Без подзадач форма создаёт самостоятельную атомарную задачу. Добавьте подзадачу или примените шаблон —
        и потребуется согласованный срок Agreed deadline.
      </p>
      <div className="form-grid">
        <label className="form-field form-field-wide">
          Название
          <input
            data-testid="full-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Название задачи"
            autoComplete="off"
          />
        </label>
        <label className="form-field">
          Ключ Jira
          <input
            data-testid="full-jira"
            value={jiraKey}
            onChange={(e) => setJiraKey(e.target.value)}
            placeholder="TT-000"
            autoComplete="off"
          />
        </label>
        <div className="form-field">
          <span>Шаблон</span>
          <div className="create-template-row">
            <select
              data-testid="full-template"
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
              aria-label="Шаблон"
            >
              <option value="">Без шаблона</option>
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.name}
                </option>
              ))}
            </select>
            <button type="button" className="btn" data-testid="full-apply-template" onClick={applyTemplate}>
              Применить
            </button>
          </div>
        </div>
        <label className="form-field form-field-wide">
          Описание
          <textarea
            data-testid="full-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Описание задачи"
            rows={2}
          />
        </label>

        {!composite && (
          <>
            <label className="form-field">
              Тип работы
              <select data-testid="full-worktype" value={workTypeId} onChange={(e) => setWorkTypeId(e.target.value)}>
                <option value="">Без типа</option>
                {workTypes.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              Исполнитель
              <select data-testid="full-employee" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
                <option value="">Не назначен</option>
                {employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.fullName}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              Оценка, мин
              <input
                data-testid="full-estimate"
                inputMode="numeric"
                value={estimateMin}
                onChange={(e) => setEstimateMin(e.target.value)}
                placeholder="480"
              />
            </label>
            <label className="form-field">
              Длительность, раб. дн.
              <input
                data-testid="full-duration"
                inputMode="numeric"
                value={requestedDays}
                onChange={(e) => setRequestedDays(e.target.value)}
                placeholder="2"
              />
            </label>
          </>
        )}

        {composite && (
          <>
            <label className="form-field">
              <span>
                Agreed deadline <span className="required-mark">*</span>
              </span>
              <input
                type="date"
                data-testid="full-deadline"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
                aria-required="true"
              />
            </label>
            <label className="form-field">
              Ведущий аналитик
              <select data-testid="full-lead" value={leadAnalystId} onChange={(e) => setLeadAnalystId(e.target.value)}>
                <option value="">Не назначен</option>
                {employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.fullName}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>

      <section className="create-children-section">
        <div className="create-section-head">
          <h3>Подзадачи</h3>
          <button type="button" className="btn" data-testid="full-add-child" onClick={addChild}>
            + Добавить подзадачу
          </button>
        </div>
        {children.length > 0 && (
          <div className="create-children" data-testid="full-children">
            {children.map((child, index) => (
              <div key={child.localId} className="create-child" data-testid={`full-child-${child.localId}`}>
                <div className="create-child-head">
                  <span>Подзадача {index + 1}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    data-testid={`full-child-remove-${child.localId}`}
                    onClick={() => removeChild(child.localId)}
                    aria-label={`Удалить подзадачу ${index + 1}`}
                  >
                    ×
                  </button>
                </div>
                <div className="create-child-grid">
                  <label className="form-field">
                    Название
                    <input
                      data-testid={`full-child-title-${child.localId}`}
                      value={child.title}
                      onChange={(e) => updateChild(child.localId, { title: e.target.value })}
                      placeholder="Название подзадачи"
                    />
                  </label>
                  <label className="form-field">
                    Ключ Jira
                    <input
                      data-testid={`full-child-key-${child.localId}`}
                      value={child.jiraKey}
                      onChange={(e) => updateChild(child.localId, { jiraKey: e.target.value })}
                      placeholder="TT-000"
                    />
                  </label>
                  <label className="form-field">
                    Тип работы
                    <select
                      data-testid={`full-child-worktype-${child.localId}`}
                      value={child.workTypeId}
                      onChange={(e) => updateChild(child.localId, { workTypeId: e.target.value })}
                    >
                      <option value="">Без типа</option>
                      {workTypes.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="form-field">
                    Исполнитель
                    <select
                      data-testid={`full-child-employee-${child.localId}`}
                      value={child.employeeId}
                      onChange={(e) => updateChild(child.localId, { employeeId: e.target.value })}
                    >
                      <option value="">Не назначен</option>
                      {employees.map((emp) => (
                        <option key={emp.id} value={emp.id}>
                          {emp.fullName}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="form-field">
                    Оценка, мин
                    <input
                      data-testid={`full-child-estimate-${child.localId}`}
                      inputMode="numeric"
                      value={child.estimateMin}
                      onChange={(e) => updateChild(child.localId, { estimateMin: e.target.value })}
                      placeholder="480"
                    />
                  </label>
                  <label className="form-field">
                    Длительность, раб. дн.
                    <input
                      data-testid={`full-child-duration-${child.localId}`}
                      inputMode="numeric"
                      value={child.requestedDays}
                      onChange={(e) => updateChild(child.localId, { requestedDays: e.target.value })}
                      placeholder="2"
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {composite && (
        <section className="create-edges-section">
          <h3>Связи между подзадачами</h3>
          {edges.length > 0 && (
            <ul className="create-edges-list">
              {edges.map((edge) => {
                const pred = children.find((c) => c.localId === edge.predecessorLocalId);
                const succ = children.find((c) => c.localId === edge.successorLocalId);
                return (
                  <li
                    key={`${edge.predecessorLocalId}-${edge.successorLocalId}`}
                    data-testid={`full-edge-${edge.predecessorLocalId}-${edge.successorLocalId}`}
                  >
                    <span>
                      {pred?.title || edge.predecessorLocalId} → {succ?.title || edge.successorLocalId}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      data-testid={`full-edge-remove-${edge.predecessorLocalId}-${edge.successorLocalId}`}
                      onClick={() => removeEdge(edge)}
                      aria-label="Удалить связь"
                    >
                      ×
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="create-edge-row">
            <select
              data-testid="full-edge-pred"
              value={edgePred}
              onChange={(e) => setEdgePred(e.target.value)}
              aria-label="Предшественник"
            >
              <option value="">Предшественник</option>
              {children.map((c, index) => (
                <option key={c.localId} value={c.localId}>
                  {c.title.trim() || `Подзадача ${index + 1}`}
                </option>
              ))}
            </select>
            <select
              data-testid="full-edge-succ"
              value={edgeSucc}
              onChange={(e) => setEdgeSucc(e.target.value)}
              aria-label="Преемник"
            >
              <option value="">Преемник</option>
              {children.map((c, index) => (
                <option key={c.localId} value={c.localId}>
                  {c.title.trim() || `Подзадача ${index + 1}`}
                </option>
              ))}
            </select>
            <button type="button" className="btn" data-testid="full-edge-add" onClick={addEdge}>
              Добавить связь
            </button>
          </div>
        </section>
      )}

      {error ? (
        <p className="form-error" role="alert" data-testid="full-error">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" data-testid="full-submit" disabled={busy}>
          Создать
        </button>
        <button type="button" className="btn" data-testid="full-cancel" onClick={onCancel} disabled={busy}>
          Отмена
        </button>
      </div>
    </form>
  );
}
