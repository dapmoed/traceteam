import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseWorkspace, WorkspaceSchema } from '../../src/application/contracts';
import { makeDemo } from '../../src/dev/demo';

const fixturePath = resolve(process.cwd(), 'tests/fixtures/contracts/workspace.json');

describe('T02 demo workspace and contracts', () => {
  it('T02 makeDemo has 10 people and 100 active atomic works', () => {
    const ws = makeDemo(42, '2026-12-09');
    expect(ws.employees).toHaveLength(10);
    const activeAtomics = ws.atomics.filter((a) => a.status !== 'closed');
    expect(activeAtomics).toHaveLength(100);
    expect(parseWorkspace(ws).ok).toBe(true);
  });

  it('T02 demo includes required TT-125/TT-127 structure, absences, pauses and split periods', () => {
    const ws = makeDemo(42, '2026-12-09');
    const parent = ws.tasks.find((t) => t.jiraKey === 'TT-125')!;
    expect(parent.kind).toBe('composite');
    const tt127 = ws.tasks.find((t) => t.jiraKey === 'TT-127')!;
    expect(tt127.parentId).toBe(parent.id);
    const cycle127 = ws.cycles.find((c) => c.taskId === tt127.id)!;
    const sidorov = ws.employees.find((e) => e.id === cycle127.employeeId)!;
    expect(sidorov.fullName).toBe('Сидоров Алексей');
    expect(ws.composites[0].deadline).toBe('2026-12-18');
    // vacation presence
    expect(ws.absences.some((a) => a.employeeId === sidorov.id && a.start === '2026-12-21')).toBe(true);
    // paused
    expect(ws.atomics.some((a) => a.status === 'paused')).toBe(true);
    // two split periods with gap
    expect(ws.cycles.some((c) => c.periods.length === 2 && c.periods[1].gapBefore > 0)).toBe(true);
    // overlapping periods on 2026-12-10 for Сидоров
    const onDay = ws.cycles.filter(
      (c) => c.employeeId === sidorov.id && c.periods.some((p) => p.start <= '2026-12-10' && p.end >= '2026-12-10'),
    );
    expect(onDay.length).toBeGreaterThanOrEqual(2);
    // split periods really have working gap days
    const split = ws.cycles.find((c) => c.periods.length === 2 && c.periods[1].gapBefore > 0)!;
    expect(split.periods[0].end < split.periods[1].start).toBe(true);
  });

  it('T02 regeneration with same seed is identical', () => {
    const a = JSON.stringify(makeDemo(42, '2026-12-09'));
    const b = JSON.stringify(makeDemo(42, '2026-12-09'));
    expect(a).toBe(b);
    const c = JSON.stringify(makeDemo(43, '2026-12-09'));
    expect(c).not.toBe(a);
  });

  it('T02 fixture workspace.json is valid and matches generator output', () => {
    const raw = JSON.parse(readFileSync(fixturePath, 'utf8'));
    const parsed = WorkspaceSchema.strict().safeParse(raw);
    expect(parsed.success).toBe(true);
    const expected = makeDemo(42, '2026-12-09');
    expect(JSON.stringify(raw)).toBe(JSON.stringify(expected));
  });

  it('T02 workspace with unknown version or extra field is rejected', () => {
    const ws = makeDemo(42, '2026-12-09') as unknown as Record<string, unknown>;
    expect(parseWorkspace({ ...ws, schemaVersion: 2 }).ok).toBe(false);
    expect(parseWorkspace({ ...ws, unknownField: 1 }).ok).toBe(false);
    const broken = JSON.parse(JSON.stringify(ws));
    broken.employees = [];
    // empty employees is structurally valid at contract level, Rust validation handles semantics
    expect(parseWorkspace(broken).ok).toBe(true);
  });
});

// Run with UPDATE_FIXTURES=1 only when intentionally regenerating the contract fixture.
if (process.env.UPDATE_FIXTURES === '1') {
  it('T02 writes fixture workspace.json', () => {
    mkdirSync(resolve(process.cwd(), 'tests/fixtures/contracts'), { recursive: true });
    writeFileSync(fixturePath, JSON.stringify(makeDemo(42, '2026-12-09'), null, 2) + '\n');
  });
}
