/** Isolated native platform calls (C1): only typed Tauri invoke wrappers. */
export { createTauriAdapter, normalizeNativeError } from '../application/tauriAdapter';

import { invoke } from '@tauri-apps/api/core';
import { ok, type Result } from '../application/contracts';
import { normalizeNativeError } from '../application/tauriAdapter';
import { openIssue } from '../integrations/jiraLink';
import { isTauriRuntime } from './runtime';

/**
 * Opens a validated Jira issue link in the system browser. Inside Tauri the
 * native opener rebuilds the URL from the configured base; in the browser
 * stand/test preview the validated canonical URL is opened in a new tab.
 */
export async function openJiraIssue(baseUrl: string, key: string): Promise<Result<string>> {
  if (isTauriRuntime()) {
    try {
      const url = await invoke<string>('open_jira_issue', { baseUrl, key });
      return ok(url);
    } catch (e) {
      return { ok: false, error: normalizeNativeError(e) };
    }
  }
  return openIssue(key, baseUrl, {
    openUrl: (url) => {
      if (typeof window === 'undefined' || typeof window.open !== 'function') {
        throw new Error('NO_WINDOW');
      }
      window.open(url, '_blank', 'noopener,noreferrer');
    },
  });
}
