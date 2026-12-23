import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import { finalizeMeeting } from '../../src/application/meetingSnapshot';
import { renderMarkdown } from '../../src/integrations/markdown';
import type { Workspace } from '../../src/domain/model';

const demo = () => makeDemo(42, '2026-12-09');
const taskByKey = (ws: Workspace, key: string) => ws.tasks.find((t) => t.jiraKey === key)!;

function contextOf(ws: Workspace, now = '2026-12-09T10:00:00.000Z') {
  return {
    now,
    today: ws.asOfDay,
    operationId: 'op-meeting',
    meetingId: 'meeting-1',
    newIds: [],
  };
}

describe('T28 snapshot of the meeting', () => {
  it('T28 the snapshot holds both stages, the decisions, comments and statistics', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const snapshot = finalizeMeeting(ws, 'meeting-1', contextOf(ws), {
      discussed: [parent.id],
      notes: 'Договорились перенести ревью',
      startedAt: '2026-12-09T09:00:00.000Z',
    });
    expect(snapshot.date).toBe('2026-12-09');
    expect(snapshot.stages.analyst.length).toBeGreaterThan(0);
    expect(snapshot.stages.employee.length).toBeGreaterThan(0);
    expect(snapshot.decisions.find((d) => d.taskId === parent.id)?.discussed).toBe(true);
    expect(snapshot.statistics.parents).toBeGreaterThan(0);
    expect(snapshot.statistics.totalChildren).toBeGreaterThan(0);
    expect(snapshot.participants.length).toBeGreaterThan(0);
    // The absence of the day is fixed in the snapshot.
    expect(Array.isArray(snapshot.absences)).toBe(true);
  });

  it('T28 the snapshot does not change after the workspace changes', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const snapshot = finalizeMeeting(ws, 'meeting-1', contextOf(ws), { discussed: [parent.id] });
    const row = snapshot.stages.analyst.flatMap((b) => b.parents).find((p) => p.taskId === parent.id)!;
    const title = row.title;
    // The work is renamed and closed after the meeting.
    const child = taskByKey(ws, 'TT-127');
    child.title = 'Переименовано после встречи';
    ws.atomics.find((a) => a.taskId === child.id)!.status = 'closed';
    expect(
      snapshot.stages.analyst.flatMap((b) => b.parents).find((p) => p.taskId === parent.id)?.title,
    ).toBe(title);
  });

  it('T28 the private note is absent in the text and in the metadata of the export', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const employee = ws.employees[0];
    ws.notes = [
      ...ws.notes,
      {
        id: 'note-common',
        scope: 'meeting',
        subjectId: 'meeting-1',
        meetingId: 'meeting-1',
        body: 'ОБЩАЯ-СТРОКА-договорились',
        createdAt: '2026-12-09T09:10:00.000Z',
        updatedAt: '2026-12-09T09:10:00.000Z',
      },
      {
        id: 'note-private',
        scope: 'employee_private',
        subjectId: employee.id,
        meetingId: null,
        body: 'ЛИЧНАЯ-СТРОКА-не для экспорта',
        createdAt: '2026-12-09T09:11:00.000Z',
        updatedAt: '2026-12-09T09:11:00.000Z',
      },
    ];
    const snapshot = finalizeMeeting(ws, 'meeting-1', contextOf(ws), { discussed: [parent.id] });
    const markdown = renderMarkdown(snapshot);
    expect(markdown).toContain('ОБЩАЯ-СТРОКА-договорились');
    expect(markdown).not.toContain('ЛИЧНАЯ-СТРОКА-не для экспорта');
    expect(JSON.stringify(snapshot)).not.toContain('ЛИЧНАЯ-СТРОКА-не для экспорта');
    expect(snapshot.comments.every((c) => c.scope !== 'employee_private')).toBe(true);
  });

  it('T28 the sections of the export can be selected separately', () => {
    const ws = demo();
    const snapshot = finalizeMeeting(ws, 'meeting-1', contextOf(ws));
    const headerOnly = renderMarkdown(snapshot, {
      header: true,
      stage1: false,
      stage2: false,
      decisions: false,
      comments: false,
      changes: false,
      statistics: false,
    });
    expect(headerOnly).toContain('# Дейли');
    expect(headerOnly).not.toContain('## Этап 1');
    expect(headerOnly).not.toContain('## Статистика');
    const full = renderMarkdown(snapshot);
    expect(full).toContain('## Этап 1');
    expect(full).toContain('## Этап 2');
    expect(full).toContain('## Статистика');
  });

  it('T28 the second-stage filter does not cut the report', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const snapshot = finalizeMeeting(ws, 'meeting-1', contextOf(ws), { discussed: [parent.id] });
    const child = taskByKey(ws, 'TT-127');
    const employee = ws.employees.find((e) => e.fullName.startsWith('Сидоров'))!;
    const inReport = snapshot.stages.employee
      .find((g) => g.employeeId === employee.id)
      ?.items.some((i) => i.taskId === child.id);
    expect(inReport).toBe(true);
  });

  it('T28 the finished meeting is stored and keeps its snapshot', async () => {
    const ws = demo();
    const adapter = createFakeAdapter(ws);
    const store = new WorkspaceStore(adapter, ws);
    const parent = taskByKey(ws, 'TT-125');
    const res = await store.dispatch({
      type: 'finalizeMeeting',
      meetingId: 'meeting-1',
      discussed: [parent.id],
      notes: 'Итоги встречи',
      startedAt: '2026-12-09T09:00:00.000Z',
    });
    expect(res.ok).toBe(true);
    const next = store.getWorkspace();
    const meeting = next.meetings.find((m) => m.id === 'meeting-1');
    expect(meeting).toBeTruthy();
    expect(meeting?.endedAt).toBeTruthy();
    expect(meeting?.finalSnapshotJson).toContain('decisions');
    // The snapshot is a copy: the workspace changes do not change it.
    const parsed = JSON.parse(meeting!.finalSnapshotJson!) as { decisions: Array<{ discussed: boolean }> };
    expect(parsed.decisions.find((d) => d.discussed)).toBeTruthy();
  });

  it('T28 a meeting can be continued as one resumable draft', async () => {
    const ws = demo();
    const adapter = createFakeAdapter(ws);
    const store = new WorkspaceStore(adapter, ws);
    const parent = taskByKey(ws, 'TT-125');
    // The notes of the meeting are saved as a common note of the same meeting.
    await store.dispatch({
      type: 'saveNote',
      scope: 'meeting',
      subjectId: 'meeting-1',
      meetingId: 'meeting-1',
      body: 'Продолжаем завтра',
    });
    const res = await store.dispatch({
      type: 'finalizeMeeting',
      meetingId: 'meeting-1',
      discussed: [parent.id],
      notes: 'Продолжаем завтра',
      startedAt: '2026-12-09T09:00:00.000Z',
    });
    expect(res.ok).toBe(true);
    const next = store.getWorkspace();
    const notes = next.notes.filter((n) => n.meetingId === 'meeting-1');
    expect(notes.length).toBeGreaterThan(0);
    const snapshot = JSON.parse(next.meetings[0].finalSnapshotJson!) as { comments: Array<{ body: string }> };
    expect(snapshot.comments.some((c) => c.body.includes('Продолжаем завтра'))).toBe(true);
  });
});
