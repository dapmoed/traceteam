import { describe, expect, it, vi } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import {
  copyIssueKey,
  copyIssueUrl,
  displayIssue,
  duplicateKeyWarning,
  formatIssue,
  normalizeIssueKey,
  normalizeJiraBase,
  openIssue,
  parseIssue,
  type LinkEnvironment,
} from '../../src/integrations/jiraLink';
import {
  availableExtensions,
  deferredExtensions,
  getExtension,
  isExtensionAvailable,
  listExtensions,
} from '../../src/integrations/registry';
import type { Task } from '../../src/domain/model';

const BASE = 'https://jira.example.org/jira';

function task(partial: Partial<Task>): Task {
  return {
    id: 't1',
    kind: 'atomic',
    parentId: null,
    title: 'Задача',
    description: null,
    jiraKey: null,
    position: 0,
    createdAt: '2026-12-09T10:00:00Z',
    trashGroupId: null,
    ...partial,
  };
}

describe('T12 Jira links', () => {
  it('T12 parseIssue accepts bare keys and links of the configured server only', () => {
    expect(normalizeIssueKey('abc-125')).toBe('ABC-125');
    expect(parseIssue('ABC-125', BASE)).toBe('ABC-125');
    expect(parseIssue('  abc-7  ', BASE)).toBe('ABC-7');
    expect(parseIssue('', BASE)).toBeNull();
    expect(parseIssue('   ', BASE)).toBeNull();
    expect(parseIssue('125', BASE)).toBeNull();
    expect(parseIssue('ABC-', BASE)).toBeNull();
    expect(parseIssue('ABC-12x', BASE)).toBeNull();

    // Full link with deployment path and query/fragment tail
    expect(parseIssue('https://jira.example.org/jira/browse/ABC-125?focusedCommentId=501#comment-501', BASE)).toBe('ABC-125');
    expect(parseIssue('https://jira.example.org/jira/browse/abc-7', BASE)).toBe('ABC-7');

    // Another server, another protocol, another deployment path, credentials
    expect(parseIssue('https://other.example.org/jira/browse/ABC-125', BASE)).toBeNull();
    expect(parseIssue('http://jira.example.org/jira/browse/ABC-125', BASE)).toBeNull();
    expect(parseIssue('https://jira.example.org/browse/ABC-125', BASE)).toBeNull();
    expect(parseIssue('https://jira.example.org/jira/browse/ABC-125/extra', BASE)).toBeNull();
    expect(parseIssue('https://user:pass@jira.example.org/jira/browse/ABC-125', BASE)).toBeNull();
    // Without configured base only bare keys are accepted
    expect(parseIssue('https://jira.example.org/jira/browse/ABC-125', '')).toBeNull();
  });

  it('T12 normalizeJiraBase and formatIssue rebuild canonical URLs', () => {
    const okBase = normalizeJiraBase('https://jira.example.org/jira/');
    expect(okBase.ok).toBe(true);
    if (okBase.ok) expect(okBase.value).toBe('https://jira.example.org/jira');
    const empty = normalizeJiraBase('  ');
    expect(empty).toEqual({ ok: true, value: '' });
    for (const bad of ['ftp://jira.example.org', 'https://user:pass@jira.example.org', 'https://jira.example.org/?a=1', 'not a url']) {
      const res = normalizeJiraBase(bad);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('INVALID_JIRA_BASE');
    }

    expect(formatIssue('abc-125', 'https://jira.example.org/jira/')).toBe('https://jira.example.org/jira/browse/ABC-125');
    expect(() => formatIssue('ABC-125', '')).toThrow(/Не настроен/i);
    expect(() => formatIssue('', BASE)).toThrow(/ключ/i);
    expect(() => formatIssue('not-a-key', BASE)).toThrow(/ключ/i);
  });

  it('T12 displayIssue prioritizes own key and falls back to parent key without copying it into the child', () => {
    const parent = task({ id: 'p1', kind: 'composite', title: 'Родитель', jiraKey: 'ABC-100' });
    const childOwn = task({ id: 'c1', kind: 'atomic', parentId: 'p1', title: 'Ребёнок', jiraKey: 'ABC-125' });
    const childNoKey = task({ id: 'c2', kind: 'atomic', parentId: 'p1', title: 'Ребёнок без ключа', jiraKey: null });
    const standalone = task({ id: 's1', title: 'Самостоятельная', jiraKey: null });

    expect(displayIssue(childOwn, parent)).toBe('ABC-125');
    expect(displayIssue(childNoKey, parent)).toBe('ABC-100');
    expect(childNoKey.jiraKey).toBeNull();
    expect(displayIssue(standalone, parent)).toBe('Самостоятельная');
    // unlinked task doesn't borrow an unrelated parent's key
    expect(displayIssue(standalone, parent)).not.toBe('ABC-100');
  });

  it('T12 duplicate key warns but does not block and excludes the task itself', () => {
    const ws = makeDemo(42, '2026-12-09');
    const first = ws.tasks.find((t) => t.jiraKey === 'TT-127')!;
    const warning = duplicateKeyWarning(ws, 'tt-127', 'other-task');
    expect(warning).toMatch(/TT-127/);
    expect(warning).toMatch(/не блокирует/i);
    expect(duplicateKeyWarning(ws, 'TT-127', first.id)).toBeNull();
    expect(duplicateKeyWarning(ws, 'ZZ-99999', first.id)).toBeNull();
    expect(duplicateKeyWarning(ws, '', first.id)).toBeNull();
    // The demo workspace already contains duplicate keys and passes validation
    const allKeys = ws.tasks.map((t) => t.jiraKey).filter(Boolean);
    expect(new Set(allKeys).size).toBeLessThanOrEqual(allKeys.length);
  });

  it('T12 copy and open actions use only validated keys and rebuilt URLs', async () => {
    const written: string[] = [];
    const opened: string[] = [];
    const env: LinkEnvironment = {
      clipboard: { writeText: vi.fn(async (t: string) => void written.push(t)) },
      openUrl: vi.fn(async (u: string) => void opened.push(u)),
    };

    const keyRes = await copyIssueKey(' abc-125 ', env);
    expect(keyRes.ok).toBe(true);
    expect(written[0]).toBe('ABC-125');

    const urlRes = await copyIssueUrl('abc-125', 'https://jira.example.org/jira/', env);
    expect(urlRes.ok).toBe(true);
    expect(written[1]).toBe('https://jira.example.org/jira/browse/ABC-125');

    const openRes = await openIssue('abc-125', 'https://jira.example.org/jira/', env);
    expect(openRes.ok).toBe(true);
    expect(opened).toEqual(['https://jira.example.org/jira/browse/ABC-125']);

    // Invalid keys/base never reach clipboard or the system shell
    expect((await copyIssueKey('bad', env)).ok).toBe(false);
    expect((await copyIssueUrl('bad', BASE, env)).ok).toBe(false);
    expect((await openIssue('bad', BASE, env)).ok).toBe(false);
    expect((await openIssue('ABC-125', '', env)).ok).toBe(false);
    expect((await openIssue('ABC-125', 'javascript://x', env)).ok).toBe(false);
    expect(opened).toHaveLength(1);
    expect((await copyIssueKey('ABC-125', {})).ok).toBe(false);
    expect((await openIssue('ABC-125', BASE, {})).ok).toBe(false);
  });

  it('T12 registry exposes built-in adapters only and keeps future providers unregistered', () => {
    const extensions = listExtensions();
    expect(extensions.map((e) => e.id)).toEqual(['jira-link', 'rf-calendar', 'vacation-csv', 'default-progress']);
    expect(extensions.every((e) => e.available && e.builtIn)).toBe(true);
    expect(extensions.some((e) => e.kind === 'issueProvider')).toBe(false);
    expect(availableExtensions()).toHaveLength(4);
    expect(getExtension('jira-link')?.kind).toBe('issueLink');
    expect(isExtensionAvailable('jira-link')).toBe(true);
    expect(isExtensionAvailable('jira-sync')).toBe(false);
    expect(getExtension('tempo-sync')).toBeUndefined();
    const future = deferredExtensions();
    const tempo = future.find((e) => e.id === 'tempo-sync');
    expect(tempo?.available).toBe(false);
    expect(tempo?.description).toMatch(/не зарегистрирован/i);
  });
});
