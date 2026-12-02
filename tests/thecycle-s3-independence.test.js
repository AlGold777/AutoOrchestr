'use strict';
// S3: независимость проверки по наблюдаемому (модель, новая вкладка), ссылки на циклы аналитика, строка о личности аналитика, мост.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { closePartial, fixture, json, isVerifier, isAnalyst } = require('./thecycle-g3-fixture.js');
const policyApi = require('../disput/thecycle/circle-policy.js');
const { parseVerification, COVERS_TASK } = policyApi;
const { newTabByModel } = require('../disput/thecycle/basic-adapter.js');

const REF = 'cycle=1 step=1 model=GPT';
const proc = [{ id: 'p1', check: 'пересчитать' }, { id: 'p2', check: 'найти контрпример' }];
const checks = () => [{ id: 'p1', result: 'PASS', evidence: 'e1' }, { id: 'p2', result: 'PASS', evidence: 'e2' }];
const cover = { id: 'COVERS_TASK', result: 'PASS', evidence: 'covers' };
const verdict = () => json({ verdict: 'VERIFIED', checks: [...checks()], limitations: [], coverage: { result: 'PASS', evidence: 'covers' } });
const work2 = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }, { name: 'DeepSeek' }] }] };
const sup = (claim, model = 'Qwen') => ({ bases: [{ id: 'b2', kind: 'EXPERT_CONFIRMATION', ref: { cycleId: 3, step: 1, model }, provenance: { model, role: 'verify' } }], claims: [{ id: 'k1', rev: 2, statement: claim, status: 'SUPPORTED', basisRefs: ['b2'] }] });
const kn = (claim) => ({ claims: [{ id: 'k1', rev: 1, statement: claim, status: 'CANDIDATE', basisRefs: [] }] });
const verifyDS = json({ action: 'VERIFY', reason: 'r', refs: ['cycle=1 step=1 model=DeepSeek'], claim: 'x=1', procedure: proc, knowledge: kn('x=1') });
const completeK = (refs = [REF]) => json({ action: 'COMPLETE', reason: 'ok', refs, verifies: 'k1', knowledge: sup('x=1') });
const THREE = ['GPT', 'DeepSeek', 'Qwen'];
const rec3 = async (x, r) => (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord;

test('№1: другая модель в старой вкладке — DIFFERENT_MODEL, COMPLETE даёт только PARTIAL_COMPLETE', async () => {
  const x = await fixture({ models: THREE, workSchema: work2, oldTabs: ['Qwen'], analystAnswers: [verifyDS, completeK()], verifierAnswers: [verdict()] });
  const r = await closePartial(x.runner, await x.runner.start({ task: 'Solve it', maxCalls: 12 }));
  const rec = await rec3(x, r);
  assert.equal(rec.independence, 'DIFFERENT_MODEL'); assert.equal(rec.verdict, 'VERIFIED'); assert.equal(rec.verifierModel, 'Qwen');
  assert.equal(r.state.finalStatus, 'PARTIAL');
});

test('№1: другая модель в новой вкладке — FRESH_TAB_OTHER_MODEL, COMPLETE даёт VERIFIED_SOLUTION', async () => {
  const x = await fixture({ models: THREE, workSchema: work2, analystAnswers: [verifyDS, completeK()], verifierAnswers: [verdict()] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal(r.state.phase, 'COMPLETED'); assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
  assert.equal((await rec3(x, r)).independence, 'FRESH_TAB_OTHER_MODEL');
});

test('№1: проверяющий — аналитик (одна модель) — UNPROVEN, понижение записано', async () => {
  const x = await fixture({ models: ['GPT'], analystAnswers: [json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'x=1', procedure: proc }), json({ action: 'COMPLETE', reason: 'ok', refs: [REF] })], verifierAnswers: [verdict()] });
  const r = await closePartial(x.runner, await x.runner.start({ task: 'Solve it', maxCalls: 10 }));
  const rec = await rec3(x, r);
  assert.equal(rec.independence, 'UNPROVEN'); assert.equal(rec.verdict, 'INSUFFICIENT'); assert.equal(rec.analystModel, 'GPT');
  assert.ok(rec.downgrades.some((n) => /та же модель, что аналитик/.test(n)), JSON.stringify(rec.downgrades));
});

test('№1: проверяющий — автор утверждения — UNPROVEN', async () => {
  const x = await fixture({ models: ['GPT', 'DeepSeek'], workSchema: work2, analystAnswers: [verifyDS, json({ action: 'COMPLETE', reason: 'ok', refs: [REF] })], verifierAnswers: [verdict()] });
  const r = await closePartial(x.runner, await x.runner.start({ task: 'Solve it', maxCalls: 12 }));
  const rec = await rec3(x, r);
  assert.equal(rec.independence, 'UNPROVEN'); assert.equal(rec.verdict, 'INSUFFICIENT');
  assert.ok(rec.downgrades.some((n) => /уже отвечал|та же модель/.test(n)), JSON.stringify(rec.downgrades));
});

test('P7: проверяющий отвечал в работе, но не автор утверждения — не понижается', async () => {
  const verifyGPT = json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'x=1', procedure: proc, knowledge: kn('x=1') });
  const x = await fixture({ models: ['GPT', 'DeepSeek'], workSchema: work2, analystAnswers: [verifyGPT, completeK()], verifierAnswers: [verdict()] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  const rec = await rec3(x, r);
  assert.notEqual(rec.independence, 'UNPROVEN'); assert.equal(rec.verifierModel, 'DeepSeek');
});

test('P7 Б: ссылка на шаг-перенос — автор по первичному источнику, а не модель-носитель', async () => {
  const wk = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }] }, { ref: 'r2', kind: 'round', input: 'previous', models: [{ name: 'DeepSeek' }] }] };
  const v = json({ action: 'VERIFY', reason: 'r', refs: ['cycle=1 step=2 model=DeepSeek'], claim: 'x=1', procedure: proc, knowledge: kn('x=1') });
  const x = await fixture({ models: ['GPT', 'DeepSeek'], workSchema: wk, analystAnswers: [v, completeK()], verifierAnswers: [verdict()] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  const rec = await rec3(x, r);
  assert.equal(rec.verifierModel, 'DeepSeek'); assert.notEqual(rec.independence, 'UNPROVEN');
});

