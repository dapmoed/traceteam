import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import { finalizeMeeting, type MeetingSnapshot } from '../../src/application/meetingSnapshot';
import { buildExport, exportFiles } from '../../src/application/export';
import { analyticsView } from '../../src/application/analytics';
import { reportFilter } from '../../src/domain/reportFilter';
import { DEFAULT_SECTIONS, renderMarkdown } from '../../src/integrations/markdown';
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
    const markdown = renderMarkdown(snapshot as unknown as MeetingSnapshot);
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

  it('T28 review a snapshot keeps only the comments of its own meeting and never old task comments', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const employee = ws.employees[0];
    const createdAt = '2026-12-09T09:10:00.000Z';
    ws.notes = [
      ...ws.notes,
      {
        id: 'note-m1',
        scope: 'meeting',
        subjectId: 'meeting-1',
        meetingId: 'meeting-1',
        body: 'СТРОКА-ПЕРВОЙ-ВСТРЕЧИ',
        createdAt,
        updatedAt: createdAt,
      },
      {
        id: 'note-m2',
        scope: 'meeting',
        subjectId: 'meeting-2',
        meetingId: 'meeting-2',
        body: 'СТРОКА-ВТОРОЙ-ВСТРЕЧИ',
        createdAt,
        updatedAt: createdAt,
      },
      {
        id: 'note-foreign',
        scope: 'meeting',
        subjectId: 'meeting-3',
        meetingId: 'meeting-3',
        body: 'ЧУЖАЯ-СТРОКА-ТРЕТЬЕЙ-ВСТРЕЧИ',
        createdAt,
        updatedAt: createdAt,
      },
      {
        id: 'note-legacy',
        scope: 'meeting',
        subjectId: 'meeting-1',
        meetingId: null,
        body: 'ЛЕГАСИ-ПЕРВОЙ-ВСТРЕЧИ',
        createdAt,
        updatedAt: createdAt,
      },
      {
        id: 'note-task-m1',
        scope: 'task',
        subjectId: parent.id,
        meetingId: 'meeting-1',
        body: 'КОММЕНТАРИЙ-ЭТОЙ-ВСТРЕЧИ',
        createdAt,
        updatedAt: createdAt,
      },
      {
        id: 'note-task-old',
        scope: 'task',
        subjectId: parent.id,
        meetingId: null,
        body: 'СТАРЫЙ-КОММЕНТАРИЙ-ЗАДАЧИ',
        createdAt,
        updatedAt: createdAt,
      },
      {
        id: 'note-task-m2',
        scope: 'task',
        subjectId: parent.id,
        meetingId: 'meeting-2',
        body: 'КОММЕНТАРИЙ-ВТОРОЙ-ВСТРЕЧИ',
        createdAt,
        updatedAt: createdAt,
      },
      {
        id: 'note-private-review',
        scope: 'employee_private',
        subjectId: employee.id,
        meetingId: null,
        body: 'ЛИЧНАЯ-СТРОКА-НЕ-В-ОТЧЁТ',
        createdAt,
        updatedAt: createdAt,
      },
    ];

    const first = finalizeMeeting(ws, 'meeting-1', contextOf(ws, '2026-12-09T10:00:00.000Z'), {
      discussed: [parent.id],
    });
    const firstBodies = first.comments.map((c) => c.body);
    expect(firstBodies).toContain('СТРОКА-ПЕРВОЙ-ВСТРЕЧИ');
    expect(firstBodies).toContain('ЛЕГАСИ-ПЕРВОЙ-ВСТРЕЧИ');
    expect(firstBodies).toContain('КОММЕНТАРИЙ-ЭТОЙ-ВСТРЕЧИ');
    expect(firstBodies).not.toContain('СТРОКА-ВТОРОЙ-ВСТРЕЧИ');
    expect(firstBodies).not.toContain('ЧУЖАЯ-СТРОКА-ТРЕТЬЕЙ-ВСТРЕЧИ');
    expect(firstBodies).not.toContain('СТАРЫЙ-КОММЕНТАРИЙ-ЗАДАЧИ');
    expect(firstBodies).not.toContain('КОММЕНТАРИЙ-ВТОРОЙ-ВСТРЕЧИ');
    expect(JSON.stringify(first)).not.toContain('ЛИЧНАЯ-СТРОКА-НЕ-В-ОТЧЁТ');

    const second = finalizeMeeting(
      ws,
      'meeting-2',
      { ...contextOf(ws, '2026-12-09T11:00:00.000Z'), meetingId: 'meeting-2' },
      { discussed: [parent.id] },
    );
    const secondBodies = second.comments.map((c) => c.body);
    expect(secondBodies).toContain('СТРОКА-ВТОРОЙ-ВСТРЕЧИ');
    expect(secondBodies).toContain('КОММЕНТАРИЙ-ВТОРОЙ-ВСТРЕЧИ');
    expect(secondBodies).not.toContain('СТРОКА-ПЕРВОЙ-ВСТРЕЧИ');
    expect(secondBodies).not.toContain('ЛЕГАСИ-ПЕРВОЙ-ВСТРЕЧИ');
    expect(secondBodies).not.toContain('ЧУЖАЯ-СТРОКА-ТРЕТЬЕЙ-ВСТРЕЧИ');
    expect(secondBodies).not.toContain('СТАРЫЙ-КОММЕНТАРИЙ-ЗАДАЧИ');
    expect(secondBodies).not.toContain('КОММЕНТАРИЙ-ЭТОЙ-ВСТРЕЧИ');
    expect(JSON.stringify(second)).not.toContain('СТРОКА-ПЕРВОЙ-ВСТРЕЧИ');
    expect(JSON.stringify(second)).not.toContain('ЛИЧНАЯ-СТРОКА-НЕ-В-ОТЧЁТ');
  });

  it('T28 review changes and task notes inside a meeting belong to that meeting only', async () => {
    const ws = demo();
    const adapter = createFakeAdapter(ws);
    const store = new WorkspaceStore(adapter, ws);
    const parent = taskByKey(ws, 'TT-125');
    const child = taskByKey(ws, 'TT-127');

    const start = await store.dispatch(
      {
        type: 'startMeeting',
        meetingId: 'meeting-1',
        startedAt: '2026-12-09T09:00:00.000Z',
        previousEnd: null,
        agenda: [{ subjectKind: 'task', subjectId: parent.id }],
      },
      { meetingId: 'meeting-1', context: { now: '2026-12-09T09:00:00.000Z', today: '2026-12-09' } },
    );
    expect(start.ok).toBe(true);

    const inside = await store.dispatch(
      { type: 'setField', entity: 'task', id: child.id, field: 'title', value: 'Переименовано на встрече' },
      { meetingId: 'meeting-1', context: { now: '2026-12-09T10:00:00.000Z', today: '2026-12-09' } },
    );
    expect(inside.ok).toBe(true);

    const note = await store.dispatch(
      { type: 'saveNote', scope: 'task', subjectId: parent.id, body: 'КОММЕНТАРИЙ-НА-ВСТРЕЧЕ' },
      { meetingId: 'meeting-1', context: { now: '2026-12-09T10:05:00.000Z', today: '2026-12-09' } },
    );
    expect(note.ok).toBe(true);
    const savedNote = store.getWorkspace().notes.find((n) => n.body === 'КОММЕНТАРИЙ-НА-ВСТРЕЧЕ');
    expect(savedNote?.meetingId).toBe('meeting-1');

    // A change of the same day outside any meeting: the old time-based rule took it into the snapshot.
    const outside = await store.dispatch(
      { type: 'setField', entity: 'task', id: child.id, field: 'title', value: 'Переименовано вне встречи' },
      { context: { now: '2026-12-09T10:10:00.000Z', today: '2026-12-09' } },
    );
    expect(outside.ok).toBe(true);

    // A change of another meeting inside the same time window.
    const other = await store.dispatch(
      { type: 'setField', entity: 'task', id: child.id, field: 'title', value: 'Переименовано на другой встрече' },
      { meetingId: 'meeting-2', context: { now: '2026-12-09T10:15:00.000Z', today: '2026-12-09' } },
    );
    expect(other.ok).toBe(true);

    const finish = await store.dispatch(
      {
        type: 'finalizeMeeting',
        meetingId: 'meeting-1',
        discussed: [parent.id],
        notes: '',
        startedAt: '2026-12-09T09:00:00.000Z',
      },
      { meetingId: 'meeting-1', context: { now: '2026-12-09T11:00:00.000Z', today: '2026-12-09' } },
    );
    expect(finish.ok).toBe(true);

    const meeting = store.getWorkspace().meetings.find((m) => m.id === 'meeting-1')!;
    const snapshot = JSON.parse(meeting.finalSnapshotJson!) as {
      comments: Array<{ body: string }>;
      changes: Array<{ entityKind: string; entityId: string; type: string }>;
    };
    expect(snapshot.comments.some((c) => c.body === 'КОММЕНТАРИЙ-НА-ВСТРЕЧЕ')).toBe(true);
    // Only the three events of this meeting: meeting created, task updated, note created.
    expect(snapshot.changes).toHaveLength(3);
    expect(snapshot.changes.map((c) => `${c.entityKind}:${c.type}`).sort()).toEqual([
      'meeting:created',
      'note:created',
      'task:updated',
    ]);
    // The change outside the meeting and the change of the other meeting are not in the snapshot.
    const workspace = store.getWorkspace();
    const meeting1Events = workspace.events.filter((event) => event.meetingId === 'meeting-1');
    expect(meeting1Events.every((event) => event.at !== '2026-12-09T10:10:00.000Z')).toBe(true);
    expect(snapshot.changes.some((c) => c.entityKind === 'task' && c.entityId === child.id)).toBe(true);
  });

  it('T28 review the repeated Markdown of a stored meeting is identical for the same sections and keeps hidden rows', () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    const child = taskByKey(ws, 'TT-127');
    const snapshot = finalizeMeeting(ws, 'meeting-1', contextOf(ws), {
      discussed: [parent.id],
      notes: 'ОБЩАЯ-СТРОКА-ПОВТОР',
    });
    // The second stage row hidden by the UI filter is still present in the report.
    const employee = ws.employees.find((e) => e.fullName.startsWith('Сидоров'))!;
    expect(
      snapshot.stages.employee
        .find((group) => group.employeeId === employee.id)
        ?.items.some((item) => item.taskId === child.id),
    ).toBe(true);
    expect(renderMarkdown(snapshot)).toContain(child.title);

    const stored = JSON.parse(JSON.stringify(snapshot)) as typeof snapshot;
    const sections = { ...DEFAULT_SECTIONS, stage2: false };
    const first = renderMarkdown(snapshot, sections);
    const second = renderMarkdown(stored, sections);
    expect(second).toBe(first);
    expect(first).not.toContain('## Этап 2');
    expect(second).not.toContain('## Этап 2');
    const fullFirst = renderMarkdown(snapshot);
    const fullSecond = renderMarkdown(stored);
    expect(fullSecond).toBe(fullFirst);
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

  it('R10 startMeeting stores the local day and finalize keeps it', async () => {
    const ws = demo();
    const adapter = createFakeAdapter(ws);
    const store = new WorkspaceStore(adapter, ws);
    const parent = taskByKey(ws, 'TT-125');
    const start = await store.dispatch(
      {
        type: 'startMeeting',
        meetingId: 'meeting-new',
        startedAt: '2026-12-09T18:59:00.000Z',
        date: '2026-12-09',
        previousEnd: null,
        agenda: [{ subjectKind: 'task', subjectId: parent.id }],
      },
      {
        meetingId: 'meeting-new',
        context: { now: '2026-12-09T18:59:00.000Z', today: '2026-12-09' },
      },
    );
    expect(start.ok).toBe(true);
    expect(store.getWorkspace().meetings.find((m) => m.id === 'meeting-new')?.date).toBe('2026-12-09');

    // The meeting ends after local midnight, but keeps its start day and UTC end time.
    const finish = await store.dispatch(
      {
        type: 'finalizeMeeting',
        meetingId: 'meeting-new',
        discussed: [parent.id],
        notes: '',
        startedAt: '2026-12-09T18:59:00.000Z',
      },
      {
        meetingId: 'meeting-new',
        context: { now: '2026-12-10T00:05:00.000Z', today: '2026-12-10' },
      },
    );
    expect(finish.ok).toBe(true);
    const meeting = store.getWorkspace().meetings.find((m) => m.id === 'meeting-new')!;
    expect(meeting.date).toBe('2026-12-09');
    expect(meeting.endedAt).toBe('2026-12-10T00:05:00.000Z');
    const snapshot = JSON.parse(meeting.finalSnapshotJson!) as { date: string; finishedAt: string };
    expect(snapshot.date).toBe('2026-12-09');
    expect(snapshot.finishedAt).toBe('2026-12-10T00:05:00.000Z');
  });

  it('R10 a stored meeting day is used by the snapshot instead of ctx.today', async () => {
    const ws = demo();
    const parent = taskByKey(ws, 'TT-125');
    ws.meetings.push({
      id: 'meeting-day',
      startedAt: '2026-12-09T18:59:00.000Z',
      endedAt: null,
      previousEnd: null,
      stage: 1,
      cursorId: null,
      notes: '',
      finalSnapshotJson: null,
      date: '2026-12-09',
    });
    const adapter = createFakeAdapter(ws);
    const store = new WorkspaceStore(adapter, ws);
    const finish = await store.dispatch(
      {
        type: 'finalizeMeeting',
        meetingId: 'meeting-day',
        discussed: [parent.id],
        notes: '',
        startedAt: '2026-12-09T18:59:00.000Z',
      },
      {
        meetingId: 'meeting-day',
        context: { now: '2026-12-10T00:05:00.000Z', today: '2026-12-10' },
      },
    );
    expect(finish.ok).toBe(true);
    const meeting = store.getWorkspace().meetings.find((m) => m.id === 'meeting-day')!;
    expect(meeting.date).toBe('2026-12-09');
    expect((JSON.parse(meeting.finalSnapshotJson!) as { date: string }).date).toBe('2026-12-09');
  });

  it('R12 a private note of stage 2 is kept for the owner and absent from snapshot and exports', async () => {
    const ws = demo();
    const adapter = createFakeAdapter(ws);
    const store = new WorkspaceStore(adapter, ws);
    const parent = taskByKey(ws, 'TT-125');
    const employee = ws.employees.find((e) => e.fullName.startsWith('Сидоров'))!;
    const privateText = 'ЛИЧНАЯ-Р12-ЭКСПОРТ';

    const saved = await store.dispatch({
      type: 'saveNote',
      scope: 'employee_private',
      subjectId: employee.id,
      meetingId: null,
      body: privateText,
    });
    expect(saved.ok).toBe(true);
    const note = store.getWorkspace().notes.find((n) => n.body === privateText)!;
    expect(note.scope).toBe('employee_private');
    expect(note.subjectId).toBe(employee.id);
    expect(note.meetingId).toBeNull();
    expect(
      store.getWorkspace().events.find((event) => event.entityId === note.id)?.meetingId,
    ).toBeNull();

    const start = await store.dispatch(
      {
        type: 'startMeeting',
        meetingId: 'meeting-1',
        startedAt: '2026-12-09T09:00:00.000Z',
        date: '2026-12-09',
        previousEnd: null,
        agenda: [{ subjectKind: 'task', subjectId: parent.id }],
      },
      {
        meetingId: 'meeting-1',
        context: { now: '2026-12-09T09:00:00.000Z', today: '2026-12-09' },
      },
    );
    expect(start.ok).toBe(true);
    const finish = await store.dispatch(
      {
        type: 'finalizeMeeting',
        meetingId: 'meeting-1',
        discussed: [parent.id],
        notes: '',
        startedAt: '2026-12-09T09:00:00.000Z',
      },
      {
        meetingId: 'meeting-1',
        context: { now: '2026-12-09T10:00:00.000Z', today: '2026-12-09' },
      },
    );
    expect(finish.ok).toBe(true);
    const next = store.getWorkspace();
    const meeting = next.meetings.find((m) => m.id === 'meeting-1')!;
    const snapshot = JSON.parse(meeting.finalSnapshotJson!) as {
      date: string;
      comments: Array<{ body: string; scope: string }>;
    };
    expect(snapshot.date).toBe('2026-12-09');
    expect(JSON.stringify(snapshot)).not.toContain(privateText);
    expect(snapshot.comments.every((c) => c.scope !== 'employee_private')).toBe(true);
    const markdown = renderMarkdown(snapshot as unknown as MeetingSnapshot);
    expect(markdown).not.toContain(privateText);
    expect(markdown).toContain('## Этап 2');

    const filter = reportFilter({ from: '2026-12-07', to: '2026-12-13' });
    const view = analyticsView(next, filter);
    const book = buildExport(next, view, filter);
    const xlsx = exportFiles(book, 'xlsx');
    expect(JSON.stringify(xlsx)).not.toContain(privateText);
    const csv = exportFiles(book, 'csv');
    for (const file of csv) {
      expect(String(file.content ?? '')).not.toContain(privateText);
    }
    // The note itself is still available to the owner's workspace.
    expect(next.notes.some((n) => n.body === privateText && n.subjectId === employee.id)).toBe(true);
  });
});
