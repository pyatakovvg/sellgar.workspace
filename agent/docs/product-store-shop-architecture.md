# Product, Shop, Store Architecture

> Уточнение 2026-10-12: учет внутри связи Store–Variant заменен учетными записями
> с индивидуальным артикулом, коллекцией текстовых уточнений и собственными
> остатками. Старые описания offer_inventory и offerUuid для складских команд
> ниже относятся к предыдущей модели. Принятые решения: [RFC конструктора](rfc-product-constructor.md);
> текущие таблицы, API и миграции: [Store README](../../backend/service/sellgar.store.service/README.md).
> Каталог Store теперь потребляет из product_srv (события schemaVersion=3).
> По согласованию bootstrap Store использует один Nest-контекст и две RMQ-очереди,
> без HTTP listen; inbox/outbox остаются транзакционными.

- Статус: draft
- Назначение: целевая модель разделения `sellgar.product.service`, `sellgar.shop.service` и
  `sellgar.store.service`.
- Область: каталог, магазины, коммерческие предложения, цены, остатки, синхронизация между БД.

## Решение

`product_srv`, `shop_srv` и `store_srv` имеют отдельные базы данных и отдельные подключения.
Между базами нет SQL foreign keys. Межсервисные ссылки хранятся как UUID внешнего агрегата и
проверяются через сервисный контракт, события, snapshots и reconciliation.

Сервисы-владельцы:

| Сервис | Владеет | Не владеет |
|---|---|---|
| `product_srv` | catalog product, variant, brand, category, property, unit, image projection | price, stock, reservation, shop, cart, order |
| `shop_srv` | shop/channel, shop settings, shop lifecycle | product catalog, offers, prices, stock, cart, order |
| `store_srv` | store product, offer, price history, inventory, reservation | catalog authoring, shop settings, cart, order |

## Основание

Используем распространенный микросервисный набор паттернов:

- Database per service: сервис владеет своими таблицами, другие сервисы не читают их напрямую.
- Service of record: у каждого агрегата один источник истины.
- CQRS/materialized view: сервис может держать локальную read-model внешних данных.
- Transactional outbox: событие пишется в той же транзакции, что и изменение агрегата.
- Idempotent consumer/inbox: повторная доставка сообщения не должна менять результат.
- Saga: checkout/order/payment/inventory не являются одной распределенной SQL-транзакцией.

Базовые ссылки:

- Microsoft, microservices data considerations:
  https://learn.microsoft.com/en-us/azure/architecture/microservices/design/data-considerations
- Microsoft, CQRS pattern:
  https://learn.microsoft.com/en-us/azure/architecture/patterns/cqrs
- AWS, transactional outbox:
  https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html
- AWS, saga:
  https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/saga.html
- RabbitMQ, acknowledgements and confirms:
  https://www.rabbitmq.com/docs/confirms
- Stripe, idempotent requests:
  https://docs.stripe.com/api/idempotent_requests

## Product Service

`product_srv` - источник истины для каталога. Товар и варианты здесь описывают структуру и
конфигурацию товара, но не факт продажи.

Целевые таблицы:

```text
product
  uuid pk
  version
  name
  description
  brand_uuid
  category_uuid
  status
  created_at
  updated_at

variant
  uuid pk
  version
  product_uuid fk -> product.uuid
  name
  description
  status
  created_at
  updated_at

product_property
  uuid pk
  product_uuid fk -> product.uuid
  property_uuid fk -> property.uuid
  value
  order

variant_property
  uuid pk
  variant_uuid fk -> variant.uuid
  property_uuid fk -> property.uuid
  value
  order

variant_image
  uuid pk
  variant_uuid fk -> variant.uuid
  image_uuid fk -> image.uuid
  sort_order
  is_primary
  alt

brand
category
property_group
property
unit
image
```

Свойства товара делятся на два уровня:

- `product_property` хранит общие свойства, одинаковые для всех вариантов товара;
- `variant_property` хранит свойства, которые различают варианты;
- один `property_uuid` не может одновременно присутствовать в `product_property` товара и
  `variant_property` любого его варианта. Если свойство отличается по вариантам, оно должно
  храниться только на уровне вариантов.

`currency` для pricing живет в `store_srv` как предзаполненный локальный справочник. Таблица валют
не является частью каталога: catalog product/variant не должен владеть ценой или валютой продажи.

События:

```text
product.created
product.updated
product.disabled
product.deleted
variant.created
variant.updated
variant.disabled
variant.deleted
brand.updated
category.updated
property.updated
image.updated
```

События должны включать:

```text
event_uuid
event_type
aggregate_type
aggregate_uuid
aggregate_version
occurred_at
payload
```

Lifecycle `product`:

- `template` — редактируемый товар-образец. Он доступен только в Admin, не может использоваться
  в `store_srv`, а его копирование создаёт новый независимый `draft` через обычный create flow.
- `draft` — рабочая карточка каталога. Она может быть неполной и не может использоваться в
  `store_srv`.
- `published` — карточка опубликована в каталоге и разрешена для использования в Store. В Admin
  пользовательское название статуса — «В каталоге»; он не означает продажу или показ на витрине.
- `archived` — карточка глобально выведена из использования. Snapshot с этим статусом блокирует
  продажу существующих StoreProduct/Offer, но не удаляет их коммерческие данные и историю.

