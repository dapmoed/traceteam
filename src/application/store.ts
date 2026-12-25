/** Workspace store: single current workspace, serialized dispatch, subscription (C4, T08). */
import type { Context, Workspace } from '../domain/model';
import type { ApplyChangesResult, ChangeSet, Command } from './contracts';
import { err, ok, type AppError, type Result } from './contracts';
import { decide } from './commands';
import { localDateString } from '../platform/displayDate';

export interface WorkspaceAdapter {
  readWorkspace(): Promise<Result<Workspace>>;
  applyChanges(input: ChangeSet): Promise<Result<ApplyChangesResult>>;
}

export interface WorkspaceStoreOptions {
  /** The local day of the main machine; injectable for controlled tests. */
  today?: () => string;
}

export type WorkspaceListener = (ws: Workspace) => void;

export function newOperationId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `id-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

export function makeContext(ws: Workspace, overrides?: Partial<Context>): Context {
  return {
    now: new Date().toISOString(),
    today: ws.asOfDay,
    operationId: newOperationId(),
    meetingId: null,
    newIds: [],
    ...overrides,
  };
}

export interface DispatchOptions {
  meetingId?: string | null;
  context?: Partial<Context>;
}

/** Errors that mean the ChangeSet must be decided again against fresh data. */
const REDECIDE_ERRORS = new Set(['STALE_REVISION', 'GENERATION_MISMATCH', 'OPERATION_CONFLICT']);
const MAX_CACHED_CHANGESETS = 64;

export class WorkspaceStore {
  private ws: Workspace;
  private listeners = new Set<WorkspaceListener>();
  private queue: Promise<void> = Promise.resolve();
  private adapter: WorkspaceAdapter;
  /** ChangeSets of operations whose outcome is not confirmed yet, by operationId. */
  private changeSets = new Map<string, ChangeSet>();
  private needsReload = false;
  private maintenance = false;
  private todayProvider: () => string;
  private lastLocalDay: string;

  constructor(adapter: WorkspaceAdapter, initial: Workspace, options?: WorkspaceStoreOptions) {
    this.adapter = adapter;
    this.ws = initial;
    this.todayProvider = options?.today ?? (() => localDateString());
    this.lastLocalDay = this.todayProvider();
  }

  getWorkspace(): Workspace {
    return this.ws;
  }

  subscribe(listener: WorkspaceListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const l of this.listeners) l(this.ws);
  }

  private rememberChangeSet(operationId: string, changeSet: ChangeSet): void {
    if (this.changeSets.size >= MAX_CACHED_CHANGESETS) {
      const oldest = this.changeSets.keys().next().value;
      if (oldest !== undefined) this.changeSets.delete(oldest);
    }
    this.changeSets.set(operationId, changeSet);
  }

  /** Read the workspace from the adapter and update the store (C4: after success). */
  private async readAndStore(): Promise<Result<Workspace>> {
    let res: Result<Workspace>;
    try {
      res = await this.adapter.readWorkspace();
    } catch {
      res = err({ code: 'READ_FAILED', message: 'Не удалось прочитать данные приложения', retryable: true });
    }
    if (res.ok) {
      const generationChanged = res.value.generationId !== this.ws.generationId;
      this.ws = res.value;
      this.needsReload = false;
      this.lastLocalDay = this.todayProvider();
      // Operations of the previous generation can never be confirmed again.
      if (generationChanged) this.changeSets.clear();
      this.notify();
    }
    return res;
  }

  /**
   * A change of the local day (midnight, sleep, restart) is brought to the
   * database before a command or a read: the native side updates `asOfDay`
   * and bumps the revision, then the workspace is re-read.
   */
  private async syncLocalDay(): Promise<Result<void>> {
    const today = this.todayProvider();
    if (today === this.lastLocalDay) return ok(undefined);
    const reloaded = await this.readAndStore();
    if (!reloaded.ok) {
      return err({
        code: 'DAY_SYNC_FAILED',
        message: `Не удалось обновить рабочий день: ${reloaded.error.message}. Повторите действие.`,
        retryable: true,
      });
    }
    return ok(undefined);
  }

  /** Re-read the workspace when the local day changed (lifecycle timer/focus). */
  refreshIfDayChanged(): Promise<Result<Workspace>> {
    const run = async (): Promise<Result<Workspace>> => {
      if (this.todayProvider() === this.lastLocalDay) return ok(this.ws);
      const synced = await this.syncLocalDay();
      if (!synced.ok) return synced;
      return ok(this.ws);
    };
    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private reloadFailed(error?: AppError): Result<never> {
    return err({
      code: 'RELOAD_FAILED',
      message: error?.message
        ? `Изменение сохранено, но данные не перечитаны: ${error.message}. Повторите сохранение.`
        : 'Изменение сохранено, но данные не перечитаны. Повторите сохранение.',
      retryable: true,
    });
  }

  /** Reload the workspace from the adapter (e.g. after a stale revision error). */
  async reload(): Promise<Result<Workspace>> {
    return this.readAndStore();
  }

  /** Serialize interactive changes; every command waits for the previous one. */
  dispatch(command: Command, options?: DispatchOptions): Promise<Result<{ rev: number }>> {
    if (this.maintenance) {
      return Promise.resolve(
        err({
          code: 'MAINTENANCE',
          message: 'Идёт восстановление базы данных. Изменения временно недоступны.',
          retryable: true,
        }),
      );
    }
    const run = async (): Promise<Result<{ rev: number }>> => {
      const daySynced = await this.syncLocalDay();
      if (!daySynced.ok) return daySynced;
      if (this.needsReload) {
        const reloaded = await this.readAndStore();
        if (!reloaded.ok) return this.reloadFailed(reloaded.error);
      }
      const operationId = options?.context?.operationId ?? newOperationId();
      // A repeated operation must send the identical ChangeSet with the same
      // operationId: the native side answers with the first result instead of
      // applying the change twice (C4).
      const cached = this.changeSets.get(operationId);
      let changeSet: ChangeSet;
      if (cached) {
        changeSet = cached;
      } else {
        const ctx = makeContext(this.ws, {
          ...(options?.context ?? {}),
          operationId,
          meetingId: options?.meetingId ?? options?.context?.meetingId ?? null,
        });
        const decided = decide(this.ws, command, ctx);
        if (!decided.ok) return decided;
        changeSet = decided.value;
        // No-op commands (e.g. repeating the same agreed deadline) do not bump the revision.
        if (changeSet.writes.length === 0 && changeSet.changes.length === 0) {
          return ok({ rev: this.ws.rev });
        }
        this.rememberChangeSet(operationId, changeSet);
      }
      let applied: Result<ApplyChangesResult>;
      try {
        applied = await this.adapter.applyChanges(changeSet);
      } catch {
        // The transport broke: the change may already be committed. Keep the
        // ChangeSet so the retry repeats the same operationId.
        applied = err({
          code: 'APPLY_FAILED',
          message: 'Связь прервана: результат сохранения неизвестен. Повторите действие.',
          retryable: true,
        });
      }
      if (!applied.ok) {
        if (REDECIDE_ERRORS.has(applied.error.code)) {
          this.changeSets.delete(operationId);
          const reloaded = await this.readAndStore();
          if (!reloaded.ok) this.needsReload = true;
        }
        return applied;
      }
      const reloaded = await this.readAndStore();
      if (!reloaded.ok) {
        // The write is confirmed by the native side, only the screen refresh
        // failed. Keep the ChangeSet so a retry confirms the same operation.
        this.needsReload = true;
        return this.reloadFailed(reloaded.error);
      }
      this.changeSets.delete(operationId);
      return ok({ rev: applied.value.rev });
    };
    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** Wait for all queued interactive changes (used before leaving screens). */
  idle(): Promise<void> {
    return this.queue;
  }

  /**
   * Block new interactive commands and wait for the already accepted queue
   * (a database restore replaces the file behind the connection).
   */
  async beginMaintenance(): Promise<void> {
    this.maintenance = true;
    await this.queue;
  }

  /** Allow interactive commands again after the restore attempt finished. */
  endMaintenance(): void {
    this.maintenance = false;
  }

  isMaintenance(): boolean {
    return this.maintenance;
  }
}

export function errorText(error: AppError): string {
  return error.message;
}

export function validationError(message: string, field?: string): Result<never> {
  return err({ code: 'VALIDATION_ERROR', message, field });
}
