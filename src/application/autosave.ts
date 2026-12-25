/** Field drafts and debounced autosave with retry (C4, T08). */
import type { AppError, Command, FieldEntity, Result } from './contracts';
import { err, ok } from './contracts';
import { newOperationId } from './store';

export type SaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

/** Minimal write interface needed by autosave (WorkspaceStore matches structurally). */
export interface AutosaveStore {
  dispatch(command: Command, options?: { context?: { operationId?: string } }): Promise<Result<{ rev: number }>>;
  idle?(): Promise<void>;
}

interface Entry {
  key: string;
  entity: FieldEntity;
  recordId: string;
  field: string;
  value: unknown;
  version: number;
  /** Stable id of the operation that saves the current value/version. */
  operationId: string | null;
  state: SaveState;
  error?: AppError;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
  lastResult?: Result<unknown>;
}

export interface DraftView {
  key: string;
  entity: FieldEntity;
  recordId: string;
  field: string;
  value: unknown;
  state: SaveState;
  error?: AppError;
}

export interface AutosaveOptions {
  delayMs?: number;
}

const activeAutosaves = new Set<Autosave>();

export class Autosave {
  private entries = new Map<string, Entry>();
  private listeners = new Set<(draft: DraftView | null) => void>();
  private delayMs: number;
  private store: AutosaveStore;

  constructor(store: AutosaveStore, options: AutosaveOptions = {}) {
    this.store = store;
    this.delayMs = options.delayMs ?? 400;
    activeAutosaves.add(this);
  }

  private static keyOf(entity: FieldEntity, recordId: string, field: string): string {
    return `${entity}:${recordId}:${field}`;
  }

  private notify(entry?: Entry): void {
    const view = entry ? this.toView(entry) : null;
    for (const l of this.listeners) l(view);
  }

  private toView(e: Entry): DraftView {
    return { key: e.key, entity: e.entity, recordId: e.recordId, field: e.field, value: e.value, state: e.state, error: e.error };
  }