Разрешённые переходы `product`:

```text
template <-> draft
draft -> published
template | draft | published -> archived
archived -> draft
```

- Копирование `template` не является переходом исходного товара и всегда создаёт новый `draft`.
- `published` на текущем этапе редактируется обычной versioned update-командой; успешное изменение
  сразу публикует integration event. Staged revisions, если понадобятся, проектируются отдельно.
- `ready` не является статусом. Готовность вычисляется из правил валидации и возвращается как
  результат проверки вместе со списком причин.
- Переход в `published` является явным решением пользователя. Backend не блокирует его проверками
  completeness сверх структурной валидации DTO и целостности ссылок. Readiness носит
  рекомендательный характер и не управляет lifecycle автоматически.
- Отсутствие или изменение данных не переводит Product между статусами автоматически.
- `active` и `disabled` не принадлежат lifecycle каталожного товара: коммерческой активностью
  владеет `store_srv`.
- Пользовательское удаление не делает физический `DELETE`, а переводит товар в `archived`,
  увеличивает `version` и публикует событие с новым `status`.
- Физическое удаление допустимо только как отдельный purge/cleanup-процесс вне пользовательского
  lifecycle.
- Consumer применяет `payload.status` как источник истины. Имя события используется только как
  fallback для старых сообщений без явного `status`.
- Product и Variant больше не используют общий `CatalogStatus`. Для Variant вводится отдельный
  `VariantStatus`: `current` и `archived`.
- `current` означает, что Variant входит в текущую структуру Product; он не означает продажу или
  показ на витрине. Разрешены переходы `current <-> archived`.
- Архив Variant глобально блокирует связанные Offers через snapshot-фильтр, не меняя их Store-
  статусы. Восстановление в `current` может снова сделать сохранённые active Offers эффективными,
  поэтому Admin предупреждает пользователя о таком последствии, но не выполняет автоматических
  status transitions.

Версионность update-команд:

- Все самостоятельные изменяемые catalog-сущности имеют `version`.
- Entity ответа обязана отдавать `version`.
- Update DTO обязана принимать текущую `version` как expected version.
- Repository update обязан проверять `version` в транзакции и возвращать `409 Conflict`, если
  запись была изменена другим запросом.
- Gateway и frontend обязаны прокидывать `version` из загруженной entity в update-команду.

Контракт смены статуса:

- Обычные create/update DTO не принимают произвольный `status` вместе с содержимым сущности.
- Каждый самостоятельный aggregate предоставляет versioned-команду `changeStatus` с полями
  `uuid`, `version`, `status`.
- Команда проверяет только существование aggregate, expected version и разрешённость перехода по
  утверждённой матрице. Completeness, цена, inventory и другие вычисляемые условия не выполняют
  автоматический transition и не являются скрытым status guard.
- Смена статуса, увеличение `version` и запись outbox event выполняются в одной транзакции.
- Integration event имеет тип `<aggregate>.status.changed`, а payload содержит как минимум
  `previousStatus`, `status` и поля минимального snapshot этого aggregate.
- Consumers применяют `payload.status`; название события не используется как источник состояния.
- `product.create` создаёт `draft`; перевод в `template` выполняется отдельной `changeStatus`.
- `store_product` и `store_offer` создаются как `disabled` независимо от входного UI state.

## Shop Service

`shop_srv` - источник истины для сведений о магазине: названия, юридических реквизитов,
публичных контактов и адресов.

Целевые таблицы:

```text
shop
  uuid pk
  version
  name
  legal_form -- legal_entity | individual_entrepreneur
  legal_name | entrepreneur_full_name
  inn, kpp, ogrn, ogrnip
  legal_address, actual_location
  email, phone
  created_at
  updated_at

shop_contact
shop_address
  shop_uuid fk -> shop.uuid
```

Магазин сам является продавцом; отдельного seller aggregate нет. У `shop` нет lifecycle и
состояния готовности: запись создаётся и далее редактируется с optimistic version. Обязательные
поля проверяются обычной валидацией входного контракта.

Shop и склад не смешиваются. Настройки фискализации и платежей принадлежат соответствующим
сервисам и в Shop не хранятся.

Домены витрины, способы доставки и документы не входят в Shop. Их владельцы и жизненный цикл
проектируются отдельно при появлении соответствующей задачи.

События:

```text
shop.created
shop.updated
```

## Store Service

`store_srv` - источник истины для продажи каталожных товаров в конкретном магазине.

Базовая терминология:

- `product` - каталожное описание товара. Источник истины: `product_srv`.
- `variant` - конкретная конфигурация товара внутри `product`. Источник истины: `product_srv`.
- `shop` - магазин/витрина/канал продажи. Источник истины: `shop_srv`.
- `store_product` - факт, что конкретный `shop` продает конкретный `product`.
- `store_offer` - продажное предложение конкретного `variant` внутри конкретного
  `store_product`.
- `price_history` - история цены `accounting_record` (решение пользователя 2026-11-21).
- `record_inventory` - текущее состояние остатка и резерва `accounting_record`.
- `inventory_movement` - история причин изменения остатка или резерва учётной записи.

Ключевая формула модели:

