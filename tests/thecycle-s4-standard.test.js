'use strict';
// S4: стандарт исследования (№7), уровень записи проверки и COMPLETE по стандарту (№3, №8), метод и результат во вводе владельца (№13).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { closePartial, fixture, json } = require('./thecycle-g3-fixture.js');
const { createFakeIndexedDB } = require('./thecycle-fake-idb.js');
const { createStateStore } = require('../disput/thecycle/state-store.js');
const { restore } = require('../disput/thecycle/restore-service.js');
const policyApi = require('../disput/thecycle/circle-policy.js');
const K = require('../disput/thecycle/knowledge.js');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const REF = 'cycle=1 step=1 model=GPT';
const proc = [{ id: 'p1', check: 'пересчитать' }, { id: 'p2', check: 'найти контрпример' }];
const cover = { id: 'COVERS_TASK', result: 'PASS', evidence: 'covers' };
const verdict = (evidence = 'e') => json({ verdict: 'VERIFIED', checks: [{ id: 'p1', result: 'PASS', evidence }, { id: 'p2', result: 'PASS', evidence }], limitations: [], coverage: { result: 'PASS', evidence: 'covers' } });
const work2 = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }, { name: 'DeepSeek' }] }] };
const THREE = ['GPT', 'DeepSeek', 'Qwen'];
const claim = (rev, status = 'CANDIDATE', basis = []) => ({ id: 'k1', rev, statement: 'x=1', status, basisRefs: basis });
const kn = (rev = 1) => ({ claims: [claim(rev)] });
const sup = (rev, cycle) => ({ bases: [{ id: 'b' + cycle, kind: 'EXPERT_CONFIRMATION', ref: { cycleId: cycle, step: 1, model: 'Qwen' }, provenance: { model: 'Qwen', role: 'verify' } }], claims: [claim(rev, 'SUPPORTED', ['b' + cycle])] });
const verifyDS = (knowledge = kn()) => json({ action: 'VERIFY', reason: 'r', refs: ['cycle=1 step=1 model=DeepSeek'], claim: 'x=1', procedure: proc, knowledge });
const complete = (knowledge) => json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge });
const waitOwner = (extra = {}) => json({ action: 'WAIT_OWNER', reason: 'нужен метод', refs: [REF], question: 'запусти метод и сообщи результат', ...extra });
const GOOD = { procedureRef: 'pytest tests/test_x.py', result: 'PASS' };
const DEFAULT = { version: 1, level: 'EXPERT_SUPPORTED', independence: 'FRESH_TAB_OTHER_MODEL' };
const FORMAL = { version: 1, level: 'FORMALLY_VERIFIED', independence: 'FRESH_TAB_OTHER_MODEL' };
const DIFF = { version: 1, level: 'EXPERT_SUPPORTED', independence: 'DIFFERENT_MODEL' };
const rec = async (x, r, n = 3) => (await x.store.getPacket(r.researchId, n)).decision.detail.verificationRecord;
const errors = (r) => (r.state.lastDecision.detail.errors || []).join(' | ');
const analystTexts = (x) => x.sent.filter((s) => s.text.includes('Ты управляешь исследованием')).map((s) => s.text);

// Формальный стандарт: проверка, пауза владельца на ту же ревизию, ввод, COMPLETE.
async function formalRun({ input, standard = 'formal', verifierAnswers = [verdict()] } = {}) {
  const x = await fixture({ models: THREE, workSchema: work2, verifierAnswers, analystAnswers: [verifyDS(), waitOwner({ claimRef: 'k1@1' }), complete(sup(2, 3))] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30, standard });
  assert.equal(r.state.lastDecision.reason, 'WAIT_OWNER');
  const res = await x.runner.resume(r.researchId, input ? { ownerInput: input } : {});
  return { x, r, res };
}

