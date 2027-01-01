# Матрица Команд Разработки

Этот файл фиксирует повторяющиеся команды по submodule-репозиториям, чтобы не восстанавливать их заново в каждой Codex-сессии.

## Workspace

```bash
./agent/scripts/status-all.sh
./agent/scripts/submodules-sync-master.sh
./agent/scripts/health-check.sh full
git status --short --branch
git submodule status
```

## Backend

### Admin Gateway

Рабочая директория:

```bash
cd backend/gateway/sellgar.admin.gateway/code
```

Команды:

```bash
yarn build:admin_gw
yarn start:admin_gw.dev
```

Ожидаемый локальный порт: `4020`.

### Client Gateway

Рабочая директория:

```bash
cd backend/gateway/sellgar.client.gateway/code
```

Команды:

```bash
yarn build
yarn start:dev
```

Ожидаемый локальный порт: `4030`. Минимальный health endpoint:
`GET http://localhost:4030/health`.

### Socket Gateway

Рабочая директория:

```bash
cd backend/gateway/sellgar.socket.gateway/code
```

Команды:

```bash
yarn build
yarn test --runInBand
yarn start:dev
```

Ожидаемый локальный порт: `4040`. Минимальный health endpoint:
`GET http://localhost:4040/health`. Runtime socket/RMQ smoke требует запущенный
RabbitMQ, валидный short-lived socket ticket и подключение к namespace
`/realtime` только через WebSocket transport.

### Identity Service

Рабочая директория:

```bash
cd backend/service/sellgar.identity.service/code
```

Команды:

```bash
yarn build:identity_srv
yarn test
yarn start:identity_srv.dev
```

Доменные команды принимаются через RabbitMQ. Внутренний `GET /health` на `PORT`
(default 8080) проверяет PostgreSQL и RMQ consumer. В Kubernetes нет внешнего Ingress.
Runtime smoke также проверяет гостевую сессию через Client gateway.

### OTP Service

Рабочая директория: `backend/service/sellgar.otp.service/code`.

```bash
yarn install --immutable
yarn format:check
yarn test --runInBand
yarn build
yarn migration:run
yarn start:prod
```

Только RMQ `otp.issue` / `otp.verify`; внутренний `GET /health` на `PORT`
(default 8080) проверяет БД и command consumer. Внешнего Ingress нет.
Интеграции запускаются только с изолированными PostgreSQL/RabbitMQ:
`OTP_INTEGRATION=true OTP_RMQ_INTEGRATION=true yarn test:integration`.
Конфигурация и контракт — README сервиса, rollout — infrastructure `docs/otp-service.md`.
Доставка SMS/email отложена, исходный код в ответах/логах отсутствует.

### Product Service

Рабочая директория:

```bash
cd backend/service/sellgar.product.service/code
```

Команды:

```bash
yarn build:product_srv
yarn workspace @service/product test --runInBand
yarn dev:product_srv
```

Доменные команды принимаются через RMQ. Внутренний `GET /health` на `PORT`
(default 8080) проверяет PostgreSQL и оба consumer (commands/events); в Kubernetes
внешнего Ingress нет. Для product changes нужен сценарий с variants/images
через admin UI/gateway либо production-image smoke на временных БД и broker.

### Store Service

Рабочая директория:

```bash
cd backend/service/sellgar.store.service/code
```

Команды:

```bash
yarn build
yarn start:dev
```

Store владеет ассортиментом, категориями, учётными записями, ценами и остатками.
Команды/события идут через RMQ; внутренний `/health` на `PORT` (default 8080)
проверяет PostgreSQL и оба consumer. Проверки: `yarn test --runInBand`,
`yarn test:integration`; в Kubernetes Ingress нет. Внутренние RMQ-команды резервов
реализованы в Store; Order/Cart, публичный Client gateway и экраны оформления
проверены локально; Payment — тестовая интеграция. Контракт —
`backend/service/sellgar.store.service/docs/reservations.md`.

### Cart Service

Рабочая директория: `backend/service/sellgar.cart.service/code`.

```bash
yarn migration:run
yarn build
yarn test --runInBand
yarn test:integration
yarn test:smoke
yarn start:dev
```

Доменные команды: `cart_srv.command.queue`, `cart_srv.event.queue`, health command
`cart.health`; внутренний `/health` на 8080 проверяет PostgreSQL и оба consumer. Отдельная PostgreSQL база `cart_srv`.
Bootstrap читает Store/Product/Shop, проекции обновляются событиями владельцев.
Integration/smoke создают только собственные случайные схемы; smoke также
использует изолированные очереди/exchange. Детали команд, доверенного ownerUuid
и оставшихся интеграций: [Cart README](../../backend/service/sellgar.cart.service/README.md).

