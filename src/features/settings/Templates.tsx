/** Templates editor in settings: rows, repeats and local-ID edges (T11). */
import { useMemo, useState } from 'react';
import type { Workspace } from '../../domain/model';
import { OperationGate } from '../../application/store';
import type { DispatchCommand } from '../team/EmployeeForm';

export interface TemplatesProps {
  ws: Workspace;
  dispatch: DispatchCommand;
}

const DEFAULT_WORK_TYPE = '';

export function Templates({ ws, dispatch }: TemplatesProps) {
  const active = useMemo(() => ws.templates.filter((t) => !t.archivedAt), [ws.templates]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [preferNewest, setPreferNewest] = useState(false);
  const selected =
    active.find((t) => t.id === selectedId) ??
    (preferNewest && active.length > 0 ? active[active.length - 1] : active[0]) ??
    null;
  const rows = useMemo(
    () =>
      selected
        ? ws.templateRows.filter((r) => r.templateId === selected.id).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
        : [],
    [ws.templateRows, selected],
  );
  const edges = useMemo(() => (selected ? ws.templateEdges.filter((e) => e.templateId === selected.id) : []), [ws.templateEdges, selected]);

  const [newName, setNewName] = useState('');
  const [rowTitle, setRowTitle] = useState('');
  const [rowWorkType, setRowWorkType] = useState(DEFAULT_WORK_TYPE);
  const [rowDuration, setRowDuration] = useState('');
  const [rowEstimate, setRowEstimate] = useState('');
  const [predRowId, setPredRowId] = useState('');
  const [succRowId, setSuccRowId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [gate] = useState(() => new OperationGate());

  const run = async (command: Parameters<DispatchCommand>[0]): Promise<boolean> => {
    const operationId = gate.begin(JSON.stringify(command));
    const res = await dispatch(command, { context: { operationId } });
    if (!res.ok) {
      gate.failed(operationId, res.error.code);
      setError(res.error.message);
      return false;
    }
    gate.done(operationId);
    setError(null);
    return true;
  };

  const parseOptionalInt = (value: string): number | null | 'bad' => {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    if (!Number.isInteger(n)) return 'bad';
    return n;
  };

  const createTemplate = async () => {
    const name = newName.trim();
    if (!name) {
      setError('Название шаблона не может быть пустым');
      return;
    }
    if (await run({ type: 'createTemplate', name })) {
      setNewName('');
      setSelectedId(null);
      setPreferNewest(true);
    }
  };

  const addRow = async () => {
    if (!selected) return;
    const title = rowTitle.trim();
    if (!title) {
      setError('Название строки не может быть пустым');
      return;
    }
    const durationDays = parseOptionalInt(rowDuration);
    const estimateMin = parseOptionalInt(rowEstimate);
    if (durationDays === 'bad' || estimateMin === 'bad') {
      setError('Длительность и оценка должны быть целыми числами');
      return;
    }
    const ok = await run({
      type: 'addTemplateRow',
      templateId: selected.id,
      title,
      workTypeId: rowWorkType || null,
      durationDays,
      estimateMin,
    });
    if (ok) {
      setRowTitle('');
      setRowDuration('');
      setRowEstimate('');
    }
  };

  const repeatRow = async (rowId: string) => {
    if (!selected) return;
    const row = rows.find((r) => r.id === rowId);
    if (!row) return;
    await run({
      type: 'addTemplateRow',
      templateId: selected.id,
      title: row.title,
      workTypeId: row.workTypeId,
      durationDays: row.durationDays,
      estimateMin: row.estimateMin,
    });
  };

  const removeRow = async (rowId: string) => {
    if (!selected) return;
    await run({ type: 'removeTemplateRow', templateId: selected.id, rowId });
    if (predRowId === rowId) setPredRowId('');
    if (succRowId === rowId) setSuccRowId('');
  };

  const addEdge = async () => {
    if (!selected) return;
    if (!predRowId || !succRowId) {
      setError('Выберите предшественника и преемника');
      return;
    }
    if (await run({ type: 'addTemplateEdge', templateId: selected.id, predecessorRowId: predRowId, successorRowId: succRowId })) {
      setSuccRowId('');
    }
  };

  return (
    <section className="panel templates-screen" data-testid="templates-screen">
      <h2>Шаблоны декомпозиции</h2>
      <p className="muted">Изменения шаблона сохраняются локально и не меняют уже созданные задачи.</p>
      {error ? (
        <p className="form-error" role="alert" data-testid="templates-error">
          {error}
        </p>
      ) : null}
      <div className="templates-layout">
        <div className="templates-list">
          <div className="templates-list-title">Шаблоны</div>
          <ul>
            {active.map((t) => (
              <li key={t.id} data-testid={`template-item-${t.id}`} aria-current={selected?.id === t.id ? 'true' : undefined}>
                <button
                  type="button"
                  data-testid={`template-select-${t.id}`}
                  onClick={() => {
                    setSelectedId(t.id);
                    setPreferNewest(false);
                  }}
                >
                  {t.name}
                </button>
              </li>
            ))}
          </ul>
          {active.length === 0 ? (
            <p className="muted" data-testid="templates-empty">
              Шаблонов пока нет.
            </p>
          ) : null}
          <div className="templates-new">
            <input
              data-testid="new-template-name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Название шаблона"
            />
            <button type="button" className="btn btn-primary" data-testid="create-template" onClick={() => void createTemplate()}>
              Создать шаблон
            </button>
          </div>
        </div>

        {selected ? (
          <div className="template-editor" data-testid={`template-editor-${selected.id}`}>
            <h2>Параметры шаблона</h2>
            <div className="template-fields">
            <label className="template-field">
              Название
              <input
                key={`${selected.id}-${selected.name}`}
                data-testid={`template-name-${selected.id}`}
                defaultValue={selected.name}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== selected.name) void run({ type: 'setField', entity: 'template', id: selected.id, field: 'name', value: v });
                }}
              />
            </label>
            <label className="template-field">
              Описание
              <input
                key={`${selected.id}-${selected.name}-desc`}
                data-testid={`template-description-${selected.id}`}
                defaultValue={selected.description ?? ''}
                placeholder="Необязательно"
                onBlur={(e) => {
                  const v = e.target.value;
                  if (v !== (selected.description ?? '')) {
                    void run({ type: 'setField', entity: 'template', id: selected.id, field: 'description', value: v || null });
                  }
                }}
              />
            </label>
            </div>

            <section className="template-section">
            <h3>Строки шаблона <span className="template-count">{rows.length}</span></h3>
            <ul className="template-items" data-testid="template-rows">
              {rows.map((row) => (
                <li key={row.id} data-testid={`template-row-${row.id}`}>
                  <div className="template-item-main"><strong>{row.title}</strong>
                  <span className="muted">
                    {row.durationDays ? `${row.durationDays} дн.` : 'без длительности'}
                    {row.estimateMin !== null ? ` · ${Math.round((row.estimateMin / 60) * 10) / 10} ч` : ''}
                  </span></div>
                  <div className="template-item-actions"><button type="button" className="btn btn-ghost" data-testid={`row-repeat-${row.id}`} onClick={() => void repeatRow(row.id)}>
                    Повторить
                  </button>
                  <button type="button" className="btn btn-ghost" data-testid={`row-remove-${row.id}`} onClick={() => void removeRow(row.id)}>
                    Удалить
                  </button></div>
                </li>
              ))}
            </ul>
            <div className="template-add-box">
              <h4>Добавить строку</h4>
              <div className="template-row-fields">
              <label className="template-field">Название работы
              <input
                data-testid="new-row-title"
                value={rowTitle}
                onChange={(e) => setRowTitle(e.target.value)}
                placeholder="Название работы"
              />
              </label>
              <label className="template-field">Тип работы
              <select data-testid="new-row-worktype" value={rowWorkType} onChange={(e) => setRowWorkType(e.target.value)}>
                <option value="">Без типа</option>
                {ws.workTypes
                  .filter((w) => !w.archivedAt)
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
              </select>
              </label>
              <label className="template-field">Длительность, дн.
              <input
                data-testid="new-row-duration"
                value={rowDuration}
                onChange={(e) => setRowDuration(e.target.value)}
                placeholder="—"
              />
              </label>
              <label className="template-field">Оценка, мин
              <input
                data-testid="new-row-estimate"
                value={rowEstimate}
                onChange={(e) => setRowEstimate(e.target.value)}
                placeholder="—"
              />
              </label>
              </div>
              <div className="template-add-actions"><button type="button" className="btn btn-primary" data-testid="add-row" onClick={() => void addRow()}>
                Добавить строку
              </button></div>
            </div>
            </section>

            <section className="template-section">
            <h3>Связи строк <span className="template-count">{edges.length}</span></h3>
            <ul className="template-items" data-testid="template-edges">
              {edges.map((edge) => {
                const pred = rows.find((r) => r.id === edge.predecessorRowId);
                const succ = rows.find((r) => r.id === edge.successorRowId);
                return (
                  <li key={`${edge.predecessorRowId}-${edge.successorRowId}`} data-testid={`template-edge-${edge.predecessorRowId}-${edge.successorRowId}`}>
                    <span>
                      {pred?.title ?? edge.predecessorRowId} → {succ?.title ?? edge.successorRowId}
                    </span>{' '}
                    <button
                      type="button"
                      className="btn btn-ghost"
                      data-testid={`edge-remove-${edge.predecessorRowId}-${edge.successorRowId}`}
                      onClick={() =>
                        void run({
                          type: 'removeTemplateEdge',
                          templateId: selected.id,
                          predecessorRowId: edge.predecessorRowId,
                          successorRowId: edge.successorRowId,
                        })
                      }
                    >
                      Удалить связь
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="template-add-box">
              <h4>Добавить связь</h4>
              <div className="template-edge-fields">
              <label className="template-field">Предшественник
              <select data-testid="edge-pred" value={predRowId} onChange={(e) => setPredRowId(e.target.value)}>
                <option value="">Выберите строку</option>
                {rows.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </select>
              </label>
              <span className="template-edge-arrow" aria-hidden="true">→</span>
              <label className="template-field">Преемник
              <select data-testid="edge-succ" value={succRowId} onChange={(e) => setSuccRowId(e.target.value)}>
                <option value="">Выберите строку</option>
                {rows.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </select>
              </label>
              <button type="button" className="btn btn-primary" data-testid="add-edge" onClick={() => void addEdge()}>
                Добавить связь
              </button>
              </div>
            </div>
            </section>

            <div className="template-delete-actions">
              <button
                type="button"
                className="btn template-delete"
                data-testid={`template-delete-${selected.id}`}
                onClick={() => void run({ type: 'deleteTemplate', templateId: selected.id })}
              >
                Удалить шаблон
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
