# Checkbox и NewSelectList.Multiple

- Статус: исправления опубликованы в kit `13b6709`, Admin `fbe04f6`; [CI-деплой Admin](https://github.com/sellgar/sellgar.ui.admin/actions/runs/50787860290) 2026-12-21 успешен. Revision/digest/readiness и публичные health endpoints проверены.
- Ветка: development. Kit gitlinks приложений обновлены согласованно при публикации; framework не менялся.
- Задача: исправить пустой индикатор «Выбрать все» после последовательного выбора способов в форме получения магазина.

## Согласованная граница

Пользователь разрешил внутреннюю переработку существующего Checkbox после обсуждения FSM и CSS. Публичный API, формат native событий и внешний вид сохраняются. NewSelectList.Multiple сохраняет своё имя, API и независимый Tree-вариант. SelectOption, Divider, Badge и другие компоненты не меняются.

Ошибочно добавленная приватная копия Checkbox удалена. Прежние изменения SelectOption/Divider отменены. Предложение заменить useEffect на useLayoutEffect не применялось; выбран другой согласованный подход.

## Доказательства и реализация

- Red: при выборе двух способов по одному счётчик и native checked показывали полный выбор, но общий индикатор оставался пустым. Дефект воспроизведён также на отдельном штатном Checkbox. AX-only проверка недостаточна.
- Отдельный native HTML-пример с исходным CSS показал зависимость результата от момента снятия indeterminate. Чтение стилей во время перехода могло маскировать воспроизведение.
- В Checkbox.Element чистый checkboxStateReducer описывает unchecked/checked/mixed. Mixed сохраняет underlying checked, потому что оба сочетания checked/isIndeterminate входят в существующий API.
- Controlled checked разрешается непосредственно из props; независимой локальной копии props нет. React.useReducer сохраняет только существующий uncontrolled режим defaultChecked.
- Фон и иконка выводятся из одного FSM-состояния. Селекторов :checked/:indeterminate для выбора больше нет; цвета, размеры, отступы и focus/hover/disabled оформление сохранены.
- Native indeterminate применяется через callback ref, без useEffect/useLayoutEffect и перемонтирования. Для uncontrolled режима сохранены native change, изменение defaultChecked и обычный/отменённый form.reset; listener очищается callback ref cleanup.
- В NewSelectList.Multiple выбор обрабатывает чистый selectionReducer. Общий штатный Checkbox находится в header вне Scrollbar; счётчик — штатный Badge sm. Строки используют ExtendedOption/Checkbox без заливки выбранных опций.

## Выполненные проверки

Из каталога UI kit:

- ../../node_modules/.bin/tsc -p tsconfig.json --noEmit --incremental false — pass.
- node src/core/components/controls/checkbox/element/reducer/__test__/checkbox-state.reducer.test.ts — 6/6 pass.
- node src/core/components/controls/new-select-list/multiple/reducer/__test__/selection.reducer.test.ts — 8/8 pass.
- Scoped Prettier и Stylelint — pass. Scoped ESLint с временной flat-конфигурацией установленных recommended-правил — pass; штатная конфигурация проекта не применяет проверку к TS-файлам. Repo lint config не менялся.
- Интерфейсы IProps Checkbox и Element сравнены с HEAD — без изменений. Публичные фасады и родительский checkbox.tsx не менялись.
- git diff --check — pass. Временные диагностические страницы удалены из repo; пустых каталогов и компонентов-замен нет.

Browser smoke:

- http://localhost:3000/shops#shop/9b17e18c-913c-4fea-b311-e63bda0f3790/receiving — none → mixed → all, оба порядка выбора способов по одному, click checkbox/label, общий переключатель из частичного выбора, Tab/Space и независимость ПВЗ прошли.
- После проверок в пользовательской форме оставлены исходные для этой реализации два способа и один ПВЗ. Сохранение и команды API не выполнялись; console без ошибок.
- Изолированный штатный Checkbox: sm/md, mixed с checked=false/true, disabled, существующее native readOnly-поведение, defaultChecked, его изменение, обычный и отменённый form.reset — pass. Исходный React.ChangeEvent с прежними name/value/checked сохранён.
- Component tests и stories не создавались: чистый reducer покрыт unit-тестами, нативное поведение и оформление проверены в браузере.

## Ограничения

Проверка типов потребителя обнаруживает существующую ошибку shop-receiving.controller.test.ts:114 (вызов без обязательного аргумента). Тест и настройки приложения в эту правку не включены. Production build не запускался: public API и build/generation contract не менялись; source проверен типами кита и реальным browser smoke.

## Hover и сверка с Figma

Следующий запрос пользователя: сгладить hover через transition и проверить состояния по [Checkbox в Figma](https://www.figma.com/design/KZCke8zgEnboPvD1G3gOAi/Blank_2.7?node-id=576-31267).

В Checkbox.Element добавлен transition только border-color/background-color через существующий measurements-transition (200 ms). При prefers-reduced-motion: reduce он отключается. Логика FSM и API не менялись.

Сверены все 24 варианта Figma: sm/md × unchecked/checked/mixed × default/hover/focus/disabled. Через свойства узлов проверены также visible effects, strokes и привязки variables; скрытый inner shadow в расчёт не входит. Размеры 16/20 px, радиус 4 px, базовые фоновые токены светлой темы и отсутствие тени у disabled соответствуют макету. Полного визуального соответствия нет:

| Область | Figma | Текущий код |
| --- | --- | --- |
| Checked/mixed default | Синяя заливка без stroke | Рамка 1 px цвета border-base-surface уменьшает видимую синюю область |
| Checked/mixed hover | Совпадает с default, stroke отсутствует | Появляется border-action-hover |
| Focus во всех состояниях выбора | Внешнее кольцо до 2,5 px и белый разделитель 1 px; обычная тень заменена | Outline 2 px с offset 2 px; обычная тень сохраняется |
| Геометрия индикатора | Одинаковая в обоих размерах: check vector 8×6 со stroke 1,5; mixed vector шириной 8 со stroke 2 | Общие CheckFillIcon/SubtractFillIcon масштабируются шрифтом 12/14 px, другая геометрия |
| Dark Tiyn: цвет индикатора | border/base/surface указывает на белый базовый цвет и в light, и в dark | border-base-surface в dark переопределён на тёмный |
| Dark Tiyn: disabled | background/checkbox/disabled одинаков в light/dark (gray-3) | В dark переопределён на gray-11 |

Эти расхождения присутствовали до FSM-переработки. В рамках запроса на проверку они зафиксированы; стили остальных состояний, общие иконки и theme tokens не менялись. Статический макет не задаёт длительность перехода; 200 ms взяты из кита.

Проверки этой CSS-правки: scoped Prettier/Stylelint и TypeScript кита — pass. В работающей форме HMR применил border-color/background-color transition 0,2 s без перезагрузки.

## Обрезка focus-visible вложенного Checkbox

Пользователь отдельно разрешил точечную правку ExtendedOption после предъявления причины и diff. Из content удалён overflow: hidden: этот контейнер обрезал выступающую обводку Checkbox на 3 px сверху. Overflow внешней строки и собственный ellipsis text/caption сохранены. API и логика компонента не менялись.

Проверено в браузере: обводка Checkbox в форме полностью видна при Tab/Shift+Tab, оба способа и один ПВЗ остаются выбранными. Временная изолированная страница с настоящими ExtendedOption/Checkbox подтвердила sm/md и caption, а также ellipsis длинных label/caption в строке шириной 320 px (clientWidth 254 px, scrollWidth больше ширины). Диагностические файлы удалены. Scoped Prettier/Stylelint, TypeScript кита и diff --check — pass. Сохранение формы не выполнялось.
