# TraceTeam — журнал реализации

План и макеты готовы. Реализация начата 22–23.12.2026 на ветке `feature/traceteam-mvp` (исходный commit `5b886de`, локальные изменения не закоммичены). В журнале зафиксированы только фактические результаты запусков; подробности — в `evidence/Tnn.md`.

Статусы — TODO, ACTIVE, BLOCKED, PASS. Зависимости задают требуемые результаты. При недоступности конкретной ОС документировать непроверенную часть отдельно. PASS требует всех предусмотренных проверок, включая нативные. В последнем столбце давать путь к записи в папке evidence рядом с журналом.

| ID | Задача | Зависит от | Статус | Свидетельство |
|---|---|---|---|---|
| T01 | Оболочка в существующем репозитории | — | ACTIVE | [evidence/T01.md](evidence/T01.md) |
| T02 | Набор тестовых данных и проверяемые контракты | T01 | PASS | [evidence/T02.md](evidence/T02.md) |
| T03 | Оболочка и темы | T02 | PASS | [evidence/T03.md](evidence/T03.md) |
| T04 | Два месяца и закреплённые области | T03 | BLOCKED | [evidence/T04.md](evidence/T04.md) |
| T05 | Прототип перемещения внутри Tauri | T04 | BLOCKED | [evidence/T05.md](evidence/T05.md) |
| T06 | Ранний тест защищённой доставки | T01, T02 | BLOCKED | [evidence/T06.md](evidence/T06.md) |
| T07 | SQLite, миграции и атомарные операции | T02 | PASS | [evidence/T07.md](evidence/T07.md) |
| T08 | Сохранение формы и восстановление после ошибки | T07 | PASS | [evidence/T08.md](evidence/T08.md) |
| T09 | Справочники и сотрудники | T08 | BLOCKED | [evidence/T09.md](evidence/T09.md) |
| T10 | Рабочие даты и исключения | T02 | PASS | [evidence/T10.md](evidence/T10.md) |
| T11 | Иерархия задач и шаблоны | T09, T10 | PASS | [evidence/T11.md](evidence/T11.md) |
| T12 | Jira и точки расширения | T11 | BLOCKED | [evidence/T12.md](evidence/T12.md) |
| T13 | Статусы, прогресс и повторное открытие | T11 | PASS | [evidence/T13.md](evidence/T13.md) |
| T14 | Agreed deadline и дата закрытия | T13 | PASS | [evidence/T14.md](evidence/T14.md) |
| T15 | Первое назначение и периоды | T11 | PASS | [evidence/T15.md](evidence/T15.md) |
| T16 | Перенос всей работы и снятие с календаря | T15 | PASS | [evidence/T16.md](evidence/T16.md) |
| T17 | Плановые часы и перегрузка | T13, T16 | PASS | [evidence/T17.md](evidence/T17.md) |
| T18 | Связи FS и риск срыва | T15 | PASS | [evidence/T18.md](evidence/T18.md) |
| T19 | Рабочий планировщик вместо стенда | T05, T16, T17, T18 | BLOCKED | [evidence/T19.md](evidence/T19.md) |
| T20 | Три точки создания | T19, T12, T14 | PASS | [evidence/T20.md](evidence/T20.md) |
| T21 | Модальная карточка и личная история задачи | T20 | PASS | [evidence/T21.md](evidence/T21.md) |
| T22 | Реестр «Все задачи» | T21 | PASS | [evidence/T22.md](evidence/T22.md) |
| T23 | Корзина | T22 | PASS | [evidence/T23.md](evidence/T23.md) |
| T24 | Календарь РФ | T10, T11 | PASS | [evidence/T24.md](evidence/T24.md) |
| T25 | CSV отпусков и конфликты | T24, T16, T17, T19 | PASS | [evidence/T25.md](evidence/T25.md) |
| T26 | Команда и личные заметки | T25, T21 | PASS | [evidence/T26.md](evidence/T26.md) |
| T27 | Повестка и два этапа дейли | T26 | PASS | [evidence/T27.md](evidence/T27.md) |
| T28 | Снимок встречи и Markdown | T27 | PASS | [evidence/T28.md](evidence/T28.md) |
| T29 | Выборки и расчёты аналитики | T17, T23, T25 | PASS | [evidence/T29.md](evidence/T29.md) |
| T30 | Обязательства перед заказчиком | T29, T14 | PASS | [evidence/T30.md](evidence/T30.md) |
| T31 | Единый дашборд | T30, T26 | PASS | [evidence/T31.md](evidence/T31.md) |
| T32 | CSV и Excel | T31, T28 | PASS | [evidence/T32.md](evidence/T32.md) |
| T33 | Настройки и расширения | T22, T23, T24, T26 | PASS | [evidence/T33.md](evidence/T33.md) |
| T34 | Резервирование, обновление и восстановление | T07, T33 | PASS | [evidence/T34.md](evidence/T34.md) |
| T35 | Снимок для чтения и версия протокола | T28, T30, T34 | PASS | [evidence/T35.md](evidence/T35.md) |
| T36 | Сопряжение и жизненный цикл соединения | T06, T35 | PASS | [evidence/T36.md](evidence/T36.md) |
| T37 | iPhone для автономного просмотра | T03, T31, T36 | PASS | [evidence/T37.md](evidence/T37.md) |
| T38 | Сквозные сценарии и визуальная проверка | T01–T37 | PASS (N — BLOCKED) | [evidence/T38.md](evidence/T38.md) |
| T39 | Чистая сборка и отчёт передачи | T38 | PASS (N — BLOCKED) | [evidence/T39.md](evidence/T39.md) |

