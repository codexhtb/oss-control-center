# Модель данных и ERD

**`0048_field_work_publication`:** `field_work_handoffs.delivery_status=PUBLISHED`
означает публикацию только в Mini App; `published_at/by` обязательны, Telegram
`sent_at/message_id` отсутствуют. Исторический `SENT` сохраняет прежнюю семантику
подтверждённой доставки. См. [этап 3](oss-field-work-phase3.md).

**`0047_field_work_miniapp_reports`:** `field_external_messages` хранит стабильные
ID основного монтажника и напарника, снимок имени напарника и UUID запроса для
`MINIAPP_REPORT`. Уникальные индексы защищают от двух отчётов на один handoff и
от повторного использования UUID. `field_dispatch_updates` ставит синхронизацию
Telegram-карточки в существующий poller; `field_work_reschedules.source=MINIAPP`
использует прежнюю историю переносов. Подробности —
[OSS Field Work этап 2](oss-field-work-phase2.md).

**Новое подключение:** после `0045` отдельный режим формы создаёт `NEW_CONNECTION` без NetUP snapshot. Активная категория «Новое подключение» сохраняется через `category_id` и историческое `category_name`; тема равна её названию. `tickets.address_override`, `caller_full_name`, `caller_phone`, `city` обязательны, `description` необязателен. Старые записи `MANUAL` остаются без автоматического преобразования.

**`0041_reschedule_inline_dialog`:** `field_reschedule_dialogs` хранит этап кнопочного диалога, инициатора и ревизию Telegram-карточки для безопасного повтора. `scheduled_date` в передаче и истории хранит согласованную дату без времени. `schedule_card_version/status/attempts` отслеживает синхронизацию исходной карточки. Перенос остаётся в PostgreSQL при ошибке Telegram.

**`0040_field_work_rescheduling`:** `field_work_handoffs.schedule_status` (`ORIGINAL`/`DATE_PENDING`/`SCHEDULED`), `scheduled_for` и `schedule_version` хранят актуальный график независимо от состояния работ. `field_work_reschedules` хранит неизменяемые версии причины, даты, автора, источника OSS/Telegram и связанных Telegram ID; уникальный `update_record_id` защищает импорт от дублей. Исторические передачи получают `ORIGINAL`, версию `0` и пустую дату. `field_work_completion_prompts.prompt_type` разделяет завершение и перенос, `CANCELED` закрывает отменённый диалог. Статус заявки, отчёт и подтверждение инженером остаются независимыми.

**Дополнение `0035_erroneous_payment_ticket`:** `tickets.ticket_type` допускает
`ERRONEOUS_PAYMENT`; nullable поля `correct_account_no`, `erroneous_account_no`
(`varchar(100)`), `payment_occurred_at` (`timestamptz`), `payment_amount`
(`numeric(14,2)`) заполнены только для этого типа. `caller_full_name` хранит
наименование обратившегося. CHECK требует все значения, разные ЛС,
положительную сумму, фиксированный `subject`, отсутствие категории и Billing
snapshot. Комментарий хранится в `description`; отсутствие — пустая строка.
Исторические строки сохраняют `NULL` в новых столбцах. Платёжные поля защищены
trigger неизменности исходных данных заявки.

**Приветствие на главной:** схема PostgreSQL и миграции не меняются. Показ
приветствия для всех ролей не зависит от флага первого входа в `sessionStorage`;
анимация появления имени не сохраняется.

**Дополнение Phase 5.7:** `ticket_callbacks` — неизменяемые попытки контрольного
обзвона с FK на Ticket, текущую версию инженерного решения и автора. Поля:
`id`, `ticket_id`, `decision_id`, `client_request_id`, `actor_id`, `outcome`,
`comment`, `occurred_at`. Уникальность `(ticket_id, client_request_id)`;
результат `STILL_BROKEN` требует комментарий. См.
[правила обзвона](phase-5.7-callback.md).

**Phase 5.6 — `0016_ticket_resolved`:** `tickets.status` дополнен `RESOLVED`;
nullable `resolved_by`, `resolved_at`, `resolved_decision_id` фиксируют первый
инженерный переход и текущую неизменяемую версию вердикта. Составной FK
`(resolved_decision_id, id) → ticket_decisions(id, ticket_id)` не допускает
чужого решения. CHECK требует полного набора полей у `RESOLVED` и отсутствия
их у `OPEN`/`IN_PROGRESS`. Для исторических `CLOSED` допускается полный NULL,
так как прежний workflow не фиксировал отдельное инженерное решение; новые
закрытия возможны только после `RESOLVED`. Переход и аудит атомарны. Активная
инженерная очередь по прежнему ограничена `OPEN`/`IN_PROGRESS`, а проверка
дублей включает и `RESOLVED`. Новых таблиц решений не вводится.

