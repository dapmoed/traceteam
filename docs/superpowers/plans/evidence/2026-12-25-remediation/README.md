# Доказательства устранения R01–R29 (25.12.2026)

## Стартовая запись

- Дата: 2026-12-25. HEAD `ee01dd0`, ветка `feature/traceteam-mvp`, рабочее дерево содержало только неотслеживаемые материалы ревью и плана.
- ОС: macOS 27.2.1 darwin 27.2.0 arm64; Node v26.10.0; rustc 1.98.0; cargo 1.98.0.
- `AGENTS.md` в репозитории не найден; использованы план, контракты, спецификация, README и решения MVP.
- Архив `TraceTeam-review-2026-12-25.zip` сверен побайтно со всеми 13 файлами рабочей папки: все совпали (SAME), копирование не потребовалось.
- `npm run build` перед Rust: успешно.
- Исходные пробы ревью (`backup.rs.txt` как временный `src-tauri/tests/review_dec25.rs`, `store.ts.txt` через esbuild+node):
  - R01: `daily size 0 exists false personal exists false`, `run_daily_backup` вернул Ok.
  - R02: `verify Ok(())`, `restore Ok(...)`, `read Some(READ_FAILED: Query returned no rows)`.
  - R03: `same true employee XYZ`.
  - R04: `nextScheduledBackup([], '2026-12-25', {lastRunDay:'2026-12-25'})` → `null`.
  - R07: два вызова после failRead создали 2 сотрудников.
  - R26: JSON Workspace 172386 / 1552807 кодовых единиц для 113/413 задач.

## Этап A · сохранность файлов

### R01 · PASS

- **До**: проба удалила `traceteam-000-personal.db` и `traceteam-archive.db`, вернула успех с `size 0` и отсутствующим файлом; `classify` считал дневной почти любой `traceteam-*.db`.
- **Изменение**: `classify` принимает дневную копию только с точной валидной датой; `list_backups_for_dataset` отдаёт `owned`; `run_daily_backup` требует обычный файл, валидную дату и принадлежность набору (integrity + FK + `dataset_id`), при занятом чужом имени возвращает конфликт; публикация проверяет читаемый файл ненулевого размера; ротация удаляет только подтверждённые дневные копии своего набора, не защищая новую копию от удаления и сохраняя чужие/битые/симлинки; `rotationPlan`/`rotationCount`/`dailyCopyOf` в TS учитывают `owned` и ненулевой размер.
- **После**: `r01_rotation_keeps_foreign_files_and_reports_only_real_copies` и `r01_write_failure_keeps_old_copies_and_does_not_report_success` проходят; байты посторонних файлов, foreign SQLite и цели симлинка сверены; `run_daily_backup` с `keep=1` и `keep=30` оставляет маркеры и отказывает на занятом имени; `cargo test --test backup` — 32 passed; `tests/application/T34.test.ts`, `tests/components/T34.test.tsx` — 28 passed; `e2e/T34.spec.ts` — 18 passed (Chromium+WebKit).
- **Ограничения**: сетевой диск SMB и Windows не запускались; симлинк-проверка выполнена на macOS (Unix).

### R02 · PASS

- **До**: `verify_restore_source` и `restore_with_connection_at_day` возвращали Ok на копии без `workspace_settings`, первое чтение — `READ_FAILED / Query returned no rows`; удаление обязательной таблицы также не ловилось проверкой версии.
- **Изменение**: общий путь `prepare_database_file` для проверки и замены: целостность, миграция временной копии, проверка обязательных строк (`meta`=1, `workspace_settings`=1, значения), полное чтение `WorkspaceDto`; `write_identity` проверяет `rows_affected == 1` для meta/settings; запись идентичности и повторное чтение на подготовленной копии до подмены; после открытия восстановленной базы читается полный Workspace и сверяется новое поколение; при отказе исходный файл копии и рабочая база с поколением и возможностью записи сохраняются; откат при сбое сообщает о незавершённости.
- **После**: `r02_copy_without_workspace_settings_is_refused_and_live_stays`, `r02_copy_without_mandatory_table_is_refused_before_replacement`, `r02_valid_old_schema_and_safety_copy_roundtrip` проходят; 4 → 0 → 4 через пустую и страховочную копию; `cargo test --test backup` — 32 passed.
- **Ограничения**: проверены синтетические копии; реальные старые пользовательские БД не открывались.

### R05 · PASS (локальные тесты), нативная Windows — BLOCKED

- **До**: код заменял БД через `.old` → `.restore` без журнала; аварийное завершение оставляло пустой рабочий путь и следующую пустую БД/WAL.
- **Изменение**: устойчивый журнал фаз `.traceteam.restore-state.json` (fsync + rename) до касания рабочей БД; `recover_interrupted_restore` вызывается в `lib.rs` до `open_connection`, проверяет кандидатов через R02-подготовку, различает старое/новое поколение, завершает подтверждённую замену или возвращает прежнюю БД, сохраняет неоднозначные файлы и возвращает ошибку; страховочная копия — последний кандидат; сбой отката возвращается с текстом «Откат восстановления не завершён».
- **После**: дочерний тестовый процесс принудительно завершается (`exit 77`) на фазах `prepared`, `after_rename_old`, `moved_old`, `published`, `before_cleanup`; два последовательных старта дают один целый набор и согласованное поколение; подброшенные `-wal/-shm` не смешиваются; неоднозначность сохраняет байты и журнал и сообщает ошибку; страховочная копия восстанавливает базу с сохранением битых кандидатов. Команда: `cargo test --locked --manifest-path src-tauri/Cargo.toml --test backup r05`.
- **Ограничения**: реальное аварийное завершение нативного окна macOS/Windows не выполнялось; тест эмулирует падение дочернего процесса; Windows недоступен.

### R03 · PASS (Rust/TS), нативная проверка Windows — BLOCKED

- **До**: проба `same true employee XYZ` — вторая ручная копия с тем же штампом перезаписала первую.
- **Изменение**: `run_manual_backup` выделяет уникальный путь на нативной стороне без замены занятого файла (`base.db`, `-2`, `-3`, …; hard_link/create_new с проверкой читаемости); классификация `traceteam-manual-*` сохраняется; `copyDate` читает дату старых и новых имён, включая `pre-update` и суффиксы; демо-порт стенда также выдаёт уникальные имена.
- **После**: `r03_repeated_manual_and_pre_update_copies_get_unique_paths` — 4 разных пути, каждый читает своё состояние, все выживают ротацию; TS-тест `R03 readable dates...`; e2e T34 (18 passed).
- **Ограничения**: гонка одновременных вызовов из разных процессов проверена логикой `create_new`/hard_link, но нагрузочно не воспроизводилась.

### R04 · PASS (прикладной и браузерный стенд), нативная папка — PARTIAL

- **До**: проба `nextScheduledBackup([], '2026-12-25', {lastRunDay:'2026-12-25'})` → `null`: после смены папки/удаления файла копия пропускалась.
- **Изменение**: состояние планировщика связано с `datasetId`, разрешённой папкой, фактическим именем и днём созданной копии (включая дату догоняющей); проверяется, что нативный результат содержит читаемую дневную копию ненулевого размера в этой папке; при несоответствии — ошибка без `lastRunDay`; вызовы сериализованы (single-flight), параллельные focus/таймер не создают дубль; обратная совместимость старого сохранённого состояния без привязки.
- **После**: `tests/application/T34.test.ts` — смена папки A→B в тот же день создаёт копию в B, повторное событие пропускается, удалённая копия восполняется, смена набора запускает копию, неподтверждённый/чужой путь результата не считается успехом, параллельные вызовы дают один `run`; существующие тесты отказа/повтора/следующего дня зелёные; `e2e/T34.spec.ts` — 18 passed.
- **Ограничения**: в браузерном демо-порта выбор папки возвращает `null`, поэтому смена папки проверена на уровне прикладных тестов и Rust-раннера; нативный диалог выбора папки и Windows не проверялись.

