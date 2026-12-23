import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import {
  buildRegisterCsv,
  currentCycleOf,
  hasActiveFilters,
  queryTree,
  subtasksForDetails,
  taskFacts,
  type RegisterQuery,
  type TreeRow,
} from '../../src/domain/taskQuery';
import {
  CLOSED_COLUMN_WIDTHS,
  DEFAULT_REGISTER_PREFS,
  effectiveColumnWidth,
  loadRegisterPrefs,
  OPEN_COLUMN_WIDTHS,
  REGISTER_PREFS_KEY,
  saveRegisterPrefs,
} from '../../src/features/register/prefs';
import type { Workspace } from '../../src/domain/model';

const demo = () => makeDemo(42, '2026-12-09');
const taskByKey = (ws: Workspace, key: string) => ws.tasks.find((t) => t.jiraKey === key)!;
const emp = (ws: Workspace, name: string) => ws.employees.find((e) => e.fullName.startsWith(name))!;
const wt = (ws: Workspace, name: string) => ws.workTypes.find((w) => w.name === name)!;
const keysOf = (rows: TreeRow[]) => rows.map((r) => r.jiraKey ?? r.title);

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    key: (index) => Array.from(map.keys())[index] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, String(value)),
  };
}

describe('T22 queryTree structure, closed and deleted tasks', () => {
  it('T22 builds a parent branch with children under it and includes closed standalone tasks', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const rows = queryTree(ws, {});
    expect(rows.length).toBe(ws.tasks.filter((t) => !t.trashGroupId).length);
    expect(rows.map((r) => r.row)).toEqual(rows.map((_, i) => i + 1));

    const pIdx = rows.findIndex((r) => r.taskId === parent.id);
    expect(pIdx).toBe(0);
    expect(rows[pIdx]).toMatchObject({
      kind: 'composite',
      depth: 0,
      isParent: true,
      hasChildren: true,
      expanded: true,
      context: false,
    });
    expect(keysOf(rows.slice(pIdx + 1, pIdx + 4))).toEqual(['TT-126', 'TT-127', 'TT-128']);
    expect(rows.slice(pIdx + 1, pIdx + 4).map((r) => r.depth)).toEqual([1, 1, 1]);
    expect(rows.slice(pIdx + 1, pIdx + 4).map((r) => r.parentTask?.id)).toEqual([parent.id, parent.id, parent.id]);

    // Closed history tasks stay available in the registry.
    const closedRows = rows.filter((r) => r.status === 'closed');
    expect(closedRows).toHaveLength(12);
    expect(closedRows.every((r) => r.kind === 'atomic' && r.percent === 100)).toBe(true);
    expect(closedRows.some((r) => r.jiraKey === 'TT-230')).toBe(true);
    expect(closedRows.find((r) => r.jiraKey === 'TT-230')!.totalCount).toBe(1);
  });

  it('T22 excludes deleted tasks from the registry and from parent progress', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const child127 = taskByKey(ws, 'TT-127');
    const standaloneKey = 'TT-130';
    const standalone = taskByKey(ws, standaloneKey);
    ws.trashGroups.push({ id: 'group-1', removedAt: '2026-12-09T10:00:00.000Z', rootId: child127.id });
    ws.tasks = ws.tasks.map((t) => {
      if (t.id === child127.id) return { ...t, trashGroupId: 'group-1' };
      if (t.id === standalone.id) return { ...t, trashGroupId: 'group-2' };
      return t;
    });
    const rows = queryTree(ws, { collapsed: [] });
    expect(rows.some((r) => r.taskId === child127.id)).toBe(false);
    expect(rows.some((r) => r.taskId === standalone.id)).toBe(false);
    // TT-126 and TT-128 remain listed under the parent; TT-127 is absent from siblings.
    expect(rows.some((r) => r.jiraKey === 'TT-126')).toBe(true);
    expect(rows.some((r) => r.jiraKey === 'TT-128')).toBe(true);
    expect(rows.find((r) => r.taskId === parent.id)!.totalCount).toBe(2);
    const facts = taskFacts(ws, parent);
    expect(facts.totalCount).toBe(2);
    expect(facts.closedCount).toBe(0);

    // Trashing the composite itself removes the whole branch from the registry.
    const branchWs = demo();
    branchWs.tasks = branchWs.tasks.map((t) =>
      t.id === parent.id || t.parentId === parent.id ? { ...t, trashGroupId: 'group-3' } : t,
    );
    const branchRows = queryTree(branchWs, { collapsed: [] });
    expect(branchRows.some((r) => r.taskId === parent.id)).toBe(false);
    expect(branchRows.some((r) => r.parentTask?.id === parent.id)).toBe(false);
  });

  it('T22 collapsed branches hide children but keep total counts', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const rows = queryTree(ws, { collapsed: [parent.id] });
    const parentRow = rows.find((r) => r.taskId === parent.id)!;
    expect(parentRow.expanded).toBe(false);
    expect(parentRow.hasChildren).toBe(true);
    expect(rows.some((r) => r.jiraKey === 'TT-126')).toBe(false);
    expect(rows.some((r) => r.jiraKey === 'TT-127')).toBe(false);
    expect(rows.some((r) => r.jiraKey === 'TT-128')).toBe(false);
  });
});

