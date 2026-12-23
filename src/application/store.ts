/** Workspace store: single current workspace, serialized dispatch, subscription (C4, T08). */
import type { Context, Workspace } from '../domain/model';
import type { ApplyChangesResult, ChangeSet, Command } from './contracts';
import { err, ok, type AppError, type Result } from './contracts';
import { decide } from './commands';

export interface WorkspaceAdapter {
  readWorkspace(): Promise<Result<Workspace>>;
  applyChanges(input: ChangeSet): Promise<Result<ApplyChangesResult>>;
}

export type WorkspaceListener = (ws: Workspace) => void;

function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `id-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

export function makeContext(ws: Workspace, overrides?: Partial<Context>): Context {
  return {
    now: new Date().toISOString(),
    today: ws.asOfDay,
    operationId: newId(),
    meetingId: null,
    newIds: [],
    ...overrides,
  };
}

export interface DispatchOptions {
  meetingId?: string | null;
  context?: Partial<Context>;
}

export class WorkspaceStore {
  private ws: Workspace;
  private listeners = new Set<WorkspaceListener>();
  private queue: Promise<void> = Promise.resolve();
  private adapter: WorkspaceAdapter;

  constructor(adapter: WorkspaceAdapter, initial: Workspace) {
    this.adapter = adapter;
    this.ws = initial;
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

  /** Reload the workspace from the adapter (e.g. after a stale revision error). */
  async reload(): Promise<Result<Workspace>> {
    const res = await this.adapter.readWorkspace();
    if (res.ok) {
      this.ws = res.value;
      this.notify();
    }
    return res;
  }

  /** Serialize interactive changes; every command waits for the previous one. */
  dispatch(command: Command, options?: DispatchOptions): Promise<Result<{ rev: number }>> {
    const run = async (): Promise<Result<{ rev: number }>> => {
      const ctx = makeContext(this.ws, { ...(options?.context ?? {}), meetingId: options?.meetingId ?? options?.context?.meetingId ?? null });
      const decided = decide(this.ws, command, ctx);
      if (!decided.ok) return decided;
      const changeSet = decided.value;
      // No-op commands (e.g. repeating the same agreed deadline) do not bump the revision.
      if (changeSet.writes.length === 0 && changeSet.changes.length === 0) {
        return ok({ rev: this.ws.rev });
      }
      const applied = await this.adapter.applyChanges(changeSet);
      if (!applied.ok) return applied;
      const reloaded = await this.adapter.readWorkspace();
      if (!reloaded.ok) return reloaded;
      this.ws = reloaded.value;
      this.notify();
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
}

export function errorText(error: AppError): string {
  return error.message;
}

export function validationError(message: string, field?: string): Result<never> {
  return err({ code: 'VALIDATION_ERROR', message, field });
}