### R06 · PASS (Rust/UI), нативная проверка устройства — PARTIAL

- **До**: код сохранял `selected/confirmed/verified` при смене папки; проверка привязана к имени; запоздалый ответ мог отметить файл в другой папке; подтверждение не показывало путь и не сверяло версию содержимого.
- **Изменение**: `verify_backup` возвращает SHA-256 (`file_fingerprint`) и путь, двойной замер на время проверки; `restore_backup` принимает `expectedFingerprint`, `restore_database_checked` сверяет его с подготовленной копией до замены и возвращает `SOURCE_CHANGED`; UI сбрасывает выбор/подтверждение/отметку при смене папки и исчезновении/изменении размера копии, игнорирует запоздалые ответы по эпохе папки и токену, показывает полный путь в подтверждении, при `SOURCE_CHANGED` снимает подтверждение и отметку; после повторной проверки восстанавливает новую версию.
- **После**: `r06_restore_requires_the_checked_version_of_the_copy` (неверный отпечаток отказ до подмены, поколение прежнее, после повторной проверки 3 сотрудника); `tests/components/T34.test.tsx` — 17 passed (смена папки, запоздалый ответ, замена после проверки и повторное согласие, путь); `e2e/T34.spec.ts` — 18 passed; `cargo test --test backup` — 32 passed.
- **Ограничения**: e2e работает на демо-порте, SHA-256 и отказ по отпечатку проверены в Rust; реальный выбор папки/файла на macOS и Windows не проверялся.

## Этап B · запись и дейли

### R07 · PASS (TS, SQLite)

- **До**: новые тесты `tests/components/R07.test.tsx` до исправления дали 10 падений из 12: повтор после `failRead` создавал второго сотрудника/вторую задачу (2 apply), повтор после `loseResponse` уходил с новым `operationId`, QuickCreate/роли/шаблоны дублировались, `updateEmployee` не существовал.
- **Изменение**: в `WorkspaceStore` разделены `changeSets` (неизвестный исход) и `confirmed` (запись подтверждена, не удалось перечитать); повтор подтверждённой операции выполняет только чтение, неизвестный исход повторяет исходный ChangeSet и ID; `operationGenerations` запрещает перенос ID в другое поколение (`GENERATION_MISMATCH`); добавлен `OperationGate` для стабильного ID формы и сброса после `STALE_REVISION`/`VALIDATION_ERROR`/`GENERATION_MISMATCH`; формы EmployeeForm, CreateTask, QuickCreate, RangeCreate, Directories, Templates, TaskModal (ручные действия) и EmployeeNotes передают `operationId`.
- **После**: `R07.test.tsx` 12/12 pass (failRead+повтор — 1 apply и 1 чтение, loseResponse — 2 попытки с тем же ID и одним коммитом, изменённый ввод — новая операция, STALE_REVISION сохраняет черновик и обновляет данные, перенос в новое поколение отклонён); `tests/application/T08.test.ts` (17 pass, ожидание подтверждённой записи обновлено на «только чтение») и `tests/application/A0.test.ts` (3 pass, SQLite: повтор ID после loseResponse и после сбоя чтения даёт 1 сотрудника/1 событие и 1 ревизию); `npm run check` без ошибок; `npm run test:e2e -- e2e/T26.spec.ts --workers=4` (12 passed Chromium+WebKit).
- **Ограничения**: потеря ответа и сбой чтения имитируются обёртками над адаптером (unit и реальный SQLite helper A0), реальный IPC/сетевой сбой не воспроизводился.

### R08 · PASS (TS, SQLite)

- **До**: правка сотрудника отправляла три `setField` (3 ChangeSet и 3 ревизии); отказ на роли оставлял новое имя; `updateEmployee` возвращал «Неизвестная команда».
- **Изменение**: команда `updateEmployee {id, fullName, roleId, color}` валидирует имя, роль и цвет до единственной записи сотрудника в одном ChangeSet; событие истории `employee/updated` содержит before/after всех изменённых полей; форма переведена на одну команду с `OperationGate`; нативная запись employee upsert уже поддерживала все поля (проверено SQLite).
- **После**: компонентный тест — форма отправляет 1 ChangeSet с 1 write `employee`, успех даёт +1 rev и 1 событие со всеми полями; отказ записи оставляет поля, журнал и rev прежними, повтор успешен; `A0.test.ts` — `updateEmployee` в SQLite даёт 1 ревизию и событие всех полей; `cargo test --test directory` — 3 passed, включая `r08_employee_update_is_one_revision_with_history_and_repeat_id` (повтор ID возвращает ту же ревизию без нового события, другой digest — `OPERATION_CONFLICT`); e2e T26 — 12 passed.
- **Ограничения**: журнал проверен по событиям SQLite; отдельного экрана истории сотрудника в приложении нет.

### R09 · PASS (TS, браузерный стенд)

- **До**: после старта встречи создание новой составной задачи добавляло её в открытую повестку; сохранённый пустой состав подменялся свежим; `ensureDraft` не переносил реальный ID созданной встречи в `meeting`/ref. Тесты `R09 a task created during the meeting...` и `R09 a meeting started with an empty agenda...` падали (2 из 2).
- **Изменение**: `ensureDraft` записывает реальный ID и дату созданной/найденной встречи в `meeting` и `meetingIdRef`; `refreshMeetingAgenda` считает повестку закреплённой для любой сохранённой встречи (включая пустой `agenda_items`) и берёт только закреплённый порядок; `refreshAgendaOrder` при пустом порядке возвращает пустую повестку; поля (срок, прогресс, название) обновляются из свежих данных без изменения состава/порядка; `startNextMeeting` строит новую встречу из свежих данных.
- **После**: `tests/components/T27.test.tsx` — 16 passed: новая задача после старта не меняет состав, порядок, счётчик и отметку; новый срок TT-125 виден сразу; после ухода/возврата повестка та же; следующая встреча включает новую работу; при пустом составе новая задача не появляется до конца встречи, а следующая встреча её видит. `e2e/T27.spec.ts` — 16 passed (Chromium+WebKit), включая R09 в браузерном стенде; `cargo test --test meeting` — 7 passed.
- **Ограничения**: изменение срока в браузерном стенде не кликалось (проверено компонентным тестом); SQLite-порядок повестки покрыт Rust-тестами.

### R10 · PASS (TS, SQLite, браузерный стенд)

- **До**: `startMeeting`/`finalizeMeeting`, снимок и история использовали `ctx.today` или UTC-префикс `startedAt.slice(0,10)`; локальный день встречи не хранился. Rust-тесты падали: `the meetings table must keep the local day of the meeting` и `report.to_version >= 5`; unit R10 в T27/T28 падали.
- **Изменение**: у `Meeting` появилось поле `date?: DateOnly | null`; `meetingDateOf` берёт явную дату, иначе локальный день `startedAt`, иначе fallback; `startMeeting`/`finalizeMeeting` принимают и сохраняют дату (`cmd.date ?? ctx.today` для старта, дата сохранённой встречи для финализации); снимок, шапка/этапы Daily, история и телефон используют `meetingDateOf`; добавлена миграция `005_meeting_day.sql` (`ALTER TABLE meetings ADD COLUMN meeting_day TEXT`), версия схемы 5, чтение/запись `meeting_day` ↔ JSON `date` с `COALESCE` при обновлении; ожидания версии схемы в `hierarchy.rs` и `transactions.rs` обновлены; в dev-стенде добавлены `?today=YYYY-MM-DD`, опция `?daySync=1` (имитация нативной синхронизации `asOfDay`/rev на чтении) и жизненный цикл смены дня (focus/visibilitychange/минута), как в Desktop.
- **После**: `tests/components/T27.test.tsx` + `tests/application/T28.test.ts` — 29 passed: встреча через локальную полночь сохраняет день 09.12.2026 в шапке, обоих этапах, просрочке, снимке и истории; следующая встреча получает 10.12.2026 и точное предыдущее завершение; старый черновик без поля читается по локальному дню `startedAt`; `startMeeting`/`finalizeMeeting` хранят локальный день при фактической UTC-метке завершения. `cargo test --test meeting` — 7 passed, включая `r10_meeting_day_is_stored_and_old_rows_stay_readable` и `r10_migration_from_v4_adds_meeting_day_and_keeps_old_rows` (миграция v4→v5, старая строка сохранена с пустым `date`). e2e R10 в T27 — 2 passed (Chromium+WebKit) при `timezoneId: Asia/Yekaterinburg` и `page.clock`: старт 23:59 → `fastForward` через полночь → имитация сна/visibilitychange/focus → `data-day` стал 2026-12-10, встреча держит 09.12.2026, снимок/история без 10.12.2026, следующая встреча 10.12.2026.
- **Ограничения**: реальное засыпание ОС и нативное приложение не проверялись; смена дня в браузерном стенде включается dev-опцией `?daySync=1`; значит, нативный путь `as_of_day` в SQLite проверен только Rust-тестами миграции/чтения/записи.

