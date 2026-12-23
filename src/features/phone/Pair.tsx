/** Pairing screen: desktop QR only on request, iPhone scanner with retry (C6, T06). */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DeviceSummary, PairingView, SyncBridge } from '../../platform/iosSync';

export interface PairProps {
  sync: SyncBridge;
  /** iPhone native camera scanner; returns QR text or null when cancelled. */
  scanQr?: () => Promise<string | null>;
  /** Injected clock for deterministic countdown tests. */
  now?: () => number;
  phone?: boolean;
}

export function Pair({ sync, scanQr, now, phone = false }: PairProps) {
  const nowSec = useCallback(() => Math.floor((now ? now() : Date.now()) / 1000), [now]);
  const [view, setView] = useState<PairingView | null>(null);
  const [nowTick, setNowTick] = useState(() => Math.floor((now ? now() : Date.now()) / 1000));
  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [paired, setPaired] = useState<DeviceSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadDevices = useCallback(async () => {
    const res = await sync.listDevices();
    if (!mounted.current) return;
    if (res.ok) setDevices(res.value);
  }, [sync]);

  useEffect(() => {
    if (phone) return;
    const timer = setTimeout(() => void loadDevices(), 0);
    return () => clearTimeout(timer);
  }, [phone, loadDevices]);

  useEffect(() => {
    if (!view) return;
    const id = setInterval(() => setNowTick(nowSec()), 1000);
    return () => clearInterval(id);
  }, [view, nowSec]);

  const remaining = view ? Math.max(0, view.expiresAt - nowTick) : 0;

  const startPairing = async () => {
    setBusy(true);
    setError(null);
    const res = await sync.startPairing();
    if (!mounted.current) return;
    setBusy(false);
    if (!res.ok) {
      setView(null);
      setError(res.error.message);
      return;
    }
    setView(res.value);
    setNowTick(nowSec());
  };

  const hideQr = () => {
    setView(null);
  };

  const scanAndPair = async () => {
    if (!scanQr) return;
    setBusy(true);
    setError(null);
    try {
      const qr = await scanQr();
      if (!qr) {
        setBusy(false);
        return;
      }
      const res = await sync.pair(qr, null);
      if (!mounted.current) return;
      setBusy(false);
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setPaired(res.value);
    } catch (e) {
      if (!mounted.current) return;
      setBusy(false);
      const message = e instanceof Error ? e.message : 'Нет доступа к камере';
      setError(message);
    }
  };

  const revoke = async (deviceId: string) => {
    const res = await sync.revokeDevice(deviceId);
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    await loadDevices();
  };

  if (phone) {
    return (
      <section className="panel pair-screen" data-testid="pair-phone">
        <h2>Сопряжение с компьютером</h2>
        <p>Отсканируйте QR-код, показанный на компьютере в разделе синхронизации. Код действует 2 минуты.</p>
        <button type="button" data-testid="pair-scan" onClick={() => void scanAndPair()} disabled={busy || !scanQr}>
          {error ? 'Повторить сканирование' : 'Сканировать QR'}
        </button>
        {error ? (
          <p className="form-error" role="alert" data-testid="pair-error">
            {error}
          </p>
        ) : null}
        {paired ? (
          <p data-testid="pair-paired">
            Сопряжено с компьютером {paired.serverId}. Устройство: {paired.deviceId}.
          </p>
        ) : null}
      </section>
    );
  }

  return (
    <section className="panel pair-screen" data-testid="pair-desktop">
      <h2>Синхронизация с iPhone</h2>
      <p>Компьютер и телефон должны быть в одной локальной сети. Соединение защищено привязкой сертификата.</p>
      {error ? (
        <p className="form-error" role="alert" data-testid="pair-error">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <button type="button" data-testid="pair-show-qr" onClick={() => void startPairing()} disabled={busy}>
          {view ? 'Новый QR' : 'Показать QR для iPhone'}
        </button>
        {view ? (
          <button type="button" data-testid="pair-hide" onClick={hideQr}>
            Скрыть
          </button>
        ) : null}
      </div>
      {!view ? (
        <p data-testid="pair-idle" className="muted">
          QR-код не создан. Показывайте его только по запросу.
        </p>
      ) : remaining > 0 ? (
        <div className="pair-qr-block">
          <p data-testid="pair-countdown">Код действует ещё {remaining} с</p>
          <pre data-testid="pair-qr" className="pair-qr">
            {view.qr}
          </pre>
          <p className="muted" data-testid="pair-meta">
            Сервер {view.serverId}, адрес {view.host}:{view.port}
          </p>
        </div>
      ) : (
        <p data-testid="pair-expired" className="form-error">
          Срок действия кода истёк. Создайте новый QR.
        </p>
      )}

      <h3>Сопряжённые устройства</h3>
      {devices.length === 0 ? (
        <p data-testid="pair-devices-empty" className="muted">
          Нет сопряжённых устройств.
        </p>
      ) : (
        <ul data-testid="pair-devices">
          {devices.map((d) => (
            <li key={d.deviceId} data-testid={`pair-device-${d.deviceId}`}>
              <span>{d.deviceId}</span> <span className="muted">{d.pairedAt}</span>{' '}
              <button type="button" data-testid={`pair-revoke-${d.deviceId}`} onClick={() => void revoke(d.deviceId)}>
                Отозвать
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
