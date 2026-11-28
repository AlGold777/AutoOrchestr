# Исправления интеллектуального слоя TheCycle

## Часть 1: решения и знания

ГИПОТЕЗА: подтверждена. Все семь находок воспроизводились падающим тестом и закрыты в `disput/thecycle/circle-policy.js` и `disput/thecycle/knowledge.js`.

ДАННЫЕ:

1. Разбор решения (`parseDecision`/`candidates`). Было: непарсящийся внешний объект с `action` пропускался, брался вложенный. Стало: внешний объект не разбирается — `DECISION_FORMAT_INVALID`, вложенные не рассматриваются (то же для `verdict`); ограда ```json и текст вокруг работают. Тест: `tests/thecycle-g3-decision.test.js` («F-parse»). Коммит `b9174465`.
2. N1. Было: кто ответил и кто независим считалось по id участника. Стало: везде `v.model || key` (`answeredModels`, `modelsOfRefs`, исключение автора, FRESH_TAB_OTHER_MODEL). Тест: `tests/thecycle-g3-verify.test.js` (два участника GPT с разными id). Коммит `118b2b59`.
3. F1. Было: SUPPORTED/REFUTED принимались по любому «сильному» основанию. Стало: нужен `ref.cycleId` цикла verify с вердиктом VERIFIED/PASS или запись OWNER_EVIDENCE (аргумент `ownerEvidence` у `fold`; источника записей пока нет). Иначе у существующего утверждения — отказ `KNOWLEDGE_WEAK_BASIS` в `knowledgeRejected`, статус остаётся; новое — CANDIDATE. Основание от ответа участника даёт не выше DISPUTED. Тест: `tests/thecycle-knowledge.test.js`. Коммит `c51f4a81`.
4. F2. Было: смена `statement` сохраняла статус. Стало: без свежего сильного основания статус сбрасывается в CANDIDATE. Тест там же. Коммит `c51f4a81`.
5. F3. Было: STAGNATION и BUDGET_RESERVE работали только при непустом реестре. Стало: не зависят от `dyn.used`, нулевое состояние тоже стагнирует; отклонённая дельта текущего цикла считается как отсутствие изменений. Тест: `tests/thecycle-g3-policy.test.js` («F3»). Коммит `eeab95f1`.
6. F4. Было: id оснований входили в подпись продвижения, цикл с новым основанием считался продвижением. Стало: убраны из `knowledgeSig`. Тест: `tests/thecycle-g3-policy.test.js` («F4»). Коммит `495dd0c1`.
7. F9. Было: текст утверждения резался `slice(0,300)` молча, `omitted:0`. Стало: метка «…[обрезано]», строка в тексте и `manifest.truncated`; порядок: обязательства, противоречия, утверждения, частичные данные. Тест: `tests/thecycle-knowledge.test.js` («F9»). Коммит `9bb7ab07`.

Тесты v3, которые закрепляли старое поведение и обновлены: `tests/thecycle-g3-policy.test.js` (P4, отклонённая дельта, #103 теперь `BUDGET_RESERVE`), `tests/thecycle-g3-verify.test.js`, `tests/thecycle-knowledge.test.js`, `tests/thecycle-g3-r01-r05.test.js`, `tests/thecycle-g5-acceptance.test.js` (60 CONTINUE без знаний теперь стагнируют, цикл аналитика пересматривает утверждение), `tests/thecycle-resume-recovery.test.js`.

Документы: `docs/TheCycle/TheCycle-contracts-v3-minimal.md` (переходы, стагнация, резерв, продвижение, проекция), `docs/TheCycle/TheCycle-architecture-v0.3.md` (DECISION_FORMAT_INVALID).

ВЛИЯНИЕ НА ПЛАН: часть 2 (`state-store.js`, `circle-runtime.js`, `controller.js`, `circle-context.js`) не затронута и не заблокирована. Пустой прогон теперь останавливается раньше (по STAGNATION/BUDGET_RESERVE), а не на 40 из 40 вызовов. Производителя OWNER_EVIDENCE нужно добавить в части 2.

НЕ ПРОВЕРЕНО: живые прогоны не делались. Файлы части 2 не менялись.

## Часть 2: ход цикла и Resume

ГИПОТЕЗА: подтверждена. Пять находок (F5, F6, F7, F9, F10) воспроизводились падающим тестом и закрыты; OWNER_EVIDENCE не подключён — источника записей нет (см. открытый вопрос).

ДАННЫЕ:

1. F5. Было: COMPLETE без доказанной проверки сразу закрывал исследование как `PARTIAL`. Стало: пауза `PARTIAL_COMPLETE`; закрывает только владелец существующей кнопкой «Закрыть исследование» (`closePartial`, итог `COMPLETED`/`PARTIAL`, причина `OWNER_CLOSED_PARTIAL`); «Продолжить» идёт дальше. Новых кнопок нет. Тест: `tests/thecycle-g3-policy.test.js` («F5»). Коммит `fd427de1`.
2. F6. Было: после паузы `PARTIAL_OR_UNCERTAIN` Resume слал цикл заново целиком, ответы неполного цикла в контекст не попадали. Стало: Resume продолжает тот же цикл — принятые шаги берутся из отчёта (`resumeFrom` в `basic-adapter.js`, вызовы вычитаются из оценки), повторяется только недоделанное; ответы неполного цикла идут в контекст следующих циклов с пометкой `PARTIAL` в метке. Пакет `PARTIAL_RECOVERY` без записанного результата по-прежнему не доказательство. Тест: `tests/thecycle-f6-partial.test.js`. Коммит `4642cfe1`.
3. F7. Было: после `DECISION_FORMAT_INVALID` Resume повторял платный запрос молча. Стало: Resume сначала перечитывает сохранённый ответ (бесплатно); пригоден — решение принимается без запроса (`reevaluate` в `store.decide`); негоден — повторный запрос аналитика и проверяющего несёт блок с кодом и причинами (`circle-runtime.js`, `refusalBlock`); задание проверяющего остаётся префиксом, независимость не теряется. Тест: `tests/thecycle-f7-resume-reasons.test.js`. Коммит `14f888c6`.
4. F10. Было: Resume менял только `maxCalls`. Стало: `resume(id,{maxPromptChars})` (минимум 2000) заменяет сохранённый лимит и действует дальше; в обеих страницах добавлено поле «Лимит знаков запроса» рядом с «Лимит при продолжении». Умолчание 48000 не менялось. Тест: `tests/thecycle-f10-prompt-limit.test.js`. Коммит `027f05fc`.
5. F9. Было: строки без места (`room<64`) и старые циклы пропадали молча. Стало: в тексте метка `[CIRCLE: пропущено ответов: …]`, в `onContext` — `omitted` и `omittedCycles`; метка вмещается в лимит за счёт последних строк. Тест: `tests/thecycle-f9-context-omitted.test.js`. Коммит `b4a1dcfc`.
6. OWNER_EVIDENCE: открытый вопрос. Ответа владельца на WAIT_OWNER состояние не хранит (Resume ничего не принимает на вход), поэтому в `fold` передавать нечего; интерфейс не добавлялся. Нужно решение, где владелец вводит ответ и в каком поле он хранится.

Тесты v3, которые закрепляли старое поведение и обновлены: `tests/thecycle-g3-policy.test.js` (тесты 1 и 2, проверка DECISION_RECORD_INVALID), `tests/thecycle-g4-resume.test.js` (комментарий о PARTIAL_RECOVERY); остальные старые сценарии (g3-fixture, g4-restore, g4-reread, g5-acceptance, restore-resume, resume-recovery) идут через `tests/thecycle-legacy-runner.js`, который сам закрывает паузу `PARTIAL_COMPLETE`.

Документы: `docs/TheCycle/TheCycle-contracts-v3-minimal.md` (PARTIAL_COMPLETE, Resume и PARTIAL, лимит знаков, метка пропусков), `docs/TheCycle/TheCycle-architecture-v0.3.md` (DECISION_FORMAT_INVALID при Resume).

ВЛИЯНИЕ НА ПЛАН: единственный способ завершить исследование без проверки — кнопка владельца; автоматический COMPLETE остался только для VERIFIED_SOLUTION. Блокирует закрытие F1 до тех пор, пока нет источника OWNER_EVIDENCE.

НЕ ПРОВЕРЕНО: живые прогоны не делались; движок `custom-engine.js` не менялся. Тесты: `node --test tests/thecycle-*.test.js` — 313 пройдено, 0 упало; Jest (`circle-resume-buttons`, `basic-schema-guide`, `basic-docs-refs`) — 38 пройдено.
