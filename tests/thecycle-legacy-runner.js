'use strict';
// Тесты до v3 ожидали, что COMPLETE аналитика сразу закрывает прогон (F5). Теперь это пауза PARTIAL_COMPLETE,
// закрывает владелец. Обёртка закрывает такую паузу сразу, чтобы старые сценарии проверяли своё, а не F5.
const { createCircleRunner: create } = require('../disput/thecycle/circle-runtime.js');
const closeIfPartial = (runner) => async (result) => {
  if (result?.state?.phase === 'PAUSED' && result.state.lastDecision?.reason === 'PARTIAL_COMPLETE') {
    return runner.resolveUnknown(result.researchId || result.state.researchId, 'close');
  }
  return result;
};
function createCircleRunner(deps) {
  const runner = create(deps);
  const close = closeIfPartial(runner);
  return Object.freeze({ ...runner, start: async (...a) => close(await runner.start(...a)), resume: async (...a) => close(await runner.resume(...a)) });
}
module.exports = { createCircleRunner, rawCreateCircleRunner: create };
