# Изображения корзины и снимка заказа

Статус: исторический отчёт о выпуске 2026-12-21. Архитектура ниже заменена 2026-12-31 с миграцией dev 2027-01-01: File-проекция и файловые события удалены. Текущий контракт — backend/service/sellgar.file.service/docs/unified-file-service.md. Старый smoke удалён; актуальные проверки — Product/Store/Cart/Order PostgreSQL suites.

## Согласованный scope

Полноценная реляционная Image projection в Cart, независимые владельцы File/Product,
CDN-путь в JSONB Order, фото в CartModule и существующей мини-корзине. Пользователь
разрешил необходимый deployment для проверки целевого механизма. Все публикации —
в development. Kit, framework и предшествующие локальные правки checkout не входят
в этот выпуск; они сохранены.

## Итоговый механизм

- File владеет метаданными, версией и событием `file.updated.v1`. File и outbox
  сохраняются одной транзакцией. Snapshot API возвращает публичные metadata;
  storageKey не выходит в Cart. Общая outbox-библиотека подключена submodule.
  Существующее событие `file_srv.file.create` для Product сохраняет свой контракт.
- Product код не менялся. Он владеет вариантами и связями UUID изображений,
  без специальных полей, imageVersion и поведения для Cart.
- Cart хранит `image_snapshot` и `variant_image_snapshot`: две FK, составной PK,
  sort_order. Inbox, проверка версий, recovery и существующий Cart outbox обеспечивают
  применение File/Product событий и восстановление зависимостей от владельцев.
  Consumers подключаются до запуска bootstrap/recovery.
- Обычный Cart API возвращает `image: {uuid,fileName}|null`. Плоского imageUuid
  в позиции покупательской корзины нет. Client Gateway и frontend требуют поле
  image: null означает отсутствие фото, отсутствующее поле — ошибку контракта.
- Административный `cart.admin.getByUuid` сохраняет вычисляемый imageUuid своей
  read-модели из image.uuid. Это сохраняет действующий контракт Admin Gateway/UI,
  без старой колонки или другого источника данных. Проверено реальным RPC.
- Preview получает CDN-путь `/images/<uuid>` из той же relation. Order сохраняет
  переданный путь в неизменяемом JSONB. Старые JSONB не изменяются; путь из imageUuid
  при чтении не достраивается, обращений к текущему каталогу нет.
- Frontend разрешает URL через Config.getImageUrl. CDN адресуется UUID; fileName —
  имя исходного файла, а не сегмент CDN. HTTP и socket читают только image.
  CartModule использует существующий design Image, 80 × 80 и 64 × 64 на mobile.
  Null и ошибка загрузки показываются штатной иконкой.

## Что удалено

Fallback frontend на старый imageUuid, необязательность нового Cart контракта,
лишний mapper, постороннее форматирование Order integration test. Временный локальный
HTTP-only bootstrap Gateway и заимствованный env удалены, неиспользуемый RabbitMQ
port-forward остановлен. Никаких изменений общего Checkbox/SelectOption/Divider,
kit или framework в этой задаче нет.

## Проверки

- Backend: File 22; Cart 50 unit + 55 PostgreSQL integration; Order 60 unit + 51
  PostgreSQL integration; Client Gateway 112. Всего 350 tests. После финальной
  чистки повторены Cart integration, Gateway и Order integration.
- Frontend: 36 локальных файлов test:storefront, typecheck, целевой eslint/Prettier,
  production build в отдельном каталоге. В CI проверены опубликованные исходники
  с записанными gitlinks библиотек. Generated next-env восстановлен, временный
  каталог сборки удалён.
- Изолированный File → RabbitMQ → Cart smoke проверил outbox/inbox, полные FK
  relations, preview, замороженный Order snapshot, duplicate delivery и перезапуски
  publisher/consumer. Исторический сценарий File → Cart выведен вместе с этим протоколом.
