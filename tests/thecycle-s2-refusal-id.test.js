'use strict';
// S2: сокращённый блок отказа несёт id записи для всех форм сообщений знаний (список форм — по местам fail(...) в knowledge.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../disput/thecycle/knowledge.js');

const basis = (id, cycleId = 1) => ({ id, kind: 'MODEL_ANSWER', ref: { cycleId, step: 1, model: 'GPT' }, provenance: { model: 'GPT', role: 'work' } });
const ob = (o) => ({ rev: 1, status: 'OPEN', requirementRef: 'task', ...o });
const err = (fn) => { try { fn(); } catch (e) { return e; } assert.fail('ожидалась ошибка'); };
const apply = (state, delta, cycle = 2) => K.applyDelta(state, delta, cycle, {});
const withBasis = () => apply(K.emptyState(), { bases: [basis('b1')] }, 2);

// Каждая форма: [ожидаемый id, фабрика ошибки].
const forms = {
  'basis с недопустимым cycleId (BAD_REF «basis b9»)': ['b9', () => apply(K.emptyState(), { bases: [basis('b9', 7)] }, 2)],
  'повтор basis': ['b1', () => apply(withBasis(), { bases: [basis('b1')] }, 2)],
  'obligation без requirementRef (BAD_REF «obligation o1 …»)': ['o1', () => apply(K.emptyState(), { obligations: [{ id: 'o1', rev: 1, status: 'OPEN' }] }, 2)],
  'derivedFrom': ['zz', () => apply(K.emptyState(), { obligations: [{ id: 'o1', rev: 1, status: 'OPEN', derivedFrom: 'zz', derivationReason: 'r' }] }, 2)],
  'obligation REV_INVALID': ['o1', () => apply(K.emptyState(), { obligations: [ob({ id: 'o1', rev: 5 })] }, 2)],
  'закрытие обязательства без основания': ['o1', () => apply(apply(K.emptyState(), { obligations: [ob({ id: 'o1' })] }, 2), { obligations: [{ id: 'o1', rev: 2, status: 'CLOSED', closeBasisRefs: [] }] }, 3)],
  'claim REV_INVALID': ['c1', () => apply(K.emptyState(), { claims: [{ id: 'c1', rev: 3, statement: 's', status: 'CANDIDATE', basisRefs: [] }] }, 2)],
  'basisRefs claim': ['c1', () => apply(K.emptyState(), { claims: [{ id: 'c1', rev: 1, statement: 's', status: 'CANDIDATE', basisRefs: ['nope'] }] }, 2)],
  'WEAK_BASIS «id: текст»': ['c1', () => apply(apply(withBasis(), { claims: [{ id: 'c1', rev: 1, statement: 's', status: 'CANDIDATE', basisRefs: ['b1'] }] }, 2), { bases: [basis('b2', 2)], claims: [{ id: 'c1', rev: 2, statement: 's', status: 'SUPPORTED', basisRefs: ['b2'] }] }, 3)],
  'claimRefs противоречия': ['c7', () => apply(K.emptyState(), { contradictions: [{ id: 'k1', rev: 1, status: 'OPEN', claimRefs: ['c7', 'c8'] }] }, 2)],
};

for (const [name, [id, make]] of Object.entries(forms)) {
  test('refusalId: ' + name, () => {
    const e = err(make);
    assert.equal(K.refusalId(e.code, e.message), id, e.code + ' | ' + e.message);
  });
}

// Формы, которые трудно получить через applyDelta без длинной подготовки, проверяются по тексту сообщения из knowledge.js.
test('refusalId: остальные формы сообщений', () => {
  const cases = [
    ['KNOWLEDGE_NO_BASIS', 'KNOWLEDGE_NO_BASIS: смена статуса c3', 'c3'],
    ['KNOWLEDGE_NO_BASIS', 'KNOWLEDGE_NO_BASIS: нет нового основания c3', 'c3'],
    ['KNOWLEDGE_NO_BASIS', 'KNOWLEDGE_NO_BASIS: снятие o2 без причины', 'o2'],
    ['KNOWLEDGE_NO_BASIS', 'KNOWLEDGE_NO_BASIS: противоречие k4', 'k4'],
    ['KNOWLEDGE_BAD_REF', 'KNOWLEDGE_BAD_REF: dependsOn c1@2', 'c1'],
    ['KNOWLEDGE_REV_INVALID', 'KNOWLEDGE_REV_INVALID: contradiction k4', 'k4'],
    ['KNOWLEDGE_SHAPE_INVALID', 'KNOWLEDGE_SHAPE_INVALID: повтор basis b1', 'b1'],
    ['KNOWLEDGE_OWNER_ONLY', 'KNOWLEDGE_OWNER_ONLY: o1', 'o1'],
    ['KNOWLEDGE_BAD_REF', 'KNOWLEDGE_BAD_REF: obligation o1 без requirementRef/derivedFrom', 'o1'],
    ['KNOWLEDGE_BAD_REF', 'KNOWLEDGE_BAD_REF: derivedFrom x', 'x'],
    ['KNOWLEDGE_SHAPE_INVALID', 'KNOWLEDGE_SHAPE_INVALID: claim', null],
    ['KNOWLEDGE_SHAPE_INVALID', 'KNOWLEDGE_SHAPE_INVALID: более 200 записей', null],
  ];
  for (const [code, message, id] of cases) assert.equal(K.refusalId(code, message), id, message);
});
