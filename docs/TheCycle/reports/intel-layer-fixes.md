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

## Независимая проверка

Проверяющий: Claude Opus 5.5 (независимо от автора). Код не менялся. База для сравнения — отдельный worktree на `7400d33b` (создан через `mktemp -d`, оставлен).

ВЕРДИКТ: доработать. Блокирующих находок нет; три существенные.

### Что подтверждено

- Новые тесты (разбор решения, N1, F1, F2, F3, F4, F5, F6, F7, F9, F10) падают на `7400d33b` и проходят на HEAD. Старые тесты v3 обновлены по смыслу нормы (PARTIAL_COMPLETE, стагнация без реестра, отказ KNOWLEDGE_WEAK_BASIS), не подогнаны под код.
- F3 нулевое состояние стагнирует; F6 не шлёт принятые шаги заново и не применяет `resumeFrom` при UNKNOWN, BUDGET_EXHAUSTED, `unresolvedBatchIds` (проба: фаза RECONCILE, повторной отправки нет); F7 задание проверяющего остаётся префиксом; F5 `tests/thecycle-legacy-runner.js` закрывает только паузу PARTIAL_COMPLETE.

### Находки

Существенно

1. `disput/thecycle/knowledge.js`, `groundedStrong`: основание не привязано к утверждению. Проверка смотрит только, что `ref.cycleId` — цикл verify с вердиктом VERIFIED/PASS/CONTRADICTED. Проба: verify-цикл, проверявший утверждение A@1, одновременно обосновывает SUPPORTED для другого утверждения B и REFUTED для A. F1 закрыт по форме, не по существу: слабое утверждение можно «поднять» чужой проверкой.
2. F1, видимость отказа: `KNOWLEDGE_WEAK_BASIS` пишется в `packet.knowledgeRejected`, но аналитик его не видит (проба: следующий запрос аналитика не содержит отказа, `refusalBlock` в `circle-runtime.js` покрывает только DECISION_FORMAT_INVALID). Аналитик может бесконечно повторять отклонённую дельту; от этого спасает только STAGNATION.
3. Документы F10: поле «Лимит знаков запроса» (и «Лимит при продолжении») отсутствует в `docs/Agents/agent-extension-pages-spec.md` (строка 109, перечень элементов Circle) и в `docs/Pipeline scenarios/basic-windows.md`. Обновлены только `docs/TheCycle/*`. Нарушено правило проекта «менять поведение — обновлять документы в том же коммите».

Незначительно

4. `disput/thecycle/circle-policy.js`, строка 4, `ANALYST_PROMPT`: текст о SUPPORTED/REFUTED («основание EXPERT_CONFIRMATION, REPRODUCIBLE_CHECK или OWNER_EVIDENCE») не обновлён под F1: код требует ссылку на цикл verify с вердиктом, промпт этого не говорит. Усиливает находку 2.
5. OWNER_EVIDENCE: `fold` принимает аргумент, источника записей нет (автор указал сам). F1 закрыт для путей через verify; путь через владельца недоступен.
6. `tests/thecycle-legacy-runner.js`: обёртка скрывает паузу PARTIAL_COMPLETE в шести старых наборах, поэтому они не проверяют, что без обёртки цикл останавливается на паузе. Покрытие паузы есть только в `thecycle-g3-policy` («F5») и `thecycle-f6-partial`.

### Тесты

- `node --test tests/thecycle-*.test.js`: HEAD 313/313; база `7400d33b` 297/297 (старые тесты) — регрессий нет.
- Jest `tests/basic-*`, `basic-schema-guide`, `basic-docs-refs`, `circle-resume-buttons*`: 750/750 на HEAD и на базе.
- Живые прогоны не делались.

### Доставка (п. 5)

- Ветка `claude/intel-layer-fixes`: 30 файлов, +634/-120 относительно `7400d33b`; `7400d33b` — предок текущей рабочей линии.
- Рабочая линия основного чекаута — `codex/zero-test-failures`; её вершина `7400d33b`, то есть вперёд не ушла, ff-слияние возможно.
- Незакоммиченное в основном чекауте: `styles/pipeline.css` (изменён) и неотслеживаемые `docs/TheCycle/Review/`, `docs/TheCycle/TheCycle-GLOBAL-PLAN v3.md`, `docs/TheCycle/TheCycle-REMAINING-WORK-PLAN-v3.md`, `docs/TheCycle/runs/P7-live_2026-11-28/`, HTML независимого экспертного разбора. Файлов ветки они не пересекают (ветка не трогает `styles/pipeline.css` и перечисленные пути); при ff-слиянии не затираются.

## Повторная проверка

