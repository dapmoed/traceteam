/** The stand of the phone (T37): the synthetic copy for the checks. */
import { useCallback, useState } from 'react';
import { Phone } from '../app/Phone';
import { makePhoneDemo } from './phoneDemo';

/** Development-only stand of the phone with a synthetic copy. */
export function PhoneStand() {
  const [lastSuccessAt] = useState(() => Math.floor(Date.now() / 1000));
  const ws = makePhoneDemo();
  const refresh = useCallback(async () => {
    // The stand has no network: the copy stays the same.
  }, []);
  return (
    <div className="phone-stand">
      <div className="sr-only" data-testid="phone-stand-note">
        Демонстрационный стенд телефона: локальная копия синтетическая
      </div>
      <Phone ws={ws} lastSuccessAt={lastSuccessAt} onRefresh={refresh} />
    </div>
  );
}
