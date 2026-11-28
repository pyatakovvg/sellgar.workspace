# Исправления интерфейса заказов

Статус: HTTP polling удалён и проверен, 2026-11-29.
Ветка всех затронутых репозиториев — development. Публикация выполнена по следующему
прямому запросу пользователя; коммиты перечислены в конце документа.

## Согласованный scope

Сохранить Cart → Checkout → Order и персональную ссылку без обязательного входа.
Пользователь согласовал query `?access=...` вместо fragment. Убрать самовольно
добавленные hydration=reload и NavigationServiceInterface из обеих копий framework.
Сохранить утилиты Admin, Kit InputPhone2 и исключение публичных контактов.
VM пользователь выключил для экономии памяти; она не запускалась.

## Результат

- Обе копии sellgar.app.ui возвращены к исходному HEAD, рабочие деревья чистые,
  checkout development. Локальные отклонённые изменения предварительно сохранены
  в резервной копии, без изменения истории и gitlinks.
- Order loader/action получают access через существующий WithProps/searchParams.
  Формат query валидируется; повторный ключ, null и неверный формат отвергаются.
  BFF получает ключ в POST body. Отсутствие ключа сохраняет существующий session path;
  неверный ключ не откатывается к доступу по сессии.
- Стандартный withModule готовит заказ на сервере; браузер восстанавливает snapshot
  без повторного начального HTTP. По следующему указанию пользователя удалены
  OrderObservationProvider, observe и периодические таймеры. Клиентский сокет заказов
  не добавляется; результат фоновой обработки виден после обновления страницы.
- Controller выполняет framework action и вызывает application-owned CommerceNavigation.
  Host связывает его со штатным Next useRouter и React transition; promise перехода
  держит processing до готовности destination. Общий framework не изменён.
- Попытка Next Server Action redirect проверена и удалена: его управляющее исключение
  framework справедливо регистрировал как action.failed. В рабочей реализации этого пути нет.
- Referrer-Policy=no-referrer и private/no-store; Next request logging исключает /orders.
  Конфигурация внешнего ingress этой задачей не менялась.
- Контакты не возвращаются публичным Client gateway/OrderEntity. Admin получает
  положенные сотруднику поля; суммы, телефоны и даты используют общие utilities.

## Проверки текущего исправления

- 74 бизнес-теста storefront — pass, с test-isolation=none и test-concurrency=1.
  UI/component-тесты не добавлялись по правилу пользователя.
- Typecheck, ESLint изменённых owners, форматирование и git diff --check — pass.
- Production build: последовательные compile → typecheck → generate — pass;
  ограничение памяти через systemd scope, без ослабления конфигурации TypeScript.
- Изолированный HTTP smoke настоящих Cart/Store/Order/test Payment и обоих BFF — pass:
  оплата, персональная ссылка, корректировки/возвраты, idempotency и version conflicts.
- Browser на актуальном watcher localhost:3100: выбранная строка → оформление с Kit phone
  → подтверждение → URL с query access, без fragment → тестовая оплата → оплачено — pass.
  Неверный ключ показывал отсутствие заказа; повторное открытие корректной ссылки — pass.
- Прямой HTTP без JavaScript подтвердил готовый заказ в серверном HTML,
  no-referrer/no-store и отсутствие телефона/email. Ключи в отчёты не выводились.
- Workspace status и submodule state проверены. Предыдущие изменения Admin и Client
  сохранены; публикация не выполнялась.

## Runtime и ограничения

Используются PostgreSQL/RabbitMQ и временные схемы/очереди из smoke-order-checkout.cjs.
При повторной проверке временный harness пересоздан: прежние тестовые заказы удалены
его штатным cleanup. Пользовательские данные не менялись. Новый harness и watcher
оставлены для ручной проверки; полного каталога и Socket в этом контуре нет.
Снимок результата: sellgar-order-query-fixed.jpg в каталоге временных файлов.
Подробности реализации принадлежат frontend/sellgar.ui.desktop/docs/checkout-implementation.md.

## Дополнение: единые утилиты Admin

