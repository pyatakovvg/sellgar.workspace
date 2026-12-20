# Выбор способов получения и ПВЗ магазина

- Источник: замечания пользователя 2026-12-20; использовать NewSelectList из кита.
- Цель: два списка выбора формы вместо таблиц и немедленных сетевых переключений.
- Репозитории: Admin UI, Kit, Admin Gateway, Fulfillment; ветка development.
- Scope: локальный draft react-hook-form, плоский NewSelectList.Multiple, одна кнопка сохранения, один HTTP/RMQ command с атомарной записью изменённых связей; количества в таблице магазинов без перечислений. Кнопка «Обновить» удаляется.
- Владельцы и бизнес-модель не меняются. Оба справочника независимы, любой подключённый ПВЗ доступен при любом способе. Изменения каталога и checkout вне scope.
- Гарантии: каждая изменённая связь проверяется по captured expectedVersion; untouched связи не перезаписываются; единый commandId сохраняется при неизвестном результате. Receipt, связи, события фиксируются одной транзакцией. Изменения других сотрудников не теряются молча.
- Red: Checkbox.onChange в methods/points вызывает submit; два отдельных controller/actions; summary-cell перечисляет названия.
- Acceptance: 50 переключений локально без mutation; один Save для обоих списков; отмена не пишет; conflict откатывает весь пакет; retry не дублирует эффекты; листы имеют ограничение высоты. Только kit UI, framework не меняется; плоский вариант кита согласован пользователем отдельно.
- Проверки: controller/domain tests, PostgreSQL integration, gateway HTTP, tsc/format/build, изолированный RMQ smoke. Локальный браузер ранее заблокирован policy; не обходить это ограничение и не выдавать HTTP smoke за визуальную приёмку.

## Проверено

- Fulfillment: 22 unit и 24 PostgreSQL integration проверки, включая пакет из 50 способов и 50 ПВЗ, rollback конфликтующего пакета, конкуренцию и idempotent replay.
- Admin Gateway: 16 HTTP проверок с Admin auth, вложенной валидацией и одной RMQ-командой.
- Admin frontend: 32 проверки controllers/domain по изменённому срезу; tsc Admin/Kit, сборки Admin/Kit и обоих backend.
- Сквозной изолированный smoke: один PUT settings и безопасный повтор через настоящий HTTP/RMQ, Shop outbox, самостоятельные ПВЗ двух магазинов; cleanup выполнен.
- Formatting, Stylelint, diff-check: пройдены. ESLint не проверяет эти TS-файлы из-за существующей конфигурации (ignored/no matching configuration); успешным lint не считается.
- Визуальная приёмка локальной формы не выполнена: ранее доступ browser tool к этой цели был запрещён policy. Ограничение не обходилось.
- Запись «Тестовый ПВЗ · изменён» обнаружена read-only в dev БД: это тестовое имя записи, не статус интерфейса. Бизнес-данные этой задачей не переименовывались.

## Публикация и dev runtime

Изменения опубликованы в development, child → parent:

- Kit: `dfcbf73aed64bdbd1ee41ef35bbf5f1d09ce1562` — плоский NewSelectList.Multiple.
- Admin: `82f1d388dcdcf8b42689b0e96672e607a221d400` — форма и gitlink Kit.
- Gateway: `d6fa7b24d6c2f41af3ddca24220aad5dc507f34a` — один HTTP save.
- Fulfillment: `9aa0ff104c6e2b51d6594520c58cdb47e26f8070` — атомарная команда.

[CI Fulfillment](https://github.com/sellgar/sellgar.fulfillment.service/actions/runs/50627021319)
и [CI Gateway](https://github.com/sellgar/sellgar.admin.gateway/actions/runs/50627055371)
успешны. На dev проверены точные source revision и ready=1/updated=1 обоих сервисов.
Обработчик fulfillment.shop.saveSettings присутствует в работающем образе.

[CI Admin](https://github.com/sellgar/sellgar.ui.admin/actions/runs/50627147827).
Локальный Vite отдаёт новый плоский список (HTTP 200). Туннель на gateway
восстановлен после rollout; /api/admin/health — 200; неавторизованный PUT settings — 401,
без изменений данных. Framework остаётся неизменённым на development.

Admin UI на dev также проверен: source revision
`82f1d388dcdcf8b42689b0e96672e607a221d400`, ready=1/updated=1.
