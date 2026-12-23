/**
 * The local copy of the work set on the phone (C6, T37).
 *
 * The phone only reads: it stores the validated copy, replaces it atomically
 * and reads it back. There is no command of a work mutation here: the copy is
 * replaced, never edited. The previous copy stays in place when the new one
 * is not valid, so the phone keeps working after an interrupted transfer.
 */
import type { Workspace } from '../domain/model';
import type { Result } from '../application/contracts';
import { err } from '../application/contracts';
import {
  validateSnapshot,
  type ManifestV1,
  type SnapshotV1,
  type TrustedSource,
} from './snapshot';

export const PHONE_COPY_KEY = 'traceteam.phone.copy';
export const PHONE_CONFIG_KEY = 'traceteam.phone.config';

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
  } catch {
    return err({ code: 'COPY_FAILED', message: 'Копия не сохранена', retryable: true });
  }
  return { ok: true, value: snapshot };
}

/** Removes the local copy of the phone. */
export function clearCopy(): void {
  storage()?.removeItem(PHONE_COPY_KEY);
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