### R11 · PASS (TS, браузерный стенд)

- **До**: после завершения встречи заметки, смена этапа, отметка обсуждения и создание задачи продолжали отправлять команды со старым `meetingId`; финализация не ждала очередь сохранения заметок; явного старта следующей встречи не было. Четыре теста R11 в T27 падали.
- **Изменение**: в Daily добавлены `track`/`pendingWritesRef`/`waitPending`; `finishMeeting` ждёт все записи, цепочку заметок (`notesChainRef`), сохраняет заметки и ещё раз ждёт очереди перед `finalizeMeeting`; UI-блокировка (`locked = finishing || finished`) для этапов, создания задачи, обсуждения, названий задач, общих заметок, личных заметок, TaskModal; в `decide` общий запрет команд с `meetingId` завершённой встречи (`MEETING_FINALIZED`); при отказе финализации черновик остаётся редактируемым; явная кнопка `daily-start-next` создаёт новую встречу с новым ID, точным `previousEnd` и сбросом состояния.
- **После**: `tests/components/T27.test.tsx` + `tests/application/T28.test.ts` — 29 passed: после успеха все контролы заблокированы, поздних событий/заметок со старым ID нет, отметка сохранена; двойное нажатие и задержка 20 мс дают одну финализацию и сохранённые заметки в снимке; отказ сохраняет черновик и повтор успешен; следующая встреча — новый ID, старый снимок не меняется. e2e T27/T28 — 24 passed (Chromium+WebKit): R11 в T27 проверяет disabled-контролы, DOM-обход disabled (снятие атрибута и input/click), отсутствие новых записей (`data-ops` не изменился), `daily-start-next`, две записи в истории с разными ID, неизменность первого снимка и новые заметки во втором. `cargo test --test meeting` — 7 passed, включая неизменяемость снимка.
- **Ограничения**: гонка проверена задержкой fakeAdapter 20 мс и DOM-обходом disabled; реальный медленный IPC и принудительное завершение во время финализации не воспроизводились.

### R12 · PASS (TS, браузерный стенд)

- **До**: на втором этапе дейли не было ввода личной заметки для выбранного сотрудника; тесты R12 в T27 и T28 падали/отсутствовали.
- **Изменение**: `EmployeeStage` получил кнопку `daily-private-note-${employeeId}` в шапке группы; `Daily` открывает панель `daily-private-notes` с переиспользованным `EmployeeNotes` (`employee_private`, `subjectId` сотрудника, `meetingId: null`, сырой `dispatch` без `meetingId`), хранит выбранного сотрудника и ключ фокуса, возвращает фокус и прокрутку на строку сотрудника при закрытии; `EmployeeNotes` поддерживает `focusKey`/`disabled` и guard'ы, черновик ввода остаётся своим для каждого сотрудника; `saveNote` для `employee_private` всегда без привязки к встрече; снимок и экспорты личные заметки не включают.
- **После**: `tests/components/T27.test.tsx` — 16 passed (личная заметка первому сотруднику, смена адресата не переносит текст, второй сотрудник видит только свою, фокус/прокрутка при открытии и возврат при закрытии, отказ записи сохраняет текст и повтор успешен для того же сотрудника, снимок/Markdown без личного текста); `tests/application/T28.test.ts` — 13 passed (сохранение `employee_private` без `meetingId`, событие без `meetingId`, снимок/Markdown/CSV/XLSX без текста, заметка остаётся у владельца); `tests/components/T37.test.tsx` — владелец на телефоне видит все свои личные заметки, чужие нет; e2e T28 (8 passed Chromium+WebKit) включает R12: два сотрудника, смена адресата, возврат фокуса, профили Team показывают только свою заметку, снимок/история без личного текста.
- **Ограничения**: телефонный стенд использует отдельную синтетическую копию и не связан с браузерным рабочим окном; показ заметки владельцу на iPhone подтверждён компонентным T37, на физическом устройстве R12 не перепроверялся.

### Примечание к этапу A

- `Backup.tsx` приведён к правилам `react-hooks` (состояние выбора/проверки привязано к папке и размеру файла и вычисляется при рендере, а не сбрасывается в эффекте): `npm run check` проходит, `T34.test.tsx` (17) и `T34.test.ts` (14) — 31 passed.


## Этап C · обмен и офлайн-копия

### R13 · PASS (Rust, TS/UI), нативная проверка LAN/iPhone — BLOCKED

- **До**: `r13_phone_finds_the_same_computer_after_restart_on_another_address` (сохранённая сессия, сервис перезапущен на другом порту/IP, ручная подстановка адреса запрещена) падал: `SyncError { code: "NETWORK_ERROR", message: "Сервер недоступен: Operation timed out (os error 60)", retryable: true }`, 76 с из-за отсутствия ограничения времени подключения. Кнопка повторного QR при живой сессии отсутствовала.
- **Изменение**: `discovery::find_service(server_id, timeout_ms)` ищет объявление `_traceteam._tcp` до deadline, не выходя на первом коротком таймауте, и предпочитает IPv4-адрес ответа; модуль `discovery` доступен и на мобильной сборке. При `NETWORK_ERROR` в `refresh_session` ищется сервис с тем же `server_id` (ожидание `DISCOVERY_TIMEOUT_MS = 3_000`), затем `PairedDevice::at_address` подключается по новому адресу с прежними `pin`, `server_name` и токеном; адрес сохраняется в Keychain только после успешного получения манифеста/копии. `http_request` использует `TcpStream::connect_timeout` 2 с. В UI: при `paired` в «Ещё» добавлена кнопка `phone-more-pair-again`, открывающая `Pair` без очистки копии; отмена возвращает к офлайн-копии; после нового сопряжения копия обновляется.
- **После**: 4 теста R13 в `src-tauri/tests/phone.rs` — PASS: тот же ПК найден автоматически без `at_address`, адрес сессии обновлён, доверие сохранено; чужой сервис с другим `server_id` игнорируется, подделка с тем же `server_id` отклоняется `TLS_FAILED` без смены адреса и копии; без объявления — `NETWORK_ERROR`, сессия и офлайн-копия на месте; отозванное устройство получает `DEVICE_REVOKED` и не переподключается на новом порту. T37: «the live session offers the repeated QR and keeps the copy on cancel (R13)» — PASS.
- **Команды**: `cargo test --locked --manifest-path src-tauri/Cargo.toml --test phone` (18 passed, из них 4 по R13); `npm run test:unit -- tests/components/T37.test.tsx` (32 passed); `npm run test:e2e -- e2e/T37.spec.ts --workers=4` (T36+T37 вместе 34 passed Chromium+WebKit).
- **Ограничения**: физический iPhone и реальная смена IP/порта в LAN не проверялись; обнаружение проверено на loopback, где ответчик mDNS подавляет повторный ответ около 1 с (первый ответ наблюдался на 1,09 с, поэтому окно 3 с); отсутствие Bonjour на iPhone не воспроизводилось — путь ручного QR остаётся доступен из «Ещё» и с экрана потери сопряжения.

