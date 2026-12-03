'use strict';
// P7-R2 (P1): FAIL принимается как контрпример только с полем counterexample; формулы отсутствия подтверждения — не контрпример.
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../disput/thecycle/knowledge.js');
const { parseVerification, VERIFIER_PROMPT, verificationText } = require('../disput/thecycle/circle-policy.js');
const { json } = require('./thecycle-g3-fixture.js');

const proc = [{ id: 'p1', check: 'пересчитать' }];
const opt = { procedure: proc, independence: 'FRESH_TAB_OTHER_MODEL' };
const ans = (checks) => json({ verdict: 'CONTRADICTED', checks, limitations: [] });
const fail = (evidence, counterexample) => ({ id: 'p1', result: 'FAIL', evidence, ...(counterexample === undefined ? {} : { counterexample }) });

test('P1-R2: FAIL без counterexample не даёт CONTRADICTED', () => {
  const r = parseVerification(ans([fail('при n=4 равенство неверно: 16≠15')]), opt);
  assert.equal(r.verdict, 'INSUFFICIENT');
  assert.match(r.downgrades.join(), /контрпример/);
});
const CX = { input: 'n=4', expected: '15', actual: '16' };
test('P1-R2: конкретный контрпример принят и сохранён', () => {
  const r = parseVerification(ans([fail('расчёт', CX)]), opt);
  assert.equal(r.verdict, 'CONTRADICTED');
  assert.deepEqual(r.checks[0].counterexample, CX);
});
test('P1-R2: формулы отсутствия подтверждения — не контрпример', () => {
  for (const f of ['Не удалось подтвердить равенство', 'Недостаточно данных', 'Не подтверждено', 'Не могу проверить', 'Нет данных', 'Unable to verify', 'Cannot verify this', 'Not verified']) {
    for (const cx of [{ ...CX, actual: f }, { ...CX, expected: f }, { ...CX, input: f }]) {
      assert.equal(parseVerification(ans([fail('расчёт', cx)]), opt).verdict, 'INSUFFICIENT', f);
    }
    assert.equal(parseVerification(ans([fail(f, CX)]), opt).verdict, 'INSUFFICIENT', f);
  }
});
test('P1-R2: expected равен actual (после trim, пробелов и регистра) — не контрпример', () => {
  for (const [e, a] of [['15', '15'], [' 15 ', '15'], ['Ответ  Да', 'ответ да']]) {
    const r = parseVerification(ans([fail('расчёт', { input: 'n=4', expected: e, actual: a })]), opt);
    assert.notEqual(r.verdict, 'CONTRADICTED', e + '/' + a);
    assert.equal(K.isCounterexample({ result: 'FAIL', evidence: 'x', counterexample: { input: 'n', expected: e, actual: a } }), false);
  }
});
test('P1-R2: формула отсутствия подтверждения в любом месте evidence — не контрпример', () => {
  for (const ev of ['Расчёт по таблице: не удалось подтвердить значение', 'Итог: недостаточно данных для вывода']) {
    const r = parseVerification(ans([fail(ev, CX)]), opt);
    assert.notEqual(r.verdict, 'CONTRADICTED', ev);
  }
  assert.equal(K.isCounterexample({ result: 'FAIL', evidence: 'при n=4 равенство неверно', counterexample: CX }), true);
  // обычные слова внутри данных формулой не считаются
  for (const ev of ['результат unable to parse input при n=4', 'условие не выполнено в строке 3', 'условие не выполнен для n=4']) assert.equal(K.isCounterexample({ result: 'FAIL', evidence: ev, counterexample: CX }), true, ev);
  assert.equal(K.isCounterexample({ result: 'FAIL', counterexample: { input: 'unable to parse', expected: 'ошибка: не выполнен вход', actual: 'ok' } }), true);
});
test('P1-R2: counterexample не объект с input, expected, actual или с пустым полем — не контрпример', () => {
  for (const cx of ['  ', 5, 'При n=4 получено 16', { input: 'x' }, { input: 'x', expected: '1', actual: ' ' }, { input: '', expected: '1', actual: '2' }, [], null])
    assert.equal(parseVerification(ans([fail('e', cx)]), opt).verdict, 'INSUFFICIENT');
});
test('P1-R2: CONTRADICTED без независимой проверки (ниже DIFFERENT_MODEL) не принимается', () => {
  for (const independence of ['UNPROVEN', 'SAME_MODEL', undefined]) {
    const r = parseVerification(ans([fail('расчёт', CX)]), { procedure: proc, independence });
    assert.notEqual(r.verdict, 'CONTRADICTED', String(independence));
  }
  assert.equal(parseVerification(ans([fail('расчёт', CX)]), { procedure: proc, independence: 'DIFFERENT_MODEL' }).verdict, 'CONTRADICTED');
});
test('P1-R2: VERIFIER_PROMPT требует counterexample', () => {
  assert.match(VERIFIER_PROMPT, /counterexample/);
  assert.match(VERIFIER_PROMPT, /входные данные/);
});
test('P1-R2: verificationText показывает контрпример аналитику', () => {
  const rec = { verdict: 'CONTRADICTED', independence: 'DIFFERENT_MODEL', claim: 'c', claimRef: 'k1@1', checks: [{ id: 'p1', result: 'FAIL', evidence: 'e', counterexample: { input: 'x=2', expected: '4', actual: '3' } }] };
  assert.match(verificationText(rec, 3), /контрпример: вход x=2; ожидалось 4; получено 3/);
});

