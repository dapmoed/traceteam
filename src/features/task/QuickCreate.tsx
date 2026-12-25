/** Quick task creation: title, optional Jira key and template (T20). */
import { useMemo, useState, type FormEvent } from 'react';
import type { Context, Workspace } from '../../domain/model';
import { isDateOnly } from '../../domain/model';
import { instantiate } from '../../domain/templates';
import type { Command, Result } from '../../application/contracts';
import { OperationGate, type DispatchOptions } from '../../application/store';
import './create.css';

export type CreateDispatch = (command: Command, options?: DispatchOptions) => Promise<Result<{ rev: number }>>;

export interface QuickCreateProps {
  ws: Workspace;
  dispatch: CreateDispatch;
  onCreated?: () => void;
  onCancel?: () => void;
  onSwitchToFull?: () => void;
}

let draftSeq = 0;

export function draftContext(ws: Workspace): Context {
  draftSeq += 1;
  return {
    now: new Date().toISOString(),
    today: ws.asOfDay,
    operationId: `ui-draft-${draftSeq}`,
    meetingId: null,
    newIds: [],
  };
}

export function QuickCreate({ ws, dispatch, onCreated, onCancel, onSwitchToFull }: QuickCreateProps) {
  const templates = useMemo(() => ws.templates.filter((t) => !t.archivedAt), [ws.templates]);
  const [title, setTitle] = useState('');
  const [jiraKey, setJiraKey] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [deadline, setDeadline] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [gate] = useState(() => new OperationGate());

  const selectedTemplate = templates.find((t) => t.id === templateId) ?? null;
  const templateRowCount = useMemo(
    () => (selectedTemplate ? ws.templateRows.filter((r) => r.templateId === selectedTemplate.id).length : 0),
    [ws.templateRows, selectedTemplate],
  );
  const compositeTemplate = Boolean(selectedTemplate && templateRowCount > 0);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('Название не может быть пустым');
      return;
    }
    let command: Command;
    if (compositeTemplate && selectedTemplate) {
      if (!deadline.trim()) {
        setError('Укажите согласованный срок');
        return;
      }
      if (!isDateOnly(deadline.trim())) {
        setError('Некорректная дата Agreed deadline');
        return;
      }
      try {
        const draft = instantiate(selectedTemplate, ws.templateRows, ws.templateEdges, draftContext(ws));
        const indexByLocalId = new Map(draft.rows.map((r, i) => [r.localId, i]));
        const dependencies = draft.edges
          .map((edge) => ({
            predecessorIndex: indexByLocalId.get(edge.predecessorLocalId),
            successorIndex: indexByLocalId.get(edge.successorLocalId),
          }))
          .filter(
            (edge): edge is { predecessorIndex: number; successorIndex: number } =>
              edge.predecessorIndex !== undefined && edge.successorIndex !== undefined,
          );
        command = {
          type: 'createTaskTree',
          input: {
            title: cleanTitle,
            jiraKey: jiraKey.trim() || null,
            description: draft.description,
            deadline: deadline.trim(),
            children: draft.rows.map((row) => ({
              title: row.title,
              workTypeId: row.workTypeId,
              estimateMin: row.estimateMin,
              requestedDays: row.durationDays,
            })),
            dependencies,
          },
        };
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Не удалось применить шаблон');
        return;
      }
    } else {
      command = {
        type: 'createTaskTree',
        input: {
          title: cleanTitle,
          jiraKey: jiraKey.trim() || null,
          description: selectedTemplate?.description ?? null,
        },
      };
    }
    setBusy(true);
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
    <form className="create-form" data-testid="quick-create" noValidate onSubmit={(e) => void submit(e)}>
      <p className="form-hint">
        Самостоятельной атомарной задаче достаточно названия. Шаблон создаёт составную задачу с подзадачами.
      </p>
      <div className="form-grid">
        <label className="form-field form-field-wide">
          Название
          <input
            data-testid="quick-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Например, подготовить договор"
            autoComplete="off"
          />
        </label>
        <label className="form-field">
          Ключ Jira
          <input
            data-testid="quick-jira"
            value={jiraKey}
            onChange={(e) => setJiraKey(e.target.value)}
            placeholder="TT-000"
            autoComplete="off"
          />
        </label>
        <label className="form-field">
          Шаблон
          <select
            data-testid="quick-template"
            value={templateId}
            onChange={(e) => {
              setTemplateId(e.target.value);
              setError(null);
            }}
          >
            <option value="">Без шаблона</option>
            {templates.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>
                {tpl.name}
              </option>
            ))}
          </select>
        </label>
        {compositeTemplate && (
          <label className="form-field form-field-wide">
            <span>
              Agreed deadline <span className="required-mark">*</span>
            </span>
            <input
              type="date"
              data-testid="quick-deadline"
              value={deadline}
              onChange={(e) => setDeadline(e.target.value)}
              aria-required="true"
            />
          </label>
        )}
      </div>
      {error ? (
        <p className="form-error" role="alert" data-testid="quick-error">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" data-testid="quick-submit" disabled={busy}>
          Создать
        </button>
        <button type="button" className="btn" data-testid="quick-cancel" onClick={onCancel} disabled={busy}>
          Отмена
        </button>
        {onSwitchToFull ? (
          <button type="button" className="btn btn-ghost" data-testid="quick-to-full" onClick={onSwitchToFull}>
            Полная карточка
          </button>
        ) : null}
      </div>
    </form>
  );
}