test('стандарт: таблица, умолчание, неизвестный ключ', () => {
  assert.deepEqual(K.standardByKey(undefined), DEFAULT);
  assert.deepEqual(K.standardByKey(null), DEFAULT);
  assert.deepEqual(K.standardByKey('fresh-tab'), DEFAULT);
  assert.deepEqual(K.standardByKey('different-model'), DIFF);
  assert.deepEqual(K.standardByKey('formal'), FORMAL);
  assert.throws(() => K.standardByKey('blind'), /CIRCLE_INPUT_INVALID/);
  assert.throws(() => K.standardByKey(5), /CIRCLE_INPUT_INVALID/);
  assert.deepEqual(K.standardOf({}), DEFAULT);
  assert.deepEqual(K.standardOf(undefined), DEFAULT);
  assert.deepEqual(K.standardOf({ standard: FORMAL }), FORMAL);
  assert.ok(K.independenceRank('UNPROVEN') < K.independenceRank('DIFFERENT_MODEL') && K.independenceRank('DIFFERENT_MODEL') < K.independenceRank('FRESH_TAB_OTHER_MODEL'));
  assert.ok(K.levelRank('EXPERT_SUPPORTED') < K.levelRank('FORMALLY_VERIFIED'));
  assert.equal(policyApi.EVIDENCE_STANDARD, undefined);
});

test('создание: без ключа умолчание, с ключом таблица, неизвестный ключ — отказ без исследования', async () => {
  const a = await fixture({ models: ['GPT'], analystAnswers: [json({ action: 'COMPLETE', reason: 'ok', refs: [REF] })] });
  const r = await a.runner.start({ task: 'Solve it', maxCalls: 20 });
  assert.deepEqual((await a.store.load(r.researchId)).standard, DEFAULT);
  const b = await fixture({ models: ['GPT'], analystAnswers: [json({ action: 'COMPLETE', reason: 'ok', refs: [REF] })] });
  assert.deepEqual((await b.store.load((await b.runner.start({ task: 'Solve it', maxCalls: 20, standard: 'formal' })).researchId)).standard, FORMAL);
  const c = await fixture({ models: ['GPT'] });
  await assert.rejects(() => c.runner.start({ task: 'Solve it', maxCalls: 20, standard: 'blind' }), /CIRCLE_INPUT_INVALID/);
  assert.deepEqual(await c.store.listResearch(), []);
  assert.equal(c.sent.length, 0);
});

test('независимость: стандарт different-model принимает DIFFERENT_MODEL, умолчание — нет, причина названа', async () => {
  const mk = () => fixture({ models: THREE, workSchema: work2, oldTabs: ['Qwen'], analystAnswers: [verifyDS(), complete(sup(2, 3))], verifierAnswers: [verdict()] });
  const x = await mk();
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12, standard: 'different-model' });
  assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
  assert.equal((await rec(x, r)).independence, 'DIFFERENT_MODEL');
  const y = await mk();
  const r2 = await closePartial(y.runner, await y.runner.start({ task: 'Solve it', maxCalls: 12 }));
  assert.equal(r2.state.finalStatus, 'PARTIAL');
  const p = await y.runner.snapshot(r2.researchId);
  assert.equal(p.state.phase, 'COMPLETED');
  const detail = (await y.store.getPacket(r2.researchId, 4)).decision.detail;
  assert.match((detail.errors || []).join(' '), /независимость DIFFERENT_MODEL, требуется FRESH_TAB_OTHER_MODEL/);
});

test('запись проверки: level и standardVersion, без standard; старая запись E1 принимается; иная версия — расхождение', async () => {
  const mk = (tweak) => {
    const wrapped = { ...policyApi, createPolicy: (o) => { const p = policyApi.createPolicy(o);
      return async (a) => { const d = await p(a); const v = d?.detail?.verificationRecord; if (v && tweak) tweak(v); return d; }; } };
    return fixture({ models: THREE, workSchema: work2, policyOverride: wrapped, analystAnswers: [verifyDS(), complete(sup(2, 3))], verifierAnswers: [verdict()] });
  };
  const x = await mk();
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  const v = await rec(x, r);
  assert.equal(v.level, 'EXPERT_SUPPORTED'); assert.equal(v.standardVersion, 1); assert.equal(v.standard, undefined);
  assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
  const old = await mk((v2) => { delete v2.level; delete v2.standardVersion; v2.standard = 'E1'; });
  const r2 = await old.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal((await rec(old, r2)).standard, 'E1');
  assert.equal(r2.state.finalStatus, 'VERIFIED_SOLUTION');
  const bad = await mk((v2) => { v2.standardVersion = 2; });
  const r3 = await bad.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal(r3.state.lastDecision.reason, 'VERIFICATION_MISMATCH');
  assert.match(errors(r3), /версия стандарта записи проверки 2, действует 1/);
});

