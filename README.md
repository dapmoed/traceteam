# TraceTeam

Персональный планировщик тимлида для macOS и Windows с просмотром на iPhone.

## Состояние

Реализация плана T01–T39 и устранение 55 замечаний ревью от 24.12.2026 (завершено 25.12.2026):
52 файла юнит-тестов (449 тестов), 272 прогона Playwright (Chromium и WebKit), 124 теста
Rust (22 набора). Отчёт приёмки — [docs/acceptance.md](docs/acceptance.md), план устранения
замечаний — [docs/superpowers/plans/2026-12-24-remediation.md](docs/superpowers/plans/2026-12-24-remediation.md),
журнал выполнения — [docs/superpowers/plans/progress.md](docs/superpowers/plans/progress.md).

Нативные проверки 25.12.2026: macOS проверен в изолированном профиле; физический iPhone 16 Pro
(iOS 27.2.1) проверен с debug-сборкой — нативный QR-сканер, сопряжение по локальной сети с
изолированным macOS-приложением, Keychain-сессия, копии ревизий 1→2, смена поколения с
подтверждением, восстановление сопряжения по новому QR. Не проверялись наведение камеры на
реальный QR (payload вводился вручную), release-подпись и причина потери Keychain-сессии при
установке через `devicectl` поверх приложения; после перезапуска сервиса на компьютере порт
меняется и телефону нужен новый QR. Windows остаётся BLOCKED (нет Windows Build Tools).
Подробности — [docs/acceptance.md](docs/acceptance.md), [docs/run.md](docs/run.md) и
[docs/superpowers/plans/evidence](docs/superpowers/plans/evidence).

## Сборка и запуск

```sh
env -u npm_config_allow_scripts npm ci
npm run check                 # типы и линтер
npm run test:unit             # 449 тестов (52 файла)
npm run test:e2e              # 272 прогона (Chromium и WebKit)
npm run build                 # сборка интерфейса (нужна до cargo test)
cargo test --locked --manifest-path src-tauri/Cargo.toml  # 124 теста
cargo clippy --locked --manifest-path src-tauri/Cargo.toml -- -D warnings
npm run tauri -- build        # нативный пакет текущей ОС
```

Подробности, расположение данных, форматы импорта и известные ограничения —
[docs/run.md](docs/run.md).

## Материалы проекта

- [Стартовый промпт для модели](docs/superpowers/plans/handoff.md)
- [План реализации T01–T39](docs/superpowers/plans/2026-12-22-traceteam.md)
- [Спецификация и макеты](docs/README.md)
- [Журнал выполнения](docs/superpowers/plans/progress.md)
- [Приёмка T38](docs/acceptance.md)

Ветка разработки — `feature/traceteam-mvp`. Для продолжения работы используйте файлы из
`docs`. [ZIP-архив](TraceTeam-MVP-handoff.zip) хранит исходный комплект на момент передачи.
