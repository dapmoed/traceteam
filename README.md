# TraceTeam

Персональный планировщик тимлида для macOS и Windows с просмотром на iPhone.

## Состояние

Реализация плана T01–T39: 44 файла юнит-тестов (358 тестов), 192 прогона Playwright
(Chromium и WebKit), наборы тестов Rust. Отчёт приёмки — [docs/acceptance.md](docs/acceptance.md),
журнал выполнения — [docs/superpowers/plans/progress.md](docs/superpowers/plans/progress.md).

Нативные проверки (macOS/Windows/iPhone) не выполнены: в среде нет Windows Build Tools,
физического iPhone и подписи. Причины и снятие блокировок — в
[docs/superpowers/plans/evidence](docs/superpowers/plans/evidence).

## Сборка и запуск

```sh
env -u npm_config_allow_scripts npm ci
npm run check                 # типы и линтер
npm run test:unit             # 358 тестов
npm run test:e2e              # 192 прогона (Chromium и WebKit)
npm run build                 # сборка интерфейса (нужна до cargo test)
cargo test --locked --manifest-path src-tauri/Cargo.toml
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
