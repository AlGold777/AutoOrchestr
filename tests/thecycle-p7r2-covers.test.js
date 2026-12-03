'use strict';
// P7-R2 (P4): указание obligationId — не доказательство; закрытие допускается только если утверждение само объявляет covers:[id обязательства].
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../disput/thecycle/knowledge.js');
const policyApi = require('../disput/thecycle/circle-policy.js');

const basis = (id, cycle, kind, ref = {}, extra = {}) => ({ id, kind, ref: { cycleId: cycle, runId: 'r' + cycle, eventId: 'e', ...ref }, provenance: { model: 'M', role: 'work' }, ...extra });
// P7-R3: запись проверки несёт набор результатов с covers проверенной ревизии (covers по умолчанию — o1).
const covSet = (claimRef, covers) => { const m = /^(.+)@(\d+)$/.exec(claimRef || ''); return m ? { taskVersion: 1, claims: [{ id: m[1], rev: Number(m[2]), covers }], obligations: [] } : undefined; };
const rec = (cycleId, knowledge, verdict, claimRef, claim, covers = ['o1']) => ({ fresh: true, cycleId, pipelineRef: 'p:verify:c' + (cycleId - 1), decision: { detail: { verificationRecord: { verdict, claimRef, independence: 'DIFFERENT_MODEL', claim, coverageSet: covSet(claimRef, covers) } } }, knowledge });
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const T = 'A верно';
const o1 = { id: 'o1', rev: 1, requirementRef: 'R1', status: 'OPEN' };
const o2 = { id: 'o2', rev: 1, requirementRef: 'R2', status: 'OPEN' };
const close = (id, rev, refs) => ({ id, rev, status: 'CLOSED', closeBasisRefs: refs });
const fold = (...p) => K.fold(p);
// k1 SUPPORTED по проверке; covers задаётся параметром; обязательства o1, o2 открыты.
const c1 = (covers) => rec(1, { bases: [basis('b1', 1, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [o1, o2],
  claims: [{ id: 'k1', rev: 1, statement: T, status: 'SUPPORTED', basisRefs: ['b1'], ...(covers ? { covers } : {}) }] }, 'VERIFIED', 'k1@1', T, covers || []);
const closeBy = (ref, id = 'o1', covers = ['o1']) => (rec(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', ref)], obligations: [close(id, 2, ['b2'])] }, 'VERIFIED', 'k1@1', T, covers));

test('P4-R2: закрытие без covers отклоняется (даже с obligationId и claimId)', () => {
  assert.equal(code(() => fold(c1(), closeBy({ obligationId: 'o1' }))), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(() => fold(c1(), closeBy({ obligationId: 'o1', claimId: 'k1' }))), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(() => fold(c1(), closeBy({ claimId: 'k1' }))), 'KNOWLEDGE_NO_BASIS');
});
test('P4-R2: covers на другое обязательство отклоняется', () => {
  assert.equal(code(() => fold(c1(['o2']), closeBy({ claimId: 'k1' }))), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(() => fold(c1(['o2']), closeBy({ obligationId: 'o1', claimId: 'k1' }))), 'KNOWLEDGE_NO_BASIS');
});
test('P4-R2: covers на это обязательство закрывает; одно утверждение может покрывать несколько', () => {
  assert.equal(fold(c1(['o1']), closeBy({ claimId: 'k1' })).obligations.o1.status, 'CLOSED');
  assert.equal(fold(c1(['o1']), closeBy({ claimRef: 'k1@1' })).obligations.o1.status, 'CLOSED');
  const both = fold(c1(['o1', 'o2']), closeBy({ claimId: 'k1' }, 'o1', ['o1', 'o2']), rec(3, { bases: [basis('b3', 3, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [close('o2', 2, ['b3'])] }, 'VERIFIED', 'k1@1', T, ['o1', 'o2']));
  assert.deepEqual([both.obligations.o1.status, both.obligations.o2.status], ['CLOSED', 'CLOSED']);
});
test('P4-R2: covers должен быть списком непустых уникальных строк', () => {
  for (const bad of ['o1', [1], ['o1', 'o1'], [' ']]) assert.equal(code(() => fold(c1(bad))), 'KNOWLEDGE_SHAPE_INVALID');
});
test('P4-R2: слабое, partial и устаревшее основание отклоняется даже с covers', () => {
  assert.equal(code(() => fold(c1(['o1']), closeBy({ claimId: 'k1' }).knowledge && { fresh: true, cycleId: 2, knowledge: { bases: [basis('b2', 2, 'MODEL_ANSWER', { claimId: 'k1' })], obligations: [close('o1', 2, ['b2'])] } })), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(() => fold(c1(['o1']), rec(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1' }, { partial: true })], obligations: [close('o1', 2, ['b2'])] }, 'VERIFIED', 'k1@1', T))), 'KNOWLEDGE_NO_BASIS');
  // устаревшая ревизия: k1 переведено в rev 2 без covers (новая ревизия объявляет covers пустым), claimRef на rev 1
  const r2 = rec(3, { bases: [basis('b5', 3, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k1', rev: 2, statement: T, status: 'SUPPORTED', basisRefs: ['b5'], covers: ['o1'] }] }, 'VERIFIED', 'k1@2', T);
  const stale = rec(4, { bases: [basis('b6', 4, 'EXPERT_CONFIRMATION', { claimRef: 'k1@1' })], obligations: [close('o1', 2, ['b6'])] }, 'VERIFIED', 'k1@1', T);
  assert.equal(code(() => fold(c1(['o1']), { fresh: true, cycleId: 2, knowledge: {} }, r2, stale)), 'KNOWLEDGE_NO_BASIS');
});
test('P4-R2: если новая ревизия утверждения снимает covers, закрытое обязательство уходит на переоценку', () => {
  const closed = fold(c1(['o1']), closeBy({ claimId: 'k1' }));
  assert.ok(!closed.needsReassessment.includes('obligation:o1'));
  const r2 = rec(3, { bases: [basis('b5', 3, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k1', rev: 2, statement: T, status: 'SUPPORTED', basisRefs: ['b5'], covers: [] }] }, 'VERIFIED', 'k1@2', T);
  const after = fold(c1(['o1']), closeBy({ claimId: 'k1' }), r2);
  assert.ok(after.needsReassessment.includes('obligation:o1'));
});
test('P4-R2: ANALYST_PROMPT объясняет covers', () => {
  assert.match(policyApi.ANALYST_PROMPT, /covers/);
  assert.match(policyApi.ANALYST_PROMPT, /без covers закрытие отклоняется/);
});

test('P4-R2: смена ревизии при том же тексте без новой проверки: старая проверка новые covers не закрывает', () => {
  // k1@1 проверен и SUPPORTED; ревизия 2 того же текста добавляет covers на o2 без новой проверки
  const rev2 = { fresh: true, cycleId: 2, knowledge: { claims: [{ id: 'k1', rev: 2, statement: T, status: 'SUPPORTED', basisRefs: ['b1'], covers: ['o1', 'o2'] }] } };
  const viaOld = rec(3, { bases: [basis('b3', 3, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [close('o2', 2, ['b3'])] }, 'VERIFIED', 'k1@1', T);
  assert.equal(code(() => fold(c1(['o1']), rev2, viaOld)), 'KNOWLEDGE_NO_BASIS');
  // проверка именно новой ревизии (k1@2) закрывает, если ревизия подкреплена новой записью проверки
  const v2 = rec(3, { bases: [basis('b3', 3, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], claims: [{ id: 'k1', rev: 3, statement: T, status: 'SUPPORTED', basisRefs: ['b3'], covers: ['o1', 'o2'] }], obligations: [close('o2', 2, ['b3'])] }, 'VERIFIED', 'k1@3', T, ['o1', 'o2']);
  assert.equal(fold(c1(['o1']), rev2, v2).obligations.o2.status, 'CLOSED');
});
