/** Registry tree query, task facts, details siblings and CSV export (T22). Pure domain, no DOM. */
import type {
  Atomic,
  AtomicStatus,
  Cycle,
  DateOnly,
  Employee,
  ID,
  Period,
  Role,
  Task,
  TaskKind,
  WorkType,
  Workspace,
} from './model';
import { formatRu, sortPeriods } from './model';
import { parentSummaries, parentSummary, type StatusSummary } from './status';

export type RegisterSortKey =
  | 'order'
  | 'key'
  | 'title'
  | 'type'
  | 'owner'
  | 'status'
  | 'estimate'
  | 'start'
  | 'end'
  | 'progress';

export type RegisterSortDir = 'asc' | 'desc';

export interface RegisterSort {
  key: RegisterSortKey;
  dir: RegisterSortDir;
}

export interface RegisterFilters {
  employeeId: ID | null;
  roleId: ID | null;
  workTypeId: ID | null;
  status: AtomicStatus | null;
}

export interface RegisterQuery {
  search?: string;
  filters?: Partial<RegisterFilters> | null;
  sort?: Partial<RegisterSort> | null;
  collapsed?: Iterable<string> | null;
}

export interface TaskFacts {
  taskId: ID;
  task: Task;
  parentTask: Task | null;
  title: string;
  description: string | null;
  jiraKey: string | null;
  kind: TaskKind;
  workTypeId: ID | null;
  workTypeName: string | null;
  employeeId: ID | null;
  employeeName: string | null;
  roleId: ID | null;
  roleName: string | null;
  leadAnalystId: ID | null;
  leadAnalystName: string | null;
  cycleId: ID | null;
  cycleClosedOn: DateOnly | null;
  periods: Period[];
  firstPlan: Period[] | null;
  workDays: number | null;
  status: AtomicStatus;
  closedCount: number;
  totalCount: number;
  percent: number;
  estimateMin: number | null;
  start: DateOnly | null;
  end: DateOnly | null;
  deadline: DateOnly | null;
  initialDeadline: DateOnly | null;
}

export interface TreeRow extends TaskFacts {
  depth: 0 | 1;
  row: number;
  isParent: boolean;
  hasChildren: boolean;
  expanded: boolean;
  context: boolean;
}

export interface RegisterSubtaskRow {
  taskId: ID;
  title: string;
  status: AtomicStatus;
  employeeName: string | null;
  jiraKey: string | null;
}

export interface RegisterSubtaskGroup {
  groupId: ID;
  parentLabel: string;
  rows: RegisterSubtaskRow[];
  summary: StatusSummary;
}

const STATUS_VALUES: readonly AtomicStatus[] = ['open', 'active', 'paused', 'closed'];
const STATUS_RANK: Record<AtomicStatus, number> = { open: 0, active: 1, paused: 2, closed: 3 };
const SORT_KEYS: readonly RegisterSortKey[] = [
  'order',
  'key',
  'title',
  'type',
  'owner',
  'status',
  'estimate',
  'start',
  'end',
  'progress',
];

function validSortKey(value: unknown): value is RegisterSortKey {
  return typeof value === 'string' && (SORT_KEYS as readonly string[]).includes(value);
}

function optionalId(value: unknown): ID | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export function normalizeFilters(filters?: Partial<RegisterFilters> | null): RegisterFilters {
  const raw = filters ?? {};
  const status =
    typeof raw.status === 'string' && (STATUS_VALUES as readonly string[]).includes(raw.status)
      ? (raw.status as AtomicStatus)
      : null;
  return {
    employeeId: optionalId(raw.employeeId),
    roleId: optionalId(raw.roleId),
    workTypeId: optionalId(raw.workTypeId),
    status,
  };
}

export function hasActiveFilters(filters?: Partial<RegisterFilters> | null): boolean {
  const normalized = normalizeFilters(filters);
  return Boolean(
    normalized.employeeId || normalized.roleId || normalized.workTypeId || normalized.status,
  );
}

/** Current (latest) cycle of an atomic work, including a closed history cycle. */
export function currentCycleOf(ws: Workspace, atomic: Atomic): Cycle | null {
  if (atomic.latestCycleId) {
    const found = ws.cycles.find((c) => c.id === atomic.latestCycleId && c.taskId === atomic.taskId);
    if (found) return found;
  }
  const list = ws.cycles.filter((c) => c.taskId === atomic.taskId).sort((a, b) => b.sequence - a.sequence);
  return list[0] ?? null;
}

