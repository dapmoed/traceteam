/** Runtime platform detection. The shell is chosen by the native platform, never by URL access. */
export function isPhoneRuntime(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const platform = (navigator as { platform?: string }).platform || '';
  return /iPhone|iPad|iPod/i.test(ua) || /iPhone|iPad|iPod/i.test(platform);
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}
