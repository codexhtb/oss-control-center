# Состояние раздела «Абоненты»

Frontend-only release; API, PostgreSQL, NetUP, репликация, кабинетные права,
management transport и Telegram не меняются. Новые секреты не создаются.

Проверки: frontend Vitest (включая state, RBAC, logout и кабинет), typecheck,
production build. DEV: существующий изолированный `oss-cabinet-dev`, тот же API
и отдельная тестовая база. Собрать `oss-subscriber-state-web:tested` через
`frontend/Dockerfile.runtime`, обновить только cabinet_web:

```sh
sg docker -c 'docker compose --env-file .env.dev -f dev/compose.subscriber-cabinet.yaml -f dev/compose.subscriber-cabinet-management.yaml -f dev/compose.subscriber-state.yaml up -d --no-deps --wait cabinet_web'
sg docker -c '.venv/bin/python dev/run_subscriber_state_browser.py'
```

DEV Chromium входит существующими оператором и инженером, подменяет только
абонентские ответы синтетическими и проверяет поиск, пять доступных вкладок,
навигацию, F5, новые lookup/finance UUID, очистку и настоящий logout.
Реальные персональные и финансовые данные, пароли абонентов не читаются;
скриншоты, traces и видео не создаются. Существующие DEV staff credentials
читаются внутри контейнера из защищённого manifest, не печатаются.

После commit/push выполнить:

```sh
sg docker -c 'dev/deploy_subscriber_state.sh <полный-проверенный-commit>'
```

Скрипт проверяет HEAD=origin/main, отсутствие tracked diff, совпадение image ID
с DEV и DEV health; сохраняет предыдущий работающий WEB image под напечатанным
`oss-subscriber-state-web:rollback-<UTC>` tag. В PROD используется полный прежний
набор из шести compose overlays и обновляется исключительно `web --no-deps`.
Проверяются HTTPS readiness, запреты портала/API на 8443 и Chromium против
настоящих production assets с синтетической операторской сессией/абонентом.
Это проверка опубликованного frontend, а не повторная приёмка backend/NetUP.
Проверяется неизменность API/worker/PG/proxy/legacy/DEV API container IDs.

При ошибке скрипт автоматически возвращает предыдущий WEB image. Для ручного
отката пометить сохранённый rollback tag как `oss-control-dev-web:local`, затем
выполнить ту же полную compose-команду с `up -d --no-deps --wait web`.
Данные и API не откатываются: migrations и новые backend images отсутствуют.
Резервные копии credentials этим изменением не создаются и не меняются.