interface Resolver {
  facts(task: Task): TaskFacts;
  taskById: Map<ID, Task>;
  employeeById: Map<ID, Employee>;
  childrenByParent: Map<ID, Task[]>;
  visibleTasks: Task[];
  rootTasks: Task[];
}

function makeResolver(ws: Workspace): Resolver {
  const taskById = new Map<ID, Task>(ws.tasks.map((t) => [t.id, t]));
  const atomicById = new Map<ID, Atomic>(ws.atomics.map((a) => [a.taskId, a]));
  const employeeById = new Map<ID, Employee>(ws.employees.map((e) => [e.id, e]));
  const roleById = new Map<ID, Role>(ws.roles.map((r) => [r.id, r]));
  const workTypeById = new Map<ID, WorkType>(ws.workTypes.map((w) => [w.id, w]));
  const cycleById = new Map<ID, Cycle>(ws.cycles.map((c) => [c.id, c]));
  const cyclesByTask = new Map<ID, Cycle[]>();
  for (const cycle of ws.cycles) {
    const list = cyclesByTask.get(cycle.taskId);
    if (list) list.push(cycle);
    else cyclesByTask.set(cycle.taskId, [cycle]);
  }
  for (const list of cyclesByTask.values()) list.sort((a, b) => b.sequence - a.sequence);
  const compositeByTask = new Map(ws.composites.map((c) => [c.taskId, c]));
  const summaries = parentSummaries(ws);

  const currentCycleFor = (atomic: Atomic): Cycle | null => {
    if (atomic.latestCycleId) {
      const latest = cycleById.get(atomic.latestCycleId);
      if (latest && latest.taskId === atomic.taskId) return latest;
    }
    return cyclesByTask.get(atomic.taskId)?.[0] ?? null;
  };

  const visibleTasks = ws.tasks.filter((t) => !t.trashGroupId);
  const childrenByParent = new Map<ID, Task[]>();
  const rootTasks: Task[] = [];
  for (const task of visibleTasks) {
    const parent = task.parentId ? taskById.get(task.parentId) : null;
    if (parent && parent.kind === 'composite' && !parent.trashGroupId) {
      const list = childrenByParent.get(parent.id);
      if (list) list.push(task);
      else childrenByParent.set(parent.id, [task]);
    } else {
      rootTasks.push(task);
    }
  }

  const factCache = new Map<ID, TaskFacts>();
  const facts = (task: Task): TaskFacts => {
    const cached = factCache.get(task.id);
    if (cached) return cached;
    const parentCandidate = task.parentId ? taskById.get(task.parentId) ?? null : null;
    const parentTask =
      parentCandidate && parentCandidate.kind === 'composite' && !parentCandidate.trashGroupId
        ? parentCandidate
        : null;
    const base = {
      taskId: task.id,
      task,
      parentTask,
      title: task.title,
      description: task.description,
      jiraKey: task.jiraKey,
      kind: task.kind,
    };
    let computed: TaskFacts;
    if (task.kind === 'composite') {
      const comp = compositeByTask.get(task.id) ?? null;
      const summary = summaries.get(task.id) ?? { status: 'open' as AtomicStatus, closed: 0, total: 0, percent: 0 };
      let estimateSum = 0;
      let hasEstimate = false;
      let start: DateOnly | null = null;
      let end: DateOnly | null = null;
      let workDaysSum = 0;
      let hasWorkDays = false;
      let firstStart: DateOnly | null = null;
      let firstEnd: DateOnly | null = null;
      for (const child of childrenByParent.get(task.id) ?? []) {
        const atomic = atomicById.get(child.id);
        if (!atomic) continue;
        const cycle = currentCycleFor(atomic);
        if (cycle) {
          if (cycle.estimateMin !== null) {
            estimateSum += cycle.estimateMin;
            hasEstimate = true;
          }
          for (const p of cycle.periods) {
            if (!start || p.start < start) start = p.start;
            if (!end || p.end > end) end = p.end;
            workDaysSum += p.workDays;
            hasWorkDays = true;
          }
        }
        for (const p of atomic.firstPlan ?? []) {
          if (!firstStart || p.start < firstStart) firstStart = p.start;
          if (!firstEnd || p.end > firstEnd) firstEnd = p.end;
        }
      }
      const lead = comp?.leadAnalystId ? employeeById.get(comp.leadAnalystId) ?? null : null;
      const firstPlan: Period[] | null =
        firstStart && firstEnd
          ? [{ id: `${task.id}-first-plan`, start: firstStart, end: firstEnd, workDays: 0, gapBefore: 0 }]
          : null;
      computed = {
        ...base,
        workTypeId: null,
        workTypeName: null,
        employeeId: null,
        employeeName: null,
        roleId: null,
        roleName: null,
        leadAnalystId: comp?.leadAnalystId ?? null,
        leadAnalystName: lead?.fullName ?? null,
        cycleId: null,
        cycleClosedOn: null,
        periods: [],
        firstPlan,
        workDays: hasWorkDays ? workDaysSum : null,
        status: summary.status,
        closedCount: summary.closed,
        totalCount: summary.total,
        percent: summary.percent,
        estimateMin: hasEstimate ? estimateSum : null,
        start,
        end,
        deadline: comp?.deadline ?? null,
        initialDeadline: comp?.initialDeadline ?? null,
      };
    } else {
      const atomic = atomicById.get(task.id) ?? null;
      const cycle = atomic ? currentCycleFor(atomic) : null;
      const periods = sortPeriods(cycle?.periods ?? []);
      const firstPlan = atomic?.firstPlan ? sortPeriods(atomic.firstPlan) : null;
      const workType = atomic?.workTypeId ? workTypeById.get(atomic.workTypeId) ?? null : null;
      const employee = cycle?.employeeId ? employeeById.get(cycle.employeeId) ?? null : null;
      const role = employee ? roleById.get(employee.roleId) ?? null : null;
      const parentComp = parentTask ? compositeByTask.get(parentTask.id) ?? null : null;
      const status = atomic?.status ?? 'open';
      const totalWorkDays = periods.reduce((sum, p) => sum + p.workDays, 0);
      computed = {
        ...base,
        workTypeId: atomic?.workTypeId ?? null,
        workTypeName: workType?.name ?? null,
        employeeId: cycle?.employeeId ?? null,
        employeeName: employee?.fullName ?? null,
        roleId: employee?.roleId ?? null,
        roleName: role?.name ?? null,
        leadAnalystId: null,
        leadAnalystName: null,
        cycleId: cycle?.id ?? null,
        cycleClosedOn: cycle?.closedOn ?? null,
        periods,
        firstPlan,
        workDays: periods.length > 0 ? totalWorkDays : cycle?.requestedDays ?? null,
        status,
        closedCount: status === 'closed' ? 1 : 0,
        totalCount: 1,
        percent: status === 'closed' ? 100 : 0,
        estimateMin: cycle?.estimateMin ?? null,
        start: periods[0]?.start ?? null,
        end: periods.length > 0 ? periods[periods.length - 1].end : null,
        deadline: parentComp?.deadline ?? null,
        initialDeadline: parentComp?.initialDeadline ?? null,
      };
    }
    factCache.set(task.id, computed);
    return computed;
  };

  return { facts, taskById, employeeById, childrenByParent, visibleTasks, rootTasks };
}

