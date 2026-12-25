/**
 * T36 — the screen of the connection in the local network.
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ok, err } from '../../src/application/contracts';
import type {
  DeviceSummary,
  DiscoveredService,
  PairingView,
  SyncBridge,
  SyncStatus,
} from '../../src/platform/iosSync';
import {
  Sync,
  formatConfirmedRev,
  formatLastRequest,
  formatLastSuccess,
  formatRemaining,
  formatSnapshotTime,
} from '../../src/features/settings/Sync';
import { parseSyncStatus } from '../../src/platform/iosSync';

const NOW = 1_700_000_000_000;

function statusOf(overrides: Partial<SyncStatus> = {}): SyncStatus {
  return {
    running: true,
    host: '192.168.1.10',
    port: 4433,
    serverId: 'srv-1',
    serverName: 'traceteam.local',
    devices: 1,
    rev: 42,
    lastSuccessAt: 1_700_000_000,
    discoveryAvailable: true,
    ...overrides,
  };
}

function pairingView(): PairingView {
  return {
    version: 1,
    qr: 'traceteam-pair-v1:abc',
    serverId: 'srv-1',
    host: '192.168.1.10',
    port: 4433,
    serverName: 'traceteam.local',
    pin: 'x'.repeat(43),
    expiresAt: Math.floor(NOW / 1000) + 120,
    ttlSeconds: 120,
  };
}

function makeSync(overrides: Partial<SyncBridge> = {}): SyncBridge {
  const device: DeviceSummary = {
    deviceId: 'dev-1',
    serverId: 'srv-1',
    pairedAt: '2026-12-09T10:00:00Z',
  };
  return {
    startPairing: vi.fn(async () => ok(pairingView())),
    listDevices: vi.fn(async () => ok([device])),
    revokeDevice: vi.fn(async () => ok(true)),
    stop: vi.fn(async () => ok(undefined)),
    status: vi.fn(async () => ok(statusOf())),
    refresh: vi.fn(async () => ok(43)),
    discover: vi.fn(async () => ok<DiscoveredService[]>([])),
    pair: vi.fn(async () => ok(device)),
    ...overrides,
  };
}

describe('T36 the screen of the sync', () => {
  it('T36 the demo note is shown on the browser stand and hidden in the native application', async () => {
    const { unmount } = render(<Sync bridge={makeSync()} />);
    await waitFor(() => expect(screen.getByTestId('sync-demo-note')).toBeInTheDocument());
    unmount();
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    try {
      render(<Sync bridge={makeSync()} />);
      await waitFor(() => expect(screen.getByTestId('sync-running')).toBeInTheDocument());
      expect(screen.queryByTestId('sync-demo-note')).toBeNull();
    } finally {
      delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    }
  });

  it('T36 the QR code is shown only on request', async () => {
    const sync = makeSync();
    render(<Sync bridge={sync} />);
    await waitFor(() => expect(screen.getByTestId('sync-running')).toHaveTextContent('Сервис работает'));
    expect(screen.queryByTestId('sync-pairing')).toBeNull();
    expect(sync.startPairing).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('sync-start-pairing'));
    await waitFor(() => expect(screen.getByTestId('sync-pairing')).toBeInTheDocument());
    expect(screen.getByTestId('sync-qr')).toHaveTextContent('traceteam-pair-v1:abc');
    expect(sync.startPairing).toHaveBeenCalledTimes(1);
  });

  it('T36 the moment of the last successful exchange is shown', async () => {
    render(<Sync bridge={makeSync()} />);
    await waitFor(() => expect(screen.getByTestId('sync-last-success')).toBeInTheDocument());
    expect(screen.getByTestId('sync-last-success')).not.toHaveTextContent('обмена ещё не было');
    expect(formatLastSuccess(null)).toBe('обмена ещё не было');
    expect(formatLastSuccess(1_700_000_000)).toContain('2023');
  });

  it('T36 the remaining life of the code is counted', () => {
    expect(formatRemaining(Math.floor(NOW / 1000) + 120, NOW)).toBe('120 с');
    expect(formatRemaining(Math.floor(NOW / 1000) + 10, NOW)).toBe('10 с');
    expect(formatRemaining(Math.floor(NOW / 1000) - 5, NOW)).toBe('0 с');
  });

  it('T36 the device is revoked by the user', async () => {
    const sync = makeSync();
    render(<Sync bridge={sync} />);
    await waitFor(() => expect(screen.getByTestId('sync-device-dev-1')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('sync-revoke-dev-1'));
    await waitFor(() => expect(sync.revokeDevice).toHaveBeenCalledWith('dev-1'));
    await waitFor(() => expect(screen.getByTestId('sync-notice')).toHaveTextContent('отозвано'));
  });

  it('T36 the manual update reports the new revision', async () => {
    const sync = makeSync();
    render(<Sync bridge={sync} />);
    await waitFor(() => expect(screen.getByTestId('sync-refresh')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('sync-refresh'));
    await waitFor(() => expect(screen.getByTestId('sync-notice')).toHaveTextContent('ревизия 43'));
  });

  it('T36 the QR is an image and is hidden until it expires (review #06)', async () => {
    const live = { ...pairingView(), expiresAt: Math.floor(Date.now() / 1000) + 120 };
    const sync = makeSync({ startPairing: vi.fn(async () => ok(live)) });
    render(<Sync bridge={sync} />);
    await waitFor(() => expect(screen.getByTestId('sync-start-pairing')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('sync-start-pairing'));
    await waitFor(() => expect(screen.getByTestId('sync-qr-image')).toBeInTheDocument());
    expect(screen.getByTestId('sync-qr-image').getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    expect(screen.getByTestId('sync-qr')).not.toHaveAttribute('hidden');
    fireEvent.click(screen.getByTestId('sync-hide-pairing'));
    expect(screen.queryByTestId('sync-pairing')).toBeNull();
  });

  it('T36 the snapshot time is shown separately from the exchange (review #44)', async () => {
    const sync = makeSync({
      status: vi.fn(async () =>
        ok(statusOf({ lastSuccessAt: 1_700_000_000, snapshotAt: 1_700_000_600 })),
      ),
    });
    render(<Sync bridge={sync} />);
    await waitFor(() => expect(screen.getByTestId('sync-snapshot-at')).toBeInTheDocument());
    expect(screen.getByTestId('sync-last-success')).toHaveTextContent('Последний успешный обмен');
    expect(screen.getByTestId('sync-last-success')).toHaveTextContent('2023');
    expect(screen.getByTestId('sync-snapshot-at')).toHaveTextContent('Снимок собран');
    expect(screen.getByTestId('sync-snapshot-at')).toHaveTextContent('2023');
    expect(screen.getByTestId('sync-snapshot-at')).not.toHaveTextContent('снимок ещё не собран');
    expect(formatSnapshotTime(null)).toBe('снимок ещё не собран');
    expect(formatSnapshotTime(undefined)).toBe('снимок ещё не собран');
    expect(formatSnapshotTime(1_700_000_600)).toContain('2023');

    // The status without the snapshot moment does not pretend that it exists.
    const parsed = parseSyncStatus({
      running: true,
      host: '192.168.1.10',
      port: 4433,
      serverId: 'srv-1',
      serverName: 'traceteam.local',
      devices: 1,
      rev: 42,
      lastSuccessAt: 1_700_000_000,
      snapshotAt: 1_700_000_600,
      discoveryAvailable: true,
    });
    expect(parsed?.lastSuccessAt).toBe(1_700_000_000);
    expect(parsed?.snapshotAt).toBe(1_700_000_600);
    const withoutSnapshot = parseSyncStatus({
      running: true,
      host: '192.168.1.10',
      port: 4433,
      serverId: 'srv-1',
      serverName: 'traceteam.local',
      devices: 1,
      rev: 42,
      lastSuccessAt: 1_700_000_000,
      snapshotAt: null,
      discoveryAvailable: true,
    });
    expect(withoutSnapshot?.snapshotAt).toBeNull();
  });

  it('T36 the status without a snapshot shows that the snapshot is not built yet', async () => {
    const sync = makeSync({
      status: vi.fn(async () => ok(statusOf({ snapshotAt: null }))),
    });
    render(<Sync bridge={sync} />);
    await waitFor(() => expect(screen.getByTestId('sync-snapshot-at')).toBeInTheDocument());
    expect(screen.getByTestId('sync-snapshot-at')).toHaveTextContent('снимок ещё не собран');
  });

  it('T36 the error of the manual rebuild is shown without a false success (review #44)', async () => {
    const sync = makeSync({
      refresh: vi.fn(async () =>
        err({ code: 'DB_UNAVAILABLE', message: 'База данных недоступна', retryable: true }),
      ),
    });
    render(<Sync bridge={sync} />);
    await waitFor(() => expect(screen.getByTestId('sync-refresh')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('sync-refresh'));
    await waitFor(() =>
      expect(screen.getByTestId('sync-error')).toHaveTextContent('База данных недоступна'),
    );
    expect(screen.queryByTestId('sync-notice')).toBeNull();
  });

  it('T36 the empty search shows the repeated pairing instead of an empty list', async () => {
    const sync = makeSync();
    render(<Sync bridge={sync} />);
    await waitFor(() => expect(screen.getByTestId('sync-discover')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('sync-discover'));
    await waitFor(() => expect(screen.getByTestId('sync-notice')).toHaveTextContent('повторите поиск'));
  });

  it('T36 the found computers are shown', async () => {
    const sync = makeSync({
      discover: vi.fn(async () =>
        ok<DiscoveredService[]>([{ instance: 'Mac._traceteam._tcp.local.', host: '192.168.1.20', port: 4433, serverId: 'srv-2' }]),
      ),
    });
    render(<Sync bridge={sync} />);
    await waitFor(() => expect(screen.getByTestId('sync-discover')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('sync-discover'));
    await waitFor(() => expect(screen.getByTestId('sync-found')).toBeInTheDocument());
    expect(screen.getByTestId('sync-found')).toHaveTextContent('192.168.1.20');
  });

  it('T36 the error of the native layer is shown', async () => {
    const sync = makeSync({
      status: vi.fn(async () => err({ code: 'SYNC_LOCKED', message: 'Синхронизация недоступна', retryable: false })),
    });
    render(<Sync bridge={sync} />);
    await waitFor(() => expect(screen.getByTestId('sync-error')).toHaveTextContent('Синхронизация недоступна'));
  });

  it('T36 the request of the data is separated from the confirmed delivery (R14)', async () => {
    const sync = makeSync({
      status: vi.fn(async () =>
        ok(statusOf({ lastSuccessAt: null, lastRequestAt: 1_700_000_100, confirmedRev: null })),
      ),
    });
    render(<Sync bridge={sync} />);
    await waitFor(() => expect(screen.getByTestId('sync-last-request')).toBeInTheDocument());
    // A request without the confirmation of the phone is not a delivery.
    expect(screen.getByTestId('sync-last-success')).toHaveTextContent('обмена ещё не было');
    expect(screen.getByTestId('sync-last-request')).toHaveTextContent('Последний запрос данных');
    expect(screen.getByTestId('sync-last-request')).toHaveTextContent('2023');
    expect(screen.getByTestId('sync-confirmed-rev')).toHaveTextContent('доставка ещё не подтверждена');

    // The confirmed revision of the phone is shown as a delivery.
    const confirmed = parseSyncStatus(
      statusOf({ lastSuccessAt: 1_700_000_200, lastRequestAt: 1_700_000_100, confirmedRev: 42 }),
    );
    expect(confirmed?.lastRequestAt).toBe(1_700_000_100);
    expect(confirmed?.confirmedRev).toBe(42);
    expect(formatConfirmedRev(42)).toBe('ревизия 42');
    expect(formatConfirmedRev(null)).toBe('доставка ещё не подтверждена');
    expect(formatLastRequest(null)).toBe('запросов ещё не было');
    expect(formatLastRequest(1_700_000_100)).toContain('2023');
  });

  it('T36 the service is stopped by the user', async () => {
    const sync = makeSync();
    render(<Sync bridge={sync} />);
    await waitFor(() => expect(screen.getByTestId('sync-stop')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('sync-stop'));
    await waitFor(() => expect(sync.stop).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('sync-running')).toHaveTextContent('Сервис остановлен'));
  });
});
