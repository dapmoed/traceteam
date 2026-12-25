/**
 * A0 (review #54): acceptance scenario through the real TypeScript commands and a
 * temporary SQLite database with foreign keys enabled. The helper process
 * `review_workspace` is a review/test example, not an application command.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import type { WorkspaceAdapter } from '../../src/application/store';
import type { Workspace } from '../../src/domain/model';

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
});
