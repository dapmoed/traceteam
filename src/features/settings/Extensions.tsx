/** Extensions: only the built-in adapters are listed (T33, C4). */
import { BUILT_IN_EXTENSIONS, DEFERRED_EXTENSIONS } from '../../integrations/registry';

export interface ExtensionsProps {
  /** Deferred integrations are shown for transparency, never as working ones. */
  showDeferred?: boolean;
}

export function Extensions({ showDeferred = true }: ExtensionsProps) {
  return (
    <section className="settings-panel" data-testid="settings-extensions">
      <h3>Расширения</h3>
      <p className="muted">
        В этой версии доступны только встроенные адаптеры. Управление будущими интеграциями отложено.
      </p>
      <ul className="settings-extensions" data-testid="settings-extensions-list">
        {BUILT_IN_EXTENSIONS.map((extension) => (
          <li key={extension.id} data-testid={`extension-${extension.id}`}>
            <span className="settings-extension-name">{extension.name}</span>
            <span className="muted">{extension.description}</span>
            <span className="settings-extension-state" data-testid={`extension-state-${extension.id}`}>
              Встроенный
            </span>
          </li>
        ))}
        {showDeferred
          ? DEFERRED_EXTENSIONS.map((extension) => (
              <li key={extension.id} className="is-deferred" data-testid={`extension-${extension.id}`}>
                <span className="settings-extension-name">{extension.name}</span>
                <span className="muted">{extension.description}</span>
                <span className="settings-extension-state" data-testid={`extension-state-${extension.id}`}>
                  Отложено
                </span>
              </li>
            ))
          : null}
      </ul>
    </section>
  );
}