### R15 · PASS (Rust, TS/браузерное хранилище)

- **До**: временная проба с инъекцией сбоя после записи копии и до метаданных: `error=COPY_FAILED copy_rev=Some(2) meta_rev=Some(1) meta_last=Some(1700000100)` — на диске оставалась несогласованная пара.
- **Изменение**: `publish_snapshot_version` пишет копию и метаданные в `phone-versions/<uuid>.{copy,meta}.json` (temp+fsync+rename), читает их обратно и проверяет размер/SHA-256/rev/поколение/день, затем атомарно переключает указатель `phone-active.json` (temp+fsync+rename + fsync каталога); при сбое на любом шаге новые файлы удаляются, указатель и прежняя пара не меняются, предыдущая версия сохраняется (`prune_versions` оставляет активную и предыдущую). Чтение проверяет SHA-256 обеих частей и согласованность; при отсутствии указателя читается legacy-пара `phone-copy.json`/`phone-sync.json`, которая обновляется до версионной при следующем обновлении; повреждённый файл метаданных не скрывает известные rev/поколение/день из указателя. В TS `phoneStore.ts` публикация идёт через ключи `traceteam.phone.version.<id>.{copy,meta}` с дайджестом, обратной проверкой пары и переключением `traceteam.phone.active`; предыдущая версия остаётся, legacy-ключи читаются при отсутствии указателя, `clearCopy` удаляет указатель, версии и legacy-пару.
- **После**: `r15_interrupted_publication_keeps_the_previous_consistent_pair` (сбои `AfterCopyFile`/`AfterMetaFile`/`BeforePointerRename` и реальный занятый путь временного указателя — прежняя пара читается целиком), `r15_legacy_pair_without_pointer_is_readable_and_upgraded`, `t06_review_b4_generation_change_needs_confirmation_and_old_copy_survives` — PASS. T37: «the previous pair without the pointer is readable and upgraded (R15)», «an interrupted publication keeps the previous consistent pair (R15)» (сбой метаданных и указателя, совпадение поколения/rev/дня/времени/содержимого, предыдущая версия сохранена после успеха), «a damaged active pair is not read as a consistent copy (R15)» — PASS.
- **Команды**: `cargo test --locked --manifest-path src-tauri/Cargo.toml --test phone` (18 passed); `npm run test:unit -- tests/components/T37.test.tsx` (32 passed).
- **Ограничения**: реальное заполнение диска, отказ файловой системы и аварийное завершение процесса не воспроизводились; сбой моделируется точкой инъекции `PublishFault` (thread-local) и занятым путём временного указателя; в браузере — подменой `localStorage.setItem`. Дамп реального iPhone не снимался.

### R25 · PASS (Rust, TS/UI), замер на iPhone — BLOCKED

- **До**: временная проба 100 неизменных опросов после первой загрузки: `PROBE_R25 snapshot_gets=100 snapshot_bytes=25700 meta_last=1700000299 meta_rev=1` — 100 GET тела и 100 перезаписей метаданных.
- **Изменение**: `PhoneRefresh { changed, copy_json: Option<String>, last_success_at, rev, generation_id, as_of_day }`; при совпадении `server_id`/`dataset_id`/поколения/ревизии/SHA-256 и размера манифеста с исправной локальной парой (проверены SHA-256 и согласованность) тело не скачивается, файлы не переписываются, возвращается `changed: false` без `copy_json`. Повреждённая копия или неполная legacy-пара ремонтируются загрузкой; `refresh_lock_for` (мьютекс на каталог) и `PhoneState.refresh_gate` сериализуют перенос, поэтому одновременные опросы скачивают новую ревизию один раз. Команды `phone_read_copy`/`phone_publish_copy`/`phone_clear_copy`/`phone_load_state`/`phone_refresh_copy`/`phone_set_config` стали `async` и выносят сеть и файлы в `spawn_blocking`. В TS `PhoneRefreshResult { changed, copy: SnapshotV1 | null, ... }`; `createNativePhoneBridge` принимает ответ без тела только при `changed: false` (иначе `INVALID_RESPONSE`); `Phone.tsx` при неизменности не трогает показанную копию и пишет «Изменений нет, ревизия N».
- **После**: `r25_hundred_unchanged_polls_do_not_download_or_rewrite_the_copy` — 0 GET тела, 0 перезаписей снимка и метаданных, `last_success_at` не сдвигается; `r25_corrupted_copy_is_repaired_and_new_revision_is_downloaded_once` — повреждение лечится, новая ревизия загружена один раз; `r25_concurrent_polls_download_a_new_revision_once` — два одновременных опроса дают один GET и одну публикацию, оба ответа успешны. T37: «an unchanged version keeps the shown copy and reports no changes (R25)», «the native bridge accepts an unchanged answer without the copy body (R25)» — PASS.
- **Команды**: `cargo test --locked --manifest-path src-tauri/Cargo.toml --test phone` (18 passed, 3 по R25); `npm run test:unit -- tests/components/T37.test.tsx` (32 passed); `npm run test:e2e -- e2e/T36.spec.ts e2e/T37.spec.ts --workers=4` (34 passed).
- **Ограничения**: задержка касаний и отклик UI на физическом iPhone при потере сети не измерялись; замер 100 опросов выполнен локально против тестового сервера без реального сетевого обмена; смена поколения при неизменной ревизии по-прежнему требует явного подтверждения (проверено T37 и t06).

### R14 · PASS (Rust, TS/UI), реальный обрыв на iPhone — BLOCKED

- **До**: `r14_manifest_or_transfer_without_confirmation_is_not_a_confirmed_delivery` до исправления падал: после `paired.manifest()` `state.last_success_at()` уже `Some(1700000060)` (ожидалось `None`), потому что `mark_exchange` вызывался до ответа на запрос манифеста.
- **Изменение**: `mark_exchange` удалён; запросы манифеста/снимка двигают только `last_request_at` (`mark_request`). Подтверждённая доставка хранится отдельно (`last_success_at`, `confirmed_rev`, `confirmed_generation_id`, `confirmed_at` по устройству, `serde(default)` для старых `paired-devices.json`). Добавлен маршрут `POST /v1/confirm` (`PairedDevice::confirm`, Bearer-токен, тело `{generationId, rev}`): принимается только текущая опубликованная версия; повтор того же устройства идемпотентен; запоздалое подтверждение старой ревизии получает `{accepted: false, currentRev}` и не двигает статус; ошибки сохранения подтверждения откатываются и не логируют секреты. Клиент отправляет подтверждение только после успешной публикации копии или подтверждённой неизменной копии; при сбое публикации подтверждение не отправляется; потерянное подтверждение повторяется на следующем опросе. Старый клиент без `/v1/confirm` данные получает, но доставка не подтверждается (совместимость C6 — аддитивный маршрут, протокол v1). Поля `last_request_at`/`confirmed_rev` добавлены в `ServiceStatus`, `SyncStatusDto`, `SyncStatus`/`parseSyncStatus`, демо-стенд и экран «Синхронизация» (`sync-last-request`, `sync-confirmed-rev` рядом с `sync-last-success`).
- **После**: `r14_manifest_or_transfer_without_confirmation_is_not_a_confirmed_delivery` — после манифеста и после передачи без подтверждения `last_success_at` и `confirmed_rev` не двигаются; после подтверждения опубликованной версии `confirmed_rev == rev`, `last_success_at` обновляется; `r14_interrupted_before_publication_does_not_confirm_the_delivery` — при сбое публикации подтверждения нет, после повтора `confirmed_rev == 2`; `t44`/`t46` обновлены под разделение запроса и подтверждённой доставки и проходят; серверные тесты двух устройств и запоздалого подтверждения в `sync.rs`/`pairing.rs` — PASS. T36: «the request of the data is separated from the confirmed delivery (R14)» — PASS.
- **Команды**: `cargo test --locked --manifest-path src-tauri/Cargo.toml --test sync` (15 passed); `cargo test --locked --manifest-path src-tauri/Cargo.toml --test phone r14_` (1 passed); `cargo test --locked --manifest-path src-tauri/Cargo.toml --test pairing` (4 passed); `npm run test:unit -- tests/components/T36.test.tsx` (15 passed); `npm run test:e2e -- e2e/T36.spec.ts --workers=4`.
- **Ограничения**: реальный обрыв TLS-передачи на физическом iPhone и двух одновременных устройствах не воспроизводился; проверка выполнена локальными тестами с синтетическими устройствами; нативный статус «Синхронизация» на macOS/Windows не перепроверялся (Windows Build Tools отсутствуют).