Проверяющий: Claude Opus 5.5. Код не менялся. Проверены коммиты `8c136c62`, `9366c822`, `d8c14e0b`, `8fd2f062`.

### Доработка (было, стало, коммит)

1. Существенная 1 (основание не привязано к утверждению), `8c136c62`. Стало: `groundedStrong(b, ctx, target, claim)` засчитывает основание только при `rec.claimRef` с тем же id и ревизией не ниже текущей, независимости не `UNPROVEN`, направлении SUPPORTED — VERIFIED/PASS, REFUTED — CONTRADICTED/FAIL; OWNER_EVIDENCE — запись `{basisId, claimId}` с тем же id утверждения. Тест `F1+` в `tests/thecycle-knowledge.test.js` (чужой claimRef, обратное направление, UNPROVEN, нет claimRef, чужой claimId владельца). Общий PASS цикла при FAIL по утверждению невозможен: VERIFIED требует все проверки PASS (`parseVerification`), у цикла одна `claimRef`.
2. Существенная 2 (отказ невидим), `d8c14e0b`, тест `8fd2f062`. Стало: `knowledgeRefusalBlock` в `circle-runtime.js` добавляет к запросу аналитика код и message (id утверждения в начале) отказа последнего аналитического цикла, message режется до 300 знаков с меткой `[…обрезано]`; блок вычитается из места под знания и сводку, то есть входит в лимит. Тест f11 безусловный (`maxPromptChars: 16000`, три хода без `if`).
3. Существенная 3 (документы), `d8c14e0b`: поля описаны в `docs/Agents/agent-extension-pages-spec.md` и в новом разделе `basic-windows.md`; умолчание 48000, минимум 2000, обе страницы — совпадает с `pipeline_panel.html` и `result_new.html` (id `circle-resume-budget`, `circle-resume-chars`, min 1/2000).
4. Незначительная 4 (`ANALYST_PROMPT`), `8c136c62`: добавлено «Статусы утверждений: SUPPORTED/REFUTED допустимы только с basisRefs на основание, ref.cycleId которого — цикл проверки именно этого утверждения … Ответ участника даёт не выше DISPUTED.» Верно и коротко; тест в `thecycle-g3-decision`.
5. R04, `9366c822`: лимит 10000 → 11000 в тесте «summary that fits». Проверка по-прежнему различает границы: рядом остаются тест усечения (30000 знаков при 10000, метка «сводка сокращена») и тест «шаблон не помещается» (5000, пауза до отправки). Оговорка: граница чувствительна к длине промпта, любая его правка снова потребует подстройки.

### Находки

Существенно

1. `disput/thecycle/knowledge.js`, `groundedStrong`/`applyDelta` (сравнение ревизии): основание засчитывается и тогда, когда текст утверждения сменили после проверки. Проба: цикл 1 — `k1@1 «A верно»`, цикл 2 — verify VERIFIED по `k1@1`, цикл 3 — дельта `k1 rev 2` с текстом «СОВСЕМ ДРУГОЕ верно», SUPPORTED, основание из цикла 2: принято, статус SUPPORTED на непроверенном тексте. Причина: `claim.rev` берётся как ревизия до дельты (1), проверка `1 >= 1` проходит; текст проверенного (`rec.claim`) не сравнивается с новым `statement`. Это обходит F2 (смена текста должна сбрасывать в CANDIDATE) через F1. Аналогично слабое место на COMPLETE (`circle-policy.js`, ~строка 411: `c.rev < m[2]` пропускает более новую ревизию), но там текст сверяется с `rec.claim` строкой выше, поэтому COMPLETE защищён. Нужно: в `groundedStrong` сравнивать `normStatement(rec.claim)` с новым текстом утверждения.

Незначительно

2. `circle-runtime.js`, `knowledgeRefusalBlock`: при нехватке места блок не сокращается, а вычитается из места; если места нет — пауза `CIRCLE_CONTEXT_LIMIT` (не молча, но не «сокращение с меткой»). Блок ограничен (около 400 знаков), риск малый.
3. `basic-windows.md`: для «Лимита знаков запроса» не указан максимум 1000000 из `max` в HTML; для лимита вызовов максимум 10000 указан.

### Тесты

- `node --test tests/thecycle-*.test.js`: 317/317.
- Полный Jest (`npx jest --config tests/jest.config.js`): 5005 пройдено, 27 пропущено, 0 упало (484 набора из 495, 11 пропущены).
- f11 на коде `7400d33b` (старая версия): 0 прошло, 2 упало, то есть без правки тесты падают.

ВЕРДИКТ: доработать. Блокирует 0, существенно 1, незначительно 2. Пункты 1–5 списка доработки выполнены; остаётся смена текста после проверки (находка 1).
