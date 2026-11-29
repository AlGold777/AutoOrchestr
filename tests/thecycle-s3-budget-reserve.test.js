'use strict';
// S3 №17: резерв бюджета считает цикл целиком (участники + аналитик + резерв); проверка до отправки перед каждым новым рабочим циклом.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, json, isAnalyst } = require('./thecycle-g3-fixture.js');
const policyApi = require('../disput/thecycle/circle-policy.js');

const REF = 'cycle=1 step=1 model=GPT';
const proc = [{ id: 'p1', check: 'пересчитать' }, { id: 'p2', check: 'найти контрпример' }];
const checks = () => [{ id: 'p1', result: 'PASS', evidence: 'e1' }, { id: 'p2', result: 'PASS', evidence: 'e2' }];
const verdict = () => json({ verdict: 'VERIFIED', checks: [...checks(), { id: 'COVERS_TASK', result: 'PASS', evidence: 'covers' }], limitations: [] });
const work2 = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }, { name: 'DeepSeek' }] }] };
const cont = () => json({ action: 'CONTINUE', reason: 'ещё', refs: [REF] });
const kn = (claim) => ({ claims: [{ id: 'k1', rev: 1, statement: claim, status: 'CANDIDATE', basisRefs: [] }] });
const sup = (claim) => ({ bases: [{ id: 'b2', kind: 'REPRODUCIBLE_CHECK', ref: { cycleId: 3, step: 1, model: 'Qwen' }, provenance: { model: 'Qwen', role: 'verify' } }], claims: [{ id: 'k1', rev: 2, statement: claim, status: 'SUPPORTED', basisRefs: ['b2'] }] });
const two = (answers) => fixture({ models: ['GPT', 'DeepSeek'], workSchema: work2, analystAnswers: answers });

// Два участника: цикл = 2 вызова, аналитик 1, резерв 2. CONTINUE принимается при остатке не меньше 5.
test('№17: CONTINUE на остатке 4 (цикл 2 + аналитик 1 + резерв 2 = 5) — BUDGET_RESERVE', async () => {
  const x = await two([cont()]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 7 }); // цикл 2 + аналитик 1 → остаток 4
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'BUDGET_RESERVE');
  assert.equal(r.state.budget.usedCalls, 3); assert.equal(x.sent.length, 3);
});

test('№17: на остатке 5 CONTINUE принят и второй рабочий цикл идёт', async () => {
  const x = await two([cont(), cont()]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 8 });
  assert.ok(r.state.budget.usedCalls >= 5, 'второй рабочий цикл отправлен: ' + r.state.budget.usedCalls);
  assert.ok(x.sent.length >= 5);
});

test('№17: цепочка работа → аналитик (VERIFY) → проверяющий → аналитик (COMPLETE) доходит до VERIFIED_SOLUTION при 25/25', async () => {
  const verify = json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'x=1', procedure: proc, knowledge: kn('x=1') });
  const complete = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: sup('x=1') });
  const x = await fixture({ models: ['GPT', 'DeepSeek', 'Qwen'], workSchema: work2, analystAnswers: [verify, complete], verifierAnswers: [verdict()] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 25 });
  assert.equal(r.state.phase, 'COMPLETED'); assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
  assert.equal(r.state.budget.maxCalls, 25); assert.ok(r.state.budget.usedCalls <= 25);
});

test('№17: при остатке, равном резерву, CONTINUE отклоняется, а VERIFY допустим', async () => {
  const verify = json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'x=1', procedure: proc });
  // остаток после аналитика = 2 = резерв: CONTINUE нельзя
  const a = await two([cont()]);
  const ra = await a.runner.start({ task: 'Solve it', maxCalls: 5 });
  assert.equal(ra.state.lastDecision.reason, 'BUDGET_RESERVE');
  // та же арифметика, но решение VERIFY: проверка по остатку >= 2 проходит, а не BUDGET_RESERVE
  const b = await fixture({ models: ['GPT', 'DeepSeek', 'Qwen'], workSchema: work2, analystAnswers: [verify], verifierAnswers: [verdict()] });
  const rb = await b.runner.start({ task: 'Solve it', maxCalls: 5 });
  assert.notEqual(rb.state.lastDecision.reason, 'BUDGET_RESERVE');
  assert.ok(rb.state.budget.usedCalls > 3, 'проверяющий вызван: ' + rb.state.budget.usedCalls);
});

