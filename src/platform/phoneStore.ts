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
import { openIssue } from '../integrations/jiraLink';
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
/** The pointer to the active versioned pair of the copy (R15). */
export const PHONE_ACTIVE_KEY = 'traceteam.phone.active';
/** The prefix of the versioned pairs of the copy (R15). */
export const PHONE_VERSION_PREFIX = 'traceteam.phone.version.';

/** The local configuration of the phone: it never leaves the device. */
export interface PhoneConfig {
  /** The representation of the plan that is opened by default. */
  view: 'twoMonths' | 'week' | 'employee';
  /** The identifier of the employee that is selected. */
  employeeId: string | null;
  /** The day that is shown in the plan. */
  day: string | null;
  /** The anchor of the visible interval; it moves without changing the day (R16). */
  anchor: string | null;
  theme: 'system' | 'light' | 'dark';
}

export function defaultPhoneConfig(): PhoneConfig {
  return { view: 'twoMonths', employeeId: null, day: null, anchor: null, theme: 'system' };
}

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

interface ActivePointer {
  version?: unknown;
  lastSuccessAt?: unknown;
  rev?: unknown;
  generationId?: unknown;
  asOfDay?: unknown;
  serverId?: unknown;
  datasetId?: unknown;
  copyDigest?: unknown;
}

function readActivePointer(store: Storage): ActivePointer | null {
  const raw = store.getItem(PHONE_ACTIVE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as ActivePointer) : null;
  } catch {
    return null;
  }
}

function validVersion(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9-]+$/.test(value);
}

/** A short stable digest of the stored text: it lets the reader notice a
 * replaced or truncated pair without a cryptographic dependency. */
function digestOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function versionCopyKey(version: string): string {
  return `${PHONE_VERSION_PREFIX}${version}.copy`;
}

function versionMetaKey(version: string): string {
  return `${PHONE_VERSION_PREFIX}${version}.meta`;
}

function readVersionedPair(
  store: Storage,
): { snapshot: SnapshotV1; meta: { lastSuccessAt: number; rev: number; generationId: string; asOfDay: string } } | null {
  const pointer = readActivePointer(store);
  if (!pointer || !validVersion(pointer.version)) return null;
  const copyText = store.getItem(versionCopyKey(pointer.version));
  const metaText = store.getItem(versionMetaKey(pointer.version));
  if (copyText === null || metaText === null) return null;
  try {
    const snapshot = JSON.parse(copyText) as SnapshotV1;
    const meta = JSON.parse(metaText) as {
      lastSuccessAt?: unknown;
      rev?: unknown;
      generationId?: unknown;
      asOfDay?: unknown;
      serverId?: unknown;
      datasetId?: unknown;
      copyDigest?: unknown;
    };
    if (!snapshot || typeof snapshot !== 'object') return null;
    if (typeof snapshot.rev !== 'number' || typeof snapshot.generationId !== 'string') return null;
    if (
      typeof meta.rev !== 'number' ||
      typeof meta.generationId !== 'string' ||
      typeof meta.asOfDay !== 'string' ||
      typeof meta.lastSuccessAt !== 'number'
    ) {
      return null;
    }
    // The pair must describe one version and match the pointer and its
    // digest: a damaged or replaced pair is not read as the active copy.
    if (
      meta.rev !== snapshot.rev ||
      meta.generationId !== snapshot.generationId ||
      meta.asOfDay !== snapshot.asOfDay
    ) {
      return null;
    }
    if (meta.copyDigest !== digestOf(copyText)) return null;
    if (pointer.copyDigest !== meta.copyDigest) return null;
    if (pointer.rev !== snapshot.rev || pointer.generationId !== snapshot.generationId) return null;
    if (pointer.asOfDay !== snapshot.asOfDay) return null;
    if (pointer.serverId !== undefined && meta.serverId !== pointer.serverId) return null;
    if (pointer.datasetId !== undefined && meta.datasetId !== pointer.datasetId) return null;
    return {
      snapshot,
      meta: {
        lastSuccessAt: meta.lastSuccessAt,
        rev: meta.rev,
        generationId: meta.generationId,
        asOfDay: meta.asOfDay,
      },
    };
  } catch {
    return null;
  }
}

/** The copy that is stored on the phone. The versioned pair is read first;
 * the previous pair of two keys without the pointer stays readable (R15). */
