/** Explicit loading of the approved calendar source: native fetch or browser fallback. */
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from './runtime';
import {
  CALENDAR_SOURCE_UNAVAILABLE,
  calendarSourceUrl,
  fetchCalendarSource,
  type CalendarSourceResult,
} from '../integrations/xmlcalendar';

export async function loadCalendarSource(year: number): Promise<CalendarSourceResult> {
  let url: string;
  try {
    url = calendarSourceUrl(year);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Некорректный год календаря' };
  }
  if (isTauriRuntime()) {
    try {
      const text = await invoke<string>('load_calendar_source', { year });
      return { ok: true, text, url };
    } catch (e) {
      const message =
        e && typeof e === 'object' && 'message' in e && typeof (e as { message?: unknown }).message === 'string'
          ? (e as { message: string }).message
          : CALENDAR_SOURCE_UNAVAILABLE;
      return { ok: false, error: message };
    }
  }
  return fetchCalendarSource(year);
}