**Phase 5.5:** новая миграция и таблица не требуются. Очереди вычисляются по `tickets.status`, `assigned_engineer_id`, `deleted_at` с существующим индексом `(assigned_engineer_id,status,created_at)`. Claim/release обновляют только назначение, существующий статус и версию заявки; append-only `ticket_history`/`audit_events` фиксируют действие в той же транзакции. Время начала работы для реестра выводится из последнего относящегося к назначению события на странице выдачи; исторические данные не заполняются догадкой.

**Phase 5.4:** миграция не требуется. Поиск использует существующие `tickets`, неизменяемый `subscriber_snapshots` и `ticket_decisions`. `EXISTS` по решениям не размножает строки заявок; источник имени остаётся историческим snapshot. Имеющиеся B-tree индексы помогают точным фильтрам; поиск по подстроке на текущей малой dev-БД выполняется последовательным чтением. Новые индексы рассматриваются после измерений на существенно большем объёме данных.

**Phase 5.3:** схема PostgreSQL не меняется. `tickets.subscriber_snapshot_id` ссылается на неизменяемый `subscriber_snapshots`; связанный `tickets.account_no` защищён составным FK с `subscriber_snapshots.account_no`. Имя для страницы реестра читается из `full_name`, затем из `organization_name` сохранённого snapshot. Никакой отдельной копии имени в `tickets` и синхронизации с NetUP нет. У ручных и внутренних заявок эти поля остаются `NULL`.

**Дополнение `0015_ticket_categories`:** `ticket_categories` — управляемый справочник (`id`, уникальное без учёта регистра `name`, `sort_order`, `is_active`, `is_other`, `version`, времена). В `tickets` добавлены nullable `category_id` (FK с запретом удаления), `category_name` (неизменяемое название при создании) и `caller_phone` (неизменяемое представление номера конкретного звонка). В старых заявках все три поля остаются `NULL`: исторические тему и номер не восстанавливают догадкой. Триггер запрещает UPDATE этих исходных полей; категория может быть переименована или отключена без изменения истории. Телефон звонящего не равен контактному номеру из Billing snapshot, даже если оператор выбрал его из предложенного списка. Категория не заменяет `ticket_type` и не влияет на workflow.

**Дополнение `0034_manual_caller_name`:** `tickets.caller_full_name` — nullable `varchar(160)` и неизменяемое исходное ФИО ручного обратившегося. У старых заявок остаётся `NULL`; абонент NetUP для `MANUAL` не создаётся. `tickets.description` остаётся `NOT NULL`, но пустая строка допустима только для `MANUAL`, если оператор пропустил описание. Для остальных типов действует требование непустого описания в хранилище; у `SUBSCRIBER_LINKED` сервер может сохранить название выбранной темы в описании как прежнюю совместимую проекцию. `city` из `0033` остаётся nullable для старых и связанных заявок.

**Дополнение `0033_ticket_city`:** `tickets.city` — nullable `varchar(160)` с проверкой непустого обрезанного значения и запретом управляющих символов. Для новых `MANUAL` и `SUBSCRIBER_LINKED` обязательность проверяется API; старые заявки и `INTERNAL` могут иметь `NULL`. Поле неизменно после создания через `ticket_origin_immutable`, участвует в проверке идемпотентности и не меняет Billing snapshot.

**Текущее дополнение `0014_ticket_deletion`:** `tickets.deleted_at`, `deleted_by`, `delete_reason` поддерживают обратимое удаление; `ticket_purge_audit` хранит минимальный обезличенный след окончательного удаления. Политика бессрочного хранения ниже относится к заявкам до явного административного purge; исключение и порядок FK описаны в [удалении заявок](ticket-deletion.md).

Утверждённое дополнение Phase 1.4: [схема трёх типов заявок](phase-1.4-ticket-types.md). ERD и таблица прежних этапов ниже отражают subscriber-linked схему `0003`–`0007`; Stage 1 добавила ревизию `0008_ticket_types` с nullable связями, дискриминатором, CHECK/FK и защитой типа. Stage 2 использует эту схему для HTTP создания manual/internal без фиктивного Subscriber Snapshot. Исторические заявки и вся их история сохраняются бессрочно.

PostgreSQL — единственный source of truth для обращений, комментариев, решений, истории, аудита и диагностических snapshots. Данные BillingProvider сохраняются как исторический снимок, увиденный при создании заявки; актуальным источником биллинга остаётся сам провайдер. Схема ниже логическая: имена таблиц и ключи фиксируют контракт, конкретные SQL-типы и индексы оформляются версионированной миграцией Phase 1.

