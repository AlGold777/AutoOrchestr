'use strict';
// S7 (E): стагнация считается по подтверждённым результатам; CONTINUE и VERIFY идут в одной серии.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, json } = require('./thecycle-g3-fixture.js');
const REF = 'cycle=1 step=1 model=GPT';
const proc = [{ id: 'p1', check: 'пересчитать' }];
const work = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }] }] };
const claim = (n, status = 'CANDIDATE') => ({ claims: [{ id: 'k1', rev: n, statement: 'утверждение ' + n, status, basisRefs: [] }] });
const cont = (n) => json({ action: 'CONTINUE', reason: 'ещё', refs: [REF], knowledge: claim(n) });
const verify = (n) => json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'утверждение ' + n, procedure: proc, knowledge: claim(n) });
const insufficient = json({ verdict: 'INSUFFICIENT', checks: [{ id: 'p1', result: 'FAIL', evidence: 'нет' }, { id: 'COVERS_TASK', result: 'FAIL', evidence: 'нет' }], limitations: [] });
const run = async (analystAnswers) => {
  const x = await fixture({ models: ['GPT', 'Claude', 'Qwen'], workSchema: work, analystAnswers, verifierAnswers: [insufficient, insufficient] });
  return { x, r: await x.runner.start({ task: 'Solve it', maxCalls: 40 }) };
};

test('S7 E: CONTINUE и VERIFY чередуются, знания меняются, подтверждённых результатов нет: CONTINUE на пределе останавливается', async () => {
  const { r } = await run([cont(1), verify(2), cont(3), cont(4)]);
  assert.equal(r.state.phase, 'PAUSED');
  assert.equal(r.state.lastDecision.reason, 'STAGNATION');
});

test('S7 E: VERIFY на пределе разрешён', async () => {
  const { r } = await run([cont(1), cont(2), verify(3), json({ action: 'WAIT_OWNER', reason: 'стоп', refs: [], question: 'q' })]);
  assert.notEqual(r.state.lastDecision.reason, 'STAGNATION');
  assert.ok(r.state.lastCommittedPacket >= 6);
});