## Этап D · мобильный интерфейс и дизайн

Общие команды этапа D: `npm run check`, `npx vitest run tests/components/T37.test.tsx` (49 passed), `npx playwright test e2e/T37.spec.ts --project=chromium --workers=2` (18 passed), `--project=webkit` (18 passed), `npx playwright test e2e/T22.spec.ts e2e/T31.spec.ts --project=chromium --workers=2` (22 passed), `--project=webkit` (22 passed), `cargo test --locked --manifest-path src-tauri/Cargo.toml --test phone` (19 passed).

### R16 · PASS (unit, Chromium, WebKit), физический iPhone — BLOCKED

- **До**: до правок тесты R16 падали: не было `phone-period-label` и `phone-day-today`, видимый интервал вычислялся от выбранного дня (`mondayOf(day)`), поэтому переход по дням менял интервал и возврата к дню снимка не было.
- **Изменение**: `PhoneConfig.anchor` (`Option<String>` с `serde(default)` в `commands/phone.rs`, `PhoneConfig.anchor` в `phoneStore.ts`, старые конфиги читаются), `stepAnchor(view, anchor, ±1)` (месяц для `twoMonths`/`employee`, ±7 дней для `week`), `periodLabel(view, anchor)`, кнопка `phone-day-today` «К дню снимка» ставит `day` и `anchor` в `snapshotDay`, выбор дня внутри диапазона сохраняет `anchor`; `setDay`/`pickEmployeeDay` пишут `{ day, anchor }`/`{ employeeId, day, anchor }`.
- **После**: декабрь → ноябрь → декабрь → январь 2027 → февраль 2027 → «К дню снимка» возвращает 9 декабря и ноябрь–декабрь 2026 во всех трёх режимах с сохранением сотрудника; поворот 844×390 сохраняет выбор; старый JSON без `anchor` читается (Rust-тест конфигурации).
- **Команды**: T37 unit 49 passed, e2e T37 18 passed (Chromium, WebKit), `cargo test --test phone` 19 passed.
- **Ограничения**: физический iPhone и поворот устройства не проверялись.

### R18 · PASS (геометрия Chromium/WebKit), физический iPhone — BLOCKED

- **До**: из ревью — подписаны воскресенья 1/8/15 ноября и смещение подписей относительно колонок ~102 px; в календаре сотрудника один список без дней недели.
- **Изменение**: `weekdayIndex`/`shiftDays`/`twoMonthsRange` выравнивают диапазон по полным неделям Пн–Вс (09.12.2026 → `2026-11-02..2027-01-03`, 9 недель; для 10.07.2026 начало `2026-06-01`), `weeksOf`/`monthSegments`/`monthGrid`; подписи только понедельников `phone-week-label-YYYY-MM-DD` с `title`/`aria-label` («2 ноября 2026»), абсолютное центрирование `left: ((weekIndex*7+0.5)/days.length*100)%` с `translateX(-50%)`; общая сетка `--phone-name-col: 84px` и gap 6; календарь сотрудника двумя месяцами `phone-calendar-month-YYYY-MM` с `Пн..Вс` и пустыми ячейками до полных недель.
- **После**: 2, 9, 16 ноября центрированы над своими колонками с допуском ≤1.5 px, 0 обрезаний/перекрытий в 390×844 и 844×390; ноябрь 2026 — 42 ячейки (6 пустых до 1-го), декабрь — 35 (1 пустая).
- **Команды**: T37 unit 49 passed, e2e T37 18 passed (Chromium, WebKit).
- **Ограничения**: физический iPhone не проверялся; шрифтовая метрика зависит от системного шрифта.

### R19 · PASS (1/3/5 дорожек), физический iPhone — BLOCKED

- **До**: из ревью — полоса 32–47 px в дорожке 34 px; в недельном режиме шапка дат прокручивалась вместе с содержимым.
- **Изменение**: `lanesOf(bars)` и высота строки `lanes*16+2` (2 месяца) / `lanes*20+2` (неделя); `top = row*16+1` / `row*20+1`; в тесном режиме 2 месяцев полосы без текста (`phone-bar-compact`) с `role="img"`, `title`/`aria-label` «KEY · Title», полный список задач на день в `phone-day-tasks`; `.phone-week-head { position: sticky; top: 0; z-index: 5; background: var(--bg); }`; добавлен `makePhoneDemoLong()` (`?phone=1&long=1`).
- **После**: 1/3/5 пересечений дают 18/50/82 px в двух месяцах и 20/40/60/80/102 px в неделе; все `top` внутри дорожек; 5 дорожек покрыты unit-тестом (добавлены TT-141/TT-142 к демо); список 9 декабря содержит TT-127, TT-152, TT-130; sticky-шапка остаётся у верха (top 0..80) после прокрутки длинной команды.
- **Команды**: T37 unit 49 passed, e2e T37 18 passed (Chromium, WebKit).
- **Ограничения**: физический iPhone не проверялся.

### R20 · PASS (unit, Chromium, WebKit), физический iPhone — BLOCKED

- **До**: до правок без выбранного сотрудника выводилось «задач нет»; выбор дня не выбирал сотрудника строки.
- **Изменение**: `phone-day-tasks-invite` («Выберите сотрудника и день, чтобы увидеть задачи») при `employeeId === null`, `phone-day-tasks-empty` только при выбранном сотруднике; `onPickDay(employeeId, day)` сохраняет `{ employeeId, day, anchor }` одной записью `persistConfig`; нажатие дня подсвечивает строку и день.
- **После**: до выбора — приглашение; клик по дню Иванова выбирает «Иванов · 9 декабря» и показывает пустой список без invite; после reload пара сохраняется; выбор Сидорова показывает три задачи.
- **Команды**: T37 unit 49 passed, e2e T37 18 passed (Chromium, WebKit).
- **Ограничения**: физический iPhone не проверялся.

### R17 · PASS (unit)

- **До**: до правок тесты R17 падали: карточка показывала статус/исполнителя/оценку не из актуального цикла и не показывала прогресс составного родителя.
- **Изменение**: `TaskReader` использует `taskFacts` (актуальный цикл по `latestCycleId`, статус, русский `STATUS_RU`, исполнитель/ведущий аналитик, тип работы, оценка, периоды, `closedCount/totalCount/percent`) и `selectTaskHistory`/`describeTaskEvent`; `STATUS_RU` экспортирован из `notes.ts` и применён в реестре телефона; добавлены testid `phone-reader-worktype`, `phone-reader-estimate`, `phone-reader-progress`, `phone-reader-missing`.
- **После**: при двух циклах в обоих порядках карточка и реестр совпадают (Иванов Илья, 300 мин, 14.12.2026 — 15.12.2026); составной родитель TT-200 — «В работе», «1 из 2 (50%)», 1200 мин, периоды 09.12.2026 — 15.12.2026; история прежних событий сохраняется.
- **Команды**: T37 unit 49 passed.
- **Ограничения**: отдельного экрана предыдущего цикла нет — история событий задачи, как на ПК.