describe('T22 search, filters and stable sorting', () => {
  it('T22 search matches key, title and description and keeps the parent as context', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const byKey = queryTree(ws, { search: 'tt-127' });
    // TT-130 matches by its description mention of TT-127; TT-125 stays as context of the child.
    expect(keysOf(byKey)).toEqual(['TT-125', 'TT-127', 'TT-130']);
    expect(byKey[0].context).toBe(true);
    expect(byKey[0].expanded).toBe(true);
    expect(byKey[1].context).toBe(false);
    expect(byKey[2].context).toBe(false);
    // Selection context stays visible even when the branch was collapsed.
    const byKeyCollapsed = queryTree(ws, { search: 'TT-127', collapsed: [parent.id] });
    expect(keysOf(byKeyCollapsed)).toEqual(['TT-125', 'TT-127', 'TT-130']);

    const byTitle = queryTree(ws, { search: 'SMTP-коннектора' });
    expect(byTitle.some((r) => r.jiraKey === 'TT-127')).toBe(true);
    expect(byTitle.some((r) => r.jiraKey === 'TT-131')).toBe(true);
    expect(byTitle.some((r) => r.jiraKey === 'TT-125')).toBe(true);

    const byDescription = queryTree(ws, { search: 'повторные отправки' });
    expect(keysOf(byDescription)).toEqual(['TT-125', 'TT-127']);

    // Parent match shows its children as context of the found task.
    const byParent = queryTree(ws, { search: 'TT-125' });
    expect(keysOf(byParent)).toEqual(['TT-125', 'TT-126', 'TT-127', 'TT-128']);
    expect(byParent[0].context).toBe(false);

    expect(queryTree(ws, { search: 'нет-такого-совпадения-zzz' })).toEqual([]);
  });

  it('T22 employee filter keeps a parent as context and uses lead analyst for parents', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const siderov = emp(ws, 'Сидоров');
    const rows = queryTree(ws, { filters: { employeeId: siderov.id }, collapsed: [] });
    const parentRow = rows.find((r) => r.taskId === parent.id)!;
    expect(parentRow.context).toBe(true);
    expect(parentRow.expanded).toBe(true);
    expect(keysOf(rows)).toEqual(expect.arrayContaining(['TT-125', 'TT-127']));
    expect(rows.some((r) => r.jiraKey === 'TT-126')).toBe(false);
    expect(rows.some((r) => r.jiraKey === 'TT-128')).toBe(false);
    // Every reported work is TT-127 or a standalone task assigned to Сидоров.
    for (const row of rows) {
      if (row.kind === 'composite') continue;
      const facts = taskFacts(ws, row.task);
      expect(facts.employeeId).toBe(siderov.id);
    }
    // TT-131 (Параллельная доработка API почты) belongs to Сидоров too.
    expect(rows.some((r) => r.jiraKey === 'TT-131')).toBe(true);

    // A composite whose lead analyst is Сидоров matches by its own employee rule.
    const leadWs = demo();
    leadWs.composites = leadWs.composites.map((c) =>
      c.taskId === parent.id ? { ...c, leadAnalystId: siderov.id } : c,
    );
    const leadRows = queryTree(leadWs, { filters: { employeeId: siderov.id }, collapsed: [] });
    expect(leadRows.find((r) => r.taskId === parent.id)!.context).toBe(false);
  });

  it('T22 role filter and work type filter follow §8.4 for parents and atomics', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const analystRole = ws.roles.find((r) => r.name === 'Аналитик')!;
    const qaRole = ws.roles.find((r) => r.name === 'QA')!;
    const ivanov = emp(ws, 'Иванов');
    const sokolova = emp(ws, 'Соколова');
    expect(ivanov.roleId).toBe(analystRole.id);
    expect(sokolova.roleId).toBe(qaRole.id);

    // Analyst: parent matches by lead analyst; only the analyst child matches too.
    const analysts = queryTree(ws, { filters: { roleId: analystRole.id }, collapsed: [] });
    const analystParent = analysts.find((r) => r.taskId === parent.id)!;
    expect(analystParent.context).toBe(false);
    expect(analysts.some((r) => r.jiraKey === 'TT-126')).toBe(true);
    expect(analysts.some((r) => r.jiraKey === 'TT-127')).toBe(false);
    expect(analysts.some((r) => r.jiraKey === 'TT-128')).toBe(false);
    for (const row of analysts) {
      if (row.kind === 'composite') continue;
      expect(taskFacts(ws, row.task).roleId).toBe(analystRole.id);
    }

    // QA: parent matches only as context of TT-128; the lead's analyst role is not QA.
    const qa = queryTree(ws, { filters: { roleId: qaRole.id }, collapsed: [] });
    const qaParent = qa.find((r) => r.taskId === parent.id)!;
    expect(qaParent.context).toBe(true);
    expect(keysOf(qa)).toEqual(expect.arrayContaining(['TT-125', 'TT-128']));
    expect(qa.some((r) => r.jiraKey === 'TT-127')).toBe(false);

    // Work type: parent matches when at least one child has that work type.
    const dev = wt(ws, 'Разработка');
    const devRows = queryTree(ws, { filters: { workTypeId: dev.id }, collapsed: [] });
    const devParent = devRows.find((r) => r.taskId === parent.id)!;
    expect(devParent.context).toBe(false);
    expect(devRows.some((r) => r.jiraKey === 'TT-127')).toBe(true);
    expect(devRows.some((r) => r.jiraKey === 'TT-126')).toBe(false);
    expect(devRows.some((r) => r.jiraKey === 'TT-128')).toBe(false);

    // Review: no child of TT-125 is review, so the parent is absent.
    const review = wt(ws, 'Ревью');
    const reviewRows = queryTree(ws, { filters: { workTypeId: review.id }, collapsed: [] });
    expect(reviewRows.some((r) => r.taskId === parent.id)).toBe(false);
    for (const row of reviewRows) {
      if (row.kind === 'composite') continue;
      expect(taskFacts(ws, row.task).workTypeId).toBe(review.id);
    }
  });

  it('T22 status filter includes closed work and combines filters by AND', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const ivanov = emp(ws, 'Иванов');
    const closed = queryTree(ws, { filters: { status: 'closed' }, collapsed: [] });
    expect(closed).toHaveLength(12);
    expect(closed.every((r) => r.status === 'closed')).toBe(true);
    expect(closed.some((r) => r.taskId === parent.id)).toBe(false);

    const combined = queryTree(ws, {
      filters: { employeeId: ivanov.id, status: 'active' },
      collapsed: [],
    });
    // Parent matches by lead analyst and active summary; TT-126 matches as Иванов's active child.
    expect(combined.some((r) => r.taskId === parent.id)).toBe(true);
    expect(combined.some((r) => r.jiraKey === 'TT-126')).toBe(true);
    expect(combined.some((r) => r.jiraKey === 'TT-127')).toBe(false);
    expect(combined.some((r) => r.jiraKey === 'TT-128')).toBe(false);
    for (const row of combined) {
      if (row.kind === 'composite') continue;
      const facts = taskFacts(ws, row.task);
      expect(facts.employeeId).toBe(ivanov.id);
      expect(facts.status).toBe('active');
    }
    expect(hasActiveFilters({ employeeId: ivanov.id })).toBe(true);
    expect(hasActiveFilters({ employeeId: null, status: null })).toBe(false);
  });

  it('T22 sorts stably inside each level and never separates children from the branch', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const asc = queryTree(ws, {
      sort: { key: 'end', dir: 'asc' },
      collapsed: [],
    });
    // Children stay right below the parent, sorted among themselves: 126 (02.12), 127 (11.12), 128 (no dates).
    const pIdx = asc.findIndex((r) => r.taskId === parent.id);
    expect(keysOf(asc.slice(pIdx, pIdx + 4))).toEqual(['TT-125', 'TT-126', 'TT-127', 'TT-128']);
    expect(asc[pIdx].start).toBe('2026-11-30');
    expect(asc[pIdx].end).toBe('2026-12-11');
    expect(asc[pIdx].estimateMin).toBe(2160);
    expect(asc[pIdx].percent).toBe(0);
    expect(asc[pIdx].status).toBe('active');
    // All root rows with an end date come before rows without dates.
    const roots = asc.filter((r) => r.depth === 0);
    const firstNull = roots.findIndex((r) => r.end === null);
    if (firstNull >= 0) {
      expect(roots.slice(firstNull).every((r) => r.end === null)).toBe(true);
      expect(roots.slice(0, firstNull).every((r) => r.end !== null)).toBe(true);
    }
    const dated = roots.filter((r) => r.end !== null).map((r) => r.end!);
    expect(dated).toEqual([...dated].sort());

    const desc = queryTree(ws, { sort: { key: 'end', dir: 'desc' }, collapsed: [] });
    const dpIdx = desc.findIndex((r) => r.taskId === parent.id);
    expect(keysOf(desc.slice(dpIdx, dpIdx + 4))).toEqual(['TT-125', 'TT-127', 'TT-126', 'TT-128']);
    const datedDesc = desc
      .filter((r) => r.depth === 0 && r.end !== null)
      .map((r) => r.end!);
    expect(datedDesc).toEqual([...datedDesc].sort().reverse());
    const nullRootsDesc = desc.filter((r) => r.depth === 0 && r.end === null);
    const lastDatedIndex = desc.reduce((last, r, i) => (r.depth === 0 && r.end !== null ? i : last), -1);
    for (const row of nullRootsDesc) {
      expect(desc.indexOf(row)).toBeGreaterThan(lastDatedIndex);
    }

    // Title sort keeps TT-125 with exactly its three children directly after it.
    const byTitle = queryTree(ws, { sort: { key: 'title', dir: 'asc' }, collapsed: [] });
    const tpIdx = byTitle.findIndex((r) => r.taskId === parent.id);
    expect(byTitle.slice(tpIdx + 1, tpIdx + 4).every((r) => r.parentTask?.id === parent.id)).toBe(true);
    const childTitles = byTitle.slice(tpIdx + 1, tpIdx + 4).map((r) => r.title);
    expect(childTitles).toEqual([...childTitles].sort((a, b) => a.localeCompare(b, 'ru')));

    // Deterministic result for identical stable keys (two runs are identical).
    expect(keysOf(queryTree(ws, { sort: { key: 'status', dir: 'asc' }, collapsed: [] }))).toEqual(
      keysOf(queryTree(ws, { sort: { key: 'status', dir: 'asc' }, collapsed: [] })),
    );

    // Key sort is numeric-aware and puts missing keys last in both directions.
    const wsKeys = demo();
    const keyless = taskByKey(wsKeys, 'TT-128');
    keyless.jiraKey = null;
    const keyAsc = queryTree(wsKeys, { sort: { key: 'key', dir: 'asc' }, collapsed: [] });
    const pKeyIdx = keyAsc.findIndex((r) => r.taskId === parent.id);
    expect(keyAsc[pKeyIdx + 1].jiraKey).toBe('TT-126');
    expect(keyAsc[pKeyIdx + 2].jiraKey).toBe('TT-127');
    expect(keyAsc[pKeyIdx + 3].taskId).toBe(keyless.id);
    // Root keys sorted numerically.
    const rootKeys = keyAsc.filter((r) => r.depth === 0 && r.jiraKey).map((r) => r.jiraKey!);
    expect(rootKeys[0]).toBe('TT-125');
    expect(rootKeys[1]).toBe('TT-130');
    expect(rootKeys[2]).toBe('TT-131');
    expect(rootKeys.indexOf('TT-230')).toBeGreaterThan(rootKeys.indexOf('TT-226'));
  });
});

