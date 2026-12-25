/**
 * Native sync bridge (C6, T06). React never receives device keys or arbitrary
 * network addresses: pairing and snapshot requests go through the native layer.
 */
import { invoke } from '@tauri-apps/api/core';
import { err, ok, type Result } from '../application/contracts';
import { isTauriRuntime } from './runtime';

export interface PairingView {
  version: 1;
  qr: string;
  serverId: string;
  host: string;
  port: number;
  serverName: string;
  pin: string;
  expiresAt: number;
  ttlSeconds: number;
}

export interface DeviceSummary {
  deviceId: string;
  serverId: string;
  pairedAt: string;
}

export interface SyncStatus {
  running: boolean;
  host: string | null;
  port: number | null;
  serverId: string | null;
  serverName: string | null;
  devices: number;
  rev: number;
  /** The moment of the last confirmed delivery of the copy to the phone. */
  lastSuccessAt: number | null;
  /** The moment of the last authenticated request for the data (manifest or
   * snapshot). It is not proof of delivery (R14). */
  lastRequestAt?: number | null;
  /** The revision that a paired device confirmed after the publication (R14). */
  confirmedRev?: number | null;
  /** The moment of the last snapshot publication, separate from the exchange. */
  snapshotAt?: number | null;
  discoveryAvailable: boolean;
}

export interface DiscoveredService {
  instance: string;
  host: string;
  port: number;
  serverId: string | null;
}

export interface SyncManifest {
  schemaVersion: 1;
  serverId: string;
  datasetId: string;
  generationId: string;
  rev: number;
  createdAt: string;
  size: number;
  sha256: string;
}

export interface SyncBridge {
  startPairing(): Promise<Result<PairingView>>;
  listDevices(): Promise<Result<DeviceSummary[]>>;
  revokeDevice(deviceId: string): Promise<Result<boolean>>;
  stop(): Promise<Result<void>>;
  status?(): Promise<Result<SyncStatus>>;
  refresh?(): Promise<Result<number>>;
  discover?(): Promise<Result<DiscoveredService[]>>;
  pair(qr: string, expectedServerId?: string | null): Promise<Result<DeviceSummary>>;
}

type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

interface NativeSyncError {
  code?: string;
  message?: string;
  retryable?: boolean;
}

export function normalizeSyncError(e: unknown): { code: string; message: string; retryable: boolean } {
  if (e && typeof e === 'object') {
    const obj = e as NativeSyncError;
    if (typeof obj.message === 'string') {
      return { code: obj.code ?? 'SYNC_ERROR', message: obj.message, retryable: Boolean(obj.retryable) };
    }
  }
  if (typeof e === 'string') return { code: 'SYNC_ERROR', message: e, retryable: false };
  return { code: 'SYNC_ERROR', message: 'Операция синхронизации не выполнена', retryable: false };
}

export function parsePairingView(value: unknown): PairingView | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v.version !== 1) return null;
  if (typeof v.qr !== 'string' || !v.qr.startsWith('traceteam-pair-v1:')) return null;
  if (typeof v.serverId !== 'string' || typeof v.host !== 'string' || typeof v.serverName !== 'string') return null;
  if (typeof v.port !== 'number' || !Number.isInteger(v.port) || v.port <= 0) return null;
  if (typeof v.pin !== 'string' || v.pin.length !== 43) return null;
  if (typeof v.expiresAt !== 'number' || typeof v.ttlSeconds !== 'number') return null;
  return {
    version: 1,
    qr: v.qr,
    serverId: v.serverId,
    host: v.host,
    port: v.port,
    serverName: v.serverName,
    pin: v.pin,
    expiresAt: v.expiresAt,
    ttlSeconds: v.ttlSeconds,
  };
}

export function parseDeviceSummary(value: unknown): DeviceSummary | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.deviceId !== 'string' || !v.deviceId) return null;
  if (typeof v.serverId !== 'string' || !v.serverId) return null;
  if (typeof v.pairedAt !== 'string' || !v.pairedAt) return null;
  return { deviceId: v.deviceId, serverId: v.serverId, pairedAt: v.pairedAt };
}

export function parseSyncStatus(value: unknown): SyncStatus | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.running !== 'boolean') return null;
  if (typeof v.devices !== 'number' || typeof v.rev !== 'number') return null;
  return {
    running: v.running,
    host: typeof v.host === 'string' ? v.host : null,
    port: typeof v.port === 'number' ? v.port : null,
    serverId: typeof v.serverId === 'string' ? v.serverId : null,
    serverName: typeof v.serverName === 'string' ? v.serverName : null,
    devices: v.devices,
    rev: v.rev,
    lastSuccessAt: typeof v.lastSuccessAt === 'number' ? v.lastSuccessAt : null,
    lastRequestAt: typeof v.lastRequestAt === 'number' ? v.lastRequestAt : null,
    confirmedRev: typeof v.confirmedRev === 'number' ? v.confirmedRev : null,
    snapshotAt: typeof v.snapshotAt === 'number' ? v.snapshotAt : null,
    discoveryAvailable: v.discoveryAvailable !== false,
  };
}