/** Computed facts for one task (details panel, tests). */
export function taskFacts(ws: Workspace, task: Task): TaskFacts {
  return makeResolver(ws).facts(task);
}

interface Candidate {
  task: Task;
  facts: TaskFacts;
  context: boolean;
  children: Task[];
}

function compareNullable<T>(a: T | null, b: T | null, cmp: (x: T, y: T) => number, dir: RegisterSortDir): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const c = cmp(a, b);
  return dir === 'desc' ? -c : c;
}

function tieBreak(a: Task, b: Task, sourceIndex: Map<ID, number>): number {
  const pos = a.position - b.position;
  if (pos !== 0) return pos;
  return (sourceIndex.get(a.id) ?? 0) - (sourceIndex.get(b.id) ?? 0);
}

function compareFacts(
  fa: TaskFacts,
  fb: TaskFacts,
  key: RegisterSortKey,
  dir: RegisterSortDir,
  sourceIndex: Map<ID, number>,
): number {
  if (key === 'order') return tieBreak(fa.task, fb.task, sourceIndex);
  let primary = 0;
  switch (key) {
    case 'key':
      primary = compareNullable(
        fa.jiraKey || null,
        fb.jiraKey || null,
        (a, b) => a.localeCompare(b, 'ru', { numeric: true, sensitivity: 'base' }),
        dir,
      );
      break;
    case 'title':
      primary = compareNullable(
        fa.title || null,
        fb.title || null,
        (a, b) => a.localeCompare(b, 'ru'),
        dir,
      );
      break;
    case 'type':
      primary = compareNullable(
        fa.workTypeName || null,
        fb.workTypeName || null,
        (a, b) => a.localeCompare(b, 'ru'),
        dir,
      );
      break;
    case 'owner':
      primary = compareNullable(
        fa.employeeName || null,
        fb.employeeName || null,
        (a, b) => a.localeCompare(b, 'ru'),
        dir,
      );
      break;
    case 'status':
      primary = compareNullable(fa.status, fb.status, (a, b) => STATUS_RANK[a] - STATUS_RANK[b], dir);
      break;
    case 'estimate':
      primary = compareNullable(fa.estimateMin, fb.estimateMin, (a, b) => a - b, dir);
      break;
    case 'start':
      primary = compareNullable(fa.start, fb.start, (a, b) => (a < b ? -1 : a > b ? 1 : 0), dir);
      break;
    case 'end':
      primary = compareNullable(fa.end, fb.end, (a, b) => (a < b ? -1 : a > b ? 1 : 0), dir);
      break;
    case 'progress':
      primary = compareNullable(fa.percent, fb.percent, (a, b) => a - b, dir);
      break;
    default:
      primary = 0;
      break;
  }
  return primary !== 0 ? primary : tieBreak(fa.task, fb.task, sourceIndex);
}