export function readCopy(): SnapshotV1 | null {
  const store = storage();
  if (!store) return null;
  if (store.getItem(PHONE_ACTIVE_KEY) !== null) {
    return readVersionedPair(store)?.snapshot ?? null;
  }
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

let versionCounter = 0;

function newVersionId(): string {
  versionCounter = (versionCounter + 1) % 1_000_000;
  const random = Math.floor(Math.random() * 0xfffff)
    .toString(36)
    .padStart(4, '0');
  return `${Date.now().toString(36)}-${versionCounter.toString(36)}-${random}`;
}

function pruneVersions(store: Storage, activeVersion: string, previousVersion: string | null): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && key.startsWith(PHONE_VERSION_PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      const rest = key.slice(PHONE_VERSION_PREFIX.length);
      const version = rest.replace(/\.(copy|meta)$/, '');
      if (version === activeVersion || version === previousVersion) continue;
      store.removeItem(key);
    }
  } catch {
    // The old versions are only cleaned up when the storage is available.
  }
}

/**
 * Publishes the validated copy as a new version: the copy and its metadata
 * are written and verified first, then the active pointer is switched (R15).
 * The previous version stays in storage; a failure at any step keeps the
 * pointer and the previous consistent pair intact.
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
  const copyText = JSON.stringify(snapshot);
  const meta = {
    lastSuccessAt: Math.floor(Date.now() / 1000),
    rev: snapshot.rev,
    generationId: snapshot.generationId,
    asOfDay: snapshot.asOfDay,
    serverId: snapshot.serverId,
    datasetId: snapshot.datasetId,
    copyDigest: digestOf(copyText),
  };
  const metaText = JSON.stringify(meta);
  const version = newVersionId();
  const copyKey = versionCopyKey(version);
  const metaKey = versionMetaKey(version);
  const previousPointer = readActivePointer(store);
  const previousVersion = previousPointer && validVersion(previousPointer.version) ? previousPointer.version : null;
  const cleanup = () => {
    try {
      store.removeItem(copyKey);
      store.removeItem(metaKey);
    } catch {
      // Nothing else to clean up.
    }
  };
  try {
    store.setItem(copyKey, copyText);
    store.setItem(metaKey, metaText);
    // The prepared pair is read back and checked before the switch.
    const storedCopy = store.getItem(copyKey);
    const storedMeta = store.getItem(metaKey);
    if (storedCopy !== copyText || storedMeta !== metaText) throw new Error('pair');
    const parsedCopy = JSON.parse(storedCopy) as SnapshotV1;
    const parsedMeta = JSON.parse(storedMeta) as {
      rev?: unknown;
      generationId?: unknown;
      asOfDay?: unknown;
      copyDigest?: unknown;
    };
    if (
      parsedCopy.rev !== snapshot.rev ||
      parsedCopy.generationId !== snapshot.generationId ||
      parsedCopy.asOfDay !== snapshot.asOfDay ||
      parsedMeta.rev !== snapshot.rev ||
      parsedMeta.generationId !== snapshot.generationId ||
      parsedMeta.asOfDay !== snapshot.asOfDay ||
      parsedMeta.copyDigest !== meta.copyDigest
    ) {
      throw new Error('verify');
    }
    store.setItem(PHONE_ACTIVE_KEY, JSON.stringify({ version, ...meta }));
  } catch {
    cleanup();
    return err({ code: 'COPY_FAILED', message: 'Копия не сохранена', retryable: true });
  }
  pruneVersions(store, version, previousVersion);
  return { ok: true, value: snapshot };
}

/** Removes the local copy of the phone: the pointer, the versioned pairs and
 * the previous pair of keys. */
export function clearCopy(): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(PHONE_ACTIVE_KEY);
    store.removeItem(PHONE_COPY_KEY);
    store.removeItem(PHONE_META_KEY);
    store.removeItem(`${PHONE_COPY_KEY}.tmp`);
    const keys: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && key.startsWith(PHONE_VERSION_PREFIX)) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
  } catch {
    // The storage is unavailable: there is nothing to clear.
  }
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
      anchor: typeof parsed.anchor === 'string' ? parsed.anchor : null,
      theme: parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : 'system',
    };
  } catch {
    return config;
  }
}

