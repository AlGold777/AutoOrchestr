# P7: ограничения записи проверки

- `method` в записи проверки всегда `TARGETED_AUDIT`, `scope` всегда `CLAIM`. Других методов и областей код не определяет.
- `INDEPENDENT_REPRODUCTION` не реализован и нигде не объявляется.
- `contextManifest` в записи не хранится. Фактический запрос проверяющему восстанавливается по журналу отправки `DISPATCH_PROMPT`; запись ссылается на него полем `requestSource`. Если запрос восстановить нельзя, `requestSource` пуст, а покрытие `NOT_CHECKED`.
- Покрытие совокупного решения (`coverageSet`) ограничено 40 результатами, текст каждого — 500 знаков. При превышении `truncated`, покрытие `NOT_CHECKED`, `VERIFIED_SOLUTION` не присваивается.
- В проверенную часть публикации попадают только claims с записью VERIFIED и результаты владельца PASS (`verifiedClaimIds`). Остальные SUPPORTED идут в `unverifiedParts`, REFUTED — в `refutedParts`.
- Вне `composePartial` в `knowledge.js` правка одна: в `groundedStrong` для REFUTED требуется FAIL с непустым evidence.