**Граница Phase 1.2A:** ревизия `0001_foundation` создаёт только `alembic_version`; `0002_identity_rbac` вводит четыре таблицы идентификации. Таблицы заявок и Subscriber 360 остаются для следующих шагов Phase 1.

**Phase 1.2B:** ревизия `0003_ticket_engine` ввела восемь таблиц Service Desk из ERD: `subscriber_snapshots`, `connection_snapshots`, `tickets`, `ticket_comments`, `ticket_decisions`, `ticket_history`, `audit_events`, `diagnostic_snapshots`. Снимки и дочерние факты защищены от UPDATE/DELETE триггерами; заявка допускает обновления, но не удаление. HTTP создание снимка через mock BillingProvider добавлено в Phase 1.3.

**Phase 1.3:** ревизия `0004_subscriber_360` расширяет существующие таблицы без изменения или удаления прежних данных. Новые nullable поля сохраняют совместимость старых заявок; `field_meta` для прежних снимков получает `{}`. Новые снимки создаются только через `POST /subscriber-lookups` из нормализованного mock-ответа, а не из произвольного JSON клиента.

**Subscriber 360 v2, read-only услуги:** необязательный `source_type_code`
хранится в существующем JSONB `subscriber_snapshots.services` для новых
поисков NetUP. Это исходный код, не категория услуги. Неизвестные типы с
неудалённой связью сохраняются с `billing_active=null`; они не становятся
подтверждённо действующими. Старые снимки и заявки не переписываются,
миграция PostgreSQL не требуется.

**Stage 3C:** ревизия `0010_subscriber_finance` добавляет `financial_accounts JSONB NOT NULL DEFAULT []` к immutable `subscriber_snapshots`; старые записи остаются без искусственно восстановленного баланса. `0011_subscriber_history_index` добавляет частичный индекс `(source, subscriber_id, id)` для истории связанных заявок по нескольким счетам. Данные тарифа и биллингового состояния услуги хранятся в уже существующем `services JSONB` с собственным `field_meta`. Финансовые наблюдения никогда не определяют `technical_state` и не выдаются инженеру через Subscriber 360. Заявки и их история остаются бессрочными.

**Subscriber 360 Phase 3:** текущая конфигурация цен и тарифная история читаются
по запросу из read-only NetUP и не копируются в PostgreSQL snapshot. ID
экземпляра услуги — `service_links.id`; ID каталожной услуги —
`services_data.id`. Фактическое начисление связывается по
`discount_transactions_all.slink_id`, а не по названию услуги. Цена,
расчётный период и фактическое начисление имеют независимую достоверность.

**NetUP address/IP extension:** ревизия `0019_subscriber_address_ip` добавляет
nullable `subscriber_snapshots.house_number` для исходного `users.building`.
Старые snapshots остаются `NULL` и не переписываются. Настроенные IPv4 и
префиксы сохраняются в существующем immutable `connection_snapshots.ip_groups`
JSONB вместе с raw числами каждой строки; DHCP-пул и текущая сессия остаются
отдельными понятиями.

**OSS Diagnostics:** `0012_oss_diagnostics` добавляет immutable `diagnostic_checks` для неподтверждённого server-side preview связанной заявки. `diagnostic_snapshots.check_id` уникально связывает подтверждённый `AUTOMATED` snapshot с check; исторические `MANUAL` snapshots имеют `NULL`. Сохранение события истории и аудита выполняется вместе со snapshot. Кратность IP-групп и исходные строки NetUP не изменяются; см. [границу диагностики](oss-diagnostics.md).

**BDCOM ONU read-only:** `disconnection_at` и `disconnection_time_basis` —
вычисляемые nullable поля ответа из `bdcom_onus`, а не новые таблицы или
поля PostgreSQL. Исторические diagnostic snapshots не меняются; подробнее
в [контракте диагностики](oss-diagnostics.md).

**Identity и редактирование, `0013_identity_permissions`:** новые поля `app_users.must_change_password` и `permissions_customized`, таблица `app_user_permissions` с составным PK `(user_id, permission)` и FK на пользователя, `identity_audit_events.details JSONB`. Исторические пользователи получают явные гранты по прежней роли, их пароли и сессии сохраняются. Новые заявки и snapshots не мигрируются. Редактирование темы и описания использует существующие `tickets.version`, `ticket_history`, `audit_events`; новых таблиц заявок нет. История перед/после хранится в защищённом `ticket_history.event_data`, удаление истории запрещено. Последний активный admin с `users.manage` защищён серверной блокировкой и отложенным trigger при прямом SQL удалении гранта.

