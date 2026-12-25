/** Device preferences as a React state: reloaded whenever they are saved (review #38). */
import { useEffect, useState } from 'react';
import { loadPreferences, type Preferences } from './preferences';

export function usePreferences(): Preferences {
  const [prefs, setPrefs] = useState<Preferences>(() => loadPreferences());
  useEffect(() => {
    const reload = () => setPrefs(loadPreferences());
    window.addEventListener('traceteam.preferences', reload);
    return () => window.removeEventListener('traceteam.preferences', reload);
  }, []);
  return prefs;
}
