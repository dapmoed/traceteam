/** About the application: the version and the order of the updates (T33). */
export const APP_VERSION = '0.1.0';

export interface AboutProps {
  version?: string;
}

export function About({ version = APP_VERSION }: AboutProps) {
  return (
    <section className="settings-panel" data-testid="settings-about">
      <h3>О приложении</h3>
      <div className="settings-card"><h4>TraceTeam</h4>
      <p>
        TraceTeam <span data-testid="settings-version">{version}</span> — персональный планировщик тимлида.
      </p>
      </div>
      <div className="settings-card">
      <h4>Порядок обновления</h4>
      <ol className="settings-update-order" data-testid="settings-update-order">
        <li>Резервная копия базы данных перед изменением схемы.</li>
        <li>Проверка копии и версии базы.</li>
        <li>Миграция схемы и перезапуск приложения.</li>
      </ol>
      <p className="muted">
        Обновление не запускается без успешной резервной копии. Незавершённая миграция оставляет прежнюю базу.
      </p>
      </div>
    </section>
  );
}