### R21 · PASS (unit, Chromium, WebKit), обновление снимка в e2e — ограниченно

- **До**: до правок карточка оставалась открытой при смене вкладки, поиск реестра сбрасывался при возврате.
- **Изменение**: `goSection` закрывает карточку и переводит раздел; активная вкладка `aria-current="page"` и `is-active`; `tasksSearch` и `registerFilters` подняты в `Phone`; `sectionScroll` хранит позицию по разделам, при открытии карточки прокрутка вверх, при закрытии/возврате восстанавливается (без вызова `scrollTo`, если цель совпадает с `window.scrollY`); пропавшая задача показывает `phone-reader-missing` с кнопкой закрытия.
- **После**: открытие TT-127 → «Команда» закрывает карточку и показывает команду; возврат в задачи сохраняет запрос и фильтры; закрытие кнопкой сохраняет запрос; исчезновение задачи из новой копии обрабатывается тестом смены `ws`.
- **Команды**: T37 unit 49 passed, e2e T37 18 passed (Chromium, WebKit).
- **Ограничения**: e2e-стенд использует статичную синтетическую копию; обновление снимка с исчезновением задачи проверено unit-тестом.

### R22 · PASS (Rust, TS/UI, Chromium/WebKit), нативный opener iPhone — BLOCKED

- **До**: карточка показывала сырые `status_changed`/ISO-даты, кнопка Jira не открывала проверенную ссылку.
- **Изменение**: `formatDisplayMoment(value, timeZone?)` форматирует момент с учётом зоны и предпочтения формата даты, не меняя хранение; `formatDisplayDate` применяется к DateOnly; `TaskReader` показывает русские подписи (`STATUS_RU`, `describeTaskEvent`), Jira-кнопка вызывает `onOpenJira`; на телефоне `phoneBridge.openJiraIssue(key)` → команда `phone_open_jira_issue(key)` без `baseUrl` от React; Rust читает `settings.jiraBaseUrl` из сохранённой копии (`phone_jira_base_from_copy`), валидирует `links::format_issue_url`, коды ошибок `JIRA_NOT_CONFIGURED`/`INVALID_ISSUE_KEY`/`INVALID_JIRA_BASE`/`OPEN_FAILED`, opener не вызывается при ошибках; в mobile builder добавлен `tauri_plugin_opener`; desktop-команда `open_jira_issue` телефону не разрешена.
- **После**: UTC 08.12.2026 21:30 → `08.12.2026 21:30`, Asia/Yekaterinburg → `09.12.2026 02:30`, America/New_York → `08.12.2026 16:30`; валидный ключ открывает `https://jira.example.com/browse/TT-127`; `javascript://evil` и невалидный ключ не открывают окно и показывают ошибку; Rust-тест `r22_phone_opens_only_the_validated_jira_link_of_the_stored_copy` проверяет fake opener, отказ произвольной строке, пустую настройку и отсутствие копии.
- **Команды**: `cargo test --locked --manifest-path src-tauri/Cargo.toml --test phone` (19 passed, включая r22), T37 unit 49 passed, e2e T37 18 passed (Chromium, WebKit).
- **Ограничения**: реальный вызов `tauri_plugin_opener::open_url` на iOS не проверялся; Rust-тест `links` — в итоговом прогоне.

### R23 · PASS (расчёты и браузерный стенд), отдельный макет новых экранов — PARTIAL по дизайну

- **До**: 4 новых unit-теста R23 упали: не было `phone-analytics-period-from`/`phone-analytics-period-error` и графиков/фильтров; не было `phone-registry-filter-employee`; не было `phone-daily-draft-*`/`phone-daily-open-*`/`phone-daily-snapshot`. Снимок ревью `mobile.png` показывал три строки аналитики без дат и графиков.
- **Изменение**:
  - **Аналитика**: общие `startOfWeek`/`isValidDateOnly`/`periodDays`/`periodLabel`/`previousPeriod` вынесены в `src/features/analytics/period.ts` и используются `Dashboard.tsx` и `PhoneAnalytics`; состояние (`from/to`, черновики, ошибка, сравнение, фильтр) поднято в `Phone`; `PhoneAnalytics` считает `analyticsView(ws, currentFilter, baseFilter)` и рендерит `Filters`, `Totals`, `Timeline`, `Workload`, `Deadlines`, `WorkTypes`, `Forecast`, `PlanFact`; произвольные даты с ошибками («Укажите корректные даты периода…», «Дата начала не может быть позже даты конца…»), шаг ±7 дней, сравнение предыдущего периода той же длины, без кнопки Excel; мобильные CSS-переопределения (одна колонка `.an-grid`, таблицы в горизонтальном скролле, меню фильтров в потоке, компактные строки загрузки).
  - **Реестр**: фильтры `RegisterFilters` (исполнитель, роль, тип работы, статус) + поиск через `queryTree`; состояние поднято в `Phone`; кнопка сброса очищает фильтры и запрос; добавлены testid `phone-registry-filters`, `phone-registry-filter-*`, `phone-registry-filter-reset`.
  - **Дейли**: `PhoneMore` разделяет черновики (`!finalSnapshotJson`) и историю; черновик без кнопки открытия/редактирования; кнопка `phone-daily-open-<id>` открывает `MeetingNotes` в `phone-daily-snapshot`, `phone-daily-close` закрывает; повреждённый JSON → `phone-daily-missing`; в `makePhoneDemo()` встреча 961 получила валидный `finalSnapshotJson` (этапы аналитика/сотрудник, TT-127, `comments` с «Обсудили запуск SMTP-коннектора.», статистика), добавлен черновик 962 (`endedAt: null`, заметка «Черновик следующей встречи.»).
- **После**: аналитика совпадает с ПК по `analyticsView` для недели, месяца, дня, фильтра сотрудника, сравнения и нулевой ёмкости (Сидоров 21–25.12.2026 → «Нет доступного времени», не 0%); состояние переживает смену вкладок; реестр даёт те же строки, что `queryTree`, для сочетаний исполнитель+статус+текст, типа работ и сброса; снимок дейли читается офлайн (в том числе после удаления TT-127 и переименования TT-152 в рабочей копии — старые ключ, название и заметка остаются), элементов редактирования нет; обе темы и 390×844/844×390 без горизонтального переполнения страницы.
- **Команды**: T37 unit 49 passed, e2e T37 18 passed (Chromium, WebKit), `npm run check`; A0 и полный прогон — в итоговой проверке.
- **Доказательства**: `src/features/analytics/period.ts`, `Sections.tsx`, `Phone.tsx`, `Dashboard.tsx`, `phoneDemo.ts`, `phone.css`, T37 R23 (4 теста), e2e R23 (3 теста).
- **Ограничения**: физический iPhone не проверялся; макет аналитики/реестра/дейли на телефоне не входит в согласованные три экрана `docs/design/iphone.md` — реализованы переиспользованием компонентов и токенов ПК. Варианты для согласования: **A** (текущий) — блоки ПК в одну колонку с мобильной вёрсткой; **B** — сначала компактная сводка и фильтры, графики ниже сворачиваемыми секциями; **C** — пошаговый экран «период → выборка → отчёт» с отдельными карточками. До выбора оставлены расчёты и тесты.

### R24 · PASS (Chromium и WebKit, ru-RU/en-US, обе темы), нативные webview — не проверялись