### Order Service

Рабочая директория: `backend/service/sellgar.order.service/code`.

```bash
yarn build
yarn test --runInBand
yarn test:integration
```

Integration создаёт случайную схему. Credentials берутся из environment или файла,
явно указанного в `ORDER_TEST_ENV_FILE`; тестовая схема не является рабочей схемой.
Для рабочего запуска необходим собственный `.env` по `.env.example` и миграции
собственной базы Order. Публичный checkout API находится в Client gateway;
Payment работает через тестовый адаптер, без банковских операций.

После сборки Cart/Store/Order/Payment из workspace root:

```bash
node agent/scripts/smoke-order-checkout.cjs
```

Smoke использует четыре случайные схемы и отдельные RabbitMQ queues/exchange. Проверяет
реальные Cart prepare, Store reserve, Order ready и применение Cart события через
общий outbox. Только неизменяемые исходные Product/Shop snapshots задаются fixtures.
При отказе Store выбранная строка остаётся в Cart; при ready-expiry резерв
освобождается без списания quantity. Все тестовые ресурсы удаляются.
Также проверяет order.pay → Payment test → payment.succeeded → Order paid через
настоящий outbox. Processing не истекает, после оплаты резерв остаётся.
Код первого этапа описан в Order `docs/checkout.md`. Этот изолированный smoke не
меняет рабочие схемы. Первый dev rollout выполнен 2026-11-28; версии, CI и runtime
проверки — `infrastructure/sellgar.infrastructure/docs/checkout-services.md`.

Deploy artifacts Order/Payment описаны в их `docs/deployment.md`. После сборки
обоих Docker targets `application`/`migration` с тегами `sellgar-<service>-deploy:<target>`:

```bash
node agent/scripts/smoke-checkout-images.cjs
```

Проверка использует новые временные PostgreSQL/RabbitMQ containers в private
Docker network, без host ports и рабочих volumes: миграции от non-superuser дважды,
non-root/read-only startup, production dependencies, `/health=200`, затем 503
после остановки брокера. Временные containers/volumes/network удаляются.
Для первого rollout дополнительно требуется инфраструктурный порядок из
`infrastructure/sellgar.infrastructure/docs/checkout-services.md`.

### Shop Service

Рабочая директория:

```bash
cd backend/service/sellgar.shop.service/code
```

Команды:

```bash
yarn build
yarn test --runInBand
yarn start:shop_srv.dev
```

Shop владеет магазинами, контактами, адресами и outbox. Доменные команды — RMQ:
`shop.getAll`, `shop.getByUuid`, `shop.create`, `shop.update`. Внутренний
`GET /health` на PORT (default 8080) проверяет PostgreSQL и RMQ consumer.
В Kubernetes внешний Ingress не создаётся.

Проверка UUID адресов в отдельной случайной схеме из `code/`:

```bash
SHOP_TEST_ENV_FILE=../../sellgar.cart.service/code/.env yarn test --config test/jest-integration.json --runInBand
```

После сборок Shop, Fulfillment и Admin Gateway из workspace root:

```bash
node agent/scripts/smoke-shop-address-identity.cjs
```

Проверка использует свои схемы и RabbitMQ exchange/queues, затем удаляет их. Рабочие данные
не изменяются. Альтернативный env-файл подключения — `SHOP_TEST_ENV_FILE`.

### Fulfillment Service

Рабочая директория: `backend/service/sellgar.fulfillment.service/code`.

```bash
node .yarn/releases/yarn-4.18.0.cjs build
node .yarn/releases/yarn-4.18.0.cjs test --runInBand
FULFILLMENT_TEST_ENV_FILE=../../sellgar.cart.service/code/.env node .yarn/releases/yarn-4.18.0.cjs test:integration
node .yarn/releases/yarn-4.18.0.cjs format:check
```

Реализованы справочники, настройки магазинов и проекция Shop. HTTP `/health`
проверяет PostgreSQL и command/event consumers; публичного Ingress у сервиса нет.
Административный HTTP-контракт — `/v1/fulfillment` в Admin Gateway; отдельный
справочники способов/ПВЗ и подключения магазина доступны в Admin UI; исполнение
и подключение checkout к этим справочникам остаются отдельной незавершённой частью.

Из корня сервиса собираются Docker targets `tests`, `application`, `migration`.
После сборки `sellgar-fulfillment-deploy:application` и `:migration` из workspace root:

```bash
node agent/scripts/smoke-checkout-images.cjs fulfillment
node agent/scripts/smoke-shop-address-identity.cjs
```

Первый smoke использует приватную Docker-сеть и новые контейнеры без рабочих volumes;
второй — свои PostgreSQL-схемы и RabbitMQ queues. Dev-доставка и фактический результат:
`infrastructure/sellgar.infrastructure/docs/fulfillment-service.md`.

