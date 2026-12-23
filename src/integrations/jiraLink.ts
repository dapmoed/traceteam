/** Jira issue key parsing and canonical URL building (C4, T12). No Jira API requests. */
import type { Task, Workspace } from '../domain/model';
import { err, ok, type Result } from '../application/contracts';

export type IssueKey = string;

export class JiraLinkError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'JiraLinkError';
    this.code = code;
  }
}

const KEY_RE = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

export function normalizeIssueKey(value: string): IssueKey | null {
  const trimmed = value.trim();
  if (!trimmed || !KEY_RE.test(trimmed)) return null;
  return trimmed.toUpperCase();
}

/** Validates and normalizes the Jira base URL, preserving the deployment path. */
export function normalizeJiraBase(base: string): Result<string> {
  const trimmed = base.trim();
  if (trimmed === '') return ok('');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return err({ code: 'INVALID_JIRA_BASE', message: 'Некорректный адрес сервера Jira', field: 'jiraBaseUrl' });
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return err({ code: 'INVALID_JIRA_BASE', message: 'Адрес Jira должен начинаться с http:// или https://', field: 'jiraBaseUrl' });
  }
  if (!url.hostname) {
    return err({ code: 'INVALID_JIRA_BASE', message: 'В адресе Jira не указан сервер', field: 'jiraBaseUrl' });
  }
  if (url.username || url.password) {
    return err({ code: 'INVALID_JIRA_BASE', message: 'Адрес Jira не должен содержать логин или пароль', field: 'jiraBaseUrl' });
  }
  if (url.search || url.hash) {
    return err({ code: 'INVALID_JIRA_BASE', message: 'Базовый адрес Jira не должен содержать параметры или якорь', field: 'jiraBaseUrl' });
  }
  const path = url.pathname.replace(/\/+$/, '');
  return ok(`${url.protocol}//${url.host}${path}`);
}

/**
 * Extracts an issue key from a bare key or a full link that belongs to the configured
 * Jira server (same protocol, host, port and deployment path). Dashes/query tails are ignored.
 */
export function parseIssue(value: string, base: string): IssueKey | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const bare = normalizeIssueKey(trimmed);
  if (bare) return bare;
  if (!trimmed.includes('://')) return null;
  const normalizedBase = normalizeJiraBase(base);
  if (!normalizedBase.ok || normalizedBase.value === '') return null;
  let baseUrl: URL;
  let parsed: URL;
  try {
    baseUrl = new URL(normalizedBase.value);
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== baseUrl.protocol) return null;
  if (parsed.hostname !== baseUrl.hostname || parsed.port !== baseUrl.port) return null;
  if (parsed.username || parsed.password) return null;
  const basePath = baseUrl.pathname.replace(/\/+$/, '');
  const prefix = `${basePath}/browse/`;
  if (!parsed.pathname.startsWith(prefix)) return null;
  const tail = parsed.pathname.slice(prefix.length);
  if (!tail || tail.includes('/')) return null;
  return normalizeIssueKey(tail);
}

/** Rebuilds the canonical issue URL from the configured base and a validated key. */
export function formatIssue(key: IssueKey, base: string): string {
  const baseResult = normalizeJiraBase(base);
  if (!baseResult.ok) throw new JiraLinkError('INVALID_JIRA_BASE', baseResult.error.message);
  if (baseResult.value === '') throw new JiraLinkError('JIRA_NOT_CONFIGURED', 'Не настроен адрес сервера Jira');
  const normalizedKey = normalizeIssueKey(key);
  if (!normalizedKey) throw new JiraLinkError('INVALID_ISSUE_KEY', 'Некорректный ключ Jira');
  const url = `${baseResult.value}/browse/${normalizedKey}`;
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new JiraLinkError('INVALID_JIRA_BASE', 'Недопустимая схема ссылки');
  }
  return url;
}

/**
 * Label priority: own issue key, then parent's key for a child (never copied into the child),
 * then plain title.
 */
export function displayIssue(task: Task, parent?: Task | null): string {
  if (task.jiraKey) return task.jiraKey;
  if (parent && task.parentId === parent.id && parent.jiraKey) return parent.jiraKey;
  return task.title;
}

/** Duplicate warning for a key; duplicates are allowed and never block saving. */
export function duplicateKeyWarning(ws: Workspace, key: string, excludeTaskId?: string | null): string | null {
  const normalized = normalizeIssueKey(key);
  if (!normalized) return null;
  const dup = ws.tasks.find((t) => t.jiraKey?.toUpperCase() === normalized && t.id !== excludeTaskId);
  if (!dup) return null;
  return `Ключ ${normalized} уже указан у задачи «${dup.title}». Дубликат не блокирует сохранение.`;
}

export interface LinkEnvironment {
  clipboard?: { writeText(text: string): Promise<void> };
  openUrl?: (url: string) => Promise<void> | void;
}

/** Copies only the normalized key. */
export async function copyIssueKey(key: string, env: LinkEnvironment): Promise<Result<string>> {
  const normalized = normalizeIssueKey(key);
  if (!normalized) return err({ code: 'INVALID_ISSUE_KEY', message: 'Некорректный ключ Jira' });
  if (!env.clipboard) return err({ code: 'NO_CLIPBOARD', message: 'Буфер обмена недоступен' });
  try {
    await env.clipboard.writeText(normalized);
    return ok(normalized);
  } catch {
    return err({ code: 'CLIPBOARD_FAILED', message: 'Не удалось скопировать ключ' });
  }
}

/** Copies the canonical URL rebuilt from the configured base. */
export async function copyIssueUrl(key: string, base: string, env: LinkEnvironment): Promise<Result<string>> {
  let url: string;
  try {
    url = formatIssue(key, base);
  } catch (e) {
    const code = e instanceof JiraLinkError ? e.code : 'INVALID_ISSUE_KEY';
    return err({ code, message: e instanceof Error ? e.message : 'Некорректная ссылка' });
  }
  if (!env.clipboard) return err({ code: 'NO_CLIPBOARD', message: 'Буфер обмена недоступен' });
  try {
    await env.clipboard.writeText(url);
    return ok(url);
  } catch {
    return err({ code: 'CLIPBOARD_FAILED', message: 'Не удалось скопировать ссылку' });
  }
}

/** Opens a validated issue link; an unverified string never reaches the system shell. */
export async function openIssue(key: string, base: string, env: LinkEnvironment): Promise<Result<string>> {
  let url: string;
  try {
    url = formatIssue(key, base);
  } catch (e) {
    const code = e instanceof JiraLinkError ? e.code : 'INVALID_ISSUE_KEY';
    return err({ code, message: e instanceof Error ? e.message : 'Некорректная ссылка' });
  }
  if (!env.openUrl) return err({ code: 'NO_OPENER', message: 'Открытие ссылок недоступно' });
  try {
    await env.openUrl(url);
    return ok(url);
  } catch {
    return err({ code: 'OPEN_FAILED', message: 'Не удалось открыть ссылку в браузере' });
  }
}
