export type ThemeChoice = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

/** Resolve the visual theme. Manual choice is per device; system follows OS. */
export function resolveTheme(choice: ThemeChoice, darkOS: boolean): ResolvedTheme {
  if (choice === 'system') return darkOS ? 'dark' : 'light';
  return choice;
}

export function applyTheme(theme: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}
