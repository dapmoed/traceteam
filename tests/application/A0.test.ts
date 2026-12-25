/**
 * A0 (review #54): acceptance scenario through the real TypeScript commands and a
 * temporary SQLite database with foreign keys enabled. The helper process
 * `review_workspace` is a review/test example, not an application command.
 */
import { createElement, useEffect, useState } from 'react';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ACC, runAcceptanceScenario } from '../fixtures/acceptance';
import { analyticsView } from '../../src/application/analytics';
import { reportFilter } from '../../src/domain/reportFilter';
import { parseWorkspace, type ApplyChangesResult, type ChangeSet } from '../../src/application/contracts';
import { err, ok, type Result } from '../../src/application/contracts';
import { WorkspaceStore, type WorkspaceAdapter } from '../../src/application/store';
import type { Workspace } from '../../src/domain/model';
import { EmployeeForm } from '../../src/features/team/EmployeeForm';

const root = resolve(import.meta.dirname, '../..');
const exe = join(
  root,
  'src-tauri',
  'target',
  'debug',
  'examples',
  process.platform === 'win32' ? 'review_workspace.exe' : 'review_workspace',
);

/** Builds the review helper. Requires `dist/` from `npm run build` (as in F1 order). */
function ensureHelper(): void {
  execFileSync(
    'cargo',
    ['build', '--locked', '--manifest-path', join(root, 'src-tauri', 'Cargo.toml'), '--example', 'review_workspace'],
    { cwd: root, stdio: 'pipe' },
  );
  if (!existsSync(exe)) throw new Error(`Помощник A0 не найден: ${exe}`);
}

class ReviewProcess implements WorkspaceAdapter {
  private child: ChildProcessWithoutNullStreams;
  private pending: Array<(line: string) => void> = [];
  private buffer: string[] = [];
  private stderr = '';

  constructor(dbPath: string) {
    this.child = spawn(exe, [dbPath, ACC.today], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stderr.on('data', (chunk) => {
      this.stderr += String(chunk);
    });
    const rl = createInterface({ input: this.child.stdout });
    rl.on('line', (line) => {
      const waiter = this.pending.shift();
      if (waiter) waiter(line);
      else this.buffer.push(line);
    });
  }

  private nextLine(): Promise<string> {
    const buffered = this.buffer.shift();
    if (buffered !== undefined) return Promise.resolve(buffered);
    return new Promise((resolveLine, reject) => {
      const timer = setTimeout(() => reject(new Error(`Нет ответа review_workspace. stderr: ${this.stderr}`)), 15000);
      this.pending.push((line) => {
        clearTimeout(timer);
        resolveLine(line);
      });
      this.child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`review_workspace завершился (${code}). stderr: ${this.stderr}`));
      });
    });
  }

  private async send(request: unknown): Promise<unknown> {
    this.child.stdin.write(`${JSON.stringify(request)}\n`);
    return JSON.parse(await this.nextLine());
  }

  async readWorkspace(): Promise<Result<Workspace>> {
    const reply = (await this.send({ cmd: 'read' })) as
      | { ok: true; value: unknown }
      | { ok: false; error: { code: string; message: string; field?: string; retryable?: boolean } };
    if (!reply.ok) return err(reply.error);
    const parsed = parseWorkspace(reply.value);
    if (!parsed.ok) return parsed;
    return ok(parsed.value);
  }

  async applyChanges(input: ChangeSet): Promise<Result<ApplyChangesResult>> {
    const reply = (await this.send({ cmd: 'apply', input })) as
      | { ok: true; value: ApplyChangesResult }
      | { ok: false; error: { code: string; message: string; field?: string; retryable?: boolean } };
    if (!reply.ok) return err(reply.error);
    return ok(reply.value);
  }

  close(): void {
    try {
      this.child.stdin.end('{"cmd":"quit"}\n');
    } catch {
      /* already closed */
    }
    this.child.kill();
  }
}

function EmployeeFormHarness({
  store,
  onDone,
}: {
  store: WorkspaceStore;
  onDone: () => void;
}) {
  const [ws, setWs] = useState(store.getWorkspace());
  useEffect(() => store.subscribe(setWs), [store]);
  return createElement(EmployeeForm, {
    ws,
    dispatch: (command, options) => store.dispatch(command, options),
    onDone,
  });
}

let tempDir = '';
let helper: ReviewProcess | null = null;

beforeAll(() => {
  ensureHelper();
  tempDir = mkdtempSync(join(tmpdir(), 'traceteam-a0-'));
  helper = new ReviewProcess(join(tempDir, 'workspace.db'));
}, 180_000);

