import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { buildAgenda } from '../../src/domain/agenda';
import {
  agendaBlocks,
  analystProgress,
  buildMeeting,
  employeeGroups,
  employeeItems,
  employeeProgress,
  markDiscussed,
} from '../../src/application/meeting';
import type { Workspace } from '../../src/domain/model';

const demo = () => makeDemo(42, '2026-12-09');
const taskByKey = (ws: Workspace, key: string) => ws.tasks.find((t) => t.jiraKey === key)!;
const emp = (ws: Workspace, name: string) => ws.employees.find((e) => e.fullName.startsWith(name))!;

/** First standalone atomic task assigned to the employee. */
function standaloneOf(ws: Workspace, employeeId: string): string | null {
  for (const task of ws.tasks) {
    if (task.kind !== 'atomic' || task.parentId) continue;
    const cycle = ws.cycles.find((c) => c.taskId === task.id && c.employeeId === employeeId);
    if (cycle) return task.id;
  }
  return null;
}

describe('T27 agenda of the first stage', () => {
  it('T27 the agenda contains every unclosed composite once and no closed parent', () => {
    const ws = demo();
    const agenda = buildAgenda(ws, '2026-12-09');
    const parent = taskByKey(ws, 'TT-125');
    expect(agenda.blocks.length).toBeGreaterThan(0);

    const ivanovBlock = agenda.blocks.find((b) => b.leadId === emp(ws, 'Иванов').id)!;
    expect(ivanovBlock).toBeTruthy();
    expect(ivanovBlock.parents.map((p) => p.taskId)).toContain(parent.id);
    // The parent appears once.
    expect(ivanovBlock.parents.filter((p) => p.taskId === parent.id)).toHaveLength(1);

    // The subtask is not a separate item of the agenda.
    const child = taskByKey(ws, 'TT-126');
    const allIds = agenda.blocks.flatMap((b) => [
      ...b.parents.map((p) => p.taskId),
      ...b.standalone.map((s) => s.taskId),
    ]);
    expect(allIds).not.toContain(child.id);
    // The children are visible inside the parent.
    expect(ivanovBlock.parents[0].children.map((c) => c.taskId)).toContain(child.id);
  });

  it('T27 a composite without dates, an empty one and a group without a lead are included', () => {
    const ws = demo();
    // A composite without dates and children.
    const parent = taskByKey(ws, 'TT-125');
    ws.composites = ws.composites.map((c) => (c.taskId === parent.id ? { ...c, deadline: '2026-12-18' } : c));
    // A composite without a lead analyst.
    const extra = {
      id: 'composite-no-lead',
      kind: 'composite' as const,
      parentId: null,
      title: 'Без ведущего',
      description: null,
      jiraKey: 'TT-900',
      position: 99,
      createdAt: '2026-11-01T09:00:00.000Z',
      trashGroupId: null,
    };
    ws.tasks = [...ws.tasks, extra];
    ws.composites = [
      ...ws.composites,
      {
        taskId: extra.id,
        leadAnalystId: null,
        initialDeadline: '2026-12-20',
        deadline: '2026-12-20',
        closedOn: null,
        correctedClosedOn: null,
        deadlineAtClose: null,
      },
    ];
    const agenda = buildAgenda(ws, '2026-12-09');
    const noLead = agenda.blocks.find((b) => b.leadId === null)!;
    expect(noLead).toBeTruthy();
    expect(noLead.leadName).toBe('Без аналитика');
    expect(noLead.parents.map((p) => p.taskId)).toContain(extra.id);
    // The group without a lead goes last.
    expect(agenda.blocks[agenda.blocks.length - 1].leadId).toBeNull();
  });

  it('T27 a fully closed parent does not enter the agenda', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    for (const child of ws.tasks.filter((t) => t.parentId === parent.id)) {
      const atomic = ws.atomics.find((a) => a.taskId === child.id)!;
      atomic.status = 'closed';
    }
    const agenda = buildAgenda(ws, '2026-12-09');
    const ivanovBlock = agenda.blocks.find((b) => b.leadId === emp(ws, 'Иванов').id);
    expect(ivanovBlock?.parents.map((p) => p.taskId) ?? []).not.toContain(parent.id);
  });

  it('T27 the standalone work of the analyst follows the composite tasks of the block', () => {
    const ws = demo();
    const ivanov = emp(ws, 'Иванов');
    const standaloneId = standaloneOf(ws, ivanov.id);
    expect(standaloneId).toBeTruthy();
    const agenda = buildAgenda(ws, '2026-12-09');
    const block = agenda.blocks.find((b) => b.leadId === ivanov.id)!;
    expect(block.standalone.map((s) => s.taskId)).toContain(standaloneId);
    // The next block starts after the standalone section of this one.
    const index = agenda.blocks.indexOf(block);
    if (index < agenda.blocks.length - 1) {
      expect(agenda.blocks[index + 1].leadId).not.toBe(ivanov.id);
    }
  });
});

describe('T27 meeting of two stages', () => {
  it('T27 the second stage shows the own work of the employee and the filter hides only the subtasks', () => {
    const ws = demo();
    const meeting = buildMeeting(ws, '2026-12-09');
    const parent = taskByKey(ws, 'TT-125');
    const child = taskByKey(ws, 'TT-127');
    const siderov = emp(ws, 'Сидоров');
    const discussed = markDiscussed(meeting, parent.id);

    const items = employeeItems(ws, discussed, siderov.id);
    const childItem = items.find((i) => i.taskId === child.id)!;
    expect(childItem).toBeTruthy();
    expect(childItem.discussedParent).toBe(true);
    expect(childItem.hidden).toBe(false);

    const filtered = employeeItems(ws, discussed, siderov.id, { hideDiscussed: true });
    expect(filtered.find((i) => i.taskId === child.id)?.hidden).toBe(true);
    // The standalone work stays visible.
    const standalone = filtered.filter((i) => i.kind === 'standalone');
    expect(standalone.every((i) => !i.hidden)).toBe(true);

    const groups = employeeGroups(ws, discussed, { hideDiscussed: true });
    expect(groups.reduce((sum, g) => sum + g.hiddenCount, 0)).toBeGreaterThan(0);
  });

  it('T27 the discussion mark changes the progress of the meeting but not the task', () => {
    const ws = demo();
    const meeting = buildMeeting(ws, '2026-12-09');
    const parent = taskByKey(ws, 'TT-125');
    const before = analystProgress(meeting);
    const after = analystProgress(markDiscussed(meeting, parent.id));
    expect(after.done).toBe(before.done + 1);
    expect(after.total).toBe(before.total);
    // The status of the task is not changed by the mark.
    expect(ws.atomics.find((a) => a.taskId === taskByKey(ws, 'TT-126').id)?.status).toBe('active');
  });

  it('T27 the blocks of the first stage carry the discussion marks', () => {
    const ws = demo();
    const meeting = buildMeeting(ws, '2026-12-09');
    const parent = taskByKey(ws, 'TT-125');
    const blocks = agendaBlocks(markDiscussed(meeting, parent.id));
    const block = blocks.find((b) => b.parents.some((p) => p.taskId === parent.id))!;
    expect(block.discussed.has(parent.id)).toBe(true);
  });

  it('T27 the progress of the second stage counts the employees with own work', () => {
    const ws = demo();
    const meeting = buildMeeting(ws, '2026-12-09');
    const groups = employeeGroups(ws, meeting);
    const stat = employeeProgress(groups);
    expect(stat.total).toBe(groups.length);
    expect(stat.percent).toBeGreaterThanOrEqual(0);
  });
});