- Резервные копии dev File/Cart успешно восстановлены в отдельном PostgreSQL;
  обе новые миграции прошли на копиях. Тестовый PostgreSQL после проверки удалён.
  Исходные dump и свежий cutover backup сохранены вне Git в приватном каталоге.
- На dev VM: 29 Image и 29 variant–image relations. Метаданные всех 29 изображений
  точно совпадают с File; source_version > 0, две FK действуют, старая колонка
  variant_snapshot.image_uuid отсутствует. Bootstrap выполнил сам Cart;
  ручного наполнения проекции SQL не было.
- Все 3 строки пользовательских корзин целиком совпадают с cutover-снимком,
  общее количество 4. Проверка повторена после UI и read-only RPC preview.
  Заказы не создавались и не подтверждались.
- Реальный VM RPC подтвердил канонический Cart API, административный read contract
  и CDN-пути preview для двух выбранных позиций без записи заказа.
- Browser localhost:3100/cart: обе фотографии загрузились, desktop/mobile 390,
  ширина строк равна scrollWidth. Мини-корзина загрузила фото 48 × 48.
  Выбор 1/2 позиций даёт 2990/5980, исходный выбор восстановлен. Переходы
  Каталог → мини-корзина → модуль Cart прошли с действующей сессией через VM API.
- Dev Gateway разрешает точный origin http://localhost:3100; credentials preflight
  прошёл, посторонний origin не разрешён. Secure cookies и SessionGuard сохранены.
- HTTPS dev root, storefront /healthz и client /api/client/health — 200.
  Source SHA, image digest и readiness всех пяти релизов совпали с успешными CI.

## Опубликованные версии

