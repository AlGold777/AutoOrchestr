'use strict';
// S7: признак новой вкладки по всей цепочке: адаптер (newTabByModel) -> DISPATCH_RESPONSE -> newTabObserved -> независимость проверки.
const test = require('node:test');
const assert = require('node:assert/strict');
const { closePartial, fixture, json } = require('./thecycle-g3-fixture.js');
const { newTabByModel } = require('../disput/thecycle/basic-adapter.js');

const REF = 'cycle=1 step=1 model=GPT';
const proc = [{ id: 'p1', check: 'пересчитать' }, { id: 'p2', check: 'найти контрпример' }];
const cover = { id: 'COVERS_TASK', result: 'PASS', evidence: 'covers' };
const verdict = () => json({ verdict: 'VERIFIED', checks: [{ id: 'p1', result: 'PASS', evidence: 'e' }, { id: 'p2', result: 'PASS', evidence: 'e' }], limitations: [], coverage: { result: 'PASS', evidence: 'covers' } });
const work2 = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }, { name: 'DeepSeek' }] }] };
const kn = { claims: [{ id: 'k1', rev: 1, statement: 'x=1', status: 'CANDIDATE', basisRefs: [] }] };
const sup = { bases: [{ id: 'b2', kind: 'EXPERT_CONFIRMATION', ref: { cycleId: 3, step: 1, model: 'Qwen' }, provenance: { model: 'Qwen', role: 'verify' } }], claims: [{ id: 'k1', rev: 2, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['b2'] }] };
const verifyDS = () => json({ action: 'VERIFY', reason: 'r', refs: ['cycle=1 step=1 model=DeepSeek'], claim: 'x=1', procedure: proc, knowledge: kn });
const completeK = () => json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: sup });

const independence = async (openedBefore, newPagesModels) => {
  const x = await fixture({ models: ['GPT', 'DeepSeek', 'Qwen'], workSchema: work2, analystAnswers: [verifyDS(), completeK()], verifierAnswers: [verdict()],
    newTabOf: (name) => newTabByModel([name], openedBefore, newPagesModels)[name] });
  let r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  if (r.state.phase !== 'COMPLETED') r = await closePartial(x.runner, r);
  return (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord.independence;
};

test('модель добавлена этим запросом — FRESH_TAB_OTHER_MODEL', async () => {
  assert.equal(await independence([], ['Qwen']), 'FRESH_TAB_OTHER_MODEL');
});

test('вкладка уже была у владельца — DIFFERENT_MODEL', async () => {
  assert.equal(await independence(['Qwen'], ['Qwen']), 'DIFFERENT_MODEL');
});

test('контекст другого прогона (список новых пустой) — DIFFERENT_MODEL', async () => {
  assert.equal(await independence([], []), 'DIFFERENT_MODEL');
});

// B: пустой ответ проверяющего повторяется один раз в новой вкладке; независимость и признак новой вкладки сохраняются.
test('проверяющий: пустой первый ответ и повтор в новой вкладке — FRESH_TAB_OTHER_MODEL', async () => {
  let asked = 0;
  const x = await fixture({ models: ['GPT', 'DeepSeek', 'Qwen'], workSchema: work2, analystAnswers: [verifyDS(), completeK()], verifierAnswers: [verdict(), verdict()],
    newTabOf: () => true, unanswered: (name) => name === 'Qwen' && ++asked === 1 });
  let r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  if (r.state.phase !== 'COMPLETED') r = await closePartial(x.runner, r);
  assert.equal(x.sent.filter((s) => s.model === 'Qwen').length, 2);
  assert.equal((await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord.independence, 'FRESH_TAB_OTHER_MODEL');
});
