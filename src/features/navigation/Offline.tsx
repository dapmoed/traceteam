import type { ShellContentProps } from './Shell';

const TITLES: Record<string, string> = {
  planner: 'Планировщик',
  register: 'Все задачи',
  daily: 'Дейли',
  team: 'Команда',
  analytics: 'Аналитика',
  settings: 'Настройки',
};

/** Fallback content used until feature screens are connected. */
export function Offline({ section }: ShellContentProps) {
  return (
    <section className="placeholder-screen" data-testid={`section-${section}`}>
      <h2>{TITLES[section]}</h2>
    </section>
  );
}