| Репозиторий | Source | CI |
| --- | --- | --- |
| `sellgar.file.service` | [7713423](https://github.com/sellgar/sellgar.file.service/commit/77134233fe4e498f2b8eb5923f35d69b2ce8615f) | [Success](https://github.com/sellgar/sellgar.file.service/actions/runs/50768001334) |
| `sellgar.cart.service` | [d8e1334](https://github.com/sellgar/sellgar.cart.service/commit/d8e13343d7bc076d8cb89d96c0eccbf4960f76cd) | [Success](https://github.com/sellgar/sellgar.cart.service/actions/runs/50770406648) |
| `sellgar.order.service` | [a1b5bfd](https://github.com/sellgar/sellgar.order.service/commit/a1b5bfd627f34a3d3125cbfa36957e96b99e636b) | [Success](https://github.com/sellgar/sellgar.order.service/actions/runs/50768164924) |
| `sellgar.client.gateway` | [018d8e6](https://github.com/sellgar/sellgar.client.gateway/commit/018d8e6109dd194b26652a2756c5dc703481b3b9) | [Success](https://github.com/sellgar/sellgar.client.gateway/actions/runs/50771696626) |
| `sellgar.ui.desktop` | [8a72c75](https://github.com/sellgar/sellgar.ui.desktop/commit/8a72c759078bc3ca5747f2bde39ba5b5aac582b8) | [Success](https://github.com/sellgar/sellgar.ui.desktop/actions/runs/50771134386) |

File/Order обновлены перед Cart. Старый Cart остановлен до несовместимой миграции;
старый Client Gateway остановлен на время переключения, чтобы сохранить новые
уведомления File в очереди. Итоговые Deployment готовы 1/1, все CI завершены Success.

## Локальный runtime и состояние Git

Next на 3100 продолжает работать тем же процессом. Порт 4031 обслуживает обычный
port-forward к service/client-gateway, user unit sellgar-storefront-client-tunnel
с автоматическим перезапуском; локального HTTP Gateway больше нет. Штатные dev
systemd-туннели не изменены. Browser оставлен в корзине, viewport восстановлен.

Целевые backend/frontend commits опубликованы; backend repos чистые. В Desktop
остались только предшествовавшие локальные checkout/kit правки. Workspace gitlinks
и agent-документация не коммитились и не публиковались, как и прочие изменения
в workspace. Prod не затрагивался.

## Follow-up: изображения в составе заказа (2026-12-21)

- Запрос: «доработай» после согласования вывода сохранённого imagePath.
- Scope: только Desktop development: OrderItemEntity, OrderGateway, разрешение сохранённого пути в Config и общий @page/order/OrderItems. Общие kit/design компоненты, backend и снимки заказов не изменяются.
- Evidence: у NQ8P-J516 обе позиции имеют imagePath в JSONB; у H36E-K731 поле отсутствует. Frontend Entity отбрасывает imagePath, список текстовый.
- Acceptance: новый заказ показывает фото на checkout и странице заказа; старый снимок без пути показывает заглушку без чтения Cart/Product и без imageUuid fallback. URL готовится до SSR-сериализации; размеры 80/64 и отсутствие горизонтального переполнения.
- Проверки: тесты доменного адаптера (чтение/команды/персональные ссылки, отсутствующий/null/невалидный путь), storefront tests, typecheck, scoped lint/format, браузер desktop/mobile. Существующие незакоммиченные изменения checkout/kit сохраняются.

### Follow-up closeout

- Выполнено локально в Desktop development: nullable imagePath сохраняется на входе, OrderGateway готовит imageUrl для всех восьми операций; Config поддерживает сохранённый путь, общий OrderItems использует существующие Image/ImageLineIcon и размеры 80/64. Данные JSONB и backend не изменялись.
- Старые снимки без imagePath нормализуются в null и показывают заглушку даже при наличии imageUuid. Внешний imageUrl из ответа перезаписывается вычисленным значением. Неканонические пути отклоняются до формирования URL.
- 37 storefront test files прошли; новый order-images.test.ts проверяет восемь ответов, отсутствие лишних Cart/Product запросов, null/отсутствующий/невалидный путь, публичный file endpoint при отсутствии CDN, одинаковый URL серверной и браузерной конфигурации. После исправления типа тестового RuntimeContext повторный targeted test и typecheck прошли.
- Scoped ESLint/Prettier, git diff --check и production build (.next-order-images-check) прошли. Временный build-каталог удалён, next-env.d.ts восстановлен к исходным двум импортам.
- Browser: NQ8P-J516 checkout и /orders — обе картинки загружены на desktop и 390px mobile, размеры 80/64, списки без горизонтального переполнения. H36E-K731 — две заглушки без img. Заказы не подтверждались, оплата не запускалась. Пользовательская вкладка возвращена к NQ8P-J516, viewport сброшен, временная вкладка закрыта.
- Скриншоты: /tmp/sellgar-order-images-desktop.png, /tmp/sellgar-order-images-mobile.png, /tmp/sellgar-order-images-order-mobile.png, /tmp/sellgar-order-images-old-mobile.png. Логи: /tmp/sellgar-order-images-{tests,typecheck,build}.log.
- Новых commits/push/deploy в этом follow-up нет. Исходные checkout/kit правки сохранены; framework development чистый; локальная витрина 3100 остаётся запущенной.

## Follow-up: разделитель выбора корзины (2026-12-21)

- Запрос: визуально отделить «Выбрать доступные товары» от содержимого корзины.
- Scope: только верхняя граница списка `.items` в Cart view, штатные токены border-base-divider/numbers-1. Логика выбора и kit не изменяются.
- Acceptance: разделитель по ширине списка, согласованный с границами товарных строк; проверка desktop/mobile и scoped formatter/diff.
- Результат: добавлен border-top у списка, тот же цвет/толщина, что между товарами, отступ от контрола 16. Проверено в открытой корзине на desktop и 390px: 1px solid rgb(233,234,236), без переполнения. Prettier и diff --check прошли; сравнение с HEAD подтвердило единственное изменение CSS-декларации, остальное форматирование. Скриншоты /tmp/sellgar-cart-divider-{desktop,mobile}.png. Viewport восстановлен, выбор товаров не изменялся.

## Публикация всех локальных изменений, 2026-12-21

- Разрешение пользователя: «запуш все изменения и задеплой».
- Scope: dirty kit (Checkbox/NewSelectList/ExtendedOption и FormattedInput), Desktop checkout/фото/разделитель, gitlinks Admin/Desktop и ранее опубликованных backend, workspace agent docs/scripts. Исключены local env, secrets, generated output, /tmp. Ветки development, framework без изменений.
- Порядок: объединить непересекающиеся изменения двух kit checkouts (резервные копии /tmp/sellgar-publish-20261221), проверить, опубликовать kit, одинаковый SHA в приложениях, проверки/публикация приложений, workspace. Деплой только штатным CI, затем проверка revision/digest/readiness и smoke.

### Опубликованные commits

- UI kit: `13b6709a0071d9592cd704c78b53490ffa01bb33` — Checkbox FSM/NewSelectList/ExtendedOption и SSR FormattedInput объединены из двух checkouts. Сохранённые файлы Desktop сверены с опубликованной версией после нормализации Prettier; временный stash удалён только после полной сверки.
- Admin: `fbe04f6c0cd96e6c460b99b4718f85664b0ebd83` — одинаковый kit gitlink. [CI Admin](https://github.com/sellgar/sellgar.ui.admin/actions/runs/50787860290).
- Desktop: `8ffa346bf006fc198b14ea46a97bfbaa9fe47d65` — все локальные доработки checkout/receiving, фото Order и разделитель Cart, одинаковый kit gitlink. [CI Storefront](https://github.com/sellgar/sellgar.ui.desktop/actions/runs/50788186956).
- Source checks перед публикацией: kit TypeScript и 6+8 reducer tests; Admin 94 files/528 tests и production build; Desktop 37 test files, typecheck, scoped ESLint/Prettier и production build с отдельным NEXT_BUILD_DIST_DIR. Generated next-env восстановлен, временный build удалён. Smoke script проверен node --check; локальные Markdown-ссылки проверены.
- Git refs File/Cart/Order/Client Gateway совпадают с опубликованными origin/development и развёрнутыми версиями из раздела выше. Framework в обоих приложениях development `70ee6ed2dad41b123910e09acdc7781c4a324915`, без изменений. Все вложенные repositories чистые.
- Admin CI Success: source `fbe04f6c0cd96e6c460b99b4718f85664b0ebd83`, image `ghcr.io/sellgar/sellgar.ui.admin@sha256:8c8a0e2bbb931512848e2b11bf9cc66594f87fa381f748ae625d78620a3f91dd`. Deployment revision и imageID готового pod совпали с CI; generation observed, ready/updated/total replicas 1. Публичные /, /healthz, /api/admin/health — HTTP 200.
- Storefront CI Success: source `8ffa346bf006fc198b14ea46a97bfbaa9fe47d65`, image `ghcr.io/sellgar/sellgar.ui.desktop@sha256:ab366d632bc767472f0d90a0de1c73b6d51a62ebe2a25a280723d70c30ea0a95`. Deployment revision и imageID готового pod совпали с CI, generation observed, ready/updated/total replicas 1.
- Финальная сверка: Admin/Storefront и File/Cart/Order/Client Gateway работают на ожидаемых опубликованных commits, по одной готовой реплике. HTTPS dev storefront /, /healthz, /api/client/health и Admin /healthz, /api/admin/health — HTTP 200. Локальные localhost:3100/healthz и localhost:3000/api/admin/health — 200, процессы сохранены.
- Browser smoke опубликованной витрины: защищённая /cart перенаправляет anonymous на вход; публичный каталог открывается через штатную SPA-навигацию и выводит товары. Проверка авторизованной корзины на удалённом origin не выполнялась (нет сессии); она проверена локально на тех же dev backend. Авторизация, подтверждение заказов и оплата в этом rollout не выполнялись. Снимки /tmp/sellgar-publish-storefront-{ci,live}.png, структурное evidence /tmp/sellgar-publish-20261221/verified-releases.json. Временные browser tabs закрыты, пользовательская корзина сохранена.