**Удаление сотрудников, `0031_user_soft_delete` и `0032_live_user_login_unique`:** `app_users.deleted_at` и `deleted_by` фиксируют удаление. Ограничение БД требует `is_active=false` для удалённой записи. Строка сотрудника сохраняется ради внешних ключей заявок, чата, сессий и аудита; обычный список и карточка сотрудника её не возвращают. Действующие сессии отзываются в той же транзакции. Уникальный частичный индекс на `login` действует только при `deleted_at IS NULL`: логин удалённой записи можно снова выдать новому сотруднику, а вход выбирает только неудалённую запись.

## ERD

```mermaid
erDiagram
  app_users ||--o{ tickets : creates
  app_users ||--o{ auth_sessions : opens
  app_users ||--o{ app_user_permissions : granted
  app_users ||--o{ identity_audit_events : acts
  app_users ||--o{ subscriber_snapshots : requests
  subscriber_snapshots ||--o{ connection_snapshots : contains
  subscriber_snapshots ||--o{ tickets : captured_for
  connection_snapshots o|--o{ tickets : selected_for
  tickets ||--o{ ticket_comments : has
  tickets ||--o{ ticket_decisions : has
  tickets ||--o{ diagnostic_snapshots : has
  tickets ||--o{ ticket_history : has
  tickets o|--o{ audit_events : targets
  tickets ||--o{ field_work_handoffs : may_have
  field_work_handoffs ||--o{ field_work_delivery_attempts : attempts
  field_work_handoffs ||--o{ field_external_messages : receives
  field_work_handoffs ||--o{ field_work_completion_prompts : prompts
  app_users ||--o{ ticket_comments : writes
  app_users ||--o{ ticket_decisions : records

  app_users {
    uuid id PK
    text login
    text display_name
    text role
    boolean is_active
    text password_hash
    timestamp created_at
    timestamp updated_at
  }
  auth_sessions {
    uuid id PK
    uuid user_id FK
    text token_hash UK
    text csrf_hash
    timestamp created_at
    timestamp expires_at
    timestamp revoked_at_nullable
  }
  auth_login_buckets {
    text kind PK
    text key_digest PK
    int failures
    timestamp window_started_at
    timestamp blocked_until_nullable
  }
  identity_audit_events {
    uuid id PK
    uuid actor_user_id FK
    uuid target_user_id FK
    text action
    text outcome
    text login_digest_nullable
    text source_digest_nullable
    timestamp occurred_at
  }
  subscriber_snapshots {
    uuid id PK
    text account_no
    text subscriber_id_nullable
    text source
    timestamp fetched_at
    uuid requested_by FK
    timestamp expires_at
    text full_name_nullable
    text organization_name_nullable
    text phone_nullable
    text email_nullable
    jsonb field_meta
    jsonb contracts
    jsonb services
  }
  connection_snapshots {
    uuid id PK
    uuid subscriber_snapshot_id FK
    text access_type
    text device_nullable
    text port_nullable
    text vlan_nullable
    text address_nullable
    text ip_group_nullable
    text onu_id_nullable
    jsonb field_meta
  }
  tickets {
    uuid id PK
    bigint number UK
    text ticket_type
    uuid subscriber_snapshot_id_nullable FK
    uuid connection_snapshot_id_nullable FK
    text selected_service_id_nullable
    text account_no_nullable
    text status
    text priority
    text subject_nullable
    text description
    uuid created_by FK
    uuid assigned_engineer_id FK
    uuid closed_by FK
    uuid closed_decision_id FK
    uuid client_request_id
    int version
    timestamp created_at
    timestamp updated_at
    timestamp closed_at_nullable
  }
  ticket_comments {
    uuid id PK
    uuid ticket_id FK
    uuid author_id FK
    text body
  }
  ticket_decisions {
    uuid id PK
    uuid ticket_id FK
    uuid engineer_id FK
    text decision_text
    varchar reason nullable
    text performed_actions nullable
  }
  diagnostic_snapshots {
    uuid id PK
    uuid ticket_id FK
    text source_kind
    text availability
    jsonb observation
  }
  ticket_history {
    uuid id PK
    uuid ticket_id FK
    text event_type
    jsonb event_data
  }
  audit_events {
    uuid id PK
    uuid ticket_id FK
    text action
    text outcome
    text origin
  }
  field_work_handoffs {
    uuid id PK
    uuid ticket_id FK
    int ticket_version
    text reason
    text delivery_status
    text work_status
    text chat_id
    bigint telegram_message_id_nullable
    text message_text_nullable
    uuid created_by FK
    uuid sent_by_nullable FK
    text last_error_code_nullable
  }
  field_work_delivery_attempts {
    uuid id PK
    uuid handoff_id FK
    uuid client_request_id
    uuid actor_id FK
    text status
    text error_code_nullable
    bigint telegram_message_id_nullable
  }
  field_external_messages {
    uuid id PK
    uuid handoff_id FK
    text chat_id
    text message_id
    text bot_identity
    text update_id
    text body
  }
  field_dispatch_updates {
    uuid id PK
    text bot_identity
    bigint update_id
    text kind
    text outcome
    uuid handoff_id_nullable FK
    text sync_status
    text confirmation_status
    text confirmation_error_code_nullable
  }
  field_work_completion_prompts {
    uuid id PK
    uuid handoff_id FK
    uuid callback_update_id FK
    text chat_id
    bigint sender_telegram_id
    text status
    bigint telegram_message_id_nullable
    text error_code_nullable
  }
  field_dispatch_group_bindings {
    int id PK
    text chat_id_nullable
    text chat_title_nullable
    text chat_type_nullable
    text status
    bigint bound_by_telegram_id_nullable
  }
  field_dispatch_group_binding_audit {
    uuid id PK
    uuid update_record_id_nullable FK
    text action
    bigint actor_telegram_id_nullable
    text old_chat_id_nullable
    text new_chat_id_nullable
  }
  field_dispatch_chat_migrations {
    text old_chat_id PK
    text new_chat_id
    uuid update_record_id FK
  }
```

