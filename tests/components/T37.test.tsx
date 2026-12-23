/**
 * T37 — the phone: reading only and the local copy.
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Phone } from '../../src/app/Phone';
import { makePhoneDemo } from '../../src/dev/phoneDemo';
import {
  clearCopy,
  publishCopy,
  readConfig,
  readWorkspace,
  writeConfig,
} from '../../src/platform/phoneStore';
import type { SnapshotV1 } from '../../src/platform/snapshot';
import { barsOf, daysOf, mondayOf, tasksOn, twoMonthsRange } from '../../src/features/phone/grid';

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
    payload,
  };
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
});
