/** Built-in local extension points (C4, T12). Future providers are not registered yet. */
export type ExtensionKind = 'calendar' | 'absence' | 'issueLink' | 'progressPolicy' | 'issueProvider';

export interface ExtensionDescriptor {
  id: string;
  name: string;
  kind: ExtensionKind;
  builtIn: boolean;
  available: boolean;
  description: string;
}

/** Registered local integrations. Only built-in adapters are present in this version. */
export const BUILT_IN_EXTENSIONS: ExtensionDescriptor[] = [
  {
    id: 'jira-link',
    name: 'Ссылки Jira',
    kind: 'issueLink',
    builtIn: true,
    available: true,
    description: 'Проверка ключей и открытие ссылок без API-запросов к Jira',
  },
  {
    id: 'rf-calendar',
    name: 'Производственный календарь РФ',
    kind: 'calendar',
    builtIn: true,
    available: true,
    description: 'Импорт годового календаря из утверждённого источника или локального файла',
  },
  {
    id: 'vacation-csv',
    name: 'CSV отпусков',
    kind: 'absence',
    builtIn: true,
    available: true,
    description: 'Импорт отсутствий из CSV с проверкой строк и конфликтов',
  },
  {
    id: 'default-progress',
    name: 'Прогресс по статусам',
    kind: 'progressPolicy',
    builtIn: true,
    available: true,
    description: '100% только для закрытых работ, остальное — по правилам статусов',
  },
];

/** Deferred integrations shown for transparency only; not registered as working providers. */
export const DEFERRED_EXTENSIONS: ExtensionDescriptor[] = [
  {
    id: 'jira-sync',
    name: 'Синхронизация Jira',
    kind: 'issueProvider',
    builtIn: false,
    available: false,
    description: 'Не подключена в этой версии: API-запросы не выполняются',
  },
  {
    id: 'tempo-sync',
    name: 'Синхронизация Tempo',
    kind: 'issueProvider',
    builtIn: false,
    available: false,
    description: 'Отложена: коннектор Tempo не зарегистрирован',
  },
];

export function listExtensions(): ExtensionDescriptor[] {
  return BUILT_IN_EXTENSIONS.map((e) => ({ ...e }));
}

export function availableExtensions(): ExtensionDescriptor[] {
  return BUILT_IN_EXTENSIONS.filter((e) => e.available).map((e) => ({ ...e }));
}

export function getExtension(id: string): ExtensionDescriptor | undefined {
  const found = BUILT_IN_EXTENSIONS.find((e) => e.id === id);
  return found ? { ...found } : undefined;
}

export function isExtensionAvailable(id: string): boolean {
  return Boolean(BUILT_IN_EXTENSIONS.find((e) => e.id === id && e.available));
}

export function deferredExtensions(): ExtensionDescriptor[] {
  return DEFERRED_EXTENSIONS.map((e) => ({ ...e }));
}