`field_work_handoffs` и `field_work_delivery_attempts` введены в Telegram T1.
`field_external_messages` и `field_dispatch_updates` введены в Telegram T2.
`field_dispatch_group_bindings`, `field_dispatch_group_binding_audit` и
`field_dispatch_chat_migrations` введены в `0023` для динамической привязки,
аудита и alias при group→supergroup миграции. `0024` добавляет отдельное
историческое состояние подтверждения принятого отчёта. `0026` добавляет к
receipt отчёта независимые статусы, счётчики и время попыток удаления ответа
и редактирования исходной карточки. Старые receipts получают `NOT_REQUIRED`;
данные отчёта и состояния работ не меняются. Автоматические
источники в `diagnostic_snapshots` вводятся в Phase 4; Phase 1 может сохранять
ручное наблюдение инженера.

## Таблицы Phase 1

| Таблица | Обязательные поля и правила |
| --- | --- |
| `app_users` — 1.2A | UUID `id`, уникальный канонический `login`, `display_name`, `role ∈ {operator, engineer, admin}`, `is_active`, Argon2id `password_hash`, `created_at`, `updated_at`. `admin` управляет идентификацией, без прав на заявки. Первый администратор создаётся только интерактивной CLI-командой на пустой таблице. |
| `auth_sessions` — 1.2A | UUID `id`, `user_id`, SHA-256 хэши случайного токена сессии и CSRF-токена, `created_at`, `expires_at`, nullable `revoked_at`. В cookie не помещаются права или персональные данные. |
| `auth_login_buckets` — 1.2A | Составной ключ `(kind, key_digest)` для нормализованного логина и прямого адреса источника, счётчик отказов, окно и блокировка. Значения HMAC с секретом окружения, без исходного логина/IP. |
| `identity_audit_events` — 1.2A | Append-only UUID `id`, nullable актор и цель, действие, результат, HMAC логина/источника при входе, время. Без паролей, токенов и полных персональных данных. |
| `subscriber_snapshots` | `id` (= `lookup_id` в API), `account_no`, nullable `subscriber_id`, `source ∈ {MOCK, NETUP}`, `fetched_at`, `requested_by`, `expires_at`, nullable ФИО, название организации, телефон, email, договоры и услуги в JSONB, `field_meta` с источником, временем и качеством существенных полей. Phase 1 пишет только `MOCK`. Финансовые данные не входят в техническое состояние. |
| `connection_snapshots` | `id`, `subscriber_snapshot_id`, `access_type ∈ {ETHERNET, EPON, GPON, UNKNOWN}`, nullable адрес, устройство, порт, VLAN, IP-группа, ONU ID и `field_meta`. ONU не требуется и не создаётся для Ethernet или неизвестного типа. Несколько подключений сохраняются раздельно. |
| `tickets` | `id`, уникальный `number`, nullable `account_no`, `subscriber_snapshot_id`, `connection_snapshot_id`, `selected_service_id`, `subject VARCHAR(160)`, обязательное `description`, `status ∈ {OPEN, IN_PROGRESS, RESOLVED, CLOSED}`, `priority ∈ {LOW, NORMAL, HIGH, URGENT}`, `created_by`, nullable `assigned_engineer_id`, timestamps, nullable `resolved_by`/`resolved_at`/`resolved_decision_id` и `closed_by`/`closed_at`/`closed_decision_id`, `version`, `client_request_id`. `subject` добавлен в `0009` без заполнения исторических строк; CHECK запрещает пустое значение и управляющие символы. Для linked выбранные услуга и подключение проверяются по неизменяемому snapshot; при неоднозначности выбор явный. Уникальность `(created_by, client_request_id)` защищает создание от повторного запроса. |
| `ticket_comments` | `id`, `ticket_id`, `author_id`, `body`, `created_at`. Записи не подменяют решение или автоматические данные. |
| `ticket_decisions` | `id`, `ticket_id`, `engineer_id`, `decision_text`, nullable структурированная `reason`, nullable совместимое `performed_actions`, `created_at`. Неизменяемые версии решения; старым строкам причина не приписывается, закрытие ссылается на выбранную версию той же заявки. |
| `diagnostic_snapshots` | `id`, `ticket_id`, nullable `connection_snapshot_id`, `source_kind`, `availability ∈ {KNOWN, UNKNOWN}`, `observation`, `observed_at`, `recorded_at`, обязательный `recorded_by` для ручной проверки. В Phase 1 допускается `source_kind=MANUAL`; автоматические значения появляются только в Phase 4. |
| `ticket_history` | `id`, `ticket_id`, `event_type`, nullable `actor_id`, `event_data`, `occurred_at`. Append-only история доменных фактов: создание, начало работы, комментарий, решение, закрытие. Индекс `0009` по `(occurred_at, id)` поддерживает глобальную ленту; публичная сводка не выдаёт `event_data`. |
| `audit_events` | `id`, nullable `ticket_id`, nullable `actor_id`, `action`, `outcome`, `origin`, `occurred_at`. Append-only след изменений; полные ФИО, телефон, адрес, секреты и текст жалобы в технический аудит не копируются. Отказы доступа также отражаются в `identity_audit_events` по существующему механизму identity. |