describe('T22 task facts, details siblings and CSV', () => {
  it('T22 computes composite totals, deadlines, progress and child fields', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const child127 = taskByKey(ws, 'TT-127');
    const pFacts = taskFacts(ws, parent);
    expect(pFacts).toMatchObject({
      kind: 'composite',
      status: 'active',
      percent: 0,
      closedCount: 0,
      totalCount: 3,
      estimateMin: 2160,
      start: '2026-11-30',
      end: '2026-12-11',
      workDays: 6,
      deadline: '2026-12-18',
      initialDeadline: '2026-12-18',
      employeeId: null,
      workTypeId: null,
      leadAnalystId: emp(ws, 'Иванов').id,
      leadAnalystName: 'Иванов Илья',
    });
    const cFacts = taskFacts(ws, child127);
    expect(cFacts).toMatchObject({
      kind: 'atomic',
      status: 'active',
      percent: 0,
      estimateMin: 960,
      start: '2026-12-09',
      end: '2026-12-11',
      workDays: 3,
      deadline: '2026-12-18',
      initialDeadline: '2026-12-18',
      employeeName: 'Сидоров Алексей',
      workTypeName: 'Разработка',
      parentTask: { id: parent.id },
    });
    expect(cFacts.periods).toHaveLength(1);
    expect(cFacts.firstPlan).toHaveLength(1);
    expect(cFacts.cycleId).toBe(currentCycleOf(ws, ws.atomics.find((a) => a.taskId === child127.id)!)!.id);

    // Closed work shows 100% and closed state.
    const closed = taskByKey(ws, 'TT-230');
    expect(taskFacts(ws, closed)).toMatchObject({ status: 'closed', percent: 100, closedCount: 1, totalCount: 1 });

    // Progress follows only closed children.
    const partial = demo();
    partial.atomics = partial.atomics.map((a) =>
      a.taskId === taskByKey(partial, 'TT-126').id ? { ...a, status: 'closed' as const } : a,
    );
    const partialFacts = taskFacts(partial, parent);
    expect(partialFacts.percent).toBe(33);
    expect(partialFacts.closedCount).toBe(1);
    expect(partialFacts.totalCount).toBe(3);
  });

  it('T22 subtasks list all children of the same parent (or of a composite) with progress', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const child127 = taskByKey(ws, 'TT-127');
    const group = subtasksForDetails(ws, child127.id)!;
    expect(group.groupId).toBe(parent.id);
    expect(group.parentLabel).toBe('TT-125');
    expect(group.rows.map((r) => r.title)).toEqual([
      'Согласование требований по почтовому шлюзу',
      'Реализация SMTP-коннектора',
      'Интеграционное тестирование обмена',
    ]);
    expect(group.rows.map((r) => r.employeeName)).toEqual(['Иванов Илья', 'Сидоров Алексей', 'Соколова Елена']);
    expect(group.rows.map((r) => r.status)).toEqual(['active', 'active', 'open']);
    expect(group.summary).toMatchObject({ status: 'active', closed: 0, total: 3, percent: 0 });

    const parentGroup = subtasksForDetails(ws, parent.id)!;
    expect(parentGroup.groupId).toBe(parent.id);
    expect(parentGroup.rows).toHaveLength(3);

    // Standalone atomic has no sibling group.
    const standalone = taskByKey(ws, 'TT-130');
    expect(subtasksForDetails(ws, standalone.id)).toBeNull();
  });

  it('T22 CSV export follows the current query, escapes cells and blocks formulas', () => {
    const ws = demo();
    const query: RegisterQuery = { search: 'TT-127', sort: { key: 'title', dir: 'asc' } };
    const csv = buildRegisterCsv(ws, query);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const lines = csv.slice(1).split('\n');
    expect(lines[0]).toBe('№;Ключ Jira;Задача;Тип работы;Исполнитель;Статус;Оценка, ч;Начало;Окончание;Прогресс, %');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toBe('1;TT-125;Интеграция с корпоративной почтой;;;В работе;36;30.11.2026;11.12.2026;0');
    expect(lines[2]).toBe(
      '2;TT-127;Реализация SMTP-коннектора;Разработка;Сидоров Алексей;В работе;16;09.12.2026;11.12.2026;0',
    );
    expect(lines[3]).toContain('3;TT-130;Параллельная доработка API почты;Разработка;Сидоров Алексей;В работе;16;10.12.2026;14.12.2026;0');

    // Collapsed branches are still exported in full (only filters/sort affect export).
    const full = buildRegisterCsv(ws, { collapsed: [taskByKey(ws, 'TT-125').id] });
    expect(full).toContain('TT-127');
    expect(full.split('\n')).toHaveLength(ws.tasks.filter((t) => !t.trashGroupId).length + 1);

    // Quoting and formula guard.
    const risky = demo();
    const task = taskByKey(risky, 'TT-130');
    task.title = '=SUM(A1;A2) "кавычки"\nстрока';
    const riskyCsv = buildRegisterCsv(risky, { search: 'TT-130' });
    expect(riskyCsv).toContain(`"'=SUM(A1;A2) ""кавычки""\nстрока"`);
  });
});