// groundedStrong для REFUTED: только FAIL с counterexample; старые записи читаются, но REFUTED не обосновывают.
const T = 'A верно';
const basis = (id, cycle) => ({ id, kind: 'EXPERT_CONFIRMATION', ref: { cycleId: cycle, runId: 'r', eventId: 'e', claimId: 'k1' }, provenance: { model: 'M', role: 'verify' } });
const rec = (cycleId, verdict, checks) => ({ cycleId, pipelineRef: 'p:verify:c' + (cycleId - 1), decision: { detail: { verificationRecord: { verdict, claimRef: 'k1@1', independence: 'DIFFERENT_MODEL', claim: T, checks } } }, knowledge: { bases: [basis('b2', cycleId)], claims: [{ id: 'k1', rev: 2, statement: T, status: 'REFUTED', basisRefs: ['b2'] }] } });
const cand = { cycleId: 1, knowledge: { bases: [{ id: 'bm', kind: 'MODEL_ANSWER', ref: { cycleId: 1 }, provenance: { model: 'M', role: 'work' } }], claims: [{ id: 'k1', rev: 1, statement: T, status: 'CANDIDATE', basisRefs: ['bm'] }] } };
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const run = (checks) => { const r = rec(2, 'CONTRADICTED', checks); return () => K.fold([cand, { ...r, fresh: false }]); };

test('P1-R2: REFUTED обосновывает только FAIL с counterexample', () => {
  const good = K.fold([cand, rec(2, 'CONTRADICTED', [{ id: 'p1', result: 'FAIL', evidence: 'e', counterexample: { input: 'x=2', expected: '4', actual: '3' } }])]);
  assert.equal(good.claims.k1.status, 'REFUTED');
  // старая запись (evidence без counterexample): читается без падения, но REFUTED не обосновывает
  const old = K.fold([cand, rec(2, 'CONTRADICTED', [{ id: 'p1', result: 'FAIL', evidence: 'при n=4 неверно' }])]);
  assert.ok(old.needsReassessment.includes('claim:k1'));
  assert.ok(!good.needsReassessment.includes('claim:k1'));
  // новое решение (fresh) без контрпримера не создаёт REFUTED
  for (const checks of [[{ id: 'p1', result: 'FAIL', evidence: 'при n=4 неверно' }], [{ id: 'p1', result: 'FAIL', evidence: 'e', counterexample: { input: 'x=2', expected: '4', actual: 'не удалось подтвердить' } }]])
    assert.equal(code(() => K.fold([cand, { ...rec(2, 'CONTRADICTED', checks), fresh: true }])), 'KNOWLEDGE_WEAK_BASIS');
  assert.equal(code(() => K.fold([cand, { ...rec(2, 'CONTRADICTED', [{ id: 'p1', result: 'FAIL', evidence: 'e', counterexample: { input: 'x=2', expected: '4', actual: '3' } }]), fresh: true }])), null);
});
test('ревью 2 (2): формулы отсутствия подтверждения в любом месте любого поля отклоняются; данные без проверочного глагола допустимы', () => {
  const bad = ['не удалось получить результат', 'нет данных о результате', 'Проверка не выполнена', 'не могу воспроизвести', '15 (не удалось проверить)', '15 — не удалось проверить',
    'не удаётся проверить', 'cannot be verified', 'it cannot verify the result', 'unable to confirm', 'not verified', 'значение 15, could not reproduce', 'Результат: not able to obtain'];
  for (const v of bad) {
    assert.equal(K.isCounterexample({ result: 'FAIL', evidence: v, counterexample: CX }), false, 'evidence: ' + v);
    for (const f of ['input', 'expected', 'actual']) assert.equal(K.isCounterexample({ result: 'FAIL', evidence: 'ok', counterexample: { ...CX, [f]: v } }), false, f + ': ' + v);
  }
  for (const v of ['unable to parse input', 'условие не выполнено в строке 3', 'cannot divide by zero', 'нет данных в таблице за 2020']) {
    assert.equal(K.isCounterexample({ result: 'FAIL', evidence: v, counterexample: CX }), true, 'evidence: ' + v);
    assert.equal(K.isCounterexample({ result: 'FAIL', evidence: 'ok', counterexample: { ...CX, actual: v } }), true, 'actual: ' + v);
  }
});