test('№1: запись VERIFIED вместе с UNPROVEN невозможна; DIFFERENT_MODEL VERIFIED не понижает', () => {
  const opt = { procedure: proc };
  const text = verdict();
  assert.equal(parseVerification(text, { ...opt, independence: 'UNPROVEN' }).verdict, 'INSUFFICIENT');
  assert.equal(parseVerification(text, { ...opt, independence: 'DIFFERENT_MODEL' }).verdict, 'VERIFIED');
  assert.equal(parseVerification(text, { ...opt, independence: 'FRESH_TAB_OTHER_MODEL' }).verdict, 'VERIFIED');
});

test('№1: план говорит UNPROVEN, а наблюдение подтвердило независимость — действует наблюдение', async () => {
  const wrapped = { ...policyApi, createPolicy: (o) => { const p = policyApi.createPolicy(o);
    return async (a) => { const d = await p(a); return d.reason === 'VERIFY_NEXT' ? { ...d, detail: { ...d.detail, independence: 'UNPROVEN' } } : d; }; } };
  const x = await fixture({ models: THREE, workSchema: work2, policyOverride: wrapped, analystAnswers: [verifyDS, completeK()], verifierAnswers: [verdict()] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal((await x.store.getPacket(r.researchId, 2)).decision.detail.independence, 'UNPROVEN');
  assert.equal((await rec3(x, r)).independence, 'FRESH_TAB_OTHER_MODEL');
  assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
});

test('№1: нет признака новой вкладки — DIFFERENT_MODEL, не FRESH', async () => {
  // все вкладки уже были у владельца: признак newTab=false у каждого ответа
  const y = await fixture({ models: THREE, workSchema: work2, oldTabs: THREE, analystAnswers: [verifyDS, completeK()], verifierAnswers: [verdict()] });
  const r = await closePartial(y.runner, await y.runner.start({ task: 'Solve it', maxCalls: 12 }));
  assert.equal((await rec3(y, r)).independence, 'DIFFERENT_MODEL');
});

test('№1: newTabByModel — модель, добавленная этим запросом, в новой вкладке; уже открытая и не открытая — нет', () => {
  assert.deepEqual(newTabByModel(['A', 'B', 'C'], ['B'], ['A', 'B']), { A: true, B: false, C: false });
  assert.deepEqual(newTabByModel(['A'], [], []), { A: false });
  assert.deepEqual(newTabByModel(['A'], undefined, undefined), { A: false });
});

test('№1: мост главной страницы добавляет newTab в каждый элемент byModel по прогону', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'results.js'), 'utf8');
  assert.match(src, /newTabByModel/);
  assert.match(src, /newTab: newTabs\[model\] === true/);
  assert.match(src, /activePipelineRunContext\?\.pipelineRunId === runId/);
});

test('№4: COMPLETE со ссылкой на цикл аналитика отклоняется', async () => {
  const cont = json({ action: 'CONTINUE', reason: 'ещё', refs: [REF] });
  const x = await fixture({ models: ['GPT'], analystAnswers: [cont, json({ action: 'COMPLETE', reason: 'ok', refs: ['cycle=2 step=1 model=GPT'] })] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'DECISION_FORMAT_INVALID');
  const d = (await x.store.getPacket(r.researchId, 4)).decision.detail;
  assert.ok(JSON.stringify(d).includes('ссылка на цикл аналитика'), JSON.stringify(d));
});

test('№4: ссылка COMPLETE на цикл verify принимается', async () => {
  const x = await fixture({ models: THREE, workSchema: work2, analystAnswers: [verifyDS, completeK([REF, 'cycle=3 step=1 model=Qwen'])], verifierAnswers: [verdict()] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal(r.state.phase, 'COMPLETED'); assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
});

test('№4: в запросе аналитика есть строка о том, кто он; без имени строки нет', async () => {
  const x = await fixture({ models: ['GPT'], analystAnswers: [json({ action: 'COMPLETE', reason: 'ok', refs: [REF] })] });
  await closePartial(x.runner, await x.runner.start({ task: 'Solve it', maxCalls: 10 }));
  const a = x.sent.find((s) => isAnalyst(s.text)).text;
  assert.match(a, /Ты — модель GPT, участник работы; твои прежние выводы проверяет другая модель\./);
  assert.doesNotMatch(policyApi.buildAnalystTask({ task: 't', budget: { maxCalls: 5, usedCalls: 1 } }), /участник работы/);
});