describe('T22 register preferences', () => {
  it('T22 persists panel, widths, sort, filters, search, columns and selection', () => {
    const storage = memoryStorage();
    const prefs = {
      panelOpen: false,
      search: 'TT-127',
      filters: { employeeId: 'emp-1', roleId: null, workTypeId: 'wt-1', status: 'active' as const },
      sort: { key: 'end' as const, dir: 'desc' as const },
      widths: { title: 420, key: 120 },
      hiddenColumns: ['type' as const],
      collapsed: ['task-1'],
      selectedTaskId: 'task-2',
    };
    saveRegisterPrefs(prefs, storage);
    expect(storage.getItem(REGISTER_PREFS_KEY)).toBeTruthy();
    expect(loadRegisterPrefs(storage)).toEqual(prefs);
    expect(DEFAULT_REGISTER_PREFS.panelOpen).toBe(true);
    expect(DEFAULT_REGISTER_PREFS.sort).toEqual({ key: 'order', dir: 'asc' });
  });

  it('T22 ignores corrupted preferences and clamps invalid widths', () => {
    const storage = memoryStorage();
    storage.setItem(REGISTER_PREFS_KEY, '{bad json');
    expect(loadRegisterPrefs(storage)).toEqual(DEFAULT_REGISTER_PREFS);

    storage.setItem(
      REGISTER_PREFS_KEY,
      JSON.stringify({
        panelOpen: 'yes',
        sort: { key: 'unknown', dir: 'sideways' },
        filters: { status: 'bogus' },
        widths: { title: 5, key: 5000, unknown: 100 },
        hiddenColumns: ['title', 'bogus'],
        collapsed: 'task-1',
        selectedTaskId: 42,
      }),
    );
    const loaded = loadRegisterPrefs(storage);
    expect(loaded.panelOpen).toBe(true);
    expect(loaded.sort).toEqual({ key: 'order', dir: 'asc' });
    expect(loaded.filters).toEqual({ employeeId: null, roleId: null, workTypeId: null, status: null });
    expect(loaded.widths).toEqual({ title: 40, key: 1200 });
    expect(loaded.hiddenColumns).toEqual([]);
    expect(loaded.collapsed).toEqual([]);
    expect(loaded.selectedTaskId).toBeNull();
  });

  it('T22 column widths switch between closed and open panel defaults with custom overrides', () => {
    expect(effectiveColumnWidth('key', {}, false)).toBe(109);
    expect(effectiveColumnWidth('key', {}, true)).toBe(80);
    expect(effectiveColumnWidth('key', { key: 140 }, true)).toBe(140);
    expect(effectiveColumnWidth('title', {}, false)).toBeNull();
    expect(effectiveColumnWidth('title', { title: 420 }, true)).toBe(420);
    expect(OPEN_COLUMN_WIDTHS.no).toBeLessThan(CLOSED_COLUMN_WIDTHS.no);
    expect(OPEN_COLUMN_WIDTHS.progress).toBeLessThan(CLOSED_COLUMN_WIDTHS.progress);
  });
});