```text
Product -> Variant
Shop + Product -> StoreProduct
StoreProduct + Variant -> Offer
Offer -> AccountingRecord
AccountingRecord -> PriceHistory
AccountingRecord -> RecordInventory
AccountingRecord -> InventoryMovement
```

`Offer` не является nullable-добавкой к `variant`. Если вариант еще не продается в магазине, для
него просто нет `offer`. Если `offer` существует, он обязан ссылаться на конкретный `variant`.

Lifecycle `store_product` и `store_offer`:

- `disabled` — сущность настроена, но временно выключена на витрине;
- `active` — сущность включена на витрине, если также выполнены остальные sellability-условия;
- `archived` — сущность убрана из рабочего ассортимента, скрыта из обычных Admin-списков, но её
  цены, остатки, резервы и история сохранены.

Разрешённые переходы Store:

```text
disabled <-> active
disabled | active -> archived
archived -> disabled
```

- Новый `store_product` и новый `store_offer` всегда создаются в `disabled`. Активация выполняется
  отдельным явным действием менеджера.
- Восстановление из `archived` всегда возвращает сущность в `disabled`, но не включает её на
  витрине автоматически.
- Восстановление `store_product` не восстанавливает и не активирует его offers автоматически:
  каждый `store_offer` восстанавливается отдельно в `disabled`.
- Поле `showing` исключается из целевой модели как дубликат статуса. `active` заменяет комбинацию
  прежних `status = active` и `showing = true`; `disabled` заменяет выключенный `showing`.
- `active` не гарантирует возможность покупки: цена, остаток, исходные snapshots и активность
  магазина проверяются отдельно.
- Переход в `active` не требует наличия цены, положительного остатка или active Offers у
  StoreProduct. Это явное решение пользователя; backend проверяет только допустимость перехода,
  optimistic version и существование самой сущности.
- Цена и inventory не управляют lifecycle автоматически. Текущий Store contract сохраняет Offer
  вместе с ценой, а нулевой остаток остаётся отдельным коммерческим состоянием.
- Отключение Shop не меняет Store-статусы автоматически. Уточнение архивирования каталога
  от 2026-11-22: архив Product архивирует его StoreProduct и StoreOffer во всех магазинах;
  архив Variant — соответствующие StoreOffer. Учётки, цены и остатки сохраняются.
- `store_product.disabled` блокирует все его offers; `store_offer.disabled` блокирует только одну
  продаваемую позицию.
- `product_snapshot.status = archived` глобально блокирует продажу независимо от сохранённых
  Store-статусов. Восстановление связанных продаж пока не проектируется; восстановление
  каталога само по себе не снимает архив Store. Контракт: [архивирование](catalog-archive.md).

Условие включения позиции в витрину:

```text
product_snapshot.status = published
AND variant_snapshot.status = current
AND store_product.status = active
AND store_offer.status = active
```

Цена и доступный остаток возвращаются как данные Offer и не изменяют lifecycle. Правила отображения
товара без остатка и будущая работа с периодами действия цен проектируются отдельно от статусов.

Обычные Admin-списки исключают `archived`. Product, StoreProduct и Offer в архиве доступны в
отдельном разделе, где пользователь может просмотреть их и выполнить разрешённое восстановление.

Миграция текущих статусов:

1. В `product_srv` ввести отдельный `ProductStatus`; значение `active` мигрировать в
   `published`, `archived` оставить без изменения, а `disabled` безопасно мигрировать в `draft`
   для последующей ручной проверки и публикации.
2. Default нового Product изменить с `active` на `draft`. `template` назначается только явной
   командой пользователя.
3. Общий `catalog_status_enum` разделить на `ProductStatus` и `VariantStatus`. Variant `active`
   мигрировать в `current`, `archived` оставить, а legacy `disabled` безопасно мигрировать в
   `archived` с возможностью явного восстановления пользователем.
4. В `store_product` и `store_offer`: `archived` оставить; текущий `disabled` оставить; комбинацию
   `active + showing = true` мигрировать в `active`; `active + showing = false` мигрировать в
   `disabled`.
5. После миграции удалить `showing` из Store tables, DTO, entities, gateway contracts и Admin UI.
6. Пересобрать `product_snapshot` событиями или reconciliation так, чтобы Store видел
   `published`, `draft`, `template`, `archived`; команды создания StoreProduct принимают только
   `published`.
7. Публичные Store-запросы заменить с проверки `product_snapshot.status = active` на
   `product_snapshot.status = published` и убрать проверки `showing`.
8. На время rolling migration readers могут принимать старое `active` как alias `published`, но
   writers после cutover обязаны писать только новую модель. Compatibility alias удаляется после
   пересборки snapshots и обновления всех consumers.

## Admin Gateway Read Model

`store_srv` может хранить локальные `shop_snapshot`, `product_snapshot`, `variant_snapshot` только
как внутренний механизм консистентности команд и событий. Эти таблицы не являются публичной
моделью и не должны протекать во frontend.

Для admin frontend публичный `StoreProduct` собирается в `sellgar.admin.gateway`:

- коммерческие поля `store_product`, `store_offer`, `price_history`, `offer_inventory` берутся из
  `store_srv`;
- `shop` берется из `shop_srv`;
- `product`, `product.properties`, `brand`, `category`, `variant`, `variant.properties`, `variant.images` берутся из
  `product_srv`;
