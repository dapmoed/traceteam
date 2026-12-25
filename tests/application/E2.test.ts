/**
 * E2 — reproducible measurement of the save/read path and the meeting screen
 * (review §7, #50, #52, #53).
 *
 * The workspace is measured in two variants: the demo with 100 active tasks
 * and the same set with three years of synthetic history (closed tasks,
 * their cycles, frozen days and events, weekly finished meetings with
 * snapshots). The numbers are printed as E2_BENCH so before/after runs on the
 * same machine can be compared; the checks only guard the invariants.
 */
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { withSyntheticHistory } from '../../src/dev/history';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import { parseWorkspace } from '../../src/application/contracts';
import { buildMeeting, employeeGroups } from '../../src/application/meeting';
import { queryTree } from '../../src/domain/taskQuery';

function percentile(sorted: number[], p: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function summary(values: number[]): { p50: number; p95: number; max: number; raw: number[] } {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    p50: Math.round(percentile(sorted, 50) * 100) / 100,
    p95: Math.round(percentile(sorted, 95) * 100) / 100,
    max: Math.round(sorted[sorted.length - 1] * 100) / 100,
    raw: values.map((v) => Math.round(v * 100) / 100),
  };
}

async function measureStore(ws: ReturnType<typeof makeDemo>, taskId: string): Promise<number[]> {
  const adapter = createFakeAdapter(ws);
  const store = new WorkspaceStore(adapter, ws, { today: () => '2026-12-09' });
  const times: number[] = [];
  for (let i = 0; i < 100; i += 1) {
    const start = performance.now();
    const res = await store.dispatch(
      { type: 'setField', entity: 'task', id: taskId, field: 'title', value: `Заголовок правки ${i}` },
      { context: { today: '2026-12-09', now: '2026-12-09T10:00:00.000Z' } },
    );
    if (!res.ok) throw new Error(res.error.message);
    times.push(performance.now() - start);
  }
  return times;
}

describe('E2 save path and long history', () => {
  it('E2 measures the read payload, 100 edits, the meeting stage and the register search', { timeout: 120_000 }, async () => {
    const base = makeDemo(42, '2026-12-09');
    const history = withSyntheticHistory(base, 3);
    const taskId = base.tasks.find((t) => t.kind === 'atomic' && !t.trashGroupId)!.id;

    const parseTimes: Record<string, number[]> = { base: [], history: [] };
    for (const [name, ws] of [
      ['base', base],
      ['history', history],
    ] as const) {
      const json = JSON.stringify(ws);
      for (let i = 0; i < 20; i += 1) {
        const start = performance.now();
        const parsed = JSON.parse(json) as unknown;
        const res = parseWorkspace(parsed);
        if (!res.ok) throw new Error(res.error.message);
        parseTimes[name].push(performance.now() - start);
      }
    }

    const baseEdits = await measureStore(base, taskId);
    const historyEdits = await measureStore(history, taskId);

    const meetingTimes: Record<string, number> = {};
    for (const [name, ws] of [
      ['base', base],
      ['history', history],
    ] as const) {
      const start = performance.now();
      const meeting = buildMeeting(ws, ws.asOfDay, null, 'e2-meeting');
      const groups = employeeGroups(ws, meeting, { hideDiscussed: false });
      meetingTimes[name] = Math.round((performance.now() - start) * 100) / 100;
      expect(groups.length).toBeGreaterThan(0);
    }

    const searchTimes: Record<string, number> = {};
    for (const [name, ws] of [
      ['base', base],
      ['history', history],
    ] as const) {
      const raw: number[] = [];
      for (let i = 0; i < 20; i += 1) {
        const start = performance.now();
        const rows = queryTree(ws, { search: i % 2 === 0 ? 'Реализация' : 'историческая' });
        raw.push(performance.now() - start);
        expect(rows.length).toBeGreaterThanOrEqual(0);
      }
      searchTimes[name] = summary(raw).p50;
    }

    console.log(
      'E2_BENCH',
      JSON.stringify({
        workspaceBytes: {
          base: JSON.stringify(base).length,
          history: JSON.stringify(history).length,
        },
        counts: {
          tasks: { base: base.tasks.length, history: history.tasks.length },
          events: { base: base.events.length, history: history.events.length },
          meetings: { base: base.meetings.length, history: history.meetings.length },
        },
        parseWorkspace: {
          base: summary(parseTimes.base),
          history: summary(parseTimes.history),
        },
        edits100: {
          base: summary(baseEdits),
          history: summary(historyEdits),
        },
        meetingStageMs: meetingTimes,
        registerSearchP50Ms: searchTimes,
      }),
    );

    expect(history.tasks.length).toBeGreaterThan(base.tasks.length);
    expect(history.events.length).toBeGreaterThan(base.events.length);
    expect(baseEdits).toHaveLength(100);
    expect(historyEdits).toHaveLength(100);
  });
});