test('формальный стандарт: только запись проверки — PARTIAL_COMPLETE с причиной', async () => {
  const x = await fixture({ models: THREE, workSchema: work2, verifierAnswers: [verdict()], analystAnswers: [verifyDS(), complete(sup(2, 3))] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30, standard: 'formal' });
  assert.equal(r.state.lastDecision.reason, 'PARTIAL_COMPLETE');
  assert.match(errors(r), /нет результата метода владельца PASS для k1@1/);
});

test('формальный стандарт: запись проверки плюс PASS владельца на той же ревизии — VERIFIED_SOLUTION', async () => {
  const { x, res } = await formalRun({ input: GOOD });
  assert.equal(res.state.phase, 'COMPLETED'); assert.equal(res.state.finalStatus, 'VERIFIED_SOLUTION');
  const st = await x.store.load(res.researchId);
  assert.deepEqual(st.ownerEvidence.map((e) => ({ id: e.basisId, c: e.claimId, rev: e.claimRev, p: e.procedureRef, res: e.result, t: e.text })),
    [{ id: 'owner-1', c: 'k1', rev: 1, p: GOOD.procedureRef, res: 'PASS', t: '' }]);
  // Блок владельца у аналитика показывает метод и результат; ввода без текста хватает.
  assert.match(analystTexts(x).pop(), /вывод: подтверждает; метод: pytest tests\/test_x\.py; результат: PASS/);
});

test('формальный стандарт: FAIL владельца — PARTIAL_COMPLETE', async () => {
  const { res } = await formalRun({ input: { procedureRef: 'pytest', result: 'FAIL', text: 'тесты упали' } });
  assert.equal(res.state.lastDecision.reason, 'PARTIAL_COMPLETE');
  assert.match(errors(res), /последний вывод владельца по k1@1 — опровергает/);
});

test('формальный стандарт: последняя запись с методом решает', async () => {
  const x = await fixture({ models: THREE, workSchema: work2, verifierAnswers: [verdict()],
    analystAnswers: [verifyDS(), waitOwner({ claimRef: 'k1@1' }), waitOwner({ claimRef: 'k1@1' }), complete(sup(2, 3))] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30, standard: 'formal' });
  await x.runner.resume(r.researchId, { ownerInput: GOOD });
  const res = await x.runner.resume(r.researchId, { ownerInput: { procedureRef: 'pytest', result: 'FAIL' } });
  assert.equal(res.state.lastDecision.reason, 'PARTIAL_COMPLETE');
});

test('формальный стандарт: PASS владельца на прежней ревизии при том же тексте засчитывается (правило уточнено в S5)', async () => {
  const x = await fixture({ models: THREE, workSchema: work2, verifierAnswers: [verdict()],
    analystAnswers: [waitOwner({ claimRef: 'k1@1', knowledge: kn(1) }), verifyDS(kn(2)), complete(sup(3, 4))] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30, standard: 'formal' });
  assert.equal(r.state.lastDecision.reason, 'WAIT_OWNER');
  const res = await x.runner.resume(r.researchId, { ownerInput: GOOD });
  assert.equal((await rec(x, res, 4)).claimRef, 'k1@2');
  assert.equal(res.state.finalStatus, 'VERIFIED_SOLUTION');
});

test('слова проверяющего о запуске тестов уровень не поднимают', async () => {
  const words = verdict('я запустил тесты, все прошли, формальная проверка выполнена');
  const x = await fixture({ models: THREE, workSchema: work2, verifierAnswers: [words], analystAnswers: [verifyDS(), complete(sup(2, 3))] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30, standard: 'formal' });
  assert.equal((await rec(x, r)).level, 'EXPERT_SUPPORTED');
  assert.equal(r.state.lastDecision.reason, 'PARTIAL_COMPLETE');
});