Запрос 2026-11-29: проверить всё приложение на обход существующих утилит.
Scope: собственные clients/features/frames/layouts/modules/providers/widgets/library
и utils в Admin, без исходников вложенных framework/kit/orm и generated output.
Использовать существующие dateFormat/timeFormat/amountFormat/phoneFormat и uuid;
не менять API, модель сумм и правила операций. Подтверждены пять локальных Intl
date formatters, локальный cart money formatter, неформатированные цены Store и
телефоны Shop, дубли UUID. Приёмка: отсутствие дублей, typecheck/build, существующие
бизнес-тесты затронутых owners и browser smoke заказа. Без UI tests и push.

Завершено: 5 компонентов дат используют dateFormat/timeFormat; локальный денежный
форматтер Cart удалён, Items/Total и цена Store используют amountFormat; телефоны
контактов и реквизитов Shop используют phoneFormat. Четыре потребителя UUID переведены
на @utils/generate, включая удаление копии алгоритма Push. Зависимости семи workspaces
и lockfile обновлены offline без добавления внешних пакетов.

Сохранены пустые значения/нерассчитанные суммы и исходные денежные строки. Общий
amountFormat исправлен: десятичная строка поступает в Intl без Number-конвертации.
Тест воспроизвёл исходную ошибку: 123456789012345678.99 превращалось в
123456789012345680.00. Регрессионная проверка перенесена из удалённого локального
форматтера в utils/format. Основание нативного механизма:
[ECMA-402 ToIntlMathematicalValue](https://tc39.es/ecma402/#sec-tointlmathematicalvalue).

Охват: clients, features, frames, layouts, modules, providers, widgets, reporters,
собственные library и utils. Повторный поиск Intl/toLocale/toFixed/moment/numeral/
randomUUID/crypto в production-коде вне utils нашёл только node:crypto плагина сборки.
Этот Node-контекст не заменяется browser utility. Предметные подписи, сериализация,
преобразования полей ввода и исходники вложенных framework/kit/orm не менялись.

Проверки: 8 файлов / 25 бизнес-тестов — pass; Admin typecheck — pass;
production build — pass; Prettier и git diff --check — pass. Внутренний браузер:
список и карточка заказа показывают даты DD.MM.YYYY HH:mm:ss, телефон и суммы
через общие утилиты. Другие разделы проверены по исходникам/сборкой, не runtime:
изолированный BFF содержит только сценарий заказа. Снимок sellgar-admin-utilities.jpg (временный снимок).
Эти проверки завершены до этапа публикации. VM не запускалась.

## Удаление HTTP polling заказа

Scope: только Desktop Order provider/controller/declaration, связанные тесты и тексты.
Сохраняются query access, стандартный loader и framework revalidation после локальной
команды оплаты. Автоматическое обновление по Socket — отдельная задача; новый Socket
сервис и временные альтернативы не реализуются. Предыдущие UI/API/utility правки сохранены.
Приёмка: нет OrderObservationProvider/observe/timers, оставшиеся бизнес-тесты и typecheck.

Результат удаления: 72 бизнес-теста — pass; typecheck, ESLint и diff check — pass.
Заказ повторно открыт во внутреннем браузере на актуальном watcher: готовый статус
и состав отображаются. Provider/observe и таймеров в Order нет. Production build
повторно не запускался для удаления провайдера; предыдущая сборка описана выше.
На этапе удаления polling commit/push не выполнялись; framework и VM не затронуты.

## Публикация по запросу пользователя

В development опубликованы:

- sellgar.client.gateway: d7c0a6d788ab7a5163d9b6b3231a96187d53e210 — исключение
  контактов из публичных ответов заказа и проверки HTTP-контракта.
- sellgar.ui.admin: 2f69f4cb57e087234c739c421bcc1af893095b2f — общие утилиты
  форматирования сумм, телефонов, дат и генерации UUID.
- sellgar.ui.desktop: d7cd78e968619d22a207245507472437d52a3406 — query access,
  стандартный loader, телефон кита, переходы и удаление polling.

Workspace фиксирует эти gitlinks вместе с проверкой отсутствия публичных контактов
в checkout-gateway-smoke.cjs. Framework остаётся чистым на development; его commit
и gitlinks не менялись. При проверке 38 submodule checkouts неопубликованных локальных
коммитов не обнаружено. Статус деплоя не следует из успешного push.
