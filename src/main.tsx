import React from 'react';
import ReactDOM from 'react-dom/client';
import { isPhoneRuntime, isTauriRuntime } from './platform/runtime';
import './styles/tokens.css';
import './styles/layout.css';
import './features/planner/planner.css';

// Стенды входят в dev-сборку и в отдельную тестовую сборку e2e (`--mode e2e`),
// но не в production. Тестовая сборка обслуживается `vite preview`: интерфейс
// в e2e работает на-production и отвечает заметно быстрее dev-сервера.
const standsEnabled = import.meta.env.DEV || import.meta.env.MODE === 'e2e';

const DevStand = standsEnabled
  ? React.lazy(() => import('./dev/Stand').then((m) => ({ default: m.DevStand })))
  : null;

const PhoneStand = standsEnabled
  ? React.lazy(() => import('./dev/PhoneStand').then((m) => ({ default: m.PhoneStand })))
  : null;

/** The stand of the phone is opened by the query `?phone=1` (development only). */
function isPhoneStand(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('phone') === '1';
}

type ShellComponent = React.ComponentType;

function mount(Shell: ShellComponent): void {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <Shell />
    </React.StrictMode>,
  );
}

function mountDev(Component: React.ComponentType): void {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <React.Suspense fallback={null}>
        <Component />
      </React.Suspense>
    </React.StrictMode>,
  );
}

/**
 * The shells are separate chunks (review #52): the phone does not download the
 * desktop screen and vice versa. The needed shell is imported before the root
 * render, so an initial Suspense boundary does not postpone the first frame.
 */
async function start(): Promise<void> {
  // Настольное приложение (production и Tauri dev) всегда работает с рабочей базой.
  // Браузерный стенд с синтетикой открывается только в браузере разработки и
  // не подменяет данные приложения в Tauri.
  if (isTauriRuntime()) {
    if (isPhoneRuntime()) {
      const { Phone } = await import('./app/Phone');
      mount(Phone);
    } else {
      const { Desktop } = await import('./app/Desktop');
      mount(Desktop);
    }
    return;
  }
  if (isPhoneStand() && PhoneStand) {
    mountDev(PhoneStand);
    return;
  }
  if (isPhoneRuntime()) {
    const { Phone } = await import('./app/Phone');
    mount(Phone);
    return;
  }
  if (DevStand) {
    mountDev(DevStand);
    return;
  }
  const { Desktop } = await import('./app/Desktop');
  mount(Desktop);
}

void start();