### File Service

Рабочая директория:

```bash
cd backend/service/sellgar.file.service/code
```

Команды:

```bash
yarn build:file_srv
yarn start:file_srv.dev
```

Ожидаемый локальный порт: `5040`; Kubernetes использует 8080.

### S3 и CDN объединённого File

Из `backend/service/sellgar.file.service/code`:

```bash
docker compose -p sellgarmediaservice up -d
```

Compose переиспользует существующие external volumes; не удалять их и не выполнять down -v.
MINIO_* нужны процессу File. Порты: File `5040`, MinIO `9000/9001`, CDN `8088`.
Отдельный Media на `5050` в новом локальном контуре не запускается. Media выведен из dev-доставки; его values фиксируют replicas=0 и отключённый ingress.
Контракт перехода и проверки:
`backend/service/sellgar.file.service/docs/unified-file-service.md`.

## Frontend

### Admin UI

Рабочая директория:

```bash
cd frontend/sellgar.ui.admin/code
```

Команды:

```bash
yarn build:admin_ui
yarn dev:admin_ui
```

Ожидаемый локальный URL: `http://localhost:3000`.

Для локального UI с backend тестовой ВМ используйте существующий доступ из `local-k3s.md`.
В отдельном процессе (переменная VM_STATE задаётся локальным контрактом ВМ):

```bash
"$VM_STATE/bin/kubectl" --kubeconfig "$VM_STATE/kubeconfig" -n sellgar-dev port-forward --address 127.0.0.1 service/admin-gateway 4021:8080
```

Из Yarn root админки:

```bash
ADMIN_GATEWAY_URL=http://127.0.0.1:4021 \
ADMIN_SOCKET_GATEWAY_TARGET=https://dev.sellgar.ru \
ADMIN_CDN_IMAGES_URL=https://cdn.dev.sellgar.ru/images \
yarn dev:admin_ui
```

Vite применяет socket/CDN overrides только в serve и проксирует WebSocket через
тот же origin. Production ConfigMap не меняется, TLS не отключается.
У localhost отдельная браузерная сессия. После rollout gateway port-forward
может завершиться из-за смены pod: сначала проверьте процесс, затем перезапустите
его и убедитесь в 200 на `/api/admin/health` локального UI.

Для продолжительной локальной работы watcher можно держать в transient user service,
чтобы его жизненный цикл не зависел от терминальной сессии агента. Сначала проверьте
`systemctl --user status sellgar-admin-ui-dev.service` и health: не запускайте второй
watcher на занятом порту. В текущем окружении уже установленный
`sellgar-admin-gateway-tunnel.service` использует **4020**, отдельный ручной туннель
выше — **4021**; выбирайте реально проверенный endpoint.

Из корня workspace (для существующего туннеля 4020):

```bash
systemd-run --user --collect --unit=sellgar-admin-ui-dev \
  --description='Sellgar local Admin UI watcher' \
  --working-directory="$PWD/frontend/sellgar.ui.admin/code" \
  --property=Restart=on-failure --property=RestartSec=3s \
  --setenv=ADMIN_GATEWAY_URL=http://127.0.0.1:4020 \
  --setenv=ADMIN_SOCKET_GATEWAY_TARGET=https://dev.sellgar.ru \
  --setenv=ADMIN_CDN_IMAGES_URL=https://cdn.dev.sellgar.ru/images \
  /usr/bin/yarn dev:admin_ui
```

Readiness: `/shops`, `/@vite/client`, `/api/admin/health` на localhost:3000 — 200.
Логи: `journalctl --user -u sellgar-admin-ui-dev.service`.
Явная остановка по запросу пользователя: `systemctl --user stop sellgar-admin-ui-dev.service`.
Это transient service текущей пользовательской сессии, не новый boot-autostart.

### UI Kit

Рабочая директория:

```bash
cd frontend/sellgar.ui.admin/code/library/sellgar.kit.ui
```

Команды зависят от package scripts. Перед запуском проверь:

```bash
yarn run
```

### Desktop UI

Рабочая директория:

```bash
cd frontend/sellgar.ui.desktop/code
```

Команды зависят от package scripts. Перед запуском проверь локальный `package.json`.

Для витрины с реальными сервисами dev VM используется штатный tunnel Client gateway
на 4030 из `sellgar-dev-tunnels.target`:

```bash
CLIENT_GATEWAY_URL=http://127.0.0.1:4030 \
PUBLIC_CLIENT_GATEWAY_URL=http://localhost:4030 \
PUBLIC_SOCKET_GATEWAY_URL=https://dev.sellgar.ru \
PUBLIC_CDN_IMAGES_URL=https://cdn.dev.sellgar.ru/images \
yarn dev:desktop_ui
```