test('№17: старт с лимитом ниже порога — пауза BUDGET_RESERVE до отправки, 0 вызовов', async () => {
  const x = await two([]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 4 }); // цикл 2 + аналитик 1 + резерв 1 + 2 = 6 > 4
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'BUDGET_RESERVE');
  assert.equal(r.state.budget.usedCalls, 0); assert.equal(x.sent.length, 0);
});

test('№17: Resume с поднятым лимитом после паузы по резерву запускает рабочий цикл', async () => {
  const x = await two([json({ action: 'WAIT_OWNER', reason: 'стоп', refs: [], question: 'q' })]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 4 });
  assert.equal(x.sent.length, 0);
  const again = await x.runner.resume(r.researchId, { maxCalls: 25 });
  assert.equal(again.state.budget.maxCalls, 25);
  assert.ok(x.sent.length >= 2, 'отправлено ' + x.sent.length);
});

test('№17: строка динамики называет стоимость цикла и порог CONTINUE; workCost общий', async () => {
  const x = await two([cont()]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 7 });
  const store = x.store;
  const state = r.state;
  const cost = await policyApi.workCost({ store, state, role: (ref) => (/analyst/.test(ref) ? 'analyst' : 'work'), estimateCalls: () => 2, loadPipeline: async () => ({ schema: work2 }) });
  assert.equal(cost, 2);
  const dyn = await policyApi.dynamics({ store, state, role: (ref) => (/analyst/.test(ref) ? 'analyst' : 'work'), reserveCalls: 2, estimateCalls: () => 2, loadPipeline: async () => ({ schema: work2 }) });
  assert.equal(dyn.workCost, 2);
  assert.match(dyn.text(), /следующий рабочий цикл: 2 вызовов; CONTINUE недоступен: доступно меньше 2/);
});

// Остаток в запросе аналитику считается до его ответа: ответ 1 + следующий аналитик 1 + резерв 2.
test('P7: допустимые действия и доступные вызовы считаются по остатку и резерву', async () => {
  const x = await two([cont()]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 7 });
  const at = async (left, latestSummary = false) => policyApi.dynamics({ store: x.store, state: { ...r.state, budget: { maxCalls: left, usedCalls: 0 } }, role: (ref) => (/analyst/.test(ref) ? 'analyst' : 'work'), reserveCalls: 2, latestSummary, estimateCalls: () => 2, loadPipeline: async () => ({ schema: work2 }) });
  const all = ['CONTINUE', 'CHANGE_STRATEGY', 'VERIFY', 'COMPLETE', 'WAIT_OWNER'];
  assert.deepEqual((await at(6)).actions(), all);
  assert.deepEqual((await at(5)).actions(), all.slice(1));
  assert.deepEqual((await at(5, true)).actions(), all.slice(2)); // схема со сводкой стоит минимум 2
  assert.deepEqual((await at(4)).actions(), all.slice(2));
  assert.deepEqual((await at(2)).actions(), all.slice(3));
  assert.match((await at(6)).text(), /доступно на новый рабочий цикл: 2 вызовов/);
  assert.doesNotMatch((await at(5)).text(), /НОВЫЙ РАБОЧИЙ ЦИКЛ НЕВОЗМОЖЕН/);
  assert.match((await at(4)).text(), /НОВЫЙ РАБОЧИЙ ЦИКЛ НЕВОЗМОЖЕН.*проверка накопленного результата \(VERIFY\)/);
  assert.match((await at(2)).text(), /НОВЫЙ РАБОЧИЙ ЦИКЛ НЕВОЗМОЖЕН.*Проверка тоже не помещается/);
});

const sized = (calls) => ({ schemaVersion: 1, origin: 'user', steps: Array.from({ length: calls }, (_, i) => ({ ref: 'r' + (i + 1), kind: 'round', input: i ? 'previous' : 'none', models: [{ name: 'GPT' }] })) });
const change = (calls) => json({ action: 'CHANGE_STRATEGY', reason: 'иначе', refs: [REF], schema: sized(calls) });