Содержимое обращения, комментария, решения и snapshot защищено правами доступа и политикой хранения. Поиск Subscriber 360 создаёт snapshot в PostgreSQL. Начиная с ревизии `0006_lookup_cleanup`, snapshot без заявки может быть удалён контролируемой процедурой через 24 часа от `fetched_at`; это отдельный срок от `expires_at` (15 минут для создания заявки). Запись, связанная с заявкой, и история заявки сохраняются бессрочно. Дочерние connection snapshots удаляются в той же транзакции. Обезличенный `lookup_cleanup_audit` хранит время, cutoff и число удалённых записей, без ЛС и персональных данных. FK и блокировки защищают от гонки с созданием заявки. Ревизия `0007_contacts` добавляет `contacts JSONB NOT NULL DEFAULT []`: старые snapshots остаются читаемыми, новые сохраняют альтернативные телефоны с типом, источником, временем и качеством без эвристического выбора.

## Таблицы Phase 3 и независимость состояний

`field_work_handoffs.visit_address` (`0028`) — nullable адрес конкретного выезда. После `0055` его можно уточнять до отчёта; он имеет приоритет над сохранённым адресом заявки/snapshot только для данного выезда. `subscriber_snapshots` и NetUP не меняются. Финальный Telegram-текст остаётся в `message_text` и фиксируется при начале отправки.

`0055_field_work_details`: `reason` становится TEXT с CHECK до 10 000 символов,
лимит `note` повышается до 10 000. `details_version >= 1` — независимая версия
текстовых правок; `internal_dispatch_approved DEFAULT false` позволяет открыть
монтажникам только явно опубликованное/отправленное внутреннее задание.
`ticket_history.event_type=field_work_details_updated` хранит `handoff_id`,
идемпотентный `request_id`, версию, before/after и отдельное дополнение.
Старые значения, отчёты, расписание, доставка и версия заявки не переписываются.
`0039` добавляет nullable `field_work_handoffs.direction` (`SUKHUM`/`OCHAMCHIRA`). Исторические строки сохраняют `NULL` и исходный `chat_id`. Для новых отправок сервер сохраняет выбранное направление и фактический `chat_id` до вызова Telegram.
Инженер может утвердить отредактированный текст при отправке `DRAFT` или безопасном повторе `FAILED`. Точное содержание, автор, время и Telegram receipt сохраняются в существующем handoff; системный аудит фиксирует действие и исход без копирования персональных данных в логи. После `SENDING`, `SENT` или `UNCERTAIN` текст не редактируется. Новые столбцы и миграция не требуются.