- `inventory.available` вычисляется как `quantity - reserved`;
- `product.images` не существует в текущем catalog contract и не должно появляться в BFF-модели.
  Изображения принадлежат варианту: `offer.variant.images`.

HTTP и realtime обязаны использовать один путь сборки admin read model:

```text
domain service outbox event
  -> sellgar.admin.gateway read-model adapter/composer
  -> realtime.delivery.requested.v1
  -> sellgar.socket.gateway
  -> admin frontend
```

- `sellgar.admin.gateway` валидирует доменный envelope и payload, собирает тот же
  admin-facing Entity contract, который возвращает HTTP, и только затем
  публикует `realtime.delivery.requested.v1`;
- исходный `eventUuid` сохраняется при преобразовании, чтобы повтор после сбоя
  между publish и ACK дедуплицировался в Socket Gateway;
- `sellgar.socket.gateway` не принимает `product.updated`,
  `store.product.updated` и другие доменные envelopes напрямую, не знает
  snapshots и не собирает read model;
- frontend realtime provider получает готовую Entity в payload, валидирует её
  через `class-transformer`/`class-validator` и не выполняет компенсирующий HTTP
  запрос;
- новый тип realtime-события добавляется через adapter владельца клиентской read
  model и общий delivery contract, а не отдельным transport path в Socket
  Gateway или frontend.

Целевая форма JSON для frontend:

```json
{
  "uuid": "store-product-uuid",
  "version": 4,
  "status": "active",
  "article": "TSHIRT-BASE",
  "createdAt": "2026-06-28T16:10:00.000Z",
  "updatedAt": "2026-06-28T16:20:00.000Z",
  "shop": {
    "uuid": "shop-uuid",
    "name": "Основной магазин",
    "status": "active",
    "createdAt": "2026-06-28T10:00:00.000Z",
    "updatedAt": "2026-06-28T10:30:00.000Z"
  },
  "product": {
    "uuid": "product-uuid",
    "name": "Футболка базовая",
    "status": "published",
    "brand": {
      "uuid": "brand-uuid",
      "name": "Sellgar",
      "createdAt": "2026-06-28T10:00:00.000Z",
      "updatedAt": "2026-06-28T10:30:00.000Z"
    },
    "category": {
      "uuid": "category-uuid",
      "name": "Одежда",
      "createdAt": "2026-06-28T10:00:00.000Z",
      "updatedAt": "2026-06-28T10:30:00.000Z"
    },
    "properties": [],
    "createdAt": "2026-06-28T10:00:00.000Z",
    "updatedAt": "2026-06-28T10:30:00.000Z"
  },
  "offers": [
    {
      "uuid": "offer-uuid",
      "version": 3,
      "status": "active",
      "article": "TSHIRT-BLACK-M",
      "createdAt": "2026-06-28T16:10:00.000Z",
      "updatedAt": "2026-06-28T16:20:00.000Z",
      "variant": {
        "uuid": "variant-uuid",
        "name": "Размер M / черный",
        "status": "active",
        "properties": [],
        "images": [],
        "createdAt": "2026-06-28T10:00:00.000Z",
        "updatedAt": "2026-06-28T10:30:00.000Z"
      },
      "prices": [],
      "currentPrice": {
        "uuid": "price-uuid",
        "value": "1299.90",
        "currency": {
          "code": "RUB",
          "value": "руб."
        },
        "startsAt": "2026-06-28T16:10:00.000Z",
        "endsAt": null,
        "reason": null,
        "createdAt": "2026-06-28T16:10:00.000Z"
      },
      "inventory": {
        "uuid": "inventory-uuid",
        "quantity": 9,
        "reserved": 2,
        "available": 7,
        "version": 6,
        "updatedAt": "2026-06-28T16:20:00.000Z"
      }
    }
  ]
}
```

Целевые таблицы владельца:

```text
store_product
  uuid pk
  version
  shop_uuid external id -> shop_srv.shop.uuid
  product_uuid external id -> product_srv.product.uuid
  article
  status
  created_at
  updated_at

store_offer
  uuid pk
  version
  store_product_uuid
  product_uuid
  variant_uuid
  article
  status
  created_at
  updated_at

price_history
  uuid pk
  offer_uuid fk -> store_offer.uuid
  value numeric(12,2)
  currency_code
  starts_at
  ends_at nullable
  reason nullable
  created_at

offer_inventory
  uuid pk
  offer_uuid fk -> store_offer.uuid
  quantity
  reserved
  version
  updated_at

inventory_movement
  uuid pk
  offer_uuid fk -> store_offer.uuid
  type
  quantity_delta
  reserved_delta
  source_type
  source_uuid nullable
  reason nullable
  created_by nullable
  created_at

reservation
  uuid pk
  offer_uuid fk -> store_offer.uuid
  quantity
  status
  source_type
  source_uuid
  expires_at
  created_at
  updated_at
```

Деньги в `store_srv`:

- в PostgreSQL цена хранится как `numeric(12,2)`;
- в TypeScript DTO/entity цена представлена строкой, например `"1299.90"`;
- `double precision`, `float` и TypeORM transformer в `number` для денег не используются;
- сервис нормализует входящее значение цены до двух знаков перед записью в `price_history`.

