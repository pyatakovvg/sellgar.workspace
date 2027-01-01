# Режимы Разработки

Этот workspace является операционной точкой входа для локальной разработки Sellgar submodules.

Используй частичный режим, когда меняешь один сервис или UI и хочешь оставить остальной контур стабильным. Full local stack нужен для проверки end-to-end поведения.

## Перед Стартом

```bash
./agent/scripts/status-all.sh
cp .env.example .env
```

Если `.env.example` отсутствует или в submodule нужен свой `.env`, смотри ближайший `AGENTS.md` и `README.md` конкретного repo.

## Матрица Режимов

| Режим | Когда использовать | Команды | Основные URL |
|---|---|---|---|
| Только backend services | Проверяешь gateway/service contract без frontend | запуск нужных services из [dev-command-matrix.md](dev-command-matrix.md) | admin gateway `http://localhost:4020`, socket gateway `http://localhost:4040`, services по локальным портам |
| File infra | Проверяешь upload/CDN/MinIO | `cd backend/service/sellgar.file.service/code && docker compose -p sellgarmediaservice up -d` | MinIO `http://localhost:9001`, CDN `http://localhost:8088` |
| Admin UI + локальный backend | Проверяешь пользовательский сценарий в браузере | поднять backend services, затем `cd frontend/sellgar.ui.admin/code && yarn dev:admin_ui` | `http://localhost:3000` |
| Service-only | Меняешь один service | `yarn build`/`dotnet build`, затем локальный run service | порт сервиса из package docs |
| Workspace smoke | Нужно понять, что уже запущено | `./agent/scripts/health-check.sh full` | сводка health endpoints |

## Runtime Health Vs Build

Build доказывает только компиляцию. Для задач про сохранение данных, API contract, изображения, auth/session, upload или UI behavior нужен runtime smoke:

- какой сервис запущен;
- какой URL или endpoint проверялся;
- какие шаги выполнены;
- какой результат увиден;
- что осталось непроверенным.

`sellgar.identity.service` принимает доменные команды через RMQ; внутренний HTTP `/health` на `PORT` (default 8080) проверяет PostgreSQL и RMQ consumer. `sellgar.product.service` принимает доменные команды и File events через RMQ; внутренний `/health` на `PORT` (default 8080) проверяет PostgreSQL и оба consumer. Для обоих нужны логи подписки на очередь и сценарий через gateway/frontend.

`sellgar.shop.service` обслуживает магазины/контакты/адреса через RMQ и имеет внутренний `/health` на PORT (default 8080), проверяющий PostgreSQL и RMQ consumer. `sellgar.store.service` принимает команды и события через RMQ, внутренний `/health` проверяет PostgreSQL и оба consumer на `PORT` (default 8080). Для изменения поведения нужны соответствующие runtime-сценарии, а не только build/bootstrap.

## Dependency Install

Если зависимости отсутствуют или lockfile требует обновления, а пользователь просил устанавливать вручную, остановись и попроси пользователя выполнить install/update в нужном repo. Не пытайся лечить dependency tree обходными командами.

## Полностью локальный контур — 2026-12-31

Для разработки 2026-12-31 dev-ВМ `sellgar-k3s` была штатно выключена, target
`sellgar-dev-tunnels.target` и его туннели были остановлены. В этом профиле PostgreSQL/RabbitMQ работают
на хосте (5432/5672), существующие MinIO/CDN containers — на 9000/8088.
Данные и тома не пересоздавались.

Локальные настройки и команды находятся в приватном каталоге вне Git:
`~/.local/share/sellgar/local-stack/2026-12-31/`. Файлы `*.env` содержат secrets;
не выводить их и не переносить в репозиторий. `manage.cjs` и `run.cjs` — локальные
операционные helpers, не часть кода приложений.

```bash
LOCAL_STACK_STATE="$HOME/.local/share/sellgar/local-stack/2026-12-31"
node "$LOCAL_STACK_STATE/run.cjs" backend
node "$LOCAL_STACK_STATE/run.cjs" frontend
node "$LOCAL_STACK_STATE/run.cjs" health
```

Backend запускается из актуальной сборки в transient user units
`sellgar-local-<name>.service`; автоматической пересборки backend нет.
Изменённый сервис нужно собрать и перезапустить, например:

```bash
node "$LOCAL_STACK_STATE/manage.cjs" build file
systemctl --user restart sellgar-local-file.service
journalctl --user -u sellgar-local-file.service -f
```

Миграции helper выполняет compiled TypeORM CLI после сборки; `show` проверяет все
БД, `migrate file` применяет только миграции File. Исходные локальные `.env`
репозиториев не переписаны. `prepare` повторно без анализа не запускать: сохранённый
профиль уже содержит согласованные настройки и ключи.

