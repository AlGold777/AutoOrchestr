# P7 живое испытание, 2026-12-03

Версия расширения: 2.81.1184 (worktree p7-evidence-continuity, коммит f440fde2). Код не менялся.

## Что это за прогон

Реальный Chrome (отдельный профиль, headless, CDP) с расширением из worktree. Скрипт выполнен на реальной странице `pipeline_panel.html`.

Настоящими были: Circle-runner, контроллер, политика (запросы аналитику и проверяющему), знания, IndexedDB-хранилище, chrome.storage, телеметрия, UI (кнопка Status).

Подставными были: транспорт к моделям и бэкап-каталог.
- Ответы моделей написаны скриптом (это не ответы GPT/DeepSeek/Claude).
- Бэкап-каталог заменён проверяющим шлюзом без записи на диск.

Причина: в изолированном профиле нет авторизации. chatgpt.com и claude.ai остаются на проверке Cloudflare (обходить нельзя), chat.deepseek.com отвечает 403, gemini.google.com открывается только гостем. Чужие вкладки и чаты не трогались, пароли не вводились.

Следствие: все «модельные» шаги проверяют, что делает код с ответами, и что уходит моделям. Поведение настоящих моделей не проверено. Шаги 1-11 ниже считаются по коду на реальной странице. Поведение настоящих моделей и настоящий транспорт: **НЕ ПРОВЕРЕНО**.

## Результаты по шагам

| # | Шаг | Вердикт | Доказательство |
|---|-----|---------|----------------|
| 1 | В запросе аналитику оба первичных ответа (автор, cycle/step/run), сводка помечена производной | PASS | `A1-nocov/requests.md`, запрос 4 (analyst): «step=2 model=Claude DERIVED-UNVERIFIED-SUMMARY», «step=1 model=GPT PRIMARY», «step=1 model=DeepSeek PRIMARY», оба с run и cycle |
| 2 | Расходящийся ответ не потерян | PASS | тот же запрос: ответ DeepSeek (358) присутствует, есть пометка «Расхождение ... неразрешённый конфликт»; в `A1-nocov/knowledge.json` заведён k2 «358 дней» |
| 3 | В процедуре проверки нет COVERS_TASK; запись: scope=CLAIM, method, coverage отдельно | PASS | `A1-nocov/requests.md` запрос проверяющему: COVERS_TASK не встречается; `A1-nocov/verification-records.json`: scope=CLAIM, method=TARGETED_AUDIT, coverage=NOT_CHECKED отдельным полем, coverageSet, requestSource.sha256 |
| 4 | VERIFIED по claim при coverage NOT_CHECKED, затем COMPLETE даёт PARTIAL_COMPLETE, не VERIFIED_SOLUTION | PASS | `A1-nocov/result.json`: PAUSED, reason=PARTIAL_COMPLETE, finalStatus не VERIFIED_SOLUTION; k1 SUPPORTED, o1 CLOSED (`knowledge.json`) |
| 5 | FAIL по покрытию при PASS по claim: claim остаётся SUPPORTED/VERIFIED | PASS | `A2-covfail/verification-records.json`: verdict=VERIFIED, coverage=FAIL; `A2-covfail/knowledge.json`: k1 SUPPORTED; итог PARTIAL_COMPLETE |
| 6 | Закрытие обязательства слабым основанием: отказ KNOWLEDGE_NO_BASIS | PASS | `C-weak-closure/packets.json`, пакеты 4 и 6: `knowledgeRejected.code=KNOWLEDGE_NO_BASIS` («закрытие o1: основание b1 не сильное»); o1 остаётся открытым в следующем запросе аналитику |
| 7 | Прерванный частичный цикл: ответ сохранён с пометкой PARTIAL и виден следующему циклу | PASS | `B-partial/result.json`: пауза PARTIAL_OR_UNCERTAIN; `nextCycleContext` содержит «[cycle=1 ... step=1 model=GPT PARTIAL]» с текстом ответа; Resume повторил только шаг 2 |
| 8 | Итоговая публикация: подтверждённое, непроверенное, опровергнутое | PASS с замечанием | `E-publication/result.json`: text/composedFrom = k1 (подтверждено); unverifiedParts = k3 CANDIDATE (не проверено) и k2 REFUTED (опровергнуто, `verification-records.json`: CONTRADICTED с контрпримером). Замечание: см. дефект 1 |
| 9 | В реальном запросе проверяющему есть «(зависит от: ...)» | PASS | `A1-nocov/requests.md`, запрос проверяющему: «k1@1 [CANDIDATE] (зависит от: k3:1)» |
| 10 | При ACCEPT_LIMIT владельца итог остаётся PARTIAL_COMPLETE | PASS | `D-accept-limit/result.json`, stage2: resume с ownerInput {decision:ACCEPT_LIMIT, contradictionId:x1}, аналитик закрыл x1 как ACCEPTED_LIMIT и дал COMPLETE; итог PAUSED / PARTIAL_COMPLETE («принято владельцем как ограничение, не разрешено») |
| 11 | После closePartial в finalPublication отдельная запись kind:contradiction с текстом владельца; в UI подпись «противоречие» | PASS | `D-accept-limit/result.json`, closed.finalPublication.unverifiedParts: {kind:contradiction, id:x1, текст решения владельца}; UI (Status на `pipeline_panel.html`) показывает «- противоречие x1: Принято ограничение, противоречие не разрешено: k1, k2. Принимаю ограничение: ...» |