test('P7: названный аналитику предел схемы совпадает с проверкой контроллера', async () => {
  // лимит 10, рабочий цикл 2 → остаток 8 в запросе аналитику, на новую схему 4
  const fits = await two([change(4), json({ action: 'WAIT_OWNER', reason: 'стоп', refs: [], question: 'q' })]);
  const ok = await fits.runner.start({ task: 'Solve it', maxCalls: 10 });
  const prompts = fits.sent.filter((s) => isAnalyst(s.text)).map((s) => s.text);
  assert.match(prompts[0], /не больше 4 \(остаток 8/);
  assert.notEqual(ok.state.lastDecision.reason, 'STRATEGY_REJECTED');
  assert.equal(ok.state.budget.usedCalls, 8);
  // остаток 3: нового цикла нет и правил новой схемы тоже, проверка помещается
  assert.match(prompts[1], /ДОСТУПНЫЕ ДЕЙСТВИЯ:\nVERIFY, COMPLETE, WAIT_OWNER\n/);
  assert.doesNotMatch(prompts[1], /Всего запросов/);
  const over = await two([change(5)]);
  const rejected = await over.runner.start({ task: 'Solve it', maxCalls: 10 });
  assert.equal(rejected.state.lastDecision.reason, 'STRATEGY_REJECTED');
});

test('P7: при невозможном рабочем цикле аналитику предлагаются только проверка и остановка', async () => {
  const x = await two([json({ action: 'WAIT_OWNER', reason: 'стоп', refs: [], question: 'q' })]);
  await x.runner.start({ task: 'Solve it', maxCalls: 6 }); // остаток 4
  const prompt = x.sent.find((s) => isAnalyst(s.text)).text;
  assert.match(prompt, /ДОСТУПНЫЕ ДЕЙСТВИЯ:\nVERIFY, COMPLETE, WAIT_OWNER\n/);
  assert.match(prompt, /НОВЫЙ РАБОЧИЙ ЦИКЛ НЕВОЗМОЖЕН/);
});

test('P7: запрос аналитику различает вердикт SUPPORTED и статус SUPPORTED', () => {
  assert.match(policyApi.ANALYST_PROMPT, /Вердикт проверки SUPPORTED означает частичную обоснованность и не даёт статус SUPPORTED/);
  assert.match(policyApi.ANALYST_PROMPT, /только по проверке этого утверждения с вердиктом VERIFIED/);
});

test('P7: при исчерпанном лимите смен стратегии смена, её правила и точка возврата не предлагаются', async () => {
  const x = await two([cont()]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 7 });
  const role = (ref) => (/analyst/.test(ref) ? 'analyst' : 'work');
  const dyn = await policyApi.dynamics({ store: x.store, state: { ...r.state, budget: { maxCalls: 20, usedCalls: 0 } }, role, reserveCalls: 2, maxStrategyChanges: 0, estimateCalls: () => 2, loadPipeline: async () => ({ schema: work2 }) });
  assert.deepEqual(dyn.actions(), ['CONTINUE', 'VERIFY', 'COMPLETE', 'WAIT_OWNER']);
  assert.match(dyn.text(), /лимит исчерпан: CHANGE_STRATEGY недоступен/);
  assert.doesNotMatch(dyn.text(), /точка возврата|НОВЫЙ РАБОЧИЙ ЦИКЛ НЕВОЗМОЖЕН/);
  const prompt = (actions) => policyApi.buildAnalystTask({ task: 't', summary: 's', budget: 'b', schema: '{}', actions, models: ['GPT'], remaining: 20, reserveCalls: 2 });
  assert.doesNotMatch(prompt(dyn.actions()), /ПРАВИЛА НОВОЙ СХЕМЫ/);
  assert.match(prompt(policyApi.ACTIONS), /ПРАВИЛА НОВОЙ СХЕМЫ/);
});

test('P7: когда проверка не помещается, запрос не называет VERIFY разрешённым', async () => {
  const x = await two([cont()]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 7 });
  const at = async (left) => (await policyApi.dynamics({ store: x.store, state: { ...r.state, budget: { maxCalls: left, usedCalls: 0 } }, role: (ref) => (/analyst/.test(ref) ? 'analyst' : 'work'), reserveCalls: 2, estimateCalls: () => 2, loadPipeline: async () => ({ schema: work2 }) })).text();
  assert.match(await at(3), /VERIFY разрешён/);
  assert.doesNotMatch(await at(2), /VERIFY разрешён/);
});