- **До**: `e2e/T22` и `e2e/T31` R24 при возврате старых значений падали: placeholder «Поиск по ключу, названию или описанию» (в ревью обрезан после «или», снимок `register.png`); `.an-period-error` — 11 px `#e08a3c` на `#eef2f6`, контраст 2.37 (порог 4.5), подсказки формата не было, системный ввод показывал `mm/dd/yyyy` при русской подписи (снимок `empty.png`).
- **Изменение**: placeholder сокращён до «Поиск по ключу или названию»; `.an-period-error` — `font-size: var(--fs-base)` (13 px), `color: var(--danger)` (контраст 4.83 на светлой, 6.68 на тёмной), `font-weight: 600`; добавлена подсказка `analytics-period-format` «Формат даты — как в системе. Период: …» рядом с нативными `input[type=date]` (сам ввод не заменён текстовым полем).
- **После**: ширина текста подсказки ≤ доступной ширины поля 220 px в 1024×640 и 1440×900 при открытой панели, в светлой и тёмной темах, локалях ru-RU и en-US; ошибка видима, читаема и контрастна в обеих темах и размерах, без горизонтального переполнения; при очистке даты остаётся последний корректный отчёт (`344 из 384 ч`, строка 08.12.2026); смена формата даты в настройках меняет отображение (база 2026-11-30), значения полей и цифры отчёта не меняются.
- **Команды**: `npx playwright test e2e/T22.spec.ts e2e/T31.spec.ts --project=chromium --workers=2 -g "R24"` (2 passed); в общем прогоне T22/T31 — 22 passed на движок (Chromium и WebKit).
- **Ограничения**: внешний вид системного виджета даты зависит от ОС/браузера и локали; реальные Windows/macOS webview не проверялись, только Chromium и WebKit.

## Этап E · Измерения и оптимизация

### R26 · PASS (SQLite-замеры release на macOS), нативное окно/медленный диск/Windows — BLOCKED

- **Данные**: синтетические дампы `makeDemo(42, '2026-12-09')` (172 386 символов JSON, 113 задач, 112 циклов, 92 периода, 127 событий; 180 133 Б UTF-8) и `withSyntheticHistory(base, 3)` (1 552 807 символов, 413 задач, 412 циклов, 392 периода, 727 событий, 156 встреч; 1 684 322 Б UTF-8); taskId `00000000-0000-4000-8000-000000031769`.
- **Методика**: release-пример `src-tauri/examples/e2_bench.rs` (`cargo run --locked --release ... --example e2_bench -- <json> <task-id> 100`): 20 полных чтений, 100 правок с последующим полным чтением, ручная резервная копия, 100 правок при параллельной копии (та же блокировка mutex, что у команд), размеры DTO/результата правки, подсчёт SQL через `Connection::trace` (feature `trace` в `rusqlite`, включается только на время подсчёта; lock-файл не изменился), `cyclesMatch` — сверка нового чтения со старым построчным алгоритмом на том же снимке.
- **До** (старая реализация, тот же бинарник/сборка): база — чтение p50 1,22 / p95 1,27 / макс 1,65 мс; правка p50 0,33 / p95 0,48 мс; правка→подтверждение p50 1,87 / p95 2,03 / макс 3,32 мс; копия 10,65 мс; с копией p50 2,36 / p95 2,59 / макс 12,16 мс; DTO 181 073 Б, результат правки 90 Б; SQL полного чтения **139**; история — чтение p50 7,10 / p95 7,91 / макс 8,26 мс; правка→подтверждение p50 7,85 / p95 8,44 / макс 11,26 мс; копия 31,45 мс; с копией p50 8,32 / p95 9,32 / макс 31,97 мс; DTO 1 687 134 Б; SQL **439**. Контрольный прогон старого кода с включённым trace: SQL 139/439, правка→подтверждение p50 1,78/8,06 мс, `cyclesMatch: true`.
- **Изменение**: в `read_workspace` периоды всех циклов читаются одним запросом `SELECT cycle_id, id, start, end, work_days, gap_before FROM periods ORDER BY cycle_id, start, end, id` с группировкой в `BTreeMap` и тем же порядком внутри цикла; отложенная загрузка истории не внедрялась (нарушила бы единый согласованный снимок C4, а p95 чтения после правки 6,62 мс на истории). Заодно исправлено устаревшее ожидание `from_version === 4` в `src-tauri/tests/transactions.rs` после миграции `005_meeting_day` (стало 5).
- **После** (та же сборка и данные): база — чтение p50 1,16 / p95 1,19 / макс 1,22 мс; правка p50 0,31 / p95 0,36 мс; правка→подтверждение p50 1,71 / p95 1,86 / макс 3,01 мс; копия 10,28 мс; с копией p50 2,22 / p95 2,47 / макс 10,59 мс; SQL **28**; `cyclesMatch: true` (112 циклов, 92 периода). История — чтение p50 6,59 / p95 6,62 / макс 6,63 мс; правка p50 0,33 / p95 0,46 мс; правка→подтверждение p50 7,14 / p95 7,92 / макс 10,66 мс; копия 30,20 мс; с копией p50 7,65 / p95 8,05 / макс 33,20 мс; SQL **28**; `cyclesMatch: true` (412 циклов, 392 периода). Размеры DTO и результата правки совпали байтно с «До»; SQL чтения сократился на 80 % на базе и на 94 % на истории; p95 правка→подтверждение — на 5,6 % и 7,8 %.
- **Команды**: два прогона `e2_bench` (до/после) на каждом дампе; `npx vitest run tests/application/E2.test.ts` (1 passed); `cargo test --test transactions --test backup --test hierarchy`; полный `cargo test --locked` — в итоговом прогоне.
- **Ограничения**: замеры на локальном SSD без реального нативного окна и медленного диска; Windows недоступен; отложенная история не внедрялась.

### R27 · PASS (замер Chromium 1440×900), порционный вывод не требуется

- **До** (Chromium 1440×900, `/?history=3y`, без сравнения; 1 прогрев + 5 повторов; временный сценарий удалён после записи): неделя 07–13.12.2026 — 646 элементов документа, 28 строк план-факта, 6 дней и 7 групп прогноза; обновление периода 56,4–64,4 мс (медиана 59,1), длинных задач нет; прокрутка таблицы и окна — максимум кадров 18,4–20,6 мс, кадров >50 мс нет, высота таблицы 809 px. Период 01.01.2024–13.12.2026 — 8 373 элемента, 241 строка план-факта, 62 дня и 1 509 групп прогноза; обновление 120,2–137,3 мс (медиана 121,3) с одной длинной задачей 59–73 мс; прокрутка — максимум 18–19 мс, кадров >50 мс нет, высота таблицы 6 773 px.
- **Изменение**: проверен эксперимент — `PlanFact` ограничен первыми 50 строками: DOM 7 036 вместо 8 373, но обновление 106,9–122,5 мс (медиана 116,5) и длинная задача 55–69 мс (медиана 63). Причина задержки — не строки план-факта, а 1 509 кнопок интервалов прогноза. Эксперимент откатан; таблица, расчёт и выгрузка не ограничены, порционный вывод не внедрён.
- **После**: код не менялся; замер сохранён; все 241 строка рендерятся, последняя строка доступна, прокрутка без длинных кадров; E1/E2 проходят в итоговом прогоне.
- **Ограничения**: только Chromium 1440×900 и синтетическая история 3 года; WebKit и слабые устройства не замерялись.

### R28 · PASS (unit и замер), физический iPhone — BLOCKED