afterAll(() => {
  helper?.close();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe('A0 сквозная цепочка TypeScript → SQLite с внешними ключами', () => {
  it(
    'A0 исходные команды T38 проходят без перестановки записей на временной базе',
    async () => {
      const proc = helper!;
      const initial = await proc.readWorkspace();
      expect(initial.ok).toBe(true);
      if (!initial.ok) return;
      expect(initial.value.asOfDay).toBe(ACC.today);
      expect(initial.value.rev).toBe(0);

      const run = await runAcceptanceScenario(proc);
      expect(run.adapter.calls).toHaveLength(21);
      expect(run.ws.employees).toHaveLength(3);
      expect(run.ws.tasks).toHaveLength(4);
      expect(Object.keys(run.ws.calendar.imports)).toHaveLength(8);
      expect(run.ws.calendar.overrides['2026-01-14']?.minutes).toBe(360);

      const filter = reportFilter({ from: ACC.reportPeriod.from, to: ACC.reportPeriod.to });
      const view = analyticsView(run.ws, filter);
      expect(view.load.minutes).toBe(1920);
      expect(view.load.availableMin).toBe(8880);
      expect(view.load.percent).toBe(22);
      expect(view.load.availableDays).toBe(19);
    },
    120_000,
  );

  it(
    'R07 повтор того же ID после потери ответа и после сбоя чтения создаёт один объект в SQLite',
    async () => {
      const proc = helper!;
      const read0 = await proc.readWorkspace();
      expect(read0.ok).toBe(true);
      if (!read0.ok) return;
      const initial = read0.value;
      const roleId = initial.roles[2].id;

      // Lost response after commit: the retry repeats the identical ChangeSet and ID.
      let loseNext = true;
      const lostAttempts: ChangeSet[] = [];
      const lostAdapter: WorkspaceAdapter = {
        readWorkspace: () => proc.readWorkspace(),
        async applyChanges(input) {
          lostAttempts.push(input);
          const res = await proc.applyChanges(input);
          if (loseNext) {
            loseNext = false;
            if (res.ok) return err({ code: 'TIMEOUT', message: 'Ответ не получен', retryable: true });
          }
          return res;
        },
      };
      const store = new WorkspaceStore(lostAdapter, initial);
      const lostId = 'a0-r07-lost-response';
      const command = { type: 'createEmployee' as const, fullName: 'A0 Потерянный Ответ', roleId, color: '#66C58B' };
      const first = await store.dispatch(command, { context: { operationId: lostId } });
      expect(first.ok).toBe(false);
      const retry = await store.dispatch(command, { context: { operationId: lostId } });
      expect(retry.ok).toBe(true);
      expect(lostAttempts).toHaveLength(2);
      expect(lostAttempts[1].operationId).toBe(lostAttempts[0].operationId);
      expect(lostAttempts[1]).toBe(lostAttempts[0]);

      // Confirmed write with failed read: the retry reads only, no second write.
      const readAfterLost = await proc.readWorkspace();
      expect(readAfterLost.ok).toBe(true);
      if (!readAfterLost.ok) return;
      const beforeReadFail = readAfterLost.value;
      let failRead = true;
      const readAttempts: ChangeSet[] = [];
      const readAdapter: WorkspaceAdapter = {
        async readWorkspace() {
          if (failRead) {
            failRead = false;
            return err({ code: 'READ_FAILED', message: 'Не удалось прочитать данные', retryable: true });
          }
          return proc.readWorkspace();
        },
        applyChanges(input) {
          readAttempts.push(input);
          return proc.applyChanges(input);
        },
      };
      const store2 = new WorkspaceStore(readAdapter, beforeReadFail);
      const readId = 'a0-r07-read-failed';
      const readCommand = { type: 'createEmployee' as const, fullName: 'A0 Сбой Чтения', roleId, color: '#66C58B' };
      const firstRead = await store2.dispatch(readCommand, { context: { operationId: readId } });
      expect(firstRead.ok).toBe(false);
      if (!firstRead.ok) expect(firstRead.error.code).toBe('RELOAD_FAILED');
      const retryRead = await store2.dispatch(readCommand, { context: { operationId: readId } });
      expect(retryRead.ok).toBe(true);
      expect(readAttempts).toHaveLength(1);

      const final = await proc.readWorkspace();
      expect(final.ok).toBe(true);
      if (!final.ok) return;
      const ws = final.value;
      expect(ws.employees.filter((e) => e.fullName === 'A0 Потерянный Ответ')).toHaveLength(1);
      expect(ws.events.filter((e) => e.operationId === lostId && e.entityKind === 'employee' && e.type === 'created')).toHaveLength(1);
      expect(ws.employees.filter((e) => e.fullName === 'A0 Сбой Чтения')).toHaveLength(1);
      expect(ws.events.filter((e) => e.operationId === readId && e.entityKind === 'employee' && e.type === 'created')).toHaveLength(1);
      expect(ws.rev).toBe(beforeReadFail.rev + 1);
    },
    120_000,
  );

  it(
    'R08 updateEmployee в SQLite: одна ревизия и история всех полей',
    async () => {
      const proc = helper!;
      const read0 = await proc.readWorkspace();
      expect(read0.ok).toBe(true);
      if (!read0.ok) return;
      const initial = read0.value;
      const emp = initial.employees.find((e) => !e.archivedAt)!;
      const otherRole = initial.roles.find((r) => r.id !== emp.roleId)!;
      const adapter: WorkspaceAdapter = {
        readWorkspace: () => proc.readWorkspace(),
        applyChanges: (input) => proc.applyChanges(input),
      };
      const store = new WorkspaceStore(adapter, initial);
      const result = await store.dispatch({
        type: 'updateEmployee',
        id: emp.id,
        fullName: `${emp.fullName} SQLite`,
        roleId: otherRole.id,
        color: '#A78BFA',
      });
      expect(result.ok).toBe(true);
      const read1 = await proc.readWorkspace();
      expect(read1.ok).toBe(true);
      if (!read1.ok) return;
      const ws = read1.value;
      expect(ws.rev).toBe(initial.rev + 1);
      expect(ws.events).toHaveLength(initial.events.length + 1);
      const updated = ws.employees.find((e) => e.id === emp.id)!;
      expect(updated.fullName).toBe(`${emp.fullName} SQLite`);
      expect(updated.roleId).toBe(otherRole.id);
      expect(updated.color.toLowerCase()).toBe('#a78bfa');
      const ev = ws.events.at(-1)!;
      expect(ev.entityKind).toBe('employee');
      expect(ev.entityId).toBe(emp.id);
      expect(ev.type).toBe('updated');
      expect(ev.before).toMatchObject({ fullName: emp.fullName, roleId: emp.roleId, color: emp.color });
      expect(ev.after).toMatchObject({ fullName: `${emp.fullName} SQLite`, roleId: otherRole.id, color: '#A78BFA' });
    },
    120_000,
  );

  it(
    'R29 повтор кнопки формы создания сотрудника на реальной SQLite создаёт один объект',
    async () => {
      const proc = helper!;
      const read0 = await proc.readWorkspace();
      expect(read0.ok).toBe(true);
      if (!read0.ok) return;
      const initial = read0.value;
      const attempts: ChangeSet[] = [];
      let loseNext = true;
      const adapter: WorkspaceAdapter = {
        readWorkspace: () => proc.readWorkspace(),
        async applyChanges(input) {
          attempts.push(input);
          const res = await proc.applyChanges(input);
          if (loseNext) {
            loseNext = false;
            if (res.ok) {
              return err({ code: 'TIMEOUT', message: 'Ответ не получен', retryable: true });
            }
          }
          return res;
        },
      };
      const store = new WorkspaceStore(adapter, initial);
      let done = 0;
      render(
        createElement(EmployeeFormHarness, {
          store,
          onDone: () => {
            done += 1;
          },
        }),
      );
      fireEvent.change(screen.getByTestId('employee-name'), {
        target: { value: 'A0 Повтор Кнопки' },
      });
      fireEvent.click(screen.getByTestId('employee-submit'));
      await waitFor(() =>
        expect(screen.getByTestId('employee-error')).toHaveTextContent('Ответ не получен'),
      );
      await waitFor(() => expect(screen.getByTestId('employee-submit')).not.toBeDisabled());
      // The first click committed to SQLite, the response was lost; the same
      // form button repeats the original operation ID and the same ChangeSet.
      fireEvent.click(screen.getByTestId('employee-submit'));
      await waitFor(() => expect(done).toBe(1));
      expect(attempts).toHaveLength(2);
      expect(attempts[1].operationId).toBe(attempts[0].operationId);
      expect(attempts[1]).toBe(attempts[0]);
      expect(screen.queryByTestId('employee-error')).toBeNull();

      const final = await proc.readWorkspace();
      expect(final.ok).toBe(true);
      if (!final.ok) return;
      const ws = final.value;
      const created = ws.employees.filter((e) => e.fullName === 'A0 Повтор Кнопки');
      expect(created).toHaveLength(1);
      const createdEvents = ws.events.filter(
        (e) => e.entityKind === 'employee' && e.type === 'created' && e.entityId === created[0].id,
      );
      expect(createdEvents).toHaveLength(1);
      expect(createdEvents[0].operationId).toBe(attempts[0].operationId);
      expect(ws.rev).toBe(initial.rev + 1);
    },
    120_000,
  );
});
