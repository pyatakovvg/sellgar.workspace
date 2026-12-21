# Синхронизация Sellgar/Tiyn framework — 2026-12-21

- Разрешение: «приступай с синхронизации. только проверь, что все стабильно и не остается старого мусора». Смена Next API согласована пользователем как целевой результат.
- Source: Sellgar development 70ee6ed (актуальные Next/SSR/transfer/overlay), Tiyn development 0981f0a (удаление SCSS). Оба исходных дерева чистые. Архивы/карта различий: /tmp/sellgar-framework-sync-20261221.
- Scope: зеркала sellgar.app.ui/tiyn-app и непосредственные конфигурации/проверки потребителей при необходимости. Имена пакетов/self-imports сохраняются. Framework checkout остаются на development, без новых веток и detached HEAD. Backend, kit и бизнес-сценарии не меняются.
- Target: одинаковые runtime/contracts/tests после нормализации имён пакетов; CSS Modules вместо SCSS, удалены Sass-only declarations/dependency и заменённый Next runtime с его экспортами/тестами/документацией. Transfer остаётся опциональным для React/native/FSM.
- Acceptance: framework full/core/next typecheck, Next и общие core/react/FSM regression tests, сборки/тесты Sellgar Admin/Desktop и ПУТ; проверка Mobile Shop по действующему контракту. Проверка отсутствия старых файлов/импортов/пустых каталогов; сравнение зеркал. Локальные watcher не останавливаются. Авторизация/сохранение настроек/подтверждение заказов не выполняются.
- Git publication/deploy: отдельная фаза после реализации и проверок; этот этап начинает синхронизацию исходников.

## Реализация

- Во всех трёх checkout Sellgar и в Tiyn одинаковые 1307 файлов после нормализации `@sellgar` / `@tiyn`. Все checkout остались на `development`.
- Сохранён актуальный Sellgar core/Next/SSR/transfer runtime. Перенесён отказ Tiyn от SCSS: девять CSS Modules, импорты, декларации, test loader и проверки слоёв. Вложенные правила двух overlay CSS раскрыты в явные селекторы с прежней специфичностью и приоритетами.
- В Tiyn удалены 93 заменённых файла прежнего Next-адаптера, включая ModuleSession, NavigationActivity, файловые scanners/transforms и прежние hosts. Их реализации и публичных экспортов больше нет. Type fixture проверяет отсутствие legacy API, включая `withApp`.
- Удалены Sass из framework и из приложений Desktop/Admin, которым он требовался только для framework. Lockfiles обновлены штатным Yarn `--mode=skip-build`; новых версий уже используемых зависимостей нет. В Mobile удалены 86 ненужных resolutions, Desktop — 26, Admin — 19. В ПУТ добавлена только требуемая framework-тестами версия jsdom 31.2.0; версии остальных пакетов сохранены.
- В ПУТ Vitest исключает новые node:test regression-файлы transfer/updateEntity; они выполняются отдельно через `test:next`. Остальные core/react/FSM тесты остаются в полном Vitest-прогоне.
- Обновлена документация metadata/Next и приложений: старые описания Next runtime и требования Sass удалены. Kit, backend и бизнес-код приложений не изменялись.

## Проверки

| Проверка | Результат |
| --- | --- |
| Sellgar и Tiyn core typecheck | успешно |
| Sellgar и Tiyn Next typecheck | успешно |
| Полный framework facade: core/react/native/FSM | успешно в обоих зеркалах |
| Sellgar `test:next` | 11 test files успешно |
| Tiyn `test:next` | 40 тестов успешно |
| ПУТ полный Vitest | 303 файла, 2015 тестов успешно |
| ПУТ production build | успешно |
| Admin полный Vitest | 94 файла, 528 тестов успешно |
| Admin production build без установленного Sass | успешно |
| Desktop `test:storefront` | 37 test files успешно |
| Desktop consumer typecheck | успешно |
| Desktop production build без установленного Sass | успешно |
| Mobile Shop consumer typecheck | успешно |
| Сравнение зеркал, наличие export targets, отсутствие SCSS и legacy-файлов | успешно |

Полный facade включает опциональные платформенные peers. У web-потребителей нет React Native, у Mobile нет web peers, у ПУТ нет Next. Для проверки полного facade использованы временные tsconfig в `/tmp` с путями к настоящим установленным peers Mobile/Desktop, без заглушек и без изменений production-конфигурации. Core и Sellgar Next также проверены штатными package scripts. Tiyn Next использует настоящие Next declarations из Desktop.

Исходный прогон ПУТ в песочнице имел одну ошибку EROFS в существующем service-worker integration test. Повторный полный прогон после синхронизации вне файлового ограничения прошёл целиком. Исходники service worker не менялись.

## Ограничение runtime-проверки

- Оба существующих dev-процесса сохранены: Admin 3000, Desktop 3100; `/healthz` витрины — HTTP 200.
- Встроенный браузер дважды отклонил localhost с `ERR_BLOCKED_BY_CLIENT`; временная пустая вкладка закрыта.
- Прямой GET `/cart` — HTTP 503 с текстом временной недоступности. ClientGateway tunnel на 4031 не может подключиться к dev VM: Kubernetes API `192.168.122.10:6443` возвращает `no route to host`. Документированный systemd user-service туннеля продолжает штатные повторы. VM/network не изменялись.
- Поэтому browser-сценарий после смены сессии и визуальное отображение в работающей витрине после синхронизации не подтверждены. Сборки и автоматические regression-проверки не подменяют этот результат.
- Production build Desktop выполнялся в отдельном каталоге; временный output удалён, generated `next-env.d.ts` восстановлен. Результаты проверок получены до публикации исходников; ручной деплой не выполнялся.

## Публикация по запросу пользователя

Запрос: «тогда надо все запушить». Перед публикацией выполнен fetch. В Tiyn upstream появились два коммита без изменения итогового дерева; checkout обновлён fast-forward с сохранением проверенных исходников.

- Sellgar framework: `cb47b9d091f5813f786b2d2b19dc6105a4ec5e86`, опубликован в `development`. Все три parent checkout используют этот SHA.
- Tiyn framework: `9b685d36443a63c1d2e9e69daff1167a2913973e`, опубликован в `development`.
- Desktop UI: `6925b87a0718b4eef2ad21cd96293fdc0a35a5f6`, опубликован в `development`.
- Admin UI: `1952e4fae71f82ccf0feb36a73926cf77331ec88`, опубликован в `development`.
- Mobile Shop: `8ddb4f7c9e2c598acb9e0c2176d2498b3ec509d2`, опубликован в `development`.
- Настройки ПУТ опубликованы коммитом `bbd8637c4bf9f8e6eaa74aa1f2e18dd947558ad7` в `feature/WT-0000_FrameworkMirrorSync`, создан MR 197 в `development` по локальному workflow. Merge не выполнялся; обновление внешнего workspace ожидает merge панели. В текущем checkout ПУТ параллельно есть отдельные изменения экспорта операций; они не входят в публикацию синхронизации. В lockfile выделены только framework dependency и её селекторы.