`field_report_notifications` (`0027`) хранит одну запись на передачу с сохранённым `COMPLETION_REPORT` (`handoff_id` и `message_id` уникальны). Запись создаётся в транзакции с переводом передачи в `REPORTED`; повтор Update не создаёт новую. `field_report_notification_reads` хранит `(notification_id, user_id, read_at)` с уникальной парой. Прочтение не меняет `FieldWorkHandoff.work_status`; индикатор проверки вычисляется из текущего `REPORTED` и исчезает при `VERIFIED`. При окончательном удалении заявки записи прочтения и уведомления удаляются до связанных Telegram-сообщений и передачи.

- `field_work_handoffs`: T1 хранит `ticket_id`, версию заявки, причину и
  сформированный snapshot сообщения, фиксированный `chat_id`, подтверждённый
  `telegram_message_id`, автора, отправителя, времена и технический код ошибки.
  `delivery_status ∈ {DRAFT,SENDING,SENT,FAILED,UNCERTAIN}` и
  `work_status=AWAITING_REPORT` независимы от `tickets.status`.
- `field_work_delivery_attempts`: каждая явная попытка имеет уникальный
  `(handoff_id, client_request_id)`, автора, состояние, технический код ошибки,
  подтверждённый Telegram message ID и времена. Это защищает от двойного
  нажатия; при `UNCERTAIN` автоматический повтор запрещён.
- `field_external_messages`: `id`, `handoff_id`, `update_record_id`, `chat_id`,
  nullable Telegram message ID, проверенный отправитель, вид, текст и времена.
  Уникальность входящего `(chat_id, message_id)` и одной completion-записи на
  handoff защищает доменную историю; транспортный `update_id` хранится в receipt.
- `field_dispatch_updates`: минимальный обезличенный receipt каждого принятого,
  отклонённого или повторного update. Уникальность `(bot_identity, update_id)`
  обеспечивает транспортную идемпотентность; raw Telegram payload не хранится.
  Статус синхронизации callback с Telegram отделён от доменного результата.
- `field_work_completion_prompts` (`0022`): один callback receipt на prompt,
  числовой ID запросившего монтажника, подтверждённый Telegram message ID
  вопроса и состояние `REQUESTING`, `WAITING`, `FAILED`, `UNCERTAIN` или
  `COMPLETED`. Частичный уникальный индекс допускает только один активный
  prompt на handoff. При `UNCERTAIN` автоматическая повторная отправка
  запрещена. `0025` добавляет необязательный username для адресного ForceReply
  и независимые `deletion_status`, число попыток, время и код ошибки удаления.
  Старые prompt получают `NOT_REQUIRED`; после нового отчёта удаление переходит
  в `PENDING`, не влияя на `REPORTED`. Исторические T2 сообщения сохраняются.
- Закрытие заявки требует отдельного решения инженера в `ticket_decisions` и обновления `tickets.status=CLOSED`. Получение сообщения или изменение `work_state` не вызывает закрытия.

## Транзакционные инварианты

Комната сотрудников, сообщения и индивидуальные курсоры чтения описаны в
[staff-chat.md](staff-chat.md); таблицы добавлены миграцией `0029_staff_chat`.

Phase 5.1 не добавляет таблиц или столбцов: точная связь активных обращений
читается через `tickets.subscriber_snapshot_id` и immutable поля
`subscriber_snapshots.source/subscriber_id/account_no`. Причина явного создания
другой заявки сохраняется в `ticket_history.event_data` события
`ticket_created`; `audit_events` получает факт создания без текста причины.
`CLOSED` и soft-deleted обращения остаются в истории, но не в активной проверке.

## Admin Control Center Phase 2 (`0036_service_desk_settings`)

`decision_reason_catalog(code PK, name, sort_order, is_active, version, created_at, updated_at)` содержит девять исходных кодов и пользовательские причины с серверным UUID-hex кодом длиной 32. Код неизменяем; название уникально без учёта регистра. Решение ссылается на каталог через FK с `RESTRICT`; фиксированный CHECK девяти кодов удалён миграцией `0037`. Использованную причину нельзя удалить, предустановленную также нельзя удалить; отключение сохраняет историю. Новые версии решения сохраняют `ticket_decisions.reason_name` как снимок названия; старые строки не меняются из-за триггера неизменности и отображаются по зафиксированному словарю исходных названий.

`ticket_text_templates(id UUID PK, name, body, purpose, sort_order, is_active, version, created_by, created_at, updated_at)` хранит обычный текст. Назначение ограничено `decision`, `comment`, `callback`; удаление API не предусмотрено. Записи настроек версионируются для `If-Match`, а изменения вместе с аудитом совершаются в одной транзакции. Ограничение `app_user_permissions` расширено на `settings.manage` без выдачи этого права кому-либо при миграции.