/**
 * Build the registry tree for the query. Filters/search keep a parent as context when a child matches,
 * sorting is stable inside each level and never separates children from their branch; deleted tasks are excluded.
 */
export function queryTree(ws: Workspace, query: RegisterQuery = {}): TreeRow[] {
  const resolve = makeResolver(ws);
  const filters = normalizeFilters(query.filters);
  const search = (query.search ?? '').trim().toLowerCase();
  const sortKey: RegisterSortKey = validSortKey(query.sort?.key) ? query.sort!.key! : 'order';
  const sortDir: RegisterSortDir = query.sort?.dir === 'desc' ? 'desc' : 'asc';
  const collapsedSet = new Set<string>();
  if (query.collapsed) {
    for (const id of query.collapsed) collapsedSet.add(id);
  }
  const filtering = search !== '' || hasActiveFilters(filters);

  const matchesSearch = (task: Task): boolean => {
    if (search === '') return true;
    const haystack = [task.jiraKey ?? '', task.title, task.description ?? ''];
    return haystack.some((value) => value.toLowerCase().includes(search));
  };

  const matchesFilter = (task: Task): boolean => {
    const f = resolve.facts(task);
    if (filters.employeeId) {
      if (f.kind === 'composite') {
        if (f.leadAnalystId !== filters.employeeId) return false;
      } else if (f.employeeId !== filters.employeeId) {
        return false;
      }
    }
    if (filters.roleId) {
      if (f.kind === 'composite') {
        const lead = f.leadAnalystId ? resolve.employeeById.get(f.leadAnalystId) ?? null : null;
        if (!lead || lead.roleId !== filters.roleId) return false;
      } else if (f.roleId !== filters.roleId) {
        return false;
      }
    }
    if (filters.workTypeId) {
      if (f.kind === 'composite') {
        const children = resolve.childrenByParent.get(task.id) ?? [];
        const hasType = children.some((child) => resolve.facts(child).workTypeId === filters.workTypeId);
        if (!hasType) return false;
      } else if (f.workTypeId !== filters.workTypeId) {
        return false;
      }
    }
    if (filters.status && f.status !== filters.status) return false;
    return true;
  };

  const sourceIndex = new Map<ID, number>();
  ws.tasks.forEach((task, index) => sourceIndex.set(task.id, index));

  const candidates: Candidate[] = [];
  for (const task of resolve.rootTasks) {
    const ownSearch = matchesSearch(task);
    const ownFilter = matchesFilter(task);
    const ownMatch = ownSearch && ownFilter;
    if (task.kind === 'composite') {
      const allChildren = resolve.childrenByParent.get(task.id) ?? [];
      const matchedChildren = allChildren.filter(
        (child) => matchesFilter(child) && (search === '' || ownSearch || matchesSearch(child)),
      );
      if (!ownMatch && matchedChildren.length === 0) continue;
      candidates.push({
        task,
        facts: resolve.facts(task),
        context: !ownMatch,
        children: matchedChildren,
      });
    } else if (ownMatch) {
      candidates.push({ task, facts: resolve.facts(task), context: false, children: [] });
    }
  }

  const compareCandidates = (a: Candidate, b: Candidate) =>
    compareFacts(a.facts, b.facts, sortKey, sortDir, sourceIndex);
  candidates.sort(compareCandidates);

  const rows: TreeRow[] = [];
  for (const candidate of candidates) {
    const allChildren = resolve.childrenByParent.get(candidate.task.id) ?? [];
    const hasChildren = candidate.task.kind === 'composite' && allChildren.length > 0;
    const canExpand = candidate.children.length > 0;
    const expanded = canExpand ? filtering || candidate.context ? true : !collapsedSet.has(candidate.task.id) : false;
    rows.push({
      ...candidate.facts,
      depth: 0,
      row: rows.length + 1,
      isParent: candidate.task.kind === 'composite',
      hasChildren,
      expanded,
      context: candidate.context,
    });
    if (!expanded) continue;
    const sortedChildren = [...candidate.children].sort((a, b) =>
      compareFacts(resolve.facts(a), resolve.facts(b), sortKey, sortDir, sourceIndex),
    );
    for (const child of sortedChildren) {
      rows.push({
        ...resolve.facts(child),
        depth: 1,
        row: rows.length + 1,
        isParent: false,
        hasChildren: false,
        expanded: false,
        context: false,
      });
    }
  }
  return rows;
}

