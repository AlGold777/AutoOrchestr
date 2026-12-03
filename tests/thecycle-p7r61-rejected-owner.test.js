'use strict';
// P7-R6.1: после KNOWLEDGE_REJECTED владелец может дать структурированный вывод по утверждению (привязка к id@rev).
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, json } = require('./thecycle-g3-fixture.js');
const K = require('../disput/thecycle/knowledge.js');

const REF = 'cycle=1 step=1 model=GPT';
const kn = { claims: [{ id: 'k1', rev: 1, statement: 'x=1', status: 'CANDIDATE', basisRefs: [] }] };
const wait = json({ action: 'WAIT_OWNER', reason: 'нужен ответ', refs: [REF], question: 'x=1 верно?', knowledge: kn, claimRef: 'k1@1' });
const badComplete = json({ action: 'COMPLETE', reason: 'готово', refs: [REF], verifies: 'k1',
  knowledge: { claims: [{ id: 'k1', rev: 2, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['nope'] }] } });
const okComplete = json({ action: 'WAIT_OWNER', reason: 'ок', refs: [REF], question: 'дальше?' });

async function rejected() {
  const x = await fixture({ models: ['GPT'], analystAnswers: [wait, badComplete, okComplete] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 20 });
  assert.equal(r.state.lastDecision.reason, 'WAIT_OWNER');
  const r2 = await x.runner.resume(r.researchId, { ownerInput: { text: 'принимаю' } });
  return { x, r, r2 };
}

test('KNOWLEDGE_REJECTED несёт claimRef действующей ревизии и привязка владельца работает', async () => {
  const { x, r, r2 } = await rejected();
  const st = await x.store.load(r.researchId);
  assert.equal(st.lastDecision.reason, 'KNOWLEDGE_REJECTED', JSON.stringify(r2.state?.lastDecision));
  assert.equal(st.lastDecision.detail.claimRef, 'k1@1');
  const b = await x.store.ownerBinding(r.researchId);
  assert.deepEqual({ id: b.claimId, rev: b.claimRev }, { id: 'k1', rev: 1 });
});

test('вывод владельца после KNOWLEDGE_REJECTED пишется как OWNER_EVIDENCE с привязкой, не как VERIFIED', async () => {
  const { x, r } = await rejected();
  await x.runner.resume(r.researchId, { ownerInput: { text: 'Проверил вручную: x=1', result: 'PASS' } });
  const st = await x.store.load(r.researchId);
  const e = st.ownerEvidence.at(-1);
  assert.equal(e.claimId, 'k1'); assert.equal(e.claimRev, 1); assert.equal(e.text, 'Проверил вручную: x=1');
  assert.ok(!st.finalStatus || st.finalStatus !== 'VERIFIED_SOLUTION');
});

test('без вывода (только текст) привязки к утверждению нет; без KNOWLEDGE_REJECTED привязки нет', async () => {
  const x = await fixture({ models: ['GPT'], analystAnswers: [json({ action: 'WAIT_OWNER', reason: 'r', refs: [REF], question: 'q?', knowledge: kn })] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 20 });
  assert.equal(await x.store.ownerBinding(r.researchId), null);
  await assert.rejects(() => x.runner.resume(r.researchId, { ownerInput: { text: 't', result: 'PASS' } }), /CIRCLE_INPUT_INVALID/);
});

test('FAIL владельца с контрпримером после KNOWLEDGE_REJECTED: происхождение сохранено, статус утверждения сам не меняется на REFUTED', async () => {
  const { x, r } = await rejected();
  await x.runner.resume(r.researchId, { ownerInput: { text: 'Контрпример: при x=2 утверждение x=1 ложно', result: 'FAIL', procedureRef: 'подстановка x=2' } });
  const st = await x.store.load(r.researchId);
  const e = st.ownerEvidence.at(-1);
  assert.equal(e.claimId, 'k1'); assert.equal(e.claimRev, 1);
  assert.match(e.text, /Контрпример/);
  assert.notEqual(st.finalStatus, 'VERIFIED_SOLUTION');
  const k = await K.load(x.store, st, st.lastCommittedPacket);
  assert.notEqual(k.claims.k1.status, 'REFUTED');
});

test('FAIL без текста-контрпримера и метод без результата отклоняются', async () => {
  const { x, r } = await rejected();
  await assert.rejects(() => x.runner.resume(r.researchId, { ownerInput: { text: 'метод', procedureRef: 'm' } }), /CIRCLE_INPUT_INVALID/);
  const st = await x.store.load(r.researchId);
  assert.ok(!(st.ownerEvidence || []).some((e) => e.result === 'FAIL'));
});

// P7-R6.2: запрос аналитика содержит инструкцию применить запись владельца; следуя ей, закрытие принимается, но не даёт VERIFIED.
test('R6.2: блок владельца подсказывает смену статуса и закрытие с covers; следование подсказке принимается', async () => {
  const x = await fixture({ models: ['GPT'], analystAnswers: [
    json({ action: 'WAIT_OWNER', reason: 'нужен ответ', refs: [REF], question: 'x=1 верно?', claimRef: 'k1@1',
      knowledge: { obligations: [{ id: 'o1', rev: 1, requirementRef: 'R1', statement: 'x=1', status: 'OPEN' }],
        claims: [{ id: 'k1', rev: 1, statement: 'x=1', status: 'CANDIDATE', basisRefs: [] }] } }),
    json({ action: 'COMPLETE', reason: 'владелец подтвердил', refs: [REF], verifies: 'k1',
      knowledge: { obligations: [{ id: 'o1', rev: 2, requirementRef: 'R1', statement: 'x=1', status: 'CLOSED', closeBasisRefs: ['owner-1'] }],
        claims: [{ id: 'k1', rev: 2, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['owner-1'], covers: ['o1'] }],
        bases: [{ id: 'owner-1', kind: 'OWNER_EVIDENCE', ref: { cycleId: 1, claimId: 'k1' }, provenance: { role: 'owner' } }] } }),
  ] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 20 });
  await x.runner.resume(r.researchId, { ownerInput: { text: 'x=1', result: 'PASS', procedureRef: 'подстановка' } });
  const st = await x.store.load(r.researchId);
  const e = st.ownerEvidence.at(-1);
  assert.equal(e.claimId, 'k1');
  assert.notEqual(st.lastDecision.reason, 'KNOWLEDGE_REJECTED', JSON.stringify(st.lastDecision));
  assert.notEqual(st.finalStatus, 'VERIFIED_SOLUTION');
  const P = require('../disput/thecycle/circle-policy.js');
  const text = (P.ownerBlockText || (() => ''))(st.ownerEvidence);
  assert.match(text, /как применить owner-1/);
  assert.match(text, /covers/);
  assert.match(text, /closeBasisRefs/);
  assert.match(text, /status SUPPORTED/);
});

test('R6.2: публикация называет вывод владельца основанием и не даёт VERIFIED_SOLUTION', () => {
  const s = { taskVersion: 1, needsReassessment: [], obligations: {}, contradictions: {}, claims: { k1: { id: 'k1', rev: 2, statement: 'x=1', status: 'SUPPORTED' } } };
  const ev = [{ basisId: 'owner-2', claimId: 'k1', claimRev: 2, claim: 'x=1', result: 'PASS', taskVersion: 1, text: 'ок' }];
  const pub = K.composePartial(s, ev, 1);
  assert.match(pub.method, /вывод владельца, не независимая проверка: k1 \(owner-2\)/);
  assert.ok(K.isPublication(pub));
  assert.equal(pub.level, undefined);
  assert.equal(K.composePartial(s, [], 1).method, undefined);
});
