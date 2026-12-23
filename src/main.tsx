import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import { Desktop } from './app/Desktop';
import { Phone } from './app/Phone';
import { isPhoneRuntime } from './platform/runtime';
import './styles/tokens.css';
import './styles/layout.css';
import './features/planner/planner.css';

const DevStand = import.meta.env.DEV
  ? lazy(() => import('./dev/Stand').then((m) => ({ default: m.DevStand })))
  : null;

const PhoneStand = import.meta.env.DEV
  ? lazy(() => import('./dev/PhoneStand').then((m) => ({ default: m.PhoneStand })))
  : null;

/** The stand of the phone is opened by the query `?phone=1` (development only). */
function isPhoneStand(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('phone') === '1';
}

function Root() {
  if (isPhoneStand() && PhoneStand) {
    return (
      <Suspense fallback={null}>
        <PhoneStand />
      </Suspense>
    );
  }
  if (isPhoneRuntime()) return <Phone />;
  if (DevStand) {
    return (
      <Suspense fallback={null}>
        <DevStand />
      </Suspense>
    );
  }
  return <Desktop />;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