/** Children of the selected task's parent (or of a selected composite) for the details panel. */
export function subtasksForDetails(ws: Workspace, taskId: string): RegisterSubtaskGroup | null {
  const task = ws.tasks.find((t) => t.id === taskId && !t.trashGroupId);
  if (!task) return null;
  let groupTask: Task | null = null;
  if (task.kind === 'composite') {
    groupTask = task;
  } else if (task.parentId) {
    const parent = ws.tasks.find((t) => t.id === task.parentId && t.kind === 'composite' && !t.trashGroupId);
    if (parent) groupTask = parent;
  }
  if (!groupTask) return null;
  const resolve = makeResolver(ws);
  const children = ws.tasks
    .filter((t) => t.parentId === groupTask!.id && !t.trashGroupId)
    .sort(
      (a, b) =>
        a.position - b.position || a.title.localeCompare(b.title, 'ru') || a.id.localeCompare(b.id),
    );
  const rows: RegisterSubtaskRow[] = children.map((child) => {
    const f = resolve.facts(child);
    return {
      taskId: child.id,
      title: child.title,
      status: f.status,
      employeeName: f.employeeName,
      jiraKey: child.jiraKey,
    };
  });
  return {
    groupId: groupTask.id,
    parentLabel: groupTask.jiraKey ?? groupTask.title,
    rows,
    summary: parentSummary(ws, groupTask.id),
  };
}

const CSV_HEADERS = [
  '№',
  'Ключ Jira',
  'Задача',
  'Тип работы',
  'Исполнитель',
  'Статус',
  'Оценка, ч',
  'Начало',
  'Окончание',
  'Прогресс, %',
];

const STATUS_CSV: Record<AtomicStatus, string> = {
  open: 'Открыта',
  active: 'В работе',
  paused: 'На паузе',
  closed: 'Закрыта',
};

export function csvCell(value: string): string {
  let v = value;
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  if (/[";\n\r]/.test(v)) v = `"${v.replace(/"/g, '""')}"`;
  return v;
}

function csvHours(minutes: number | null): string {
  if (minutes === null) return '';
  const hours = minutes / 60;
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
}

/** CSV of the current registry query (filters/search/sort honored; collapsed branches still exported). */
export function buildRegisterCsv(ws: Workspace, query: RegisterQuery = {}): string {
  const rows = queryTree(ws, { ...query, collapsed: [] });
  const lines: string[] = [CSV_HEADERS.map(csvCell).join(';')];
  for (const row of rows) {
    lines.push(
      [
        String(row.row),
        row.jiraKey ?? '',
        row.title,
        row.workTypeName ?? '',
        row.employeeName ?? '',
        STATUS_CSV[row.status],
        csvHours(row.estimateMin),
        row.start ? formatRu(row.start) : '',
        row.end ? formatRu(row.end) : '',
        String(row.percent),
      ]
        .map(csvCell)
        .join(';'),
    );
  }
  return `\uFEFF${lines.join('\n')}`;
}
