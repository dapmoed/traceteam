/** Typed Tauri adapter — no SQL in UI (C1/C4). */
import { invoke } from '@tauri-apps/api/core';
import type { ApplyChangesResult, ChangeSet } from './contracts';
import { err, ok, type Result } from './contracts';
import type { Workspace } from '../domain/model';
import { parseWorkspace } from './contracts';
import type { WorkspaceAdapter } from './store';
import { isTauriRuntime } from '../platform/runtime';

interface InvokeError {
  code?: string;
  message?: string;
  field?: string;
  retryable?: boolean;
}

export function normalizeNativeError(e: unknown): { code: string; message: string; field?: string; retryable: boolean } {
  if (e && typeof e === 'object') {
    const obj = e as InvokeError;
    if (typeof obj.message === 'string') {
      return {
        code: obj.code ?? 'NATIVE_ERROR',
        message: obj.message,
        field: obj.field,
        retryable: Boolean(obj.retryable),
      };
    }
  }
  if (typeof e === 'string') {
    return { code: 'NATIVE_ERROR', message: e, retryable: false };
  }
  return { code: 'NATIVE_ERROR', message: 'Операция не выполнена', retryable: false };
}

export function createTauriAdapter(): WorkspaceAdapter {
  return {
    async readWorkspace(): Promise<Result<Workspace>> {
      if (!isTauriRuntime()) return err({ code: 'NO_NATIVE', message: 'Приложение запущено вне Tauri' });
      try {
        const raw = await invoke<unknown>('read_workspace');
        return parseWorkspace(raw);
      } catch (e) {
        return { ok: false, error: normalizeNativeError(e) };
      }
    },
    async applyChanges(input: ChangeSet): Promise<Result<ApplyChangesResult>> {
      if (!isTauriRuntime()) return err({ code: 'NO_NATIVE', message: 'Приложение запущено вне Tauri' });
      try {
        const result = await invoke<ApplyChangesResult>('apply_changes', { input });
        if (!result || typeof result.rev !== 'number') {
          return err({ code: 'INVALID_RESPONSE', message: 'Некорректный ответ приложения' });
        }
        return ok(result);
      } catch (e) {
        return { ok: false, error: normalizeNativeError(e) };
      }
    },
  };
}