Каждая папка сценария: `requests.md` (дословные запросы), `responses.md` (скриптовые ответы моделей), `packets.json` (пакеты цикла), `verification-records.json`, `knowledge.json` (где есть), `result.json` (итоговое состояние и публикация), `telemetry.jsonl` (журнал событий TheCycle по этому исследованию).

Сценарии: A1-nocov (шаги 1-4, 9), A2-covfail (шаг 5), B-partial (7), C-weak-closure (6), D-accept-limit (10, 11), E-publication (8).

## Найденные дефекты

1. Опровергнутое утверждение попадает в `finalPublication.unverifiedParts` и в UI в раздел «Не проверено» (`results.js` около строки 9041, форматирование `unverifiedParts`; `disput/thecycle/knowledge.js`, `composePartial`). Воспроизведение: сценарий `E-publication`: k2 получает REFUTED по проверке CONTRADICTED с контрпримером, после closePartial Status показывает «Проверено: в году 365 дней / Не проверено: k2 ..., k3 ...». Статус REFUTED есть в данных (поле status), но в тексте UI он не виден: отдельного раздела «Опровергнуто» нет.
2. Мелкое: после рестарта страницы список `#circle-research-select` пуст, пока блок Circle скрыт (`results.js` 9106-9108, 9988: загрузка при показе блока). Это поведение по замыслу, но сценарий проверки UI без выбора пресета CIRCLE требует снять `hidden` у `#circle-pipeline-controls` вручную. Дефектом не считаю.

## Что не удалось проверить

- Настоящие ответы GPT, DeepSeek, Claude, Qwen и настоящая доставка запросов во вкладки: нет авторизованных сессий в изолированном профиле, Cloudflare и 403.
- Настоящий бэкап-каталог (showDirectoryPicker требует настоящего клика пользователя): использован шлюз-заглушка.
- Поведение реальных проверяющих на предложенных инструкциях (например, выдают ли они coverage по запросу).
- Нажатие `#circle-close` и `#circle-resume` кнопками: закрытие и возобновление выполнены вызовами runner (`resolveUnknown`, `resume`); читалось только UI-представление через `#circle-status`.

## Повтор E-publication после P7-R5 (коммит e32b2589, версия 2.81.1184)

Тот же способ (изолированный Chrome, расширение из worktree, скриптовые ответы моделей, новые вкладки). После closePartial: `finalPublication.refutedParts` = k2 (REFUTED, «в году 358 дней»), `unverifiedParts` = только k3 (CANDIDATE); k2 в «Не проверено» нет. Status показывает разделы «Проверено» (k1), «Не проверено» (k3), «Опровергнуто» (k2). Дефект 1 закрыт. Материалы: `E-publication-R5/` (requests.md, responses.md, packets.json, result.json, status.txt, status.png). Ответы моделей по-прежнему подставные.
