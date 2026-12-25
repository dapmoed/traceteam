/**
 * The local copy of the work set on the phone (C6, T37).
 *
 * The phone only reads: it stores the validated copy, replaces it atomically
 * and reads it back. There is no command of a work mutation here: the copy is
 * replaced, never edited. The previous copy stays in place when the new one
 * is not valid, so the phone keeps working after an interrupted transfer.
 */
import { invoke } from '@tauri-apps/api/core';
import type { Workspace } from '../domain/model';
import type { Result } from '../application/contracts';
import { err, ok } from '../application/contracts';
import { normalizeSyncError, parseDeviceSummary, type DeviceSummary } from './iosSync';
import { isTauriRuntime } from './runtime';
import {
  validateSnapshot,
  type ManifestV1,
  type SnapshotV1,
  type TrustedSource,
} from './snapshot';

export const PHONE_COPY_KEY = 'traceteam.phone.copy';
export const PHONE_CONFIG_KEY = 'traceteam.phone.config';
export const PHONE_META_KEY = 'traceteam.phone.sync';

/** The local configuration of the phone: it never leaves the device. */
export interface PhoneConfig {
  /** The representation of the plan that is opened by default. */
  view: 'twoMonths' | 'week' | 'employee';
  /** The identifier of the employee that is selected. */
  employeeId: string | null;
  /** The day that is shown in the plan. */
  day: string | null;
  theme: 'system' | 'light' | 'dark';
}

export function defaultPhoneConfig(): PhoneConfig {
  return { view: 'twoMonths', employeeId: null, day: null, theme: 'system' };
}

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** The copy that is stored on the phone. */
export function readCopy(): SnapshotV1 | null {
  const store = storage();
  if (!store) return null;
  const raw = store.getItem(PHONE_COPY_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as SnapshotV1) : null;
  } catch {
    return null;
  }
}

/** The work set of the stored copy, or null when there is no copy. */
export function readWorkspace(): Workspace | null {
  const copy = readCopy();
  if (!copy) return null;
  const payload = copy.payload as Workspace | null;
  return payload && typeof payload === 'object' ? payload : null;
}

/**
 * Publishes the validated copy. The copy is written under a temporary name and
 * renamed only after the check: the previous copy survives a failure.
 */
export function publishCopy(
  input: unknown,
  trusted: TrustedSource,
  manifest: ManifestV1 | null = null,
): Result<SnapshotV1> {
  const checked = validateSnapshot(input, trusted, manifest);
  if (!checked.ok) return checked;
  const snapshot = checked.value.snapshot;
  const store = storage();
  if (!store) {
    return err({ code: 'NO_STORAGE', message: 'Копия не сохраняется на этом устройстве', retryable: false });
  }
  try {
    const temp = `${PHONE_COPY_KEY}.tmp`;
    store.setItem(temp, JSON.stringify(snapshot));
    store.setItem(PHONE_COPY_KEY, store.getItem(temp) ?? '');
    store.removeItem(temp);
    store.setItem(
      PHONE_META_KEY,
      JSON.stringify({
        lastSuccessAt: Math.floor(Date.now() / 1000),
        rev: snapshot.rev,
        generationId: snapshot.generationId,
        asOfDay: snapshot.asOfDay,
      }),
    );
  } catch {
    return err({ code: 'COPY_FAILED', message: 'Копия не сохранена', retryable: true });
  }
  return { ok: true, value: snapshot };
}

/** Removes the local copy of the phone. */
export function clearCopy(): void {
  const store = storage();
  store?.removeItem(PHONE_COPY_KEY);
  store?.removeItem(PHONE_META_KEY);
}

/** The local configuration of the phone. */
export function readConfig(): PhoneConfig {
  const store = storage();
  const config = defaultPhoneConfig();
  if (!store) return config;
  const raw = store.getItem(PHONE_CONFIG_KEY);
  if (!raw) return config;
  try {
    const parsed = JSON.parse(raw) as Partial<PhoneConfig>;
    return {
      view: parsed.view === 'week' || parsed.view === 'employee' ? parsed.view : 'twoMonths',
      employeeId: typeof parsed.employeeId === 'string' ? parsed.employeeId : null,
      day: typeof parsed.day === 'string' ? parsed.day : null,
      theme: parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : 'system',
    };
  } catch {
    return config;
  }
}