Порты: Identity 5010, OTP 4080, Product 5020, Shop 5030, File 5040 (включая S3/origin),
Store 5060, Cart 5070, Order 5080, Payment 5090, Fulfillment 5100;
Admin/Client/Socket gateway — 4020/4030/4040. Для проверки health Store на 5060
использовать curl/node:http: Fetch API блокирует этот порт как restricted port.

Админка http://localhost:3000 и витрина http://localhost:3100 работают в dev/watch
режиме, API и Socket направлены на локальные gateway, CDN —
http://localhost:8088/images. Вход требует учётную запись локальной Identity.

Резервные копии 11 локальных БД перед миграциями:
`~/.local/share/sellgar/backups/local-stack-before-2026-12-31/` (private).
Применены 10 миграций: File 1, Store 2, Cart 1, Fulfillment 6; для Fulfillment
создана отсутствовавшая база `fulfillment_srv`. У остальных баз неприменённых
миграций не было. При первоначальном запуске подтверждены health всех 14 backend-процессов, HTTP каталог и
чтение существующих изображений через локальный CDN.

Ограничение локальных данных: в Cart/Order остаются нерешённые Identity sync_issue
для отсутствующих в Identity аккаунтов. Recovery повторяет запросы и пишет
`Identity subject not found`. Это не ошибка старта/миграций; исходные данные,
очереди и правила восстановления в рамках переключения не очищались и не менялись.
После смены контура прежняя браузерная сессия может давать штатный 401 до локального входа.

После объединения File/Media работает 13 backend-процессов: Media остановлен и исключён
из локального inventory helpers. File использует прежний S3/бакет, gateway — API_FILE_SRV,
CDN 8088 читает File 5040. Добавлена миграция FileUploadFingerprint1798762800000;
backup File перед ней хранится в приватном local-stack state. Все 77 прежних file-записей
сохранены. Изображения с имеющимися объектами читаются через новый origin; для 19 старых
ready-записей объекта нет в локальном S3. Восстановление этих данных не выполнялось.
Контракт и ограничения VM-перехода — в `backend/service/sellgar.file.service/docs/unified-file-service.md`.


## Возврат к dev-ВМ — 2027-01-01

После локальной разработки transient backend units и оба UI watcher остановлены,
локальные MinIO/CDN containers остановлены с сохранением volumes. Dev-ВМ sellgar-k3s
запущена, dev tunnels включены. Рабочие адреса: https://admin.dev.sellgar.ru и
https://dev.sellgar.ru; CDN — https://cdn.dev.sellgar.ru.

Переход к единому File использует delivery-v0.7.1. Перед миграциями остановлены
участники записи/проекций, сделаны согласованные backups пяти dev-БД в приватном
`~/.local/share/sellgar/backups/dev-unified-file-cutover-<timestamp>/`. Миграционные
manifests файлов и брендов переданы Jobs через Secrets; runtime их не получает.
Все пять миграций успешно прошли на dev и предварительно на восстановленных копиях.
После проверки перехода Media удалён из workspace и dev Helm; его Deployment,
Service и оставшиеся ConfigMap удалены. Бакет, PVC, SeaweedFS и S3 credentials
сохранены и используются единым File. История Media остаётся в Git.
Единый File принимает только CDN paths /images и /files. Доставка приложений
выполняется обычными GitHub Actions с проверкой readiness и image/source revision.


Приёмка dev-перехода завершена: все девять CI/CD runs имеют Success; новые source
revisions и image digests проверены в готовых deployments. Все 57 ready-файлов
(55 сохранённых и 2 тестовые UI-загрузки) читаются по UUID и /files/storage_key.
Через внутренний браузер вариант Gazelle изменён с 2 до 4 изображений; после
сохранения по 4 записи подтверждены в Product, Store и Cart. Миниатюра 4 открывается,
клик по изображению карточки переводит в товар. Консоль витрины без ошибок.
При остановленном Product каталог вернул 16 предложений, карточка сохранила
изображения, бренд, описание и характеристики; Product восстановлен и готов.
Сняты legacy file.updated.v1 bindings Store/Cart и пять пустых очередей Media/File/
Product File-events; удаление очередей защищено --if-empty и --if-unused. Посторонние
очереди и сообщения не очищались. Immutable Order trigger после миграции активен.


Финальная проверка также выявила старый дефект Admin Service Worker: CacheFirst
принимал opaque CDN responses (status 0), сохраняя неудачные загрузки во время
остановки origin. Default image matcher ограничен sameOrigin и status 200;
CDN использует обычный HTTP cache и больше не читает прежние opaque записи SW.
Добавлены 3 регрессионных теста; пройдены 42 unit-теста фичи, 5 Vite/Workbox
integration и typecheck. Исправление доставляется обычным Admin UI CI/CD.
