'use strict';
// P7 (D1-D7): закрытие обязательств и устойчивость статуса утверждений при отзыве оснований.
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../disput/thecycle/knowledge.js');

const basis = (id, cycle, kind, ref = {}, extra = {}) => ({ id, kind, ref: { cycleId: cycle, runId: 'r' + cycle, eventId: 'e', ...ref }, provenance: { model: 'M', role: 'work' }, ...extra });
// P7-R3: запись проверки несёт набор результатов с covers проверенной ревизии (covers по умолчанию — o1).
const covSet = (claimRef, covers) => { const m = /^(.+)@(\d+)$/.exec(claimRef || ''); return m ? { taskVersion: 1, claims: [{ id: m[1], rev: Number(m[2]), covers }], obligations: [] } : undefined; };
const rec = (cycleId, knowledge, verdict, claimRef, claim, covers = ['o1']) => ({ fresh: true, cycleId, pipelineRef: 'p:verify:c' + (cycleId - 1), decision: { detail: { verificationRecord: { verdict, claimRef, independence: 'DIFFERENT_MODEL', claim, coverageSet: covSet(claimRef, covers) } } }, knowledge });
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const T = 'A верно';
const o1 = { id: 'o1', rev: 1, requirementRef: 'R1', status: 'OPEN' };
const close = (rev, refs) => ({ id: 'o1', rev, status: 'CLOSED', closeBasisRefs: refs });
const c1 = (extraBases = [], claims) => rec(1, { bases: [basis('b1', 1, 'EXPERT_CONFIRMATION', { claimId: 'k1' }), ...extraBases], obligations: [o1, { id: 'o2', rev: 1, requirementRef: 'R2', status: 'OPEN' }],
  claims: claims || [{ id: 'k1', rev: 1, statement: T, status: 'SUPPORTED', basisRefs: ['b1'], covers: ['o1'] }] }, 'VERIFIED', 'k1@1', T);
const fold = (...p) => K.fold(p);

