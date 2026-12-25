import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { analystIds, buildAgenda } from '../../src/domain/agenda';
import {
  agendaBlocks,
  analystProgress,
  buildMeeting,
  employeeGroups,
  employeeItems,
  employeeProgress,
  markDiscussed,
  refreshMeetingAgenda,
  type Meeting,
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

function openStandaloneOf(ws: Workspace, employeeId: string): string[] {
  return ws.tasks
    .filter((task) => {
      if (task.kind !== 'atomic' || task.parentId || task.trashGroupId) return false;
      const atomic = ws.atomics.find((a) => a.taskId === task.id);
      if (!atomic || atomic.status === 'closed') return false;
      const cycle = ws.cycles.find((c) => c.taskId === task.id && c.employeeId === employeeId);
      return Boolean(cycle);
    })
    .map((task) => task.id);
}

function closeTask(ws: Workspace, taskId: string, closedAt: string, closedOn = closedAt.slice(0, 10)): void {
  const atomic = ws.atomics.find((a) => a.taskId === taskId)!;
  atomic.status = 'closed';
  const cycle = ws.cycles.find((c) => c.id === atomic.latestCycleId)!;
  cycle.closedOn = closedOn;
  ws.events.push({
    id: `evt-review-${taskId}-${closedAt}`,
    operationId: 'op-review',
    rev: ws.rev + 1,
    ordinal: ws.events.length + 1,
    at: closedAt,
    day: closedOn,
    entityKind: 'atomic',
    entityId: taskId,
    type: 'status_changed',
    before: { status: 'active' },
    after: { status: 'closed' },
    meetingId: null,
    comment: null,
  });
}

const agendaTopIds = (agenda: ReturnType<typeof buildAgenda>): string[] =>
  agenda.blocks.flatMap((block) => [
    ...block.parents.map((parent) => parent.taskId),
    ...block.standalone.map((item) => item.taskId),
  ]);

describe('T27 review C2: agenda boundaries and role identity (review #17, #19)', () => {
  it('T27 review the first meeting of the day excludes closed standalone work of November', () => {
    const ws = demo();
    const agenda = buildAgenda(ws, '2026-12-09', null);
    const ids = agendaTopIds(agenda);
    for (const key of ['TT-230', 'TT-240', 'TT-231', 'TT-241']) {
      expect(ids).not.toContain(taskByKey(ws, key).id);
    }
    expect(agenda.count).toBe(18);
  });

  it('T27 review closures are selected by the exact event time: the start of the day and the boundary of the previous meeting', () => {
    const ws = demo();
    const ivanov = emp(ws, 'Иванов');
    const open = openStandaloneOf(ws, ivanov.id);
    expect(open.length).toBeGreaterThanOrEqual(5);
    const [beforeDay, atDay, beforeEnd, atEnd, afterEnd] = open;

    const localStart = new Date('2026-12-09T00:00:00');
    const beforeStart = new Date(localStart.getTime() - 60 * 60 * 1000).toISOString();
    const justAfterStart = new Date(localStart.getTime() + 60 * 1000).toISOString();
    closeTask(ws, beforeDay, beforeStart, '2026-12-08');
    closeTask(ws, atDay, justAfterStart, '2026-12-09');

    const first = buildAgenda(ws, '2026-12-09', null);
    const firstIds = agendaTopIds(first);
    expect(firstIds).not.toContain(beforeDay);
    expect(firstIds).toContain(atDay);

    // The second meeting of the same day uses the exact end of the first meeting.
    const previousEnd = '2026-12-09T11:00:00.000Z';
    closeTask(ws, beforeEnd, '2026-12-09T10:00:00.000Z', '2026-12-09');
    closeTask(ws, atEnd, previousEnd, '2026-12-09');
    closeTask(ws, afterEnd, '2026-12-09T12:00:00.000Z', '2026-12-09');
    const second = buildAgenda(ws, '2026-12-09', previousEnd);
    const secondIds = agendaTopIds(second);
    expect(secondIds).not.toContain(beforeEnd);
    expect(secondIds).toContain(atEnd);
    expect(secondIds).toContain(afterEnd);
  });

  it('T27 review the analyst role is found by its id after the role is renamed to BA', () => {
    const ws = demo();
    const ivanov = emp(ws, 'Иванов');
    const employee = ws.employees.find((e) => e.id === ivanov.id)!;
    const before = buildAgenda(ws, '2026-12-09', null);
    const blockBefore = before.blocks.find((b) => b.leadId === ivanov.id)!;
    expect(blockBefore.standalone.length).toBeGreaterThan(0);

    ws.roles = ws.roles.map((role) => (role.id === employee.roleId ? { ...role, name: 'BA' } : role));
    expect(analystIds(ws)).toContain(ivanov.id);
    const after = buildAgenda(ws, '2026-12-09', null);
    expect(after.blocks.find((b) => b.leadId === ivanov.id)?.standalone.length).toBe(blockBefore.standalone.length);
  });

  it('T27 review the first stage refreshes fields keeping the stored order and marks without adding new works', () => {
    const ws = demo();
    const ivanov = emp(ws, 'Иванов');
    const parent = taskByKey(ws, 'TT-125');
    const secondParent = {
      id: 'composite-review-2',
      kind: 'composite' as const,
      parentId: null,
      title: 'Вторая составная',
      description: null,
      jiraKey: 'TT-901',
      position: 1,
      createdAt: '2026-11-16T09:00:00.000Z',
      trashGroupId: null,
    };
    const compositeOf = (taskId: string, deadline: string) => ({
      taskId,
      leadAnalystId: ivanov.id,
      initialDeadline: deadline,
      deadline,
      closedOn: null,
      correctedClosedOn: null,
      deadlineAtClose: null,
    });
    ws.tasks = [...ws.tasks, secondParent];
    ws.composites = [...ws.composites, compositeOf(secondParent.id, '2026-12-22')];
    // The order fixed at the start: the second parent first, then TT-125 with its mark.
    ws.agendaItems = [
      {
        meetingId: 'meeting-order',
        stage: 1,
        subjectKind: 'task',
        subjectId: secondParent.id,
        position: 0,
        discussedAt: null,
        skippedReason: null,
      },
      {
        meetingId: 'meeting-order',
        stage: 1,
        subjectKind: 'task',
        subjectId: parent.id,
        position: 1,
        discussedAt: '2026-12-09T09:10:00.000Z',
        skippedReason: null,
      },
    ];
    const meeting: Meeting = {
      ...buildMeeting(ws, '2026-12-09', null, 'meeting-order'),
      discussed: [parent.id],
    };
    // A new composite appears after the start; the deadline of TT-125 changes in the card.
    const thirdParent = {
      ...secondParent,
      id: 'composite-review-3',
      jiraKey: 'TT-902',
      title: 'Новая после старта',
      position: 2,
    };
    ws.tasks = [...ws.tasks, thirdParent];
    ws.composites = [...ws.composites, compositeOf(thirdParent.id, '2026-12-28')];
    ws.composites = ws.composites.map((c) =>
      c.taskId === parent.id ? { ...c, deadline: '2026-12-25' } : c,
    );

    const refreshed = refreshMeetingAgenda(ws, meeting);
    const block = refreshed.agenda.blocks.find((b) => b.leadId === ivanov.id)!;
    expect(block.parents.map((p) => p.taskId)).toEqual([secondParent.id, parent.id]);
    expect(block.parents[1].deadline).toBe('2026-12-25');
    expect(refreshed.discussed).toEqual([parent.id]);
    expect(block.parents.map((p) => p.taskId)).not.toContain(thirdParent.id);

    // A fully closed parent leaves the agenda; the other row keeps its place.
    for (const child of ws.tasks.filter((t) => t.parentId === parent.id)) {
      ws.atomics = ws.atomics.map((a) =>
        a.taskId === child.id ? { ...a, status: 'closed' as const } : a,
      );
    }
    const afterClose = refreshMeetingAgenda(ws, meeting);
    const blockAfter = afterClose.agenda.blocks.find((b) => b.leadId === ivanov.id)!;
    expect(blockAfter.parents.map((p) => p.taskId)).toEqual([secondParent.id]);
    expect(afterClose.agenda.count).toBe(
      blockAfter.parents.length + blockAfter.standalone.length,
    );
  });

  it('T27 review the second stage applies the same closure interval as the first stage', () => {
    const ws = demo();
    const siderov = emp(ws, 'Сидоров');
    const closedTask = ws.tasks.find((task) => {
      if (task.kind !== 'atomic' || task.parentId) return false;
      const atomic = ws.atomics.find((a) => a.taskId === task.id);
      return atomic?.status === 'closed' && ws.cycles.some((c) => c.taskId === task.id && c.employeeId === siderov.id);
    });
    expect(closedTask).toBeTruthy();
    const meeting = buildMeeting(ws, '2026-12-09');
    expect(employeeItems(ws, meeting, siderov.id).some((item) => item.taskId === closedTask!.id)).toBe(false);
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