/** Writes the local configuration of the phone. */
/**
 * The queue of the writes of the configuration of the phone (F07). The calls
 * are applied one after another, so the changes of a quick sequence are all
 * saved.
 */
let configQueue: Promise<unknown> = Promise.resolve();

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

/** The result of the successful receipt of the copy on the phone. `changed`
 * separates the absence of changes (no body is downloaded and the copy is not
 * rewritten) from a new copy; the copy is only present when it changed (R25). */
export interface PhoneRefreshResult {
  changed: boolean;
  copy: SnapshotV1 | null;
  lastSuccessAt: number;
  rev: number;
  generationId?: string | null;
  asOfDay?: string | null;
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
  /** Opens a validated Jira issue of the stored copy without exposing the base URL (R22). */
  openJiraIssue(key: string): Promise<Result<string>>;
}

type PhoneInvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

interface NativePhoneConfig {
  view?: unknown;
  employeeId?: unknown;
  day?: unknown;
  anchor?: unknown;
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
    anchor: typeof v.anchor === 'string' ? v.anchor : null,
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
    if (store.getItem(PHONE_ACTIVE_KEY) !== null) {
      const pointer = readActivePointer(store);
      if (!pointer || !validVersion(pointer.version)) return { lastSuccessAt: null };
      const pair = readVersionedPair(store);
      if (pair) return { lastSuccessAt: pair.meta.lastSuccessAt };
      // A damaged active pair keeps the known receipt moment from the pointer.
      return {
        lastSuccessAt: typeof pointer.lastSuccessAt === 'number' ? pointer.lastSuccessAt : null,
      };
    }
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
      // The changes are applied one after another to the last saved
      // configuration: two quick changes do not erase each other (F07).
      const run = async (): Promise<PhoneConfig> => {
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
      };
      const result = configQueue.then(run, run);
      configQueue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
    async refresh(acceptGeneration: boolean) {
      if (!available()) return noNative<PhoneRefreshResult>();
      try {
        const raw = await invokeFn('phone_refresh_copy', { acceptGeneration });
        if (!raw || typeof raw !== 'object') {
          return err({ code: 'INVALID_RESPONSE', message: 'Некорректный ответ приложения', retryable: false });
        }
        const v = raw as Record<string, unknown>;
        if (typeof v.lastSuccessAt !== 'number' || typeof v.rev !== 'number') {
          return err({ code: 'INVALID_RESPONSE', message: 'Некорректный ответ приложения', retryable: false });
        }
        const generationId = typeof v.generationId === 'string' ? v.generationId : null;
        const asOfDay = typeof v.asOfDay === 'string' ? v.asOfDay : null;
        // An unchanged version comes without the body of the copy (R25).
        if (v.changed === false) {
          return ok({
            changed: false,
            copy: null,
            lastSuccessAt: v.lastSuccessAt,
            rev: v.rev,
            generationId,
            asOfDay,
          });
        }
        const copy = parseSnapshotJson(v.copyJson);
        if (!copy) {
          return err({ code: 'INVALID_RESPONSE', message: 'Некорректный ответ приложения', retryable: false });
        }
        return ok({ changed: true, copy, lastSuccessAt: v.lastSuccessAt, rev: copy.rev });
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
    async openJiraIssue(key: string) {
      if (!available()) return noNative<string>();
      try {
        const raw = await invokeFn('phone_open_jira_issue', { key });
        if (typeof raw !== 'string' || !raw) {
          return err({
            code: 'INVALID_RESPONSE',
            message: 'Некорректный ответ приложения',
            retryable: false,
          });
        }
        return ok(raw);
      } catch (e) {
        return err(normalizeSyncError(e));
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
    async openJiraIssue(key: string) {
      const ws = readWorkspace();
      return openIssue(key, ws?.settings?.jiraBaseUrl ?? '', {
        openUrl: (url) => {
          if (typeof window === 'undefined' || typeof window.open !== 'function') {
            throw new Error('NO_WINDOW');
          }
          window.open(url, '_blank', 'noopener,noreferrer');
        },
      });
    },
  };
}

/** The bridge of the current runtime of the phone. */
export function currentPhoneBridge(): PhoneBridge {
  return isTauriRuntime() ? createNativePhoneBridge() : createBrowserPhoneBridge();
}
