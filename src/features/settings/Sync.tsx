/**
 * Sync screen: the service in the local network, the pairing and the devices
 * (C6, T36).
 *
 * The QR code is shown only on request and lives for 120 seconds. React never
 * receives the keys of the devices: the native layer does the pairing.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatLocalDate } from '../../platform/displayDate';
import type {
  DeviceSummary,
  DiscoveredService,
  PairingView,
  SyncBridge,
  SyncStatus,
} from '../../platform/iosSync';
import { currentSync } from '../../platform/iosSync';
import { qrDataUrl } from '../../platform/qr';
import { isTauriRuntime } from '../../platform/runtime';
import './settings.css';

export interface SyncProps {
  /** The bridge is injected by the tests; the screen uses the native one. */
  bridge?: SyncBridge;
}

/** The moment of the last successful exchange for the screen. */
export function formatLastSuccess(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value <= 0) return 'обмена ещё не было';
  const date = new Date(value * 1000);
  if (Number.isNaN(date.getTime())) return 'дата неизвестна';
  return `${formatLocalDate(date)}, ${date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
}

/** The moment of the last authenticated request for the data (R14). */
export function formatLastRequest(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) {
    return 'запросов ещё не было';
  }
  const date = new Date(value * 1000);
  if (Number.isNaN(date.getTime())) return 'дата неизвестна';
  return `${formatLocalDate(date)}, ${date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
}

/** The revision that the phone confirmed after saving the copy (R14). */
export function formatConfirmedRev(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) {
    return 'доставка ещё не подтверждена';
  }
  return `ревизия ${value}`;
}