test('ввод: метод и результат только вместе, без флажка, при паузе WAIT_OWNER с claimRef; до любых изменений', async () => {
  const x = await fixture({ models: ['GPT'], analystAnswers: [waitOwner({ knowledge: kn() })] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 20, standard: 'formal' });
  assert.equal(r.state.lastDecision.detail.claimRef, undefined);
  const before = await x.store.load(r.researchId);
  for (const ownerInput of [GOOD, { text: 'ok', ...GOOD }, { text: 'a', procedureRef: 'm' }, { text: 'a', result: 'PASS' }, { result: 'FAIL' }]) {
    await assert.rejects(() => x.runner.resume(r.researchId, { maxCalls: 99, ownerInput }), /CIRCLE_INPUT_INVALID/);
    assert.deepEqual(await x.store.load(r.researchId), before);
  }
  const y = await fixture({ models: ['GPT'], analystAnswers: [waitOwner({ claimRef: 'k1@1', knowledge: kn() })] });
  const r2 = await y.runner.start({ task: 'Solve it', maxCalls: 20, standard: 'formal' });
  const b2 = await y.store.load(r2.researchId);
  for (const ownerInput of [{ text: 'новая', newTask: true, ...GOOD }, { procedureRef: 'm' }, { result: 'MAYBE' }, { text: 'n', newTask: true, result: 'PASS' }, { procedureRef: 'm', result: 'MAYBE' },
    { procedureRef: 'm'.repeat(501), result: 'PASS' }, { procedureRef: 5, result: 'PASS' }, { text: 'a'.repeat(4001), ...GOOD }]) {
    await assert.rejects(() => y.runner.resume(r2.researchId, { maxCalls: 99, ownerInput }), /CIRCLE_INPUT_INVALID/);
    assert.deepEqual(await y.store.load(r2.researchId), b2);
  }
  assert.equal(K.normalizeOwnerInput({ procedureRef: '  ', result: '' }), null);
  assert.deepEqual(K.normalizeOwnerInput({ result: 'PASS' }), { text: '', newTask: false, result: 'PASS' });
  assert.throws(() => K.normalizeOwnerInput({ procedureRef: 'm' }), /CIRCLE_INPUT_INVALID/);
  assert.deepEqual(K.normalizeOwnerInput({ procedureRef: ' m ', result: 'PASS' }), { text: '', newTask: false, procedureRef: 'm', result: 'PASS' });
  assert.equal(K.normalizeOwnerInput({ procedureRef: 'm'.repeat(500), result: 'FAIL' }).procedureRef.length, 500);
});

test('привязка: пауза не WAIT_OWNER — метод отклонён в хранилище, ничего не записано', async () => {
  const x = await fixture({ models: ['GPT'], analystAnswers: [json({ action: 'COMPLETE', reason: 'ok', refs: [REF], knowledge: kn() })] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 20, standard: 'formal' });
  assert.equal(r.state.lastDecision.reason, 'PARTIAL_COMPLETE');
  const before = await x.store.load(r.researchId);
  await assert.rejects(() => x.runner.resume(r.researchId, { maxCalls: 99, ownerInput: { text: 'x', ...GOOD } }), /CIRCLE_INPUT_INVALID/);
  assert.deepEqual(await x.store.load(r.researchId), before);
});

test('резервная копия и восстановление сохраняют стандарт и поля записи владельца', async () => {
  const { x, res } = await formalRun({ input: GOOD });
  const live = await x.store.load(res.researchId);
  assert.deepEqual(live.standard, FORMAL);
  const envelope = await x.store.exportVerifiedBackup();
  const newIdb = createFakeIndexedDB();
  const holder = await createStateStore({ indexedDB: newIdb });
  const out = await restore({ backupService: { async getVerifiedEnvelope() { return envelope; } }, stateStore: holder, indexedDB: newIdb,
    key: 'b1', targetName: 'auto-orchestr-thecycle-restore-abcdef12', transportQuiescent: true });
  assert.equal(out.status, 'RESTORED_PAUSED');
  const back = await (await createStateStore({ indexedDB: newIdb, name: 'auto-orchestr-thecycle-restore-abcdef12' })).load(res.researchId);
  assert.deepEqual(back.standard, FORMAL);
  assert.deepEqual(back.ownerEvidence, live.ownerEvidence);
});

