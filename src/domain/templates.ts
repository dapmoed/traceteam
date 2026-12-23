/** Templates: instantiation copies values and keeps local row IDs (T11). */
import type { Context, DateOnly, ID, Template, TemplateEdge, TemplateRow } from './model.ts';
import { isDateOnly } from './model.ts';

export interface TaskTreeDraftRow {
  localId: ID;
  title: string;
  workTypeId: ID | null;
  durationDays: number | null;
  estimateMin: number | null;
}

export interface TaskTreeDraftEdge {
  predecessorLocalId: ID;
  successorLocalId: ID;
}

export interface TaskTreeDraft {
  title: string;
  description: string | null;
  deadline: DateOnly | null;
  leadAnalystId: ID | null;
  rows: TaskTreeDraftRow[];
  edges: TaskTreeDraftEdge[];
}

export class TemplateError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'TemplateError';
    this.code = code;
  }
}

export function templateRowsOf(rows: TemplateRow[], templateId: ID): TemplateRow[] {
  return rows.filter((r) => r.templateId === templateId).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
}

export function templateEdgesOf(edges: TemplateEdge[], templateId: ID): TemplateEdge[] {
  return edges.filter((e) => e.templateId === templateId);
}

function reaches(edges: TaskTreeDraftEdge[], from: ID, target: ID): boolean {
  const stack = [from];
  const seen = new Set<ID>();
  while (stack.length > 0) {
    const cur = stack.pop() as ID;
    if (cur === target) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const e of edges) {
      if (e.predecessorLocalId === cur) stack.push(e.successorLocalId);
    }
  }
  return false;
}

/** Validates a new dependency edge inside a template draft (no self-loop, no duplicate, no cycle). */
export function validateDraftEdge(rows: TaskTreeDraftRow[], edges: TaskTreeDraftEdge[], edge: TaskTreeDraftEdge): string | null {
  if (edge.predecessorLocalId === edge.successorLocalId) return 'Строка не может зависеть от себя';
  const ids = new Set(rows.map((r) => r.localId));
  if (!ids.has(edge.predecessorLocalId) || !ids.has(edge.successorLocalId)) return 'Строка шаблона не найдена';
  if (edges.some((e) => e.predecessorLocalId === edge.predecessorLocalId && e.successorLocalId === edge.successorLocalId)) {
    return 'Связь уже существует';
  }
  if (reaches(edges, edge.successorLocalId, edge.predecessorLocalId)) return 'Связь создаёт цикл в шаблоне';
  return null;
}

/**
 * Turns a template into a form draft. Values (title, work type, duration, estimate)
 * are copied, so later edits or deletion of the template never change existing work.
 * The deadline stays empty until the user enters the Agreed deadline.
 */
export function instantiate(template: Template, rows: TemplateRow[], edges: TemplateEdge[], ctx: Context): TaskTreeDraft {
  if (template.archivedAt) throw new TemplateError('TEMPLATE_ARCHIVED', 'Шаблон в архиве');
  const sorted = templateRowsOf(rows, template.id);
  const localIds = new Map<ID, ID>();
  sorted.forEach((row, i) => {
    localIds.set(row.id, ctx.newIds[i] ?? `${ctx.operationId}-tplrow-${i}`);
  });
  const draftRows: TaskTreeDraftRow[] = sorted.map((row) => ({
    localId: localIds.get(row.id) as ID,
    title: row.title,
    workTypeId: row.workTypeId,
    durationDays: row.durationDays,
    estimateMin: row.estimateMin,
  }));
  const draftEdges: TaskTreeDraftEdge[] = [];
  for (const edge of templateEdgesOf(edges, template.id)) {
    const predecessorLocalId = localIds.get(edge.predecessorRowId);
    const successorLocalId = localIds.get(edge.successorRowId);
    if (!predecessorLocalId || !successorLocalId) continue;
    const candidate = { predecessorLocalId, successorLocalId };
    if (validateDraftEdge(draftRows, draftEdges, candidate) !== null) {
      throw new TemplateError('TEMPLATE_EDGE_INVALID', 'Связи шаблона содержат цикл или самоссылку');
    }
    draftEdges.push(candidate);
  }
  return {
    title: template.name,
    description: template.description,
    deadline: null,
    leadAnalystId: null,
    rows: draftRows,
    edges: draftEdges,
  };
}

/** Creates a duplicate row with copied values and a fresh local ID (repeat type). */
export function repeatRow(row: TaskTreeDraftRow, localId: ID): TaskTreeDraftRow {
  return { ...row, localId };
}

/** Confirms the Agreed deadline on a draft before creation. */
export function setDraftDeadline(draft: TaskTreeDraft, deadline: DateOnly | null): TaskTreeDraft {
  if (deadline !== null && !isDateOnly(deadline)) {
    throw new TemplateError('VALIDATION_ERROR', 'Некорректная дата Agreed deadline');
  }
  return { ...draft, deadline };
}

/** Removal of a row also removes its incident edges. */
export function removeDraftRow(draft: TaskTreeDraft, localId: ID): TaskTreeDraft {
  return {
    ...draft,
    rows: draft.rows.filter((r) => r.localId !== localId),
    edges: draft.edges.filter((e) => e.predecessorLocalId !== localId && e.successorLocalId !== localId),
  };
}

/** Draft values are copied, so editing the template afterwards does not change the draft. */
export function cloneDraft(draft: TaskTreeDraft): TaskTreeDraft {
  return {
    ...draft,
    rows: draft.rows.map((r) => ({ ...r })),
    edges: draft.edges.map((e) => ({ ...e })),
  };
}