/** Writes the local configuration of the phone. */
export function writeConfig(patch: Partial<PhoneConfig>): PhoneConfig {
  const next = { ...readConfig(), ...patch };
  try {
    storage()?.setItem(PHONE_CONFIG_KEY, JSON.stringify(next));
  } catch {
    // The configuration is not saved: the phone keeps working with the
    // current values.
  }
  return next;
}


/** The state of the phone loaded at the first render and on the return to
 * the application (review #06, #39). */
export interface PhoneStoredState {
  copy: SnapshotV1 | null;
  config: PhoneConfig;
  lastSuccessAt: number | null;
  paired: boolean;
}

/** The result of the successful receipt of the copy on the phone. */
export interface PhoneRefreshResult {
  copy: SnapshotV1;
  lastSuccessAt: number;
  rev: number;
}

/** The bridge of the phone: the native one on the device or the local one in
 * the browser stand. The interface receives neither the token nor the pin. */
export interface PhoneBridge {
  /** Whether the real network and storage of the phone are available. */
  readonly available: boolean;
  load(): Promise<PhoneStoredState>;
  saveConfig(patch: Partial<PhoneConfig>): Promise<PhoneConfig>;
  refresh(acceptGeneration: boolean): Promise<Result<PhoneRefreshResult>>;
  pair(qr: string, expectedServerId?: string | null): Promise<Result<DeviceSummary>>;
  scanQr(): Promise<string | null>;
}

type PhoneInvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

interface NativePhoneConfig {
  view?: unknown;
  employeeId?: unknown;
  day?: unknown;
  theme?: unknown;
}

function parseConfigValue(raw: unknown): PhoneConfig {
  const config = defaultPhoneConfig();
  if (!raw || typeof raw !== 'object') return config;
  const v = raw as NativePhoneConfig;
  return {
    view: v.view === 'week' || v.view === 'employee' ? v.view : 'twoMonths',
    employeeId: typeof v.employeeId === 'string' ? v.employeeId : null,
    day: typeof v.day === 'string' ? v.day : null,
    theme: v.theme === 'light' || v.theme === 'dark' ? v.theme : 'system',
  };
}

function parseSnapshotJson(raw: unknown): SnapshotV1 | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const v = parsed as Record<string, unknown>;
    if (
      typeof v.schemaVersion !== 'number' ||
      typeof v.serverId !== 'string' ||
      typeof v.datasetId !== 'string' ||
      typeof v.generationId !== 'string' ||
      typeof v.rev !== 'number'
    ) {
      return null;
    }
    return v as unknown as SnapshotV1;
  } catch {
    return null;
  }
}

function readLocalMeta(): { lastSuccessAt: number | null } {
  const store = storage();
  if (!store) return { lastSuccessAt: null };
  try {
    const parsed = JSON.parse(store.getItem(PHONE_META_KEY) ?? 'null') as { lastSuccessAt?: unknown } | null;
    const value = parsed && typeof parsed.lastSuccessAt === 'number' ? parsed.lastSuccessAt : null;
    return { lastSuccessAt: value };
  } catch {
    return { lastSuccessAt: null };
  }
}

function loadLocalPhoneState(): PhoneStoredState {
  const copy = readCopy();
  const meta = readLocalMeta();
  return {
    copy,
    config: readConfig(),
    lastSuccessAt: meta.lastSuccessAt,
    paired: copy !== null,
  };
}

/**
 * The scanner of the QR code through the camera of the phone. The refusal of
 * the permission and the absence of the scanner return an explicit error, so
 * the screen keeps the retry and the manual input available.
 */
export async function scanQrWithCamera(): Promise<string> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Камера недоступна на этом устройстве');
  }
  type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => {
    detect(source: CanvasImageSource): Promise<Array<{ rawValue?: string }>>;
  };
  const Detector = (globalThis as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  if (!Detector) {
    throw new Error('Сканирование QR недоступно на этом устройстве');
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' },
      audio: false,
    });
  } catch (e) {
    const name = e && typeof e === 'object' && 'name' in e ? String((e as { name: unknown }).name) : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      throw new Error('Нет доступа к камере');
    }
    throw new Error('Камера недоступна');
  }
  try {
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await video.play();
    const detector = new Detector({ formats: ['qr_code'] });
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const codes = await detector.detect(video);
      const value = codes.find(
        (code) => typeof code.rawValue === 'string' && code.rawValue.startsWith('traceteam-pair-v1:'),
      )?.rawValue;
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw new Error('QR-код не найден, попробуйте ещё раз');
  } finally {
    stream.getTracks().forEach((track) => track.stop());
  }
}