test('расход: ввод метода не добавляет вызов модели (№16)', async () => {
  const x = await fixture({ models: THREE, workSchema: work2, verifierAnswers: [verdict()], analystAnswers: [verifyDS(), waitOwner({ claimRef: 'k1@1' }), complete(sup(2, 3))] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30, standard: 'formal' });
  const used = (await x.store.load(r.researchId)).budget.usedCalls, sent = x.sent.length;
  await x.runner.resume(r.researchId, { ownerInput: GOOD });
  assert.equal(x.sent.length - sent, 1);
  assert.equal((await x.store.load(r.researchId)).budget.usedCalls - used, 1);
});

test('запрос аналитика: строка о стандарте; для формального — про метод владельца', async () => {
  const text = (s) => policyApi.buildAnalystTask({ task: 't', summary: 's', budget: 'b', schema: {}, actions: policyApi.ACTIONS, standard: s });
  assert.match(text(DEFAULT), /СТАНДАРТ ИССЛЕДОВАНИЯ/);
  assert.match(text(DEFAULT), /FRESH_TAB_OTHER_MODEL/);
  assert.ok(!text(DEFAULT).includes('результат метода владельца PASS'));
  assert.match(text(FORMAL), /Для утверждения из verifies нужен результат метода владельца PASS: спроси через WAIT_OWNER с claimRef \(текущая ревизия этого утверждения; текст не меняй\) и опиши в question, какой метод запустить/);
  assert.match(text(DIFF), /DIFFERENT_MODEL/);
});

test('страницы: список стандарта, поля метода и результата, видимость, предупреждение о незаписанном вводе', () => {
  for (const f of ['pipeline_panel.html', 'result_new.html']) {
    const html = read(f);
    assert.match(html, /<select id="circle-standard"[^>]*>\s*<option value="fresh-tab" selected>Другая модель в новой вкладке<\/option>\s*<option value="different-model">Другая модель<\/option>\s*<option value="formal">Формальная проверка методом владельца<\/option>\s*<\/select>/, f);
    assert.match(html, /<input id="circle-owner-method" type="text" maxlength="500">/, f);
    assert.match(html, /<select id="circle-owner-result">\s*<option value="">—<\/option>\s*<option value="PASS">Подтверждает<\/option>\s*<option value="FAIL">Опровергает<\/option>\s*<\/select>/, f);
    assert.match(html, /<label for="circle-owner-result">Вывод по утверждению<\/label>/, f);
    assert.match(html, /<label for="circle-owner-method">Метод проверки \(команда, файл или ссылка на результат, чтобы повторить\)<\/label>/, f);
    assert.ok(html.indexOf('circle-owner-method') > html.indexOf('circle-owner-input'), f);
  }
  const js = read('results.js');
  assert.match(js, /resultRow\.hidden = !bound;[\s\S]*?ownerResult\.value = ''/);
  assert.match(js, /circleOwnerShownRef/);
  assert.match(js, /document\.getElementById\('circle-standard'\)/);
  assert.match(js, /standard: document\.getElementById\('circle-standard'\)/);
  assert.match(js, /FORMALLY_VERIFIED/);
  assert.match(js, /circle-owner-method/);
  assert.match(js, /procedureRef/);
  assert.match(js, /Ввод не записан: исследование занято или резервная копия не снята\. Поля сохранены/);
});