Межсервисные ссылки в `store_srv`:

```text
store_product.shop_uuid
store_product.product_uuid
store_offer.product_uuid
store_offer.variant_uuid
```

Между разными базами SQL FK нет: `store_product.shop_uuid` не может ссылаться напрямую на
`shop_srv.shop.uuid`, а `store_product.product_uuid` не может ссылаться напрямую на
`product_srv.product.uuid`.

Внутри своей базы `store_srv` обязан усиливать целостность через локальные ref/snapshot таблицы:

```text
store_product(uuid, product_uuid) unique
variant_snapshot(product_uuid, variant_uuid) unique
store_offer(store_product_uuid, product_uuid) fk -> store_product(uuid, product_uuid)
store_offer(variant_uuid, product_uuid) fk -> variant_snapshot(variant_uuid, product_uuid)
unique(store_offer.store_product_uuid, store_offer.variant_uuid)
```

Эти constraints означают:

- offer не может существовать без известного `variant`;
- offer не может ссылаться на `variant` другого `product`;
- один и тот же `variant` не может быть дважды выставлен в продажу внутри одного
  `store_product`;
- `variant_snapshot` не становится источником истины для варианта, но является локальным
  предохранителем целостности в `store_srv`.

Сервис дополнительно проверяет этот invariant в транзакции до записи, чтобы вернуть
понятную доменную ошибку, но финальная защита должна оставаться в SQL constraints:

```text
variant_snapshot.product_uuid == store_product.product_uuid
```

Так база гарантирует существование локальной ссылки, а сервис гарантирует, что offer относится к
варианту именно того product, который продает данный `store_product`.

Локальные read-model/snapshot таблицы:

```text
shop_snapshot
  shop_uuid pk
  source_version
  name
  status
  synced_at

product_snapshot
  product_uuid pk
  source_version
  name
  status
  synced_at

variant_snapshot
  variant_uuid pk
  product_uuid
  source_version
  name
  status
  synced_at
```

Snapshot не является источником истины. Он нужен для быстрой проверки и чтения без постоянных
синхронных запросов в `product_srv` и `shop_srv`.

Snapshot должен быть минимально достаточным для ответственности принимающего
сервиса. Для Store это самостоятельное отображение и управление торговыми позициями:
названия, описания, бренд, заполненные характеристики с единицами/используемыми
опциями и упорядоченные ссылки изображений. Шаблон редактирования Product,
незаполненные поля и неиспользуемые опции не копируются. Product остаётся владельцем
изменения каталога; наличие локальных данных чтения не передаёт Store это право.

Список и карточка витрины читаются из БД Store. Шлюз не дополняет их синхронными
запросами в Product/Brand. Product-события обновляют product_snapshot,
variant_snapshot и variant_snapshot_image. Бренд хранится отдельно в brand_snapshot
со своей версией и обновляется через brand.created/updated с outbox/inbox.
product_snapshot.brand_code ссылается на brand_snapshot FK; изображение бренда —
OneToOne brand_snapshot_image. Изображения варианта связаны цепочкой
product_snapshot → variant_snapshot → variant_snapshot_image. Для этих связей
существуют ORM-реляции и внешние ключи. Бренд не дублируется в каждой строке товара;
явная синхронизация используется для восстановления и первоначального заполнения.
При остановленном Product Store продолжает отдавать последний применённый снимок.

Публичное чтение store.offer.getByUuid принимает только UUID. Условия видимости
Store Product/Offer и положительного доступного остатка закреплены в SQL Store,
в том числе для соседних предложений. Фильтры списка в карточку не передаются.
Client gateway проверяет принадлежность готового предложения магазину витрины.
Административное store.product.getByUuid также принимает только UUID, но возвращает
полный товар, включая архивные и скрытые варианты и учётные записи без остатка.
Это самостоятельный сценарий чтения; фильтры списка к нему не применяются.

DDD naming rule: если сущность описывает одну и ту же бизнес-модель, она сохраняет свое имя в
ubiquitous language. `currency` остается `currency` в любом сервисе, а не `shopCurrency`,
`variantCurrency` или `storeCurrency`. То же правило относится к `product`, `variant`, `shop`,
`brand`, `category` и другим общим понятиям. Snapshot/read-model может иметь технический суффикс
`_snapshot`, но не должен менять бизнес-смысл сущности.

## Event Envelope

Все внешние integration events между сервисами используют общий envelope:

```text
event_uuid
event_type              -- product.created, variant.updated, shop.updated
schema_version
producer                -- product_srv, shop_srv, store_srv
aggregate_type          -- product, variant, shop, store_product, offer, inventory
aggregate_uuid
aggregate_version
occurred_at
payload jsonb
```

Правила:

- `event_uuid` глобально уникален и используется для idempotency в `inbox_event`.
- `aggregate_version` монотонно растет внутри сервиса-владельца агрегата.
- Consumer применяет событие только если версия не нарушает локальный порядок.
- Внешнее событие не должно требовать чтения чужой БД для базовой обработки.
- Внешние события являются integration contract. Их нельзя менять без `schema_version`.

Внутреннее доменное событие и внешнее integration event не одно и то же:

```text
domain event внутри сервиса
  -> outbox integration event
  -> RabbitMQ
  -> consumer inbox
  -> local snapshot/read-model update
```

## Outbox/Inbox

Каждый сервис, который публикует доменные события, должен иметь outbox:

```text
outbox_event
  uuid pk
  producer
  aggregate_type
  aggregate_uuid
  aggregate_version
  event_type
  schema_version
  payload jsonb
  occurred_at
  published_at nullable
  status
  attempts
  last_error nullable
```

Каждый сервис, который применяет события другого сервиса, должен иметь inbox:

```text
inbox_event
  event_uuid pk
  producer
  schema_version
  event_type
  aggregate_type
  aggregate_uuid
  aggregate_version
  received_at
  processed_at nullable
  status
  attempts
  last_error nullable
```

Обязательные уникальные ограничения:

```text
outbox_event.uuid unique
inbox_event.event_uuid unique
aggregate_type + aggregate_uuid + aggregate_version unique, если событие версионированное
```

Consumer rule:

```text
if event_uuid уже processed:
  ack and ignore

if incoming aggregate_version <= current snapshot source_version:
  mark processed, ack and ignore

if incoming aggregate_version == current snapshot source_version + 1:
  apply event in transaction
  mark processed
  ack

if incoming aggregate_version > current snapshot source_version + 1:
  write sync_issue
  do not apply blindly
  recover the full Product aggregate from its owner
  resolve covered issues and parked inbox entries in the snapshot transaction
  ack only after recovery succeeds; nack/requeue on failure
```

`ack` в RabbitMQ выполняется только после commit локальной транзакции. Если обработчик упал до
commit, сообщение должно быть доставлено повторно, а `inbox_event` защищает от дублей.
Для текущего Product schemaVersion=3 восстановление выполняет существующий
`CatalogSyncService`. Повтор parked-события снова запускает восстановление, даже
если недостающий предшественник уже пришёл. Для других producers эта автоматическая
стратегия не реализована; сохранённый `sync_issue` требует отдельного reconciliation.

### Текущее внедрение в Sellgar

Механизм transactional outbox принадлежит одной библиотеке `sellgar.outbox.library`
(`@sellgar/outbox`). Product, Shop, Store и Cart подключают этот repository как
nested submodule `library/sellgar.outbox.library` и workspace-зависимость. Их
собственные relay/repository не содержат копий общей логики; Store и Cart таких
реализаций больше не имеют. При публикации библиотеки gitlinks всех четырёх
потребителей обновляются на один commit, child → parents → workspace.

```text
sellgar.product.service/
  service/                         -- приложение product_srv
  library/
    sellgar.outbox.library/        -- @sellgar/outbox
```

`@sellgar/outbox` владеет только инфраструктурой:

- `OutboxEventModel`;
- `OutboxWriter`;
- claim publishable events через `FOR UPDATE SKIP LOCKED`;
- retry/backoff через `next_attempt_at`;
- recovery зависших `processing` записей;
- publish timeout;
- metrics по pending/failed/processing.

OutboxModule регистрируется один раз в Nest-контексте с producer и DI token
глобального RabbitMQ ClientProxy. Библиотека использует DataSource сервиса и
переданный EntityManager; своего соединения или отдельного процесса не создаёт.
Схема и миграции остаются у сервиса. Build потребителя сначала собирает библиотеку.

Совместимость существующих таблиц и событий задаётся явными binding options:

| Потребители | Колонка ID | Producer в таблице | Версия | Поле envelope | Исчерпанные попытки |
| --- | --- | --- | --- | --- | --- |
| Product, Shop | aggregate_id | да | int / number | aggregateId | failed |
| Store | aggregate_uuid | да | int / number | aggregateUuid | dead |
| Cart | aggregate_uuid | нет, берётся из options | bigint / string | aggregateUuid | dead |

Writer формирует SQL внутри переданной транзакции, не регистрируя каноническую
ORM entity поверх другой схемы. Cart bigint не преобразуется в number. Payload
и schemaVersion задаёт доменный writer сервиса. Публичные события не переименовываются.

Identity использует отдельный outbox закрытия владельцев: owner_uuid уникален,
на владельца допускается одно событие. Зависимой последовательности версий там нет;
это не потребитель данного versioned aggregate-механизма.

Порядок публикации одного `(producer, aggregateType, aggregateId)` задаёт
`aggregateVersion`. Claim исключает событие, пока существует меньшая неопубликованная
версия того же агрегата, включая `processing`, backoff и исчерпанные retry. Это
предотвращает обгон при нескольких relay. Другие агрегаты продолжают работу.
Timestamp определяет только очередность независимых агрегатов; порядок
`UPDATE RETURNING` сам по себе не гарантирован. Relay повторяет claim после публикации
в пределах общего batchSize, чтобы последовательные версии не ждали отдельного тика.

Доменные сервисы по-прежнему владеют именами событий, payload, версиями агрегатов
и тем, в какой транзакции событие должно быть записано. Product service должен
передавать текущий TypeORM `EntityManager` в `OutboxWriter`, чтобы доменное
изменение и запись в `outbox_event` коммитились атомарно.

Важно: `OutboxModule` должен получать RabbitMQ `ClientProxy` через явный Nest DI
token. Если client не зарегистрирован, сервис должен падать на старте, а не
продолжать работу с `null` publisher.