export function parseDiscoveredServices(value: unknown): DiscoveredService[] | null {
  if (!Array.isArray(value)) return null;
  const list: DiscoveredService[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const v = item as Record<string, unknown>;
    if (typeof v.instance !== 'string' || typeof v.host !== 'string') return null;
    if (typeof v.port !== 'number' || !Number.isInteger(v.port)) return null;
    list.push({
      instance: v.instance,
      host: v.host,
      port: v.port,
      serverId: typeof v.serverId === 'string' ? v.serverId : null,
    });
  }
  return list;
}

export function createNativeSync(deps: { invoke?: InvokeFn; available?: boolean } = {}): SyncBridge {
  const invokeFn: InvokeFn = deps.invoke ?? ((cmd, args) => invoke(cmd, args));
  const available = () => deps.available ?? isTauriRuntime();

  async function call<T>(cmd: string, args: Record<string, unknown> | undefined, parse: (raw: unknown) => T | null): Promise<Result<T>> {
    if (!available()) return err({ code: 'NO_NATIVE', message: 'Синхронизация доступна только в нативном приложении' });
    try {
      const raw = await invokeFn(cmd, args);
      const parsed = parse(raw);
      if (parsed === null) return err({ code: 'INVALID_RESPONSE', message: 'Некорректный ответ приложения' });
      return ok(parsed);
    } catch (e) {
      return err(normalizeSyncError(e));
    }
  }

  return {
    startPairing: () => call('start_pairing', undefined, parsePairingView),
    listDevices: () =>
      call('sync_list_devices', undefined, (raw) => {
        if (!Array.isArray(raw)) return null;
        const list: DeviceSummary[] = [];
        for (const item of raw) {
          const parsed = parseDeviceSummary(item);
          if (!parsed) return null;
          list.push(parsed);
        }
        return list;
      }),
    revokeDevice: (deviceId) => {
      if (!available()) return Promise.resolve(err({ code: 'NO_NATIVE', message: 'Синхронизация доступна только в нативном приложении' }));
      return call('sync_revoke_device', { deviceId }, (raw) => (typeof raw === 'boolean' ? raw : null));
    },
    stop: () => {
      if (!available()) return Promise.resolve(err({ code: 'NO_NATIVE', message: 'Синхронизация доступна только в нативном приложении' }));
      return call('sync_stop', undefined, (raw) => (raw === undefined || raw === null ? undefined : null));
    },
    status: () => call('sync_status', undefined, parseSyncStatus),
    refresh: () => call('sync_refresh', undefined, (raw) => (typeof raw === 'number' ? raw : null)),
    discover: () => call('sync_discover', undefined, parseDiscoveredServices),
    pair: (qr, expectedServerId) => call('pair_device', { qr, expectedServerId: expectedServerId ?? null }, parseDeviceSummary),
  };
}

export const nativeSync: SyncBridge = createNativeSync();

/**
 * The bridge of the browser stand: the state of the service is simulated, so
 * the screen can be checked without the native layer. The stand says so.
 */
export function createDemoSync(): SyncBridge {
  // The demo shows a working service (like the desktop after pairing is
  // shown): the exchange and snapshot moments are visible on the screen.
  let running = true;
  let rev = 42;
  const devices: DeviceSummary[] = [
    { deviceId: 'demo-1', serverId: 'demo-server', pairedAt: '2026-12-09T10:00:00Z' },
  ];
  const status = (): SyncStatus => ({
    running,
    host: running ? '192.168.1.10' : null,
    port: running ? 4433 : null,
    serverId: running ? 'demo-server' : null,
    serverName: running ? 'traceteam.local' : null,
    devices: devices.length,
    rev,
    lastSuccessAt: running ? 1_700_000_000 : null,
    lastRequestAt: running ? 1_700_000_050 : null,
    confirmedRev: running ? rev : null,
    snapshotAt: running ? 1_700_000_100 : null,
    discoveryAvailable: true,
  });
  return {
    async startPairing() {
      running = true;
      return ok({
        version: 1,
        qr: 'traceteam-pair-v1:demo',
        serverId: 'demo-server',
        host: '192.168.1.10',
        port: 4433,
        serverName: 'traceteam.local',
        pin: 'x'.repeat(43),
        expiresAt: Math.floor(Date.now() / 1000) + 120,
        ttlSeconds: 120,
      });
    },
    async listDevices() {
      return ok(devices);
    },
    async revokeDevice(deviceId: string) {
      const index = devices.findIndex((device) => device.deviceId === deviceId);
      if (index >= 0) devices.splice(index, 1);
      return ok(true);
    },
    async stop() {
      running = false;
      return ok(undefined);
    },
    async status() {
      return ok(status());
    },
    async refresh() {
      if (!running) {
        return err({ code: 'SYNC_NOT_RUNNING', message: 'Сервис синхронизации остановлен', retryable: false });
      }
      rev += 1;
      return ok(rev);
    },
    async discover() {
      return ok([
        {
          instance: 'Demo._traceteam._tcp.local.',
          host: '192.168.1.20',
          port: 4433,
          serverId: 'demo-server-2',
        },
      ]);
    },
    async pair() {
      return ok(devices[0]);
    },
  };
}

/** The bridge of the current runtime: the native one or the demo of the stand. */
export function currentSync(): SyncBridge {
  return isTauriRuntime() ? nativeSync : createDemoSync();
}