test('направление записи владельца: PASS обосновывает только SUPPORTED, FAIL — только REFUTED, без вывода — не основание', () => {
  const b = { id: 'owner-1', kind: 'OWNER_EVIDENCE', ref: { cycleId: 1 }, provenance: { role: 'owner' } };
  const c1 = { cycleId: 1, knowledge: { knowledgeFormat: 1, claims: [{ id: 'k1', rev: 1, statement: 'A', status: 'CANDIDATE', basisRefs: [] }] } };
  const to = (status) => ({ cycleId: 2, knowledge: { knowledgeFormat: 1, bases: [b], claims: [{ id: 'k1', rev: 2, statement: 'A', status, basisRefs: ['owner-1'] }] } });
  const ev = (result) => [{ basisId: 'owner-1', claimId: 'k1', claimRev: 1, claim: 'A', ...(result ? { result } : {}) }];
  const ev2 = (result) => ev(result).map((e) => ({ ...e, claimRev: 2 }));
  assert.equal(K.fold([c1, to('SUPPORTED')], [], ev2('PASS')).claims.k1.status, 'SUPPORTED');
  assert.equal(K.fold([c1, to('REFUTED')], [], ev2('FAIL')).claims.k1.status, 'REFUTED');
  assert.throws(() => K.fold([c1, to('REFUTED')], [], ev2('PASS')), /WEAK_BASIS/);
  assert.throws(() => K.fold([c1, to('SUPPORTED')], [], ev2('FAIL')), /WEAK_BASIS/);
  assert.throws(() => K.fold([c1, to('SUPPORTED')], [], ev2()), /WEAK_BASIS/);
  assert.throws(() => K.fold([c1, to('REFUTED')], [], ev2()), /WEAK_BASIS/);
  const fresh = { cycleId: 1, knowledge: { knowledgeFormat: 1, bases: [b], claims: [{ id: 'k1', rev: 1, statement: 'A', status: 'CANDIDATE', basisRefs: ['owner-1'] }] } };
  assert.equal(K.fold([fresh], [], ev()).claims.k1.status, 'CANDIDATE');
});

test('вывод владельца без метода: запись создаётся, текст может быть пустым', async () => {
  const x = await fixture({ models: ['GPT'], analystAnswers: [waitOwner({ claimRef: 'k1@1', knowledge: kn() }), waitOwner({ claimRef: 'k1@1' })] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 20 });
  await x.runner.resume(r.researchId, { ownerInput: { result: 'FAIL' } });
  const e = (await x.store.load(r.researchId)).ownerEvidence[0];
  assert.deepEqual({ r: e.result, p: e.procedureRef, t: e.text, c: e.claimId }, { r: 'FAIL', p: undefined, t: '', c: 'k1' });
  assert.match(analystTexts(x).pop(), /вывод: опровергает/);
});

// Доработка: решает последняя привязанная запись владельца с выводом.
async function twoInputs(standard, first, second) {
  const x = await fixture({ models: THREE, workSchema: work2, verifierAnswers: [verdict()],
    analystAnswers: [verifyDS(), waitOwner({ claimRef: 'k1@1' }), waitOwner({ claimRef: 'k1@1' }), complete(sup(2, 3))] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30, standard });
  await x.runner.resume(r.researchId, { ownerInput: first });
  return x.runner.resume(r.researchId, { ownerInput: second });
}

test('формальный стандарт: PASS с методом, затем FAIL без метода — PARTIAL_COMPLETE с причиной', async () => {
  const res = await twoInputs('formal', GOOD, { result: 'FAIL' });
  assert.equal(res.state.lastDecision.reason, 'PARTIAL_COMPLETE');
  assert.match(errors(res), /последний вывод владельца по k1@1 — опровергает/);
});

test('стандарт по умолчанию: последний вывод владельца FAIL блокирует VERIFIED_SOLUTION', async () => {
  const res = await twoInputs('fresh-tab', { result: 'PASS' }, { result: 'FAIL' });
  assert.equal(res.state.lastDecision.reason, 'PARTIAL_COMPLETE');
  assert.match(errors(res), /последний вывод владельца по k1@1 — опровергает/);
});

test('формальный стандарт: FAIL, затем PASS с методом — VERIFIED_SOLUTION', async () => {
  const res = await twoInputs('formal', { result: 'FAIL' }, GOOD);
  assert.equal(res.state.finalStatus, 'VERIFIED_SOLUTION');
});