1. Создание заявки одновременно записывает `tickets`, `ticket_history` и `audit_events` либо не записывает ничего.
2. Комментарий, ручное наблюдение, решение и закрытие сопровождаются историей и аудитом в той же транзакции.
3. `closed_by` — активный инженер OSS; `closed_at` и ссылка на решение обязательны для `CLOSED`. Закрытая заявка в Phase 1 не редактируется без отдельного будущего правила переоткрытия.
4. Данные billing snapshot, мониторинга и ручной проверки различаются по источнику. `UNKNOWN` не хранится как доказательство `DOWN`.
5. Значения `chat_id` и `message_id` появляются только после подтверждённой отправки Bot API; ручной fallback не подделывает их.

## Добавочные snapshots NetUP provider 1.0

Миграция `0005_netup_groups` расширяет immutable `subscriber_snapshots`
полями `accounts JSONB DEFAULT []` и nullable `actual_address`, а
`connection_snapshots` — nullable `service_id` и `ip_groups JSONB DEFAULT []`.
Новый JSON сохраняет `ServiceLink → IpGroupKey → IpGroupRow[]` без смешения
назначенной IP-адресации, DHCP-пула и заявленной биллинговой топологии.
Старые snapshots читаются с пустыми списками; PostgreSQL остаётся source of
truth для зафиксированного в заявке наблюдения. См.
[`ADR-001`](../netup/adr-001-provider-boundary.md).

## Исправления рабочих полей заявки

Миграция `0038_ticket_address_override` добавляет nullable `tickets.address_override` — адрес конкретного обращения. Исходный `subscriber_snapshots.actual_address` остаётся неизменным. В карточке и при подготовке новой Telegram-передачи приоритет имеет адрес заявки, затем адрес snapshot. Уже отправленные сообщения и снимки передачи не переписываются. Миграция заменяет прежние триггеры полной неизменяемости источника и контактных данных: системная идентичность заявки (`id`, `number`, `created_by`, `created_at`, `client_request_id`) остаётся неизменяемой, смена источника блокируется при связанных решениях, обзвоне, диагностике и выездных работах. Каждое принятое изменение увеличивает `tickets.version` и в той же транзакции добавляет `ticket_history` и `audit_events`.
## NEW_CONNECTION (0045)

Тип `NEW_CONNECTION` хранится в `tickets.ticket_type`. CHECK требует ФИО, телефон, город, адрес, категорию и фиксированную тему; `ck_tickets_type_snapshot` запрещает NetUP-поля, `ck_tickets_description` разрешает пустой комментарий. Существующие `MANUAL` не переписываются. Подробности — [NEW_CONNECTION](new-connection-ticket.md).

# OSS Field Work Mini App

Таблицы `field_installers` и `field_installer_directions`: [oss-field-work-phase1.md](oss-field-work-phase1.md).

## Общее представление уведомлений

Notification Center не добавляет таблиц или миграций. Он объединяет
`internal_task_notifications` (индивидуальный `read_at`, `available_at`) и
`field_report_notifications` с `field_report_notification_reads` для текущего
пользователя. `source + id` образуют идентификатор строки центра. Список и
счётчик вычисляются одним SQL statement; чтение обеих лент фиксируется общей
транзакцией, без изменения событий заявок, аудита или Telegram outbox.
Дедупликация исторического ответа не удаляет исходных фактов.
См. [Notification Center](notification-center.md).

# Реквизиты личного кабинета Subscriber360

Login/password NetUP не сохраняются в SubscriberSnapshot. Миграция OCC 0054
добавляет только допустимое значение `subscribers.password.read` в constraint
персональных разрешений, без автоматических grants. [Контракт](subscriber-cabinet.md).

### Состояние раздела «Абоненты» в браузерной сессии

`sessionStorage[oss.subscribers.session.v1]` содержит только `userId`, UUID
`lookupId`, поисковый `query` (до 100 символов) и `tab`. Запись привязана к
текущему пользователю, удаляется при logout/отзыве сессии; localStorage не
используется. Карточки, контакты, финансовые данные и реквизиты кабинета
в браузерное хранилище не записываются. Схема PostgreSQL не меняется.

**Aurora Chat (`0056`):** аддитивные `chat_messages.version/edited_at`, таблицы `chat_message_revisions` (старый текст/версия/автор/время), `chat_pins`, `chat_mentions` (message/user ID и снимки имени/login), `chat_mention_notifications` (уникальная пара message/recipient и read_at). `chat_events` допускает повторные EDIT/PIN/UNPIN, сохраняя уникальность исходного MESSAGE/DELETE. Существующие сообщения, ответы и курсоры не переписываются. [Детали и откат](staff-chat.md#aurora-edition-0056_chat_aurora).