/**
 * The native bridge of the phone: the copy and the configuration live in the
 * application storage, the session lives in the OS secret storage, the
 * network requests go through the native TLS client.
 */
export function createNativePhoneBridge(
  deps: { invoke?: PhoneInvokeFn; available?: boolean } = {},
): PhoneBridge {
  const invokeFn: PhoneInvokeFn = deps.invoke ?? ((cmd, args) => invoke(cmd, args));
  const available = () => deps.available ?? isTauriRuntime();

  const noNative = <T>(): Promise<Result<T>> =>
    Promise.resolve(
      err({ code: 'NO_NATIVE', message: 'Действие доступно только в приложении на iPhone', retryable: false }),
    );

  return {
    get available() {
      return available();
    },
    async load() {
      if (!available()) return loadLocalPhoneState();
      try {
        const raw = await invokeFn('phone_load_state');
        if (!raw || typeof raw !== 'object') throw new Error('Некорректный ответ приложения');
        const v = raw as Record<string, unknown>;
        return {
          copy: parseSnapshotJson(v.copyJson),
          config: parseConfigValue(v.config),
          lastSuccessAt: typeof v.lastSuccessAt === 'number' ? v.lastSuccessAt : null,
          paired: v.paired === true,
        };
      } catch (e) {
        throw new Error(normalizeSyncError(e).message);
      }
    },
    async saveConfig(patch: Partial<PhoneConfig>) {
      if (!available()) return writeConfig(patch);
      try {
        const raw = await invokeFn('phone_get_config');
        const current = parseConfigValue(raw);
        const next = { ...current, ...patch };
        const saved = await invokeFn('phone_set_config', { config: next });
        return parseConfigValue(saved ?? next);
      } catch (e) {
        throw new Error(normalizeSyncError(e).message);
      }
    },
    async refresh(acceptGeneration: boolean) {
      if (!available()) return noNative<PhoneRefreshResult>();
      try {
        const raw = await invokeFn('phone_refresh_copy', { acceptGeneration });
        if (!raw || typeof raw !== 'object') {
          return err({ code: 'INVALID_RESPONSE', message: 'Некорректный ответ приложения', retryable: false });
        }
        const v = raw as Record<string, unknown>;
        const copy = parseSnapshotJson(v.copyJson);
        if (!copy || typeof v.lastSuccessAt !== 'number') {
          return err({ code: 'INVALID_RESPONSE', message: 'Некорректный ответ приложения', retryable: false });
        }
        return ok({ copy, lastSuccessAt: v.lastSuccessAt, rev: copy.rev });
      } catch (e) {
        return err(normalizeSyncError(e));
      }
    },
    async pair(qr: string, expectedServerId?: string | null) {
      if (!available()) return noNative<DeviceSummary>();
      try {
        const raw = await invokeFn('pair_device', { qr, expectedServerId: expectedServerId ?? null });
        const parsed = parseDeviceSummary(raw);
        if (!parsed) {
          return err({ code: 'INVALID_RESPONSE', message: 'Некорректный ответ приложения', retryable: false });
        }
        return ok(parsed);
      } catch (e) {
        return err(normalizeSyncError(e));
      }
    },
    async scanQr() {
      if (!available()) return scanQrWithCamera();
      try {
        const raw = await invokeFn('phone_scan_qr');
        return typeof raw === 'string' && raw ? raw : null;
      } catch (e) {
        throw new Error(normalizeSyncError(e).message);
      }
    },
  };
}

/** The local bridge of the browser stand: the copy is read from the browser
 * storage; there is no real network on the stand. */
export function createBrowserPhoneBridge(): PhoneBridge {
  return {
    available: false,
    async load() {
      return loadLocalPhoneState();
    },
    async saveConfig(patch: Partial<PhoneConfig>) {
      return writeConfig(patch);
    },
    async refresh() {
      return err({
        code: 'NO_NATIVE',
        message: 'Синхронизация доступна только в приложении на iPhone',
        retryable: false,
      });
    },
    async pair() {
      return err({
        code: 'NO_NATIVE',
        message: 'Сопряжение доступно только в приложении на iPhone',
        retryable: false,
      });
    },
    async scanQr() {
      return scanQrWithCamera();
    },
  };
}

/** The bridge of the current runtime of the phone. */
export function currentPhoneBridge(): PhoneBridge {
  return isTauriRuntime() ? createNativePhoneBridge() : createBrowserPhoneBridge();
}