Проверенный E2E-контур на 2026-06-28:

```text
admin UI
  -> admin gateway
  -> product_srv write
  -> product_srv.outbox_event
  -> RabbitMQ event.exchange
  -> store_srv inbox_event
  -> store_srv.variant_snapshot
```

Проверочный пример: добавление варианта товара в UI создало `variant.created`,
событие получило `published` в `product_srv.outbox_event`, было обработано как
`processed` в `store_srv.inbox_event`, после чего появился минимальный
`variant_snapshot`.

## Sync Issues And Reconciliation

Consumer не применяет событие вслепую, если видит разрыв версий или отсутствующего родителя:

```text
sync_issue
  uuid pk
  producer
  aggregate_type
  aggregate_uuid
  expected_version nullable
  received_version
  event_uuid
  reason                  -- version_gap, missing_parent, validation_failed
  payload jsonb
  status                  -- open, resolved, ignored
  created_at
  resolved_at nullable
```

Типовые случаи:

- `variant.created` пришел раньше `product.created` -> `missing_parent`.
- `product.updated` version 5 пришел после version 2 -> `version_gap`.
- payload не проходит локальную валидацию -> `validation_failed`.

Reconciliation job позже обязан уметь:

1. Читать open `sync_issue`.
2. Запрашивать актуальный aggregate у владельца через service API.
3. Перестраивать snapshot до актуальной версии.
4. Помечать issue как `resolved`.

## Command Idempotency

Write-команды, которые могут повториться из gateway/UI/retry, должны принимать `commandId`.

```text
command_request
  command_id pk
  command_type
  request_hash
  status
  result jsonb nullable
  created_at
  updated_at
```

Правило:

```text
same command_id + same request_hash -> return previous result
same command_id + different request_hash -> reject as conflict
```

Минимально это нужно для:

```text
storeProduct.create
storeProduct.update
offer.create
offer.update
price.create
inventory.reserve
reservation.confirm
reservation.cancel
```

## Write Flow: Create Store Product

```text
createStoreProduct(commandId, shopUuid, productUuid, variantUuids)

1. Check command_request by commandId.
2. Load shop_snapshot, product_snapshot, variant_snapshot.
3. If snapshot is missing/stale, request fresh data from owning service.
4. Validate:
   - shop exists and active
   - product exists and active
   - every variant exists, active and belongs to product
5. In one local transaction:
   - insert store_product
   - insert store_offer rows
   - insert command_request result
   - insert outbox_event
6. Return created aggregate.
```

## Write Flow: Update Store Product

```text
updateStoreProduct(commandId, storeProductUuid, expectedVersion, patch)

1. Check command_request by commandId.
2. Load store_product by uuid.
3. Check expectedVersion == current version.
4. Validate changed shop/product/variant ids through snapshots.
5. In one local transaction:
   - update store_product version = version + 1
   - upsert/archive store_offer rows
   - if price changed, insert a new price_history row
   - insert command_request result
   - insert outbox_event store.product.updated
6. Return updated aggregate.
```

Если `expectedVersion` не совпал, команда возвращает conflict. Она не должна перетирать изменения
другого клиента.

`updateStoreProduct` не меняет остатки. Остаток не является обычным редактируемым полем
карточки offer.

## Write Flow: Inventory Movement

```text
receiptInventory(commandId, offerUuid, expectedVersion, quantity, reason)
writeOffInventory(commandId, offerUuid, expectedVersion, quantity, reason)
adjustInventory(commandId, offerUuid, expectedVersion, quantity, reason)

1. Check command_request by commandId.
2. Load offer_inventory by offerUuid.
3. Check expectedVersion == offer_inventory.version.
4. Calculate delta:
   - receipt: quantity_delta = +quantity
   - write_off: quantity_delta = -quantity
   - adjustment: quantity_delta = requested quantity - current quantity
5. Validate new state:
   - quantity >= 0
   - reserved >= 0
   - reserved <= quantity
6. In one local transaction:
   - update offer_inventory quantity/reserved/version
   - insert inventory_movement
   - insert command_request result
```

Для UI это означает: пользователь не вводит новое `quantity` в основной форме товара. Он
выполняет действие `Приход`, `Списание` или `Корректировка`; сервис сохраняет текущее
состояние и аудит движения в одной транзакции.

## Write Flow: Archive Store Product

Hard delete для продаваемых товаров запрещен по умолчанию: cart/order/price history/reservation
могут ссылаться на offer. Удаление реализуется как archive:

```text
archiveStoreProduct(commandId, storeProductUuid, expectedVersion)

1. Check command_request by commandId.
2. Check expectedVersion.
3. In one local transaction:
   - update store_product status = archived, version = version + 1
   - update active offers status = archived, version = version + 1
   - keep price_history and inventory audit rows
   - insert command_request result
   - insert outbox_event store.product.archived
```

Физическое удаление допускается только для черновика, который не был опубликован и не имеет
истории/резервов/заказов. Это отдельная команда, не стандартный delete.

## Snapshot Event Handling

`store_srv` применяет события владельцев так:

```text
shop.created / shop.updated
  -> upsert shop_snapshot

product.created / product.updated / product.archived
  -> upsert product_snapshot

variant.created / variant.updated / variant.archived
  -> validate product_snapshot exists
  -> upsert variant_snapshot
```

Snapshots не являются source of truth. Они нужны для локальной проверки команд и быстрых read-model
ответов. Сервис не должен строить бизнес-решение только на голом UUID без snapshot-проверки.

## Read Flow: Store Product Details

`store_srv` can return a composed view using local tables and snapshots:

```text
store_product
  + store_offer[]
  + current price per offer
  + offer_inventory per offer
  + inventory_movement[] when history is explicitly requested
  + product_snapshot
  + variant_snapshot[]
  + shop_snapshot
```

Для витрины Store возвращает достаточные данные отображения из product_snapshot,
variant_snapshot и variant_snapshot_image. BFF адаптирует ответ, не обращаясь в
Product. Списочный SQL выбирает первые 8 изображений на вариант по sort_order,
image_uuid; карточка получает все. Файлы не проецируются как общая сущность:
хранятся только доменные ссылки source/path/fileName из Product snapshot.

Редактор каталога в Admin обращается к Product как к владельцу изменений. Это
отдельный сценарий, не зависимость чтения торговой витрины.

## Cart And Order Boundary

Актуальная целевая схема и открытые решения вынесены в
[RFC корзины, оформления заказа и платежей](rfc-commerce-checkout-payments.md).
По решению от 2026-11-16 корзина принадлежит паре «аккаунт или гостевая сессия + магазин»;
одно оформление выбранных позиций создает один заказ этого магазина.
В Cart владелец хранится одним owner_uuid из проверенного контекста Identity;
активная корзина уникальна по (owner_uuid, shop_uuid).
Магазины — точки единого владельца; общей корзины разных магазинов нет.
Набросок ниже исторический: он не задает действующий контракт корзины;
покупаемая позиция в новом проектировании идентифицирует учетную запись Store.

`cart_srv` и `order_srv` не должны жить в `store_srv`.

Рекомендуемая будущая граница:

```text
cart_srv
  cart
  cart_item
  offer_uuid external id -> store_srv.store_offer.uuid
  quantity
  observed_price_value
  observed_price_uuid
  observed_at

order_srv
  order
  order_item
  offer_uuid external id
  product_uuid external id
  variant_uuid external id
  price_history_uuid external id
  product_name_snapshot
  variant_name_snapshot
  unit_price_value
  currency_code
  quantity
```

Заказ фиксирует snapshot цены и названий на момент оформления. Старый заказ не должен меняться при
изменении каталога или цены.

Checkout later должен идти через Saga:

```text
cart -> order draft -> inventory reserve -> payment -> order confirm -> reservation confirm
```

## Migration From Current Product Service

Текущий `sellgar.product.service` содержит legacy области, которые надо разнести:

| Текущий модуль | Целевой владелец | Комментарий |
|---|---|---|
| `product` | `product_srv` | оставить |
| `variant` | `product_srv` | оставить |
| `brand` | `product_srv` | оставить |
| `category` | `product_srv` | оставить |
| `property` | `product_srv` | оставить |
| `property-group` | `product_srv` | оставить |
| `unit` | `product_srv` | оставить |
| `image` | `product_srv` | оставить как projection из `file_srv` |
| `shop` | `shop_srv` | перенести и расширять отдельно |
| `store` | `store_srv` | не переносить один-в-один; заменить на `store_product` + `store_offer` |
| `price` | `store_srv` | заменить на `price_history` с привязкой к offer |
| `cart` | future `cart_srv` | не развивать в `product_srv` и не переносить в `store_srv` |
| `order` | future `order_srv` | не развивать в `product_srv` и не переносить в `store_srv` |
| `user` | `identity_srv` projection or remove later | проверить текущих потребителей |
| `currency` | `store_srv` | предзаполненный справочник для pricing; имя сущности остается `currency` |

Порядок безопасного переноса:

1. Добавить TypeORM подключение в `shop_srv` и `store_srv`.
2. Создать минимальную модель `shop` в `shop_srv`.
3. Создать `shop_snapshot`, `product_snapshot`, `variant_snapshot` в `store_srv`.
4. Добавить `store_product`, `store_offer`, `price_history`, `offer_inventory`, `inventory_movement`.
5. Добавить outbox/inbox skeleton и idempotent command table.
6. Подключить события/sync для `shop` и `product/variant`.
7. Добавить новые command patterns для `store_srv`.
8. Переключить gateway на новые command patterns.
9. После runtime smoke удалить legacy `shop/store/price` из `product_srv`.
10. Отложить `cart/order` до отдельного проектирования.

## Open Decisions

- Нужен ли отдельный reference service для общих справочников позже. На текущем этапе `currency`
  для pricing живет в `store_srv`.
- Нужен ли `warehouse_srv`, если остатки станут многоскладскими.
- Какой минимальный reconciliation API должен быть у `product_srv` и `shop_srv`.

## Правило текстового поиска

Текстовый поиск выполняется через полнотекстовый поиск по явно согласованным
полям. Не использовать ILIKE/LIKE и клиентскую фильтрацию массива как замену FTS.
В Store search включает названия товара/варианта и артикулы учетных записей;
уточнения, описания и UUID не входят в поисковый документ.
