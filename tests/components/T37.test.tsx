/**
 * T37 — the phone: reading only and the local copy.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { err, ok, type Result } from '../../src/application/contracts';
import { Phone } from '../../src/app/Phone';
import { makePhoneDemo } from '../../src/dev/phoneDemo';
import {
  clearCopy,
  createNativePhoneBridge,
  defaultPhoneConfig,
  publishCopy,
  readConfig,
  readWorkspace,
  writeConfig,
  type PhoneBridge,
  type PhoneRefreshResult,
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
      ok({ copy: { ...snapshot, rev: snapshot.rev + 1 }, lastSuccessAt: 1_700_000_100, rev: snapshot.rev + 1 }),
    ),
    pair: vi.fn(async () => ok({ deviceId: 'dev-1', serverId: 'srv-1', pairedAt: '2026-12-09T10:00:00Z' })),
    scanQr: vi.fn(async () => 'traceteam-pair-v1:abc'),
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
          copyJson: JSON.stringify({ ...snapshot, rev: 13 }),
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
      return null;
    });
    const bridge = createNativePhoneBridge({ available: true, invoke });

    const state = await bridge.load();
    expect(invoke).toHaveBeenCalledWith('phone_load_state');
    expect(state.copy?.rev).toBe(12);
    expect(state.copy?.payload).toBeTruthy();
    expect(state.config).toEqual({ view: 'week', employeeId: 'emp-1', day: null, theme: 'dark' });
    expect(state.lastSuccessAt).toBe(1_700_000_100);
    expect(state.paired).toBe(true);

    const refreshed = await bridge.refresh(true);
    expect(invoke).toHaveBeenLastCalledWith('phone_refresh_copy', { acceptGeneration: true });
    expect(refreshed.ok).toBe(true);
    if (refreshed.ok) {
      expect(refreshed.value.copy.rev).toBe(13);
      expect(refreshed.value.lastSuccessAt).toBe(1_700_000_200);
    }

    const paired = await bridge.pair('traceteam-pair-v1:abc');
    expect(invoke).toHaveBeenLastCalledWith('pair_device', {
      qr: 'traceteam-pair-v1:abc',
      expectedServerId: null,
    });
    expect(paired.ok).toBe(true);

    const saved = await bridge.saveConfig({ day: '2026-12-10' });
    expect(saved).toEqual({ view: 'week', employeeId: 'emp-1', day: '2026-12-10', theme: 'dark' });
    expect(invoke).toHaveBeenLastCalledWith('phone_set_config', {
      config: { view: 'week', employeeId: 'emp-1', day: '2026-12-10', theme: 'dark' },
    });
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
      refresh: vi.fn(async () => ok({ copy: snapshot, lastSuccessAt: 1_700_000_300, rev: 12 })),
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
          ok({ copy: { ...snapshot, rev: 13 }, lastSuccessAt: 1_700_000_500, rev: 13 }),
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
        ok({ copy: { ...snapshot, rev: 13 }, lastSuccessAt: 1_700_000_500, rev: 13 }),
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
      resolveSecond?.(ok({ copy: { ...snapshot, rev: 13 }, lastSuccessAt: 1_700_000_500, rev: 13 }));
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
      ok({ copy: { ...snapshot, rev: 13 }, lastSuccessAt: 1_700_000_100, rev: 13 }),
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
      .mockResolvedValue(ok({ copy: { ...snapshot, rev: 13 }, lastSuccessAt: 1_700_000_100, rev: 13 }));
    const bridge = makeBridge({ refresh });
    render(<Phone bridge={bridge} />);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    // Return and focus while the first transfer is still running: no second one.
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(window, new Event('focus'));
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveFirst?.(ok({ copy: { ...snapshot, rev: 13 }, lastSuccessAt: 1_700_000_100, rev: 13 }));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('phone-sync-notice')).toHaveTextContent('ревизия 13'));
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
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
      .mockResolvedValueOnce(ok({ copy: next, lastSuccessAt: 1_700_000_400, rev: 1 }));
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
      .mockResolvedValueOnce(ok({ copy: next, lastSuccessAt: 1_700_000_400, rev: 1 }));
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
