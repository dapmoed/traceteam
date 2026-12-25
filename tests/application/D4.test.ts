/**
 * D4 — device settings apply to the document and to the screens (review #35, #38).
 */
import { describe, expect, it } from 'vitest';
import {
  applyPreferences,
  defaultPreferences,
  loadPreferences,
  PREFERENCES_VERSION,
  savePreferences,
} from '../../src/platform/preferences';
import {
  effectiveColumnWidth,
  OPEN_COLUMN_WIDTHS,
  CLOSED_COLUMN_WIDTHS,
  TITLE_MIN_WIDTH,
} from '../../src/features/register/prefs';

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

describe('D4 register metrics and unify device settings', () => {
  it('D4 the actions column fits both row buttons and the title keeps a readable minimum', () => {
    // Two icon buttons: 29 + 4 gap + 33 + 12 px padding = 78 px.
    expect(OPEN_COLUMN_WIDTHS.actions).toBeGreaterThanOrEqual(78);
    expect(CLOSED_COLUMN_WIDTHS.actions).toBeGreaterThanOrEqual(78);
    expect(TITLE_MIN_WIDTH).toBeGreaterThanOrEqual(160);
    expect(effectiveColumnWidth('title', { title: 40 }, true)).toBe(TITLE_MIN_WIDTH);
  });

  it('D4 applyPreferences sets the theme, status colors and custom calendar colors', () => {
    const prefs = defaultPreferences();
    prefs.colors.status.open = '#123456';
    prefs.colors.weekend = '#112233';
    prefs.colors.workTypes['wt-1'] = '#445566';
    applyPreferences(prefs, 'dark');
    const root = document.documentElement;
    expect(root.dataset.theme).toBe('dark');
    expect(root.style.getPropertyValue('--status-open-bg')).toBe('#123456');
    expect(root.style.getPropertyValue('--status-open-fg')).toBe('#FFFFFF');
    expect(root.style.getPropertyValue('--day-weekend-bg')).toBe('#112233');
    expect(root.style.getPropertyValue('--worktype-wt-1')).toBe('#445566');
    // The default holiday color is not pinned inline so the dark theme token stays in force.
    expect(root.style.getPropertyValue('--day-holiday-bg')).toBe('');

    const defaults = defaultPreferences();
    applyPreferences(defaults, 'light');
    expect(root.style.getPropertyValue('--status-open-bg')).toBe('#98A6B6');
    expect(root.style.getPropertyValue('--status-open-fg')).toBe('#111C29');
    expect(root.style.getPropertyValue('--day-weekend-bg')).toBe('');
  });

  it('D4 the current settings win over the legacy shell and planner keys', async () => {
    const store = new MemoryStorage();
    store.setItem('traceteam.prefs', JSON.stringify({ theme: 'light', section: 'team' }));
    store.setItem('traceteam.planner.prefs', JSON.stringify({ scale: '1', panelPosition: 'side' }));
    await savePreferences(
      {
        general: { ...defaultPreferences().general, theme: 'dark' },
        planner: { scale: '2', backlogPanel: 'bottom', rowHeight: 80 },
      },
      store,
    );
    const prefs = loadPreferences(PREFERENCES_VERSION, store);
    expect(prefs.general.theme).toBe('dark');
    expect(prefs.planner.scale).toBe('2');
    expect(prefs.planner.backlogPanel).toBe('bottom');
    expect(prefs.planner.rowHeight).toBe(80);
  });

  it('D4 a legacy-only profile is read through the migration', () => {
    const store = new MemoryStorage();
    store.setItem('traceteam.prefs', JSON.stringify({ theme: 'dark', section: 'register' }));
    store.setItem(
      'traceteam.planner.prefs',
      JSON.stringify({ scale: '1', panelPosition: 'side', collapsed: true, scrollTop: 40 }),
    );
    const prefs = loadPreferences(PREFERENCES_VERSION, store);
    expect(prefs.general.theme).toBe('dark');
    expect(prefs.planner.scale).toBe('1');
    expect(prefs.planner.backlogPanel).toBe('side');
    // The window state of the planner stays in its own key.
    expect(JSON.parse(store.getItem('traceteam.planner.prefs') ?? '{}').collapsed).toBe(true);
  });
});
