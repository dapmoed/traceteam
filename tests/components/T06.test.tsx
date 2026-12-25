import { describe, expect, it, vi, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ok, err } from '../../src/application/contracts';
import type { DeviceSummary, PairingView, SyncBridge } from '../../src/platform/iosSync';
import { parsePairingView, createNativeSync } from '../../src/platform/iosSync';
import { Pair } from '../../src/features/phone/Pair';

let clockNowMs = 1_700_000_000_000;
function clockNow(): number {
  return clockNowMs;
}

const device: DeviceSummary = { deviceId: 'dev-1', serverId: 'srv-1', pairedAt: '2026-12-09T10:00:00Z' };

function makeSync(overrides: Partial<SyncBridge> = {}): SyncBridge {
  return {
    startPairing: vi.fn(async () =>
      ok<PairingView>({
        version: 1,
        qr: 'traceteam-pair-v1:abc',
        serverId: 'srv-1',
        host: '192.168.1.10',
        port: 4433,
        serverName: 'traceteam.local',
        pin: 'x'.repeat(43),
        expiresAt: Math.floor(clockNow() / 1000) + 120,
        ttlSeconds: 120,
      }),
    ),
    listDevices: vi.fn(async () => ok<DeviceSummary[]>([])),
    revokeDevice: vi.fn(async () => ok(true)),
    stop: vi.fn(async () => ok(undefined)),
    pair: vi.fn(async () => ok(device)),
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('T06 pairing UI and bridge', () => {
  it('T06 QR is not created until requested and expires after the TTL', async () => {
    vi.useFakeTimers();
    clockNowMs = 1_700_000_000_000;
    const sync = makeSync();
    render(<Pair sync={sync} now={() => clockNowMs} />);
    expect(screen.queryByTestId('pair-qr')).toBeNull();
    expect(screen.getByTestId('pair-idle')).toBeInTheDocument();
    expect(sync.startPairing).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('pair-show-qr'));
    });
    expect(sync.startPairing).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('pair-qr')).toHaveTextContent('traceteam-pair-v1:abc');
    expect(screen.getByTestId('pair-countdown')).toHaveTextContent('120');

    clockNowMs += 121_000;
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(screen.queryByTestId('pair-qr')).toBeNull();
    expect(screen.getByTestId('pair-expired')).toBeInTheDocument();

    // User can explicitly request a fresh QR
    await act(async () => {
      fireEvent.click(screen.getByTestId('pair-show-qr'));
    });
    expect(sync.startPairing).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('pair-qr')).toBeInTheDocument();
  });

  it('T06 phone scan permission refusal can be retried and pairs afterwards', async () => {
    const sync = makeSync();
    const scanQr = vi
      .fn<() => Promise<string | null>>()
      .mockRejectedValueOnce(new Error('Нет доступа к камере'))
      .mockResolvedValueOnce('traceteam-pair-v1:abc');
    render(<Pair sync={sync} scanQr={scanQr} phone />);
    expect(screen.queryByTestId('pair-show-qr')).toBeNull();
    fireEvent.click(screen.getByTestId('pair-scan'));
    await waitFor(() => expect(screen.getByTestId('pair-error')).toHaveTextContent('Нет доступа к камере'));
    expect(screen.getByTestId('pair-scan')).toHaveTextContent('Повторить сканирование');

    fireEvent.click(screen.getByTestId('pair-scan'));
    await waitFor(() => expect(screen.getByTestId('pair-paired')).toBeInTheDocument());
    expect(sync.pair).toHaveBeenCalledWith('traceteam-pair-v1:abc', null);
    expect(screen.getByTestId('pair-paired')).toHaveTextContent('srv-1');
    expect(sync.startPairing).not.toHaveBeenCalled();
  });

  it('T06 the phone pairs by the manual code without a camera (review #06)', async () => {
    const sync = makeSync();
    const onPaired = vi.fn();
    const onCancel = vi.fn();
    const scanQr = vi.fn<() => Promise<string | null>>().mockRejectedValue(new Error('Нет доступа к камере'));
    render(<Pair sync={sync} scanQr={scanQr} phone onPaired={onPaired} onCancel={onCancel} />);
    fireEvent.click(screen.getByTestId('pair-scan'));
    await waitFor(() => expect(screen.getByTestId('pair-error')).toHaveTextContent('Нет доступа к камере'));
    expect(screen.getByTestId('pair-scan')).toHaveTextContent('Повторить сканирование');

    // The path without the camera: the code from the computer is entered manually.
    fireEvent.click(screen.getByTestId('pair-manual-toggle'));
    fireEvent.change(screen.getByTestId('pair-manual-input'), { target: { value: 'traceteam-pair-v1:manual' } });
    fireEvent.click(screen.getByTestId('pair-manual-submit'));
    await waitFor(() => expect(sync.pair).toHaveBeenCalledWith('traceteam-pair-v1:manual', null));
    await waitFor(() => expect(onPaired).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId('pair-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('T06 the QR of the computer is an image and not only a string (review #06)', async () => {
    const sync = makeSync();
    render(<Pair sync={sync} now={() => clockNowMs} />);
    fireEvent.click(screen.getByTestId('pair-show-qr'));
    await waitFor(() => expect(screen.getByTestId('pair-qr-image')).toBeInTheDocument());
    const image = screen.getByTestId('pair-qr-image');
    expect(image.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    expect(decodeURIComponent(image.getAttribute('src') ?? '')).toContain('<svg');
  });

  it('T06 desktop lists paired devices and revokes one', async () => {
    const listDevices = vi
      .fn<SyncBridge['listDevices']>()
      .mockResolvedValueOnce(ok([device]))
      .mockResolvedValueOnce(ok([]));
    const sync = makeSync({ listDevices });
    render(<Pair sync={sync} />);
    await waitFor(() => expect(screen.getByTestId('pair-device-dev-1')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('pair-revoke-dev-1'));
    await waitFor(() => expect(sync.revokeDevice).toHaveBeenCalledWith('dev-1'));
    await waitFor(() => expect(screen.getByTestId('pair-devices-empty')).toBeInTheDocument());
  });

  it('T06 sync errors are shown without creating a QR', async () => {
    const sync = makeSync({
      startPairing: vi.fn(async () => err({ code: 'SERVER_BIND', message: 'Не удалось открыть порт', retryable: false })),
    });
    render(<Pair sync={sync} />);
    fireEvent.click(screen.getByTestId('pair-show-qr'));
    await waitFor(() => expect(screen.getByTestId('pair-error')).toHaveTextContent('Не удалось открыть порт'));
    expect(screen.queryByTestId('pair-qr')).toBeNull();
    expect(screen.getByTestId('pair-idle')).toBeInTheDocument();
  });

  it('T06 native bridge validates responses and reports missing runtime', async () => {
    expect(parsePairingView({ version: 2 })).toBeNull();
    expect(
      parsePairingView({
        version: 1,
        qr: 'http://bad',
        serverId: 's',
        host: '127.0.0.1',
        port: 1,
        serverName: 'traceteam.local',
        pin: 'x'.repeat(43),
        expiresAt: 1,
        ttlSeconds: 120,
      }),
    ).toBeNull();

    const unavailable = createNativeSync({ available: false });
    const res = await unavailable.startPairing();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('NO_NATIVE');

    const invokeFn = vi.fn(async () => ({
      version: 1,
      qr: 'traceteam-pair-v1:abc',
      serverId: 'srv-1',
      host: '127.0.0.1',
      port: 4433,
      serverName: 'traceteam.local',
      pin: 'x'.repeat(43),
      expiresAt: 1,
      ttlSeconds: 120,
    }));
    const native = createNativeSync({ available: true, invoke: invokeFn });
    const view = await native.startPairing();
    expect(view.ok).toBe(true);
    if (view.ok) expect(view.value.serverId).toBe('srv-1');

    const failing = createNativeSync({
      available: true,
      invoke: vi.fn(async () => {
        throw { code: 'PAIR_EXPIRED', message: 'Срок действия кода истёк', retryable: false };
      }),
    });
    const failed = await failing.pair('traceteam-pair-v1:abc');
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.code).toBe('PAIR_EXPIRED');
      expect(failed.error.message).toBe('Срок действия кода истёк');
    }
  });
});
