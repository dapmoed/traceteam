/**
 * T33 — the preferences of the device: the approved values, the migration of
 * the older scheme and the saving of one group without losing the others.
 */
import { describe, expect, it } from 'vitest';
import {
  defaultPreferences,
  loadPreferences,
  PREFERENCES_KEY,
  PREFERENCES_VERSION,
  savePreferences,
} from '../../src/platform/preferences';

/** Storage in memory for the test. */
class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

describe('T33 the preferences of the device', () => {
  it('stores supported date formats and rejects unknown formats', async () => {
    const store = new MemoryStorage();
    await savePreferences({ general: { dateFormat: 'yyyy-MM-dd' } }, store);
    expect(loadPreferences(PREFERENCES_VERSION, store).general.dateFormat).toBe('yyyy-MM-dd');
    await savePreferences({ general: { dateFormat: 'dd/MM/yyyy' } }, store);
    expect(loadPreferences(PREFERENCES_VERSION, store).general.dateFormat).toBe('dd/MM/yyyy');
    store.setItem(PREFERENCES_KEY, JSON.stringify({ version: PREFERENCES_VERSION, general: { dateFormat: 'unknown' } }));
    expect(loadPreferences(PREFERENCES_VERSION, store).general.dateFormat).toBe('dd.MM.yyyy');
  });
  it('T33 the first run applies the approved values', () => {
    const prefs = loadPreferences(PREFERENCES_VERSION, new MemoryStorage());
    expect(prefs.general.language).toBe('ru');
    expect(prefs.general.theme).toBe('system');
    expect(prefs.general.dateFormat).toBe('dd.MM.yyyy');
    expect(prefs.general.firstDayOfWeek).toBe(1);
    expect(prefs.planner.scale).toBe('2');
    expect(prefs.planner.backlogPanel).toBe('bottom');
    expect(prefs.planner.rowHeight).toBe(56);
    expect(prefs.trash.retentionDays).toBe(30);
    expect(prefs.backup.schedule).toBe('daily');
    expect(prefs.backup.keep).toBe(30);
    expect(prefs.version).toBe(PREFERENCES_VERSION);
  });

  it('T33 the older scheme is migrated without losing the values', () => {
    const store = new MemoryStorage();
    store.setItem(
      PREFERENCES_KEY,
      JSON.stringify({
        version: 1,
        theme: 'dark',
        plannerScale: '1',
        panelPosition: 'side',
        rowHeight: 72,
        trashRetentionDays: 45,
        backupKeep: 10,
      }),
    );
    const prefs = loadPreferences(PREFERENCES_VERSION, store);
    expect(prefs.general.theme).toBe('dark');
    expect(prefs.planner.scale).toBe('1');
    expect(prefs.planner.backlogPanel).toBe('side');
    expect(prefs.planner.rowHeight).toBe(72);
    expect(prefs.trash.retentionDays).toBe(45);
    expect(prefs.backup.keep).toBe(10);
    // The values that the older scheme did not hold stay as they were approved.
    expect(prefs.general.language).toBe('ru');
    expect(prefs.general.dateFormat).toBe('dd.MM.yyyy');
    expect(prefs.backup.schedule).toBe('daily');
  });

  it('T33 the values of the older keys of the shell and the planner are taken', () => {
    const store = new MemoryStorage();
    store.setItem('traceteam.prefs', JSON.stringify({ theme: 'light', section: 'team' }));
    store.setItem(
      'traceteam.planner.prefs',
      JSON.stringify({ scale: '1', panelPosition: 'side' }),
    );
    const prefs = loadPreferences(PREFERENCES_VERSION, store);
    expect(prefs.general.theme).toBe('light');
    expect(prefs.planner.scale).toBe('1');
    expect(prefs.planner.backlogPanel).toBe('side');
  });

  it('T33 a broken or unknown value falls back to the approved one', () => {
    const store = new MemoryStorage();
    store.setItem(PREFERENCES_KEY, '{ broken');
    const prefs = loadPreferences(PREFERENCES_VERSION, store);
    expect(prefs.general.theme).toBe('system');
    expect(prefs.planner.scale).toBe('2');

    const store2 = new MemoryStorage();
    store2.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ version: 2, general: { theme: 'neon' }, planner: { scale: '5' }, trash: { retentionDays: 'many' } }),
    );
    const prefs2 = loadPreferences(PREFERENCES_VERSION, store2);
    expect(prefs2.general.theme).toBe('system');
    expect(prefs2.planner.scale).toBe('2');
    expect(prefs2.trash.retentionDays).toBe(30);
  });

  it('T33 saving one group keeps the other groups', async () => {
    const store = new MemoryStorage();
    const result = await savePreferences(
      { planner: { ...defaultPreferences().planner, scale: '1', backlogPanel: 'side' } },
      store,
    );
    expect(result.ok).toBe(true);

    const saved = loadPreferences(PREFERENCES_VERSION, store);
    expect(saved.planner.scale).toBe('1');
    expect(saved.planner.backlogPanel).toBe('side');
    // The other groups keep their values.
    expect(saved.general.theme).toBe('system');
    expect(saved.trash.retentionDays).toBe(30);
    expect(saved.backup.keep).toBe(30);
  });

  it('T33 the colors accept only the hex values', async () => {
    const store = new MemoryStorage();
    await savePreferences({ colors: { status: { open: '#123456' } } }, store);
    const saved = loadPreferences(PREFERENCES_VERSION, store);
    expect(saved.colors.status.open).toBe('#123456');

    const store2 = new MemoryStorage();
    store2.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ version: 2, colors: { status: { open: 'red' }, workTypes: { a: '#ABCDEF' } } }),
    );
    const saved2 = loadPreferences(PREFERENCES_VERSION, store2);
    expect(saved2.colors.status.open).toBe('#98A6B6');
    expect(saved2.colors.workTypes.a).toBe('#ABCDEF');
  });

  it('T33 without a storage the preferences are not saved', async () => {
    const result = await savePreferences({}, null);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NO_STORAGE');
  });
});