## Дополнительная проверка Windows CI — 23.12.2026

- Запуск GitHub Actions `51292309199` на commit `b9612de`: Windows-сборка Tauri, Rust-тесты, Vitest, Playwright и проверка типов/линтера прошли. Весь workflow завершился ошибкой: Clippy не установлен для зафиксированного toolchain 1.98.0. Сборка и браузерные тесты не подтверждают ручные сценарии в нативном окне Windows.
- Локально исправлены выбор toolchain и установка Clippy в workflow. До исправления строгий Clippy на macOS обнаруживал семь ошибок; после исправления `cargo clippy --locked --manifest-path src-tauri/Cargo.toml -- -D warnings` проходит. Для существующего TLS-провайдера оставлено локальное подавление предупреждения deprecated; миграция провайдера не проводилась.
- После исправлений на macOS `cargo test --locked --manifest-path src-tauri/Cargo.toml` — 86 тестов прошли (22 набора). Windows CI `51302573237` на commit `5dad9ab`: все пять заданий прошли, включая cargo test, Clippy, сборку Tauri и Playwright. Ручные сценарии в нативном окне Windows этим не подтверждены. Диагностическое незакоммиченное изменение открытия Jira из предыдущей сессии сохранено; нативная проверка Jira и оставшиеся сценарии macOS/iPhone требуют продолжения.

## Установка на iPhone — 23.12.2026

- Добавлена мобильная точка входа Tauri: без неё сборка iOS завершалась ошибкой отсутствующих runtime symbols. С `rustup` toolchain 1.98.0 собран и подписан debug-архив для физического устройства с локальным bundle ID `com.dapmoed.traceteam`.
- Приложение установлено на iPhone 16 Pro под iOS 27.2.1, команда запуска успешна, процесс обнаружен на устройстве. Отображение экранов, автономный просмотр и сопряжение по локальной сети этим не проверены. Условия подписания и ограничения регистрации команд iOS требуют отдельной проверки перед полноценной эксплуатацией.

## Шаблон записи evidence/Tnn.md

- Дата, исполнитель, ветка, исходный commit, ОС и версии инструментов.
- Проверяемое требование и файлы задачи.
- До изменения — команда, ожидаемая причина падения и фактический результат.
- После изменения — те же команды, число пройденных проверок, пути к снимкам.
- macOS / Windows / iOS — результат или причина отсутствия проверки.
- Регрессии, ограничения, что требуется для снятия блокировки.
- Следующая задача и сохранённые локальные изменения. Не включать токены, QR и личные данные.