  subscribe(listener: (draft: DraftView | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private ensure(entity: FieldEntity, recordId: string, field: string): Entry {
    const key = Autosave.keyOf(entity, recordId, field);
    let e = this.entries.get(key);
    if (!e) {
      e = { key, entity, recordId, field, value: undefined, version: 0, operationId: null, state: 'idle', timer: null, inFlight: false };
      this.entries.set(key, e);
    }
    return e;
  }

  set(entity: FieldEntity, recordId: string, field: string, value: unknown, opts: { immediate?: boolean } = {}): void {
    const e = this.ensure(entity, recordId, field);
    if (e.timer !== null) {
      clearTimeout(e.timer);
      e.timer = null;
    }
    e.value = value;
    e.version += 1;
    // Every new value gets one operationId: retries of this exact value repeat
    // the same operation instead of creating a second revision.
    e.operationId = newOperationId();
    e.state = 'pending';
    e.error = undefined;
    this.notify(e);
    if (opts.immediate) {
      void this.launch(e);
    } else {
      e.timer = setTimeout(() => {
        e.timer = null;
        void this.launch(e);
      }, this.delayMs);
    }
  }

  private async launch(e: Entry): Promise<Result<unknown>> {
    if (e.state === 'saved' && !e.error) return ok(undefined);
    if (e.inFlight) {
      // The running request will re-launch with the newest version.
      return e.lastResult ?? ok(undefined);
    }
    if (e.timer !== null) {
      clearTimeout(e.timer);
      e.timer = null;
    }
    const version = e.version;
    const value = e.value;
    const operationId = e.operationId ?? (e.operationId = newOperationId());
    e.inFlight = true;
    e.state = 'saving';
    e.error = undefined;
    this.notify(e);
    let res: Result<{ rev: number }>;
    try {
      res = await this.store.dispatch(
        { type: 'setField', entity: e.entity, id: e.recordId, field: e.field, value },
        { context: { operationId } },
      );
    } catch {
      res = err({ code: 'DISPATCH_FAILED', message: 'Не удалось выполнить сохранение', retryable: true });
    }
    e.inFlight = false;
    e.lastResult = res;
    if (res.ok) {
      if (e.version === version) {
        e.state = 'saved';
        e.error = undefined;
        this.notify(e);
        return ok(undefined);
      }
      // Newer edit arrived while saving — save it next.
      return this.launch(e);
    }
    if (e.version === version) {
      e.state = 'error';
      e.error = res.error;
      this.notify(e);
      return res as Result<unknown>;
    }
    // Newer edit is waiting; try to save it rather than reporting the stale failure.
    return this.launch(e);
  }

  getState(entity: FieldEntity, recordId: string, field: string): SaveState {
    return this.entries.get(Autosave.keyOf(entity, recordId, field))?.state ?? 'idle';
  }

  getError(entity: FieldEntity, recordId: string, field: string): AppError | undefined {
    return this.entries.get(Autosave.keyOf(entity, recordId, field))?.error;
  }

  /** Unsaved draft value for a field, if any (pending, saving or failed). */
  getDraft(entity: FieldEntity, recordId: string, field: string): unknown {
    const e = this.entries.get(Autosave.keyOf(entity, recordId, field));
    if (!e) return undefined;
    if (e.state === 'pending' || e.state === 'saving' || e.state === 'error') return e.value;
    return undefined;
  }

  /** Value to display: unsaved draft overrides the stored value; store updates never clobber it. */
  resolve<T>(entity: FieldEntity, recordId: string, field: string, stored: T): T {
    const draft = this.getDraft(entity, recordId, field);
    return draft === undefined ? stored : (draft as T);
  }

  getDrafts(recordId?: string): DraftView[] {
    return Array.from(this.entries.values())
      .filter((e) => !recordId || e.recordId === recordId)
      .filter((e) => e.state !== 'idle')
      .map((e) => this.toView(e));
  }

  retry(entity: FieldEntity, recordId: string, field: string): Promise<Result<unknown>> {
    const e = this.entries.get(Autosave.keyOf(entity, recordId, field));
    if (!e) return Promise.resolve(ok(undefined));
    // A field that is already saved has no failed operation: repeating its
    // consumed operationId with a fresh ChangeSet would be an OPERATION_CONFLICT.
    if (e.state === 'idle' || e.state === 'saved') return Promise.resolve(ok(undefined));
    e.state = 'pending';
    e.error = undefined;
    this.notify(e);
    return this.launch(e);
  }

  retryKey(key: string): Promise<Result<unknown>> {
    const e = this.entries.get(key);
    if (!e) return Promise.resolve(ok(undefined));
    if (e.state === 'idle' || e.state === 'saved') return Promise.resolve(ok(undefined));
    e.state = 'pending';
    e.error = undefined;
    this.notify(e);
    return this.launch(e);
  }

  discard(entity: FieldEntity, recordId: string, field: string): void {
    const key = Autosave.keyOf(entity, recordId, field);
    const e = this.entries.get(key);
    if (!e) return;
    if (e.timer !== null) clearTimeout(e.timer);
    this.entries.delete(key);
    this.notify();
  }

  /**
   * Wait for all queued saves (or those of one record). Pending debounces are
   * flushed immediately. Returns the first error if any save failed.
   */
  async flush(recordId?: string): Promise<Result<void>> {
    const matching = () => Array.from(this.entries.values()).filter((e) => !recordId || e.recordId === recordId);
    // Trigger all pending debounces now.
    for (const e of matching()) {
      if (e.state === 'pending' && !e.inFlight && e.timer !== null) {
        clearTimeout(e.timer);
        e.timer = null;
        // Launch asynchronously; loop below waits for completion.
        void this.launch(e);
      } else if (e.state === 'pending' && !e.inFlight && e.timer === null) {
        void this.launch(e);
      }
    }
    // Wait until no entry is in flight or pending/saving.
    for (let i = 0; i < 2000; i++) {
      const busy = matching().some((e) => e.inFlight || e.state === 'saving' || e.state === 'pending');
      if (!busy) break;
      await new Promise((r) => setTimeout(r, 2));
    }
    await this.store.idle?.();
    for (const e of matching()) {
      if (e.state === 'error' && e.error) return err({ ...e.error });
    }
    return ok(undefined);
  }

  /** Whether any field has an unconfirmed or debounced change. */
  hasPendingWork(): boolean {
    return Array.from(this.entries.values()).some(
      (e) => e.inFlight || e.state === 'pending' || e.state === 'saving',
    );
  }

  dispose(): void {
    for (const e of this.entries.values()) {
      if (e.timer !== null) clearTimeout(e.timer);
    }
    this.listeners.clear();
    activeAutosaves.delete(this);
  }
}

/**
 * Flush pending debounced drafts of all active screens before an operation
 * that replaces the database (restore). Entries that already failed are left
 * as explicit unsaved drafts for the user.
 */
export async function flushAutosaves(): Promise<Result<void>> {
  for (const auto of Array.from(activeAutosaves)) {
    if (!auto.hasPendingWork()) continue;
    const res = await auto.flush();
    if (!res.ok) return res;
  }
  return ok(undefined);
}

export function describeSaveState(state: SaveState, error?: AppError): string {
  if (state === 'pending' || state === 'saving') return 'Сохранение…';
  if (state === 'saved') return 'Изменения сохранены';
  if (state === 'error') return error?.message ?? 'Ошибка сохранения';
  return '';
}
