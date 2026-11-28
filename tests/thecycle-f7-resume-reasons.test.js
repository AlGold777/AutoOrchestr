'use strict';
// F7: после DECISION_FORMAT_INVALID повторный платный запрос несёт причины отказа; сначала сохранённый ответ читается заново.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, json, isAnalyst, isVerifier } = require('./thecycle-g3-fixture.js');
const REF = 'cycle=1 step=1 model=GPT';
const proc = [{ id: 'p1', check: 'пересчитать' }];
const work2 = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }, { name: 'DeepSeek' }] }] };
const verifyDS = json({ action: 'VERIFY', reason: 'r', refs: ['cycle=1 step=1 model=DeepSeek'], claim: 'x=1', procedure: proc });
const cont = json({ action: 'CONTINUE', reason: 'ещё', refs: [REF] });

test('F7: повторный запрос аналитика после DECISION_FORMAT_INVALID называет код и причины отказа', async () => {
  const x = await fixture({ analystAnswers: ['просто текст', cont, json({ action: 'WAIT_OWNER', reason: 'r', refs: [], question: 'q?' })] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 10 });
  assert.equal(r.state.lastDecision.reason, 'DECISION_FORMAT_INVALID');
  const errors = r.state.lastDecision.detail.errors;
  assert.ok(errors.length >= 1);
  const analysts = () => x.sent.filter((s) => isAnalyst(s.text));
  assert.equal(analysts().length, 1); assert.doesNotMatch(analysts()[0].text, /DECISION_FORMAT_INVALID/);
  await x.runner.resume(r.researchId);
  assert.equal(analysts().length >= 2, true);
  assert.match(analysts()[1].text, /DECISION_FORMAT_INVALID/);
  assert.ok(analysts()[1].text.includes(errors[0]));
});

test('F7: повторный запрос проверяющего несёт причины отказа и не теряет независимость', async () => {
  const good = json({ verdict: 'VERIFIED', checks: [{ id: 'p1', result: 'PASS', evidence: 'e' }, { id: 'COVERS_TASK', result: 'PASS', evidence: 'c' }], limitations: [] });
  const x = await fixture({ models: ['GPT', 'DeepSeek', 'Qwen'], workSchema: work2, analystAnswers: [verifyDS, cont], verifierAnswers: ['не JSON', good] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal(r.state.lastDecision.reason, 'DECISION_FORMAT_INVALID');
  const errors = r.state.lastDecision.detail.errors;
  await x.runner.resume(r.researchId);
  const verifiers = x.sent.filter((s) => isVerifier(s.text));
  assert.equal(verifiers.length, 2);
  assert.match(verifiers[1].text, /DECISION_FORMAT_INVALID/); assert.ok(verifiers[1].text.includes(errors[0]));
  assert.match(verifiers[1].text, /ИСХОДНАЯ ЗАДАЧА:\nSolve it/);
  const rec = (await x.store.getPacket(r.researchId, 3)).decision?.detail?.verificationRecord || (await x.store.getPacket(r.researchId, 4))?.decision?.detail?.verificationRecord;
  assert.ok(rec); assert.equal(rec.independence, 'FRESH_TAB_OTHER_MODEL');
});

test('F7: Resume сначала перечитывает сохранённый ответ; пригодный ответ принимается без нового платного запроса', async () => {
  const real = require('../disput/thecycle/circle-policy.js');
  let analystEvaluations = 0;
  const policyOverride = { ...real, createPolicy: (o) => { const p = real.createPolicy(o); return async (a) => {
    if (real.roleOf(o.registry, a.packet?.pipelineRef) === 'analyst' && analystEvaluations++ === 0) return { action: 'PAUSE', reason: 'DECISION_FORMAT_INVALID', detail: { errors: ['ложный отказ'] } };
    return p(a); }; } };
  const x = await fixture({ policyOverride, analystAnswers: [cont, json({ action: 'WAIT_OWNER', reason: 'r', refs: [], question: 'q?' })] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 10 });
  assert.equal(r.state.lastDecision.reason, 'DECISION_FORMAT_INVALID');
  const before = x.sent.length;
  const again = await x.runner.resume(r.researchId);
  // ответ был пригоден: решение принято по сохранённому тексту, аналитику повторно не писали, пошёл следующий рабочий цикл
  assert.equal(isAnalyst(x.sent[before].text), false); // первым ушёл рабочий запрос, а не повтор аналитику
  assert.doesNotMatch(x.sent.slice(before).map((s) => s.text).join('\n'), /предыдущий ответ отклонён/);
  assert.equal((await x.store.getPacket(r.researchId, 2)).decisionHistory[0].reason, 'DECISION_FORMAT_INVALID');
  assert.equal((await x.store.getPacket(r.researchId, 2)).decision.action, 'CONTINUE');
});
