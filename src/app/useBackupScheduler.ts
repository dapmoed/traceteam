/**
 * The daily copies live in the lifecycle of the application (review #05).
 *
 * The scheduler starts with the application, on return to the window and on
 * the change of the preferences, and repeats the check every hour. A failed
 * copy is retried on the next run; a successful copy is not repeated on the
 * same day. The settings screen only shows the state of the scheduler.
 */
import { useEffect } from 'react';
import { runScheduledBackup } from '../application/maintenance';
import { maintenancePort } from '../platform/maintenance';
import { loadPreferences } from '../platform/preferences';
import { localDateString } from '../platform/displayDate';

const HOUR_MS = 60 * 60 * 1000;

export function useBackupScheduler(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let running = false;
    const trigger = () => {
      if (disposed || running) return;
      running = true;
      try {
        const today = localDateString();
        const prefs = loadPreferences();
        const port = maintenancePort(today);
        void runScheduledBackup(port, {
          folder: prefs.backup.folder,
          keep: prefs.backup.keep,
          today,
          schedule: prefs.backup.schedule,
        }).finally(() => {
          running = false;
        });
      } catch {
        running = false;
      }
    };
    trigger();
    const timer = setInterval(trigger, HOUR_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') trigger();
    };
    window.addEventListener('focus', trigger);
    window.addEventListener('traceteam.preferences', trigger);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      clearInterval(timer);
      window.removeEventListener('focus', trigger);
      window.removeEventListener('traceteam.preferences', trigger);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled]);
}
