/**
 * T37 — the phone: reading only and the local copy.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { err, ok, type Result } from '../../src/application/contracts';
import { analyticsView, hours } from '../../src/application/analytics';
import { reportFilter } from '../../src/domain/reportFilter';
import { percentText } from '../../src/domain/capacityReport';
import { queryTree } from '../../src/domain/taskQuery';
import { Phone } from '../../src/app/Phone';
import { makePhoneDemo } from '../../src/dev/phoneDemo';
import {
  PHONE_ACTIVE_KEY,
  PHONE_COPY_KEY,
  PHONE_META_KEY,
  PHONE_VERSION_PREFIX,
  clearCopy,
  createNativePhoneBridge,
  defaultPhoneConfig,
  publishCopy,
  readConfig,
  readCopy,
  readWorkspace,
  writeConfig,
  type PhoneBridge,
  type PhoneRefreshResult,
} from '../../src/platform/phoneStore';
import type { SnapshotV1 } from '../../src/platform/snapshot';
import { formatDisplayMoment } from '../../src/platform/displayDate';
import {
  barsOf,
  daysOf,
  mondayOf,
  tasksOn,
  twoMonthsRange,
  weekdayOf,
  weeksOf,
} from '../../src/features/phone/grid';

const TODAY = '2026-12-09';

function snapshotOf(payload: unknown): SnapshotV1 {
  return {
    schemaVersion: 1,
    serverId: 'srv-1',
    datasetId: 'dataset-1',
    generationId: 'generation-1',
    rev: 12,
    createdAt: '2026-12-09T10:00:00Z',
    asOfDay: TODAY,
    payload: { ...(payload as object), datasetId: 'dataset-1', generationId: 'generation-1' },
  };
}

function versionKeys(): string[] {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (key && key.startsWith(PHONE_VERSION_PREFIX)) keys.push(key);
  }
  return keys;
}

describe('T37 the local copy of the phone', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('T37 the copy is published and read back', () => {
    const ws = makePhoneDemo();
    const snapshot = snapshotOf(ws);
    const result = publishCopy(snapshot, {
      serverId: snapshot.serverId,
      datasetId: snapshot.datasetId,
      generationId: snapshot.generationId,
      rev: snapshot.rev,
    });
    expect(result.ok).toBe(true);
    expect(readWorkspace()?.asOfDay).toBe(TODAY);
  });

  it('T37 the copy of another server is refused', () => {
    const ws = makePhoneDemo();
    const snapshot = snapshotOf(ws);
    const result = publishCopy(snapshot, {
      serverId: 'another-server',
      datasetId: snapshot.datasetId,
      generationId: snapshot.generationId,
      rev: snapshot.rev,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('SNAPSHOT_UNTRUSTED_SERVER');
    // The previous copy is not replaced by a copy that failed the check.
    expect(readWorkspace()).toBeNull();
  });

  it('T37 the old revision is refused and the copy stays', () => {
    const ws = makePhoneDemo();
    const snapshot = snapshotOf(ws);
    publishCopy(snapshot, {
      serverId: snapshot.serverId,
      datasetId: snapshot.datasetId,
      generationId: snapshot.generationId,
      rev: snapshot.rev,
    });
    const older = { ...snapshot, rev: snapshot.rev - 1 };
    const result = publishCopy(older, {
      serverId: older.serverId,
      datasetId: older.datasetId,
      generationId: older.generationId,
      rev: snapshot.rev,
    });
    expect(result.ok).toBe(false);
    expect(readWorkspace()?.rev).toBe(12);
  });

  it('T37 the copy is removed on request', () => {
    const ws = makePhoneDemo();
    const snapshot = snapshotOf(ws);
    publishCopy(snapshot, {
      serverId: snapshot.serverId,
      datasetId: snapshot.datasetId,
      generationId: snapshot.generationId,
      rev: snapshot.rev,
    });
    clearCopy();
    expect(readWorkspace()).toBeNull();
  });

  it('T37 the previous pair without the pointer is readable and upgraded (R15)', () => {
    const ws = makePhoneDemo();
    const snapshot = snapshotOf(ws);
    localStorage.setItem(PHONE_COPY_KEY, JSON.stringify(snapshot));
    localStorage.setItem(
      PHONE_META_KEY,
      JSON.stringify({
        lastSuccessAt: 1_700_000_050,
        rev: snapshot.rev,
        generationId: snapshot.generationId,
        asOfDay: snapshot.asOfDay,
      }),
    );
    expect(localStorage.getItem(PHONE_ACTIVE_KEY)).toBeNull();
    expect(readWorkspace()?.rev).toBe(12);

    const next = { ...snapshot, rev: 13, asOfDay: '2026-12-10', payload: { ...(snapshot.payload as object), rev: 13, asOfDay: '2026-12-10' } };
    const result = publishCopy(next, {
      serverId: next.serverId,
      datasetId: next.datasetId,
      generationId: next.generationId,
      rev: next.rev,
    });
    expect(result.ok).toBe(true);
    expect(localStorage.getItem(PHONE_ACTIVE_KEY)).not.toBeNull();
    expect(readCopy()?.rev).toBe(13);
    expect(readCopy()?.asOfDay).toBe('2026-12-10');
    // The previous pair of keys stays as the last consistent copy.
    expect(localStorage.getItem(PHONE_COPY_KEY)).not.toBeNull();
  });

  it('T37 an interrupted publication keeps the previous consistent pair (R15)', () => {
    const ws = makePhoneDemo();
    const snapshot = snapshotOf(ws);
    const trusted = {
      serverId: snapshot.serverId,
      datasetId: snapshot.datasetId,
      generationId: snapshot.generationId,
      rev: snapshot.rev,
    };
    expect(publishCopy(snapshot, trusted).ok).toBe(true);
    const pointerBefore = localStorage.getItem(PHONE_ACTIVE_KEY);
    expect(pointerBefore).not.toBeNull();
    const next = { ...snapshot, rev: 13, asOfDay: '2026-12-10', payload: { ...(snapshot.payload as object), rev: 13, asOfDay: '2026-12-10' } };
    const nextTrusted = { ...trusted, rev: 13 };

    // The metadata of the new version is not written: the publication fails
    // before the switch and the old pointer and pair stay in place.
    const originalSet = localStorage.setItem.bind(localStorage);
    const spyMeta = vi.spyOn(localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (key.startsWith(PHONE_VERSION_PREFIX) && key.endsWith('.meta')) {
        throw new Error('Хранилище заполнено');
      }
      originalSet(key, value);
    });
    const failedMeta = publishCopy(next, nextTrusted);
    spyMeta.mockRestore();
    expect(failedMeta.ok).toBe(false);
    if (!failedMeta.ok) expect(failedMeta.error.code).toBe('COPY_FAILED');
    expect(localStorage.getItem(PHONE_ACTIVE_KEY)).toBe(pointerBefore);
    expect(readWorkspace()?.rev).toBe(12);
    // The prepared but unconfirmed version is cleaned up.
    expect(versionKeys()).toHaveLength(2);

    // The switch itself fails: the previous pair stays consistent.
    const spyPointer = vi.spyOn(localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (key === PHONE_ACTIVE_KEY) throw new Error('Хранилище заполнено');
      originalSet(key, value);
    });
    const failedPointer = publishCopy(next, nextTrusted);
    spyPointer.mockRestore();
    expect(failedPointer.ok).toBe(false);
    if (!failedPointer.ok) expect(failedPointer.error.code).toBe('COPY_FAILED');
    expect(localStorage.getItem(PHONE_ACTIVE_KEY)).toBe(pointerBefore);
    const active = JSON.parse(localStorage.getItem(PHONE_ACTIVE_KEY)!) as {
      version: string;
      rev: number;
      generationId: string;
      asOfDay: string;
      lastSuccessAt: number;
    };
    const storedCopy = JSON.parse(
      localStorage.getItem(`${PHONE_VERSION_PREFIX}${active.version}.copy`)!,
    ) as SnapshotV1;
    // Generation, revision, day, moment and content describe one version.
    expect(active.rev).toBe(12);
    expect(storedCopy.rev).toBe(12);
    expect(active.generationId).toBe(storedCopy.generationId);
    expect(active.asOfDay).toBe(storedCopy.asOfDay);
    expect(active.lastSuccessAt).toBeGreaterThan(0);
    expect(versionKeys()).toHaveLength(2);

    // A successful retry switches to the new version and keeps the previous one.
    const retried = publishCopy(next, nextTrusted);
    expect(retried.ok).toBe(true);
    expect(readCopy()?.rev).toBe(13);
    expect(versionKeys()).toHaveLength(4);
  });

  it('T37 a damaged active pair is not read as a consistent copy (R15)', () => {
    const ws = makePhoneDemo();
    const snapshot = snapshotOf(ws);
    const trusted = {
      serverId: snapshot.serverId,
      datasetId: snapshot.datasetId,
      generationId: snapshot.generationId,
      rev: snapshot.rev,
    };
    expect(publishCopy(snapshot, trusted).ok).toBe(true);
    const pointer = JSON.parse(localStorage.getItem(PHONE_ACTIVE_KEY)!) as { version: string };
    const copyKey = `${PHONE_VERSION_PREFIX}${pointer.version}.copy`;
    const stored = JSON.parse(localStorage.getItem(copyKey)!) as SnapshotV1;
    localStorage.setItem(copyKey, JSON.stringify({ ...stored, rev: 99 }));
    expect(readWorkspace()).toBeNull();
  });

  it('T37 the local configuration of the phone is kept on the device', () => {
    const config = writeConfig({ view: 'week', employeeId: 'emp-1', day: '2026-12-09' });
    expect(config.view).toBe('week');
    expect(readConfig()).toEqual(config);
  });
});

describe('T37 the grid of the phone', () => {
  it('T37 the days of the range and the monday of the week', () => {
    expect(mondayOf('2026-12-09')).toBe('2026-12-07');
    expect(daysOf('2026-12-07', '2026-12-13')).toHaveLength(7);
    const range = twoMonthsRange('2026-12-09');
    expect(range.from <= '2026-12-01').toBe(true);
    expect(range.to >= '2026-12-31').toBe(true);
  });

  it('T37 Sidorov has three parallel works on 9 December', () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей');
    expect(siderov).toBeTruthy();
    const bars = tasksOn(ws, siderov!.id, TODAY);
    const keys = bars.map((bar) => bar.jiraKey).sort();
    expect(keys).toEqual(['TT-127', 'TT-130', 'TT-152']);
  });

  it('T37 the bars of the range are of the planned periods', () => {
    const ws = makePhoneDemo();
    const bars = barsOf(ws, '2026-12-07', '2026-12-13');
    const key = bars.find((bar) => bar.jiraKey === 'TT-127');
    expect(key?.start).toBe('2026-12-09');
    expect(key?.end).toBe('2026-12-11');
  });
});

describe('T37 the screen of the phone', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('T37 the plan shows the employee, the day and the three works', async () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    render(<Phone ws={ws} lastSuccessAt={1_700_000_000} />);

    // The view is two months by default.
    expect(screen.getByTestId('phone-view-twoMonths')).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByTestId(`phone-employee-${siderov.id}`));
    fireEvent.click(screen.getByTestId(`phone-day-${siderov.id}-${TODAY}`));
    await waitFor(() =>
      expect(screen.getByTestId('phone-task-TT-127')).toBeInTheDocument(),
    );
    expect(screen.getByTestId('phone-task-TT-152')).toBeInTheDocument();
    expect(screen.getByTestId('phone-task-TT-130')).toBeInTheDocument();
  });

  it('T37 the choice survives the change of the view', async () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    render(<Phone ws={ws} />);

    fireEvent.click(screen.getByTestId(`phone-employee-${siderov.id}`));
    fireEvent.click(screen.getByTestId(`phone-day-${siderov.id}-${TODAY}`));
    fireEvent.click(screen.getByTestId('phone-view-week'));
    await waitFor(() => expect(screen.getByTestId('phone-week')).toBeInTheDocument());
    // The employee and the day are the same after the change of the view.
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('Сидоров');
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('9 декабря');

    fireEvent.click(screen.getByTestId('phone-view-employee'));
    await waitFor(() => expect(screen.getByTestId('phone-calendar')).toBeInTheDocument());
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('Сидоров');
  });

  it('T37 the card of the task opens by the key and shows the history', async () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    render(<Phone ws={ws} />);

    fireEvent.click(screen.getByTestId(`phone-employee-${siderov.id}`));
    fireEvent.click(screen.getByTestId(`phone-day-${siderov.id}-${TODAY}`));
    fireEvent.click(screen.getByTestId('phone-task-TT-127'));
    await waitFor(() => expect(screen.getByTestId('phone-task-reader')).toBeInTheDocument());
    expect(screen.getByTestId('phone-reader-title')).toHaveTextContent('TT-127');
    expect(screen.getByTestId('phone-reader-history')).toBeInTheDocument();
    // There is no command of a change on the phone.
    expect(screen.queryByText(/Сохранить|Удалить|Создать задачу/)).toBeNull();
  });

  it('T37 the team shows all private notes of the owner and none for others (№02)', async () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    const ivanov = ws.employees.find((employee) => employee.fullName === 'Иванов Илья')!;
    const ownerNotes = ws.notes.filter(
      (note) => note.scope === 'employee_private' && note.subjectId === siderov.id,
    );
    expect(ownerNotes).toHaveLength(2);
    render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId('phone-nav-team'));
    await waitFor(() => expect(screen.getByTestId('phone-team')).toBeInTheDocument());
    for (const note of ownerNotes) {
      expect(screen.getByTestId(`phone-team-note-${siderov.id}-${note.id}`)).toHaveTextContent(
        note.body,
      );
    }
    expect(screen.queryByTestId(`phone-team-notes-${ivanov.id}`)).toBeNull();
    // The task notes do not move to the team section.
    expect(screen.getByTestId('phone-team')).not.toHaveTextContent(
      'Проверить повторную отправку при таймауте.',
    );
  });

  it('T37 a deleted private note disappears while the other one stays (№02)', async () => {
    const base = makePhoneDemo();
    const siderov = base.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    const ownerNotes = base.notes.filter(
      (note) => note.scope === 'employee_private' && note.subjectId === siderov.id,
    );
    const removed = ownerNotes[1];
    const kept = ownerNotes[0];
    const ws = { ...base, notes: base.notes.filter((note) => note.id !== removed.id) };
    render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId('phone-nav-team'));
    await waitFor(() => expect(screen.getByTestId('phone-team')).toBeInTheDocument());
    expect(screen.getByTestId(`phone-team-note-${siderov.id}-${kept.id}`)).toHaveTextContent(
      kept.body,
    );
    expect(screen.queryByTestId(`phone-team-note-${siderov.id}-${removed.id}`)).toBeNull();
  });

  it('T37 the lower navigation opens the five sections', async () => {
    const ws = makePhoneDemo();
    render(<Phone ws={ws} />);
    for (const [id, testId] of [
      ['tasks', 'phone-tasks'],
      ['team', 'phone-team'],
      ['analytics', 'phone-analytics'],
      ['more', 'phone-more'],
    ] as const) {
      fireEvent.click(screen.getByTestId(`phone-nav-${id}`));
      await waitFor(() => expect(screen.getByTestId(testId)).toBeInTheDocument());
    }
  });

  it('R16 the visible period has its own anchor and moves in all three views', async () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId(`phone-employee-${siderov.id}`));
    fireEvent.click(screen.getByTestId(`phone-day-${siderov.id}-${TODAY}`));

    // The employee calendar: December -> November -> December -> January -> February.
    fireEvent.click(screen.getByTestId('phone-view-employee'));
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('Ноябрь — декабрь 2026');
    fireEvent.click(screen.getByTestId('phone-period-prev'));
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('Октябрь — ноябрь 2026');
    fireEvent.click(screen.getByTestId('phone-calendar-day-2026-11-09'));
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('Сидоров');
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('9 ноября');
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('Октябрь — ноябрь 2026');
    fireEvent.click(screen.getByTestId('phone-period-next'));
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('Ноябрь — декабрь 2026');
    fireEvent.click(screen.getByTestId('phone-calendar-day-2026-12-09'));
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('9 декабря');
    fireEvent.click(screen.getByTestId('phone-period-next'));
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('Декабрь 2026 — январь 2027');
    expect(screen.getByTestId('phone-calendar-day-2027-01-09')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('phone-period-next'));
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('Январь — февраль 2027');
    expect(screen.getByTestId('phone-calendar-day-2027-02-28')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('phone-day-today'));
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('Ноябрь — декабрь 2026');
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('9 декабря');
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('Сидоров');

    // The week: the header moves by whole weeks and the choice stays.
    fireEvent.click(screen.getByTestId('phone-view-week'));
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('7–13 декабря 2026');
    fireEvent.click(screen.getByTestId('phone-period-prev'));
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('30 ноября – 6 декабря 2026');
    for (let i = 0; i < 3; i += 1) fireEvent.click(screen.getByTestId('phone-period-prev'));
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('9–15 ноября 2026');
    fireEvent.click(screen.getByTestId('phone-week-day-2026-11-11'));
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('11 ноября');
    for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByTestId('phone-period-next'));
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('7–13 декабря 2026');
    fireEvent.click(screen.getByTestId('phone-week-day-2026-12-09'));
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('9 декабря');

    // The two months view: the range moves by a month and keeps the employee.
    fireEvent.click(screen.getByTestId('phone-view-twoMonths'));
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('Ноябрь — декабрь 2026');
    fireEvent.click(screen.getByTestId('phone-period-prev'));
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('Октябрь — ноябрь 2026');
    expect(screen.getByTestId(`phone-day-${siderov.id}-2026-11-09`)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('phone-period-next'));
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('Ноябрь — декабрь 2026');
    expect(screen.getByTestId(`phone-day-${siderov.id}-2026-12-09`)).toBeInTheDocument();
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('Сидоров');
  });

  it('R18 the labels of the two months are Mondays on a shared grid and the calendar splits months', () => {
    const ws = makePhoneDemo();
    render(<Phone ws={ws} />);
    // The range around 9 December is aligned by whole Monday-to-Sunday weeks.
    expect(twoMonthsRange('2026-12-09')).toEqual({ from: '2026-11-02', to: '2027-01-03' });
    const aligned = weeksOf(daysOf('2026-11-02', '2027-01-03'));
    expect(aligned).toHaveLength(9);
    for (const week of aligned) {
      expect(week).toHaveLength(7);
      expect(weekdayOf(week[0])).toBe('Пн');
      expect(weekdayOf(week[6])).toBe('Вс');
    }
    // A month that starts on Monday keeps its first day in the first week.
    expect(twoMonthsRange('2026-07-10').from).toBe('2026-06-01');

    // Only Mondays are signed, with the date in the accessible label.
    expect(screen.getByTestId('phone-week-label-2026-11-02')).toHaveTextContent('2');
    expect(screen.getByTestId('phone-week-label-2026-11-09')).toHaveTextContent('9');
    expect(screen.getByTestId('phone-week-label-2026-11-16')).toHaveTextContent('16');
    expect(screen.queryByTestId('phone-week-label-2026-11-01')).toBeNull();
    expect(screen.queryByTestId('phone-week-label-2026-11-03')).toBeNull();
    expect(screen.getByTestId('phone-week-label-2026-11-02')).toHaveAttribute(
      'title',
      '2 ноября 2026',
    );
    expect(screen.getByTestId('phone-week-label-2026-11-02')).toHaveAttribute(
      'aria-label',
      '2 ноября 2026',
    );
    // The months are signed above the weeks.
    expect(screen.getByTestId('phone-month-segment-2026-11')).toHaveTextContent('Ноябрь');
    expect(screen.getByTestId('phone-month-segment-2026-12')).toHaveTextContent('Декабрь');

    // The calendar of the employee shows two separate months with weekdays.
    fireEvent.click(screen.getByTestId('phone-view-employee'));
    const november = screen.getByTestId('phone-calendar-month-2026-11');
    const december = screen.getByTestId('phone-calendar-month-2026-12');
    expect(november).toHaveTextContent('Ноябрь 2026');
    expect(december).toHaveTextContent('Декабрь 2026');
    expect(screen.getByTestId('phone-calendar-weekdays-2026-11')).toHaveTextContent('Пн');
    expect(screen.getByTestId('phone-calendar-weekdays-2026-11')).toHaveTextContent('Вс');
    // November 2026 starts on Sunday: six empty cells before the 1st and the
    // month fills six whole weeks. December starts on Tuesday.
    const novemberCells = november.querySelector('.phone-calendar-grid')!.children;
    expect(novemberCells).toHaveLength(42);
    expect(novemberCells[0]).toHaveClass('phone-calendar-pad');
    expect(novemberCells[6]).toHaveAttribute('data-testid', 'phone-calendar-day-2026-11-01');
    const decemberCells = december.querySelector('.phone-calendar-grid')!.children;
    expect(decemberCells).toHaveLength(35);
    expect(decemberCells[0]).toHaveClass('phone-calendar-pad');
    expect(decemberCells[1]).toHaveAttribute('data-testid', 'phone-calendar-day-2026-12-01');
  });

  it('R19 the row height follows the lanes and the narrow bars keep the full key in the list', () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    const ivanov = ws.employees.find((employee) => employee.fullName === 'Иванов Илья')!;
    render(<Phone ws={ws} />);
    const siderovTrack = screen
      .getByTestId(`phone-day-${siderov.id}-${TODAY}`)
      .closest('.phone-months-track') as HTMLElement;
    const ivanovTrack = screen
      .getByTestId(`phone-day-${ivanov.id}-${TODAY}`)
      .closest('.phone-months-track') as HTMLElement;
    // Three parallel works of Sidorov give three lanes: 3 * 16 + 2.
    expect(siderovTrack.style.height).toBe('50px');
    expect(ivanovTrack.style.height).toBe('18px');
    const bar = screen.getByTestId('phone-bar-TT-127');
    expect(bar.textContent).toBe('');
    expect(bar).toHaveAttribute('title', 'TT-127 · Реализация SMTP-коннектора');
    expect(bar).toHaveAttribute('aria-label', 'TT-127 · Реализация SMTP-коннектора');
    // The full name of the task is available in the list under the grid.
    fireEvent.click(screen.getByTestId(`phone-day-${siderov.id}-${TODAY}`));
    expect(screen.getByTestId('phone-task-TT-127')).toHaveTextContent(
      'TT-127 · Реализация SMTP-коннектора',
    );
    // In the week the row is as high as its lanes: 3 * 20 + 2.
    fireEvent.click(screen.getByTestId('phone-view-week'));
    const weekRow = screen.getByTestId(`phone-week-row-${siderov.id}`);
    const weekBars = weekRow.querySelector('.phone-week-bars') as HTMLElement;
    expect(weekBars.style.height).toBe('62px');
    expect(screen.getByTestId('phone-week-bar-TT-127')).toHaveTextContent('TT-127');
  });

  it('R19 five parallel works get five lanes and stay inside the row in both dense and week views', () => {
    const base = makePhoneDemo();
    const siderov = base.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    const workDev = base.workTypes.find((type) => type.name === 'Разработка')!;
    const extraTasks = [1, 2].map((index) => ({
      id: `00000000-0000-4000-8000-00000000100${index}`,
      kind: 'atomic' as const,
      parentId: null,
      title: `Пятая параллельная работа ${index}`,
      description: null,
      jiraKey: `TT-14${index}`,
      position: 3 + index,
      createdAt: '2026-12-01T09:00:00.000Z',
      trashGroupId: null,
    }));
    const extraAtomics = extraTasks.map((task) => ({
      taskId: task.id,
      workTypeId: workDev.id,
      status: 'active' as const,
      firstStartedOn: '2026-12-09',
      firstPlan: [
        { id: `${task.id}-plan`, start: '2026-12-09', end: '2026-12-10', workDays: 2, gapBefore: 0 },
      ],
      latestCycleId: `${task.id}-cycle`,
    }));
    const extraCycles = extraTasks.map((task) => ({
      id: `${task.id}-cycle`,
      taskId: task.id,
      sequence: 1,
      employeeId: siderov.id,
      estimateMin: 240,
      requestedDays: null,
      periods: [
        { id: `${task.id}-period`, start: '2026-12-09', end: '2026-12-10', workDays: 2, gapBefore: 0 },
      ],
      openedOn: '2026-12-09',
      closedOn: null,
      frozenAllocation: null,
    }));
    const ws = {
      ...base,
      tasks: [...base.tasks, ...extraTasks],
      atomics: [...base.atomics, ...extraAtomics],
      cycles: [...base.cycles, ...extraCycles],
    };
    render(<Phone ws={ws} />);
    const track = screen
      .getByTestId(`phone-day-${siderov.id}-${TODAY}`)
      .closest('.phone-months-track') as HTMLElement;
    // 5 lanes: 5 * 16 + 2.
    expect(track.style.height).toBe('82px');
    // The range also includes TT-131 of 14–15 December, which shares a free lane.
    const bars = track.querySelectorAll('.phone-bar');
    expect(bars).toHaveLength(6);
    const tops = new Set<string>();
    for (const bar of bars) {
      const style = (bar as HTMLElement).style;
      expect(parseInt(style.top, 10)).toBeGreaterThanOrEqual(0);
      expect(parseInt(style.top, 10)).toBeLessThanOrEqual(5 * 16);
      tops.add(style.top);
    }
    expect(tops.size).toBe(5);

    // In the week the same five lanes give 5 * 20 + 2 and each bar keeps the key.
    fireEvent.click(screen.getByTestId('phone-view-week'));
    const weekRow = screen.getByTestId(`phone-week-row-${siderov.id}`);
    const weekBars = weekRow.querySelector('.phone-week-bars') as HTMLElement;
    expect(weekBars.style.height).toBe('102px');
    expect(weekRow.querySelectorAll('.phone-week-bar')).toHaveLength(5);
    const weekTop = new Set<string>();
    for (const bar of weekRow.querySelectorAll('.phone-week-bar')) {
      weekTop.add((bar as HTMLElement).style.top);
      expect(parseInt((bar as HTMLElement).style.top, 10)).toBeLessThanOrEqual(5 * 20);
    }
    expect(weekTop.size).toBe(5);
  });

  it('R20 the day tasks invite to choose and a day tap selects its employee and date in one step', () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    const ivanov = ws.employees.find((employee) => employee.fullName === 'Иванов Илья')!;
    const first = render(<Phone ws={ws} />);
    expect(screen.getByTestId('phone-day-tasks-invite')).toBeInTheDocument();
    expect(screen.queryByTestId('phone-day-tasks-empty')).toBeNull();

    // A tap on the day of another row selects the employee and the day together.
    fireEvent.click(screen.getByTestId(`phone-day-${ivanov.id}-${TODAY}`));
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('Иванов');
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('9 декабря');
    expect(screen.getByTestId(`phone-employee-${ivanov.id}`)).toHaveClass('is-active');
    expect(screen.getByTestId(`phone-day-${ivanov.id}-${TODAY}`)).toHaveClass('is-selected');
    expect(screen.getByTestId('phone-day-tasks-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('phone-day-tasks-invite')).toBeNull();

    // The pair survives the restart of the screen.
    first.unmount();
    render(<Phone ws={ws} />);
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('Иванов');
    expect(screen.getByTestId(`phone-employee-${ivanov.id}`)).toHaveClass('is-active');
    expect(screen.getByTestId(`phone-day-${ivanov.id}-${TODAY}`)).toHaveClass('is-selected');

    // One tap on the day of Sidorov gives the same three works.
    fireEvent.click(screen.getByTestId(`phone-day-${siderov.id}-${TODAY}`));
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('Сидоров');
    expect(screen.getByTestId('phone-task-TT-127')).toBeInTheDocument();
    expect(screen.getByTestId('phone-task-TT-152')).toBeInTheDocument();
    expect(screen.getByTestId('phone-task-TT-130')).toBeInTheDocument();
  });

  it('R17 the card uses the current cycle in both orders of cycles and matches the registry', () => {
    const base = makePhoneDemo();
    const siderov = base.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    const ivanov = base.employees.find((employee) => employee.fullName === 'Иванов Илья')!;
    const taskId = base.tasks.find((task) => task.jiraKey === 'TT-127')!.id;
    const secondCycle = {
      id: '00000000-0000-4000-8000-000000000939',
      taskId,
      sequence: 2,
      employeeId: ivanov.id,
      estimateMin: 300,
      requestedDays: null,
      periods: [
        {
          id: '00000000-0000-4000-8000-000000000929',
          start: '2026-12-14',
          end: '2026-12-15',
          workDays: 2,
          gapBefore: 0,
        },
      ],
      openedOn: '2026-12-14',
      closedOn: null,
      frozenAllocation: null,
    };
    for (const order of ['ascending', 'descending'] as const) {
      const cycles =
        order === 'ascending' ? [...base.cycles, secondCycle] : [secondCycle, ...base.cycles];
      const ws = {
        ...base,
        cycles,
        atomics: base.atomics.map((atomic) =>
          atomic.taskId === taskId ? { ...atomic, latestCycleId: secondCycle.id } : atomic,
        ),
      };
      const view = render(<Phone ws={ws} />);
      fireEvent.click(screen.getByTestId('phone-nav-tasks'));
      fireEvent.change(screen.getByTestId('phone-search'), { target: { value: 'TT-127' } });
      fireEvent.click(screen.getByTestId('phone-registry-TT-127'));
      expect(screen.getByTestId('phone-reader-status')).toHaveTextContent('В работе');
      expect(screen.getByTestId('phone-reader-owner')).toHaveTextContent('Иванов Илья');
      expect(screen.getByTestId('phone-reader-estimate')).toHaveTextContent('300 мин');
      expect(screen.getByTestId('phone-reader-periods')).toHaveTextContent(
        '14.12.2026 — 15.12.2026',
      );
      fireEvent.click(screen.getByTestId('phone-task-close'));
      expect(screen.getByTestId('phone-registry-row-TT-127')).toHaveTextContent('В работе');
      expect(screen.getByTestId('phone-registry-row-TT-127')).toHaveTextContent('Иванов Илья');
      view.unmount();
    }
    expect(siderov.fullName).toBe('Сидоров Алексей');
  });

  it('R17 a composite parent shows the computed status and progress in the card', () => {
    const base = makePhoneDemo();
    const siderov = base.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    const compositeId = '00000000-0000-4000-8000-000000000999';
    const tt127 = base.tasks.find((task) => task.jiraKey === 'TT-127')!;
    const tt131 = base.tasks.find((task) => task.jiraKey === 'TT-131')!;
    const ws = {
      ...base,
      tasks: [
        {
          id: compositeId,
          kind: 'composite' as const,
          parentId: null,
          title: 'Составная доработка',
          description: null,
          jiraKey: 'TT-200',
          position: -1,
          createdAt: '2026-12-01T09:00:00.000Z',
          trashGroupId: null,
        },
        ...base.tasks.map((task) =>
          task.id === tt127.id || task.id === tt131.id ? { ...task, parentId: compositeId } : task,
        ),
      ],
      atomics: base.atomics.map((atomic) =>
        atomic.taskId === tt131.id ? { ...atomic, status: 'closed' as const } : atomic,
      ),
      composites: [
        {
          taskId: compositeId,
          leadAnalystId: siderov.id,
          initialDeadline: '2026-12-31',
          deadline: '2026-12-31',
          closedOn: null,
          correctedClosedOn: null,
          deadlineAtClose: null,
        },
      ],
    };
    render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId('phone-nav-tasks'));
    fireEvent.change(screen.getByTestId('phone-search'), { target: { value: 'TT-200' } });
    fireEvent.click(screen.getByTestId('phone-registry-TT-200'));
    expect(screen.getByTestId('phone-reader-status')).toHaveTextContent('В работе');
    expect(screen.getByTestId('phone-reader-owner')).toHaveTextContent('Сидоров Алексей');
    expect(screen.getByTestId('phone-reader-progress')).toHaveTextContent('1 из 2 (50%)');
    expect(screen.getByTestId('phone-reader-estimate')).toHaveTextContent('1200 мин');
    expect(screen.getByTestId('phone-reader-periods')).toHaveTextContent(
      '09.12.2026 — 15.12.2026',
    );
  });

  it('R22 the card shows Russian labels, formatted dates and the history of the task', () => {
    const ws = makePhoneDemo();
    render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId('phone-nav-tasks'));
    fireEvent.change(screen.getByTestId('phone-search'), { target: { value: 'TT-127' } });
    fireEvent.click(screen.getByTestId('phone-registry-TT-127'));
    expect(screen.getByTestId('phone-reader-status')).toHaveTextContent('В работе');
    expect(screen.getByTestId('phone-reader-periods')).toHaveTextContent(
      '09.12.2026 — 11.12.2026',
    );
    const history = screen.getByTestId('phone-reader-history');
    expect(history).toHaveTextContent('Создана задача: TT-127 «Реализация SMTP-коннектора»');
    expect(history).toHaveTextContent('Статус: Открыта → В работе');
    expect(history).toHaveTextContent('Начали подключение к SMTP.');
    expect(history).not.toHaveTextContent('status_changed');
    expect(history).not.toHaveTextContent('«active»');
    expect(history).not.toHaveTextContent('2026-12-09');
  });

  it('R22 a moment is formatted with the date preference and the time of the chosen zone', () => {
    expect(formatDisplayMoment('2026-12-08T21:30:00.000Z', 'UTC')).toBe('08.12.2026 21:30');
    expect(formatDisplayMoment('2026-12-08T21:30:00.000Z', 'Asia/Yekaterinburg')).toBe(
      '09.12.2026 02:30',
    );
    // The zone boundary changes the displayed day, not the stored moment.
    expect(formatDisplayMoment('2026-12-08T21:30:00.000Z', 'America/New_York')).toBe(
      '08.12.2026 16:30',
    );
    expect(formatDisplayMoment('not-a-moment')).toBe('not-a-moment');
  });

  it('R22 the Jira button opens the validated link and reports a bad base', async () => {
    const ws = makePhoneDemo();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const view = render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId('phone-nav-tasks'));
    fireEvent.change(screen.getByTestId('phone-search'), { target: { value: 'TT-127' } });
    fireEvent.click(screen.getByTestId('phone-registry-TT-127'));
    fireEvent.click(screen.getByTestId('phone-reader-jira'));
    await waitFor(() =>
      expect(openSpy).toHaveBeenCalledWith(
        'https://jira.example.com/browse/TT-127',
        '_blank',
        'noopener,noreferrer',
      ),
    );
    expect(screen.queryByTestId('phone-reader-jira-error')).toBeNull();
    view.unmount();

    // An unsafe base never reaches the browser: the card shows the reason.
    openSpy.mockClear();
    const brokenBase = {
      ...ws,
      settings: { ...ws.settings, jiraBaseUrl: 'javascript://evil' },
    };
    render(<Phone ws={brokenBase} />);
    fireEvent.click(screen.getByTestId('phone-nav-tasks'));
    fireEvent.change(screen.getByTestId('phone-search'), { target: { value: 'TT-127' } });
    fireEvent.click(screen.getByTestId('phone-registry-TT-127'));
    fireEvent.click(screen.getByTestId('phone-reader-jira'));
    await waitFor(() =>
      expect(screen.getByTestId('phone-reader-jira-error')).toHaveTextContent(
        'http:// или https://',
      ),
    );
    expect(openSpy).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it('R21 the lower navigation closes the card and keeps the registry query', async () => {
    const ws = makePhoneDemo();
    render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId('phone-nav-tasks'));
    fireEvent.change(screen.getByTestId('phone-search'), { target: { value: 'SMTP' } });
    fireEvent.click(screen.getByTestId('phone-registry-TT-127'));
    await waitFor(() => expect(screen.getByTestId('phone-task-reader')).toBeInTheDocument());
    // The active tab shows another section: the card of the previous section closes.
    fireEvent.click(screen.getByTestId('phone-nav-team'));
    expect(screen.queryByTestId('phone-task-reader')).toBeNull();
    expect(screen.getByTestId('phone-team')).toBeInTheDocument();
    expect(screen.getByTestId('phone-nav-team')).toHaveAttribute('aria-current', 'page');
    // The query survives the return to the registry.
    fireEvent.click(screen.getByTestId('phone-nav-tasks'));
    expect(screen.getByTestId('phone-search')).toHaveValue('SMTP');
    expect(screen.getByTestId('phone-registry-TT-127')).toBeInTheDocument();
    expect(screen.queryByTestId('phone-registry-TT-152')).toBeNull();
  });

  it('R21 a task that disappeared from the copy is reported with the close action', () => {
    const ws = makePhoneDemo();
    const first = render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId('phone-nav-tasks'));
    fireEvent.click(screen.getByTestId('phone-registry-TT-127'));
    expect(screen.getByTestId('phone-task-reader')).toBeInTheDocument();
    const without = { ...ws, tasks: ws.tasks.filter((task) => task.jiraKey !== 'TT-127') };
    first.rerender(<Phone ws={without} />);
    expect(screen.getByTestId('phone-reader-missing')).toHaveTextContent(
      'Задача не найдена в локальной копии',
    );
    fireEvent.click(screen.getByTestId('phone-task-close'));
    expect(screen.queryByTestId('phone-task-reader')).toBeNull();
    expect(screen.getByTestId('phone-tasks')).toBeInTheDocument();
  });

  it('R23 the phone analytics repeats the computer report for a period, filters, comparison and zero capacity', () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId('phone-nav-analytics'));

    // The default period is the week of the chosen day and the blocks repeat the computer report.
    const week = reportFilter({ from: '2026-12-07', to: '2026-12-13' });
    const expected = analyticsView(ws, week);
    expect(screen.getByTestId('phone-analytics-period')).toHaveTextContent('7–13 декабря 2026');
    expect(screen.getByTestId('analytics-load-hours')).toHaveTextContent(
      `${hours(expected.load.minutes)} из ${hours(expected.load.availableMin)} ч`,
    );
    expect(screen.getByTestId('analytics-load-hours')).toHaveTextContent(
      percentText(expected.load.percent),
    );
    for (const id of [
      'analytics-totals',
      'analytics-timeline',
      'analytics-workload',
      'analytics-deadlines',
      'analytics-worktypes',
      'analytics-forecast',
      'analytics-planfact',
    ]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
    // The phone has no export of the desktop.
    expect(screen.queryByTestId('analytics-export')).toBeNull();

    // An arbitrary period: month, single day and the step of a week.
    const from = screen.getByTestId('phone-analytics-period-from');
    const to = screen.getByTestId('phone-analytics-period-to');
    fireEvent.change(from, { target: { value: '2026-12-01' } });
    fireEvent.change(to, { target: { value: '2026-12-31' } });
    expect(screen.getByTestId('phone-analytics-period')).toHaveTextContent('1–31 декабря 2026');
    expect(screen.getByTestId('totals-period')).toHaveTextContent('Период: 1–31 декабря 2026');
    expect(screen.getByTestId('timeline-title')).toHaveTextContent('1–31 декабря 2026');
    fireEvent.change(from, { target: { value: '2026-12-09' } });
    fireEvent.change(to, { target: { value: '2026-12-09' } });
    expect(screen.getByTestId('phone-analytics-period')).toHaveTextContent('9 декабря 2026');
    fireEvent.change(from, { target: { value: '2026-12-07' } });
    fireEvent.change(to, { target: { value: '2026-12-13' } });
    fireEvent.click(screen.getByTestId('phone-analytics-period-prev'));
    expect(screen.getByTestId('phone-analytics-period')).toHaveTextContent(
      '30 ноября – 6 декабря 2026',
    );
    fireEvent.click(screen.getByTestId('phone-analytics-period-next'));
    expect(screen.getByTestId('phone-analytics-period')).toHaveTextContent('7–13 декабря 2026');

    // Invalid dates keep the last correct report and explain the reason.
    fireEvent.change(from, { target: { value: '' } });
    expect(screen.getByTestId('phone-analytics-period-error')).toHaveTextContent('корректные даты');
    expect(screen.getByTestId('phone-analytics-period')).toHaveTextContent('7–13 декабря 2026');
    expect(screen.getByTestId('analytics-load-hours')).toHaveTextContent(
      `${hours(expected.load.minutes)} из ${hours(expected.load.availableMin)} ч`,
    );
    fireEvent.change(from, { target: { value: '2026-12-13' } });
    expect(screen.getByTestId('phone-analytics-period')).toHaveTextContent('13 декабря 2026');
    fireEvent.change(to, { target: { value: '2026-12-07' } });
    expect(screen.getByTestId('phone-analytics-period-error')).toHaveTextContent(
      'не может быть позже',
    );
    expect(screen.getByTestId('phone-analytics-period')).toHaveTextContent('13 декабря 2026');

    // The filters of the computer work through the same analyticsView.
    fireEvent.change(from, { target: { value: '2026-12-07' } });
    fireEvent.change(to, { target: { value: '2026-12-13' } });
    fireEvent.click(screen.getByTestId('analytics-filter-employees-summary'));
    fireEvent.click(screen.getByTestId(`analytics-filter-employees-${siderov.fullName}`));
    const filtered = analyticsView(
      ws,
      reportFilter({ from: '2026-12-07', to: '2026-12-13', employeeIds: [siderov.id] }),
    );
    expect(screen.getByTestId('workload-list').querySelectorAll('li')).toHaveLength(1);
    expect(screen.getByTestId('workload-total-hours')).toHaveTextContent(
      `${hours(filtered.load.minutes)} из ${hours(filtered.load.availableMin)} ч`,
    );

    // The comparison uses the previous non-overlapping period with the same filters.
    fireEvent.change(screen.getByTestId('phone-analytics-comparison-select'), {
      target: { value: 'previous' },
    });
    expect(screen.getByTestId('analytics-comparison')).toBeInTheDocument();
    expect(screen.getByTestId('comparison-upper')).toHaveTextContent('ч');

    // The state of the analytics lives above the section and survives the switch.
    fireEvent.click(screen.getByTestId('phone-nav-plan'));
    fireEvent.click(screen.getByTestId('phone-nav-analytics'));
    expect(screen.getByTestId('phone-analytics-period')).toHaveTextContent('7–13 декабря 2026');
    expect(screen.getByTestId('phone-analytics-comparison-select')).toHaveValue('previous');
    expect(screen.getByTestId(`analytics-filter-employees-${siderov.fullName}`)).toBeChecked();

    // Zero capacity is "Нет доступного времени", not 0%: Sidorov is on vacation on 21–25 December.
    fireEvent.click(screen.getByTestId('analytics-filter-reset'));
    fireEvent.change(screen.getByTestId('phone-analytics-period-to'), {
      target: { value: '2026-12-25' },
    });
    fireEvent.change(screen.getByTestId('phone-analytics-period-from'), {
      target: { value: '2026-12-21' },
    });
    fireEvent.click(screen.getByTestId('analytics-filter-employees-summary'));
    fireEvent.click(screen.getByTestId(`analytics-filter-employees-${siderov.fullName}`));
    expect(screen.getByTestId('phone-analytics-period')).toHaveTextContent('21–25 декабря 2026');
    expect(screen.getByTestId('workload-total-hours')).toHaveTextContent('Нет доступного времени');
    expect(screen.getByTestId('workload-total-hours')).not.toHaveTextContent('0%');
  });

  it('R23 the registry applies the computer filters through queryTree, combines them with the query and resets both', () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    const workQa = ws.workTypes.find((type) => type.name === 'Тестирование')!;
    render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId('phone-nav-tasks'));
    const rows = () => screen.getByTestId('phone-tasks').querySelectorAll('.phone-task-rows li');
    expect(rows()).toHaveLength(4);

    // Employee + status + text are combined.
    fireEvent.change(screen.getByTestId('phone-registry-filter-employee'), {
      target: { value: siderov.id },
    });
    fireEvent.change(screen.getByTestId('phone-registry-filter-status'), {
      target: { value: 'active' },
    });
    fireEvent.change(screen.getByTestId('phone-search'), { target: { value: 'Реализация' } });
    const expected = queryTree(ws, {
      search: 'Реализация',
      filters: { employeeId: siderov.id, status: 'active' },
    });
    expect(expected.map((row) => row.task.jiraKey)).toEqual(['TT-127']);
    expect(rows()).toHaveLength(1);
    expect(screen.getByTestId('phone-registry-row-TT-127')).toBeInTheDocument();

    // The same text and employee with another status give no rows.
    fireEvent.change(screen.getByTestId('phone-registry-filter-status'), {
      target: { value: 'open' },
    });
    expect(screen.getByTestId('phone-tasks-empty')).toBeInTheDocument();
    // Without the text, open tasks of the employee are found.
    fireEvent.change(screen.getByTestId('phone-search'), { target: { value: '' } });
    expect(rows()).toHaveLength(1);
    expect(screen.getByTestId('phone-registry-row-TT-131')).toBeInTheDocument();

    // The work type filter works through the same queryTree.
    fireEvent.click(screen.getByTestId('phone-registry-filter-reset'));
    expect(screen.getByTestId('phone-search')).toHaveValue('');
    expect(screen.getByTestId('phone-registry-filter-employee')).toHaveValue('');
    expect(screen.getByTestId('phone-registry-filter-status')).toHaveValue('');
    expect(rows()).toHaveLength(4);
    fireEvent.change(screen.getByTestId('phone-registry-filter-worktype'), {
      target: { value: workQa.id },
    });
    expect(rows()).toHaveLength(2);
    expect(screen.getByTestId('phone-registry-row-TT-130')).toBeInTheDocument();
    expect(screen.getByTestId('phone-registry-row-TT-131')).toBeInTheDocument();
    expect(screen.queryByTestId('phone-registry-row-TT-127')).toBeNull();

    // The return from the card keeps the filters and the query (R21).
    fireEvent.change(screen.getByTestId('phone-registry-filter-status'), {
      target: { value: 'active' },
    });
    fireEvent.change(screen.getByTestId('phone-search'), { target: { value: 'TT-130' } });
    fireEvent.click(screen.getByTestId('phone-registry-TT-130'));
    expect(screen.getByTestId('phone-task-reader')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('phone-nav-team'));
    fireEvent.click(screen.getByTestId('phone-nav-tasks'));
    expect(screen.getByTestId('phone-search')).toHaveValue('TT-130');
    expect(screen.getByTestId('phone-registry-filter-worktype')).toHaveValue(workQa.id);
    expect(screen.getByTestId('phone-registry-filter-status')).toHaveValue('active');
    expect(rows()).toHaveLength(1);
  });

  it('R23 the daily section separates the draft from the history and opens the saved snapshot without editing', () => {
    const ws = makePhoneDemo();
    const draftId = '00000000-0000-4000-8000-000000000962';
    const historyId = '00000000-0000-4000-8000-000000000961';
    render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId('phone-nav-more'));

    // The unfinished meeting is shown as a draft without an open or edit action.
    const draft = screen.getByTestId(`phone-daily-draft-${draftId}`);
    expect(draft).toHaveTextContent('Черновик следующей встречи.');
    expect(draft.querySelector('button')).toBeNull();
    // The finished meeting opens its saved snapshot.
    fireEvent.click(screen.getByTestId(`phone-daily-open-${historyId}`));
    const snapshot = screen.getByTestId('phone-daily-snapshot');
    expect(snapshot).toHaveTextContent('Реализация SMTP-коннектора');
    expect(snapshot).toHaveTextContent('TT-127');
    expect(snapshot).toHaveTextContent('Обсудили запуск SMTP-коннектора.');
    // No command of the change of working data is offered.
    expect(snapshot.querySelector('textarea')).toBeNull();
    expect(snapshot.querySelector('[contenteditable="true"]')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Редактировать|Удалить|Завершить|Создать|Добавить/ }),
    ).toBeNull();
    fireEvent.click(screen.getByTestId('phone-daily-close'));
    expect(screen.queryByTestId('phone-daily-snapshot')).toBeNull();
  });

  it('R23 a saved daily snapshot keeps the old titles and notes after the task is renamed or deleted on the computer', () => {
    const base = makePhoneDemo();
    const historyId = '00000000-0000-4000-8000-000000000961';
    const changed = {
      ...base,
      tasks: base.tasks
        .filter((task) => task.jiraKey !== 'TT-127')
        .map((task) =>
          task.jiraKey === 'TT-152' ? { ...task, title: 'Новое название на компьютере' } : task,
        ),
    };
    const view = render(<Phone ws={changed} />);
    fireEvent.click(screen.getByTestId('phone-nav-more'));
    fireEvent.click(screen.getByTestId(`phone-daily-open-${historyId}`));
    const snapshot = screen.getByTestId('phone-daily-snapshot');
    // The snapshot is read from the copy, not from the current task list.
    expect(snapshot).toHaveTextContent('TT-127');
    expect(snapshot).toHaveTextContent('Реализация SMTP-коннектора');
    expect(snapshot).toHaveTextContent('Обсудили запуск SMTP-коннектора.');
    expect(snapshot).not.toHaveTextContent('Новое название на компьютере');
    view.unmount();

    // A damaged snapshot is reported instead of breaking the section.
    const broken = {
      ...base,
      meetings: base.meetings.map((meeting) =>
        meeting.id === historyId ? { ...meeting, finalSnapshotJson: '{broken' } : meeting,
      ),
    };
    render(<Phone ws={broken} />);
    fireEvent.click(screen.getByTestId('phone-nav-more'));
    fireEvent.click(screen.getByTestId(`phone-daily-open-${historyId}`));
    expect(screen.getByTestId('phone-daily-missing')).toHaveTextContent(
      'Снимок встречи недоступен',
    );
  });

  it('R28 the team takes the load and the employee rows from one report', async () => {
    const ws = makePhoneDemo();
    const expected = analyticsView(ws, reportFilter({ from: TODAY, to: TODAY }));
    render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId('phone-nav-team'));
    await waitFor(() => expect(screen.getByTestId('phone-team')).toBeInTheDocument());
    // The day of the shown load is named next to the total (F13).
    expect(screen.getByTestId('phone-team-load')).toHaveTextContent(
      `Общая загрузка за 9 декабря 2026: ${expected.load.minutes} мин`,
    );
    for (const employee of ws.employees) {
      const row = expected.report.utilization.find((item) => item.employeeId === employee.id);
      const card = screen.getByTestId(`phone-team-${employee.id}`);
      if (row) {
        expect(card).toHaveTextContent(`загрузка ${percentText(row.minutesPercent)}`);
      } else {
        expect(card).not.toHaveTextContent('загрузка');
      }
    }

    // A day without available time (Sunday) reports zero capacity instead of a percent.
    fireEvent.click(screen.getByTestId('phone-nav-plan'));
    await waitFor(() => expect(screen.getByTestId('phone-planner')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId(`phone-day-${ws.employees[0].id}-2026-12-13`));
    fireEvent.click(screen.getByTestId('phone-nav-team'));
    await waitFor(() => expect(screen.getByTestId('phone-team')).toBeInTheDocument());
    const sunday = analyticsView(ws, reportFilter({ from: '2026-12-13', to: '2026-12-13' }));
    expect(sunday.load.availableMin).toBe(0);
    expect(screen.getByTestId('phone-team-load')).toHaveTextContent(
      `Общая загрузка за 13 декабря 2026: ${sunday.load.minutes} мин`,
    );
    for (const employee of ws.employees) {
      const row = sunday.report.utilization.find((item) => item.employeeId === employee.id);
      if (row) {
        expect(row.minutesPercent).toBeNull();
        expect(screen.getByTestId(`phone-team-${employee.id}`)).toHaveTextContent(
          'загрузка Нет доступного времени',
        );
      }
    }
  });

  it('R28 the plan reuses the bars of the visible interval for the day list and the views', async () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    const keysOn = (employeeId: string, day: string) =>
      tasksOn(ws, employeeId, day)
        .map((bar) => bar.jiraKey)
        .sort();
    const shownKeys = () =>
      Array.from(document.querySelectorAll('[data-testid^="phone-task-"]'))
        .map((element) => element.getAttribute('data-testid')!.replace('phone-task-', ''))
        .sort();
    render(<Phone ws={ws} />);

    // 9 December has three overlapping works of Sidorov.
    fireEvent.click(screen.getByTestId(`phone-day-${siderov.id}-${TODAY}`));
    await waitFor(() => expect(screen.getByTestId('phone-task-TT-127')).toBeInTheDocument());
    expect(shownKeys()).toEqual(['TT-127', 'TT-130', 'TT-152']);

    // Borders of the periods and the day before the start.
    for (const day of ['2026-12-08', '2026-12-09', '2026-12-11', '2026-12-12']) {
      fireEvent.click(screen.getByTestId(`phone-day-${siderov.id}-${day}`));
      const expectedKeys = keysOn(siderov.id, day);
      if (expectedKeys.length > 0) {
        await waitFor(() => expect(shownKeys()).toEqual(expectedKeys));
      } else {
        await waitFor(() =>
          expect(screen.getByTestId('phone-day-tasks-empty')).toBeInTheDocument(),
        );
      }
    }

    // The chosen day stays outside the shifted interval: the list still shows its works.
    fireEvent.click(screen.getByTestId(`phone-day-${siderov.id}-${TODAY}`));
    await waitFor(() => expect(shownKeys()).toEqual(keysOn(siderov.id, TODAY)));
    fireEvent.click(screen.getByTestId('phone-period-next'));
    fireEvent.click(screen.getByTestId('phone-period-next'));
    await waitFor(() => expect(shownKeys()).toEqual(keysOn(siderov.id, TODAY)));
    // A day of the new visible interval is filtered from the already built bars;
    // the work of the previous day is gone from the list.
    const shifted = twoMonthsRange('2027-02-09');
    const visibleDay = daysOf(shifted.from, shifted.to)[0];
    expect(keysOn(siderov.id, visibleDay)).toHaveLength(0);
    fireEvent.click(screen.getByTestId(`phone-day-${siderov.id}-${visibleDay}`));
    await waitFor(() =>
      expect(screen.getByTestId('phone-day-tasks-empty')).toBeInTheDocument(),
    );
    expect(shownKeys()).toEqual([]);

    // The week view filters its own bars for the day header.
    fireEvent.click(screen.getByTestId('phone-day-today'));
    fireEvent.click(screen.getByTestId('phone-view-week'));
    await waitFor(() => expect(screen.getByTestId('phone-week')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('phone-week-day-2026-12-10'));
    await waitFor(() => expect(shownKeys()).toEqual(keysOn(siderov.id, '2026-12-10')));

    // The employee calendar uses the bars of its months and changes the day list.
    fireEvent.click(screen.getByTestId('phone-view-employee'));
    await waitFor(() => expect(screen.getByTestId('phone-calendar')).toBeInTheDocument());
    expect(screen.getByTestId('phone-calendar-day-2026-12-09')).toHaveTextContent('3');
    fireEvent.click(screen.getByTestId('phone-calendar-day-2026-12-11'));
    await waitFor(() => expect(shownKeys()).toEqual(keysOn(siderov.id, '2026-12-11')));
    fireEvent.click(screen.getByTestId('phone-calendar-day-2026-12-08'));
    await waitFor(() =>
      expect(screen.getByTestId('phone-day-tasks-empty')).toBeInTheDocument(),
    );
  });
});


const originalMatchMedia = window.matchMedia;

function mockSystemTheme(dark: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-color-scheme: dark') ? dark : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    }),
  });
}

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  document.documentElement.dataset.theme = '';
  vi.useRealTimers();
});

function phoneSnapshot(asOfDay = TODAY) {
  return { ...snapshotOf(makePhoneDemo()), asOfDay };
}

function makeBridge(overrides: Partial<PhoneBridge> = {}): PhoneBridge {
  const snapshot = phoneSnapshot();
  let currentConfig = defaultPhoneConfig();
  return {
    available: true,
    load: vi.fn(async () => ({
      copy: snapshot,
      config: currentConfig,
      lastSuccessAt: 1_700_000_000,
      paired: true,
    })),
    saveConfig: vi.fn(async (patch) => {
      currentConfig = { ...currentConfig, ...patch };
      return currentConfig;
    }),
    refresh: vi.fn(async () =>
      ok({ changed: true, copy: { ...snapshot, rev: snapshot.rev + 1 }, lastSuccessAt: 1_700_000_100, rev: snapshot.rev + 1 }),
    ),
    pair: vi.fn(async () => ok({ deviceId: 'dev-1', serverId: 'srv-1', pairedAt: '2026-12-09T10:00:00Z' })),
    scanQr: vi.fn(async () => 'traceteam-pair-v1:abc'),
    openJiraIssue: vi.fn(async (key: string) =>
      ok(`https://jira.example.com/browse/${key.toUpperCase()}`),
    ),
    ...overrides,
  };
}

describe('T37 the native bridge of the phone (review #06)', () => {
  it('T37 loads the stored state and refreshes with the accepted version', async () => {
    const ws = makePhoneDemo();
    const snapshot = snapshotOf(ws);
    const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'phone_load_state') {
        return {
          copyJson: JSON.stringify(snapshot),
          config: { view: 'week', employeeId: 'emp-1', day: null, theme: 'dark' },
          lastSuccessAt: 1_700_000_100,
          paired: true,
        };
      }
      if (cmd === 'phone_refresh_copy') {
        return {
          copyJson: JSON.stringify({ ...snapshot, rev: 13, payload: { ...(snapshot.payload as object), rev: 13 } }),
          lastSuccessAt: 1_700_000_200,
          rev: 13,
          generationId: snapshot.generationId,
          asOfDay: snapshot.asOfDay,
        };
      }
      if (cmd === 'pair_device') {
        return { deviceId: 'dev-1', serverId: 'srv-1', pairedAt: '2026-12-09T10:00:00Z' };
      }
      if (cmd === 'phone_get_config') {
        return { view: 'week', employeeId: 'emp-1', day: null, theme: 'dark' };
      }
      if (cmd === 'phone_set_config') return args?.config ?? null;
      if (cmd === 'phone_open_jira_issue') {
        return `https://jira.example.com/browse/${String((args as { key?: string })?.key ?? '')}`;
      }
      return null;
    });
    const bridge = createNativePhoneBridge({ available: true, invoke });

    const state = await bridge.load();
    expect(invoke).toHaveBeenCalledWith('phone_load_state');
    expect(state.copy?.rev).toBe(12);
    expect(state.copy?.payload).toBeTruthy();
    expect(state.config).toEqual({
      view: 'week',
      employeeId: 'emp-1',
      day: null,
      anchor: null,
      theme: 'dark',
    });
    expect(state.lastSuccessAt).toBe(1_700_000_100);
    expect(state.paired).toBe(true);

    const refreshed = await bridge.refresh(true);
    expect(invoke).toHaveBeenLastCalledWith('phone_refresh_copy', { acceptGeneration: true });
    expect(refreshed.ok).toBe(true);
    if (refreshed.ok) {
      expect(refreshed.value.changed).toBe(true);
      expect(refreshed.value.copy?.rev).toBe(13);
      expect(refreshed.value.lastSuccessAt).toBe(1_700_000_200);
    }

    const paired = await bridge.pair('traceteam-pair-v1:abc');
    expect(invoke).toHaveBeenLastCalledWith('pair_device', {
      qr: 'traceteam-pair-v1:abc',
      expectedServerId: null,
    });
    expect(paired.ok).toBe(true);

    const saved = await bridge.saveConfig({ day: '2026-12-10' });
    expect(saved).toEqual({
      view: 'week',
      employeeId: 'emp-1',
      day: '2026-12-10',
      anchor: null,
      theme: 'dark',
    });
    expect(invoke).toHaveBeenLastCalledWith('phone_set_config', {
      config: {
        view: 'week',
        employeeId: 'emp-1',
        day: '2026-12-10',
        anchor: null,
        theme: 'dark',
      },
    });

    // The Jira command receives only the key (R22): the base URL comes from
    // the stored copy on the native side.
    const opened = await bridge.openJiraIssue('TT-127');
    expect(invoke).toHaveBeenLastCalledWith('phone_open_jira_issue', { key: 'TT-127' });
    expect(opened.ok).toBe(true);
    if (opened.ok) expect(opened.value).toBe('https://jira.example.com/browse/TT-127');
    const refused = await createNativePhoneBridge({
      available: true,
      invoke: vi.fn(async () => {
        throw {
          code: 'JIRA_NOT_CONFIGURED',
          message: 'Не настроен адрес сервера Jira',
          retryable: false,
        };
      }),
    }).openJiraIssue('TT-127');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('JIRA_NOT_CONFIGURED');
  });

  it('T37 the native bridge accepts an unchanged answer without the copy body (R25)', async () => {
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'phone_refresh_copy') {
        return {
          changed: false,
          lastSuccessAt: 1_700_000_100,
          rev: 12,
          generationId: 'generation-1',
          asOfDay: TODAY,
        };
      }
      return null;
    });
    const bridge = createNativePhoneBridge({ available: true, invoke });
    const result = await bridge.refresh(false);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.changed).toBe(false);
      expect(result.value.copy).toBeNull();
      expect(result.value.rev).toBe(12);
      expect(result.value.lastSuccessAt).toBe(1_700_000_100);
      expect(result.value.generationId).toBe('generation-1');
    }
    // A changed answer still requires the body of the copy.
    const broken = createNativePhoneBridge({
      available: true,
      invoke: vi.fn(async () => ({ changed: true, lastSuccessAt: 1, rev: 12 })),
    });
    const failed = await broken.refresh(false);
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe('INVALID_RESPONSE');
  });

  it('T37 reports the refusal of the native layer without a false success', async () => {
    const bridge = createNativePhoneBridge({
      available: true,
      invoke: vi.fn(async () => {
        throw {
          code: 'SNAPSHOT_GENERATION_CHANGED',
          message: 'Поколение набора данных изменилось, нужно подтверждение',
          retryable: false,
        };
      }),
    });
    const result = await bridge.refresh(false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('SNAPSHOT_GENERATION_CHANGED');
      expect(result.error.message).toContain('Поколение');
    }
    const unavailable = createNativePhoneBridge({ available: false });
    const noNative = await unavailable.refresh(false);
    expect(noNative.ok).toBe(false);
    if (!noNative.ok) expect(noNative.error.code).toBe('NO_NATIVE');
  });
});

describe('T37 the real branch of the phone (review #06, #39)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('T37 the empty phone leads to pairing and can pair by the manual code without a camera', async () => {
    const ws = makePhoneDemo();
    const snapshot = snapshotOf(ws);
    const bridge = makeBridge({
      available: false,
      load: vi.fn(async () => ({
        copy: null,
        config: defaultPhoneConfig(),
        lastSuccessAt: null,
        paired: false,
      })),
      scanQr: vi.fn(async () => {
        throw new Error('Нет доступа к камере');
      }),
      pair: vi.fn(async () => ok({ deviceId: 'dev-1', serverId: 'srv-1', pairedAt: '2026-12-09T10:00:00Z' })),
      refresh: vi.fn(async () => ok({ changed: true, copy: snapshot, lastSuccessAt: 1_700_000_300, rev: 12 })),
    });
    render(<Phone bridge={bridge} />);
    await waitFor(() => expect(screen.getByTestId('phone-empty')).toBeInTheDocument());
    // One explanation and one pairing action, not two copies of the same text.
    expect(screen.getAllByText(/Локальной копии/)).toHaveLength(1);
    expect(screen.queryByTestId('phone-sync-copy')).toBeNull();
    fireEvent.click(screen.getByTestId('phone-sync-pair'));
    await waitFor(() => expect(screen.getByTestId('pair-phone')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('pair-scan'));
    await waitFor(() => expect(screen.getByTestId('pair-error')).toHaveTextContent('Нет доступа к камере'));
    expect(screen.getByTestId('pair-scan')).toHaveTextContent('Повторить сканирование');

    fireEvent.click(screen.getByTestId('pair-manual-toggle'));
    fireEvent.change(screen.getByTestId('pair-manual-input'), { target: { value: 'traceteam-pair-v1:abc' } });
    fireEvent.click(screen.getByTestId('pair-manual-submit'));
    await waitFor(() => expect(bridge.pair).toHaveBeenCalledWith('traceteam-pair-v1:abc', null));
    await waitFor(() => expect(bridge.refresh).toHaveBeenCalledWith(false));
    await waitFor(() => expect(screen.getByTestId('phone-nav')).toBeInTheDocument());
    expect(screen.getByTestId('phone-last-success')).toHaveTextContent('2023');
    expect(screen.getByTestId('phone-last-success')).not.toHaveTextContent('обмена ещё не было');
  });

  it('R22 the real phone opens Jira through the narrow bridge and reports its refusal', async () => {
    const snapshot = phoneSnapshot();
    const openJiraIssue = vi
      .fn()
      .mockResolvedValueOnce(ok('https://jira.example.com/browse/TT-127'))
      .mockResolvedValueOnce(
        err({ code: 'JIRA_NOT_CONFIGURED', message: 'Не настроен адрес сервера Jira', retryable: false }),
      );
    const bridge = makeBridge({ openJiraIssue });
    render(<Phone bridge={bridge} />);
    await waitFor(() => expect(screen.getByTestId('phone-nav')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('phone-nav-tasks'));
    fireEvent.change(screen.getByTestId('phone-search'), { target: { value: 'TT-127' } });
    fireEvent.click(screen.getByTestId('phone-registry-TT-127'));
    fireEvent.click(screen.getByTestId('phone-reader-jira'));
    await waitFor(() => expect(openJiraIssue).toHaveBeenCalledWith('TT-127'));
    expect(screen.queryByTestId('phone-reader-jira-error')).toBeNull();
    fireEvent.click(screen.getByTestId('phone-reader-jira'));
    await waitFor(() =>
      expect(screen.getByTestId('phone-reader-jira-error')).toHaveTextContent(
        'Не настроен адрес сервера Jira',
      ),
    );
    expect(snapshot.rev).toBe(12);
  });

  it('T37 a failed refresh keeps the old copy and the shown error can be retried', async () => {
    const snapshot = phoneSnapshot();
    const bridge = makeBridge({
      available: false,
      load: vi.fn(async () => ({
        copy: snapshot,
        config: defaultPhoneConfig(),
        lastSuccessAt: 1_700_000_000,
        paired: true,
      })),
      refresh: vi
        .fn()
        .mockResolvedValueOnce(err({ code: 'NETWORK_ERROR', message: 'Сервер недоступен', retryable: true }))
        .mockResolvedValueOnce(
          ok({ changed: true, copy: { ...snapshot, rev: 13 }, lastSuccessAt: 1_700_000_500, rev: 13 }),
        ),
    });
    render(<Phone bridge={bridge} />);
    await waitFor(() => expect(screen.getByTestId('phone-nav')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('phone-nav-more'));
    await waitFor(() => expect(screen.getByTestId('phone-more')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('phone-more-refresh'));
    await waitFor(() =>
      expect(screen.getByTestId('phone-sync-error')).toHaveTextContent('Сервер недоступен'),
    );
    // The old copy is still readable after the failed transfer.
    expect(screen.getByTestId('phone-more-sync')).toHaveTextContent('2023');
    expect(screen.getByTestId('phone-nav')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('phone-more-refresh'));
    await waitFor(() => expect(screen.getByTestId('phone-sync-notice')).toHaveTextContent('ревизия 13'));
    expect(screen.queryByTestId('phone-sync-error')).toBeNull();
  });

  it('T37 a lost pairing session is reported over the stored copy and can be restored', async () => {
    const snapshot = phoneSnapshot();
    const bridge = makeBridge({
      load: vi.fn(async () => ({
        copy: snapshot,
        config: defaultPhoneConfig(),
        lastSuccessAt: 1_700_000_000,
        paired: false,
      })),
      refresh: vi.fn(async () =>
        ok({ changed: true, copy: { ...snapshot, rev: 13 }, lastSuccessAt: 1_700_000_500, rev: 13 }),
      ),
    });
    render(<Phone bridge={bridge} />);
    await waitFor(() =>
      expect(screen.getByTestId('phone-sync-unpaired')).toHaveTextContent('Сопряжение с компьютером потеряно'),
    );
    // The stored copy stays readable and the pairing is restored from here.
    expect(screen.getByTestId('phone-nav')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('phone-pair-again'));
    await waitFor(() => expect(screen.getByTestId('pair-phone')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('pair-cancel'));
    await waitFor(() => expect(screen.queryByTestId('pair-phone')).toBeNull());
    expect(screen.getByTestId('phone-sync-unpaired')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('phone-pair-again'));
    await waitFor(() => expect(screen.getByTestId('pair-phone')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('pair-manual-toggle'));
    fireEvent.change(screen.getByTestId('pair-manual-input'), {
      target: { value: 'traceteam-pair-v1:abc' },
    });
    fireEvent.click(screen.getByTestId('pair-manual-submit'));
    await waitFor(() => expect(bridge.refresh).toHaveBeenCalledWith(false));
    await waitFor(() => expect(screen.getByTestId('phone-sync-notice')).toHaveTextContent('ревизия 13'));
    expect(screen.queryByTestId('phone-sync-unpaired')).toBeNull();
    expect(screen.queryByTestId('pair-phone')).toBeNull();
    expect(screen.getByTestId('phone-nav')).toBeInTheDocument();
  });

  it('T37 a background refresh keeps the shown error until the result arrives', async () => {
    const snapshot = phoneSnapshot();
    let resolveSecond: ((value: Result<PhoneRefreshResult>) => void) | null = null;
    const second = new Promise<Result<PhoneRefreshResult>>((resolve) => {
      resolveSecond = resolve;
    });
    const bridge = makeBridge({
      refresh: vi
        .fn()
        .mockResolvedValueOnce(err({ code: 'NETWORK_ERROR', message: 'Сервер недоступен', retryable: true }))
        .mockReturnValueOnce(second),
    });
    render(<Phone bridge={bridge} />);
    await waitFor(() =>
      expect(screen.getByTestId('phone-sync-error')).toHaveTextContent('Сервер недоступен'),
    );
    // Возврат в приложение запускает обновление: сообщение не исчезает до ответа,
    // иначе макет сдвигается во время касания и первый тап теряется.
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(screen.getByTestId('phone-sync-error')).toBeInTheDocument());
    await act(async () => {
      resolveSecond?.(ok({ changed: true, copy: { ...snapshot, rev: 13 }, lastSuccessAt: 1_700_000_500, rev: 13 }));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('phone-sync-notice')).toHaveTextContent('ревизия 13'));
    expect(screen.queryByTestId('phone-sync-error')).toBeNull();
  });

  it('T37 the first day is taken from the snapshot and the system theme is not replaced by light (review #39)', async () => {
    mockSystemTheme(true);
    const ws = makePhoneDemo();
    const snapshot = { ...snapshotOf(ws), asOfDay: '2026-12-10' };
    const bridge = makeBridge({
      available: false,
      load: vi.fn(async () => ({
        copy: snapshot,
        config: defaultPhoneConfig(),
        lastSuccessAt: 1_700_000_000,
        paired: true,
      })),
    });
    render(<Phone bridge={bridge} />);
    await waitFor(() => expect(screen.getByTestId('phone-nav')).toBeInTheDocument());
    expect(document.documentElement.dataset.theme).toBe('dark');
    // The automatic date is not stored as if the user had chosen it.
    expect(readConfig().day).toBeNull();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    fireEvent.click(screen.getByTestId(`phone-employee-${siderov.id}`));
    fireEvent.click(screen.getByTestId('phone-view-week'));
    await waitFor(() => expect(screen.getByTestId('phone-week')).toBeInTheDocument());
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('10 декабря');

    fireEvent.click(screen.getByTestId('phone-nav-more'));
    await waitFor(() => expect(screen.getByTestId('phone-more')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('phone-theme-light'));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
    fireEvent.click(screen.getByTestId('phone-theme-system'));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
    expect(bridge.saveConfig).toHaveBeenCalledWith({ theme: 'system' });
  });

  it('T37 the explicit day choice wins over the next snapshot (review #39)', async () => {
    const snapshot = phoneSnapshot('2026-12-10');
    const bridge = makeBridge({
      available: false,
      load: vi.fn(async () => ({
        copy: snapshot,
        config: { ...defaultPhoneConfig(), day: '2026-12-05' },
        lastSuccessAt: 1_700_000_000,
        paired: true,
      })),
    });
    render(<Phone bridge={bridge} />);
    await waitFor(() => expect(screen.getByTestId('phone-nav')).toBeInTheDocument());
    const siderov = makePhoneDemo().employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    fireEvent.click(screen.getByTestId(`phone-employee-${siderov.id}`));
    fireEvent.click(screen.getByTestId('phone-view-week'));
    await waitFor(() => expect(screen.getByTestId('phone-selected')).toHaveTextContent('5 декабря'));
  });

  it('T37 the copy is polled at open, on return, manually and every 60 seconds (review #06)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    const snapshot = phoneSnapshot();
    const refresh = vi.fn(async () =>
      ok({ changed: true, copy: { ...snapshot, rev: 13 }, lastSuccessAt: 1_700_000_100, rev: 13 }),
    );
    const bridge = makeBridge({ refresh });
    render(<Phone bridge={bridge} />);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByTestId('phone-nav-more'));
    await waitFor(() => expect(screen.getByTestId('phone-more-refresh')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('phone-more-refresh'));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(3));
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(4));
  });

  it('T37 two poll requests do not run at the same time (review #06)', async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    const snapshot = phoneSnapshot();
    let resolveFirst: ((value: Result<PhoneRefreshResult>) => void) | null = null;
    const first = new Promise<Result<PhoneRefreshResult>>((resolve) => {
      resolveFirst = resolve;
    });
    const refresh = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockResolvedValue(ok({ changed: true, copy: { ...snapshot, rev: 13 }, lastSuccessAt: 1_700_000_100, rev: 13 }));
    const bridge = makeBridge({ refresh });
    render(<Phone bridge={bridge} />);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    // Return and focus while the first transfer is still running: no second one.
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(window, new Event('focus'));
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveFirst?.(ok({ changed: true, copy: { ...snapshot, rev: 13 }, lastSuccessAt: 1_700_000_100, rev: 13 }));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('phone-sync-notice')).toHaveTextContent('ревизия 13'));
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  });

  it('T37 an unchanged version keeps the shown copy and reports no changes (R25)', async () => {
    const snapshot = phoneSnapshot();
    const refresh = vi
      .fn()
      .mockResolvedValueOnce(
        ok({
          changed: false,
          copy: null,
          lastSuccessAt: 1_700_000_000,
          rev: 12,
          generationId: 'generation-1',
          asOfDay: TODAY,
        }),
      );
    const bridge = makeBridge({ refresh });
    render(<Phone bridge={bridge} />);
    await waitFor(() =>
      expect(screen.getByTestId('phone-sync-notice')).toHaveTextContent('Изменений нет, ревизия 12'),
    );
    expect(screen.queryByTestId('phone-sync-error')).toBeNull();
    // The shown copy stays readable and the receipt moment is not moved.
    expect(screen.getByTestId('phone-nav')).toBeInTheDocument();
    expect(screen.getByTestId('phone-view-twoMonths')).toBeInTheDocument();
    expect(screen.getByTestId('phone-last-success')).toHaveTextContent('2023');
    expect(snapshot.rev).toBe(12);
  });

  it('T37 the live session offers the repeated QR and keeps the copy on cancel (R13)', async () => {
    const snapshot = phoneSnapshot();
    const siderov = makePhoneDemo().employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    const bridge = makeBridge({
      load: vi.fn(async () => ({
        copy: snapshot,
        config: defaultPhoneConfig(),
        lastSuccessAt: 1_700_000_000,
        paired: true,
      })),
      refresh: vi.fn(async () =>
        ok({
          changed: false,
          copy: null,
          lastSuccessAt: 1_700_000_000,
          rev: 12,
          generationId: 'generation-1',
          asOfDay: TODAY,
        }),
      ),
    });
    render(<Phone bridge={bridge} />);
    await waitFor(() => expect(screen.getByTestId('phone-nav')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('phone-nav-more'));
    await waitFor(() => expect(screen.getByTestId('phone-more-pair-again')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('phone-more-pair-again'));
    await waitFor(() => expect(screen.getByTestId('pair-phone')).toBeInTheDocument());
    // The cancellation returns to the offline copy: nothing is cleared.
    fireEvent.click(screen.getByTestId('pair-cancel'));
    await waitFor(() => expect(screen.getByTestId('phone-nav')).toBeInTheDocument());
    expect(screen.queryByTestId('phone-empty')).toBeNull();
    fireEvent.click(screen.getByTestId('phone-nav-plan'));
    fireEvent.click(screen.getByTestId(`phone-employee-${siderov.id}`));
    fireEvent.click(screen.getByTestId(`phone-day-${siderov.id}-${TODAY}`));
    await waitFor(() => expect(screen.getByTestId('phone-task-TT-127')).toBeInTheDocument());

    // The repeated pairing from "Ещё" refreshes the copy with the same trust.
    fireEvent.click(screen.getByTestId('phone-nav-more'));
    await waitFor(() => expect(screen.getByTestId('phone-more-pair-again')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('phone-more-pair-again'));
    await waitFor(() => expect(screen.getByTestId('pair-phone')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('pair-manual-toggle'));
    fireEvent.change(screen.getByTestId('pair-manual-input'), {
      target: { value: 'traceteam-pair-v1:abc' },
    });
    fireEvent.click(screen.getByTestId('pair-manual-submit'));
    await waitFor(() => expect(bridge.pair).toHaveBeenCalledWith('traceteam-pair-v1:abc', null));
    await waitFor(() => expect(bridge.refresh).toHaveBeenCalledWith(false));
    await waitFor(() => expect(screen.queryByTestId('pair-phone')).toBeNull());
    expect(screen.getByTestId('phone-nav')).toBeInTheDocument();
  });

  it('T37 the change of the generation needs an explicit confirmation (review #06)', async () => {
    const snapshot = phoneSnapshot();
    const next = { ...snapshot, rev: 1, generationId: 'generation-2', asOfDay: '2026-12-10' };
    const refresh = vi
      .fn()
      .mockResolvedValueOnce(
        err({
          code: 'SNAPSHOT_GENERATION_CHANGED',
          message: 'Поколение набора данных изменилось, нужно подтверждение',
          retryable: false,
        }),
      )
      .mockResolvedValueOnce(ok({ changed: true, copy: next, lastSuccessAt: 1_700_000_400, rev: 1 }));
    const bridge = makeBridge({ refresh });
    render(<Phone bridge={bridge} />);
    await waitFor(() => expect(screen.getByTestId('phone-confirm-generation')).toBeInTheDocument());
    expect(screen.getByTestId('phone-sync-error')).toHaveTextContent('Поколение набора данных изменилось');
    expect(refresh).toHaveBeenLastCalledWith(false);
    // The old copy stays readable until the user confirms the new generation.
    expect(screen.getByTestId('phone-nav')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('phone-confirm-generation'));
    await waitFor(() => expect(refresh).toHaveBeenLastCalledWith(true));
    await waitFor(() => expect(screen.queryByTestId('phone-confirm-generation')).toBeNull());
    expect(screen.getByTestId('phone-sync-notice')).toHaveTextContent('ревизия 1');
  });

  it('T37 a confirmation pressed during a background refresh runs right after it', async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    const snapshot = phoneSnapshot();
    const next = { ...snapshot, rev: 1, generationId: 'generation-2', asOfDay: '2026-12-10' };
    let resolveBackground: ((value: Result<PhoneRefreshResult>) => void) | null = null;
    const background = new Promise<Result<PhoneRefreshResult>>((resolve) => {
      resolveBackground = resolve;
    });
    const refresh = vi
      .fn()
      .mockResolvedValueOnce(
        err({
          code: 'SNAPSHOT_GENERATION_CHANGED',
          message: 'Поколение набора данных изменилось, нужно подтверждение',
          retryable: false,
        }),
      )
      .mockReturnValueOnce(background)
      .mockResolvedValueOnce(ok({ changed: true, copy: next, lastSuccessAt: 1_700_000_400, rev: 1 }));
    const bridge = makeBridge({ refresh });
    render(<Phone bridge={bridge} />);
    await waitFor(() => expect(screen.getByTestId('phone-confirm-generation')).toBeInTheDocument());
    // The first touch gives the web view focus and starts a background
    // transfer: the button stays active and the confirmation is not lost.
    fireEvent(window, new Event('focus'));
    const confirm = screen.getByTestId('phone-confirm-generation');
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    expect(refresh).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolveBackground?.(
        err({
          code: 'SNAPSHOT_GENERATION_CHANGED',
          message: 'Поколение набора данных изменилось, нужно подтверждение',
          retryable: false,
        }),
      );
      await Promise.resolve();
    });
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(3));
    expect(refresh).toHaveBeenLastCalledWith(true);
    await waitFor(() => expect(screen.getByTestId('phone-sync-notice')).toHaveTextContent('ревизия 1'));
    expect(screen.queryByTestId('phone-confirm-generation')).toBeNull();
  });
});

describe('F07 the quick changes of the settings of the phone', () => {
  it('F07 two quick changes are both saved', async () => {
    // The configuration of the device: the writes are delayed, so both calls
    // read the same base without the queue (F07).
    let stored = { view: 'twoMonths', employeeId: null, day: null, anchor: null, theme: 'system' };
    const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'phone_get_config') {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { ...stored };
      }
      if (cmd === 'phone_set_config') {
        const config = args?.config as Record<string, unknown>;
        await new Promise((resolve) => setTimeout(resolve, 5));
        stored = { ...stored, ...config } as typeof stored;
        return { ...stored };
      }
      return null;
    });
    const bridge = createNativePhoneBridge({ available: true, invoke });

    const [week, day] = await Promise.all([
      bridge.saveConfig({ view: 'week' }),
      bridge.saveConfig({ day: '2026-12-09' }),
    ]);
    expect(week.view).toBe('week');
    expect(day.view).toBe('week');
    expect(day.day).toBe('2026-12-09');
    expect(stored.view).toBe('week');
    expect(stored.day).toBe('2026-12-09');
  });

  it('F07 the last change of one field wins', async () => {
    let stored = { view: 'twoMonths', employeeId: null, day: null, anchor: null, theme: 'system' };
    const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'phone_get_config') return { ...stored };
      if (cmd === 'phone_set_config') {
        const config = args?.config as Record<string, unknown>;
        stored = { ...stored, ...config } as typeof stored;
        return { ...stored };
      }
      return null;
    });
    const bridge = createNativePhoneBridge({ available: true, invoke });
    await bridge.saveConfig({ theme: 'dark' });
    const saved = await bridge.saveConfig({ theme: 'light' });
    expect(saved.theme).toBe('light');
    expect(stored.theme).toBe('light');
  });
});
