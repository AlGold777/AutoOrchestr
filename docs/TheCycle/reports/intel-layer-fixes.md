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