Dev Gateway разрешает точный CORS origin `http://localhost:3100` с credentials;
secure cookies и проверка сессии сохраняются. Readiness: localhost:3100/cart
для авторизованного покупателя, новый `image` relation и загрузка фото с CDN.

В работающем запуске 2026-12-21 сохранён порт API 4031, чтобы оставить Next
на 3100 без перезапуска. `sellgar-storefront-client-tunnel.service` — user transient
unit с Restart=always, выполняющий обычный kubectl port-forward
service/client-gateway `4031:8080`. `CLIENT_GATEWAY_URL` и публичный URL у этого
процесса указывают на 4031. Отдельный локальный HTTP bootstrap Gateway удалён.
Перед запуском изолированного checkout smoke с `--browser` учитывай, что он
тоже использует 4031; не останавливай действующий пользовательский процесс вслепую.

## Mobile Shop

Рабочая директория:

```bash
cd frontend/sellgar.mobile.shop
```

```bash
yarn install
yarn workspace @client/mobile typecheck
yarn dev:mobile
yarn android:mobile
```

Для других mobile repositories перед запуском проверь локальный `AGENTS.md` и
`package.json`.

## Cross-Repo Проверки

Для contract changes между service/gateway/frontend:

```bash
./agent/scripts/status-all.sh
./agent/scripts/health-check.sh backend
./agent/scripts/health-check.sh frontend
```

Если automated test не покрывает behavior, в финальном ответе указывай manual/browser smoke: URL, шаги, результат и residual risk.

## Полный smoke клиентской корзины и приватных сокетов

После сборки Identity, Cart, Client Gateway и Socket Gateway из workspace:

```bash
node agent/scripts/smoke-client-cart-socket.cjs
```

Нужны установленные зависимости четырех backend repositories и socket.io-client
из admin frontend, локальные PostgreSQL/RabbitMQ и работающие Shop/Product/Store.
Проверка использует случайные схемы, пользователей и очереди, читает исходные
товары без изменений; проверяет login/renew/logout, HTTP Cart, private live/replay,
ACK, несколько сессий аккаунта и изоляцию владельцев. Ресурсы удаляются после smoke.

## Checkout frontend / gateway

Для полного изолированного HTTP smoke сначала собрать Store, Cart, Order, Payment и
оба gateway (Client и Admin). Затем из workspace: `node agent/scripts/smoke-order-checkout.cjs`.
Используются случайные схемы и private broker queues; рабочие таблицы не меняются.
Identity ограничен session fixture; commerce-сервисы и HTTP Order/Cart gateway настоящие.
Профиль также проверяет Admin SessionAuthGuard, отмену, корректировку состава,
исполнение, возврат денег и отдельную приёмку на склад. Order worker в fixture
выключен: harness сам вызывает checkout и management processors.

Для ручной проверки экранов добавить `--browser`: временный BFF слушает 127.0.0.1:4031.
Admin BFF слушает 127.0.0.1:4032; Admin watcher — с
`ADMIN_GATEWAY_URL=http://127.0.0.1:4032` на отдельном порту. Для входа в этот
изолированный профиль используются только fixture-значения `manager@example.org` / `test`;
обычная Identity и её пользователи не затрагиваются.

Watcher Desktop запускать с CLIENT_GATEWAY_URL=http://127.0.0.1:4031 и
PUBLIC_CLIENT_GATEWAY_URL=http://localhost:4031. В stdin smoke доступны `fail`, `succeed`,
`stop`; первые две команды отправляют результат только во внутренний test Payment.
`stop` удаляет временные ресурсы. Это контур checkout, а не полноценная витрина:
каталог и Socket gateway к этой fixture не подключены. Логику quantities/socket проверяют
существующие widget tests и отдельный cart/socket smoke.

Если прежний checkout-стенд нужно сохранить, `--admin-browser` поднимает новый
Client BFF на 4033 и Admin BFF на 4032. Desktop watcher на 3101 использует
`NEXT_DEV_DIST_DIR=.next/order-management-preview`, чтобы отделить cache/lock
от существующего watcher. Персональная ссылка preview хранится только во временном
файле с правами 0600, удаляемом вместе с этим новым стендом; её не выводят в логи.

На рабочем компьютере запускать тяжёлые проверки последовательно. Для storefront unit
использовать Node `--test-concurrency=1` перед glob-аргументами существующего test:storefront.
Production build проверен в user systemd scope с MemoryMax=3G, MemorySwapMax=256M и
NODE_OPTIONS=--max-old-space-size=1024. Это лимит всей группы процессов, а не только heap Node.
