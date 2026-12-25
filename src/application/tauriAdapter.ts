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

/** Errors thrown by the transport itself carry no structured message. */
function isStructuredError(e: unknown): boolean {
  return Boolean(e) && typeof e === 'object' && typeof (e as InvokeError).message === 'string';
}

export function createTauriAdapter(): WorkspaceAdapter {
  return {
    async readWorkspace(): Promise<Result<Workspace>> {
      if (!isTauriRuntime()) return err({ code: 'NO_NATIVE', message: 'Приложение запущено вне Tauri' });
      try {
        const raw = await invoke<unknown>('read_workspace');
        return parseWorkspace(raw);
      } catch (e) {
        if (isStructuredError(e)) return { ok: false, error: normalizeNativeError(e) };
        return err({ code: 'READ_FAILED', message: 'Не удалось прочитать данные приложения', retryable: true });
      }
    },
    async applyChanges(input: ChangeSet): Promise<Result<ApplyChangesResult>> {
      if (!isTauriRuntime()) return err({ code: 'NO_NATIVE', message: 'Приложение запущено вне Tauri' });
      try {
        const result = await invoke<ApplyChangesResult>('apply_changes', { input });
        if (!result || typeof result.rev !== 'number') {
          return err({ code: 'INVALID_RESPONSE', message: 'Некорректный ответ приложения', retryable: true });
        }
        return ok(result);
      } catch (e) {
        if (isStructuredError(e)) return { ok: false, error: normalizeNativeError(e) };
        // The response was lost: the change may already be committed. The
        // store repeats the identical ChangeSet with the same operationId.
        return err({
          code: 'UNCONFIRMED_WRITE',
          message: 'Связь с приложением прервана: результат сохранения неизвестен. Повторите сохранение.',
          retryable: true,
        });
      }
    },
  };
}
