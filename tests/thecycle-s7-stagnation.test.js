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

const stratSchema = (task) => ({ schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }], task }] });
const wait = json({ action: 'WAIT_OWNER', reason: 'стоп', refs: [], question: 'q' });
const change = (n, extra) => json({ action: 'CHANGE_STRATEGY', reason: 'смена', refs: [REF], knowledge: claim(n), ...extra });

test('S7 E: CHANGE_STRATEGY рвёт серию', async () => {
  // без разрыва четвёртый CONTINUE подряд (после двух CONTINUE, смены и ещё двух) остановился бы по STAGNATION
  const { r } = await run([cont(1), cont(2), change(3, { schema: stratSchema('A') }), cont(4), cont(5), wait]);
  assert.equal(r.state.lastDecision.reason, 'WAIT_OWNER');
});

test('S7 E: rollbackTo рвёт серию', async () => {
  const { r } = await run([cont(1), cont(2), change(3, { rollbackTo: 1 }), cont(4), cont(5), wait]);
  assert.equal(r.state.lastDecision.reason, 'WAIT_OWNER');
});

test('S7 E: подтверждённый результат (SUPPORTED в знаниях) обнуляет серию', async () => {
  const sup = { bases: [{ id: 'b2', kind: 'REPRODUCIBLE_CHECK', ref: { cycleId: 7, step: 1, model: 'Qwen' }, provenance: { model: 'Qwen', role: 'verify' } }],
    claims: [{ id: 'k1', rev: 4, statement: 'утверждение 3', status: 'SUPPORTED', basisRefs: ['b2'] }] };
  const verified = json({ verdict: 'VERIFIED', checks: [{ id: 'p1', result: 'PASS', evidence: 'e' }, { id: 'COVERS_TASK', result: 'PASS', evidence: 'e' }], limitations: [] });
  const x = await fixture({ models: ['GPT', 'Qwen'], workSchema: work, verifierAnswers: [verified],
    analystAnswers: [cont(1), cont(2), verify(3), json({ action: 'CONTINUE', reason: 'ещё', refs: [REF], knowledge: sup }), cont(5), cont(6), wait] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 60 });
  assert.equal(r.state.lastDecision.reason, 'WAIT_OWNER', JSON.stringify(r.state.lastDecision));
});

// P7 (2.81.1177): новая независимая проверка — прогресс, повтор того же утверждения — нет.
const supported = json({ verdict: 'SUPPORTED', checks: [{ id: 'p1', result: 'PASS', evidence: 'пересчитано' }, { id: 'COVERS_TASK', result: 'PASS', evidence: 'покрывает' }], limitations: [] });
const runWith = async (analystAnswers, verifierAnswers) => {
  const x = await fixture({ models: ['GPT', 'Claude', 'Qwen'], workSchema: work, analystAnswers, verifierAnswers });
  return x.runner.start({ task: 'Solve it', maxCalls: 40 });
};
test('P7: независимая проверка SUPPORTED прерывает серию стагнации, тот же результат без проверки — нет', async () => {
  const a = await runWith([cont(1), verify(2), cont(3), cont(4)], [supported]);
  assert.notEqual(a.state.lastDecision?.reason, 'STAGNATION');
  const b = await runWith([cont(1), verify(2), cont(3), cont(4)], [insufficient]);
  assert.equal(b.state.lastDecision.reason, 'STAGNATION');
});
test('P7: повторная проверка того же утверждения с тем же вердиктом прогрессом не считается', async () => {
  const same = (n) => json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'утверждение 2', procedure: proc, knowledge: claim(n) });
  const r = await runWith([cont(1), same(2), same(3), cont(4), cont(5), cont(6), cont(7)], [supported, supported, supported]);
  assert.equal(r.state.phase, 'PAUSED');
  assert.equal(r.state.lastDecision.reason, 'STAGNATION');
});