- **До** (`makePhoneDemo()`, один синтетический снимок, 5 повторов после прогрева, временный unit-замер с обёртками модулей): «Команда» — `analyticsView` 1 вызов и `utilization` 2 вызова (внутри отчёта и повторно для строк), медиана рендера 3,76 мс, повторный `utilization` 0,29 мс; выбор дня Сидорова 09.12 — `tasksOn` 1 и `barsOf` 1 (итого 2 построения полос), 4,50 мс; переключение на неделю — `barsOf` 1; календарь сотрудника — `barsOf` 2 (диапазон двух месяцев и месяцы календаря), 4,69 мс.
- **Изменение**: `PhoneTeam` получает `load` и `report.utilization` из одного `analyticsView` (удалён повторный прямой вызов `utilization`); `PhonePlanner` строит `barsOf` один раз на видимый диапазон (неделя, два месяца или месяцы календаря сотрудника), `selected` фильтрует уже готовые полосы по сотруднику и дню, запасной `tasksOn` используется только когда выбранный день остался вне видимого интервала; `calendarBars` фильтруются из тех же полос.
- **После**: «Команда» — `analyticsView` 1 и `utilization` 1 (0,01 мс), медиана рендера 3,24 мс; выбор дня — `barsOf` 0 и `tasksOn` 0, 4,42 мс; неделя — `barsOf` 1; календарь сотрудника — `barsOf` 1, 4,59 мс. T37 unit 51 passed: два новых теста R28 сверяют строки и проценты команды с отчётом, нулевую ёмкость воскресенья «Нет доступного времени», границы периодов 08–12.12, три пересекающиеся задачи 09.12 (TT-127, TT-152, TT-130), день вне сдвинутого интервала, недельную шапку и календарь.
- **Команды**: `npx vitest run tests/components/T37.test.tsx` (51 passed); e2e T37 — в итоговом прогоне.
- **Ограничения**: замер на синтетическом `makePhoneDemo`, времена малы и на реальном наборе не масштабировались; физический iPhone не проверялся.

## Этап F · Регрессия и передача

### R29 · PASS (локально: SQLite, Vitest, Chromium/WebKit), Windows и физический iPhone — BLOCKED

- **Карта отсутствующих проверок до этапа A** (для каждого номера — регрессионный тест или причина блокировки):

| R | Регрессия и доказательство | Статус |
|---|---|---|
| R01 | `src-tauri/tests/backup.rs` (r01), `tests/application/T34.test.ts` | PASS |
| R02 | `src-tauri/tests/backup.rs` (r02), `restore.rs`, `maintenance.rs` | PASS |
| R03 | `src-tauri/tests/backup.rs` (r03), T34 unit/component, e2e T34 | PASS |
| R04 | `tests/application/T34.test.ts`, e2e T34 | PASS (нативная папка/Windows — BLOCKED) |
| R05 | `src-tauri/tests/backup.rs` (r05), `restore.rs` | PASS (Windows — BLOCKED) |
| R06 | `src-tauri/tests/backup.rs` (r06), `tests/components/T34.test.tsx`, e2e T34 | PASS (устройство — PARTIAL) |
| R07 | `tests/components/R07.test.tsx` (12), A0 SQLite (lost response/read failed), R29 повтор кнопки формы | PASS |
| R08 | `tests/components/R07.test.tsx`, A0 SQLite, `tests/directory.rs` | PASS |
| R09 | `tests/components/T27.test.tsx`, e2e T27, `tests/meeting.rs` | PASS |
| R10 | T27 unit, e2e T27, `tests/meeting.rs`, миграция `005_meeting_day` | PASS |
| R11 | T27/T28 unit, e2e T27/T28, `tests/meeting.rs` | PASS |
| R12 | T27/T28 unit, e2e T27/T28 | PASS |
| R13 | `tests/phone.rs` (r13: перенос порта через обнаружение), `tests/sync.rs` | PASS (LAN/iPhone — BLOCKED) |
| R14 | `tests/phone.rs`, `tests/pairing.rs`, `tests/sync.rs` | PASS (iPhone — BLOCKED) |
| R15 | `tests/phone.rs` (версионная пара/указатель), T36 unit | PASS (iPhone — BLOCKED) |
| R16 | T37 unit, e2e T37 R16 | PASS (iPhone — BLOCKED) |
| R17 | T37 unit R17 | PASS |
| R18 | e2e T37 R18 (геометрия подписей понедельников) | PASS (iPhone — BLOCKED) |
| R19 | T37 unit (1/3/5 дорожек), e2e T37 R19 | PASS (iPhone — BLOCKED) |
| R20 | T37 unit, e2e T37 R20 | PASS (iPhone — BLOCKED) |
| R21 | T37 unit, e2e T37 R21 | PASS (iPhone — BLOCKED) |
| R22 | `tests/phone.rs` (r22), T37 unit, e2e T37 R22 | PASS; нативный opener iPhone — BLOCKED |
| R23 | T37 unit (4 теста), e2e T37 R23 (3 теста) | PASS; макет — PARTIAL |
| R24 | e2e T22 R24, e2e T31 R24 | PASS (нативные webview не проверялись) |
| R25 | `tests/phone.rs` (r25), T36 unit | PASS (iPhone — BLOCKED) |
| R26 | `e2_bench` до/после, `tests/application/E2.test.ts`, transactions/backup/hierarchy | PASS (нативное окно/дискор/Windows — BLOCKED) |
| R27 | измерение Chromium 1440×900 (`/?history=3y`), E1/E2 | PASS (замер; порционный вывод не внедрён) |
| R28 | T37 unit R28 (2 теста), замер вызовов до/после | PASS (iPhone — BLOCKED) |
| R29 | `tests/application/A0.test.ts` (4 passed), e2e T38/T37, полный прогон | PASS (Windows/iPhone — BLOCKED) |

- **До**: A0 передавал 21 команду в SQLite и сверял 1 920 из 8 880 минут (22 %), но не проходил через повтор кнопки формы; T38 сохранял снимок телефона без проверки геометрии/содержимого новых состояний (R18–R23), хотя геометрия снимков и активные вкладки не были закреплены отдельными проверками.
- **Изменение**: добавлен тест `R29 повтор кнопки формы создания сотрудника на реальной SQLite создаёт один объект` в `tests/application/A0.test.ts` (EmployeeForm → WorkspaceStore → `review_workspace` на временной SQLite: потерянный ответ после commit, повтор кнопки с тем же operationId/ChangeSet, одна запись employee и одно событие `created`); A0 по-прежнему проходит исходные 21 команды без перестановки; проверки геометрии/содержимого вкладок закреплены в `e2e/T37.spec.ts` (R16–R23), `e2e/T38.spec.ts` (геометрия и 12 снимков через `testInfo.outputPath` в результаты запуска), адрес из обнаружения — в `src-tauri/tests/phone.rs` (r13), чтение реальной SQLite — в A0.
- **Скриншоты в результатах запуска**: в `test-results/` после полного e2e — 34 PNG, включая `T38-.../visuals-chromium/` и `T38-.../visuals-webkit/` по 12 снимков сценария; эталонный каталог `docs/acceptance/visuals/` не перезаписывался.
- **После**: `npx vitest run tests/application/A0.test.ts` — **4 passed** (A0: 21 команда, 1 920 / 8 880 минут = 22 %; R07/R08; R29 форма); полный прогон: Vitest **511 passed (53 файла)**, Playwright **302 passed (151 Chromium + 151 WebKit, 1,8 мин)**, Rust **150 passed**, clippy/check/build/diff-check чисто. Новые сценарии не удаляли старые; рост счётчиков объяснён в итоговом разделе.
- **Проверка отсутствия пользовательских БД и секретов**: среди изменённых и новых файлов нет `.db/.sqlite/.pem/.key/.p12/.env`; использованы временные каталоги и синтетические данные; рабочие БД/устройства/секреты не изменялись.
- **Ограничения**: Windows Build Tools отсутствуют — нативные проверки Windows BLOCKED; физический iPhone в этой сессии не запускался — новые мобильные R16–R23/R25/R22-открытие Jira и сетевой обмен проверены только unit/браузерным стендом/Rust (кроме ранее принятых нативных сценариев 25.12.2026); нативное настольное приложение macOS в этой сессии не пересобиралось и не запускалось (SQLite/Rust и браузерный стенд проверены).