/** The moment of the last publication of the snapshot (review #44). */
export function formatSnapshotTime(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) {
    return 'снимок ещё не собран';
  }
  const date = new Date(value * 1000);
  if (Number.isNaN(date.getTime())) return 'дата неизвестна';
  return `${formatLocalDate(date)}, ${date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
}

/** The remaining life of the QR code for the screen. The expiry is in seconds. */
export function formatRemaining(expiresAt: number, now: number): string {
  const left = Math.max(0, Math.floor(expiresAt - now / 1000));
  return `${left} с`;
}

export function Sync({ bridge }: SyncProps) {
  const sync = useMemo(() => bridge ?? currentSync(), [bridge]);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [pairing, setPairing] = useState<PairingView | null>(null);
  const [found, setFound] = useState<DiscoveredService[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const state = sync.status ? await sync.status() : null;
    if (state) {
      if (state.ok) setStatus(state.value);
      else setError(state.error.message);
    }
    const list = await sync.listDevices();
    if (list.ok) setDevices(list.value);
    else setError(list.error.message);
  }, [sync]);

  useEffect(() => {
    let alive = true;
    if (sync.status) {
      void sync.status().then((result) => {
        if (!alive) return;
        if (result.ok) setStatus(result.value);
        else setError(result.error.message);
      });
    }
    void sync.listDevices().then((result) => {
      if (!alive) return;
      if (result.ok) setDevices(result.value);
    });
    return () => {
      alive = false;
    };
  }, [sync]);

  // The clock of the QR code: the code lives for 120 seconds.
  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pairing]);

  const handleStartPairing = useCallback(async () => {
    setBusy(true);
    const result = await sync.startPairing();
    setBusy(false);
    if (result.ok) {
      setPairing(result.value);
      setNow(Date.now());
      setNotice('QR-код создан, он действует 120 секунд');
      setError(null);
      // Starting the pairing starts the service: the state of the service
      // is refreshed so the screen does not show it as stopped.
      await reload();
    } else {
      setError(result.error.message);
    }
  }, [reload, sync]);

  const handleStop = useCallback(async () => {
    setBusy(true);
    const result = await sync.stop();
    setBusy(false);
    if (result.ok) {
      setPairing(null);
      setStatus(null);
      setNotice('Сервис остановлен');
      setError(null);
    } else {
      setError(result.error.message);
    }
  }, [sync]);

  const handleRefresh = useCallback(async () => {
    if (!sync.refresh) {
      setError('Обновление доступно только в настольном приложении');
      return;
    }
    setBusy(true);
    const result = await sync.refresh();
    setBusy(false);
    if (result.ok) {
      setNotice(`Снимок пересобран, ревизия ${result.value}`);
      setError(null);
      await reload();
    } else {
      setNotice(null);
      setError(result.error.message);
    }
  }, [reload, sync]);

  const handleRevoke = useCallback(
    async (deviceId: string) => {
      const result = await sync.revokeDevice(deviceId);
      if (result.ok) {
        setNotice('Сопряжение отозвано, устройство больше не получает данные');
        setError(null);
        await reload();
      } else {
        setError(result.error.message);
      }
    },
    [reload, sync],
  );

  const handleDiscover = useCallback(async () => {
    if (!sync.discover) {
      setError('Поиск компьютеров доступен только в настольном приложении');
      return;
    }
    setBusy(true);
    const result = await sync.discover();
    setBusy(false);
    if (result.ok) {
      setFound(result.value);
      setError(null);
      setNotice(
        result.value.length === 0
          ? 'Компьютеры не найдены: повторите поиск или сопряжите телефон по QR-коду'
          : `Найдено компьютеров: ${result.value.length}`,
      );
    } else {
      setError(result.error.message);
    }
  }, [sync]);

  const expired = pairing ? now >= pairing.expiresAt * 1000 : false;

  return (
    <section className="settings-panel sync-screen" data-testid="sync-screen">
      <h3>Синхронизация</h3>
      <p className="muted">
        Телефон получает копию данных по локальной сети. Соединение защищено сертификатом
        компьютера: адрес может измениться, доверие остаётся прежним.
      </p>
      {!isTauriRuntime() ? (
        <p className="muted" data-testid="sync-demo-note">
          Браузерный стенд показывает состояние сервиса в демонстрационном режиме: порт не
          открывается и телефон не сопрягается.
        </p>
      ) : null}

      <div className="sync-block">
        <h4>Состояние сервиса</h4>
        <p data-testid="sync-running">
          {status?.running ? 'Сервис работает' : 'Сервис остановлен'}
        </p>
        {status?.running ? (
          <p className="muted" data-testid="sync-endpoint">
            {status.host}:{status.port} · ревизия {status.rev}
          </p>
        ) : null}
        <p className="muted" data-testid="sync-last-success">
          Последний успешный обмен: {formatLastSuccess(status?.lastSuccessAt ?? null)}
        </p>
        <p className="muted" data-testid="sync-last-request">
          Последний запрос данных: {formatLastRequest(status?.lastRequestAt)}
        </p>
        <p className="muted" data-testid="sync-confirmed-rev">
          Подтверждённая ревизия: {formatConfirmedRev(status?.confirmedRev)}
        </p>
        <p className="muted" data-testid="sync-snapshot-at">
          Снимок собран: {formatSnapshotTime(status?.snapshotAt)}
        </p>
        <div className="sync-actions">
          <button
            type="button"
            className="btn"
            data-testid="sync-refresh"
            disabled={busy}
            onClick={() => void handleRefresh()}
          >
            Обновить сейчас
          </button>
          <button
            type="button"
            className="btn"
            data-testid="sync-stop"
            disabled={busy}
            onClick={() => void handleStop()}
          >
            Остановить сервис
          </button>
          <button
            type="button"
            className="btn"
            data-testid="sync-discover"
            disabled={busy}
            onClick={() => void handleDiscover()}
          >
            Найти компьютеры в сети
          </button>
        </div>
      </div>

      <div className="sync-block">
        <h4>Сопряжение телефона</h4>
        <p className="muted">
          QR-код показывается только по запросу и действует 120 секунд. Ключи устройств
          остаются на телефоне.
        </p>
        <button
          type="button"
          className="btn"
          data-testid="sync-start-pairing"
          disabled={busy}
          onClick={() => void handleStartPairing()}
        >
          Показать QR-код
        </button>
        {pairing ? (
          <div className="sync-pairing" data-testid="sync-pairing">
            {!expired ? (
              <img
                className="sync-qr-image"
                data-testid="sync-qr-image"
                src={qrDataUrl(pairing.qr)}
                alt="QR-код для сопряжения телефона"
              />
            ) : null}
            <code data-testid="sync-qr" hidden={expired}>
              {pairing.qr}
            </code>
            <p className="muted" data-testid="sync-qr-remaining">
              {expired ? 'Код истёк, запросите новый' : `Осталось: ${formatRemaining(pairing.expiresAt, now)}`}
            </p>
            <button
              type="button"
              className="btn"
              data-testid="sync-hide-pairing"
              onClick={() => setPairing(null)}
            >
              Скрыть QR
            </button>
          </div>
        ) : null}
      </div>

      <div className="sync-block">
        <h4>Устройства ({devices.length})</h4>
        {devices.length === 0 ? (
          <p className="muted" data-testid="sync-devices-empty">
            Сопряжённых устройств нет
          </p>
        ) : (
          <ul className="sync-devices" data-testid="sync-devices">
            {devices.map((device) => (
              <li key={device.deviceId} className="sync-device" data-testid={`sync-device-${device.deviceId}`}>
                <span className="sync-device-name">{device.deviceId}</span>
                <span className="muted">сопряжено {device.pairedAt}</span>
                <button
                  type="button"
                  className="btn"
                  data-testid={`sync-revoke-${device.deviceId}`}
                  onClick={() => void handleRevoke(device.deviceId)}
                >
                  Отозвать
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {found.length > 0 ? (
        <div className="sync-block">
          <h4>Компьютеры в сети</h4>
          <ul className="sync-devices" data-testid="sync-found">
            {found.map((service) => (
              <li key={service.instance} className="sync-device">
                <span className="sync-device-name">{service.instance}</span>
                <span className="muted">
                  {service.host}:{service.port}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {notice ? (
        <div className="register-notice" role="status" data-testid="sync-notice">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="trash-error" role="alert" data-testid="sync-error">
          {error}
        </div>
      ) : null}
    </section>
  );
}