test('D1: закрытие частичным основанием или ответом модели отклонено', () => {
  const partial = { id: 'bp', kind: 'EXPERT_CONFIRMATION', ref: { cycleId: 2 }, provenance: { model: 'M' }, partial: true };
  assert.equal(code(() => fold(c1(), { fresh: true, cycleId: 2, knowledge: { bases: [partial], obligations: [close(2, ['bp'])] } })), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(() => fold(c1(), { fresh: true, cycleId: 2, knowledge: { bases: [basis('bm', 2, 'MODEL_ANSWER')], obligations: [close(2, ['bm'])] } })), 'KNOWLEDGE_NO_BASIS');
  // без привязки к обязательству или утверждению сильное основание не закрывает (P7-R1)
  assert.equal(code(() => fold(c1(), rec(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION')], obligations: [close(2, ['b2'])] }, 'VERIFIED', 'k1@1', T))), 'KNOWLEDGE_NO_BASIS');
  const ok = fold(c1(), rec(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [close(2, ['b2'])] }, 'VERIFIED', 'k1@1', T));
  assert.equal(ok.obligations.o1.status, 'CLOSED');
});

test('D2: нерелевантное основание не закрывает обязательство', () => {
  // основание привязано к другому обязательству
  assert.equal(code(() => fold(c1(), rec(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1', obligationId: 'o2' })], obligations: [close(2, ['b2'])] }, 'VERIFIED', 'k1@1', T))), 'KNOWLEDGE_NO_BASIS');
  // основание утверждения в статусе DISPUTED
  const disputed = rec(2, { bases: [basis('bd', 2, 'MODEL_ANSWER')], claims: [{ id: 'k1', rev: 2, statement: T, status: 'DISPUTED', basisRefs: ['bd'] }] }, 'INSUFFICIENT', 'k1@1', T);
  assert.equal(code(() => fold(c1(), disputed, rec(3, { bases: [basis('b3', 3, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [close(2, ['b3'])] }, 'VERIFIED', 'k1@1', T))), 'KNOWLEDGE_NO_BASIS');
  // одно основание не закрывает второе обязательство молча: covers утверждения называет только o1
  const first = rec(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [close(2, ['b2'])] }, 'VERIFIED', 'k1@1', T);
  assert.equal(code(() => fold(c1(), first, { fresh: true, cycleId: 3, knowledge: { obligations: [{ id: 'o2', rev: 2, status: 'CLOSED', closeBasisRefs: ['b2'] }] } })), 'KNOWLEDGE_NO_BASIS');
});

test('D3: переоткрытие обнуляет closeBasisRefs', () => {
  const s = fold(c1(), rec(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [close(2, ['b2'])] }, 'VERIFIED', 'k1@1', T), { fresh: true, cycleId: 3, knowledge: { obligations: [{ id: 'o1', rev: 3, status: 'OPEN' }] } });
  assert.deepEqual(s.obligations.o1.closeBasisRefs, []);
  assert.equal(s.obligations.o1.status, 'OPEN');
});

test('D5: потеря одного основания при сохранении другого сильного статус не меняет', () => {
  const owner = [{ basisId: 'b0', claimId: 'k1', result: 'PASS', claim: T, claimRev: 1 }];
  const both = rec(1, { bases: [basis('b0', 1, 'OWNER_EVIDENCE'), basis('b1', 1, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k1', rev: 1, statement: T, status: 'SUPPORTED', basisRefs: ['b0', 'b1'] }] }, 'VERIFIED', 'k1@1', T);
  const s = K.fold([both, { fresh: true, cycleId: 2, knowledge: {} }], [], []); // запись владельца отсутствует, журнал проверки остаётся
  assert.equal(s.claims.k1.status, 'SUPPORTED');
  assert.deepEqual(s.needsReassessment, []);
  // единственное основание (запись владельца) потеряно — статус не теряется молча: помета
  const only = { fresh: true, cycleId: 1, knowledge: { bases: [basis('b0', 1, 'OWNER_EVIDENCE')], claims: [{ id: 'k1', rev: 1, statement: T, status: 'SUPPORTED', basisRefs: ['b0'] }] } };
  const withOwner = K.fold([only, { fresh: true, cycleId: 2, knowledge: {} }], [], owner);
  assert.deepEqual(withOwner.needsReassessment, []);
  const st = K.applyDelta(withOwner, {}, 3, { packets: new Map([[1, only]]), ownerEvidence: [] });
  assert.equal(st.claims.k1.status, 'SUPPORTED');
  assert.deepEqual(st.needsReassessment, ['claim:k1']);
});

test('D4/D5: позднее CONTRADICTED помечает SUPPORTED утверждение и закрытое по нему обязательство', () => {
  const closeP = rec(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [close(2, ['b2'])] }, 'VERIFIED', 'k1@1', T);
  const before = fold(c1(), closeP);
  assert.deepEqual(before.needsReassessment, []);
  const s = fold(c1(), closeP, rec(3, {}, 'CONTRADICTED', 'k1@1', T));
  assert.equal(s.claims.k1.status, 'SUPPORTED');
  assert.deepEqual(s.needsReassessment, ['claim:k1', 'obligation:o1']);
  assert.equal(K.claimStands(s, s.claims.k1, []), false);
});

test('D7: пометка снимается только новой ревизией со свежим основанием', () => {
  const p1 = c1(), p3 = rec(3, {}, 'CONTRADICTED', 'k1@1', T);
  const rewrite = { fresh: true, cycleId: 4, knowledge: { claims: [{ id: 'k1', rev: 2, statement: T, status: 'SUPPORTED', basisRefs: ['b1'] }] } };
  assert.deepEqual(fold(p1, { fresh: true, cycleId: 2, knowledge: {} }, p3, rewrite).needsReassessment, ['claim:k1']);
  const fresh = rec(5, { bases: [basis('b5', 5, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k1', rev: 3, statement: T, status: 'SUPPORTED', basisRefs: ['b5'] }] }, 'VERIFIED', 'k1@3', T);
  const s = fold(p1, { fresh: true, cycleId: 2, knowledge: {} }, p3, rewrite, { fresh: true, cycleId: 4, knowledge: {} }, fresh);
  assert.deepEqual(s.needsReassessment, []);
});
